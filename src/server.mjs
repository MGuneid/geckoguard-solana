import http from 'node:http';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CoinGeckoSolanaClient } from './coingecko.mjs';
import { GeckoGuardAgent, MCP_TOOL_DEFINITIONS } from './agentTools.mjs';
import { createMcpHandler } from './mcpHandler.mjs';
import { createRateLimiter } from './rateLimit.mjs';
import { WatchdogEngine } from './watchdog.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const PUBLIC_REAL = fs.realpathSync(PUBLIC_DIR);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function makeHttpError(status, message, { code, rpcCode } = {}) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  if (rpcCode !== undefined) err.rpcCode = rpcCode;
  return err;
}

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function normalizeIp(raw) {
  const s = String(raw || '').trim();
  const normalized = s.toLowerCase().startsWith('::ffff:') ? s.slice(7) : s;
  return net.isIP(normalized) ? normalized : null;
}

function getClientIp(req) {
  const behindTrustedProxy = Boolean(
    process.env.SPACE_HOST || process.env.RENDER_EXTERNAL_URL || process.env.RENDER,
  );
  if (behindTrustedProxy) {
    const xff = req.headers?.['x-forwarded-for'];
    if (xff) {
      const parts = (Array.isArray(xff) ? xff.join(',') : String(xff)).split(',');
      for (let i = parts.length - 1; i >= 0; i -= 1) {
        const candidate = normalizeIp(parts[i]);
        if (candidate) return candidate;
      }
    }
  }
  return normalizeIp(req.socket?.remoteAddress) || 'unknown';
}

function parseHttpOrigin(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed;
  } catch {
    return null;
  }
}

function isAllowedOrigin(req, extraAllowedOrigins = []) {
  const originHeader = req?.headers?.origin;
  if (originHeader === undefined) return true;
  const val = Array.isArray(originHeader) ? originHeader[0] : String(originHeader);
  const parsed = parseHttpOrigin(val);
  if (!parsed) return false;

  if (parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')) {
    return true;
  }

  const hostHeader = req?.headers?.host;
  if (parsed.protocol === 'https:' && typeof hostHeader === 'string' && hostHeader.trim()) {
    try {
      const reqHostUrl = new URL(`https://${hostHeader.trim()}`);
      if (
        !reqHostUrl.username &&
        !reqHostUrl.password &&
        reqHostUrl.pathname === '/' &&
        !reqHostUrl.search &&
        !reqHostUrl.hash &&
        parsed.host.toLowerCase() === reqHostUrl.host.toLowerCase()
      ) {
        return true;
      }
    } catch {
      // Ignore malformed Host header and fall through to explicit allowlists.
    }
  }

  const spaceHostRaw = String(process.env.SPACE_HOST || '').trim();
  if (spaceHostRaw && parsed.protocol === 'https:') {
    try {
      const spaceUrl = new URL(spaceHostRaw.includes('://') ? spaceHostRaw : `https://${spaceHostRaw}`);
      if (
        !spaceUrl.username &&
        !spaceUrl.password &&
        spaceUrl.pathname === '/' &&
        parsed.host.toLowerCase() === spaceUrl.host.toLowerCase()
      ) {
        return true;
      }
    } catch {
      // Ignore malformed SPACE_HOST.
    }
  }

  const candidates = [];
  if (process.env.RENDER_EXTERNAL_URL) candidates.push(process.env.RENDER_EXTERNAL_URL);
  if (process.env.ALLOWED_ORIGINS) {
    candidates.push(
      ...String(process.env.ALLOWED_ORIGINS)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );
  }
  if (Array.isArray(extraAllowedOrigins)) {
    candidates.push(...extraAllowedOrigins);
  }
  for (const item of candidates) {
    const allowed = parseHttpOrigin(item);
    if (allowed && parsed.origin === allowed.origin) {
      return true;
    }
  }
  return false;
}

function safeDecode(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function parseLimitParam(raw, fallback) {
  if (raw === null || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function requireJsonContentType(req) {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (!ct.includes('application/json')) {
    throw makeHttpError(415, 'Content-Type must include application/json', { code: 'UNSUPPORTED_MEDIA_TYPE' });
  }
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 64 * 1024) {
      throw makeHttpError(413, 'Request body too large', { code: 'BODY_TOO_LARGE' });
    }
    chunks.push(chunk);
  }
  const buf = Buffer.concat(chunks);
  if (buf.length > 0) {
    requireJsonContentType(req);
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf).trim();
  } catch {
    throw makeHttpError(400, 'Invalid UTF-8 in request body', { code: 'INVALID_UTF8', rpcCode: -32700 });
  }
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw makeHttpError(400, 'Invalid JSON in request body', { code: 'INVALID_JSON', rpcCode: -32700 });
  }
}

function serveStatic(reqPath, res) {
  const decoded = safeDecode(reqPath);
  if (decoded === null || decoded.includes('\0')) {
    sendJson(res, 400, { ok: false, error: 'Invalid request path' });
    return;
  }
  const safePath = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const candidate = path.resolve(PUBLIC_REAL, safePath);
  if (!candidate.startsWith(PUBLIC_REAL + path.sep)) {
    sendJson(res, 404, { ok: false, error: 'Not found' });
    return;
  }
  let realFile;
  try {
    realFile = fs.realpathSync(candidate);
  } catch {
    sendJson(res, 404, { ok: false, error: 'Not found' });
    return;
  }
  if (!realFile.startsWith(PUBLIC_REAL + path.sep) || fs.statSync(realFile).isDirectory()) {
    sendJson(res, 404, { ok: false, error: 'Not found' });
    return;
  }
  const ext = path.extname(realFile).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(realFile).pipe(res);
}

export function createGeckoGuardServer(options = {}) {
  const client = options.client || new CoinGeckoSolanaClient();
  const watchdog = options.watchdog || new WatchdogEngine();
  const agent = options.agent || new GeckoGuardAgent(client, { watchdog });
  const handleMcp = createMcpHandler({ agent, version: '2.0.0' });
  const checkLimit = createRateLimiter({
    rpm: options.rateLimitRpm ?? Number(process.env.RATE_LIMIT_RPM || 120),
    nowFn: options.nowFn,
  });

  return http.createServer(async (req, res) => {
    let p = '/';
    try {
      let url;
      try {
        url = new URL(req.url || '/', 'http://127.0.0.1');
      } catch {
        return sendJson(res, 400, { ok: false, error: 'Invalid request URL' });
      }
      p = url.pathname;

      if (p.startsWith('/api/') || p === '/mcp') {
        if (!isAllowedOrigin(req, options.allowedOrigins)) {
          return sendJson(res, 403, { ok: false, error: 'Cross-origin request rejected' });
        }
        const ip = getClientIp(req);
        const rl = checkLimit(ip);
        const rlHeaders = {
          'X-RateLimit-Limit': String(rl.limit),
          'X-RateLimit-Remaining': String(rl.remaining === Infinity ? 'unlimited' : rl.remaining),
        };
        if (!rl.allowed) {
          return sendJson(
            res,
            429,
            { ok: false, error: 'Rate limit exceeded', retryAfterSec: rl.retryAfterSec },
            { ...rlHeaders, 'Retry-After': String(rl.retryAfterSec) },
          );
        }
        res.setHeader('X-RateLimit-Limit', rlHeaders['X-RateLimit-Limit']);
        res.setHeader('X-RateLimit-Remaining', rlHeaders['X-RateLimit-Remaining']);
      }

      if (req.method === 'POST' && p === '/mcp') {
        requireJsonContentType(req);
        const body = await readJsonBody(req);
        const result = await handleMcp(body);
        if (result.status === 202 || result.body === null) {
          res.writeHead(202);
          res.end();
          return;
        }
        return sendJson(res, result.status, result.body);
      }

      if (req.method === 'GET' && p === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          service: 'GeckoGuard Solana Agent',
          version: '2.0.0',
          attribution: 'Powered by CoinGecko API',
          mcpEndpoint: '/mcp',
          tierStatus: client.statusSummary(),
          utc: new Date().toISOString(),
        });
      }

      if (req.method === 'GET' && p === '/api/watchdog/rules') {
        return sendJson(res, 200, { ok: true, rules: agent.watchdog.listRules() });
      }

      if (req.method === 'POST' && p === '/api/watchdog/rules') {
        requireJsonContentType(req);
        const body = await readJsonBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
        }
        const rule = agent.watchdog.addRule(body);
        return sendJson(res, 201, { ok: true, rule });
      }

      if (req.method === 'DELETE' && p.startsWith('/api/watchdog/rules/')) {
        const id = safeDecode(p.slice('/api/watchdog/rules/'.length));
        if (id === null) return sendJson(res, 400, { ok: false, error: 'Invalid rule ID encoding' });
        const out = agent.watchdog.removeRule(id);
        return sendJson(res, out.removed ? 200 : 404, { ok: out.removed, ...out });
      }

      if (req.method === 'GET' && p === '/api/watchdog/alerts') {
        const limit = parseLimitParam(url.searchParams.get('limit'), 50);
        return sendJson(res, 200, { ok: true, alerts: agent.watchdog.listAlerts(limit) });
      }

      if (req.method === 'POST' && p === '/api/watchdog/evaluate') {
        requireJsonContentType(req);
        const body = await readJsonBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
        }
        const result = await agent.watchdogEvaluate(body);
        return sendJson(res, result.ok ? 200 : result.status || 400, result);
      }

      if (req.method === 'GET' && p === '/api/mcp/tools') {
        return sendJson(res, 200, { ok: true, tools: MCP_TOOL_DEFINITIONS });
      }

      if (req.method === 'GET' && p === '/api/scan/trending') {
        const limit = parseLimitParam(url.searchParams.get('limit'), 12);
        const result = await agent.scanPools('trending', limit);
        return sendJson(res, result.ok ? 200 : result.status || 502, result);
      }

      if (req.method === 'GET' && p === '/api/scan/new') {
        const limit = parseLimitParam(url.searchParams.get('limit'), 12);
        const result = await agent.scanPools('new', limit);
        return sendJson(res, result.ok ? 200 : result.status || 502, result);
      }

      if (req.method === 'GET' && p.startsWith('/api/inspect/')) {
        const addr = safeDecode(p.slice('/api/inspect/'.length));
        if (addr === null) return sendJson(res, 400, { ok: false, error: 'Invalid address encoding' });
        const result = await agent.inspectAddress(addr);
        return sendJson(res, result.ok ? 200 : result.status || 400, result);
      }

      if (req.method === 'POST' && p === '/api/agent/query') {
        requireJsonContentType(req);
        const body = await readJsonBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
        }
        const result = await agent.answerQuery(body.prompt);
        return sendJson(res, result.ok ? 200 : result.status || 400, result);
      }

      if (req.method === 'GET') {
        return serveStatic(p, res);
      }

      return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    } catch (err) {
      const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
      if (p === '/mcp' && err?.rpcCode !== undefined) {
        return sendJson(res, status, {
          jsonrpc: '2.0',
          id: null,
          error: { code: err.rpcCode, message: err?.message || 'Parse error' },
        });
      }
      return sendJson(res, status, { ok: false, error: err?.message || 'Internal server error' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 3101);
  const server = createGeckoGuardServer();
  // Local default is loopback only. Set HOST=0.0.0.0 when running inside a container or on a host.
  const host = process.env.HOST || '127.0.0.1';
  server.listen(port, host, () => {
    console.log(`GeckoGuard v2 listening on http://${host}:${port} (Powered by CoinGecko API)`);
  });
}
