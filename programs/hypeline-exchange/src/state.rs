//! Account layouts (fixed-size, little-endian).

use solana_program::{program_error::ProgramError, pubkey::Pubkey};

pub const CONFIG_SEED: &[u8] = b"config";
pub const AUTHORITY_SEED: &[u8] = b"authority";
pub const MARKET_SEED: &[u8] = b"market";
pub const NONCE_SEED: &[u8] = b"nonce";
pub const FILL_SEED: &[u8] = b"fill";

/// Global settings. admin may register / pause markets; operator submits fills.
pub struct Config {
    pub admin: Pubkey,
    pub operator: Pubkey,
    /// mUSDC token account receiving taker fees
    pub treasury: Pubkey,
    pub fee_bps: u16,
    pub paused: bool,
    pub bump: u8,
}
impl Config {
    pub const LEN: usize = 32 * 3 + 2 + 1 + 1;
    pub fn unpack(d: &[u8]) -> Result<Self, ProgramError> {
        if d.len() < Self::LEN {
            return Err(ProgramError::UninitializedAccount);
        }
        Ok(Self {
            admin: Pubkey::new_from_array(d[0..32].try_into().unwrap()),
            operator: Pubkey::new_from_array(d[32..64].try_into().unwrap()),
            treasury: Pubkey::new_from_array(d[64..96].try_into().unwrap()),
            fee_bps: u16::from_le_bytes([d[96], d[97]]),
            paused: d[98] != 0,
            bump: d[99],
        })
    }
    pub fn pack(&self, d: &mut [u8]) {
        d[0..32].copy_from_slice(self.admin.as_ref());
        d[32..64].copy_from_slice(self.operator.as_ref());
        d[64..96].copy_from_slice(self.treasury.as_ref());
        d[96..98].copy_from_slice(&self.fee_bps.to_le_bytes());
        d[98] = self.paused as u8;
        d[99] = self.bump;
    }
}

/// A Hypeline market bound to its pm-AMM market and outcome mints.
pub struct MarketCfg {
    pub market_id: u64,
    pub pm_market: Pubkey,
    pub yes_mint: Pubkey,
    pub no_mint: Pubkey,
    pub paused: bool,
    pub bump: u8,
}
impl MarketCfg {
    pub const LEN: usize = 8 + 32 * 3 + 1 + 1;
    pub fn unpack(d: &[u8]) -> Result<Self, ProgramError> {
        if d.len() < Self::LEN {
            return Err(ProgramError::UninitializedAccount);
        }
        Ok(Self {
            market_id: u64::from_le_bytes(d[0..8].try_into().unwrap()),
            pm_market: Pubkey::new_from_array(d[8..40].try_into().unwrap()),
            yes_mint: Pubkey::new_from_array(d[40..72].try_into().unwrap()),
            no_mint: Pubkey::new_from_array(d[72..104].try_into().unwrap()),
            paused: d[104] != 0,
            bump: d[105],
        })
    }
    pub fn pack(&self, d: &mut [u8]) {
        d[0..8].copy_from_slice(&self.market_id.to_le_bytes());
        d[8..40].copy_from_slice(self.pm_market.as_ref());
        d[40..72].copy_from_slice(self.yes_mint.as_ref());
        d[72..104].copy_from_slice(self.no_mint.as_ref());
        d[104] = self.paused as u8;
        d[105] = self.bump;
    }
}

/// Per-order fill tracking: filled shares (raw) and an on-chain cancel flag.
pub struct FillState {
    pub filled: u64,
    pub cancelled: bool,
    pub bump: u8,
}
impl FillState {
    pub const LEN: usize = 8 + 1 + 1;
    pub fn unpack(d: &[u8]) -> Self {
        if d.len() < Self::LEN {
            return Self { filled: 0, cancelled: false, bump: 0 };
        }
        Self { filled: u64::from_le_bytes(d[0..8].try_into().unwrap()), cancelled: d[8] != 0, bump: d[9] }
    }
    pub fn pack(&self, d: &mut [u8]) {
        d[0..8].copy_from_slice(&self.filled.to_le_bytes());
        d[8] = self.cancelled as u8;
        d[9] = self.bump;
    }
}

/// A user's cancel-all generation. Orders signed with a lower nonce are dead.
pub const NONCE_LEN: usize = 4 + 1;

/// Minimal SPL token account view (mint, owner, amount).
pub struct TokenView {
    pub mint: Pubkey,
    pub owner: Pubkey,
    pub amount: u64,
}
impl TokenView {
    pub fn unpack(d: &[u8]) -> Result<Self, ProgramError> {
        if d.len() < 165 {
            return Err(ProgramError::InvalidAccountData);
        }
        Ok(Self {
            mint: Pubkey::new_from_array(d[0..32].try_into().unwrap()),
            owner: Pubkey::new_from_array(d[32..64].try_into().unwrap()),
            amount: u64::from_le_bytes(d[64..72].try_into().unwrap()),
        })
    }
}
