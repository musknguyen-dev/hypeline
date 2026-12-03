//! Matching core: one book per (market, outcome), price-time priority.
//!
//! Liquidity a taker can hit, best effective price first:
//! - BUY  outcome O:  O asks, and the AMM ladder (Node quotes it from pm-AMM).
//! - SELL outcome O:  O bids, "merge" against the other outcome's asks
//!   (YES seller @ (100-q) + NO seller @ q → keeper redeems the pair for 1 USDC),
//!   and the AMM ladder.
//! Book fills pay the taker fee on top; AMM ladder prices already include the
//! pm-AMM fee in their effective cost. The taker's limit applies to the price
//! per share before fees, for every source.
//!
//! Matching is optimistic: fills reduce maker size immediately and Node settles
//! them on-chain; if a settlement fails Node restores the maker via `restore`.

use std::collections::{BTreeMap, HashMap, VecDeque};

use serde::{Deserialize, Serialize};

use crate::order::{OrderFields, Outcome, Side, Tif};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Resting {
    pub hash: String,
    pub maker: String,
    pub market_id: u64,
    pub outcome: Outcome,
    pub side: Side,
    pub price: u8,
    #[serde(with = "crate::order::u64_string")]
    pub size: u64,
    #[serde(with = "crate::order::u64_string")]
    pub remaining: u64,
    pub expiry: i64,
    pub seq: u64,
}

/// One rung of the AMM's price ladder for the taker's outcome and side.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AmmLevel {
    /// Marginal price per share before fees, in cents.
    pub price: u8,
    /// Effective price per share in 1/10_000 USDC, fees included
    /// (cost for a buyer, proceeds for a seller).
    pub eff_bps: u32,
    /// Shares available on this rung (raw units).
    #[serde(with = "crate::order::u64_string")]
    pub size: u64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum FillKind {
    /// Taker and maker trade the same outcome (one buys, one sells).
    Normal,
    /// Taker sells one outcome, maker sells the other; the pair is redeemed.
    Merge,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Fill {
    pub kind: FillKind,
    pub maker_hash: String,
    pub maker: String,
    pub maker_outcome: Outcome,
    pub maker_side: Side,
    /// Execution price for the maker (its own limit), cents.
    pub maker_price: u8,
    /// Execution price for the taker in the taker's outcome, cents.
    pub taker_price: u8,
    #[serde(with = "crate::order::u64_string")]
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AmmFill {
    pub price: u8,
    pub eff_bps: u32,
    #[serde(with = "crate::order::u64_string")]
    pub size: u64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Filled,
    Partial,
    Resting,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MatchResult {
    pub hash: String,
    pub status: Status,
    pub fills: Vec<Fill>,
    pub amm: Vec<AmmFill>,
    #[serde(with = "crate::order::u64_string")]
    pub filled: u64,
    /// Size left resting on the book (0 for IOC/FOK or when fully filled).
    #[serde(with = "crate::order::u64_string")]
    pub rested: u64,
    pub seq: Option<u64>,
    /// Resting orders found expired (and removed) while matching.
    pub expired: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TakerOrder {
    #[serde(flatten)]
    pub fields: OrderFields,
    pub hash: String,
    pub maker: String,
    #[serde(default)]
    pub tif: Tif,
    #[serde(default)]
    pub post_only: bool,
    /// AMM ladder for this outcome/side (empty: book only).
    #[serde(default)]
    pub amm: Vec<AmmLevel>,
}

type Levels = BTreeMap<u8, VecDeque<Resting>>;

#[derive(Debug, Default, Clone)]
pub struct MarketBook {
    bids: [Levels; 2],
    asks: [Levels; 2],
    pub halted: bool,
}

const fn oi(o: Outcome) -> usize {
    match o {
        Outcome::Yes => 0,
        Outcome::No => 1,
    }
}

impl MarketBook {
    fn levels_mut(&mut self, outcome: Outcome, side: Side) -> &mut Levels {
        match side {
            Side::Buy => &mut self.bids[oi(outcome)],
            Side::Sell => &mut self.asks[oi(outcome)],
        }
    }
    fn levels(&self, outcome: Outcome, side: Side) -> &Levels {
        match side {
            Side::Buy => &self.bids[oi(outcome)],
            Side::Sell => &self.asks[oi(outcome)],
        }
    }
}

/// Where the next unit of a taker order would come from.
#[derive(Debug, Clone, Copy)]
enum Source {
    /// (outcome, side) of the resting book, level price, fill kind.
    Book { outcome: Outcome, side: Side, price: u8, kind: FillKind },
    Amm(usize),
}

pub struct Engine {
    markets: HashMap<u64, MarketBook>,
    /// hash → (market, outcome, side, price)
    index: HashMap<String, (u64, Outcome, Side, u8)>,
    seq: u64,
    pub taker_fee_bps: u32,
}

impl Default for Engine {
    fn default() -> Self {
        Self::new(100)
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Level {
    pub price: u8,
    #[serde(with = "crate::order::u64_string")]
    pub size: u64,
    pub orders: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct BookSide {
    pub bids: Vec<Level>,
    pub asks: Vec<Level>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BookSnapshot {
    pub market_id: u64,
    pub halted: bool,
    pub yes: BookSide,
    pub no: BookSide,
}

impl Engine {
    pub fn new(taker_fee_bps: u32) -> Self {
        Self { markets: HashMap::new(), index: HashMap::new(), seq: 0, taker_fee_bps }
    }

    fn book_eff_bps(&self, price: u8, buy: bool) -> u64 {
        let p = price as u64 * 100; // cents → bps of 1 USDC
        if buy {
            p * (10_000 + self.taker_fee_bps as u64) / 10_000
        } else {
            p * (10_000 - self.taker_fee_bps as u64) / 10_000
        }
    }

    /// Best resting order at the best acceptable level of `levels`, skipping the taker's own orders.
    /// Returns the level price.
    fn best_level(levels: &Levels, ascending: bool, ok: impl Fn(u8) -> bool, taker: &str, now: i64) -> Option<u8> {
        let mut it: Box<dyn Iterator<Item = (&u8, &VecDeque<Resting>)>> =
            if ascending { Box::new(levels.iter()) } else { Box::new(levels.iter().rev()) };
        it.find(|(p, q)| ok(**p) && q.iter().any(|r| r.maker != taker && r.expiry > now)).map(|(p, _)| *p)
    }

    /// Choose the best source for the next unit, or None if nothing acceptable remains.
    fn next_source(&self, book: &MarketBook, t: &TakerOrder, amm: &[AmmLevel], amm_i: usize, now: i64) -> Option<(Source, u64)> {
        let f = &t.fields;
        let limit = f.price;
        let buy = f.side == Side::Buy;
        let mut best: Option<(Source, u64)> = None; // (source, effective bps)
        let mut consider = |src: Source, eff: u64| {
            let better = match best {
                None => true,
                // buyer wants the lowest cost, seller the highest proceeds; ties: book first (it came first)
                Some((_, b)) => if buy { eff < b } else { eff > b },
            };
            if better {
                best = Some((src, eff));
            }
        };
        if buy {
            if let Some(p) = Self::best_level(book.levels(f.outcome, Side::Sell), true, |p| p <= limit, &t.maker, now) {
                consider(Source::Book { outcome: f.outcome, side: Side::Sell, price: p, kind: FillKind::Normal }, self.book_eff_bps(p, true));
            }
        } else {
            if let Some(p) = Self::best_level(book.levels(f.outcome, Side::Buy), false, |p| p >= limit, &t.maker, now) {
                consider(Source::Book { outcome: f.outcome, side: Side::Buy, price: p, kind: FillKind::Normal }, self.book_eff_bps(p, false));
            }
            // merge: other outcome's asks at q give this seller 100 - q
            let other = f.outcome.other();
            if let Some(q) = Self::best_level(book.levels(other, Side::Sell), true, |q| q < 100 && 100 - q >= limit, &t.maker, now) {
                consider(Source::Book { outcome: other, side: Side::Sell, price: q, kind: FillKind::Merge }, self.book_eff_bps(100 - q, false));
            }
        }
        if let Some(l) = amm.get(amm_i) {
            let ok = if buy { l.price <= limit } else { l.price >= limit };
            if ok && l.size > 0 {
                consider(Source::Amm(amm_i), l.eff_bps as u64);
            }
        }
        best
    }

    /// Match `t` against `book` (mutating it). Returns fills, AMM fills, filled size, expired hashes.
    fn run(&mut self, book: &mut MarketBook, t: &TakerOrder, now: i64) -> (Vec<Fill>, Vec<AmmFill>, u64, Vec<String>) {
        let mut remaining = t.fields.size;
        let mut fills = Vec::new();
        let mut amm_fills: Vec<AmmFill> = Vec::new();
        let mut expired = Vec::new();
        let mut amm: Vec<AmmLevel> = t.amm.clone();
        let mut amm_i = 0usize;
        while remaining > 0 {
            let Some((src, _)) = self.next_source(book, t, &amm, amm_i, now) else { break };
            match src {
                Source::Amm(i) => {
                    let l = &mut amm[i];
                    let take = remaining.min(l.size);
                    l.size -= take;
                    remaining -= take;
                    match amm_fills.last_mut() {
                        Some(a) if a.price == l.price && a.eff_bps == l.eff_bps => a.size += take,
                        _ => amm_fills.push(AmmFill { price: l.price, eff_bps: l.eff_bps, size: take }),
                    }
                    if l.size == 0 {
                        amm_i += 1;
                    }
                }
                Source::Book { outcome, side, price, kind } => {
                    let levels = book.levels_mut(outcome, side);
                    let queue = levels.get_mut(&price).expect("level exists");
                    // first eligible order in time priority; drop expired ones on the way
                    let mut idx = 0;
                    while idx < queue.len() {
                        if queue[idx].expiry <= now {
                            let r = queue.remove(idx).expect("index valid");
                            self.index.remove(&r.hash);
                            expired.push(r.hash);
                            continue;
                        }
                        if queue[idx].maker == t.maker {
                            idx += 1;
                            continue;
                        }
                        break;
                    }
                    if idx >= queue.len() {
                        if queue.is_empty() {
                            levels.remove(&price);
                        }
                        continue;
                    }
                    let r = &mut queue[idx];
                    let take = remaining.min(r.remaining);
                    r.remaining -= take;
                    remaining -= take;
                    let taker_price = match kind {
                        FillKind::Normal => price,
                        FillKind::Merge => 100 - price,
                    };
                    fills.push(Fill {
                        kind,
                        maker_hash: r.hash.clone(),
                        maker: r.maker.clone(),
                        maker_outcome: r.outcome,
                        maker_side: r.side,
                        maker_price: price,
                        taker_price,
                        size: take,
                    });
                    if r.remaining == 0 {
                        let done = queue.remove(idx).expect("index valid");
                        self.index.remove(&done.hash);
                    }
                    if queue.is_empty() {
                        levels.remove(&price);
                    }
                }
            }
        }
        (fills, amm_fills, t.fields.size - remaining, expired)
    }

    /// Would a post-only order cross the book (normal or merge)?
    fn crosses(&self, book: &MarketBook, t: &TakerOrder, now: i64) -> bool {
        let no_amm = TakerOrder { amm: vec![], ..t.clone() };
        self.next_source(book, &no_amm, &[], 0, now).is_some()
    }

    pub fn place(&mut self, t: TakerOrder, now: i64) -> Result<MatchResult, &'static str> {
        t.fields.validate(now)?;
        if t.fields.hash() != t.hash {
            return Err("bad_hash");
        }
        if self.index.contains_key(&t.hash) {
            return Err("duplicate");
        }
        let market_id = t.fields.market_id;
        let mut book = self.markets.remove(&market_id).unwrap_or_default();
        let result = self.place_in(&mut book, t, now);
        self.markets.insert(market_id, book);
        result
    }

    /// Drop expired orders of one market so they never shadow live liquidity.
    fn purge_expired(&mut self, book: &mut MarketBook, now: i64) -> Vec<String> {
        let mut out = Vec::new();
        for side in [&mut book.bids, &mut book.asks] {
            for levels in side.iter_mut() {
                levels.retain(|_, q| {
                    q.retain(|r| {
                        let keep = r.expiry > now;
                        if !keep {
                            out.push(r.hash.clone());
                        }
                        keep
                    });
                    !q.is_empty()
                });
            }
        }
        for h in &out {
            self.index.remove(h);
        }
        out
    }

    fn place_in(&mut self, book: &mut MarketBook, t: TakerOrder, now: i64) -> Result<MatchResult, &'static str> {
        if book.halted {
            return Err("market_halted");
        }
        let purged = self.purge_expired(book, now);
        if t.post_only {
            if t.tif != Tif::Gtc {
                return Err("post_only_needs_gtc");
            }
            if self.crosses(book, &t, now) {
                return Err("would_cross");
            }
        }
        if t.tif == Tif::Fok {
            // dry run on a copy: all or nothing
            let mut copy = book.clone();
            let saved_index = self.index.clone();
            let (_, _, filled, _) = self.run(&mut copy, &t, now);
            self.index = saved_index;
            if filled < t.fields.size {
                return Err("fok_not_filled");
            }
        }
        let (fills, amm, filled, mut expired) = self.run(book, &t, now);
        expired.splice(0..0, purged);
        let left = t.fields.size - filled;
        let mut seq = None;
        let rested = if left > 0 && t.tif == Tif::Gtc {
            self.seq += 1;
            seq = Some(self.seq);
            let r = Resting {
                hash: t.hash.clone(),
                maker: t.maker.clone(),
                market_id: t.fields.market_id,
                outcome: t.fields.outcome,
                side: t.fields.side,
                price: t.fields.price,
                size: t.fields.size,
                remaining: left,
                expiry: t.fields.expiry,
                seq: self.seq,
            };
            self.insert(book, r);
            left
        } else {
            0
        };
        let status = if filled == t.fields.size {
            Status::Filled
        } else if rested > 0 {
            if filled > 0 { Status::Partial } else { Status::Resting }
        } else if filled > 0 {
            Status::Partial
        } else {
            Status::Cancelled
        };
        Ok(MatchResult { hash: t.hash, status, fills, amm, filled, rested, seq, expired })
    }

    fn insert(&mut self, book: &mut MarketBook, r: Resting) {
        self.index.insert(r.hash.clone(), (r.market_id, r.outcome, r.side, r.price));
        let q = book.levels_mut(r.outcome, r.side).entry(r.price).or_default();
        // keep time priority by seq (restores may arrive out of order)
        let pos = q.iter().position(|x| x.seq > r.seq).unwrap_or(q.len());
        q.insert(pos, r);
    }

    /// Re-add an order (engine restart, or a maker whose settlement failed). Keeps its original seq.
    pub fn restore(&mut self, r: Resting) -> Result<(), &'static str> {
        if r.remaining == 0 {
            return Err("empty");
        }
        if let Some(&(m, o, s, p)) = self.index.get(&r.hash) {
            // still resting: just add the size back
            let book = self.markets.get_mut(&m).ok_or("missing")?;
            let q = book.levels_mut(o, s).get_mut(&p).ok_or("missing")?;
            let x = q.iter_mut().find(|x| x.hash == r.hash).ok_or("missing")?;
            x.remaining = (x.remaining + r.remaining).min(x.size);
            return Ok(());
        }
        self.seq = self.seq.max(r.seq);
        let mut book = self.markets.remove(&r.market_id).unwrap_or_default();
        self.insert(&mut book, r.clone());
        self.markets.insert(r.market_id, book);
        Ok(())
    }

    pub fn cancel(&mut self, hash: &str, maker: &str) -> Result<Resting, &'static str> {
        let &(m, o, s, p) = self.index.get(hash).ok_or("not_found")?;
        let book = self.markets.get_mut(&m).ok_or("not_found")?;
        let levels = book.levels_mut(o, s);
        let q = levels.get_mut(&p).ok_or("not_found")?;
        let i = q.iter().position(|x| x.hash == hash).ok_or("not_found")?;
        if q[i].maker != maker {
            return Err("not_owner");
        }
        let r = q.remove(i).expect("index valid");
        if q.is_empty() {
            levels.remove(&p);
        }
        self.index.remove(hash);
        Ok(r)
    }

    /// Cancel every order of `maker` (optionally in one market). Returns cancelled hashes.
    pub fn cancel_all(&mut self, maker: &str, market: Option<u64>) -> Vec<String> {
        let hashes: Vec<String> = self
            .open_orders(Some(maker), market)
            .into_iter()
            .map(|r| r.hash)
            .collect();
        for h in &hashes {
            let _ = self.cancel(h, maker);
        }
        hashes
    }

    /// Stop trading a market and cancel all its orders (vote, close, resolution).
    pub fn halt(&mut self, market: u64, halted: bool) -> Vec<String> {
        let book = self.markets.entry(market).or_default();
        book.halted = halted;
        if !halted {
            return vec![];
        }
        let mut out = Vec::new();
        for side in [&mut book.bids, &mut book.asks] {
            for levels in side.iter_mut() {
                for (_, q) in std::mem::take(levels) {
                    for r in q {
                        self.index.remove(&r.hash);
                        out.push(r.hash);
                    }
                }
            }
        }
        out
    }

    /// Remove expired orders everywhere. Returns their hashes.
    pub fn sweep_expired(&mut self, now: i64) -> Vec<String> {
        let mut out = Vec::new();
        for book in self.markets.values_mut() {
            for side in [&mut book.bids, &mut book.asks] {
                for levels in side.iter_mut() {
                    levels.retain(|_, q| {
                        q.retain(|r| {
                            let keep = r.expiry > now;
                            if !keep {
                                out.push(r.hash.clone());
                            }
                            keep
                        });
                        !q.is_empty()
                    });
                }
            }
        }
        for h in &out {
            self.index.remove(h);
        }
        out
    }

    pub fn open_orders(&self, maker: Option<&str>, market: Option<u64>) -> Vec<Resting> {
        let mut out = Vec::new();
        for (id, book) in &self.markets {
            if market.is_some_and(|m| m != *id) {
                continue;
            }
            for side in [&book.bids, &book.asks] {
                for levels in side {
                    for q in levels.values() {
                        out.extend(q.iter().filter(|r| maker.is_none_or(|m| r.maker == m)).cloned());
                    }
                }
            }
        }
        out.sort_by_key(|r| r.seq);
        out
    }

    pub fn snapshot(&self, market: u64, depth: usize, now: i64) -> BookSnapshot {
        let empty = MarketBook::default();
        let book = self.markets.get(&market).unwrap_or(&empty);
        let agg = |levels: &Levels, desc: bool| -> Vec<Level> {
            let it: Box<dyn Iterator<Item = (&u8, &VecDeque<Resting>)>> =
                if desc { Box::new(levels.iter().rev()) } else { Box::new(levels.iter()) };
            it.filter_map(|(p, q)| {
                let live: Vec<&Resting> = q.iter().filter(|r| r.expiry > now).collect();
                let size: u64 = live.iter().map(|r| r.remaining).sum();
                (size > 0).then_some(Level { price: *p, size, orders: live.len() })
            })
            .take(depth)
            .collect()
        };
        let side = |o: Outcome| BookSide { bids: agg(&book.bids[oi(o)], true), asks: agg(&book.asks[oi(o)], false) };
        BookSnapshot { market_id: market, halted: book.halted, yes: side(Outcome::Yes), no: side(Outcome::No) }
    }

    pub fn order_count(&self) -> usize {
        self.index.len()
    }
}
