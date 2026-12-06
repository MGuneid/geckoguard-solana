import crypto from 'node:crypto';

export class WatchdogEngine {
  constructor({ maxAlerts = 100 } = {}) {
    this.rules = new Map();
    this.alerts = [];
    this.maxAlerts = Math.max(10, Number(maxAlerts) || 100);
    this._seq = 1;
  }

  addRule({
    target,
    label = '',
    maxRiskScore = 60,
    minLiquidityUsd = 10_000,
    blockVerdicts = ['BLOCK_HIGH_RISK'],
  }) {
    const cleanTarget = String(target || '').trim();
    if (!cleanTarget) {
      throw new Error('Watchdog rule target is required (pool/mint address or "*")');
    }
    const rule = {
      id: `rule-${this._seq++}`,
      target: cleanTarget,
      label: String(label || cleanTarget).slice(0, 80),
      maxRiskScore: Math.max(0, Math.min(100, Number(maxRiskScore ?? 60))),
      minLiquidityUsd: Math.max(0, Number(minLiquidityUsd ?? 10_000)),
      blockVerdicts: Array.isArray(blockVerdicts) && blockVerdicts.length
        ? blockVerdicts.map(String)
        : ['BLOCK_HIGH_RISK'],
      createdAtUtc: new Date().toISOString(),
    };
    this.rules.set(rule.id, rule);
    return rule;
  }

  removeRule(id) {
    const key = String(id || '').trim();
    const removed = this.rules.delete(key);
    return { removed, id: key };
  }

  listRules() {
    return [...this.rules.values()];
  }

  listAlerts(limit = 50) {
    const n = Math.max(1, Math.min(this.maxAlerts, Number(limit) || 50));
    return this.alerts.slice(-n).reverse();
  }

  matchingRules(target, pool = null) {
    const candidates = new Set([target, pool?.poolAddress, pool?.baseMint].filter(Boolean));
    return [...this.rules.values()].filter((r) => r.target === '*' || candidates.has(r.target));
  }

  evaluate(target, assessment, pool = null, overrideRule = null) {
    const matched = overrideRule ? [overrideRule] : this.matchingRules(target, pool);
    const rulesToCheck = matched.length
      ? matched
      : [
          {
            id: 'default-policy',
            target,
            label: 'Default Guardrail Policy',
            maxRiskScore: 60,
            minLiquidityUsd: 10_000,
            blockVerdicts: ['BLOCK_HIGH_RISK'],
          },
        ];

    const reserveUsd = Number(pool?.reserveUsd ?? 0);
    const triggeredAlerts = [];

    for (const rule of rulesToCheck) {
      const triggers = [];
      if (assessment.riskScore >= rule.maxRiskScore) {
        triggers.push(`riskScore ${assessment.riskScore} >= ${rule.maxRiskScore}`);
      }
      if (pool && reserveUsd < rule.minLiquidityUsd) {
        triggers.push(`reserveUsd $${Math.round(reserveUsd)} < $${Math.round(rule.minLiquidityUsd)}`);
      }
      if (rule.blockVerdicts.includes(assessment.verdict)) {
        triggers.push(`verdict ${assessment.verdict} blocked by policy`);
      }

      if (triggers.length > 0) {
        const canonical = JSON.stringify({
          ruleId: rule.id,
          target,
          poolAddress: pool?.poolAddress || null,
          baseMint: pool?.baseMint || null,
          riskScore: assessment.riskScore,
          verdict: assessment.verdict,
          reserveUsd,
          triggers,
        });
        const sha256 = crypto.createHash('sha256').update(canonical).digest('hex');
        const alert = {
          alertId: `wd-${sha256.slice(0, 12)}`,
          ruleId: rule.id,
          ruleLabel: rule.label,
          target,
          poolName: pool?.name || target,
          riskScore: assessment.riskScore,
          verdict: assessment.verdict,
          triggers,
          sha256,
          createdAtUtc: new Date().toISOString(),
        };
        this.alerts.push(alert);
        if (this.alerts.length > this.maxAlerts) {
          this.alerts.splice(0, this.alerts.length - this.maxAlerts);
        }
        triggeredAlerts.push(alert);
      }
    }

    return {
      ok: true,
      target,
      triggered: triggeredAlerts.length > 0,
      checkedRules: rulesToCheck.length,
      alerts: triggeredAlerts,
    };
  }
}
