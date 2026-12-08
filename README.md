# Hypeline

**Prediction markets on rising YouTube and X creators, priced by the pm-AMM on Solana, settled by an oracle built to catch fake views, likes and followers.**

> *Will this video reach 1M views by Friday? Will this channel hit 100K subscribers this month?*
> Trade YES/NO; the price is the market's chance. Hackathon build: Solana devnet with test mUSDC.

Built for the Solana Foundation **Perps & Prediction Markets** hackathon (Dec 2026) on top of PREDICT's open [pm-AMM](https://predict-pm-amm.dev).

**▶ [Demo video (2:20)](https://media.stevenguyenbt.dev/hypeline/hypeline-demo.mp4)** · **[Live app](https://hypeline.stevenguyenbt.dev)**: Connect → *Play instantly* gives you a funded guest wallet.

[![Hypeline demo](https://media.stevenguyenbt.dev/hypeline/hypeline-demo-poster.jpg)](https://media.stevenguyenbt.dev/hypeline/hypeline-demo.mp4)

## Why it exists

Creator-growth markets today only cover mega creators (MrBeast view counts on Polymarket) or opaque AI "mindshare" scores. Nobody prices the **long tail of rising creators**, and every view-count market has the same weak spot: **bought views**. Hypeline does two things:

1. **Markets on any public YouTube video or channel.** Anyone can list a market with a bond, and the model suggests fair targets.
2. **An integrity engine plus an organic-counts rule.** Fake engagement can only push counts *up*, so a market flagged for manipulation resolves **NO**. That punishes exactly the cheaters, and it works with pm-AMM's YES/NO-only resolution.

## What's in the box

| Area | Details |
|---|---|
| Market types | **Video views** (one video ≥ target), **Channel subscribers** (3 s.f., as YouTube rounds them), **Channel total views** (exact lifetime views; huge, so faking them is uneconomic), **Head-to-head** (video A vs video B: YES if A has more views at the deadline, after both are audited; settled on the margin A − B, a removed B means YES, a removed A means NO, bought views on either side trigger the vote) |
| X markets | **Post likes / reposts / views** and **account followers** for any X post or account, no paid API. Each round reads the post from FxTwitter **and** X's syndication endpoint; a post only counts as deleted when both agree. Adaptive cadence: 5 min for posts under 6 h old, 10 min under 24 h, 15 min after, 5 min for every market in its final hour. The value at the deadline is interpolated between the readings around it. X integrity checks: engagement mix, reach (likes or views moving alone), purges, two-source mismatch, follower spikes. Media thumbnails, or a post card for text posts |
| Oracle page | `/oracle`: every listing appears the moment it is submitted, with its pipeline (bond tx → pm-AMM market + create tx → trading → measuring → resolve tx), data source, readings, snapshot-chain head, integrity score, memo records, bond and pool seed. Live event feed of listings, memo records and hourly anchors. Listers land there right after creating a market |
| Multi-outcome | Markets on the same question (same video/channel and type, or the same head-to-head pair) are grouped as "other milestones / deadlines" on each market page: best 3 first, "show all" reveals 10 at a time, more than 20 open the search page. Each market page also lists related markets from the same creator(s) |
| Trading | pm-AMM (Paradigm 2024) via `@pm-amm/sdk`; exact quotes with the official helpers; buy/sell/claim; per-wallet payout cap |
| Order book | Polymarket-style hybrid CLOB. Users sign orders (free, no gas); a Rust matching engine (`engine/`) matches with price-time priority; the keeper settles every match in ONE atomic Solana transaction through capped SPL delegate allowances (exact signed prices, no slippage). Market orders route to the cheaper of the book and pm-AMM, so a sell always fills; a YES seller and a NO seller are matched by redeeming the pair. New markets show the pool as "AMM" depth from the first second. 1% taker fee on book fills, 0% maker |
| On-chain exchange | `programs/hypeline-exchange` (Rust, devnet `DKBKuburf46ppdQ9SS1AP5nDkzxGd2GH5to1drLdSngA`). Users approve the program's authority PDA, not a wallet. The program verifies every order's ed25519 signature, enforces limit prices, sizes, expiry, cancel-all nonces and market pauses, tracks fills per order (no replay), merges YES+NO through pm-AMM `redeem_pair` and routes to pm-AMM `swap`, paying out the exact on-chain output. The keeper only submits transactions |
| Liquidity | Anyone can deepen a market's pool (`deposit_liquidity`) and earn its swap fees; creators can boost liquidity right after listing. Withdrawals pay YES+NO, which redeem 1:1 to mUSDC |
| Oracle / keeper | One idempotent loop runs `pending → live → closed → auditing → proposed → (disputed) → resolved`. It creates markets on-chain and resolves them on-chain |
| Integrity engine | Snapshots every 15 min (faster for short markets). Signals: velocity spikes, like/comment ratio collapse, audit-window view purges, subscriber jumps without views. Score 0–100 |
| Evidence | Each snapshot is SHA-256 hash-chained to the previous one, and the chain head is anchored on Solana (SPL Memo) hourly. Public `/verify` endpoint and CSV export |
| Fees, bonds & votes | 1 mUSDC creation fee + 10 mUSDC refundable creator bond. Flagged markets go to a √volume-weighted community vote (continue / refund); refunds make traders whole on-chain. 25 mUSDC dispute bond: refunded plus a reward if the re-measurement changes the outcome |
| Accounts | Phantom/Solflare (Wallet Standard), or a one-tap guest wallet funded by the faucet. Sign-In With Solana sessions. Keeper-sponsored gas so guests can trade |
| UI | Polymarket-style cards (thumbnail, chance gauge, progress to target), detail page with charts, timeline, Rules / Integrity / Activity / Comments tabs, compact create flow, portfolio, leaderboard |
| i18n / theme | English (default), Español, Português, 简体中文, 한국어. Light/dark/system |
| Simulation lab | `demo_…` targets use a deterministic YouTube simulator, so judges can **buy fake views themselves** and watch the market get flagged |

## Run locally

```bash
npm install
cd engine && cargo build --release && cd ..        # order-book matching engine (Rust, any OS)
cd apps/server && npx tsx src/seed.ts && cd ../..   # seed simulation markets (optional: pass real YouTube URLs)
npm run dev:server     # http://localhost:8795  (API + keeper; starts the engine on 127.0.0.1:8796)
npm run dev:web        # http://localhost:5195
```

The keeper wallet is created at `apps/server/keeper-wallet.json` (devnet only). It needs:

- **devnet SOL**: ~0.03 SOL per market, plus gas sponsorship
- **mUSDC**: auto-claimed from the pm-AMM faucet, 1,000 per hour

Optional `apps/server/.env`:

```
YOUTUBE_API_KEY=...   # real YouTube videos/channels (without it only simulation targets work)
RPC_URL=...           # e.g. a Helius devnet RPC
```

Checks before shipping: `npm run check` (both typechecks, React hook lint, unit tests) and `cargo test --release` in `engine/` (matching engine, golden order-format vectors shared with TypeScript).

End-to-end on devnet, against a running local server:

```bash
npx tsx scripts/e2e-clob.ts 20        # AMM leg, normal fill, merge fill, cancel-all
npx tsx scripts/e2e-clob-edge.ts 20   # 6-maker sweep in 2 txs, FOK, revoked maker, sell into AMM, race
cd apps/server && npx tsx src/seed.ts --pause-test && cd ../..
npx tsx scripts/e2e-pause.ts          # bought views → vote → book halts and cancels orders
npx tsx scripts/e2e-deposit.ts        # SOL → mUSDC deposit, replay, wrong signer, refund, daily drip
cd apps/server && npx tsx --env-file=.env src/seed.ts --duel-test && cd ../..   # ~16-min simulated head-to-head, resolves end to end
```

## Exchange program

```bash
cd programs/hypeline-exchange && cargo test --release && cargo build-sbf && cd ../..   # Windows: needs VS C++ Build Tools
npx tsx scripts/deploy-program.ts          # first deploy or upgrade (keeper = payer + upgrade authority)
```

Set `EXCHANGE_INIT=1` in `apps/server/.env` once to create the program config; the server then settles through the program (`/api/clob/config` shows `"mode":"contract"`). `npx tsx src/check-onchain-pause.ts 20` (in `apps/server`) proves the program itself refuses fills on a paused market.

## Deploy

One container runs everything (the Node server starts the engine on localhost):

```bash
docker build -t hypeline .
docker run -p 8795:8795 -v hypeline-data:/data   -e DB_PATH=/data/hypeline.db -e KEEPER_WALLET=/data/keeper-wallet.json   -e YOUTUBE_API_KEY=... -e WEB_ORIGIN=https://your.domain -e COOKIE_SECURE=1 hypeline
```

On Railway: deploy from the repo (it picks up the `Dockerfile`), attach a volume at `/data`, and set the same variables. Keep `/data` persistent: it holds the database and the keeper key.

**Deposits.** Users top up from the Deposit button: devnet SOL → mUSDC at a fixed rate (verified on-chain, credited once per signature, refunded if the treasury can't cover it), a free daily drip, or a direct mUSDC transfer. Payouts come from the keeper's mUSDC, so keep it funded. Optional tuning: `DEPOSIT_USDC_PER_SOL` (100), `DEPOSIT_MIN_SOL` (0.01), `DEPOSIT_MAX_SOL` (2), `DEPOSIT_RESERVE_USDC` (50, never paid out), `DEPOSIT_FREE_USDC` (25), `DEPOSIT_FREE_EVERY_SECS` (86400).

## Layout

```
apps/server   Hono + node:sqlite API, keeper, YouTube client + simulator, chain helpers
              src/clob/  order book: engine client, AMM ladder, atomic settlement, API
engine/       Rust matching engine (axum): book, routing against the AMM ladder, tests
apps/web      Vite + React + Tailwind v4 + i18next + wallet-adapter + recharts
packages/shared  types, timeline, thresholds, growth model, integrity engine, URL parser
```

## Built during the hackathon

Everything in this repository. Open-source components used:

- `@pm-amm/sdk`
- the pm-AMM burner/helper kit (`apps/web/src/vendor`)
- Solana wallet-adapter
