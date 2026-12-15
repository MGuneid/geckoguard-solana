import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { CoinGeckoSolanaClient, TOKEN_2022_PROGRAM, loadLocalEnv } from '../src/coingecko.mjs';
import os from 'node:os';
import { scorePoolAndToken } from '../src/riskEngine.mjs';
import { createGeckoGuardServer } from '../src/server.mjs';
import { createRateLimiter } from '../src/rateLimit.mjs';
import { WatchdogEngine } from '../src/watchdog.mjs';
import { createMcpHandler } from '../src/mcpHandler.mjs';
import { GeckoGuardAgent } from '../src/agentTools.mjs';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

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

const liveClient = new CoinGeckoSolanaClient();
const LIVE_SKIP = liveClient.apiKey ? false : 'COINGECKO_API_KEY not set (live integration test skipped)';

test('live HTTP integration serves CoinGecko attribution and live Solana trending pools without secret leaks', { skip: LIVE_SKIP }, async () => {
  const client = liveClient;
  const server = createGeckoGuardServer({ client });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /Powered by CoinGecko API/);

    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.attribution, 'Powered by CoinGecko API');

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

test('authority, honeypot and holder-concentration factors raise risk (CoinGecko token info only)', () => {
  const now = Date.parse('2026-12-02T12:00:00Z');
  const res = scorePoolAndToken({
    nowMs: now,
    pool: { reserveUsd: 300_000, poolCreatedAt: '2026-11-01T00:00:00Z', volume24hUsd: 500_000, tx24hBuys: 300, tx24hSells: 280, priceChange24hPct: 4, coingeckoCoinId: null },
    tokenInfo: {
      data: { attributes: { websites: ['https://example.org'], mint_authority: 'yes', freeze_authority: 'yes', is_honeypot: 'yes', developer_holding_percentage: 35, holders: { distribution_percentage: { top_10: 91.2 } } } },
    },
  });
  const ids = res.factors.filter((f) => f.points > 0).map((f) => f.id);
  for (const id of ['mint_authority', 'freeze_authority', 'honeypot', 'holders', 'developer']) assert.ok(ids.includes(id), id);
  assert.equal(res.verdict, 'BLOCK_HIGH_RISK');
});

test('Solana RPC mint data overrides token info and renounced authorities score zero', () => {
  const now = Date.parse('2026-12-02T12:00:00Z');
  const base = { nowMs: now, pool: { reserveUsd: 300_000, poolCreatedAt: '2026-11-01T00:00:00Z', volume24hUsd: 500_000, tx24hBuys: 300, tx24hSells: 280, priceChange24hPct: 4, coingeckoCoinId: 'x' } };
  const clean = scorePoolAndToken({ ...base, tokenInfo: { data: { attributes: { mint_authority: 'yes', freeze_authority: 'yes' } } }, onchainMint: { available: true, mintAuthority: null, freezeAuthority: null } });
  assert.equal(clean.factors.some((f) => f.id === 'mint_authority' || f.id === 'freeze_authority'), false);
  assert.ok(clean.factors.some((f) => f.id === 'authorities' && f.points === 0));
  const live = scorePoolAndToken({ ...base, onchainMint: { available: true, mintAuthority: 'Auth111', freezeAuthority: null } });
  assert.ok(live.factors.some((f) => f.id === 'mint_authority' && f.points === 5), 'listed token gets half penalty');
});

test('getMintOnchain parses a jsonParsed SPL mint account from Solana RPC', async () => {
  const fakeFetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    assert.equal(body.method, 'getAccountInfo');
    return {
      ok: true,
      status: 200,
      json: async () => ({ result: { value: { owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', data: { parsed: { type: 'mint', info: { decimals: 6, supply: '1000', mintAuthority: null, freezeAuthority: 'F1' } } } } } }),
    };
  };
  const client = new CoinGeckoSolanaClient({ fetchImpl: fakeFetch, apiKey: 'unit-test-key' });
  const out = await client.getMintOnchain('So11111111111111111111111111111111111111112');
  assert.equal(out.available, true);
  assert.equal(out.mintAuthority, null);
  assert.equal(out.freezeAuthority, 'F1');
});

test('getMintOnchain decodes Token-2022 extensions cleanly', async () => {
  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      result: {
        value: {
          owner: TOKEN_2022_PROGRAM,
          data: {
            parsed: {
              type: 'mint',
              info: {
                decimals: 9,
                supply: '500000',
                mintAuthority: null,
                freezeAuthority: null,
                extensions: [
                  { extension: 'permanentDelegate', state: { delegate: 'Del111' } },
                  { extension: 'transferFeeConfig', state: { newerTransferFee: { transferFeeBasisPoints: 650 } } },
                  { extension: 'defaultAccountState', state: { accountState: 'frozen' } },
                  { extension: 'transferHook', state: { programId: 'Hook111' } },
                  { extension: 'mintCloseAuthority', state: { closeAuthority: 'Cls111' } },
                ],
              },
            },
          },
        },
      },
    }),
  });
  const client = new CoinGeckoSolanaClient({ fetchImpl: fakeFetch, apiKey: 'unit-test-key' });
  const out = await client.getMintOnchain('Token2022Mint1111111111111111111111111111111');
  assert.equal(out.tokenProgram, 'token-2022');
  assert.equal(out.hasPermanentDelegate, true);
  assert.equal(out.transferFeeBps, 650);
  assert.equal(out.defaultFrozen, true);
  assert.equal(out.hasTransferHook, true);
  assert.equal(out.hasMintCloseAuthority, true);
  assert.deepEqual(out.extensions, [
    'permanentDelegate',
    'transferFeeConfig',
    'defaultAccountState',
    'transferHook',
    'mintCloseAuthority',
  ]);
});

test('scorePoolAndToken penalizes dangerous Token-2022 extensions', () => {
  const now = Date.parse('2026-12-06T12:00:00Z');
  const res = scorePoolAndToken({
    nowMs: now,
    pool: { reserveUsd: 500_000, poolCreatedAt: '2026-01-01T00:00:00Z', volume24hUsd: 200_000, tx24hBuys: 200, tx24hSells: 180, priceChange24hPct: 3, coingeckoCoinId: 'x' },
    onchainMint: {
      available: true,
      tokenProgram: 'token-2022',
      mintAuthority: null,
      freezeAuthority: null,
      hasPermanentDelegate: true,
      defaultFrozen: true,
      transferFeeBps: 500,
      hasTransferHook: true,
      hasMintCloseAuthority: true,
    },
  });
  const ids = res.factors.filter((f) => f.points > 0).map((f) => f.id);
  for (const id of ['t22_permanent_delegate', 't22_default_frozen', 't22_transfer_fee', 't22_transfer_hook', 't22_mint_close']) {
    assert.ok(ids.includes(id), `expected factor ${id}`);
  }
  assert.equal(res.verdict, 'BLOCK_HIGH_RISK');
});

test('scorePoolAndToken ignores revoked null Token-2022 delegate', async () => {
  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      result: {
        value: {
          owner: TOKEN_2022_PROGRAM,
          data: {
            parsed: {
              type: 'mint',
              info: {
                decimals: 6,
                supply: '100',
                mintAuthority: null,
                freezeAuthority: null,
                extensions: [{ extension: 'permanentDelegate', state: { delegate: null } }],
              },
            },
          },
        },
      },
    }),
  });
  const client = new CoinGeckoSolanaClient({ fetchImpl: fakeFetch, apiKey: 'unit-test-key' });
  const mintInfo = await client.getMintOnchain('RevokedDelMint111111111111111111111111111111');
  assert.equal(mintInfo.hasPermanentDelegate, false);
});

test('getJupiterRoundTrip measures normal round-trip symmetry and asymmetric trap', async () => {
  const cleanFetch = async (url) => {
    const u = new URL(url);
    const isBuy = u.searchParams.get('inputMint').startsWith('So11');
    return {
      ok: true,
      status: 200,
      json: async () => ({
        inAmount: isBuy ? '100000000' : '5000000',
        outAmount: isBuy ? '5000000' : '99400000',
        priceImpactPct: '0.001',
        routePlan: [{ swapInfo: { label: isBuy ? 'Orca' : 'Raydium' } }],
      }),
    };
  };
  const cleanClient = new CoinGeckoSolanaClient({ fetchImpl: cleanFetch, apiKey: 'unit-test-key' });
  const sym = await cleanClient.getJupiterRoundTrip('MintSym1111111111111111111111111111111111111', '100000000');
  assert.equal(sym.available, true);
  assert.equal(sym.roundTripLossBps, 60);
  assert.equal(sym.honeypotSuspected, false);
  assert.deepEqual(sym.routeLabels, ['Orca', 'Raydium']);

  const trapFetch = async (url) => {
    const u = new URL(url);
    const isBuy = u.searchParams.get('inputMint').startsWith('So11');
    return isBuy
      ? { ok: true, status: 200, json: async () => ({ inAmount: '100000000', outAmount: '9000', priceImpactPct: '0.01', routePlan: [] }) }
      : { ok: false, status: 400, json: async () => ({}) };
  };
  const trapClient = new CoinGeckoSolanaClient({ fetchImpl: trapFetch, apiKey: 'unit-test-key' });
  const trap = await trapClient.getJupiterRoundTrip('MintTrap111111111111111111111111111111111111', '100000000');
  assert.equal(trap.available, true);
  assert.equal(trap.honeypotSuspected, true);
  assert.equal(trap.roundTripLossBps, 10000);
});

test('scorePoolAndToken scores Jupiter round-trip honeypot and clean pass factor', () => {
  const base = {
    nowMs: Date.parse('2026-12-06T12:00:00Z'),
    pool: { reserveUsd: 500_000, poolCreatedAt: '2026-01-01T00:00:00Z', volume24hUsd: 200_000, tx24hBuys: 200, tx24hSells: 180, priceChange24hPct: 2, coingeckoCoinId: 'sol-ok' },
    tokenInfo: { data: { attributes: { gt_score: 85, websites: ['https://example.org'] } } },
  };
  const bad = scorePoolAndToken({ ...base, jupiterRoundTrip: { available: true, roundTripLossBps: 7500, honeypotSuspected: true, routeLabels: ['PoolA'] } });
  const badFactor = bad.factors.find((f) => f.id === 'jupiter_roundtrip');
  assert.equal(badFactor.points, 35);

  const ok = scorePoolAndToken({ ...base, jupiterRoundTrip: { available: true, roundTripLossBps: 40, honeypotSuspected: false, routeLabels: ['Orca'] } });
  const okFactor = ok.factors.find((f) => f.id === 'jupiter_roundtrip');
  assert.equal(okFactor.points, 0);
  assert.equal(okFactor.severity, 'pass');
});

test('WatchdogEngine produces deterministic 64-hex SHA-256 digests and enforces bounded ring buffer', () => {
  const wd = new WatchdogEngine({ maxAlerts: 10 });
  const rule = wd.addRule({ target: 'Pool111', maxRiskScore: 50, minLiquidityUsd: 20_000 });
  assert.equal(wd.listRules().length, 1);

  const ev1 = wd.evaluate('Pool111', { riskScore: 72, verdict: 'BLOCK_HIGH_RISK' }, { name: 'Bad/SOL', poolAddress: 'Pool111', baseMint: 'Mint1', reserveUsd: 5000 });
  const ev2 = wd.evaluate('Pool111', { riskScore: 72, verdict: 'BLOCK_HIGH_RISK' }, { name: 'Bad/SOL', poolAddress: 'Pool111', baseMint: 'Mint1', reserveUsd: 5000 });
  assert.equal(ev1.triggered, true);
  assert.match(ev1.alerts[0].sha256, /^[0-9a-f]{64}$/);
  assert.equal(ev1.alerts[0].sha256, ev2.alerts[0].sha256);

  for (let i = 0; i < 15; i += 1) {
    wd.evaluate('Pool111', { riskScore: 80 + (i % 5), verdict: 'BLOCK_HIGH_RISK' }, { reserveUsd: 100 });
  }
  assert.equal(wd.listAlerts(50).length, 10);
  assert.equal(wd.removeRule(rule.id).removed, true);
});

test('MCP JSON-RPC 2.0 handler answers initialize, notification, ping, tools/list, and unknown method -32601', async () => {
  const agent = new GeckoGuardAgent(new CoinGeckoSolanaClient({ apiKey: 'unit-test-key' }));
  const mcp = createMcpHandler({ agent, version: '2.0.0' });

  const init = await mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(init.status, 200);
  assert.equal(init.body.result.protocolVersion, '2024-11-05');
  assert.equal(init.body.result.serverInfo.version, '2.0.0');
  assert.equal(init.body.result._meta.attribution, 'Powered by CoinGecko API');
  assert.equal(init.body.result.attribution, undefined);

  const notif = await mcp({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(notif.status, 202);
  assert.equal(notif.body, null);

  const ping = await mcp({ jsonrpc: '2.0', id: 2, method: 'ping' });
  assert.deepEqual(ping.body.result, {});

  const list = await mcp({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
  assert.equal(list.body.result.tools.length, 5);
  assert.ok(list.body.result.tools.some((t) => t.name === 'watchdog_evaluate'));

  const missing = await mcp({ jsonrpc: '2.0', id: 4, method: 'no/such/method' });
  assert.equal(missing.body.error.code, -32601);
});

test('MCP JSON-RPC 2.0 tools/call dispatches scan_trending_solana_pools cleanly', async () => {
  const fakeAgent = {
    scanPools: async (kind, limit) => ({ ok: true, kind, limit, summary: { total: 1 }, pools: [] }),
    watchdogEvaluate: async (args) => ({ ok: true, address: args.address, evaluation: { triggered: false } }),
  };
  const mcp = createMcpHandler({ agent: fakeAgent });
  const callRes = await mcp({
    jsonrpc: '2.0',
    id: 9,
    method: 'tools/call',
    params: { name: 'scan_trending_solana_pools', arguments: { limit: 3 } },
  });
  assert.equal(callRes.body.result.isError, false);
  const parsed = JSON.parse(callRes.body.result.content[0].text);
  assert.equal(parsed.limit, 3);

  const wdRes = await mcp({
    jsonrpc: '2.0',
    id: 10,
    method: 'tools/call',
    params: { name: 'watchdog_evaluate', arguments: { address: 'Pool111' } },
  });
  assert.equal(JSON.parse(wdRes.body.result.content[0].text).address, 'Pool111');
});

test('Server per-IP rate limiter enforces 429 with Retry-After and resets via nowFn', async () => {
  let fakeNow = 1_000_000;
  const client = new CoinGeckoSolanaClient({ apiKey: 'unit-test-key' });
  const server = createGeckoGuardServer({ client, rateLimitRpm: 2, nowFn: () => fakeNow });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const r1 = await fetch(`${base}/api/health`);
    const r2 = await fetch(`${base}/api/health`);
    const r3 = await fetch(`${base}/api/health`);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 429);
    assert.ok(Number(r3.headers.get('retry-after')) >= 1);

    fakeNow += 61_000;
    const r4 = await fetch(`${base}/api/health`);
    assert.equal(r4.status, 200);
  } finally {
    server.close();
  }
});

test('Server REST Watchdog & POST /mcp routes work end-to-end with mocked agent', async () => {
  const wd = new WatchdogEngine();
  const fakeClient = new CoinGeckoSolanaClient({ apiKey: 'unit-test-key' });
  const fakeAgent = {
    watchdog: wd,
    scanPools: async () => ({ ok: true, pools: [] }),
    inspectAddress: async (address) => ({
      ok: true,
      pool: { name: 'RISKY/SOL', poolAddress: address, baseMint: 'MintRisk111111111111111111111111111111111111', reserveUsd: 2000 },
      assessment: { riskScore: 88, verdict: 'BLOCK_HIGH_RISK', factors: [], guardrails: {} },
    }),
    answerQuery: async () => ({ ok: true, reply: 'ok' }),
    watchdogEvaluate: async ({ address }) => {
      const insp = await fakeAgent.inspectAddress(address);
      return { ok: true, address, pool: insp.pool, assessment: insp.assessment, evaluation: wd.evaluate(address, insp.assessment, insp.pool) };
    },
  };
  const server = createGeckoGuardServer({ client: fakeClient, agent: fakeAgent, watchdog: wd });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.attribution, 'Powered by CoinGecko API');
    assert.equal(health.version, '2.0.0');

    const postRule = await fetch(`${base}/api/watchdog/rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: '*', maxRiskScore: 55, minLiquidityUsd: 5000 }),
    });
    assert.equal(postRule.status, 201);
    const { rule } = await postRule.json();

    const evalRes = await fetch(`${base}/api/watchdog/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: 'PoolRisk11111111111111111111111111111111111' }),
    });
    assert.equal(evalRes.status, 200);
    const evalJson = await evalRes.json();
    assert.equal(evalJson.evaluation.triggered, true);
    assert.match(evalJson.evaluation.alerts[0].sha256, /^[0-9a-f]{64}$/);

    const alertsJson = await (await fetch(`${base}/api/watchdog/alerts`)).json();
    assert.equal(alertsJson.alerts.length, 1);

    const mcpTools = await (
      await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' }),
      })
    ).json();
    assert.equal(mcpTools.result.tools.length, 5);

    const del = await fetch(`${base}/api/watchdog/rules/${encodeURIComponent(rule.id)}`, { method: 'DELETE' });
    assert.equal(del.status, 200);
  } finally {
    server.close();
  }
});

test('Mocked /api/inspect/:addr propagates Token-2022 extensions and Jupiter round-trip data', async () => {
  const poolAddr = 'Poo1Test11111111111111111111111111111111111';
  const mintAddr = 'MintTest22222222222222222222222222222222222';
  const fakeFetch = async (url) => {
    const s = String(url);
    if (s.includes(`/pools/${poolAddr}/trades`)) {
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [] }) };
    }
    if (s.includes(`/pools/${poolAddr}`)) {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          data: {
            id: `solana_${poolAddr}`,
            attributes: {
              name: 'T22 / SOL',
              address: poolAddr,
              reserve_in_usd: '400000',
              pool_created_at: '2026-01-01T00:00:00Z',
              base_token_price_usd: '0.5',
              volume_usd: { h24: '150000' },
              transactions: { h24: { buys: 80, sells: 70 } },
              price_change_percentage: { h24: '2.5' },
            },
            relationships: {
              dex: { data: { id: 'raydium' } },
              base_token: { data: { id: `solana_${mintAddr}` } },
              quote_token: { data: { id: 'solana_So11111111111111111111111111111111111111112' } },
            },
          },
          included: [{ id: 'raydium', attributes: { name: 'Raydium' } }],
        }),
      };
    }
    if (s.includes(`/tokens/${mintAddr}/info`) || s.includes(`/tokens/${mintAddr}`)) {
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: { attributes: { gt_score: 70, websites: ['https://example.org'] } } }) };
    }
    if (s.includes('lite-api.jup.ag')) {
      const u = new URL(s);
      const isBuy = u.searchParams.get('inputMint').startsWith('So11');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          inAmount: isBuy ? '100000000' : '1000000',
          outAmount: isBuy ? '1000000' : '99000000',
          priceImpactPct: '0.002',
          routePlan: [{ swapInfo: { label: 'Raydium' } }],
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        result: {
          value: {
            owner: TOKEN_2022_PROGRAM,
            data: {
              parsed: {
                type: 'mint',
                info: {
                  decimals: 6,
                  supply: '1000000',
                  mintAuthority: null,
                  freezeAuthority: null,
                  extensions: [{ extension: 'transferFeeConfig', state: { newerTransferFee: { transferFeeBasisPoints: 250 } } }],
                },
              },
            },
          },
        },
      }),
    };
  };

  const client = new CoinGeckoSolanaClient({ fetchImpl: fakeFetch, apiKey: 'unit-test-key' });
  const server = createGeckoGuardServer({ client });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const out = await (await fetch(`${base}/api/inspect/${poolAddr}`)).json();
    assert.equal(out.ok, true);
    assert.equal(out.assessment.onchainMint.tokenProgram, 'token-2022');
    assert.equal(out.assessment.onchainMint.transferFeeBps, 250);
    assert.equal(out.assessment.jupiterRoundTrip.roundTripLossBps, 100);
  } finally {
    server.close();
  }
});

test('HTML attribution badge and footer match Powered by CoinGecko API', async () => {
  const client = new CoinGeckoSolanaClient({ apiKey: 'unit-test-key' });
  const server = createGeckoGuardServer({ client });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const html = await (await fetch(`http://127.0.0.1:${server.address().port}/`)).text();
    assert.match(html, /Powered by CoinGecko API/);
    assert.equal(html.includes('Data by CoinGecko API'), false);
  } finally {
    server.close();
  }
});

test('Real GeckoGuardAgent over mocked fetchImpl emits exactly 1 alert cycle on POST /api/watchdog/evaluate', async () => {
  const poolAddr = 'Poo1EvaA11111111111111111111111111111111111';
  const mintAddr = 'MintEvaA11111111111111111111111111111111111';
  const fakeFetch = async (url) => {
    const s = String(url);
    if (s.includes(`/pools/${poolAddr}/trades`)) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    if (s.includes(`/pools/${poolAddr}`)) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            id: `solana_${poolAddr}`,
            attributes: {
              name: 'RISKY / SOL',
              address: poolAddr,
              reserve_in_usd: '2500',
              pool_created_at: '2026-12-06T10:00:00Z',
              base_token_price_usd: '0.01',
              volume_usd: { h24: '90000' },
              transactions: { h24: { buys: 95, sells: 5 } },
              price_change_percentage: { h24: '250' },
            },
            relationships: {
              dex: { data: { id: 'pumpswap' } },
              base_token: { data: { id: `solana_${mintAddr}` } },
              quote_token: { data: { id: 'solana_So11111111111111111111111111111111111111112' } },
            },
          },
          included: [{ id: 'pumpswap', attributes: { name: 'PumpSwap' } }],
        }),
      };
    }
    if (s.includes(`/tokens/${mintAddr}`)) {
      return { ok: true, status: 200, json: async () => ({ data: { attributes: { websites: [] } } }) };
    }
    if (s.includes('lite-api.jup.ag')) {
      return { ok: false, status: 400, json: async () => ({}) };
    }
    return { ok: false, status: 500, json: async () => ({}) };
  };

  const client = new CoinGeckoSolanaClient({ fetchImpl: fakeFetch, apiKey: 'unit-test-key' });
  const watchdog = new WatchdogEngine();
  const agent = new GeckoGuardAgent(client, { watchdog });
  const server = createGeckoGuardServer({ client, watchdog, agent });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const ruleRes = await fetch(`${base}/api/watchdog/rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: '*', maxRiskScore: 50, minLiquidityUsd: 10_000 }),
    });
    assert.equal(ruleRes.status, 201);

    const evalRes = await fetch(`${base}/api/watchdog/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: poolAddr }),
    });
    assert.equal(evalRes.status, 200);
    const evalJson = await evalRes.json();
    assert.equal(evalJson.ok, true);
    assert.equal(evalJson.evaluation.triggered, true);
    assert.equal(evalJson.evaluation.alerts.length, 1);

    const alertsRes = await fetch(`${base}/api/watchdog/alerts?limit=abc`);
    assert.equal(alertsRes.status, 200);
    const alertsJson = await alertsRes.json();
    assert.equal(alertsJson.alerts.length, 1, 'Expected exactly 1 alert cycle, not duplicates');

    const badOverrideRes = await fetch(`${base}/api/watchdog/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: poolAddr, maxRiskScore: 'NaN' }),
    });
    assert.equal(badOverrideRes.status, 400);
    const badOverrideJson = await badOverrideRes.json();
    assert.equal(badOverrideJson.ok, false);
    assert.equal(badOverrideJson.status, 400);
  } finally {
    server.close();
  }
});

test('Server enforces JSON parse (-32700 on /mcp, 400 on REST), 413 body limit, invalid UTF-8, Content-Type, and Origin checks', async () => {
  const client = new CoinGeckoSolanaClient({ apiKey: 'unit-test-key' });
  const server = createGeckoGuardServer({ client });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;

    // Malformed JSON on /mcp -> HTTP 400 JSON-RPC -32700
    const badMcp = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-valid-json',
    });
    assert.equal(badMcp.status, 400);
    const badMcpJson = await badMcp.json();
    assert.equal(badMcpJson.error.code, -32700);

    // Invalid UTF-8 on /mcp -> HTTP 400 JSON-RPC -32700
    const badUtf8Mcp = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: Buffer.from([0xff, 0xfe, 0x7b]),
    });
    assert.equal(badUtf8Mcp.status, 400);
    assert.equal((await badUtf8Mcp.json()).error.code, -32700);

    // Malformed JSON on REST -> HTTP 400
    const badRest = await fetch(`${base}/api/watchdog/rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{broken',
    });
    assert.equal(badRest.status, 400);

    // Oversized body -> HTTP 413
    const huge = JSON.stringify({ prompt: 'a'.repeat(70 * 1024) });
    const hugeRes = await fetch(`${base}/api/agent/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: huge,
    });
    assert.equal(hugeRes.status, 413);

    // Wrong Content-Type on mutating JSON endpoint -> 415
    const wrongCt = await fetch(`${base}/api/watchdog/rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ target: '*' }),
    });
    assert.equal(wrongCt.status, 415);

    // NaN / invalid Watchdog rule -> 400
    const nanRule = await fetch(`${base}/api/watchdog/rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: '*', maxRiskScore: NaN, minLiquidityUsd: 1000 }),
    });
    assert.equal(nanRule.status, 400);

    const infRule = await fetch(`${base}/api/watchdog/rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: '*', maxRiskScore: 'Infinity' }),
    });
    assert.equal(infRule.status, 400);

    // Cross-origin Origin: https://evil.tld -> 403
    const evilOrigin = await fetch(`${base}/api/watchdog/rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.tld' },
      body: JSON.stringify({ target: '*' }),
    });
    assert.equal(evilOrigin.status, 403);

    // Localhost Origin allowed
    const localOrigin = await fetch(`${base}/api/watchdog/rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:3101' },
      body: JSON.stringify({ target: '*', maxRiskScore: 55, minLiquidityUsd: 5000 }),
    });
    assert.equal(localOrigin.status, 201);

    // Invalid /api/inspect/:addr -> 400
    const badInspect = await fetch(`${base}/api/inspect/not-a-solana-address`);
    assert.equal(badInspect.status, 400);

    // Static traversal rejected cleanly
    const trav = await fetch(`${base}/..%2fpackage.json`);
    assert.equal(trav.status, 404);
  } finally {
    server.close();
  }
});

test('Server handles non-numeric limit on /api/scan/trending, POST /api/agent/query, and 429 on /mcp', async () => {
  const poolAddr = 'Poo1Scan11111111111111111111111111111111111';
  const mintAddr = 'MintScan11111111111111111111111111111111111';
  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      data: Array.from({ length: 15 }, (_, idx) => ({
        id: `solana_${poolAddr.slice(0, -2)}${String(idx).padStart(2, '0')}`,
        attributes: {
          name: `TOK${idx} / SOL`,
          address: `${poolAddr.slice(0, -2)}${String(idx).padStart(2, '0')}`,
          reserve_in_usd: '300000',
          pool_created_at: '2026-01-01T00:00:00Z',
          base_token_price_usd: '1.2',
          volume_usd: { h24: '150000' },
          transactions: { h24: { buys: 120, sells: 100 } },
          price_change_percentage: { h24: '5' },
        },
        relationships: {
          dex: { data: { id: 'raydium' } },
          base_token: { data: { id: `solana_${mintAddr}` } },
          quote_token: { data: { id: 'solana_So11111111111111111111111111111111111111112' } },
        },
      })),
      included: [{ id: 'raydium', attributes: { name: 'Raydium' } }],
    }),
  });

  const client = new CoinGeckoSolanaClient({ fetchImpl: fakeFetch, apiKey: 'unit-test-key' });
  const server = createGeckoGuardServer({ client, rateLimitRpm: 3 });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;

    // Non-numeric limit defaults cleanly to 12
    const scanRes = await fetch(`${base}/api/scan/trending?limit=abc`);
    assert.equal(scanRes.status, 200);
    const scanJson = await scanRes.json();
    assert.equal(scanJson.ok, true);
    assert.equal(scanJson.pools.length, 12);

    // POST /api/agent/query works
    const askRes = await fetch(`${base}/api/agent/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'scan trending pools' }),
    });
    assert.equal(askRes.status, 200);
    const askJson = await askRes.json();
    assert.equal(askJson.ok, true);
    assert.equal(askJson.toolUsed, 'scan_trending_solana_pools');

    // 3rd request hits limit, 4th on /mcp returns 429
    const mcpOk = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    assert.equal(mcpOk.status, 200);

    const mcp429 = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
    });
    assert.equal(mcp429.status, 429);
    assert.ok(Number(mcp429.headers.get('retry-after')) >= 1);
  } finally {
    server.close();
  }
});

test('createRateLimiter sweeps expired entries and enforces 5000-entry Map cap; client cache caps at 500 and scrubs RPC URL', async () => {
  let fakeNow = 100_000;
  const limiter = createRateLimiter({ rpm: 5, windowMs: 60_000, nowFn: () => fakeNow });
  for (let i = 0; i < 5200; i += 1) {
    limiter(`10.0.${Math.floor(i / 256)}.${i % 256}`);
  }
  assert.ok(limiter.size() <= 5000, `Expected hits Map <= 5000, got ${limiter.size()}`);

  // After window expires, expired entries sweep away cleanly
  fakeNow += 65_000;
  limiter('10.99.99.99');
  assert.equal(limiter.size(), 1);

  // Watchdog rule cap 200 & non-finite validation
  const wd = new WatchdogEngine();
  assert.throws(() => wd.addRule({ target: '*', maxRiskScore: NaN }), /finite number/);
  assert.throws(() => wd.addRule({ target: '*', minLiquidityUsd: -5 }), /finite number/);
  for (let i = 0; i < 200; i += 1) {
    wd.addRule({ target: `Pool${i}` });
  }
  assert.throws(() => wd.addRule({ target: 'Pool200' }), /limit exceeded/);
  assert.equal(wd.listAlerts(NaN).length, 0);

  // CoinGecko client cache bound (500) + RPC URL scrubbing + non-finite honeypot outAmount
  const prevRpc = process.env.SOLANA_RPC_URL;
  process.env.SOLANA_RPC_URL = 'https://rpc.example.invalid/?api-key=SUPER_SECRET_TOKEN_999';
  try {
    const fakeFetch = async (url) => {
      const s = String(url);
      if (s.includes('rpc.example.invalid')) {
        throw new Error(`connect ECONNREFUSED ${process.env.SOLANA_RPC_URL}`);
      }
      if (s.includes('lite-api.jup.ag')) {
        return { ok: true, status: 200, json: async () => ({ outAmount: 'not-a-number', priceImpactPct: '0', routePlan: [] }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };
    const client = new CoinGeckoSolanaClient({ fetchImpl: fakeFetch, apiKey: 'unit-test-key' });
    for (let i = 0; i < 520; i += 1) {
      await client.request(`/onchain/test/${i}`);
    }
    assert.ok(client.cache.size <= 500, `Expected cache <= 500, got ${client.cache.size}`);

    const mintRes = await client.getMintOnchain('So11111111111111111111111111111111111111112');
    assert.equal(mintRes.available, false);
    assert.equal(mintRes.reason.includes('SUPER_SECRET_TOKEN_999'), false);

    const rt = await client.getJupiterRoundTrip('MintNonFinite1111111111111111111111111111111', '100000000');
    assert.equal(rt.honeypotSuspected, true);
    assert.equal(rt.roundTripLossBps, 10000);
  } finally {
    if (prevRpc === undefined) delete process.env.SOLANA_RPC_URL;
    else process.env.SOLANA_RPC_URL = prevRpc;
  }

  // Frontend regression guard: .chip[data-prompt] prevents #wd-eval-current from triggering Ask-Agent
  const appJs = fs.readFileSync(path.resolve('public/app.js'), 'utf8');
  assert.match(appJs, /querySelectorAll\(['"]\.chip\[data-prompt\]['"]\)/);
});

function httpJsonRequest(port, { method = 'GET', reqPath = '/api/health', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, text, json: JSON.parse(text) });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('Server allows deployed HTTPS same-origin, SPACE_HOST, RENDER_EXTERNAL_URL, ALLOWED_ORIGINS, and rejects cross/insecure origins', async () => {
  const client = new CoinGeckoSolanaClient({ apiKey: 'unit-test-key' });
  const server = createGeckoGuardServer({
    client,
    allowedOrigins: ['https://owner-geckoguard.hf.space'],
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const prevSpace = process.env.SPACE_HOST;
  const prevRender = process.env.RENDER_EXTERNAL_URL;
  const prevAllowed = process.env.ALLOWED_ORIGINS;
  try {
    const port = server.address().port;
    const ruleBody = JSON.stringify({ target: '*', maxRiskScore: 55, minLiquidityUsd: 5000 });

    const sameHttps = await httpJsonRequest(port, {
      method: 'POST',
      reqPath: '/api/watchdog/rules',
      headers: {
        Host: 'geckoguard-solana.onrender.com',
        Origin: 'https://geckoguard-solana.onrender.com',
        'Content-Type': 'application/json',
      },
      body: ruleBody,
    });
    assert.equal(sameHttps.status, 201);

    const crossHttps = await httpJsonRequest(port, {
      method: 'POST',
      reqPath: '/api/watchdog/rules',
      headers: {
        Host: 'geckoguard-solana.onrender.com',
        Origin: 'https://evil.tld',
        'Content-Type': 'application/json',
      },
      body: ruleBody,
    });
    assert.equal(crossHttps.status, 403);

    const insecureSameHost = await httpJsonRequest(port, {
      method: 'POST',
      reqPath: '/api/watchdog/rules',
      headers: {
        Host: 'geckoguard-solana.onrender.com',
        Origin: 'http://geckoguard-solana.onrender.com',
        'Content-Type': 'application/json',
      },
      body: ruleBody,
    });
    assert.equal(insecureSameHost.status, 403);

    const optAllowed = await httpJsonRequest(port, {
      method: 'POST',
      reqPath: '/mcp',
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: 'https://owner-geckoguard.hf.space',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    assert.equal(optAllowed.status, 200);

    process.env.SPACE_HOST = 'space-env-geckoguard.hf.space';
    process.env.RENDER_EXTERNAL_URL = 'https://env-geckoguard.onrender.com';
    process.env.ALLOWED_ORIGINS = 'https://custom.geckoguard.example';

    for (const origin of [
      'https://space-env-geckoguard.hf.space',
      'https://env-geckoguard.onrender.com',
      'https://custom.geckoguard.example',
    ]) {
      const r = await httpJsonRequest(port, {
        method: 'GET',
        reqPath: '/api/health',
        headers: { Host: `127.0.0.1:${port}`, Origin: origin },
      });
      assert.equal(r.status, 200, `Expected ${origin} to be allowed`);
    }
  } finally {
    if (prevSpace === undefined) delete process.env.SPACE_HOST;
    else process.env.SPACE_HOST = prevSpace;
    if (prevRender === undefined) delete process.env.RENDER_EXTERNAL_URL;
    else process.env.RENDER_EXTERNAL_URL = prevRender;
    if (prevAllowed === undefined) delete process.env.ALLOWED_ORIGINS;
    else process.env.ALLOWED_ORIGINS = prevAllowed;
    server.close();
  }
});

test('loadLocalEnv keeps COINGECKO_API_KEY and COINGECKO_API_TIER consistent with .env over stale global env', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-env-'));
  const savedKey = process.env.COINGECKO_API_KEY;
  const savedTier = process.env.COINGECKO_API_TIER;
  const savedPort = process.env.PORT;
  try {
    process.env.COINGECKO_API_KEY = 'fake-global-demo-key';
    process.env.COINGECKO_API_TIER = 'pro';
    process.env.PORT = '3999';
    fs.writeFileSync(
      path.join(dir, '.env'),
      'COINGECKO_API_KEY=fake-local-pro-key\nCOINGECKO_API_TIER=pro\nPORT=3101\n',
    );
    loadLocalEnv(dir);
    assert.equal(process.env.COINGECKO_API_KEY, 'fake-local-pro-key');
    assert.equal(process.env.COINGECKO_API_TIER, 'pro');
    assert.equal(process.env.PORT, '3999', 'non-CoinGecko host env vars still win');

    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-noenv-'));
    loadLocalEnv(emptyDir);
    assert.equal(process.env.COINGECKO_API_KEY, 'fake-local-pro-key');
  } finally {
    if (savedKey === undefined) delete process.env.COINGECKO_API_KEY;
    else process.env.COINGECKO_API_KEY = savedKey;
    if (savedTier === undefined) delete process.env.COINGECKO_API_TIER;
    else process.env.COINGECKO_API_TIER = savedTier;
    if (savedPort === undefined) delete process.env.PORT;
    else process.env.PORT = savedPort;
  }
});

test('Trusted proxy X-Forwarded-For isolates per-IP rate limiting when SPACE_HOST is set', async () => {
  const prevSpaceHost = process.env.SPACE_HOST;
  process.env.SPACE_HOST = 'geckoguard-test.hf.space';
  const client = new CoinGeckoSolanaClient({ apiKey: 'unit-test-key' });
  const server = createGeckoGuardServer({ client, rateLimitRpm: 2 });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const rA1 = await fetch(`${base}/api/health`, { headers: { 'X-Forwarded-For': '203.0.113.10' } });
    const rA2 = await fetch(`${base}/api/health`, { headers: { 'X-Forwarded-For': '203.0.113.10' } });
    const rA3 = await fetch(`${base}/api/health`, { headers: { 'X-Forwarded-For': '203.0.113.10' } });
    const rB1 = await fetch(`${base}/api/health`, { headers: { 'X-Forwarded-For': '198.51.100.22' } });
    const rB2 = await fetch(`${base}/api/health`, { headers: { 'X-Forwarded-For': '198.51.100.22' } });
    assert.equal(rA1.status, 200);
    assert.equal(rA2.status, 200);
    assert.equal(rA3.status, 429);
    assert.equal(rB1.status, 200);
    assert.equal(rB2.status, 200);
  } finally {
    if (prevSpaceHost === undefined) delete process.env.SPACE_HOST;
    else process.env.SPACE_HOST = prevSpaceHost;
    server.close();
  }
});
