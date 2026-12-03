## The problem
YouTube is a $50B+ creator economy, and fans already speculate in the comments ("this hits 10M by Friday"). There is no market for it. Creator milestones are fast, global and settle on public data, which makes them ideal for prediction markets. They also have one fatal flaw: views can be bought. A naive "will it hit 1M views" market is a money printer for anyone with a view bot.

## What Hypeline does
Paste any YouTube link and you get a live market in about 30 seconds. A growth model fitted to the video's own history suggests fair targets with an opening probability.

**Four market types**
- **Video views**: will this video reach 1M views by Dec 10?
- **Channel subscribers**: targets respect YouTube's 3-significant-figure rounding
- **Channel total views**: exact lifetime counts, far too big to fake profitably
- **Head-to-head**: video A vs video B, which has more views at the deadline (MV battles, creator rivalries)

Markets on the same question at different milestones or deadlines collapse into one **multi-outcome card**, like an options chain for a video.

## An oracle that is built to catch fakes
- **Tamper-evident data.** Snapshots are taken every 15 min (faster near the deadline). Each one is SHA-256 hash-chained to the last, and the chain head is anchored on Solana every hour with SPL Memo. Anyone can verify the chain or export it as CSV.
- **Integrity engine.** It scores every market 0–100 on view-velocity spikes, like and comment ratios that collapse during a burst, subscriber jumps with no matching views, and audit purges where views go down. A cross-video detector recognises platform-wide counter refreshes (many unrelated videos jumping at once) so organic catch-ups never cause false alarms.
- **Manipulation-resistant lifecycle.** Trading closes before the deadline. An audit window then re-measures after YouTube purges invalid views, and the lower count wins.
- **Traders decide flagged markets.** A flagged market pauses and goes to a √volume-weighted vote among the traders who were already in. They either continue or cancel, and a cancel refunds everyone on-chain.
- **Skin in the game.** Listers post a bond that is slashed on confirmed manipulation. Anyone can dispute a proposed outcome with a bond and be rewarded if they're right.

## Trading on Solana
- **pm-AMM by PREDICT** (Paradigm's prediction-market AMM) provides liquidity from the first second. Prices are probabilities, anyone can LP, and creators can boost a pool at listing.
- **Hybrid order book.** Users sign orders off-chain for free. A **Rust matching engine** runs price-time priority and routes each fill to whichever is cheaper, the book or the AMM, so a sell always fills. A YES seller and a NO seller are matched by merging the pair through `redeem_pair`.
- **Custom on-chain exchange program** (`DKBKuburf46ppdQ9SS1AP5nDkzxGd2GH5to1drLdSngA`, devnet). It verifies every ed25519-signed order, enforces limit price, size, expiry, cancel-all nonces and market pauses, tracks fills against replay, and settles each match atomically through capped SPL delegate approvals. Funds never leave the user's wallet until a fill, and nobody pays slippage beyond their signed price.
- **Fees:** 1% taker and 0% maker on book fills.

## A creator economy, not just a casino
Creators can verify their channel and earn **40% of Hypeline's fee share** from markets about them. That share is held in escrow per "mission" and paid out only if the milestone is hit cleanly, with tiers and streak multipliers. Paying out only on organic hits gives creators a reason to grow their audience honestly instead of buying views. Listers earn 10% of the fee share.

## Onboarding that doesn't scare people off
- Connect Phantom or Solflare and sign in once (Sign-In With Solana), or start with a **one-tap guest wallet**.
- Gas is sponsored by the keeper.
- Deposits: devnet SOL → mUSDC, a free daily drip, or a direct transfer.
- Fully localised in EN / ES / PT / ZH / KO, with a mobile-first UI.

## Built during the hackathon
Everything in this submission was built during the hackathon:
- the web app and API
- the keeper and oracle
- the integrity engine
- the Rust matching engine
- the on-chain exchange program

It runs on Solana devnet with mUSDC. Open-source components used: `@pm-amm/sdk` (PREDICT), `@solana/web3.js` / SPL Token, wallet-adapter and `get-video-id`.
