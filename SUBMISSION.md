# SUBMISSION: GeckoGuard v2

Track: **AI Agents** (CoinGecko "Long Tail" on Solana, Superteam Earn)
Deadline: 15 Dec 2026 23:59 UTC (4:59 PM Calgary)

## Summary

Long-tail Solana markets fail automated agents through unrevoked authorities, predatory Token-2022 extensions, and one-way sell traps. GeckoGuard v2 acts as a pre-trade safety barrier using live CoinGecko Solana onchain telemetry, Solana JSON-RPC mint & Token-2022 extension decoding, and Jupiter `SOL -> Mint -> SOL` round-trip impact simulation. Agents query GeckoGuard over a standard JSON-RPC 2.0 MCP endpoint (`POST /mcp` or stdio `npm run mcp`), while Watchdog policies compute deterministic SHA-256 alert digests whenever thresholds breach.

## Implemented Capabilities

- Trending & new Solana pool scanner powered by CoinGecko Onchain API (`Powered by CoinGecko API`).
- Token-2022 extension decoder (`permanentDelegate`, `transferFeeConfig`, `defaultAccountState`, `transferHook`, `mintCloseAuthority`, `nonTransferable`).
- Jupiter `SOL -> Mint -> SOL` round-trip symmetry check for sell-trap / extreme slippage detection.
- Full JSON-RPC 2.0 MCP server (HTTP `/mcp` + stdio `src/mcpServer.mjs`) exposing five tools (`scan_trending_solana_pools`, `scan_new_solana_pools`, `inspect_solana_pool_or_mint`, `ask_geckoguard_agent`, `watchdog_evaluate`).
- Watchdog Policy & Alert Engine (`src/watchdog.mjs`) with REST CRUD (`/api/watchdog/rules`, `/api/watchdog/alerts`, `/api/watchdog/evaluate`) and canonical SHA-256 alert hashes.
- Per-IP sliding-window API rate limiter (`RATE_LIMIT_RPM`).

## Run Commands

```bash
cp .env.example .env
npm start
npm run mcp
npm test
```

## Demo Outline (2m 45s)

1. Point out header MCP badge, tier pill, and `"Powered by CoinGecko API"` attribution (`http://127.0.0.1:3101`).
2. Compare **Trending Pools** vs **New Launches** risk distributions.
3. Click a pool row to inspect Token-2022 extension chips, Jupiter `0.1 SOL` quote + round-trip loss bps, 300-trade tape, Solana RPC authority checks, and itemized score factors.
4. Add a Watchdog rule (`*` target, `maxRiskScore=60`), click **Evaluate Selected Target**, and inspect the resulting SHA-256 alert digest.
5. Demonstrate JSON-RPC `POST /mcp` (`initialize`, `tools/list`, `tools/call`) and terminal `npm test`.

## Known Boundaries

- Strictly read-only: never signs or broadcasts Solana transactions (`autonomousSwapPermitted=false`).
- In-memory Watchdog rules/alerts reset on server restart.
- Zero external npm runtime dependencies (Node.js 24+ native HTTP/ESM/fetch).
