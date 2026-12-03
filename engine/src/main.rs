//! HTTP front of the matching engine. Bound to localhost and protected by a
//! shared key: only the Node server talks to it (Node authenticates users,
//! verifies wallet signatures and settles fills on-chain).

use std::{
    net::SocketAddr,
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use axum::{
    extract::{Path, Query, Request, State},
    http::StatusCode,
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use engine::{
    book::{Engine, Resting, TakerOrder},
};
use serde::Deserialize;
use serde_json::json;

struct App {
    engine: Mutex<Engine>,
    key: String,
    started: Instant,
}
type Shared = Arc<App>;

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn err(code: StatusCode, e: &str) -> Response {
    (code, Json(json!({ "error": e }))).into_response()
}

async fn auth(State(app): State<Shared>, req: Request, next: Next) -> Response {
    if !app.key.is_empty() {
        let ok = req.headers().get("x-engine-key").and_then(|v| v.to_str().ok()) == Some(app.key.as_str());
        if !ok {
            return err(StatusCode::UNAUTHORIZED, "unauthorized");
        }
    }
    next.run(req).await
}

async fn place(State(app): State<Shared>, Json(t): Json<TakerOrder>) -> Response {
    let mut e = app.engine.lock().unwrap();
    match e.place(t, now()) {
        Ok(r) => Json(r).into_response(),
        Err(code) => err(StatusCode::BAD_REQUEST, code),
    }
}

async fn restore(State(app): State<Shared>, Json(rs): Json<Vec<Resting>>) -> Response {
    let mut e = app.engine.lock().unwrap();
    let mut failed = vec![];
    for r in rs {
        let h = r.hash.clone();
        if let Err(code) = e.restore(r) {
            failed.push(json!({ "hash": h, "error": code }));
        }
    }
    Json(json!({ "ok": true, "failed": failed, "orders": e.order_count() })).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CancelReq {
    hash: String,
    maker: String,
}
async fn cancel(State(app): State<Shared>, Json(c): Json<CancelReq>) -> Response {
    let mut e = app.engine.lock().unwrap();
    match e.cancel(&c.hash, &c.maker) {
        Ok(r) => Json(r).into_response(),
        Err(code) => err(if code == "not_owner" { StatusCode::FORBIDDEN } else { StatusCode::NOT_FOUND }, code),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CancelAllReq {
    maker: String,
    market_id: Option<u64>,
}
async fn cancel_all(State(app): State<Shared>, Json(c): Json<CancelAllReq>) -> Response {
    let mut e = app.engine.lock().unwrap();
    Json(json!({ "cancelled": e.cancel_all(&c.maker, c.market_id) })).into_response()
}

#[derive(Deserialize)]
struct HaltReq {
    halted: bool,
}
async fn halt(State(app): State<Shared>, Path(id): Path<u64>, Json(h): Json<HaltReq>) -> Response {
    let mut e = app.engine.lock().unwrap();
    Json(json!({ "cancelled": e.halt(id, h.halted) })).into_response()
}

#[derive(Deserialize)]
struct DepthQ {
    depth: Option<usize>,
}
async fn book(State(app): State<Shared>, Path(id): Path<u64>, Query(q): Query<DepthQ>) -> Response {
    let e = app.engine.lock().unwrap();
    Json(e.snapshot(id, q.depth.unwrap_or(30).min(100), now())).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OrdersQ {
    maker: Option<String>,
    market_id: Option<u64>,
}
async fn orders(State(app): State<Shared>, Query(q): Query<OrdersQ>) -> Response {
    let e = app.engine.lock().unwrap();
    Json(e.open_orders(q.maker.as_deref(), q.market_id)).into_response()
}

async fn health(State(app): State<Shared>) -> Response {
    let e = app.engine.lock().unwrap();
    Json(json!({ "ok": true, "orders": e.order_count(), "uptimeSecs": app.started.elapsed().as_secs() })).into_response()
}

#[tokio::main]
async fn main() {
    let port: u16 = std::env::var("ENGINE_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(8796);
    let fee: u32 = std::env::var("BOOK_TAKER_FEE_BPS").ok().and_then(|p| p.parse().ok()).unwrap_or(100);
    let host = std::env::var("ENGINE_HOST").unwrap_or_else(|_| "127.0.0.1".into());
    let app: Shared = Arc::new(App {
        engine: Mutex::new(Engine::new(fee)),
        key: std::env::var("ENGINE_KEY").unwrap_or_default(),
        started: Instant::now(),
    });

    // drop expired orders every few seconds
    let sweeper = app.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(5));
        loop {
            tick.tick().await;
            let n = sweeper.engine.lock().unwrap().sweep_expired(now()).len();
            if n > 0 {
                println!("[engine] expired {n} orders");
            }
        }
    });

    let router = Router::new()
        .route("/orders", post(place).get(orders))
        .route("/orders/restore", post(restore))
        .route("/orders/cancel", post(cancel))
        .route("/orders/cancel-all", post(cancel_all))
        .route("/markets/{id}/halt", post(halt))
        .route("/markets/{id}/book", get(book))
        .route("/health", get(health))
        .layer(middleware::from_fn_with_state(app.clone(), auth))
        .with_state(app);

    let addr: SocketAddr = format!("{host}:{port}").parse().expect("valid address");
    let listener = tokio::net::TcpListener::bind(addr).await.expect("bind engine port");
    println!("[engine] listening on http://{addr} (taker fee {fee} bps)");
    axum::serve(listener, router)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .expect("server");
}
