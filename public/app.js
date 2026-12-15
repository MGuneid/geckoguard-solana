const state = { kind: 'trending', pools: [], selectedAddr: null, scanSeq: 0, inspectSeq: 0 };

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
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showWatchdogError(msg) {
  const alertsDiv = el('wd-alerts');
  if (!alertsDiv) return;
  for (const prev of alertsDiv.querySelectorAll('.wd-item.wd-alert.neg')) {
    prev.remove();
  }
  const errHtml = `<div class="wd-item wd-alert neg"><div><strong>Watchdog error:</strong> ${esc(msg)}</div></div>`;
  if (alertsDiv.querySelector('.muted') && !alertsDiv.querySelector('.wd-item')) {
    alertsDiv.innerHTML = errHtml;
  } else {
    alertsDiv.insertAdjacentHTML('afterbegin', errHtml);
  }
}

async function loadHealth() {
  const mcpPill = el('mcp-pill');
  const pill = el('tier-pill');
  try {
    const [healthRes, toolsRes] = await Promise.all([fetch('/api/health'), fetch('/api/mcp/tools')]);
    const data = await healthRes.json().catch(() => null);
    const toolsData = await toolsRes.json().catch(() => ({ tools: [] }));
    if (!healthRes.ok || !data?.ok) {
      if (pill) {
        pill.textContent = data?.error ? `Status error (${healthRes.status})` : `Health check failed (${healthRes.status})`;
        pill.className = 'pill pill-neutral';
      }
      return;
    }
    if (mcpPill) {
      mcpPill.textContent = `MCP JSON-RPC 2.0 (${(toolsData.tools || []).length} tools · ${data.mcpEndpoint || '/mcp'})`;
    }
    if (pill) {
      if (data.tierStatus?.proFeaturesEnabled) {
        pill.textContent = 'CoinGecko Pro/Analyst Tier';
        pill.className = 'pill pill-ok';
      } else {
        pill.textContent = data.tierStatus?.keyConfigured ? 'CoinGecko Demo Tier' : 'CoinGecko Keyless';
        pill.className = 'pill pill-neutral';
      }
    }
  } catch (err) {
    if (pill) {
      pill.textContent = `Health unavailable: ${err?.message || 'network error'}`;
      pill.className = 'pill pill-neutral';
    }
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
  const seq = ++state.scanSeq;
  state.kind = kind;
  el('tab-trending').classList.toggle('active', kind === 'trending');
  el('tab-new').classList.toggle('active', kind === 'new');
  el('pool-rows').innerHTML = '<tr><td colspan="7" class="muted">Scanning live Solana pools...</td></tr>';

  try {
    const res = await fetch(`/api/scan/${kind}?limit=12`);
    const data = await res.json().catch(() => null);
    if (seq !== state.scanSeq) return;
    if (!res.ok || !data?.ok) {
      el('pool-rows').innerHTML = `<tr><td colspan="7" class="neg">${esc(data?.error || `Scan failed (${res.status})`)}</td></tr>`;
      return;
    }
    renderPools(data);
    if (data.pools?.[0]?.pool?.poolAddress) {
      inspectAddress(data.pools[0].pool.poolAddress);
    }
  } catch (err) {
    if (seq !== state.scanSeq) return;
    el('pool-rows').innerHTML = `<tr><td colspan="7" class="neg">${esc(err?.message || 'Network error while scanning')}</td></tr>`;
  }
}

async function inspectAddress(addr) {
  const seq = ++state.inspectSeq;
  state.selectedAddr = addr;
  el('inspect-input').value = addr;
  el('inspector-body').innerHTML = '<p class="muted">Running multi-endpoint inspection, Token-2022 &amp; Jupiter round-trip check...</p>';
  try {
    const res = await fetch(`/api/inspect/${encodeURIComponent(addr)}`);
    const d = await res.json().catch(() => null);
    if (seq !== state.inspectSeq) return;
    if (!res.ok || !d?.ok) {
      el('inspector-body').innerHTML = `<p class="neg">${esc(d?.error || `Inspection failed (${res.status})`)}</p>`;
      return;
    }

    const { pool, assessment, metadata, topHolders } = d;
    const jup = assessment.jupiterQuote || {};
    const jupText = jup.available
      ? `${jup.priceImpactBps} bps impact across ${jup.routeHops} hop(s) (${esc((jup.routeLabels || []).join(' → '))})`
      : esc(jup.reason || 'Unavailable');

    const rt = assessment.jupiterRoundTrip;
    const rtText = rt?.available
      ? `${rt.roundTripLossBps} bps loss (0.1 SOL → Token → SOL)${rt.honeypotSuspected ? ' [HONEYPOT SUSPECTED]' : ''}`
      : esc(rt?.reason || 'Unavailable');

    const oc = assessment.onchainMint || {};
    const authText = oc.available
      ? `${oc.mintAuthority ? 'mint LIVE' : 'mint revoked'} / ${oc.freezeAuthority ? 'freeze LIVE' : 'freeze revoked'}`
      : esc(oc.reason || 'Unavailable');

    const t22Badges = [];
    if (oc.available) {
      t22Badges.push(`<span class="ext-chip">${esc(oc.tokenProgram || 'spl-token')}</span>`);
      if (oc.hasPermanentDelegate) t22Badges.push('<span class="ext-chip ext-danger">PermanentDelegate</span>');
      if (oc.defaultFrozen) t22Badges.push('<span class="ext-chip ext-danger">DefaultFrozen</span>');
      if (oc.transferFeeBps > 0) t22Badges.push(`<span class="ext-chip ext-warn">Fee ${oc.transferFeeBps} bps</span>`);
      if (oc.hasTransferHook) t22Badges.push('<span class="ext-chip ext-warn">TransferHook</span>');
      if (oc.hasMintCloseAuthority) t22Badges.push('<span class="ext-chip ext-warn">MintClose</span>');
    }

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

    ${t22Badges.length ? `<div class="ext-chips">${t22Badges.join('')}</div>` : ''}

    <div class="guardrail-box">
      <div><strong>Read:</strong> ${assessment.guardrails.readAllowed ? 'Allowed' : 'Blocked'}</div>
      <div><strong>Autonomous Swap:</strong> ${assessment.guardrails.autonomousSwapPermitted ? 'Yes' : 'Blocked (Confirm Required)'}</div>
      <div><strong>Max Suggested Size:</strong> ${assessment.guardrails.maxSuggestedExposurePct}%</div>
    </div>

    <div class="kv-list">
      <div><span>Jupiter 0.1 SOL Quote:</span> <strong>${jupText}</strong></div>
      <div><span>Jupiter Round-Trip:</span> <strong>${rtText}</strong></div>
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
      <a href="https://www.coingecko.com/en/api" target="_blank" rel="noopener noreferrer">Powered by CoinGecko API</a>
    </div>
  `;
    loadWatchdog();
  } catch (err) {
    if (seq !== state.inspectSeq) return;
    el('inspector-body').innerHTML = `<p class="neg">${esc(err?.message || 'Network error while inspecting')}</p>`;
  }
}

async function loadWatchdog() {
  try {
    const [rulesRes, alertsRes] = await Promise.all([
      fetch('/api/watchdog/rules'),
      fetch('/api/watchdog/alerts?limit=10'),
    ]);
    const rulesJson = await rulesRes.json().catch(() => ({ rules: [] }));
    const alertsJson = await alertsRes.json().catch(() => ({ alerts: [] }));

    const rulesDiv = el('wd-rules');
    if (rulesDiv) {
      if (!rulesRes.ok) {
        rulesDiv.innerHTML = `<div class="neg">${esc(rulesJson?.error || `Failed to load rules (${rulesRes.status})`)}</div>`;
      } else {
        const rules = rulesJson.rules || [];
        rulesDiv.innerHTML = rules.length
          ? rules
              .map(
                (r) => `<div class="wd-item"><span><code>${esc(r.id)}</code> <strong>${esc(r.target)}</strong> (maxRisk&gt;=${r.maxRiskScore}, minLiq&lt;$${r.minLiquidityUsd})</span><button type="button" class="chip wd-del" data-id="${esc(r.id)}">Remove</button></div>`,
              )
              .join('')
          : '<div class="muted">No custom rules added yet (default policy: risk &gt;= 60 or liq &lt; $10k).</div>';
        for (const btn of rulesDiv.querySelectorAll('.wd-del')) {
          btn.addEventListener('click', async () => {
            try {
              const delRes = await fetch(`/api/watchdog/rules/${encodeURIComponent(btn.dataset.id)}`, { method: 'DELETE' });
              const delJson = await delRes.json().catch(() => null);
              if (!delRes.ok || !delJson?.ok) {
                showWatchdogError(delJson?.error || `Failed to remove rule (${delRes.status})`);
                return;
              }
              await loadWatchdog();
            } catch (err) {
              showWatchdogError(err?.message || 'Network error removing rule');
            }
          });
        }
      }
    }

    const alertsDiv = el('wd-alerts');
    if (alertsDiv) {
      if (!alertsRes.ok) {
        showWatchdogError(alertsJson?.error || `Failed to load alerts (${alertsRes.status})`);
      } else {
        const alerts = alertsJson.alerts || [];
        alertsDiv.innerHTML = alerts.length
          ? alerts
              .map(
                (a) => `<div class="wd-item wd-alert"><div><strong>${esc(a.poolName)}</strong> (${esc(a.verdict)} · ${a.riskScore}/100)</div><div class="muted">${esc(a.triggers.join('; '))}</div><code class="digest-code">sha256: ${esc(a.sha256)}</code></div>`,
              )
              .join('')
          : '<div class="muted">No alerts triggered in this session.</div>';
      }
    }
  } catch (err) {
    showWatchdogError(err?.message || 'Network error loading Watchdog');
  }
}

async function submitAgentQuery(prompt) {
  el('agent-reply').textContent = 'Running agent tools against live CoinGecko Onchain API...';
  try {
    const res = await fetch('/api/agent/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      el('agent-reply').textContent = `Error: ${data?.error || `Request failed (${res.status})`}`;
      return;
    }
    el('agent-reply').textContent = data.reply;
    if (data.toolUsed?.startsWith('scan_') && data.data) {
      renderPools(data.data);
    }
  } catch (err) {
    el('agent-reply').textContent = `Error: ${err?.message || 'Network error'}`;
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
for (const chip of document.querySelectorAll('.chip[data-prompt]')) {
  chip.addEventListener('click', () => {
    const p = chip.dataset.prompt;
    if (!p) return;
    el('agent-input').value = p;
    submitAgentQuery(p);
  });
}

loadHealth();
loadScan('trending');
loadWatchdog();

el('watchdog-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const targetInput = el('wd-target');
  const target = targetInput.value.trim();
  const rawRisk = el('wd-max-risk').value;
  const rawLiq = el('wd-min-liq').value;
  const maxRiskScore = rawRisk !== '' ? Number(rawRisk) : 60;
  const minLiquidityUsd = rawLiq !== '' ? Number(rawLiq) : 10000;
  if (!target) return;
  try {
    const res = await fetch('/api/watchdog/rules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target, maxRiskScore, minLiquidityUsd }),
    });
    const resJson = await res.json().catch(() => null);
    if (!res.ok || !resJson?.ok) {
      showWatchdogError(resJson?.error || `Failed to add rule (${res.status})`);
      return;
    }
    targetInput.value = '';
    await loadWatchdog();
  } catch (err) {
    showWatchdogError(err?.message || 'Network error adding rule');
  }
});

el('wd-eval-current')?.addEventListener('click', async () => {
  const addr = state.selectedAddr || el('inspect-input').value.trim();
  if (!addr) return;
  try {
    const res = await fetch('/api/watchdog/evaluate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: addr }),
    });
    const resJson = await res.json().catch(() => null);
    if (!res.ok || !resJson?.ok) {
      showWatchdogError(resJson?.error || `Evaluation failed (${res.status})`);
      return;
    }
    await loadWatchdog();
  } catch (err) {
    showWatchdogError(err?.message || 'Network error evaluating target');
  }
});
