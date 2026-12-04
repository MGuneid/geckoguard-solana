const state = { kind: 'trending', pools: [] };

const el = (id) => document.getElementById(id);

function fmtUsd(n) {
  const num = Number(n || 0);
  if (num >= 1_000_000) return `$${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `$${(num / 1_000).toFixed(1)}K`;
  return `$${num.toFixed(2)}`;
}

function fmtPrice(n) {
  const num = Number(n || 0);
  if (num === 0) return '$0.00';
  if (num < 0.001) return `$${num.toExponential(2)}`;
  if (num < 1) return `$${num.toFixed(4)}`;
  return `$${num.toFixed(2)}`;
}

function badgeClass(verdict) {
  if (verdict === 'ALLOW_WATCH') return 'badge-ok';
  if (verdict === 'CAUTION') return 'badge-warn';
  return 'badge-danger';
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function loadHealth() {
  const res = await fetch('/api/health');
  const data = await res.json();
  const pill = el('tier-pill');
  if (data.tierStatus?.proFeaturesEnabled) {
    pill.textContent = 'CoinGecko Pro/Analyst Tier';
    pill.className = 'pill pill-ok';
  } else {
    pill.textContent = data.tierStatus?.keyConfigured ? 'CoinGecko Demo Tier' : 'CoinGecko Keyless';
    pill.className = 'pill pill-neutral';
  }
}

function renderPools(payload) {
  state.pools = payload.pools || [];
  el('stat-total').textContent = payload.summary?.total ?? 0;
  el('stat-allow').textContent = payload.summary?.allowWatch ?? 0;
  el('stat-caution').textContent = payload.summary?.caution ?? 0;
  el('stat-block').textContent = payload.summary?.blockedHighRisk ?? 0;

  const tbody = el('pool-rows');
  if (!state.pools.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="muted">No pools returned.</td></tr>';
    return;
  }

  tbody.innerHTML = state.pools
    .map(({ pool, assessment }) => {
      const chg = Number(pool.priceChange24hPct || 0);
      const chgCls = chg >= 0 ? 'pos' : 'neg';
      return `
        <tr class="pool-row" data-pool="${esc(pool.poolAddress)}">
          <td>
            <div class="pair-name">${esc(pool.name)}</div>
            <div class="dex-sub">${esc(pool.dex)}</div>
          </td>
          <td>${fmtPrice(pool.priceUsd)}</td>
          <td>${fmtUsd(pool.reserveUsd)}</td>
          <td>${fmtUsd(pool.volume24hUsd)}</td>
          <td class="${chgCls}">${chg >= 0 ? '+' : ''}${chg.toFixed(1)}%</td>
          <td><strong>${assessment.riskScore}</strong>/100</td>
          <td><span class="badge ${badgeClass(assessment.verdict)}">${esc(assessment.verdict)}</span></td>
        </tr>
      `;
    })
    .join('');

  for (const tr of tbody.querySelectorAll('.pool-row')) {
    tr.addEventListener('click', () => inspectAddress(tr.dataset.pool));
  }
}

async function loadScan(kind) {
  state.kind = kind;
  el('tab-trending').classList.toggle('active', kind === 'trending');
  el('tab-new').classList.toggle('active', kind === 'new');
  el('pool-rows').innerHTML = '<tr><td colspan="7" class="muted">Scanning live Solana pools...</td></tr>';

  const res = await fetch(`/api/scan/${kind}?limit=12`);
  const data = await res.json();
  if (!data.ok) {
    el('pool-rows').innerHTML = `<tr><td colspan="7" class="neg">${esc(data.error || 'Scan failed')}</td></tr>`;
    return;
  }
  renderPools(data);
  if (data.pools?.[0]?.pool?.poolAddress) {
    inspectAddress(data.pools[0].pool.poolAddress);
  }
}

async function inspectAddress(addr) {
  el('inspect-input').value = addr;
  el('inspector-body').innerHTML = '<p class="muted">Running multi-endpoint inspection &amp; Jupiter impact check...</p>';
  const res = await fetch(`/api/inspect/${encodeURIComponent(addr)}`);
  const d = await res.json();
  if (!d.ok) {
    el('inspector-body').innerHTML = `<p class="neg">${esc(d.error || 'Inspection failed')}</p>`;
    return;
  }

  const { pool, assessment, metadata, topHolders } = d;
  const jup = assessment.jupiterQuote || {};
  const jupText = jup.available
    ? `${jup.priceImpactBps} bps impact across ${jup.routeHops} hop(s) (${esc((jup.routeLabels || []).join(' → '))})`
    : esc(jup.reason || 'Unavailable');

  const oc = assessment.onchainMint || {};
  const authText = oc.available
    ? `${oc.mintAuthority ? 'mint LIVE' : 'mint revoked'} / ${oc.freezeAuthority ? 'freeze LIVE' : 'freeze revoked'}`
    : esc(oc.reason || 'Unavailable');

  const holdersHtml = topHolders?.available
    ? '<span class="pos">Pro holder concentration loaded</span>'
    : `<span class="muted">${esc(topHolders?.reason || 'Pro/Analyst tier optional')} (top-10 concentration still scored from token info)</span>`;

  el('inspector-body').innerHTML = `
    <div class="insp-head">
      <div>
        <h3>${esc(pool.name)}</h3>
        <div class="muted">${esc(pool.dex)} · Mint: <code>${esc(pool.baseMint.slice(0, 8))}...${esc(pool.baseMint.slice(-6))}</code></div>
      </div>
      <span class="badge ${badgeClass(assessment.verdict)}">${esc(assessment.verdict)} (${assessment.riskScore}/100)</span>
    </div>

    <div class="guardrail-box">
      <div><strong>Read:</strong> ${assessment.guardrails.readAllowed ? 'Allowed' : 'Blocked'}</div>
      <div><strong>Autonomous Swap:</strong> ${assessment.guardrails.autonomousSwapPermitted ? 'Yes' : 'Blocked (Confirm Required)'}</div>
      <div><strong>Max Suggested Size:</strong> ${assessment.guardrails.maxSuggestedExposurePct}%</div>
    </div>

    <div class="kv-list">
      <div><span>Jupiter 0.1 SOL Quote:</span> <strong>${jupText}</strong></div>
      <div><span>Recent Trade Tape:</span> <strong>${assessment.tapeSummary?.buys ?? 0} buys / ${assessment.tapeSummary?.sells ?? 0} sells (${assessment.tapeSummary?.uniqueMakers ?? 0} makers)</strong></div>
      <div><span>Mint / Freeze Authority (Solana RPC):</span> <strong>${authText}</strong></div>
      <div><span>Top Holders:</span> ${holdersHtml}</div>
    </div>

    <h4>Risk Factor Breakdown</h4>
    <ul class="factor-list">
      ${assessment.factors
        .map(
          (f) => `
          <li class="factor-${esc(f.severity)}">
            <div><strong>${esc(f.label)}</strong> (+${f.points})</div>
            <div class="muted">${esc(f.detail)}</div>
          </li>`,
        )
        .join('')}
    </ul>

    <div class="links-row">
      <a href="${esc(metadata.solscanTokenUrl)}" target="_blank" rel="noopener noreferrer">Solscan Token</a>
      <a href="${esc(metadata.geckoTerminalPoolUrl)}" target="_blank" rel="noopener noreferrer">GeckoTerminal Pool</a>
      <a href="https://www.coingecko.com/en/api" target="_blank" rel="noopener noreferrer">Data by CoinGecko API</a>
    </div>
  `;
}

async function submitAgentQuery(prompt) {
  el('agent-reply').textContent = 'Running agent tools against live CoinGecko Onchain API...';
  const res = await fetch('/api/agent/query', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt }),
  });
  const data = await res.json();
  el('agent-reply').textContent = data.ok ? data.reply : `Error: ${data.error}`;
  if (data.ok && data.toolUsed?.startsWith('scan_') && data.data) {
    renderPools(data.data);
  }
}

el('tab-trending').addEventListener('click', () => loadScan('trending'));
el('tab-new').addEventListener('click', () => loadScan('new'));
el('inspect-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const val = el('inspect-input').value.trim();
  if (val) inspectAddress(val);
});
el('agent-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const val = el('agent-input').value.trim();
  if (val) submitAgentQuery(val);
});
for (const chip of document.querySelectorAll('.chip')) {
  chip.addEventListener('click', () => {
    const p = chip.dataset.prompt;
    el('agent-input').value = p;
    submitAgentQuery(p);
  });
}

loadHealth();
loadScan('trending');
