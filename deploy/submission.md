**▶ Demo video (2:20):** https://media.stevenguyenbt.dev/hypeline/hypeline-demo.mp4
**Live app:** https://hypeline.stevenguyenbt.dev. Click Connect → Play instantly for a funded guest wallet and trade in about 30 s.

## The problem
Creators on YouTube and X are a $50B+ economy, and fans already bet in the comments ("this hits 10M by Friday"). Nobody has built a market for it, for one reason: engagement can be bought. A naive "will it hit 1M views" market pays whoever owns a bot.

## What Hypeline does
Paste a link and a market is live in seconds. A growth model fitted to the target's history suggests fair targets and an opening price.
- **YouTube**: video views, channel subscribers, channel total views, and head-to-head (video A vs video B).
- **X (new)**: post likes, reposts or views, and account followers. No paid API: each round reads the post from FxTwitter **and** X's syndication endpoint. Fresh posts are read every 5 min, and every market every 5 min in its final hour; the value is interpolated exactly at the deadline.

Markets on the same question at other milestones or deadlines form one **multi-outcome card**.

## Oracle page (new): every market, on-chain, the moment it is listed
https://hypeline.stevenguyenbt.dev/oracle shows every listing as soon as it is submitted, and the lister lands there right after paying. Each card follows the market step by step, each with its proof: **Submitted** (bond tx) → **On-chain** (pm-AMM market account + create tx) → **Trading** → **Measuring** → **Settled** (resolve tx). It also shows the data source, readings, progress, integrity score, the snapshot-chain head, the memo records on Solana, the bond and the pool seed. A live feed lists new listings, memo records and hourly anchors.

## An oracle built to catch fakes
- **Tamper-evident data.** Every snapshot is SHA-256 hash-chained to the last, and the chain is anchored on Solana every hour with SPL Memo. Anyone can verify it or export CSV.
- **Integrity engine (0–100).** Velocity spikes, likes and comments that don't keep up with a burst (against the target's own recent rate), audit purges; platform-wide counter refreshes are skipped. On X: engagement mix (like farms sell likes only), reach (likes or views moving alone), purges, a two-source mismatch check, follower spikes.
- **Fair settlement.** Trading closes before the deadline and the count is re-measured after purges. A flagged market settles NO, or traders already in vote (√volume) to cancel and get refunded on-chain.
- **Skin in the game.** Listers post a bond that is slashed for manipulation; anyone can dispute an outcome with a bond.

## Why the pm-AMM
Every market has a hard deadline and a binary outcome, exactly what Paradigm's pm-AMM is designed for: liquidity from the first second, liquidity that tightens with √(T−t) so LP losses stay uniform, price = probability, and no market maker to run.

We use it as the core of trading: pool creation and seed on listing, buy/sell/claim, LP deposits ("boost liquidity") and `redeem_pair`. The order book shows the pool as "AMM" depth, and market orders route to the cheaper of book and pool, so a sell always fills.

## Trading on Solana
- **Hybrid order book.** Orders are signed off-chain for free; a **Rust matching engine** matches by price-time priority, and a YES seller and a NO seller are matched by merging the pair.
- **On-chain exchange program** (`DKBKuburf46ppdQ9SS1AP5nDkzxGd2GH5to1drLdSngA`) verifies every ed25519 order, enforces price, size, expiry, cancel-all nonces and pauses, blocks replays, and settles each match atomically. Funds stay in the user's wallet until a fill.
- **Fees.** 1% taker, 0% maker on the book; the AMM keeps its 2%.

## Creators earn when they grow honestly
A verified channel earns **40% of Hypeline's fee share** from its markets, held in escrow per "mission" and paid only if the milestone is hit cleanly. Buying views costs the creator their own reward. Listers earn 10%.

## Onboarding
Phantom or Solflare with Sign-In With Solana, or a one-tap guest wallet with sponsored gas. Mobile-first UI in EN / ES / PT / ZH / KO.

## Numbers so far (devnet)
- 41 markets, 40 created on-chain: 14 YouTube, 11 X, 16 simulation.
- 10.6K oracle readings; 84 oracle records on Solana (all confirmed).
- 129 trades, 289.5 mUSDC volume, 5.32 mUSDC of fees split on-chain.
- 17 integrity votes: 11 continued, 6 refunded.

## Built during the hackathon
Everything here was built during the hackathon: web app, API, keeper and oracle, integrity engine, Rust matching engine and exchange program. Solana devnet with mUSDC. Open-source components: `@pm-amm/sdk` (PREDICT), `@solana/web3.js` / SPL Token, wallet-adapter, `get-video-id`.
