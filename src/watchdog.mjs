import crypto from 'node:crypto';

export class WatchdogEngine {
  constructor({ maxAlerts = 100, maxRules = 200 } = {}) {
    this.rules = new Map();
    this.alerts = [];
    const alertsCap = Number(maxAlerts);
    const rulesCap = Number(maxRules);
    this.maxAlerts = Math.max(10, Number.isFinite(alertsCap) ? Math.trunc(alertsCap) : 100);
    this.maxRules = Math.max(1, Number.isFinite(rulesCap) ? Math.trunc(rulesCap) : 200);
    this._seq = 1;
  }

  addRule({
    target,
    label = '',
    maxRiskScore = 60,
    minLiquidityUsd = 10_000,
    blockVerdicts = ['BLOCK_HIGH_RISK'],
  } = {}) {
    if (this.rules.size >= this.maxRules) {
      const err = new Error(`Watchdog rule limit exceeded (max ${this.maxRules})`);
      err.status = 429;
      throw err;
    }
    const cleanTarget = String(target || '').trim();
    if (!cleanTarget) {
      const err = new Error('Watchdog rule target is required (pool/mint address or "*")');
      err.status = 400;
      throw err;
    }
    const riskNum =
      typeof maxRiskScore === 'number' || (typeof maxRiskScore === 'string' && maxRiskScore.trim() !== '')
        ? Number(maxRiskScore)
        : NaN;
    if (!Number.isFinite(riskNum) || riskNum < 0 || riskNum > 100) {
      const err = new Error('maxRiskScore must be a finite number between 0 and 100');
      err.status = 400;
      throw err;
    }
    const liqNum =
      typeof minLiquidityUsd === 'number' || (typeof minLiquidityUsd === 'string' && minLiquidityUsd.trim() !== '')
        ? Number(minLiquidityUsd)
        : NaN;
    if (!Number.isFinite(liqNum) || liqNum < 0) {
      const err = new Error('minLiquidityUsd must be a finite number >= 0');
      err.status = 400;
      throw err;
    }
    const rule = {
      id: `rule-${this._seq++}`,
      target: cleanTarget,
      label: String(label || cleanTarget).slice(0, 80),
      maxRiskScore: riskNum,
      minLiquidityUsd: liqNum,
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
    const parsed = limit === undefined || limit === null || limit === '' ? 50 : Number(limit);
    const n = Number.isFinite(parsed)
      ? Math.max(1, Math.min(this.maxAlerts, Math.trunc(parsed)))
      : Math.min(this.maxAlerts, 50);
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
