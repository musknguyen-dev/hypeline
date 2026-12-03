//! Hypeline exchange: on-chain settlement for the Hypeline order book.
//!
//! Users approve ONE program address (the `authority` PDA) as SPL delegate on
//! their mUSDC / YES / NO token accounts. The program only ever moves those
//! funds inside a fill that both wallets signed:
//!
//! - every order is a short UTF-8 message signed with the user's wallet
//!   (`packages/shared/src/orders.ts`); the program rebuilds the exact bytes
//!   from the order fields and requires a matching ed25519 signature-verify
//!   instruction in the same transaction (instruction introspection)
//! - limit prices, sizes, expiry, the user's cancel-all nonce and market pauses
//!   are enforced here, and the filled amount of every order is tracked in a
//!   PDA (no replay, no overfill); users can cancel an order on-chain
//! - `fill` settles a taker against a maker atomically (normal, or merge: a YES
//!   seller + a NO seller redeem the pair through pm-AMM `redeem_pair`)
//! - `amm_fill` routes a taker order through pm-AMM `swap` and pays out the
//!   exact amount the swap produced, measured on-chain, after checking it
//!   against the signed limit
//! The operator (Hypeline's keeper) only submits transactions and pays fees.

pub mod order;
pub mod state;

#[cfg(not(feature = "no-entrypoint"))]
mod entrypoint;
pub mod processor;

solana_program::declare_id!("DKBKuburf46ppdQ9SS1AP5nDkzxGd2GH5to1drLdSngA");

/// pm-AMM program (devnet).
pub const PM_AMM_ID: solana_program::pubkey::Pubkey = solana_program::pubkey!("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
