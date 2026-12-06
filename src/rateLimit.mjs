export function createRateLimiter({
  rpm = Number(process.env.RATE_LIMIT_RPM || 120),
  windowMs = 60_000,
  nowFn = () => Date.now(),
} = {}) {
  const limit = Number(rpm);
  const hits = new Map();

  return function checkRateLimit(ip = '127.0.0.1') {
    if (!Number.isFinite(limit) || limit <= 0) {
      return { allowed: true, limit: 0, remaining: Infinity, retryAfterSec: 0 };
    }
    const key = String(ip || '127.0.0.1');
    const now = nowFn();
    const cutoff = now - windowMs;
    const prev = (hits.get(key) || []).filter((ts) => ts > cutoff);

    if (prev.length >= limit) {
      hits.set(key, prev);
      const oldest = prev[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      return { allowed: false, limit, remaining: 0, retryAfterSec };
    }

    prev.push(now);
    hits.set(key, prev);
    return {
      allowed: true,
      limit,
      remaining: Math.max(0, limit - prev.length),
      retryAfterSec: 0,
    };
  };
}
