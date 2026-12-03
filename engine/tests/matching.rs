use engine::book::{AmmLevel, Engine, FillKind, Resting, Status, TakerOrder};
use engine::order::{notional, OrderFields, Outcome, Side, Tif, SHARE_UNIT};

const NOW: i64 = 1_800_000_000;
const SH: u64 = SHARE_UNIT;

fn order(maker: &str, side: Side, outcome: Outcome, shares: u64, price: u8, salt: u32) -> TakerOrder {
    let fields = OrderFields { side, outcome, size: shares * SH, price, market_id: 20, expiry: NOW + 3600, nonce: 0, salt };
    TakerOrder { hash: fields.hash(), fields, maker: maker.into(), tif: Tif::Gtc, post_only: false, amm: vec![] }
}

fn eng() -> Engine {
    Engine::new(100) // 1% taker fee
}

// ------------------------------------------------------------------ format

#[test]
fn golden_vectors_match_typescript() {
    let raw = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../packages/shared/test/order-vectors.json")).unwrap();
    let v: serde_json::Value = serde_json::from_str(&raw).unwrap();
    let arr = v.as_array().unwrap();
    assert!(arr.len() >= 4);
    for c in arr {
        let f: OrderFields = serde_json::from_value(c["order"].clone()).unwrap();
        assert_eq!(f.message(), c["message"].as_str().unwrap());
        assert_eq!(f.hash(), c["hash"].as_str().unwrap());
        assert_eq!(notional(f.size, f.price, true).to_string(), c["notionalUp"].as_str().unwrap());
        assert_eq!(notional(f.size, f.price, false).to_string(), c["notionalDown"].as_str().unwrap());
    }
}

#[test]
fn rejects_tampered_hash_and_bad_fields() {
    let mut e = eng();
    let mut o = order("a", Side::Buy, Outcome::Yes, 10, 50, 1);
    o.fields.price = 51; // hash no longer matches what was signed
    assert_eq!(e.place(o, NOW).unwrap_err(), "bad_hash");
    let mut o = order("a", Side::Buy, Outcome::Yes, 10, 50, 1);
    o.fields.price = 100;
    o.hash = o.fields.hash();
    assert_eq!(e.place(o, NOW).unwrap_err(), "bad_price");
    let mut o = order("a", Side::Buy, Outcome::Yes, 10, 50, 1);
    o.fields.expiry = NOW;
    o.hash = o.fields.hash();
    assert_eq!(e.place(o, NOW).unwrap_err(), "expired");
}

// ------------------------------------------------------------------ book

#[test]
fn rests_then_fills_at_maker_price_with_time_priority() {
    let mut e = eng();
    let a = e.place(order("alice", Side::Sell, Outcome::Yes, 10, 60, 1), NOW).unwrap();
    assert_eq!(a.status, Status::Resting);
    let b = e.place(order("bob", Side::Sell, Outcome::Yes, 10, 60, 2), NOW).unwrap();
    assert_eq!(b.status, Status::Resting);
    // taker willing to pay 65 gets the makers' 60, oldest first
    let t = e.place(order("carol", Side::Buy, Outcome::Yes, 15, 65, 3), NOW).unwrap();
    assert_eq!(t.status, Status::Filled);
    assert_eq!(t.fills.len(), 2);
    assert_eq!((t.fills[0].maker.as_str(), t.fills[0].size, t.fills[0].taker_price), ("alice", 10 * SH, 60));
    assert_eq!((t.fills[1].maker.as_str(), t.fills[1].size), ("bob", 5 * SH));
    let snap = e.snapshot(20, 10, NOW);
    assert_eq!(snap.yes.asks.len(), 1);
    assert_eq!(snap.yes.asks[0].size, 5 * SH);
}

#[test]
fn best_price_first_and_limit_is_never_exceeded() {
    let mut e = eng();
    e.place(order("m1", Side::Sell, Outcome::Yes, 5, 62, 1), NOW).unwrap();
    e.place(order("m2", Side::Sell, Outcome::Yes, 5, 58, 2), NOW).unwrap();
    e.place(order("m3", Side::Sell, Outcome::Yes, 5, 70, 3), NOW).unwrap();
    let t = e.place(order("t", Side::Buy, Outcome::Yes, 20, 65, 4), NOW).unwrap();
    let prices: Vec<u8> = t.fills.iter().map(|f| f.taker_price).collect();
    assert_eq!(prices, vec![58, 62]);
    assert!(t.fills.iter().all(|f| f.taker_price <= 65));
    assert_eq!(t.status, Status::Partial);
    assert_eq!(t.rested, 10 * SH); // remainder rests as a bid at 65
    assert_eq!(e.snapshot(20, 10, NOW).yes.bids[0].price, 65);
}

#[test]
fn partial_fill_keeps_the_rest_on_the_maker() {
    let mut e = eng();
    e.place(order("m", Side::Buy, Outcome::No, 100, 40, 1), NOW).unwrap();
    let t = e.place(order("t", Side::Sell, Outcome::No, 30, 35, 2), NOW).unwrap();
    assert_eq!(t.status, Status::Filled);
    assert_eq!(t.fills[0].taker_price, 40); // price improvement for the seller
    let open = e.open_orders(Some("m"), None);
    assert_eq!(open[0].remaining, 70 * SH);
}

#[test]
fn merge_matches_yes_seller_with_no_seller() {
    let mut e = eng();
    // NO seller wants ≥ 35¢; a YES seller at ≤ 65¢ completes the pair
    e.place(order("noSeller", Side::Sell, Outcome::No, 10, 35, 1), NOW).unwrap();
    let t = e.place(order("yesSeller", Side::Sell, Outcome::Yes, 10, 60, 2), NOW).unwrap();
    assert_eq!(t.status, Status::Filled);
    let f = &t.fills[0];
    assert_eq!(f.kind, FillKind::Merge);
    assert_eq!((f.maker_price, f.taker_price), (35, 65)); // pair redeems for 100¢
    assert!(f.taker_price >= 60);
}

#[test]
fn merge_does_not_happen_when_prices_do_not_add_up() {
    let mut e = eng();
    e.place(order("noSeller", Side::Sell, Outcome::No, 10, 45, 1), NOW).unwrap();
    let t = e.place(order("yesSeller", Side::Sell, Outcome::Yes, 10, 60, 2), NOW).unwrap();
    assert_eq!(t.status, Status::Resting); // 45 + 60 > 100
}

#[test]
fn buyers_of_opposite_outcomes_do_not_match() {
    // pm-AMM cannot mint pairs, so a YES bid and a NO bid never fill each other
    let mut e = eng();
    e.place(order("a", Side::Buy, Outcome::No, 10, 50, 1), NOW).unwrap();
    let t = e.place(order("b", Side::Buy, Outcome::Yes, 10, 60, 2), NOW).unwrap();
    assert_eq!(t.status, Status::Resting);
    assert!(t.fills.is_empty());
}

#[test]
fn self_trade_is_skipped() {
    let mut e = eng();
    e.place(order("same", Side::Sell, Outcome::Yes, 10, 50, 1), NOW).unwrap();
    e.place(order("other", Side::Sell, Outcome::Yes, 10, 55, 2), NOW).unwrap();
    let t = e.place(order("same", Side::Buy, Outcome::Yes, 10, 60, 3), NOW).unwrap();
    assert_eq!(t.fills.len(), 1);
    assert_eq!(t.fills[0].maker, "other");
    assert_eq!(e.open_orders(Some("same"), None).iter().filter(|r| r.side == Side::Sell).count(), 1);
}

// ------------------------------------------------------------------ AMM routing

fn ladder_buy() -> Vec<AmmLevel> {
    // AMM asks: 55¢ (eff 56.1¢ incl. 2% fee) for 5 shares, 57¢ (eff 58.14¢) for 5 more
    vec![
        AmmLevel { price: 55, eff_bps: 5610, size: 5 * SH },
        AmmLevel { price: 57, eff_bps: 5814, size: 5 * SH },
    ]
}

#[test]
fn routes_to_the_cheaper_source_by_effective_price() {
    let mut e = eng();
    // book ask 56¢ costs 56.56¢ with the 1% fee: cheaper than AMM's 57¢ rung (58.14¢), dearer than its 55¢ rung (56.10¢)
    e.place(order("m", Side::Sell, Outcome::Yes, 5, 56, 1), NOW).unwrap();
    let mut t = order("t", Side::Buy, Outcome::Yes, 12, 60, 2);
    t.amm = ladder_buy();
    let r = e.place(t, NOW).unwrap();
    assert_eq!(r.status, Status::Filled);
    // order of consumption: AMM 55 (5) → book 56 (5) → AMM 57 (2)
    assert_eq!(r.amm.iter().map(|a| a.size).sum::<u64>(), 7 * SH);
    assert_eq!(r.fills.len(), 1);
    assert_eq!(r.fills[0].size, 5 * SH);
}

#[test]
fn amm_respects_the_limit_price() {
    let mut e = eng();
    let mut t = order("t", Side::Buy, Outcome::Yes, 12, 56, 1);
    t.amm = ladder_buy();
    t.tif = Tif::Ioc;
    let r = e.place(t, NOW).unwrap();
    assert_eq!(r.amm.iter().map(|a| a.size).sum::<u64>(), 5 * SH); // only the 55¢ rung is ≤ 56¢
    assert!(r.amm.iter().all(|a| a.price <= 56));
    assert_eq!(r.status, Status::Partial);
    assert_eq!(r.rested, 0); // IOC: nothing rests
}

#[test]
fn a_sell_always_fills_through_the_amm_while_live() {
    let mut e = eng();
    let mut t = order("t", Side::Sell, Outcome::Yes, 8, 1, 1); // market sell: lowest limit
    t.tif = Tif::Ioc;
    t.amm = vec![
        AmmLevel { price: 40, eff_bps: 3920, size: 3 * SH },
        AmmLevel { price: 38, eff_bps: 3724, size: 10 * SH },
    ];
    let r = e.place(t, NOW).unwrap();
    assert_eq!(r.status, Status::Filled);
    assert_eq!(r.filled, 8 * SH);
}

#[test]
fn book_bid_beats_amm_for_a_seller_when_it_pays_more() {
    let mut e = eng();
    e.place(order("bidder", Side::Buy, Outcome::Yes, 4, 45, 1), NOW).unwrap(); // pays 44.55¢ after fee
    let mut t = order("t", Side::Sell, Outcome::Yes, 6, 30, 2);
    t.tif = Tif::Ioc;
    t.amm = vec![AmmLevel { price: 42, eff_bps: 4116, size: 10 * SH }];
    let r = e.place(t, NOW).unwrap();
    assert_eq!(r.fills[0].size, 4 * SH);
    assert_eq!(r.amm[0].size, 2 * SH);
}

// ------------------------------------------------------------------ order types

#[test]
fn fok_is_all_or_nothing() {
    let mut e = eng();
    e.place(order("m", Side::Sell, Outcome::Yes, 5, 50, 1), NOW).unwrap();
    let mut t = order("t", Side::Buy, Outcome::Yes, 10, 60, 2);
    t.tif = Tif::Fok;
    assert_eq!(e.place(t, NOW).unwrap_err(), "fok_not_filled");
    assert_eq!(e.open_orders(Some("m"), None)[0].remaining, 5 * SH); // untouched
    let mut t = order("t", Side::Buy, Outcome::Yes, 5, 60, 3);
    t.tif = Tif::Fok;
    assert_eq!(e.place(t, NOW).unwrap().status, Status::Filled);
}

#[test]
fn post_only_never_takes() {
    let mut e = eng();
    e.place(order("m", Side::Sell, Outcome::Yes, 5, 50, 1), NOW).unwrap();
    let mut t = order("t", Side::Buy, Outcome::Yes, 5, 50, 2);
    t.post_only = true;
    assert_eq!(e.place(t, NOW).unwrap_err(), "would_cross");
    let mut t = order("t", Side::Buy, Outcome::Yes, 5, 49, 3);
    t.post_only = true;
    assert_eq!(e.place(t, NOW).unwrap().status, Status::Resting);
}

#[test]
fn duplicate_orders_are_rejected() {
    let mut e = eng();
    let o = order("a", Side::Buy, Outcome::Yes, 1, 10, 1);
    e.place(o.clone(), NOW).unwrap();
    assert_eq!(e.place(o, NOW).unwrap_err(), "duplicate");
}

// ------------------------------------------------------------------ lifecycle

#[test]
fn cancel_checks_ownership() {
    let mut e = eng();
    let r = e.place(order("a", Side::Buy, Outcome::Yes, 1, 10, 1), NOW).unwrap();
    assert_eq!(e.cancel(&r.hash, "b").unwrap_err(), "not_owner");
    assert!(e.cancel(&r.hash, "a").is_ok());
    assert_eq!(e.order_count(), 0);
}

#[test]
fn cancel_all_and_halt() {
    let mut e = eng();
    e.place(order("a", Side::Buy, Outcome::Yes, 1, 10, 1), NOW).unwrap();
    e.place(order("a", Side::Sell, Outcome::No, 1, 90, 2), NOW).unwrap();
    e.place(order("b", Side::Buy, Outcome::Yes, 1, 11, 3), NOW).unwrap();
    assert_eq!(e.cancel_all("a", Some(20)).len(), 2);
    assert_eq!(e.halt(20, true).len(), 1);
    assert_eq!(e.place(order("c", Side::Buy, Outcome::Yes, 1, 10, 4), NOW).unwrap_err(), "market_halted");
    e.halt(20, false);
    assert!(e.place(order("c", Side::Buy, Outcome::Yes, 1, 10, 5), NOW).is_ok());
}

#[test]
fn expired_makers_are_skipped_and_swept() {
    let mut e = eng();
    let mut o = order("old", Side::Sell, Outcome::Yes, 5, 50, 1);
    o.fields.expiry = NOW + 10;
    o.hash = o.fields.hash();
    e.place(o, NOW).unwrap();
    e.place(order("fresh", Side::Sell, Outcome::Yes, 5, 52, 2), NOW).unwrap();
    let r = e.place(order("t", Side::Buy, Outcome::Yes, 5, 60, 3), NOW + 20).unwrap();
    assert_eq!(r.fills[0].maker, "fresh");
    assert_eq!(r.expired.len(), 1);
    let mut o = order("late", Side::Buy, Outcome::No, 1, 5, 4);
    o.fields.expiry = NOW + 30;
    o.hash = o.fields.hash();
    e.place(o, NOW).unwrap();
    assert_eq!(e.sweep_expired(NOW + 31).len(), 1);
}

#[test]
fn restore_puts_a_failed_settlement_back_in_place() {
    let mut e = eng();
    let a = e.place(order("a", Side::Sell, Outcome::Yes, 10, 50, 1), NOW).unwrap();
    e.place(order("b", Side::Sell, Outcome::Yes, 10, 50, 2), NOW).unwrap();
    let t = e.place(order("t", Side::Buy, Outcome::Yes, 10, 50, 3), NOW).unwrap();
    assert_eq!(t.fills[0].maker, "a");
    // settlement of a's fill failed: a goes back to the front with its original priority
    e.restore(Resting {
        hash: a.hash.clone(),
        maker: "a".into(),
        market_id: 20,
        outcome: Outcome::Yes,
        side: Side::Sell,
        price: 50,
        size: 10 * SH,
        remaining: 10 * SH,
        expiry: NOW + 3600,
        seq: a.seq.unwrap(),
    })
    .unwrap();
    let t2 = e.place(order("u", Side::Buy, Outcome::Yes, 1, 50, 4), NOW).unwrap();
    assert_eq!(t2.fills[0].maker, "a");
}

#[test]
fn many_orders_stay_consistent() {
    // light fuzz: random crossing orders never fill outside limits, sizes are conserved
    let mut e = eng();
    let mut seed: u64 = 42;
    let mut rnd = |n: u64| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed % n
    };
    for i in 0..3000u32 {
        let side = if rnd(2) == 0 { Side::Buy } else { Side::Sell };
        let outcome = if rnd(2) == 0 { Outcome::Yes } else { Outcome::No };
        let price = (rnd(98) + 1) as u8;
        let maker = format!("u{}", rnd(25));
        let o = order(&maker, side, outcome, rnd(20) + 1, price, i);
        let size = o.fields.size;
        let r = e.place(o, NOW).unwrap();
        let filled: u64 = r.fills.iter().map(|f| f.size).sum();
        assert_eq!(filled, r.filled);
        assert_eq!(r.filled + r.rested, size);
        for f in &r.fills {
            match side {
                Side::Buy => assert!(f.taker_price <= price),
                Side::Sell => assert!(f.taker_price >= price),
            }
            assert_ne!(f.maker, maker);
        }
    }
    // the book never stays crossed for the same outcome
    let s = e.snapshot(20, 100, NOW);
    for side in [&s.yes, &s.no] {
        if let (Some(b), Some(a)) = (side.bids.first(), side.asks.first()) {
            assert!(b.price < a.price, "crossed book {} >= {}", b.price, a.price);
        }
    }
}
