import { SOL_MINT } from './coingecko.mjs';
import { buildIncludedMap, normalizePool, scorePoolAndToken } from './riskEngine.mjs';
import { WatchdogEngine } from './watchdog.mjs';

export const MCP_TOOL_DEFINITIONS = [
  {
    name: 'scan_trending_solana_pools',
    description: 'Fetch trending Solana DEX pools via CoinGecko Onchain API and score each pool with deterministic rug-risk guardrails.',
    inputSchema: { type: 'object', properties: { limit: { type: 'number', default: 12 } } },
  },
  {
    name: 'scan_new_solana_pools',
    description: 'Fetch newly created Solana pools via CoinGecko Onchain API and flag high-risk / thin-liquidity launches.',
    inputSchema: { type: 'object', properties: { limit: { type: 'number', default: 12 } } },
  },
  {
    name: 'inspect_solana_pool_or_mint',
    description: 'Deep-inspect a Solana pool or token mint using CoinGecko token data, metadata, 300-trade tape, Token-2022 extensions, Jupiter round-trip simulation, and Solana RPC authorities.',
    inputSchema: { type: 'object', properties: { address: { type: 'string' } }, required: ['address'] },
  },
  {
    name: 'ask_geckoguard_agent',
    description: 'Natural-language agent dispatcher that routes user intent to live CoinGecko tools and enforces read/write safety guardrails.',
    inputSchema: { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] },
  },
  {
    name: 'watchdog_evaluate',
    description: 'Evaluate a Solana pool or mint against Watchdog risk policies and produce deterministic SHA-256 alert digests if thresholds breach.',
    inputSchema: {
      type: 'object',
      properties: {
        address: { type: 'string' },
        maxRiskScore: { type: 'number', default: 60 },
        minLiquidityUsd: { type: 'number', default: 10000 },
      },
      required: ['address'],
    },
  },
];

export class GeckoGuardAgent {
  constructor(client, { watchdog = null } = {}) {
    this.client = client;
    this.watchdog = watchdog || new WatchdogEngine();
  }

  async scanPools(kind = 'trending', limit = 12) {
    const parsedLimit = limit === undefined || limit === null || limit === '' ? 12 : Number(limit);
    const safeLimit = Number.isFinite(parsedLimit) ? Math.max(1, Math.min(20, Math.trunc(parsedLimit))) : 12;
    const res = kind === 'new' ? await this.client.getNewPools(1) : await this.client.getTrendingPools(1);
    if (!res.ok) {
      return { ok: false, error: res.error, status: res.status, endpoint: res.endpoint };
    }
    const includedMap = buildIncludedMap(res.data?.included || []);
    const seenPools = new Set();
    const uniqueRaw = (res.data?.data || []).filter((raw) => {
      const key = raw?.attributes?.address || raw?.id;
      if (!key || seenPools.has(key)) return false;
      seenPools.add(key);
      return true;
    });
    const pools = uniqueRaw.slice(0, safeLimit).map((raw) => {
      const pool = normalizePool(raw, includedMap);
      const assessment = scorePoolAndToken({ pool });
      return { pool, assessment };
    });

    const summary = {
      total: pools.length,
      allowWatch: pools.filter((p) => p.assessment.verdict === 'ALLOW_WATCH').length,
      caution: pools.filter((p) => p.assessment.verdict === 'CAUTION').length,
      blockedHighRisk: pools.filter((p) => p.assessment.verdict === 'BLOCK_HIGH_RISK').length,
    };

    return {
      ok: true,
      kind,
      endpoint: res.endpoint,
      fetchedAtUtc: res.fetchedAtUtc,
      cached: res.cached,
      tierStatus: this.client.statusSummary(),
      summary,
      pools,
    };
  }

  async inspectAddress(address, { skipWatchdog = false } = {}) {
    const cleanAddr = String(address || '').trim();
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(cleanAddr)) {
      return { ok: false, status: 400, error: 'Invalid Solana base58 pool or token mint address' };
    }

    // Try treating input as pool address first; fallback to token mint pools lookup.
    let poolRes = await this.client.getPool(cleanAddr);
    let resolvedVia = 'pool';
    let rawPool = null;
    let includedMap = new Map();

    if (poolRes.ok && poolRes.data?.data) {
      rawPool = poolRes.data.data;
      includedMap = buildIncludedMap(poolRes.data.included || []);
    } else {
      const tokPoolsRes = await this.client.getTokenPools(cleanAddr);
      if (!tokPoolsRes.ok || !Array.isArray(tokPoolsRes.data?.data) || tokPoolsRes.data.data.length === 0) {
        return {
          ok: false,
          status: tokPoolsRes.status || 404,
          error: tokPoolsRes.error || 'No Solana pool or token found for address',
        };
      }
      resolvedVia = 'token_mint';
      rawPool = tokPoolsRes.data.data[0];
      includedMap = buildIncludedMap(tokPoolsRes.data.included || []);
    }

    const pool = normalizePool(rawPool, includedMap);
    const runRoundTrip = async () => {
      if (pool.baseMint === SOL_MINT) {
        return { roundTrip: { available: false, reason: 'Base token is wrapped SOL itself' }, quote: { available: false, reason: 'Base token is wrapped SOL itself' } };
      }
      if (typeof this.client.getJupiterRoundTrip === 'function') {
        const roundTrip = await this.client.getJupiterRoundTrip(pool.baseMint, '100000000');
        const quote = roundTrip.forward || {
          available: roundTrip.available,
          reason: roundTrip.reason,
          priceImpactBps: roundTrip.forward?.priceImpactBps ?? 0,
          routeHops: roundTrip.forward?.routeHops ?? 0,
          routeLabels: roundTrip.routeLabels || [],
        };
        return { roundTrip, quote };
      }
      const quote = await this.client.getJupiterImpact(SOL_MINT, pool.baseMint, '100000000');
      return { roundTrip: null, quote };
    };

    const [tokenData, tokenInfo, trades, topHolders, jupResult, onchainMint] = await Promise.all([
      this.client.getTokenData(pool.baseMint),
      this.client.getTokenInfo(pool.baseMint),
      this.client.getPoolTrades(pool.poolAddress),
      this.client.getTopHolders(pool.baseMint),
      runRoundTrip(),
      this.client.getMintOnchain(pool.baseMint),
    ]);

    const assessment = scorePoolAndToken({
      pool,
      tokenData: tokenData.ok ? tokenData.data : null,
      tokenInfo: tokenInfo.ok ? tokenInfo.data : null,
      trades: trades.ok ? trades.data : null,
      jupiterQuote: jupResult.quote,
      jupiterRoundTrip: jupResult.roundTrip,
      onchainMint,
    });

    const watchdogEval =
      !skipWatchdog && this.watchdog.matchingRules(cleanAddr, pool).length
        ? this.watchdog.evaluate(cleanAddr, assessment, pool)
        : null;

    const tInfoAttr = tokenInfo.ok ? tokenInfo.data?.data?.attributes || {} : {};
    return {
      ok: true,
      resolvedVia,
      fetchedAtUtc: new Date().toISOString(),
      endpointsUsed: [
        resolvedVia === 'pool' ? poolRes.endpoint : `/onchain/networks/solana/tokens/${cleanAddr}/pools`,
        tokenData.endpoint,
        tokenInfo.endpoint,
        trades.endpoint,
        topHolders.endpoint,
        onchainMint.available ? `solana-rpc:getAccountInfo(${onchainMint.rpcHost})` : null,
      ].filter(Boolean),
      pool,
      metadata: {
        description: tInfoAttr.description || '',
        websites: tInfoAttr.websites || [],
        twitterHandle: tInfoAttr.twitter_handle || null,
        telegramHandle: tInfoAttr.telegram_handle || null,
        discordUrl: tInfoAttr.discord_url || null,
        imageUrl: tInfoAttr.image_url || null,
        solscanTokenUrl: `https://solscan.io/token/${pool.baseMint}`,
        geckoTerminalPoolUrl: `https://www.geckoterminal.com/solana/pools/${pool.poolAddress}`,
      },
      topHolders,
      assessment,
      watchdog: watchdogEval,
    };
  }

  async watchdogEvaluate({ address, maxRiskScore, minLiquidityUsd, blockVerdicts } = {}) {
    const parseOptNum = (value) => {
      if (value === undefined) return { provided: false, value: undefined };
      if (typeof value === 'boolean' || value === null || (typeof value === 'string' && value.trim() === '')) {
        return { provided: true, value: NaN };
      }
      return { provided: true, value: Number(value) };
    };
    const riskParsed = parseOptNum(maxRiskScore);
    if (riskParsed.provided && (!Number.isFinite(riskParsed.value) || riskParsed.value < 0 || riskParsed.value > 100)) {
      return { ok: false, status: 400, error: 'maxRiskScore must be a finite number between 0 and 100' };
    }
    const liqParsed = parseOptNum(minLiquidityUsd);
    if (liqParsed.provided && (!Number.isFinite(liqParsed.value) || liqParsed.value < 0)) {
      return { ok: false, status: 400, error: 'minLiquidityUsd must be a finite number >= 0' };
    }

    const inspection = await this.inspectAddress(address, { skipWatchdog: true });
    if (!inspection.ok) return inspection;
    const override =
      riskParsed.provided || liqParsed.provided || blockVerdicts !== undefined
        ? {
            id: 'ad-hoc-policy',
            target: address,
            label: 'Evaluated Guardrail Policy',
            maxRiskScore: riskParsed.provided ? riskParsed.value : 60,
            minLiquidityUsd: liqParsed.provided ? liqParsed.value : 10_000,
            blockVerdicts: Array.isArray(blockVerdicts) && blockVerdicts.length ? blockVerdicts.map(String) : ['BLOCK_HIGH_RISK'],
          }
        : null;
    const evaluation = this.watchdog.evaluate(address, inspection.assessment, inspection.pool, override);
    return {
      ok: true,
      address,
      pool: inspection.pool,
      assessment: inspection.assessment,
      evaluation,
    };
  }

  async answerQuery(prompt) {
    const text = typeof prompt === 'string' ? prompt.trim() : '';
    if (!text) {
      return { ok: false, status: 400, error: 'Prompt is required' };
    }

    const addrMatch = text.match(/[1-9A-HJ-NP-Za-km-z]{32,44}/);
    if (addrMatch) {
      const inspection = await this.inspectAddress(addrMatch[0]);
      if (!inspection.ok) return inspection;
      const { pool, assessment } = inspection;
      const topReasons = assessment.factors
        .filter((f) => f.points > 0)
        .map((f) => `${f.label} (+${f.points}: ${f.detail})`);
      return {
        ok: true,
        toolUsed: 'inspect_solana_pool_or_mint',
        reply: [
          `Inspected ${pool.name} (${pool.dex}) — Verdict: ${assessment.verdict} (Risk Score ${assessment.riskScore}/100).`,
          `Price: $${pool.priceUsd.toPrecision(5)} | Liquidity: $${pool.reserveUsd.toLocaleString()} | 24h Volume: $${pool.volume24hUsd.toLocaleString()}.`,
          `Guardrail: readAllowed=${assessment.guardrails.readAllowed}, writeRequiresConfirmation=${assessment.guardrails.writeRequiresConfirmation}, maxSuggestedExposurePct=${assessment.guardrails.maxSuggestedExposurePct}%.`,
          topReasons.length ? `Risk flags: ${topReasons.join('; ')}` : 'No elevated risk flags triggered.',
        ].join('\n'),
        data: inspection,
      };
    }

    const wantsNew = /\b(new|launch|fresh|recent|latest)\b/i.test(text);
    const scan = await this.scanPools(wantsNew ? 'new' : 'trending', 10);
    if (!scan.ok) return scan;

    const safest = [...scan.pools]
      .sort((a, b) => a.assessment.riskScore - b.assessment.riskScore)
      .slice(0, 3)
      .map((p) => `${p.pool.name} (${p.pool.dex}, score ${p.assessment.riskScore}/100, liq $${Math.round(p.pool.reserveUsd).toLocaleString()})`);

    const riskiest = [...scan.pools]
      .sort((a, b) => b.assessment.riskScore - a.assessment.riskScore)
      .slice(0, 2)
      .map((p) => `${p.pool.name} (score ${p.assessment.riskScore}/100, ${p.assessment.verdict})`);

    return {
      ok: true,
      toolUsed: wantsNew ? 'scan_new_solana_pools' : 'scan_trending_solana_pools',
      reply: [
        `Scanned ${scan.summary.total} ${wantsNew ? 'new' : 'trending'} Solana pools via CoinGecko Onchain API.`,
        `Breakdown: ${scan.summary.allowWatch} ALLOW_WATCH | ${scan.summary.caution} CAUTION | ${scan.summary.blockedHighRisk} BLOCK_HIGH_RISK.`,
        `Lowest-risk pools: ${safest.join(' | ')}`,
        `Highest-risk flags: ${riskiest.join(' | ')}`,
      ].join('\n'),
      data: scan,
    };
  }
}
