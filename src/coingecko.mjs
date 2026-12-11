import fs from 'node:fs';
import path from 'node:path';

export const SOL_MINT = 'So11111111111111111111111111111111111111112';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const SPL_TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

/**
 * Load key=value pairs from a local .env file. Existing env vars win for general
 * settings (PORT, HOST, RPC), except the CoinGecko key/tier pair: a local .env that
 * defines either overrides both so a global key can never mix with a .env tier.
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
    if (key === 'COINGECKO_API_KEY' || key === 'COINGECKO_API_TIER' || !process.env[key]) {
      process.env[key] = val;
    }
  }
}

export function sanitizeErrorMessage(msg, rpcUrl = '', apiKey = '') {
  let out = String(msg || '');
  if (rpcUrl) {
    out = out.split(rpcUrl).join('[REDACTED_RPC_URL]');
    try {
      const u = new URL(rpcUrl);
      if (u.search) out = out.split(u.search).join('');
      if (u.pathname && u.pathname !== '/') out = out.split(u.pathname).join('/[REDACTED]');
    } catch {
      // ignore malformed url
    }
  }
  if (apiKey) {
    out = out.split(apiKey).join('[REDACTED]');
  }
  out = out.replace(/([?&](?:api[-_]?key|key|token)=)[^&\s]+/gi, '$1[REDACTED]');
  return out;
}

export class CoinGeckoSolanaClient {
  constructor(options = {}) {
    loadLocalEnv();
    this.tier = (options.tier || process.env.COINGECKO_API_TIER || 'demo').toLowerCase() === 'pro' ? 'pro' : 'demo';
    this.apiKey = (options.apiKey ?? process.env.COINGECKO_API_KEY ?? '').trim();
    this.baseUrl = this.tier === 'pro' ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3';
    this.authHeader = this.tier === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key';
    this.cacheTtlMs = options.cacheTtlMs ?? 60_000;
    const cap = Number(options.maxCacheEntries ?? 500);
    this.maxCacheEntries = Number.isFinite(cap) && cap >= 1 ? Math.trunc(cap) : 500;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.cache = new Map();
  }

  clearCache() {
    this.cache.clear();
  }

  _setCache(key, entry, now = Date.now()) {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    }
    if (this.cache.size >= this.maxCacheEntries) {
      for (const k of [...this.cache.keys()]) {
        const v = this.cache.get(k);
        if (v && v.expiresAt <= now) {
          this.cache.delete(k);
        }
      }
      while (this.cache.size >= this.maxCacheEntries) {
        const oldestKey = this.cache.keys().next().value;
        if (oldestKey === undefined) break;
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(key, entry);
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
    if (cached) {
      if (cached.expiresAt > now) {
        this.cache.delete(url);
        this.cache.set(url, cached);
        return { ...cached.value, cached: true };
      }
      this.cache.delete(url);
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
          this._setCache(url, { expiresAt: Date.now() + this.cacheTtlMs, value: result });
          return { ...result, cached: false };
        }
        const errBody = await res.text();
        lastErr = sanitizeErrorMessage(`HTTP ${res.status}: ${errBody.slice(0, 160)}`, '', this.apiKey);
        if (res.status !== 429 && res.status < 500) {
          break;
        }
      } catch (err) {
        clearTimeout(timer);
        lastErr =
          err?.name === 'AbortError'
            ? 'Request timeout (15s)'
            : sanitizeErrorMessage(err?.message || 'Network error', '', this.apiKey);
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
        const reason = body?.error?.message
          ? sanitizeErrorMessage(body.error.message, rpcUrl, this.apiKey)
          : 'Account is not a parsed SPL mint';
        return { available: false, reason };
      }
      const rawExts = Array.isArray(info.extensions) ? info.extensions : [];
      const transferFeeExt = rawExts.find((e) => e?.extension === 'transferFeeConfig');
      const transferFeeBps =
        Number(
          transferFeeExt?.state?.newerTransferFee?.transferFeeBasisPoints ??
            transferFeeExt?.state?.transferFeeBasisPoints ??
            transferFeeExt?.state?.olderTransferFee?.transferFeeBasisPoints ??
            0,
        ) || 0;
      const defaultStateExt = rawExts.find((e) => e?.extension === 'defaultAccountState');
      const defaultFrozen = String(defaultStateExt?.state?.accountState || '').toLowerCase() === 'frozen';
      const hasPermanentDelegate = rawExts.some(
        (e) =>
          e?.extension === 'permanentDelegate' &&
          (e?.state && 'delegate' in e.state ? Boolean(e.state.delegate) : true),
      );
      const hasTransferHook = rawExts.some(
        (e) =>
          e?.extension === 'transferHook' &&
          (e?.state && 'programId' in e.state ? Boolean(e.state.programId) : true),
      );
      const hasMintCloseAuthority = rawExts.some(
        (e) =>
          e?.extension === 'mintCloseAuthority' &&
          (e?.state && 'closeAuthority' in e.state ? Boolean(e.state.closeAuthority) : true),
      );
      const nonTransferable = rawExts.some((e) => e?.extension === 'nonTransferable');

      let rpcHost = 'custom-rpc';
      try {
        rpcHost = new URL(rpcUrl).host;
      } catch {
        rpcHost = 'custom-rpc';
      }

      return {
        available: true,
        source: 'solana-rpc',
        rpcHost,
        programOwner: value.owner,
        tokenProgram: value.owner === TOKEN_2022_PROGRAM ? 'token-2022' : 'spl-token',
        decimals: info.decimals,
        supplyRaw: info.supply,
        mintAuthority: info.mintAuthority ?? null,
        freezeAuthority: info.freezeAuthority ?? null,
        extensions: rawExts.map((e) => e?.extension).filter(Boolean),
        transferFeeBps,
        hasPermanentDelegate,
        hasTransferHook,
        defaultFrozen,
        hasMintCloseAuthority,
        nonTransferable,
      };
    } catch (err) {
      clearTimeout(timer);
      return {
        available: false,
        reason:
          err?.name === 'AbortError'
            ? 'Solana RPC timeout'
            : sanitizeErrorMessage(err?.message || 'Solana RPC unavailable', rpcUrl, this.apiKey),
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

  async getJupiterRoundTrip(mint, lamports = '1000000000') {
    const inStr = String(lamports);
    const forward = await this.getJupiterImpact(SOL_MINT, mint, inStr);
    if (!forward.available) {
      return {
        available: false,
        reason: forward.reason || 'Forward Jupiter quote unavailable',
        inputMint: SOL_MINT,
        targetMint: mint,
        inLamports: inStr,
        tokenOutAmount: '0',
        outLamports: '0',
        roundTripLossBps: null,
        honeypotSuspected: false,
        routeLabels: forward.routeLabels || [],
        forward,
        reverse: null,
      };
    }

    const outRaw = String(forward.outAmount || '0');
    const outNumFwd = Number(outRaw);
    if (!Number.isFinite(outNumFwd) || outNumFwd <= 0) {
      return {
        available: true,
        inputMint: SOL_MINT,
        targetMint: mint,
        inLamports: inStr,
        tokenOutAmount: outRaw,
        outLamports: '0',
        roundTripLossBps: 10_000,
        honeypotSuspected: true,
        reason: 'Forward swap returned zero or invalid output tokens',
        routeLabels: forward.routeLabels || [],
        forward,
        reverse: null,
      };
    }

    const reverse = await this.getJupiterImpact(mint, SOL_MINT, outRaw);
    const routeLabels = [...new Set([...(forward.routeLabels || []), ...(reverse.routeLabels || [])])];
    const revOutNum = Number(reverse.outAmount);
    if (!reverse.available || !reverse.outAmount || !Number.isFinite(revOutNum) || revOutNum <= 0) {
      return {
        available: true,
        inputMint: SOL_MINT,
        targetMint: mint,
        inLamports: inStr,
        tokenOutAmount: outRaw,
        outLamports: '0',
        roundTripLossBps: 10_000,
        honeypotSuspected: true,
        reason: reverse.reason || 'Reverse SOL quote failed or returned zero SOL (potential sell block)',
        routeLabels,
        forward,
        reverse,
      };
    }

    const inNum = Number(inStr);
    const outNum = revOutNum;
    const roundTripLossBps =
      Number.isFinite(inNum) && inNum > 0 ? Math.max(0, Math.round(((inNum - outNum) / inNum) * 10_000)) : 0;
    const honeypotSuspected = roundTripLossBps >= 5_000;
    return {
      available: true,
      inputMint: SOL_MINT,
      targetMint: mint,
      inLamports: inStr,
      tokenOutAmount: outRaw,
      outLamports: String(reverse.outAmount),
      roundTripLossBps,
      honeypotSuspected,
      routeLabels,
      forward,
      reverse,
    };
  }
}
