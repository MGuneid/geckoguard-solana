# GeckoGuard — Autonomous Solana Rug-Risk & Guardrail Agent

**Track:** CoinGecko Long Tail Hackathon on Solana — **AI Agents**  
**Attribution:** [Data by CoinGecko API](https://www.coingecko.com/en/api)

GeckoGuard is an autonomous, guardrail-enforced Solana market intelligence agent built specifically for long-tail DEX pools. Unlike generic LLM chat wrappers, it enforces **deterministic safety guardrails** backed by real-time CoinGecko Onchain telemetry and live Jupiter swap price-impact checks.

---

## Architecture

```mermaid
flowchart LR
  U["User / MCP Client / Web UI"] --> S["Node.js HTTP & MCP Proxy (src/server.mjs)"]
  S --> A["Agent Tool Router (src/agentTools.mjs)"]
  A --> R["Deterministic Risk & Guardrail Engine (src/riskEngine.mjs)"]
  A --> CG["CoinGecko Dual-Tier Client + 60s Cache (src/coingecko.mjs)"]
  CG -->|"Demo or Pro/Analyst Header"| CGAPI["CoinGecko Onchain API (Solana)"]
  CG --> JUP["Jupiter Lite Swap Quote API"]
  R -->|"ALLOW_WATCH / CAUTION / BLOCK_HIGH_RISK"| U
```

---

## CoinGecko Endpoints Used

- `GET /onchain/networks/solana/trending_pools?include=base_token,quote_token,dex`
- `GET /onchain/networks/solana/new_pools?include=base_token,quote_token,dex`
- `GET /onchain/networks/solana/pools/{pool_address}?include=base_token,quote_token,dex`
- `GET /onchain/networks/solana/tokens/{mint}/pools`
- `GET /onchain/networks/solana/tokens/{mint}` and `/info`
- `GET /onchain/networks/solana/pools/{pool_address}/trades` (300-trade tape pressure)
- Optional Pro/Analyst (`COINGECKO_API_TIER=pro`): `GET /onchain/networks/solana/tokens/{mint}/top_holders`
- Cross-check execution impact: `GET https://lite-api.jup.ag/swap/v1/quote`

---

## 1-Command Run & Verification

Requires **Node.js 24+** (zero external `npm install` dependencies).

```bash
cp .env.example .env
# Add COINGECKO_API_KEY in .env (keep COINGECKO_API_TIER=demo, or set pro for Analyst/Pro key)
npm start
# Open http://127.0.0.1:3101
```

CLI mode and automated tests:

```bash
npm run scan
npm test
```

---

## Demo Video Script (`< 3 min`)

1. **0:00–0:20 (Hook):** New Solana long-tail pools launch every minute — trading agents without deterministic guardrails get trapped in illiquid or wash-traded pools.
2. **0:20–1:30 (Live Web Console):** Launch `npm start`, scan live Solana Trending and New Launches, point out `"Data by CoinGecko API"`, and show `ALLOW_WATCH` vs `BLOCK_HIGH_RISK` verdicts updating live.
3. **1:30–2:15 (Deep Inspection & Agent Query):** Click a pool (or ask the Agent box with a mint address) to inspect 300-trade tape pressure, CoinGecko metadata, Jupiter 0.1 SOL price-impact bps, and `autonomousSwapPermitted=false` safety bounds.
4. **2:15–2:45 (Architecture & Pro Upgrade):** Show dual-tier Demo/Pro client (`COINGECKO_API_TIER=pro` unlocking `/top_holders`), server-side key proxy, and `node --test` passing live integration checks.

---

## AI Tooling Disclosure

Built with AI coding assistance (progressive human-reviewed commits; deterministic risk math and live integration tests verified via `node --test`).  
**Data by CoinGecko API** — https://www.coingecko.com/en/api
