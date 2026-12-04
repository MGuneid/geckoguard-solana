import fs from 'node:fs';
import path from 'node:path';

export const SOL_MINT = 'So11111111111111111111111111111111111111112';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

/**
 * Load key=value pairs from a local .env file without overriding existing env vars.
 */
export function loadLocalEnv(cwd = process.cwd()) {
  const envPath = path.join(cwd, '.env');
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

export class CoinGeckoSolanaClient {
  constructor(options = {}) {
    loadLocalEnv();
    this.tier = (options.tier || process.env.COINGECKO_API_TIER || 'demo').toLowerCase() === 'pro' ? 'pro' : 'demo';
    this.apiKey = (options.apiKey ?? process.env.COINGECKO_API_KEY ?? '').trim();
    this.baseUrl = this.tier === 'pro' ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3';
    this.authHeader = this.tier === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key';
    this.cacheTtlMs = options.cacheTtlMs ?? 60_000;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.cache = new Map();
  }

  clearCache() {
    this.cache.clear();
  }

  statusSummary() {
    return {
      tier: this.tier,
      baseUrl: this.baseUrl,
      keyConfigured: this.apiKey.length > 0,
      proFeaturesEnabled: this.tier === 'pro' && this.apiKey.length > 0,
    };
  }

  async request(endpointPath) {
    const url = `${this.baseUrl}${endpointPath}`;
    const now = Date.now();
    const cached = this.cache.get(url);
    if (cached && cached.expiresAt > now) {
      return { ...cached.value, cached: true };
    }

    const headers = {
      Accept: 'application/json',
      'User-Agent': 'GeckoGuard/1.0',
    };
    if (this.apiKey) {
      headers[this.authHeader] = this.apiKey;
    }

    let lastStatus = 0;
    let lastErr = '';
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      try {
        const res = await this.fetchImpl(url, { headers, signal: controller.signal });
        clearTimeout(timer);
        lastStatus = res.status;
        if (res.status === 200) {
          const data = await res.json();
          const result = {
            ok: true,
            status: 200,
            endpoint: endpointPath,
            fetchedAtUtc: new Date().toISOString(),
            data,
          };
          this.cache.set(url, { expiresAt: now + this.cacheTtlMs, value: result });
          return { ...result, cached: false };
        }
        const errBody = await res.text();
        lastErr = `HTTP ${res.status}: ${errBody.slice(0, 160)}`;
        if (res.status !== 429 && res.status < 500) {
          break;
        }
      } catch (err) {
        clearTimeout(timer);
        lastErr = err?.name === 'AbortError' ? 'Request timeout (15s)' : (err?.message || 'Network error');
      }
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
      }
    }

    return {
      ok: false,
      status: lastStatus || 0,
      endpoint: endpointPath,
      fetchedAtUtc: new Date().toISOString(),
      error: lastErr || 'CoinGecko request failed',
      data: null,
      cached: false,
    };
  }

  async getTrendingPools(page = 1) {
    return this.request(`/onchain/networks/solana/trending_pools?include=base_token,quote_token,dex&page=${page}`);
  }

  async getNewPools(page = 1) {
    return this.request(`/onchain/networks/solana/new_pools?include=base_token,quote_token,dex&page=${page}`);
  }

  async getPool(poolAddress) {
    return this.request(`/onchain/networks/solana/pools/${encodeURIComponent(poolAddress)}?include=base_token,quote_token,dex`);
  }

  async getTokenPools(mint) {
    return this.request(`/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/pools?include=base_token,quote_token,dex&page=1`);
  }

  async getTokenData(mint) {
    return this.request(`/onchain/networks/solana/tokens/${encodeURIComponent(mint)}`);
  }

  async getTokenInfo(mint) {
    return this.request(`/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/info`);
  }

  async getPoolTrades(poolAddress) {
    return this.request(`/onchain/networks/solana/pools/${encodeURIComponent(poolAddress)}/trades`);
  }

  async getTopHolders(mint) {
    if (this.tier !== 'pro') {
      return {
        ok: false,
        available: false,
        status: 401,
        endpoint: `/onchain/networks/solana/tokens/${mint}/top_holders`,
        reason: 'Optional enrichment: requires COINGECKO_API_TIER=pro (Analyst/Pro key)',
        data: null,
      };
    }
    const res = await this.request(`/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/top_holders`);
    return { ...res, available: res.ok };
  }

  /**
   * Read-only Solana RPC check of the token mint account (no wallet, no transaction).
   * Returns the real mint/freeze authority straight from chain state.
   */
  async getMintOnchain(mint) {
    const rpcUrl = process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await this.fetchImpl(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'GeckoGuard/1.0' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'getAccountInfo',
          params: [mint, { encoding: 'jsonParsed' }],
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) return { available: false, reason: `Solana RPC returned HTTP ${res.status}` };
      const body = await res.json();
      const value = body?.result?.value;
      const info = value?.data?.parsed?.info;
      if (body?.error || !info || value?.data?.parsed?.type !== 'mint') {
        return { available: false, reason: body?.error?.message || 'Account is not a parsed SPL mint' };
      }
      return {
        available: true,
        source: 'solana-rpc',
        rpcHost: new URL(rpcUrl).host,
        programOwner: value.owner,
        decimals: info.decimals,
        supplyRaw: info.supply,
        mintAuthority: info.mintAuthority ?? null,
        freezeAuthority: info.freezeAuthority ?? null,
      };
    } catch (err) {
      clearTimeout(timer);
      return {
        available: false,
        reason: err?.name === 'AbortError' ? 'Solana RPC timeout' : (err?.message || 'Solana RPC unavailable'),
      };
    }
  }

  async getJupiterImpact(inputMint = SOL_MINT, outputMint = USDC_MINT, amountRaw = '1000000000') {
    const qs = new URLSearchParams({
      inputMint,
      outputMint,
      amount: String(amountRaw),
      slippageBps: '50',
    });
    const url = `https://lite-api.jup.ag/swap/v1/quote?${qs.toString()}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await this.fetchImpl(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'GeckoGuard/1.0' },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) {
        return { available: false, status: res.status, reason: `Jupiter quote returned HTTP ${res.status}` };
      }
      const data = await res.json();
      const priceImpactPct = Number(data.priceImpactPct ?? 0);
      return {
        available: true,
        status: 200,
        inputMint,
        outputMint,
        inAmount: data.inAmount,
        outAmount: data.outAmount,
        priceImpactPct,
        priceImpactBps: Math.round(priceImpactPct * 10_000),
        routeHops: Array.isArray(data.routePlan) ? data.routePlan.length : 0,
        routeLabels: (data.routePlan || []).map((step) => step?.swapInfo?.label).filter(Boolean),
      };
    } catch (err) {
      clearTimeout(timer);
      return {
        available: false,
        status: 0,
        reason: err?.name === 'AbortError' ? 'Jupiter quote timeout' : (err?.message || 'Jupiter quote unavailable'),
      };
    }
  }
}
