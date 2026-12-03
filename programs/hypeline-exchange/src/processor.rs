//! Instructions (first byte of data is the tag):
//!
//! 0 init_config     fee_bps:u16                    [admin(s,w), config(w), system, treasury]
//! 1 register_market market_id:u64                  [admin(s,w), config, market_cfg(w), pm_market, system]
//! 2 set_paused      market_id:u64, paused:u8       [admin|operator(s), config(w), market_cfg(w)]  (market_id 0 = global)
//! 3 cancel_all                                     [user(s,w), nonce(w), system]
//! 4 cancel_order    order                          [user(s,w), fill(w), system]
//! 5 fill            taker, maker, size:u64, kind:u8 (0 normal, 1 merge)
//! 6 amm_fill        taker, amount_in:u64, min_out:u64
//! 7 update_config   fee_bps:u16                    [admin(s), config(w), operator, treasury]

extern crate alloc;
use alloc::vec::Vec;

use solana_program::{
    account_info::AccountInfo,
    clock::Clock,
    entrypoint::ProgramResult,
    instruction::{AccountMeta, Instruction},
    msg,
    program::{invoke, invoke_signed},
    program_error::ProgramError,
    pubkey,
    pubkey::Pubkey,
    rent::Rent,
    system_instruction, system_program,
    sysvar::{instructions as ixs, Sysvar},
};

use crate::{
    order::{fee, notional, Order, Outcome, Side, ORDER_LEN},
    state::*,
    PM_AMM_ID,
};

pub const TOKEN_PROGRAM: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const ED25519_PROGRAM: Pubkey = pubkey!("Ed25519SigVerify111111111111111111111111111");
const MAX_FEE_BPS: u16 = 500;

/// Custom error codes (ProgramError::Custom).
#[repr(u32)]
pub enum E {
    Unauthorized = 1,
    Paused = 2,
    BadMarket = 3,
    BadSignature = 4,
    Expired = 5,
    StaleNonce = 6,
    Overfill = 7,
    Cancelled = 8,
    PriceNotCrossed = 9,
    BadTokenAccount = 10,
    LimitBreached = 11,
    BadKind = 12,
    BadPda = 13,
    BadData = 14,
    NothingOut = 15,
}
impl From<E> for ProgramError {
    fn from(e: E) -> Self {
        ProgramError::Custom(e as u32)
    }
}

pub fn process(program_id: &Pubkey, a: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let (&tag, rest) = data.split_first().ok_or(E::BadData)?;
    match tag {
        0 => init_config(program_id, a, rest),
        1 => register_market(program_id, a, rest),
        2 => set_paused(program_id, a, rest),
        3 => cancel_all(program_id, a),
        4 => cancel_order(program_id, a, rest),
        5 => fill(program_id, a, rest),
        6 => amm_fill(program_id, a, rest),
        7 => update_config(program_id, a, rest),
        _ => Err(E::BadData.into()),
    }
}

// ------------------------------------------------------------------ helpers

fn acc<'a, 'b>(a: &'b [AccountInfo<'a>], i: usize) -> Result<&'b AccountInfo<'a>, ProgramError> {
    a.get(i).ok_or(ProgramError::NotEnoughAccountKeys)
}

fn u64_at(d: &[u8], i: usize) -> Result<u64, ProgramError> {
    Ok(u64::from_le_bytes(d.get(i..i + 8).ok_or(E::BadData)?.try_into().unwrap()))
}

fn check_pda(program_id: &Pubkey, acct: &AccountInfo, seeds: &[&[u8]]) -> Result<u8, ProgramError> {
    let (key, bump) = Pubkey::find_program_address(seeds, program_id);
    if key != *acct.key {
        return Err(E::BadPda.into());
    }
    Ok(bump)
}

/// Create a PDA account owned by this program (payer signs).
fn create_pda<'a>(program_id: &Pubkey, payer: &AccountInfo<'a>, acct: &AccountInfo<'a>, system: &AccountInfo<'a>, seeds: &[&[u8]], space: usize) -> ProgramResult {
    let lamports = Rent::get()?.minimum_balance(space);
    invoke_signed(
        &system_instruction::create_account(payer.key, acct.key, lamports, space as u64, program_id),
        &[payer.clone(), acct.clone(), system.clone()],
        &[seeds],
    )
}

fn load_config(program_id: &Pubkey, acct: &AccountInfo) -> Result<Config, ProgramError> {
    if acct.owner != program_id {
        return Err(E::BadPda.into());
    }
    check_pda(program_id, acct, &[CONFIG_SEED])?;
    Config::unpack(&acct.try_borrow_data()?)
}

fn load_market(program_id: &Pubkey, acct: &AccountInfo) -> Result<MarketCfg, ProgramError> {
    if acct.owner != program_id {
        return Err(E::BadMarket.into());
    }
    let m = MarketCfg::unpack(&acct.try_borrow_data()?)?;
    check_pda(program_id, acct, &[MARKET_SEED, &m.market_id.to_le_bytes()])?;
    Ok(m)
}

/// SPL token account with the expected mint and owner.
fn token(acct: &AccountInfo, mint: &Pubkey, owner: &Pubkey) -> Result<TokenView, ProgramError> {
    if acct.owner != &TOKEN_PROGRAM {
        return Err(E::BadTokenAccount.into());
    }
    let t = TokenView::unpack(&acct.try_borrow_data()?)?;
    if t.mint != *mint || t.owner != *owner {
        msg!("token account {} has wrong mint/owner", acct.key);
        return Err(E::BadTokenAccount.into());
    }
    Ok(t)
}

/// SPL transfer_checked signed by the authority PDA (as owner or as delegate).
fn transfer<'a>(token_program: &AccountInfo<'a>, from: &AccountInfo<'a>, mint: &AccountInfo<'a>, to: &AccountInfo<'a>, authority: &AccountInfo<'a>, amount: u64, auth_seeds: &[&[u8]]) -> ProgramResult {
    if amount == 0 {
        return Ok(());
    }
    let mut data = Vec::with_capacity(10);
    data.push(12u8); // TransferChecked
    data.extend_from_slice(&amount.to_le_bytes());
    data.push(6); // decimals: mUSDC and pm-AMM outcome tokens
    let ix = Instruction {
        program_id: TOKEN_PROGRAM,
        accounts: alloc::vec![
            AccountMeta::new(*from.key, false),
            AccountMeta::new_readonly(*mint.key, false),
            AccountMeta::new(*to.key, false),
            AccountMeta::new_readonly(*authority.key, true),
        ],
        data,
    };
    invoke_signed(&ix, &[from.clone(), mint.clone(), to.clone(), authority.clone(), token_program.clone()], &[auth_seeds])
}

/// Is there an ed25519 signature-verify instruction in this transaction for
/// (`signer`, `message`)? The precompile has already checked the signature;
/// we check it covers exactly this key and these bytes, with the data inside
/// the precompile instruction itself (no cross-instruction references).
fn signed(ix_sysvar: &AccountInfo, signer: &Pubkey, message: &[u8]) -> Result<bool, ProgramError> {
    if *ix_sysvar.key != solana_program::sysvar::instructions::ID {
        return Err(E::BadSignature.into());
    }
    let mut i = 0usize;
    while let Ok(ix) = ixs::load_instruction_at_checked(i, ix_sysvar) {
        i += 1;
        if ix.program_id != ED25519_PROGRAM {
            continue;
        }
        let d = &ix.data;
        let n = *d.first().unwrap_or(&0) as usize;
        for k in 0..n {
            let o = 2 + 14 * k;
            let Some(off) = d.get(o..o + 14) else { break };
            let r = |j: usize| u16::from_le_bytes([off[j], off[j + 1]]);
            let (sig_ix, pk_off, pk_ix, msg_off, msg_len, msg_ix) = (r(2), r(4) as usize, r(6), r(8) as usize, r(10) as usize, r(12));
            if sig_ix != u16::MAX || pk_ix != u16::MAX || msg_ix != u16::MAX {
                continue;
            }
            let (Some(pk), Some(m)) = (d.get(pk_off..pk_off + 32), d.get(msg_off..msg_off + msg_len)) else { continue };
            if pk == signer.as_ref() && m == message {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// Current cancel-all nonce of `owner` (0 if the PDA was never created).
fn nonce_of(program_id: &Pubkey, acct: &AccountInfo, owner: &Pubkey) -> Result<u32, ProgramError> {
    check_pda(program_id, acct, &[NONCE_SEED, owner.as_ref()])?;
    if acct.owner != program_id || acct.data_len() < 4 {
        return Ok(0);
    }
    let d = acct.try_borrow_data()?;
    Ok(u32::from_le_bytes(d[0..4].try_into().unwrap()))
}

/// Everything that makes `o` (signed by `owner`) usable right now; returns the
/// fill state, creating the fill PDA if needed. Caller adds the fill amount.
#[allow(clippy::too_many_arguments)]
fn check_order<'a>(
    program_id: &Pubkey,
    o: &Order,
    owner: &AccountInfo<'a>,
    ix_sysvar: &AccountInfo<'a>,
    nonce_acct: &AccountInfo<'a>,
    fill_acct: &AccountInfo<'a>,
    payer: &AccountInfo<'a>,
    system: &AccountInfo<'a>,
    market: &MarketCfg,
    now: i64,
) -> Result<FillState, ProgramError> {
    if o.market_id != market.market_id {
        return Err(E::BadMarket.into());
    }
    if o.expiry <= now {
        return Err(E::Expired.into());
    }
    if o.nonce != nonce_of(program_id, nonce_acct, owner.key)? {
        return Err(E::StaleNonce.into());
    }
    if !signed(ix_sysvar, owner.key, o.message().as_bytes())? {
        msg!("missing ed25519 signature for {}", owner.key);
        return Err(E::BadSignature.into());
    }
    let hash = o.hash();
    let bump = check_pda(program_id, fill_acct, &[FILL_SEED, owner.key.as_ref(), &hash])?;
    if fill_acct.owner != program_id {
        create_pda(program_id, payer, fill_acct, system, &[FILL_SEED, owner.key.as_ref(), &hash, &[bump]], FillState::LEN)?;
        return Ok(FillState { filled: 0, cancelled: false, bump });
    }
    let st = FillState::unpack(&fill_acct.try_borrow_data()?);
    if st.cancelled {
        return Err(E::Cancelled.into());
    }
    Ok(st)
}

fn add_fill(fill_acct: &AccountInfo, mut st: FillState, o: &Order, amount: u64) -> ProgramResult {
    st.filled = st.filled.checked_add(amount).ok_or(E::Overfill)?;
    if st.filled > o.size {
        return Err(E::Overfill.into());
    }
    st.pack(&mut fill_acct.try_borrow_mut_data()?);
    Ok(())
}

fn mint_of(m: &MarketCfg, o: Outcome) -> Pubkey {
    match o {
        Outcome::Yes => m.yes_mint,
        Outcome::No => m.no_mint,
    }
}

// ------------------------------------------------------------------ admin

fn init_config(program_id: &Pubkey, a: &[AccountInfo], d: &[u8]) -> ProgramResult {
    let (admin, config, system, treasury) = (acc(a, 0)?, acc(a, 1)?, acc(a, 2)?, acc(a, 3)?);
    if !admin.is_signer {
        return Err(E::Unauthorized.into());
    }
    let fee_bps = u16::from_le_bytes([*d.first().ok_or(E::BadData)?, *d.get(1).ok_or(E::BadData)?]);
    if fee_bps > MAX_FEE_BPS {
        return Err(E::BadData.into());
    }
    if config.owner == program_id {
        return Err(ProgramError::AccountAlreadyInitialized);
    }
    let bump = check_pda(program_id, config, &[CONFIG_SEED])?;
    create_pda(program_id, admin, config, system, &[CONFIG_SEED, &[bump]], Config::LEN)?;
    Config { admin: *admin.key, operator: *admin.key, treasury: *treasury.key, fee_bps, paused: false, bump }.pack(&mut config.try_borrow_mut_data()?);
    Ok(())
}

fn update_config(program_id: &Pubkey, a: &[AccountInfo], d: &[u8]) -> ProgramResult {
    let (admin, config, operator, treasury) = (acc(a, 0)?, acc(a, 1)?, acc(a, 2)?, acc(a, 3)?);
    let mut c = load_config(program_id, config)?;
    if !admin.is_signer || *admin.key != c.admin {
        return Err(E::Unauthorized.into());
    }
    let fee_bps = u16::from_le_bytes([*d.first().ok_or(E::BadData)?, *d.get(1).ok_or(E::BadData)?]);
    if fee_bps > MAX_FEE_BPS {
        return Err(E::BadData.into());
    }
    c.fee_bps = fee_bps;
    c.operator = *operator.key;
    c.treasury = *treasury.key;
    c.pack(&mut config.try_borrow_mut_data()?);
    Ok(())
}

fn register_market(program_id: &Pubkey, a: &[AccountInfo], d: &[u8]) -> ProgramResult {
    let (admin, config, market_cfg, pm_market, system) = (acc(a, 0)?, acc(a, 1)?, acc(a, 2)?, acc(a, 3)?, acc(a, 4)?);
    let c = load_config(program_id, config)?;
    if !admin.is_signer || (*admin.key != c.admin && *admin.key != c.operator) {
        return Err(E::Unauthorized.into());
    }
    if pm_market.owner != &PM_AMM_ID {
        return Err(E::BadMarket.into());
    }
    let market_id = u64_at(d, 0)?;
    let id = market_id.to_le_bytes();
    let bump = check_pda(program_id, market_cfg, &[MARKET_SEED, &id])?;
    if market_cfg.owner == program_id {
        return Err(ProgramError::AccountAlreadyInitialized);
    }
    let yes_mint = Pubkey::find_program_address(&[b"yes_mint", pm_market.key.as_ref()], &PM_AMM_ID).0;
    let no_mint = Pubkey::find_program_address(&[b"no_mint", pm_market.key.as_ref()], &PM_AMM_ID).0;
    create_pda(program_id, admin, market_cfg, system, &[MARKET_SEED, &id, &[bump]], MarketCfg::LEN)?;
    MarketCfg { market_id, pm_market: *pm_market.key, yes_mint, no_mint, paused: false, bump }.pack(&mut market_cfg.try_borrow_mut_data()?);
    Ok(())
}

fn set_paused(program_id: &Pubkey, a: &[AccountInfo], d: &[u8]) -> ProgramResult {
    let (who, config, market_cfg) = (acc(a, 0)?, acc(a, 1)?, acc(a, 2)?);
    let mut c = load_config(program_id, config)?;
    if !who.is_signer || (*who.key != c.admin && *who.key != c.operator) {
        return Err(E::Unauthorized.into());
    }
    let market_id = u64_at(d, 0)?;
    let paused = *d.get(8).ok_or(E::BadData)? != 0;
    if market_id == 0 {
        c.paused = paused;
        c.pack(&mut config.try_borrow_mut_data()?);
        return Ok(());
    }
    let mut m = load_market(program_id, market_cfg)?;
    if m.market_id != market_id {
        return Err(E::BadMarket.into());
    }
    m.paused = paused;
    m.pack(&mut market_cfg.try_borrow_mut_data()?);
    Ok(())
}

// ------------------------------------------------------------------ user

fn cancel_all(program_id: &Pubkey, a: &[AccountInfo]) -> ProgramResult {
    let (user, nonce, system) = (acc(a, 0)?, acc(a, 1)?, acc(a, 2)?);
    if !user.is_signer {
        return Err(E::Unauthorized.into());
    }
    let bump = check_pda(program_id, nonce, &[NONCE_SEED, user.key.as_ref()])?;
    if nonce.owner != program_id {
        create_pda(program_id, user, nonce, system, &[NONCE_SEED, user.key.as_ref(), &[bump]], NONCE_LEN)?;
    }
    let mut d = nonce.try_borrow_mut_data()?;
    let n = u32::from_le_bytes(d[0..4].try_into().unwrap()).checked_add(1).ok_or(E::BadData)?;
    d[0..4].copy_from_slice(&n.to_le_bytes());
    d[4] = bump;
    Ok(())
}

fn cancel_order(program_id: &Pubkey, a: &[AccountInfo], d: &[u8]) -> ProgramResult {
    let (user, fill_acct, system) = (acc(a, 0)?, acc(a, 1)?, acc(a, 2)?);
    if !user.is_signer {
        return Err(E::Unauthorized.into());
    }
    let o = Order::unpack(d).ok_or(E::BadData)?;
    let hash = o.hash();
    let bump = check_pda(program_id, fill_acct, &[FILL_SEED, user.key.as_ref(), &hash])?;
    let mut st = if fill_acct.owner != program_id {
        create_pda(program_id, user, fill_acct, system, &[FILL_SEED, user.key.as_ref(), &hash, &[bump]], FillState::LEN)?;
        FillState { filled: 0, cancelled: false, bump }
    } else {
        FillState::unpack(&fill_acct.try_borrow_data()?)
    };
    st.cancelled = true;
    st.pack(&mut fill_acct.try_borrow_mut_data()?);
    Ok(())
}

// ------------------------------------------------------------------ fills

/// 5 fill: taker vs one maker, atomically.
///
/// accounts:
///  0 operator(s,w)  1 config  2 authority  3 market_cfg  4 instructions sysvar
///  5 taker  6 maker  7 taker_fill(w)  8 maker_fill(w)  9 taker_nonce  10 maker_nonce
///  11 usdc_mint  12 taker_outcome_mint  13 other_mint
///  14 taker_usdc(w)  15 taker_outcome(w)  16 maker_usdc(w)  17 maker_outcome(w) (maker's own outcome)
///  18 treasury_usdc(w)  19 token_program  20 system_program
///  merge only: 21 pm_program  22 pm_market  23 pm_vault(w)  24 auth_yes(w)  25 auth_no(w)  26 auth_usdc(w)
fn fill(program_id: &Pubkey, a: &[AccountInfo], d: &[u8]) -> ProgramResult {
    let taker_o = Order::unpack(d).ok_or(E::BadData)?;
    let maker_o = Order::unpack(d.get(ORDER_LEN..).ok_or(E::BadData)?).ok_or(E::BadData)?;
    let size = u64_at(d, 2 * ORDER_LEN)?;
    let kind = *d.get(2 * ORDER_LEN + 8).ok_or(E::BadData)?;
    if size == 0 {
        return Err(E::BadData.into());
    }

    let operator = acc(a, 0)?;
    let config = load_config(program_id, acc(a, 1)?)?;
    if !operator.is_signer || *operator.key != config.operator {
        return Err(E::Unauthorized.into());
    }
    let authority = acc(a, 2)?;
    let auth_bump = check_pda(program_id, authority, &[AUTHORITY_SEED])?;
    let auth_seeds: &[&[u8]] = &[AUTHORITY_SEED, &[auth_bump]];
    let market = load_market(program_id, acc(a, 3)?)?;
    if config.paused || market.paused {
        return Err(E::Paused.into());
    }
    let ix_sysvar = acc(a, 4)?;
    let (taker, maker) = (acc(a, 5)?, acc(a, 6)?);
    if taker.key == maker.key {
        return Err(E::Unauthorized.into()); // no self-trade
    }
    let system = acc(a, 20)?;
    if *system.key != system_program::ID || *acc(a, 19)?.key != TOKEN_PROGRAM {
        return Err(E::BadData.into());
    }
    let now = Clock::get()?.unix_timestamp;
    let tst = check_order(program_id, &taker_o, taker, ix_sysvar, acc(a, 9)?, acc(a, 7)?, operator, system, &market, now)?;
    let mst = check_order(program_id, &maker_o, maker, ix_sysvar, acc(a, 10)?, acc(a, 8)?, operator, system, &market, now)?;

    let (usdc_mint, o_mint, other_mint) = (acc(a, 11)?, acc(a, 12)?, acc(a, 13)?);
    if *o_mint.key != mint_of(&market, taker_o.outcome) || *other_mint.key != mint_of(&market, if taker_o.outcome == Outcome::Yes { Outcome::No } else { Outcome::Yes }) {
        return Err(E::BadMarket.into());
    }
    let (taker_usdc, taker_out, maker_usdc, maker_out, treasury) = (acc(a, 14)?, acc(a, 15)?, acc(a, 16)?, acc(a, 17)?, acc(a, 18)?);
    let tp = acc(a, 19)?;
    token(taker_usdc, usdc_mint.key, taker.key)?;
    token(taker_out, o_mint.key, taker.key)?;
    token(maker_usdc, usdc_mint.key, maker.key)?;
    if *treasury.key != config.treasury {
        return Err(E::BadTokenAccount.into());
    }

    match kind {
        // normal: same outcome, opposite sides; executes at the maker's price
        0 => {
            if maker_o.outcome != taker_o.outcome || maker_o.side == taker_o.side {
                return Err(E::BadKind.into());
            }
            token(maker_out, o_mint.key, maker.key)?;
            let p = maker_o.price;
            let crossed = match taker_o.side {
                Side::Buy => p <= taker_o.price,
                Side::Sell => p >= taker_o.price,
            };
            if !crossed {
                return Err(E::PriceNotCrossed.into());
            }
            let usdc = notional(size, p, true);
            let f = fee(usdc, config.fee_bps);
            match taker_o.side {
                Side::Buy => {
                    transfer(tp, taker_usdc, usdc_mint, maker_usdc, authority, usdc, auth_seeds)?;
                    transfer(tp, maker_out, o_mint, taker_out, authority, size, auth_seeds)?;
                    transfer(tp, taker_usdc, usdc_mint, treasury, authority, f, auth_seeds)?;
                }
                Side::Sell => {
                    transfer(tp, taker_out, o_mint, maker_out, authority, size, auth_seeds)?;
                    transfer(tp, maker_usdc, usdc_mint, taker_usdc, authority, usdc - f, auth_seeds)?;
                    transfer(tp, maker_usdc, usdc_mint, treasury, authority, f, auth_seeds)?;
                }
            }
        }
        // merge: a YES seller and a NO seller; the pair redeems for 1 USDC through pm-AMM
        1 => {
            if taker_o.side != Side::Sell || maker_o.side != Side::Sell || maker_o.outcome == taker_o.outcome {
                return Err(E::BadKind.into());
            }
            if taker_o.price as u16 + maker_o.price as u16 > 100 {
                return Err(E::PriceNotCrossed.into());
            }
            token(maker_out, other_mint.key, maker.key)?;
            let (pm, pm_market, vault, auth_yes, auth_no, auth_usdc) = (acc(a, 21)?, acc(a, 22)?, acc(a, 23)?, acc(a, 24)?, acc(a, 25)?, acc(a, 26)?);
            if *pm.key != PM_AMM_ID || *pm_market.key != market.pm_market {
                return Err(E::BadMarket.into());
            }
            token(auth_yes, &market.yes_mint, authority.key)?;
            token(auth_no, &market.no_mint, authority.key)?;
            token(auth_usdc, usdc_mint.key, authority.key)?;
            let (auth_o, auth_other) = if taker_o.outcome == Outcome::Yes { (auth_yes, auth_no) } else { (auth_no, auth_yes) };
            let (yes_mint, no_mint) = if taker_o.outcome == Outcome::Yes { (o_mint, other_mint) } else { (other_mint, o_mint) };
            transfer(tp, taker_out, o_mint, auth_o, authority, size, auth_seeds)?;
            transfer(tp, maker_out, other_mint, auth_other, authority, size, auth_seeds)?;
            let before = token(auth_usdc, usdc_mint.key, authority.key)?.amount;
            let mut data = Vec::with_capacity(16);
            data.extend_from_slice(&[157, 102, 125, 192, 31, 48, 165, 114]); // redeem_pair
            data.extend_from_slice(&size.to_le_bytes());
            let ix = Instruction {
                program_id: PM_AMM_ID,
                accounts: alloc::vec![
                    AccountMeta::new(*authority.key, true),
                    AccountMeta::new_readonly(*pm_market.key, false),
                    AccountMeta::new_readonly(*usdc_mint.key, false),
                    AccountMeta::new(*yes_mint.key, false),
                    AccountMeta::new(*no_mint.key, false),
                    AccountMeta::new(*vault.key, false),
                    AccountMeta::new(*auth_yes.key, false),
                    AccountMeta::new(*auth_no.key, false),
                    AccountMeta::new(*auth_usdc.key, false),
                    AccountMeta::new_readonly(TOKEN_PROGRAM, false),
                ],
                data,
            };
            invoke_signed(
                &ix,
                &[authority.clone(), pm_market.clone(), usdc_mint.clone(), yes_mint.clone(), no_mint.clone(), vault.clone(), auth_yes.clone(), auth_no.clone(), auth_usdc.clone(), tp.clone(), pm.clone()],
                &[auth_seeds],
            )?;
            let got = token(auth_usdc, usdc_mint.key, authority.key)?.amount.checked_sub(before).ok_or(E::NothingOut)?;
            if got != size {
                return Err(E::NothingOut.into()); // 1 pair must redeem for exactly 1 USDC
            }
            let maker_gets = notional(size, maker_o.price, false);
            let taker_gross = size - maker_gets;
            let f = fee(taker_gross, config.fee_bps);
            // taker's own floor: 100 - maker price >= taker limit (checked above); pay out
            transfer(tp, auth_usdc, usdc_mint, maker_usdc, authority, maker_gets, auth_seeds)?;
            transfer(tp, auth_usdc, usdc_mint, taker_usdc, authority, taker_gross - f, auth_seeds)?;
            transfer(tp, auth_usdc, usdc_mint, treasury, authority, f, auth_seeds)?;
        }
        _ => return Err(E::BadKind.into()),
    }

    add_fill(acc(a, 7)?, tst, &taker_o, size)?;
    add_fill(acc(a, 8)?, mst, &maker_o, size)?;
    Ok(())
}

/// 6 amm_fill: the taker order against pm-AMM. The program measures exactly
/// what the swap produced and pays all of it to the taker, after checking it
/// against the signed limit price (per share, before the AMM's 2% fee).
///
/// accounts:
///  0 operator(s,w)  1 config  2 authority(w)  3 market_cfg  4 instructions sysvar
///  5 taker  6 taker_fill(w)  7 taker_nonce  8 usdc_mint  9 yes_mint(w)  10 no_mint(w)
///  11 taker_usdc(w)  12 taker_outcome(w)  13 pm_program  14 pm_market(w)  15 pm_vault(w)
///  16 auth_usdc(w)  17 auth_yes(w)  18 auth_no(w)  19 dao_usdc(w)  20 creator_usdc(w)
///  21 token_program  22 system_program
fn amm_fill(program_id: &Pubkey, a: &[AccountInfo], d: &[u8]) -> ProgramResult {
    let o = Order::unpack(d).ok_or(E::BadData)?;
    let amount_in = u64_at(d, ORDER_LEN)?;
    let min_out = u64_at(d, ORDER_LEN + 8)?;
    if amount_in == 0 {
        return Err(E::BadData.into());
    }
    let operator = acc(a, 0)?;
    let config = load_config(program_id, acc(a, 1)?)?;
    if !operator.is_signer || *operator.key != config.operator {
        return Err(E::Unauthorized.into());
    }
    let authority = acc(a, 2)?;
    let auth_bump = check_pda(program_id, authority, &[AUTHORITY_SEED])?;
    let auth_seeds: &[&[u8]] = &[AUTHORITY_SEED, &[auth_bump]];
    let market = load_market(program_id, acc(a, 3)?)?;
    if config.paused || market.paused {
        return Err(E::Paused.into());
    }
    let (ix_sysvar, taker, fill_acct, system) = (acc(a, 4)?, acc(a, 5)?, acc(a, 6)?, acc(a, 22)?);
    if *system.key != system_program::ID || *acc(a, 21)?.key != TOKEN_PROGRAM {
        return Err(E::BadData.into());
    }
    let now = Clock::get()?.unix_timestamp;
    let st = check_order(program_id, &o, taker, ix_sysvar, acc(a, 7)?, fill_acct, operator, system, &market, now)?;
    let remaining = o.size.checked_sub(st.filled).ok_or(E::Overfill)?;
    if remaining == 0 {
        return Err(E::Overfill.into());
    }
    match o.side {
        // the operator may spend at most what the signature allows for the remaining shares:
        // amount_in * 0.98 (after the AMM fee) <= remaining * price / 100
        Side::Buy => {
            if amount_in as u128 * 98 > o.price as u128 * remaining as u128 {
                return Err(E::LimitBreached.into());
            }
        }
        Side::Sell => {
            if amount_in > remaining {
                return Err(E::Overfill.into());
            }
        }
    }

    let (usdc_mint, yes_mint, no_mint) = (acc(a, 8)?, acc(a, 9)?, acc(a, 10)?);
    if *yes_mint.key != market.yes_mint || *no_mint.key != market.no_mint {
        return Err(E::BadMarket.into());
    }
    let o_mint = if o.outcome == Outcome::Yes { yes_mint } else { no_mint };
    let (taker_usdc, taker_out) = (acc(a, 11)?, acc(a, 12)?);
    token(taker_usdc, usdc_mint.key, taker.key)?;
    token(taker_out, o_mint.key, taker.key)?;
    let (pm, pm_market, vault, auth_usdc, auth_yes, auth_no, dao, creator, tp) =
        (acc(a, 13)?, acc(a, 14)?, acc(a, 15)?, acc(a, 16)?, acc(a, 17)?, acc(a, 18)?, acc(a, 19)?, acc(a, 20)?, acc(a, 21)?);
    if *pm.key != PM_AMM_ID || *pm_market.key != market.pm_market {
        return Err(E::BadMarket.into());
    }
    token(auth_usdc, usdc_mint.key, authority.key)?;
    token(auth_yes, &market.yes_mint, authority.key)?;
    token(auth_no, &market.no_mint, authority.key)?;
    let auth_o = if o.outcome == Outcome::Yes { auth_yes } else { auth_no };

    // direction: UsdcToYes 0, UsdcToNo 1, YesToUsdc 2, NoToUsdc 3
    let (direction, from_user, in_mint, auth_in, out_acct) = match (o.side, o.outcome) {
        (Side::Buy, Outcome::Yes) => (0u8, taker_usdc, usdc_mint, auth_usdc, auth_o),
        (Side::Buy, Outcome::No) => (1u8, taker_usdc, usdc_mint, auth_usdc, auth_o),
        (Side::Sell, Outcome::Yes) => (2u8, taker_out, o_mint, auth_o, auth_usdc),
        (Side::Sell, Outcome::No) => (3u8, taker_out, o_mint, auth_o, auth_usdc),
    };
    transfer(tp, from_user, in_mint, auth_in, authority, amount_in, auth_seeds)?;
    let before = TokenView::unpack(&out_acct.try_borrow_data()?)?.amount;
    let mut data = Vec::with_capacity(25);
    data.extend_from_slice(&[248, 198, 158, 145, 225, 117, 135, 200]); // swap
    data.push(direction);
    data.extend_from_slice(&amount_in.to_le_bytes());
    data.extend_from_slice(&min_out.to_le_bytes());
    let ix = Instruction {
        program_id: PM_AMM_ID,
        accounts: alloc::vec![
            AccountMeta::new(*authority.key, true),
            AccountMeta::new(*pm_market.key, false),
            AccountMeta::new_readonly(*usdc_mint.key, false),
            AccountMeta::new(*yes_mint.key, false),
            AccountMeta::new(*no_mint.key, false),
            AccountMeta::new(*vault.key, false),
            AccountMeta::new(*auth_usdc.key, false),
            AccountMeta::new(*auth_yes.key, false),
            AccountMeta::new(*auth_no.key, false),
            AccountMeta::new(*dao.key, false),
            AccountMeta::new(*creator.key, false),
            AccountMeta::new_readonly(TOKEN_PROGRAM, false),
        ],
        data,
    };
    invoke_signed(
        &ix,
        &[authority.clone(), pm_market.clone(), usdc_mint.clone(), yes_mint.clone(), no_mint.clone(), vault.clone(), auth_usdc.clone(), auth_yes.clone(), auth_no.clone(), dao.clone(), creator.clone(), tp.clone(), pm.clone()],
        &[auth_seeds],
    )?;
    let out = TokenView::unpack(&out_acct.try_borrow_data()?)?.amount.checked_sub(before).ok_or(E::NothingOut)?;
    if out == 0 || out < min_out {
        return Err(E::NothingOut.into());
    }

    // the signed limit, per share before the 2% AMM fee
    let p = o.price as u128;
    let (shares, ok) = match o.side {
        // paid amount_in for `out` shares: amount_in * 0.98 / out <= p / 100
        Side::Buy => (out, amount_in as u128 * 98 <= p * out as u128),
        // got `out` USDC for amount_in shares: out / 0.98 / amount_in >= p / 100
        Side::Sell => (amount_in, out as u128 * 10_000 >= p * amount_in as u128 * 98),
    };
    if !ok {
        return Err(E::LimitBreached.into());
    }
    let out_mint = if o.side == Side::Buy { o_mint } else { usdc_mint };
    let to = if o.side == Side::Buy { taker_out } else { taker_usdc };
    transfer(tp, out_acct, out_mint, to, authority, out, auth_seeds)?;
    // a buy can return a hair more than the remaining size at a better-than-limit price:
    // the taker keeps it and the order simply counts as fully filled
    add_fill(fill_acct, st, &o, shares.min(remaining))?;
    let _ = invoke; // (plain invoke unused: every CPI is signed by the authority PDA)
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::order::*;

    #[test]
    fn golden_vectors_match_typescript() {
        let raw = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages/shared/test/order-vectors.json")).unwrap();
        let v: serde_json::Value = serde_json::from_str(&raw).unwrap();
        for c in v.as_array().unwrap() {
            let o = &c["order"];
            let order = Order {
                side: if o["side"] == "BUY" { Side::Buy } else { Side::Sell },
                outcome: if o["outcome"] == "YES" { Outcome::Yes } else { Outcome::No },
                size: o["size"].as_str().unwrap().parse().unwrap(),
                price: o["price"].as_u64().unwrap() as u8,
                market_id: o["marketId"].as_u64().unwrap(),
                expiry: o["expiry"].as_i64().unwrap(),
                nonce: o["nonce"].as_u64().unwrap() as u32,
                salt: o["salt"].as_u64().unwrap() as u32,
            };
            assert_eq!(order.message(), c["message"].as_str().unwrap());
            let hex: String = order.hash().iter().map(|b| format!("{b:02x}")).collect();
            assert_eq!(hex, c["hash"].as_str().unwrap());
            let mut packed = Vec::new();
            order.pack(&mut packed);
            assert_eq!(packed.len(), ORDER_LEN);
            if order.market_id != 0 && order.size >= SHARE_UNIT {
                assert_eq!(Order::unpack(&packed), Some(order));
            }
        }
    }

    #[test]
    fn unpack_rejects_bad_fields() {
        let o = Order { side: Side::Buy, outcome: Outcome::Yes, size: 5_000_000, price: 50, market_id: 20, expiry: 1, nonce: 0, salt: 1 };
        let mut p = Vec::new();
        o.pack(&mut p);
        let mut bad = p.clone();
        bad[10] = 0; // price 0
        assert!(Order::unpack(&bad).is_none());
        let mut bad = p.clone();
        bad[10] = 100;
        assert!(Order::unpack(&bad).is_none());
        let mut bad = p.clone();
        bad[0] = 7; // side
        assert!(Order::unpack(&bad).is_none());
        assert!(Order::unpack(&p[..ORDER_LEN - 1]).is_none());
    }

    #[test]
    fn fee_and_notional_round_correctly() {
        assert_eq!(notional(1_500_001, 1, true), 15_001);
        assert_eq!(notional(1_500_001, 1, false), 15_000);
        assert_eq!(fee(3_500_000, 100), 35_000);
        assert_eq!(fee(1, 100), 1); // rounds up: never zero on a non-zero trade
        assert_eq!(fee(0, 100), 0);
    }

    #[test]
    fn amm_limit_math() {
        // buy: paid 5.9 USDC (fee incl.) for 10 shares → 57.82¢ before fee: ok at 58¢, not at 57¢
        let (amount_in, out) = (5_900_000u128, 10_000_000u128);
        assert!(amount_in * 98 <= 58 * out);
        assert!(!(amount_in * 98 <= 57 * out));
        // sell: got 3.92 USDC for 7 shares → 57.14¢ before fee
        let (out, k) = (3_920_000u128, 7_000_000u128);
        assert!(out * 10_000 >= 57 * k * 98);
        assert!(!(out * 10_000 >= 58 * k * 98));
    }
}
