//! Order format shared with `packages/shared/src/orders.ts`.
//! The signed message and hash must match the TypeScript implementation byte
//! for byte (checked against `packages/shared/test/order-vectors.json`).

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const ORDER_VERSION: u32 = 1;
pub const MIN_PRICE: u8 = 1;
pub const MAX_PRICE: u8 = 99;
pub const SHARE_UNIT: u64 = 1_000_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum Side {
    Buy,
    Sell,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum Outcome {
    Yes,
    No,
}

impl Outcome {
    pub fn other(self) -> Outcome {
        match self {
            Outcome::Yes => Outcome::No,
            Outcome::No => Outcome::Yes,
        }
    }
}

/// Time in force.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "UPPERCASE")]
pub enum Tif {
    /// Rest until filled, cancelled or expired.
    #[default]
    Gtc,
    /// Fill what is possible now, cancel the rest.
    Ioc,
    /// Fill completely now or do nothing.
    Fok,
}

/// The fields the user signs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderFields {
    pub side: Side,
    pub outcome: Outcome,
    /// Shares, raw 6-decimal units (string in JSON to keep full u64 precision).
    #[serde(with = "u64_string")]
    pub size: u64,
    /// Limit price in cents, 1..=99.
    pub price: u8,
    pub market_id: u64,
    pub expiry: i64,
    pub nonce: u32,
    pub salt: u32,
}

fn fmt_side(s: Side) -> &'static str {
    match s {
        Side::Buy => "BUY",
        Side::Sell => "SELL",
    }
}
fn fmt_outcome(o: Outcome) -> &'static str {
    match o {
        Outcome::Yes => "YES",
        Outcome::No => "NO",
    }
}

/// Raw 6-decimal shares → "20.000000".
pub fn format_shares(raw: u64) -> String {
    format!("{}.{:06}", raw / SHARE_UNIT, raw % SHARE_UNIT)
}

impl OrderFields {
    /// The exact text the wallet signs (mirror of `orderMessage` in TypeScript).
    pub fn message(&self) -> String {
        format!(
            "Hypeline v{} {} {} {} @{}c m{} e{} n{} s{}",
            ORDER_VERSION,
            fmt_side(self.side),
            format_shares(self.size),
            fmt_outcome(self.outcome),
            self.price,
            self.market_id,
            self.expiry,
            self.nonce,
            self.salt
        )
    }

    /// sha256(message), lowercase hex: the order id.
    pub fn hash(&self) -> String {
        let d = Sha256::digest(self.message().as_bytes());
        d.iter().map(|b| format!("{b:02x}")).collect()
    }

    pub fn validate(&self, now: i64) -> Result<(), &'static str> {
        if !(MIN_PRICE..=MAX_PRICE).contains(&self.price) {
            return Err("bad_price");
        }
        if self.size < SHARE_UNIT {
            return Err("bad_size");
        }
        if self.market_id == 0 {
            return Err("bad_market");
        }
        if self.expiry <= now {
            return Err("expired");
        }
        Ok(())
    }
}

/// USDC raw units for `shares` at `price` cents; rounding direction chosen by the caller.
pub fn notional(shares: u64, price: u8, round_up: bool) -> u64 {
    let num = shares as u128 * price as u128;
    let q = num / 100;
    (if round_up && num % 100 != 0 { q + 1 } else { q }) as u64
}

pub mod u64_string {
    use serde::{de, Deserialize, Deserializer, Serializer};
    pub fn serialize<S: Serializer>(v: &u64, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&v.to_string())
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<u64, D::Error> {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum N {
            S(String),
            U(u64),
        }
        match N::deserialize(d)? {
            N::S(s) => s.parse().map_err(de::Error::custom),
            N::U(u) => Ok(u),
        }
    }
}
