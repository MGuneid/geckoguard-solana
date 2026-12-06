import { CoinGeckoSolanaClient } from './coingecko.mjs';
import { GeckoGuardAgent } from './agentTools.mjs';

async function main() {
  const args = process.argv.slice(2);
  const cmd = (args[0] || 'scan').toLowerCase();
  const client = new CoinGeckoSolanaClient();
  const agent = new GeckoGuardAgent(client);

  if (cmd === 'inspect' && args[1]) {
    const out = await agent.inspectAddress(args[1]);
    console.log(JSON.stringify(out, null, 2));
    process.exit(out.ok ? 0 : 1);
  }

  if (cmd === 'ask' && args.slice(1).length) {
    const out = await agent.answerQuery(args.slice(1).join(' '));
    console.log(out.reply || JSON.stringify(out, null, 2));
    process.exit(out.ok ? 0 : 1);
  }

  const kind = cmd === 'new' ? 'new' : 'trending';
  const out = await agent.scanPools(kind, 10);
  if (!out.ok) {
    console.error('Scan failed:', out.error);
    process.exit(1);
  }
  console.log(`GeckoGuard Solana Scan (${kind}) — Powered by CoinGecko API`);
  console.table(
    out.pools.map(({ pool, assessment }) => ({
      Pair: pool.name,
      DEX: pool.dex,
      PriceUSD: pool.priceUsd.toFixed(6),
      LiquidityUSD: Math.round(pool.reserveUsd),
      Vol24hUSD: Math.round(pool.volume24hUsd),
      RiskScore: assessment.riskScore,
      Verdict: assessment.verdict,
      MaxExpPct: assessment.guardrails.maxSuggestedExposurePct,
    })),
  );
}

main();
