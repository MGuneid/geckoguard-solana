# SUBMISSION: GeckoGuard v2

Track: **AI Agents** (CoinGecko "Long Tail" on Solana, Superteam Earn)
Deadline: 15 Dec 2026 23:59 UTC (4:59 PM Calgary)
Attribution: [Powered by CoinGecko API](https://www.coingecko.com/en/api)
Live demo slot: `<LIVE_URL>`
Demo video slot: https://youtu.be/I8VbmuzYDfc

## Summary

Long-tail Solana markets fail automated agents through unrevoked authorities, predatory Token-2022 extensions, and one-way sell traps. GeckoGuard v2 acts as a pre-trade safety barrier using live CoinGecko Solana onchain telemetry, Solana JSON-RPC mint & Token-2022 extension decoding, and Jupiter `SOL -> Mint -> SOL` round-trip impact simulation. Agents query GeckoGuard over a standard JSON-RPC 2.0 MCP endpoint (`POST /mcp` or stdio `npm run mcp`), while Watchdog policies compute deterministic SHA-256 alert digests whenever thresholds breach.

## Implemented Capabilities

- Trending & new Solana pool scanner powered by CoinGecko Onchain API (`Powered by CoinGecko API`).
- Token-2022 extension decoder (`permanentDelegate`, `transferFeeConfig`, `defaultAccountState`, `transferHook`, `mintCloseAuthority`, `nonTransferable`).
- Jupiter `SOL -> Mint -> SOL` round-trip symmetry check for sell-trap / extreme slippage detection.
- Full JSON-RPC 2.0 MCP server (HTTP `/mcp` + stdio `src/mcpServer.mjs`) exposing five tools (`scan_trending_solana_pools`, `scan_new_solana_pools`, `inspect_solana_pool_or_mint`, `ask_geckoguard_agent`, `watchdog_evaluate`).
- Watchdog Policy & Alert Engine (`src/watchdog.mjs`) with REST CRUD (`/api/watchdog/rules`, `/api/watchdog/alerts`, `/api/watchdog/evaluate`) and canonical SHA-256 alert hashes.
- Per-IP sliding-window API rate limiter (`RATE_LIMIT_RPM`) and HTTPS same-origin + `RENDER_EXTERNAL_URL` / `SPACE_HOST` / `ALLOWED_ORIGINS` enforcement.

## Run Commands

```bash
cp .env.example .env
npm start
npm run mcp
npm test          # 25/25 passing (0 fail, 0 skip)
```

## Deploy Config (Render Blueprint + Hugging Face Spaces Docker)

### Option A — Render Web Service (`render.yaml`)
- Uses included [`render.yaml`](render.yaml) (`runtime: node`, `NODE_VERSION=24`, `HOST=0.0.0.0`, `startCommand: npm start`, `healthCheckPath: /api/health`).
- Add `COINGECKO_API_KEY` (secret), keep `COINGECKO_API_TIER=pro` (or `demo`), and optionally add `SOLANA_RPC_URL`.

### Option B — Hugging Face Spaces (`Dockerfile`)
- Create a **Docker** Space (CPU basic free), copy `src/`, `public/`, `package.json`, `Dockerfile`, `.dockerignore`, `.env.example`, `LICENSE` (keep the Space's own `README.md` YAML header and ensure `app_port: 7860` is present):

```yaml
---
title: GeckoGuard Solana Agent
emoji: 🛡️
sdk: docker
app_port: 7860
---
```

- Add Space secrets: `COINGECKO_API_KEY` and `COINGECKO_API_TIER=pro` (optional `SOLANA_RPC_URL`). `Dockerfile` binds `HOST=0.0.0.0`, `PORT=7860`, and runs as non-root `USER node`.

## Demo-Video Script & Shot List (2 min 45 sec, max 3 min)

Prep: run `npm start` (or open `<LIVE_URL>`) at `1440px` width, `100%` zoom, single clean tab, no `.env` or secret values on screen.

| Time | Screen & Exact Clicks | Spoken Script / Proof Point |
|---|---|---|
| `0:00–0:20` | Landing view at `/` (`http://127.0.0.1:3101` or `<LIVE_URL>`). Hover top-right header showing `MCP JSON-RPC 2.0 (5 tools · /mcp)`, tier pill, and **Powered by CoinGecko API** badge. | "Autonomous Solana agents blow up when they buy tokens with hidden Token-2022 transfer hooks, permanent delegates, or one-way sell traps. GeckoGuard v2 is a deterministic pre-trade safety guardrail and MCP server backed live by CoinGecko's Solana onchain API." |
| `0:20–0:50` | Under **Ask GeckoGuard Agent**, click **Scan Trending**, then switch the pool table tab between **Trending Pools** and **New Launches**. Point at summary cards (`Pools Scanned`, `ALLOW_WATCH`, `CAUTION`, `BLOCK_HIGH_RISK`). | "Every pool gets a deterministic risk score from 0 to 100 and a guardrail verdict. Watch how seasoned trending pools differ from fresh launches where risk concentration and sell pressure spike." |
| `0:50–1:30` | Click a pool row to load **Deep Guardrail Inspector**. Point sequentially at Token Program / Token-2022 extension chips, `Autonomous Swap: Blocked (Confirm Required)`, `Jupiter 0.1 SOL Quote`, `Jupiter Round-Trip`, `Recent Trade Tape`, `Mint / Freeze Authority (Solana RPC)`, `Top Holders`, and **Risk Factor Breakdown**. | "For any pool or mint, GeckoGuard combines CoinGecko metadata and 300-trade tape telemetry with live Solana JSON-RPC mint decoding for Token-2022 extensions, plus a Jupiter SOL-to-Token-to-SOL round-trip check to flag asymmetric sell traps. Writes are always blocked by default (`autonomousSwapPermitted=false`)." |
| `1:30–2:10` | Scroll to **Watchdog Policy & SHA-256 Alerts**. Enter `*` target, max risk `60`, click **Add Rule**, then click **Evaluate Selected Target** and point to the generated `sha256:` alert digest in **Recent Watchdog Alerts**. | "Operators can define Watchdog risk and liquidity policies. Evaluating a target emits a canonical SHA-256 alert digest for audit logs." |
| `2:10–2:45` | Switch to terminal: run a quick `POST /mcp` JSON-RPC `initialize` + `tools/list` check and run `npm test`. Highlight README **Known Limits**. | "Agents connect directly over standard JSON-RPC 2.0 via `POST /mcp` or stdio (`npm run mcp`). Read-only, zero external npm dependencies, and 25 automated checks passing. Powered by CoinGecko API." |

## Submission Form Answers (Superteam Earn — AI Agents)

Listing: `https://superteam.fun/earn/listing/long-tail-ai-agents-with-coingecko-data`

- **Public GitHub repository:** `https://github.com/MGuneid/geckoguard-solana`
- **Demo video (up to 3 minutes):** https://youtu.be/I8VbmuzYDfc
- **Project name and one-line pitch:**
  `GeckoGuard: a pre-trade safety guardrail and JSON-RPC 2.0 MCP server for Solana trading agents that scores pools from live CoinGecko onchain data, Token-2022 Solana RPC checks, and Jupiter round-trip quotes without ever executing trades. Live: <LIVE_URL>`
- **What role does CoinGecko API play in your project?**
  `CoinGecko's onchain API drives every discovery and risk factor. GeckoGuard queries /onchain/networks/solana/trending_pools and /new_pools for scanning; /pools/{pool} and /pools/{pool}/trades (300-trade tape) for liquidity, age, turnover, and buy/sell pressure; and /tokens/{mint}, /tokens/{mint}/pools, and /tokens/{mint}/info for metadata, GeckoTerminal score, holder concentration, honeypot flag, and developer holdings, plus /tokens/{mint}/top_holders when configured on Analyst/Pro tier. Calls run through a cached server-side proxy so keys never reach the browser, and "Powered by CoinGecko API" (hyperlinked) appears on every screen.`
- **How does your project use Solana?**
  `All pool, token, and trade telemetry covers Solana via CoinGecko ("solana" network). In addition, GeckoGuard reads token mint accounts directly over Solana JSON-RPC (getAccountInfo jsonParsed) to verify real SPL/Token-2022 mint and freeze authorities plus Token-2022 extensions (PermanentDelegate, TransferFeeConfig, TransferHook, DefaultAccountState, MintCloseAuthority), and calls Jupiter Lite to simulate a 0.1 SOL -> Token -> SOL round-trip quote. Strictly read-only: no wallet, no signing, no live transactions.`
- **Team members' X handles:** `<YOUR_X_HANDLE>`
- **Any feedback (optional):**
  `The /tokens/{mint}/info endpoint exposes mint_authority, freeze_authority, holders distribution, is_honeypot, and developer_holding_percentage on a Demo key, enabling strong rug-risk scoring early, while top_holders unlocks deeper concentration checks on the Analyst tier. Surfacing those exact /info fields more prominently in SDK examples would help new builders.`

## Known Boundaries

- Strictly read-only: never signs or broadcasts Solana transactions (`autonomousSwapPermitted=false`).
- In-memory Watchdog rules/alerts reset on server restart (capped ring buffers).
- Public Solana RPC and Jupiter endpoints may rate-limit under heavy load; GeckoGuard degrades gracefully to CoinGecko telemetry without crashing.
- Zero external npm runtime dependencies (Node.js 24+ native HTTP/ESM/fetch).
