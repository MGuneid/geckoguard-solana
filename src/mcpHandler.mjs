import { MCP_TOOL_DEFINITIONS } from './agentTools.mjs';

export const MCP_PROTOCOL_VERSION = '2024-11-05';

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function rpcError(id, code, message, data = undefined) {
  const error = data === undefined ? { code, message } : { code, message, data };
  return { jsonrpc: '2.0', id: id ?? null, error };
}

export function createMcpHandler({ agent, version = '2.0.0' }) {
  return async function handleMcpRequest(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return { status: 400, body: rpcError(null, -32600, 'Invalid JSON-RPC 2.0 Request') };
    }

    const { jsonrpc, id, method, params = {} } = payload;
    if (jsonrpc !== '2.0' || typeof method !== 'string' || !method) {
      return { status: 400, body: rpcError(id ?? null, -32600, 'Invalid JSON-RPC 2.0 envelope') };
    }

    const isNotification = id === undefined || id === null && method.startsWith('notifications/');
    if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
      return { status: 202, body: null };
    }
    if (isNotification) {
      return { status: 202, body: null };
    }

    if (method === 'initialize') {
      return {
        status: 200,
        body: rpcResult(id, {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'geckoguard-solana-mcp', version },
          _meta: { attribution: 'Powered by CoinGecko API' },
        }),
      };
    }

    if (method === 'ping') {
      return { status: 200, body: rpcResult(id, {}) };
    }

    if (method === 'tools/list') {
      return { status: 200, body: rpcResult(id, { tools: MCP_TOOL_DEFINITIONS }) };
    }

    if (method === 'tools/call') {
      const name = String(params?.name || '').trim();
      const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
      let out;
      if (name === 'scan_trending_solana_pools') {
        out = await agent.scanPools('trending', Number(args.limit ?? 12));
      } else if (name === 'scan_new_solana_pools') {
        out = await agent.scanPools('new', Number(args.limit ?? 12));
      } else if (name === 'inspect_solana_pool_or_mint') {
        out = await agent.inspectAddress(args.address);
      } else if (name === 'ask_geckoguard_agent') {
        out = await agent.answerQuery(args.prompt);
      } else if (name === 'watchdog_evaluate') {
        out = await agent.watchdogEvaluate(args);
      } else {
        return { status: 200, body: rpcError(id, -32602, `Unknown tool: ${name}`) };
      }

      return {
        status: 200,
        body: rpcResult(id, {
          content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
          isError: !out?.ok,
        }),
      };
    }

    return { status: 200, body: rpcError(id, -32601, `Method not found: ${method}`) };
  };
}
