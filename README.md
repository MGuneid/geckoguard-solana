# GeckoGuard v2: Solana Pre-Trade Risk Guardrails & MCP Server

**Hackathon:** CoinGecko "Long Tail" on Solana (Superteam Earn), track **AI Agents**
**Attribution:** [Powered by CoinGecko API](https://www.coingecko.com/en/api)
**Live demo:** `<LIVE_URL>` *(deploy via `render.yaml` or `Dockerfile` / Hugging Face Spaces; see [`SUBMISSION.md`](SUBMISSION.md))*
**Demo video:** https://youtu.be/I8VbmuzYDfc *(1m 11s live walkthrough; shot list in [`SUBMISSION.md`](SUBMISSION.md))*

GeckoGuard v2 scores any Solana DEX pool or token mint before an agent or trader interacts with it. Scoring is deterministic over CoinGecko Solana onchain pool/token/trade data, Solana JSON-RPC mint & Token-2022 inspection, and Jupiter `SOL -> Mint -> SOL` round-trip execution checks. Every verdict returns itemized risk factors and guardrails (`autonomousSwapPermitted=false`, `writeRequiresConfirmation=true`).

![GeckoGuard v2 scanner, inspector, and Watchdog](docs/screenshot-v2.png)

![GeckoGuard Inspector & Watchdog SHA-256 Alerts](docs/screenshots/02-inspector-watchdog.png)

## Features

- **Solana Pool Scanner:** Ranks trending and new Solana pools via CoinGecko onchain endpoints with risk score (0 to 100) and verdict (`ALLOW_WATCH`, `CAUTION`, `BLOCK_HIGH_RISK`).
- **Token-2022 Extension Decoder (`src/coingecko.mjs`):** Parses SPL Token vs Token-2022 mints via Solana JSON-RPC `getAccountInfo` (`permanentDelegate`, `transferFeeConfig` fee bps, `defaultAccountState`, `transferHook`, `mintCloseAuthority`, `nonTransferable`).
- **Jupiter Round-Trip Simulation (`SOL -> Mint -> SOL`):** Quotes entry and exit legs via Jupiter Lite to compute round-trip loss bps and flag asymmetric sell traps (`honeypotSuspected`).
- **MCP JSON-RPC 2.0 Server:** HTTP transport at `POST /mcp` and stdio transport via `npm run mcp` (`src/mcpServer.mjs`) implementing `initialize`, `notifications/initialized`, `ping`, `tools/list`, and `tools/call` across five tools including `watchdog_evaluate`.
- **Watchdog Policy & Alert Engine (`src/watchdog.mjs`):** In-memory risk/liquidity policy rules (`GET/POST/DELETE /api/watchdog/rules`, `POST /api/watchdog/evaluate`, `GET /api/watchdog/alerts`) with canonical SHA-256 alert digests.
- **Per-IP Rate Limiter (`src/rateLimit.mjs`):** Sliding-window request limiter on API routes and `/mcp` configured via `RATE_LIMIT_RPM` (default 120), emitting HTTP 429 + `Retry-After`.
- **CLI:** `npm run scan`, `node src/cli.mjs inspect <address>`, `node src/cli.mjs ask "<text>"`.

## How CoinGecko API is used

Server-side only. `COINGECKO_API_KEY` stays in server memory and is cached for 60 seconds per route.

- `/onchain/networks/solana/trending_pools` and `/new_pools`
- `/onchain/networks/solana/pools/{pool}` and `/pools/{pool}/trades`
- `/onchain/networks/solana/tokens/{mint}`, `/tokens/{mint}/pools`, and `/tokens/{mint}/info`
- Optional Analyst/Pro key: `/onchain/networks/solana/tokens/{mint}/top_holders`

## How Solana is used

- **CoinGecko Solana Telemetry:** All pool discovery, trade-tape, and token-risk routes target the CoinGecko `"solana"` network.
- **Solana JSON-RPC Mint & Authority Decoding:** Calls `getAccountInfo` with `jsonParsed` encoding to distinguish SPL Token vs. Token-2022 mints, check active `mintAuthority` / `freezeAuthority`, and decode Token-2022 extensions (`PermanentDelegate`, `TransferFeeConfig`, `TransferHook`, `DefaultAccountState`, `MintCloseAuthority`).
- **Jupiter Lite Round-Trip Execution Checks:** Simulates `SOL -> Mint -> SOL` swaps via Jupiter Lite to detect asymmetric sell traps, high round-trip slippage, and missing exit liquidity.
- **Strictly Read-Only Scope:** Never connects a wallet, signs transactions, or broadcasts onchain swaps (`autonomousSwapPermitted=false`).

## Run Locally

Requires Node.js 24+ (zero external npm packages).

```bash
cp .env.example .env        # configure COINGECKO_API_KEY (and COINGECKO_API_TIER=pro if Analyst)
npm start                   # HTTP console + MCP endpoint at http://127.0.0.1:3101
npm run mcp                 # stdio MCP JSON-RPC 2.0 server
npm test                    # 25 local/HTTP/MCP checks (+ live check when COINGECKO_API_KEY is set)
```

Optional environment variables: `PORT`, `HOST`, `SOLANA_RPC_URL`, `RATE_LIMIT_RPM`, `ALLOWED_ORIGINS`.

## Deploy (Render or Hugging Face Spaces)

- **Render (`render.yaml`):** Free Node 24 web service (`buildCommand: node --version`, `startCommand: npm start`, `healthCheckPath: /api/health`). Set secret env var `COINGECKO_API_KEY` (plus `COINGECKO_API_TIER=pro` for Analyst keys and optional `SOLANA_RPC_URL`).
- **Hugging Face Spaces (`Dockerfile`):** Node 24 Alpine container exposing `7860` (`HOST=0.0.0.0 PORT=7860`, non-root `USER node`). Set `COINGECKO_API_KEY` as a Space secret and `COINGECKO_API_TIER=pro` (optional `SOLANA_RPC_URL`). See [`SUBMISSION.md`](SUBMISSION.md) for the HF Space `README.md` YAML header.
- **Same-origin HTTPS security:** Deployed same-origin HTTPS `Host` headers plus `RENDER_EXTERNAL_URL`, `SPACE_HOST`, and optional comma-separated `ALLOWED_ORIGINS` are accepted on `/api/*` and `/mcp`, while cross-origin and plain HTTP public origins return HTTP `403`.

## Demo script

1. Start the server (`npm start`) and open `http://127.0.0.1:3101` (`1440px` width); note the header MCP pill (`5 tools · /mcp`), CoinGecko tier badge, and `"Powered by CoinGecko API"` attribution.
2. Compare **Trending Pools** vs **New Launches** risk distributions.
3. Select a pool row to inspect Token-2022 extension pills, Jupiter `0.1 SOL` quote and round-trip loss bps, 300-trade tape, Solana RPC authority status, and itemized score factors.
4. Add a Watchdog rule (`*`, `maxRiskScore=60`), click **Evaluate Selected Target**, and inspect the resulting SHA-256 alert digest.
5. Verify `POST /mcp` (`initialize`, `tools/list`, `tools/call`) and run `node --test` locally.

## Architecture

```mermaid
flowchart LR
  UI["Web console (public/)"] --> S["HTTP server + Rate Limiter (src/server.mjs)"]
  MCP["AI Agents (HTTP /mcp or stdio src/mcpServer.mjs)"] --> MH["JSON-RPC 2.0 MCP Handler (src/mcpHandler.mjs)"]
  S --> MH
  S --> A["Tool Router (src/agentTools.mjs)"]
  MH --> A
  A --> R["Rules Engine (src/riskEngine.mjs)"]
  A --> W["Watchdog Engine (src/watchdog.mjs)"]
  A --> CG["CoinGecko + RPC + Jupiter Client (src/coingecko.mjs)"]
```

## Known Limits

- Read-only pre-trade analysis: no wallet connection, transaction signing, or onchain submission.
- Watchdog rules and alerts are stored in memory per process.
- Public Solana RPC and Jupiter endpoints impose external rate limits; timeouts degrade gracefully without halting scoring.

## Development & Verification

Implemented and verified locally against live CoinGecko, Solana RPC and Jupiter endpoints; full automated suite passing (`npm test`).

