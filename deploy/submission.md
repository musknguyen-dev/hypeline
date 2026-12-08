**▶ Demo video (2:20):** https://media.stevenguyenbt.dev/hypeline/hypeline-demo.mp4
**Live app:** https://hypeline.stevenguyenbt.dev. Click Connect → Play instantly for a funded guest wallet and trade in about 30 s.

## The problem
Creators on YouTube and X are a $50B+ economy, and fans already bet in the comments ("this hits 10M by Friday"). Nobody has built a market for it, for one reason: views can be bought. A naive "will it hit 1M views" market pays whoever owns a view bot.

## What Hypeline does
Paste any YouTube link and a market is live in seconds. A growth model fitted to that video's history suggests fair targets and an opening price.
- **Video views**: will this video reach 1M views by Dec 10?
- **Channel subscribers**: uses YouTube's 3-significant-figure rounding.
- **Channel total views**: exact, and too big to fake profitably.
- **Head-to-head**: video A vs video B, settled on the margin A − B (MV battles, creator rivalries).

Markets on the same question at different milestones or deadlines are grouped into one **multi-outcome card**, like an options chain for a video.

## Now on X too
Paste any X post or account and trade it the same way:
- **Post likes, reposts or views**: will this post reach 25K likes by Dec 10?
- **Account followers**: will @SpaceX reach 41.95M followers by Dec 21?

No paid X API is needed. Every round the oracle reads each post from **two independent sources**, FxTwitter and X's own syndication endpoint, and a post only counts as deleted when both agree. Fresh posts are read every 5 minutes, then every 10 and 15 as they age, and every 5 minutes in a market's final hour. The settled value is interpolated exactly at the deadline. Cards use the post's own image or video, or render text posts as a post card, with the real X logo and verified badges.

X has its own anti-bot checks on top of the shared ones:
- **Engagement mix.** Like farms sell likes only; real attention brings replies, quotes and bookmarks with it.
- **Reach check.** Likes that jump while views stand still, or views bought with no engagement.
- **Purge check.** X removes fake engagement in sweeps, so a counter falling back from its peak is evidence.
- **Two-source check.** A lasting gap between FxTwitter and syndication likes means one source is stale or tampered with.
- **Follower spikes** against the account's own pace.

## The Oracle page: every market, on-chain, the moment it is listed
https://hypeline.stevenguyenbt.dev/oracle shows every market anyone lists, as soon as it is submitted. The lister lands there right after paying and watches their market go through each step:
1. **Submitted**: the bond + creation fee transfer (tx link).
2. **On-chain**: the pm-AMM market account and its creation tx.
3. **Trading**, then **Measuring** after the close.
4. **Settled**: the resolve tx and outcome.

Each card also shows the data source, number of readings and the last one, progress to target, integrity score, the head of the SHA-256 snapshot chain, the memo records committed on Solana, the creator bond and the pool seed. A live feed lists new listings, memo records and hourly chain anchors. You can filter by stage or platform and search by title, wallet, market PDA or id.

## An oracle built to catch fakes (YouTube and X)
- **Tamper-evident data.** Snapshots are taken every 15 min. Each is SHA-256 hash-chained to the last, and the chain is anchored on Solana every hour with SPL Memo. Anyone can verify it or export it as CSV.
- **Integrity engine (0–100).** It flags velocity spikes, likes and comments that don't keep up with a view burst (measured against the video's own recent rate), and audit purges. It also skips YouTube-wide counter refreshes, when many unrelated videos jump in the same round.
- **Fair settlement.** Trading closes before the deadline, and the count is re-measured after YouTube purges invalid views. A flagged market settles NO. Traders already in can instead vote, weighted by √volume, to cancel, and a cancel refunds everyone on-chain.
- **Skin in the game.** Listers post a bond that is slashed for manipulation. Anyone can dispute a proposed outcome with a bond.

## Why the pm-AMM
Every market here has a hard deadline and a binary outcome. That is exactly what Paradigm's pm-AMM is designed for.
- **Liquidity is there from the first second.** A market on a brand-new video has no order book yet.
- **Liquidity tightens toward expiry.** It scales with √(T−t), which keeps LP losses uniform over the market's life instead of letting informed traders drain LPs at the end, as a CPMM would.
- **Price = probability.** The chance shown to users is exactly the price.
- **No market maker to run.** LMSR needs a subsidy; a pure order book needs makers who don't exist yet for a 7-day video market.

We integrate the pm-AMM as the core of trading:
- Pool creation and seed on listing.
- Buy, sell and claim.
- LP deposits ("boost liquidity") and `redeem_pair`.
- The order book shows pool depth as "AMM" levels.
- Market orders route to whichever is cheaper, the book or the pool, so a sell always fills.

## Trading on Solana
- **Hybrid order book.** Orders are signed off-chain for free, and a **Rust matching engine** matches them by price-time priority. A YES seller and a NO seller are matched by merging the pair.
- **On-chain exchange program** (`DKBKuburf46ppdQ9SS1AP5nDkzxGd2GH5to1drLdSngA`). It verifies every ed25519 order, enforces price, size, expiry, cancel-all nonces and pauses, blocks replays, and settles each match atomically through capped SPL approvals. Funds stay in the user's wallet until a fill, and no fill is ever worse than the signed price.
- **Fees.** 1% taker and 0% maker on the book; the AMM keeps its own 2%.

## Creators earn when they grow honestly
A verified channel earns **40% of Hypeline's fee share** from markets about it. The share is held in escrow per "mission" and paid only if the milestone is hit cleanly, with tiers and streaks on top. Buying views costs the creator their own reward. Listers earn 10%.

## Onboarding
- Phantom or Solflare with Sign-In With Solana, or a one-tap guest wallet. Gas is sponsored.
- Deposits: devnet SOL → mUSDC, a free daily drip, or a transfer.
- Mobile-first UI in EN / ES / PT / ZH / KO.

## Numbers so far (devnet, since launch)
- 41 markets listed, 40 of them created on-chain: 14 on real YouTube videos and channels, 11 on X posts and accounts, 16 in the simulation lab.
- 10.6K oracle readings, hash-chained and anchored on Solana every hour.
- 129 trades, 289.5 mUSDC volume, 5.32 mUSDC of fees split on-chain.
- 84 oracle records written to Solana (all confirmed).
- 17 integrity votes: 11 continued, 6 refunded.

## Built during the hackathon
Everything here was built during the hackathon: the web app, the API, the keeper and oracle, the integrity engine, the Rust matching engine and the exchange program. It runs on Solana devnet with mUSDC.

Open-source components: `@pm-amm/sdk` (PREDICT), `@solana/web3.js` / SPL Token, wallet-adapter and `get-video-id`.
