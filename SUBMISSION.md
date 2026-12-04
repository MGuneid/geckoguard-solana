# SUBMISSION: GeckoGuard

Track: **AI Agents** (CoinGecko "Long Tail" on Solana, Superteam Earn)
Deadline: 15 Dec 2026 23:59 UTC (4:59 PM Calgary)

## Pitch (one paragraph)

Trading agents lose money on long-tail Solana tokens because nothing checks the token before the swap. GeckoGuard is that check. Give it a pool or mint and it returns a deterministic risk score and a verdict (`ALLOW_WATCH`, `CAUTION`, `BLOCK_HIGH_RISK`) with a maximum suggested position size, built only from live data: CoinGecko onchain pool, trade and token-info data, a Jupiter price-impact quote, and a direct Solana RPC read of the mint and freeze authority. Every point in the score is listed with the number behind it, so an agent (or a human) can see why a token was blocked. It never trades: swaps are always marked as needing confirmation.

## Features that really work (run on 2026-12-04)

- Trending and New Solana pool scanner with per-pool score and verdict (live CoinGecko onchain API).
- Deep inspector: 300-trade tape, Jupiter 0.1 SOL price impact, mint/freeze authority from Solana RPC `getAccountInfo`, top-10 holder share, honeypot flag, developer holding, GT score, links to Solscan and GeckoTerminal.
- Text box that routes plain requests or a pasted mint/pool to those tools (keyword router, no LLM).
- CLI: `npm run scan`, `node src/cli.mjs inspect <address>`, `node src/cli.mjs ask "<text>"`.
- 6 tests: scoring rules, authority/holder/honeypot factors, RPC parsing, and one live HTTP test (runs only when a key is set).

## How to run

```
cp .env.example .env     # set COINGECKO_API_KEY (and COINGECKO_API_TIER=pro for an Analyst key)
npm start                # http://127.0.0.1:3101
npm test
```

## Demo script (about 2 min 40 s)

Prep: `npm start`, open http://127.0.0.1:3101 in a clean browser window at 1440 px wide, zoom 100%. Have a terminal ready in the project folder. Wait for the table to fill before recording.

| Time | Screen and exact clicks | Say |
|---|---|---|
| 0:00-0:15 | Page loaded. Point at the "Data by CoinGecko API" badge top right, then the "CoinGecko Demo/Pro tier" pill. | "Agents trade long-tail Solana tokens with no pre-trade check. GeckoGuard is a guardrail that scores a token from live CoinGecko data before any swap." |
| 0:15-0:40 | Point at the four count cards, then scroll the Trending table. | "These are today's live trending Solana pools from CoinGecko's onchain API. Each gets a risk score and a verdict. No LLM scores anything; it is a fixed rule set." |
| 0:40-1:05 | Click the **New Launches** tab. Wait for rows. | "Brand-new pools. Almost all are blocked: thin liquidity, minutes old. This is what an unguarded agent would be buying." |
| 1:05-1:50 | Click **Trending Pools**, then click one row that shows ALLOW_WATCH. Move the cursor down the right-hand inspector: guardrail box, Jupiter line, trade tape, Mint/Freeze Authority line, factor list. | "Every number is traced. Jupiter says a 0.1 SOL buy moves the price this many basis points. The mint and freeze authority come straight from a Solana RPC read of the token mint, not from a third party. Holder concentration and each score factor are listed with its points." |
| 1:50-2:10 | In "Ask GeckoGuard Agent" type `scan new launches for rug risk`, click **Run Agent**. | "The agent box routes a plain request to the same tools. Pasting a mint address does a full inspection." |
| 2:10-2:30 | Switch to the terminal. Run `npm test` and show the passing list. | "Scoring rules and the Solana RPC parser are covered by tests. The live test hits CoinGecko with a real key." |
| 2:30-2:45 | Show README headings "How CoinGecko API is used" and "How Solana is used". | "It is read-only: no wallet, no transactions, swaps always need confirmation. Data by CoinGecko API. Thanks." |

## Architecture

```
Browser (public/)
   |  fetch /api/*
   v
Node http server (src/server.mjs)  -- key stays server-side
   |
   v
Tool router (src/agentTools.mjs) --> Rules engine (src/riskEngine.mjs)
   |                                   (pure functions, unit tested)
   +--> CoinGecko client + 60s cache --> api.coingecko.com / pro-api.coingecko.com (/onchain/networks/solana/*)
   +--> Solana JSON-RPC getAccountInfo  (mint + freeze authority, read-only)
   +--> Jupiter Lite /swap/v1/quote     (price impact)
```

## Known limitations (say these if asked)

- Read-only. No wallet connection, no signing, no transaction, no Solana program.
- The "agent" is a keyword router over fixed tools. There is no LLM.
- `/top_holders` needs the Analyst/Pro key; the top-10 share still comes from token info on any key.
- Score thresholds are hand-picked, not back-tested.
- The list view scores pool data only. The inspector adds token info, tape, RPC and Jupiter.
- Public Solana RPC is rate limited. No auth or rate limit on the proxy.
- Code was written by an AI agent; commit history is short and was made in one session (disclosed in README).
