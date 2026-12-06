export function createRateLimiter({
  rpm = Number(process.env.RATE_LIMIT_RPM || 120),
  windowMs = 60_000,
  maxKeys = 5000,
  nowFn = () => Date.now(),
} = {}) {
  const limit = Number(rpm);
  const cap = Number.isFinite(Number(maxKeys)) && Number(maxKeys) >= 1 ? Math.trunc(Number(maxKeys)) : 5000;
  const hits = new Map();
  let lastSweepAt = nowFn();

  function sweep(cutoff) {
    for (const k of [...hits.keys()]) {
      const stamps = hits.get(k);
      if (!stamps) continue;
      const fresh = stamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        hits.delete(k);
      } else if (fresh.length !== stamps.length) {
        hits.set(k, fresh);
      }
    }
  }

  function checkRateLimit(ip = '127.0.0.1') {
    if (!Number.isFinite(limit) || limit <= 0) {
      return { allowed: true, limit: 0, remaining: Infinity, retryAfterSec: 0 };
    }
    const key = String(ip || '127.0.0.1');
    const now = nowFn();
    const cutoff = now - windowMs;

    if (now - lastSweepAt >= windowMs && hits.size > 0) {
      sweep(cutoff);
      lastSweepAt = now;
    }

    if (hits.size >= cap && !hits.has(key)) {
      sweep(cutoff);
      lastSweepAt = now;
      while (hits.size >= cap) {
        const oldestKey = hits.keys().next().value;
        if (oldestKey === undefined) break;
        hits.delete(oldestKey);
      }
    }

    const prev = (hits.get(key) || []).filter((ts) => ts > cutoff);

    if (prev.length >= limit) {
      hits.delete(key);
      hits.set(key, prev);
      const oldest = prev[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      return { allowed: false, limit, remaining: 0, retryAfterSec };
    }

    prev.push(now);
    hits.delete(key);
    hits.set(key, prev);
    return {
      allowed: true,
      limit,
      remaining: Math.max(0, limit - prev.length),
      retryAfterSec: 0,
    };
  }

  checkRateLimit.size = () => hits.size;
  checkRateLimit.maxKeys = cap;
  return checkRateLimit;
}
