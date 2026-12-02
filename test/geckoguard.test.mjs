import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { CoinGeckoSolanaClient } from '../src/coingecko.mjs';
import { scorePoolAndToken } from '../src/riskEngine.mjs';
import { createGeckoGuardServer } from '../src/server.mjs';

test('deterministic risk engine gives ALLOW_WATCH to deep seasoned verified pool', () => {
  const now = Date.parse('2026-12-02T12:00:00Z');
  const res = scorePoolAndToken({
    nowMs: now,
    pool: {
      reserveUsd: 1_200_000,
      poolCreatedAt: '2026-01-01T00:00:00Z',
      volume24hUsd: 800_000,
      tx24hBuys: 450,
      tx24hSells: 420,
      priceChange24hPct: 8.4,
      coingeckoCoinId: 'solana-sample',
    },
    tokenInfo: {
      data: { attributes: { gt_score: 88, websites: ['https://example.org'] } },
    },
    jupiterQuote: {
      available: true,
      priceImpactBps: 12,
      routeHops: 2,
      routeLabels: ['Raydium', 'Orca'],
    },
  });

  assert.equal(res.verdict, 'ALLOW_WATCH');
  assert.ok(res.riskScore < 30);
  assert.equal(res.guardrails.readAllowed, true);
  assert.equal(res.guardrails.writeRequiresConfirmation, true);
  assert.equal(res.guardrails.autonomousSwapPermitted, false);
  assert.equal(res.guardrails.maxSuggestedExposurePct, 3);
});

test('deterministic risk engine blocks thin brand-new wash-traded unverified pool', () => {
  const now = Date.parse('2026-12-02T12:00:00Z');
  const res = scorePoolAndToken({
    nowMs: now,
    pool: {
      reserveUsd: 3_500,
      poolCreatedAt: '2026-12-02T11:40:00Z',
      volume24hUsd: 120_000,
      tx24hBuys: 98,
      tx24hSells: 2,
      priceChange24hPct: 420,
      coingeckoCoinId: null,
    },
    tokenInfo: {
      data: { attributes: { websites: [] } },
    },
    jupiterQuote: {
      available: true,
      priceImpactBps: 850,
      routeHops: 1,
      routeLabels: ['PumpSwap'],
    },
  });

  assert.equal(res.verdict, 'BLOCK_HIGH_RISK');
  assert.ok(res.riskScore >= 60);
  assert.equal(res.guardrails.maxSuggestedExposurePct, 0);
  assert.equal(res.guardrails.autonomousSwapPermitted, false);
});

test('live HTTP integration serves CoinGecko attribution and live Solana trending pools without secret leaks', async () => {
  const client = new CoinGeckoSolanaClient();
  const server = createGeckoGuardServer({ client });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /Data by CoinGecko API/);

    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.attribution, 'Data by CoinGecko API');

    const scanRes = await fetch(`${base}/api/scan/trending?limit=5`);
    assert.equal(scanRes.status, 200);
    const scanText = await scanRes.text();
    if (client.apiKey) {
      assert.equal(scanText.includes(client.apiKey), false, 'API key must never leak in response');
    }
    assert.equal(scanText.includes('CG-'), false, 'CoinGecko key pattern must never appear in response');

    const scanJson = JSON.parse(scanText);
    assert.equal(scanJson.ok, true);
    assert.ok(Array.isArray(scanJson.pools) && scanJson.pools.length > 0, 'Expected live Solana pools');
    assert.ok(scanJson.pools[0].pool.poolAddress);
    assert.ok(['ALLOW_WATCH', 'CAUTION', 'BLOCK_HIGH_RISK'].includes(scanJson.pools[0].assessment.verdict));
  } finally {
    server.close();
  }
});
