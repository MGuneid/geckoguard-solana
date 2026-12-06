import readline from 'node:readline';
import { CoinGeckoSolanaClient } from './coingecko.mjs';
import { GeckoGuardAgent } from './agentTools.mjs';
import { createMcpHandler } from './mcpHandler.mjs';

const client = new CoinGeckoSolanaClient();
const agent = new GeckoGuardAgent(client);
const handleMcp = createMcpHandler({ agent });

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    process.stdout.write(
      JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n',
    );
    return;
  }

  try {
    const res = await handleMcp(parsed);
    if (res.body !== null) {
      process.stdout.write(JSON.stringify(res.body) + '\n');
    }
  } catch (err) {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: parsed?.id ?? null,
        error: { code: -32603, message: err?.message || 'Internal error' },
      }) + '\n',
    );
  }
});
