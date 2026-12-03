//! Signed order: the same format as packages/shared/src/orders.ts and
//! engine/src/order.rs (golden vectors in packages/shared/test/order-vectors.json).

extern crate alloc;
use alloc::{format, string::String};

pub const SHARE_UNIT: u64 = 1_000_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Buy,
    Sell,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Yes,
    No,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Order {
    pub side: Side,
    pub outcome: Outcome,
    /// shares, raw 6-decimal units
    pub size: u64,
    /// limit price in cents, 1..=99
    pub price: u8,
    pub market_id: u64,
    pub expiry: i64,
    pub nonce: u32,
    pub salt: u32,
}

/// Bytes of an order inside instruction data.
pub const ORDER_LEN: usize = 1 + 1 + 8 + 1 + 8 + 8 + 4 + 4;

impl Order {
    pub fn unpack(d: &[u8]) -> Option<Order> {
        if d.len() < ORDER_LEN {
            return None;
        }
        let side = match d[0] {
            0 => Side::Buy,
            1 => Side::Sell,
            _ => return None,
        };
        let outcome = match d[1] {
            0 => Outcome::Yes,
            1 => Outcome::No,
            _ => return None,
        };
        let u64at = |i: usize| u64::from_le_bytes(d[i..i + 8].try_into().unwrap());
        let o = Order {
            side,
            outcome,
            size: u64at(2),
            price: d[10],
            market_id: u64at(11),
            expiry: i64::from_le_bytes(d[19..27].try_into().unwrap()),
            nonce: u32::from_le_bytes(d[27..31].try_into().unwrap()),
            salt: u32::from_le_bytes(d[31..35].try_into().unwrap()),
        };
        if o.price < 1 || o.price > 99 || o.size < SHARE_UNIT || o.market_id == 0 {
            return None;
        }
        Some(o)
    }

    pub fn pack(&self, out: &mut alloc::vec::Vec<u8>) {
        out.push(match self.side {
            Side::Buy => 0,
            Side::Sell => 1,
        });
        out.push(match self.outcome {
            Outcome::Yes => 0,
            Outcome::No => 1,
        });
        out.extend_from_slice(&self.size.to_le_bytes());
        out.push(self.price);
        out.extend_from_slice(&self.market_id.to_le_bytes());
        out.extend_from_slice(&self.expiry.to_le_bytes());
        out.extend_from_slice(&self.nonce.to_le_bytes());
        out.extend_from_slice(&self.salt.to_le_bytes());
    }

    /// The exact text the wallet signed.
    pub fn message(&self) -> String {
        format!(
            "Hypeline v1 {} {}.{:06} {} @{}c m{} e{} n{} s{}",
            match self.side {
                Side::Buy => "BUY",
                Side::Sell => "SELL",
            },
            self.size / SHARE_UNIT,
            self.size % SHARE_UNIT,
            match self.outcome {
                Outcome::Yes => "YES",
                Outcome::No => "NO",
            },
            self.price,
            self.market_id,
            self.expiry,
            self.nonce,
            self.salt
        )
    }

    /// sha256(message): the order id (and the seed of its fill-tracking PDA).
    pub fn hash(&self) -> [u8; 32] {
        solana_program::hash::hash(self.message().as_bytes()).to_bytes()
    }
}

/// USDC raw for `shares` at `price` cents.
pub fn notional(shares: u64, price: u8, round_up: bool) -> u64 {
    let num = shares as u128 * price as u128;
    let q = num / 100;
    (if round_up && num % 100 != 0 { q + 1 } else { q }) as u64
}

/// Taker fee, rounded up.
pub fn fee(usdc: u64, bps: u16) -> u64 {
    let num = usdc as u128 * bps as u128;
    ((num + 9_999) / 10_000) as u64
}
