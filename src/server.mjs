import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CoinGeckoSolanaClient } from './coingecko.mjs';
import { GeckoGuardAgent, MCP_TOOL_DEFINITIONS } from './agentTools.mjs';
import { createMcpHandler } from './mcpHandler.mjs';
import { createRateLimiter } from './rateLimit.mjs';
import { WatchdogEngine } from './watchdog.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 64 * 1024) {
      throw new Error('Request body too large');
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

function serveStatic(reqPath, res) {
  const safePath = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
  const resolved = path.resolve(PUBLIC_DIR, safePath);
  if (!resolved.startsWith(PUBLIC_DIR) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    sendJson(res, 404, { ok: false, error: 'Not found' });
    return;
  }
  const ext = path.extname(resolved).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(resolved).pipe(res);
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
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const p = url.pathname;

      if (p.startsWith('/api/') || p === '/mcp') {
        const ip = req.socket?.remoteAddress || '127.0.0.1';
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
        const body = await readJsonBody(req);
        const rule = agent.watchdog.addRule(body);
        return sendJson(res, 201, { ok: true, rule });
      }

      if (req.method === 'DELETE' && p.startsWith('/api/watchdog/rules/')) {
        const id = decodeURIComponent(p.slice('/api/watchdog/rules/'.length));
        const out = agent.watchdog.removeRule(id);
        return sendJson(res, out.removed ? 200 : 404, { ok: out.removed, ...out });
      }

      if (req.method === 'GET' && p === '/api/watchdog/alerts') {
        const limit = Number(url.searchParams.get('limit') || 50);
        return sendJson(res, 200, { ok: true, alerts: agent.watchdog.listAlerts(limit) });
      }

      if (req.method === 'POST' && p === '/api/watchdog/evaluate') {
        const body = await readJsonBody(req);
        const result = await agent.watchdogEvaluate(body);
        return sendJson(res, result.ok ? 200 : result.status || 400, result);
      }

      if (req.method === 'GET' && p === '/api/mcp/tools') {
        return sendJson(res, 200, { ok: true, tools: MCP_TOOL_DEFINITIONS });
      }

      if (req.method === 'GET' && p === '/api/scan/trending') {
        const limit = Number(url.searchParams.get('limit') || 12);
        const result = await agent.scanPools('trending', limit);
        return sendJson(res, result.ok ? 200 : result.status || 502, result);
      }

      if (req.method === 'GET' && p === '/api/scan/new') {
        const limit = Number(url.searchParams.get('limit') || 12);
        const result = await agent.scanPools('new', limit);
        return sendJson(res, result.ok ? 200 : result.status || 502, result);
      }

      if (req.method === 'GET' && p.startsWith('/api/inspect/')) {
        const addr = decodeURIComponent(p.slice('/api/inspect/'.length));
        const result = await agent.inspectAddress(addr);
        return sendJson(res, result.ok ? 200 : result.status || 400, result);
      }

      if (req.method === 'POST' && p === '/api/agent/query') {
        const body = await readJsonBody(req);
        const result = await agent.answerQuery(body.prompt);
        return sendJson(res, result.ok ? 200 : result.status || 400, result);
      }

      if (req.method === 'GET') {
        return serveStatic(p, res);
      }

      return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err?.message || 'Internal server error' });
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
