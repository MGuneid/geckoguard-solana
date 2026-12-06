/**
 * Deterministic Solana long-tail pool & token rug-risk scoring engine.
 * Never depends on LLMs for safety decisions; every factor is traceable to live telemetry.
 */

export function buildIncludedMap(included = []) {
  const map = new Map();
  for (const item of included) {
    if (item && item.id) {
      map.set(item.id, item.attributes || {});
    }
  }
  return map;
}

export function stripNetworkPrefix(id) {
  if (!id || typeof id !== 'string') return '';
  const idx = id.indexOf('_');
  return idx >= 0 ? id.slice(idx + 1) : id;
}

export function normalizePool(pool, includedMap = new Map()) {
  const attr = pool?.attributes || {};
  const rel = pool?.relationships || {};
  const baseId = rel.base_token?.data?.id || '';
  const quoteId = rel.quote_token?.data?.id || '';
  const dexId = rel.dex?.data?.id || '';
  const baseAttr = includedMap.get(baseId) || {};
  const quoteAttr = includedMap.get(quoteId) || {};
  const dexAttr = includedMap.get(dexId) || {};

  return {
    poolAddress: attr.address || stripNetworkPrefix(pool?.id),
    name: attr.name || `${baseAttr.symbol || 'TOKEN'} / ${quoteAttr.symbol || 'SOL'}`,
    dex: dexAttr.name || dexId || 'unknown',
    baseMint: baseAttr.address || stripNetworkPrefix(baseId),
    baseSymbol: baseAttr.symbol || (attr.name ? attr.name.split('/')[0].trim() : 'TOKEN'),
    baseName: baseAttr.name || '',
    coingeckoCoinId: baseAttr.coingecko_coin_id || null,
    quoteMint: quoteAttr.address || stripNetworkPrefix(quoteId),
    quoteSymbol: quoteAttr.symbol || '',
    priceUsd: Number(attr.base_token_price_usd || 0),
    reserveUsd: Number(attr.reserve_in_usd || 0),
    fdvUsd: Number(attr.fdv_usd || 0),
    marketCapUsd: Number(attr.market_cap_usd || 0),
    volume24hUsd: Number(attr.volume_usd?.h24 || 0),
    volume1hUsd: Number(attr.volume_usd?.h1 || 0),
    priceChange24hPct: Number(attr.price_change_percentage?.h24 || 0),
    priceChange1hPct: Number(attr.price_change_percentage?.h1 || 0),
    poolCreatedAt: attr.pool_created_at || null,
    tx24hBuys: Number(attr.transactions?.h24?.buys || 0),
    tx24hSells: Number(attr.transactions?.h24?.sells || 0),
  };
}

export function analyzeTradeTape(tradesPayload) {
  const list = Array.isArray(tradesPayload?.data) ? tradesPayload.data : [];
  let buys = 0;
  let sells = 0;
  let totalUsd = 0;
  let maxTradeUsd = 0;
  const makers = new Set();

  for (const t of list) {
    const a = t?.attributes || {};
    const vol = Number(a.volume_in_usd || 0);
    totalUsd += vol;
    if (vol > maxTradeUsd) maxTradeUsd = vol;
    if (a.kind === 'buy') buys += 1;
    else if (a.kind === 'sell') sells += 1;
    if (a.tx_from_address) makers.add(a.tx_from_address);
  }

  return {
    sampleCount: list.length,
    buys,
    sells,
    uniqueMakers: makers.size,
    sampleVolumeUsd: Math.round(totalUsd * 100) / 100,
    maxTradeUsd: Math.round(maxTradeUsd * 100) / 100,
  };
}

export function scorePoolAndToken({
  pool,
  tokenData = null,
  tokenInfo = null,
  trades = null,
  jupiterQuote = null,
  jupiterRoundTrip = null,
  onchainMint = null,
  nowMs = Date.now(),
}) {
  const factors = [];
  let riskScore = 0;

  const addFactor = (id, label, points, severity, detail) => {
    riskScore += points;
    factors.push({ id, label, points, severity, detail });
  };

  // 1. Liquidity Depth
  const reserve = Number(pool?.reserveUsd || 0);
  if (reserve < 10_000) {
    addFactor('liquidity', 'Thin Pool Liquidity', 30, 'high', `Reserve $${reserve.toLocaleString()} < $10,000 threshold`);
  } else if (reserve < 50_000) {
    addFactor('liquidity', 'Low Pool Liquidity', 18, 'medium', `Reserve $${reserve.toLocaleString()} ($10k–$50k band)`);
  } else if (reserve < 250_000) {
    addFactor('liquidity', 'Moderate Pool Liquidity', 8, 'low', `Reserve $${reserve.toLocaleString()} ($50k–$250k band)`);
  } else {
    addFactor('liquidity', 'Deep Pool Liquidity', 0, 'pass', `Reserve $${reserve.toLocaleString()} >= $250k`);
  }

  // 2. Pool Age
  const createdMs = pool?.poolCreatedAt ? Date.parse(pool.poolCreatedAt) : NaN;
  const ageHours = Number.isFinite(createdMs) ? Math.max(0, (nowMs - createdMs) / 3_600_000) : null;
  if (ageHours === null) {
    addFactor('age', 'Unknown Pool Age', 8, 'low', 'pool_created_at timestamp absent');
  } else if (ageHours < 1) {
    addFactor('age', 'Brand-New Pool (<1h)', 20, 'high', `Created ${ageHours.toFixed(2)}h ago`);
  } else if (ageHours < 24) {
    addFactor('age', 'Young Pool (<24h)', 12, 'medium', `Created ${ageHours.toFixed(1)}h ago`);
  } else if (ageHours < 168) {
    addFactor('age', 'Sub-7d Pool', 5, 'low', `Created ${(ageHours / 24).toFixed(1)}d ago`);
  } else {
    addFactor('age', 'Seasoned Pool (>=7d)', 0, 'pass', `Age ${(ageHours / 24).toFixed(0)} days`);
  }

  // 3. Volume-to-Liquidity Wash Ratio
  const vol24h = Number(pool?.volume24hUsd || 0);
  const washRatio = reserve > 0 ? vol24h / reserve : 0;
  if (reserve > 0 && washRatio > 20) {
    addFactor('wash_ratio', 'Extreme Turnover / Wash Risk', 18, 'high', `24h Vol/Liq ratio ${washRatio.toFixed(1)}x (>20x)`);
  } else if (reserve > 0 && washRatio > 8) {
    addFactor('wash_ratio', 'Elevated Turnover', 10, 'medium', `24h Vol/Liq ratio ${washRatio.toFixed(1)}x (>8x)`);
  } else if (reserve > 0 && washRatio < 0.02) {
    addFactor('wash_ratio', 'Stagnant Activity', 6, 'low', `24h Vol/Liq ratio ${washRatio.toFixed(3)}x`);
  } else {
    addFactor('wash_ratio', 'Healthy Turnover', 0, 'pass', `24h Vol/Liq ratio ${washRatio.toFixed(2)}x`);
  }

  // 4. Buy/Sell Flow Balance (pool stats + live trade tape)
  const tape = trades ? analyzeTradeTape(trades) : null;
  const buys = pool?.tx24hBuys || tape?.buys || 0;
  const sells = pool?.tx24hSells || tape?.sells || 0;
  const totalTx = buys + sells;
  const buyShare = totalTx > 0 ? buys / totalTx : 0.5;
  if (totalTx < 10) {
    addFactor('flow_balance', 'Thin Orderflow Sample', 10, 'medium', `Only ${totalTx} 24h txns observed`);
  } else if (buyShare > 0.9 || buyShare < 0.1) {
    addFactor('flow_balance', 'One-Sided Orderflow', 12, 'high', `${(buyShare * 100).toFixed(1)}% buys across ${totalTx} txns`);
  } else {
    addFactor('flow_balance', 'Two-Way Market Flow', 0, 'pass', `${(buyShare * 100).toFixed(1)}% buys across ${totalTx} txns`);
  }

  // 5. Volatility Shock
  const absChg24 = Math.abs(Number(pool?.priceChange24hPct || 0));
  if (absChg24 > 150) {
    addFactor('volatility', 'Extreme 24h Swing', 12, 'high', `${pool.priceChange24hPct > 0 ? '+' : ''}${pool.priceChange24hPct.toFixed(1)}% 24h`);
  } else if (absChg24 > 50) {
    addFactor('volatility', 'High 24h Volatility', 6, 'medium', `${pool.priceChange24hPct > 0 ? '+' : ''}${pool.priceChange24hPct.toFixed(1)}% 24h`);
  } else {
    addFactor('volatility', 'Contained Volatility', 0, 'pass', `${pool.priceChange24hPct > 0 ? '+' : ''}${pool.priceChange24hPct.toFixed(1)}% 24h`);
  }

  // 6. Metadata, Authority & GT Score
  const tDataAttr = tokenData?.data?.attributes || {};
  const tInfoAttr = tokenInfo?.data?.attributes || {};
  const websites = Array.isArray(tInfoAttr.websites) ? tInfoAttr.websites : [];
  const hasSocial = Boolean(tInfoAttr.twitter_handle || tInfoAttr.telegram_handle || tInfoAttr.discord_url || websites.length);
  const gtScore = tInfoAttr.gt_score != null ? Number(tInfoAttr.gt_score) : null;
  const coinId = pool?.coingeckoCoinId || tDataAttr.coingecko_coin_id || null;

  if (!coinId && !hasSocial) {
    addFactor('metadata', 'Unverified / No Metadata', 10, 'medium', 'No CoinGecko coin ID and no socials/website found');
  } else if (gtScore !== null && gtScore < 35) {
    addFactor('metadata', 'Low GeckoTerminal Score', 8, 'medium', `gt_score=${gtScore.toFixed(1)} (<35)`);
  } else {
    addFactor(
      'metadata',
      'Metadata & Identity Present',
      0,
      'pass',
      coinId ? `Listed on CoinGecko (${coinId})` : `Socials/GT metadata verified${gtScore !== null ? ` (gt_score=${gtScore.toFixed(1)})` : ''}`,
    );
  }

  // 6b. Mint / freeze authority, honeypot flag and holder concentration.
  // Authorities come from a direct Solana RPC read of the mint account when available
  // (source of truth), otherwise from CoinGecko token info ("yes"/"no"/null).
  const isListed = Boolean(coinId) || tInfoAttr.gt_verified === true;
  const liveFlag = (rpcValue, cgValue) => {
    if (onchainMint?.available) return rpcValue != null;
    if (cgValue === 'yes') return true;
    return false;
  };
  const authoritySource = onchainMint?.available ? 'Solana RPC' : 'CoinGecko token info';
  const mintLive = liveFlag(onchainMint?.mintAuthority, tInfoAttr.mint_authority);
  const freezeLive = liveFlag(onchainMint?.freezeAuthority, tInfoAttr.freeze_authority);
  const authPts = (full) => (isListed ? Math.round(full / 2) : full);
  if (mintLive) {
    addFactor('mint_authority', 'Mint Authority Still Live', authPts(10), 'medium', `Supply can still be inflated (${authoritySource})`);
  }
  if (freezeLive) {
    addFactor('freeze_authority', 'Freeze Authority Still Live', authPts(8), 'medium', `Holder accounts can be frozen (${authoritySource})`);
  }
  if (!mintLive && !freezeLive && (onchainMint?.available || tInfoAttr.mint_authority === 'no')) {
    addFactor('authorities', 'Mint & Freeze Authorities Renounced', 0, 'pass', `Both authorities revoked (${authoritySource})`);
  }
  if (String(tInfoAttr.is_honeypot || '').toLowerCase() === 'yes') {
    addFactor('honeypot', 'Flagged Honeypot', 40, 'high', 'CoinGecko/GeckoTerminal token info flags is_honeypot=yes');
  }
  const top10 = Number(tInfoAttr.holders?.distribution_percentage?.top_10);
  if (Number.isFinite(top10)) {
    if (top10 > 80) {
      addFactor('holders', 'Extreme Holder Concentration', 10, 'high', `Top 10 holders own ${top10.toFixed(1)}% (>80%)`);
    } else if (top10 > 60) {
      addFactor('holders', 'High Holder Concentration', 5, 'medium', `Top 10 holders own ${top10.toFixed(1)}% (>60%)`);
    } else {
      addFactor('holders', 'Distributed Holders', 0, 'pass', `Top 10 holders own ${top10.toFixed(1)}%`);
    }
  }
  const devPct = Number(tInfoAttr.developer_holding_percentage);
  if (tInfoAttr.developer_holding_percentage != null && Number.isFinite(devPct) && devPct > 20) {
    addFactor('developer', 'Large Developer Holding', 8, 'medium', `Developer wallet holds ${devPct.toFixed(1)}% of supply`);
  }

  // 6c. Token-2022 Extensions Risk Factors
  if (onchainMint?.available && onchainMint.tokenProgram === 'token-2022') {
    if (onchainMint.hasPermanentDelegate) {
      addFactor(
        't22_permanent_delegate',
        'Token-2022 Permanent Delegate',
        25,
        'high',
        'Permanent delegate extension can transfer or burn tokens from any holder wallet',
      );
    }
    if (onchainMint.defaultFrozen) {
      addFactor(
        't22_default_frozen',
        'Token-2022 Default Frozen',
        20,
        'high',
        'New holder token accounts initialize in a frozen state by default',
      );
    }
    const feeBps = Number(onchainMint.transferFeeBps || 0);
    if (feeBps >= 500) {
      addFactor('t22_transfer_fee', 'High Token-2022 Transfer Fee', 15, 'high', `Transfer fee ${feeBps} bps (${(feeBps / 100).toFixed(2)}%)`);
    } else if (feeBps >= 100) {
      addFactor('t22_transfer_fee', 'Token-2022 Transfer Fee', 5, 'medium', `Transfer fee ${feeBps} bps (${(feeBps / 100).toFixed(2)}%)`);
    }
    if (onchainMint.hasTransferHook) {
      addFactor('t22_transfer_hook', 'Token-2022 Transfer Hook', 12, 'medium', 'Custom transfer hook program runs on every token transfer');
    }
    if (onchainMint.hasMintCloseAuthority) {
      addFactor('t22_mint_close', 'Token-2022 Mint Close Authority', 10, 'medium', 'Mint carries an active close authority');
    }
    if (onchainMint.nonTransferable) {
      addFactor('t22_non_transferable', 'Token-2022 Non-Transferable', 10, 'medium', 'Token mint is marked non-transferable');
    }
  }

  // 7. Jupiter Execution Slippage / Routing Check
  if (jupiterQuote) {
    if (!jupiterQuote.available) {
      addFactor('jupiter', 'Jupiter Route Unavailable', 6, 'medium', jupiterQuote.reason || 'No route returned');
    } else if (jupiterQuote.priceImpactBps > 500) {
      addFactor('jupiter', 'Severe Jupiter Price Impact', 12, 'high', `${jupiterQuote.priceImpactBps} bps impact on test route`);
    } else if (jupiterQuote.priceImpactBps > 150) {
      addFactor('jupiter', 'Moderate Jupiter Price Impact', 5, 'medium', `${jupiterQuote.priceImpactBps} bps impact on test route`);
    } else {
      addFactor('jupiter', 'Clean Jupiter Route', 0, 'pass', `${jupiterQuote.priceImpactBps} bps impact across ${jupiterQuote.routeHops} hop(s)`);
    }
  }

  // 7b. Jupiter Round-Trip Simulation (SOL -> mint -> SOL)
  if (jupiterRoundTrip?.available) {
    const loss = Number(jupiterRoundTrip.roundTripLossBps ?? 0);
    if (jupiterRoundTrip.honeypotSuspected) {
      addFactor(
        'jupiter_roundtrip',
        'Round-Trip Honeypot / Asymmetric Sell Trap',
        35,
        'high',
        jupiterRoundTrip.reason || `Round-trip loss ${loss} bps (SOL -> token -> SOL)`,
      );
    } else if (loss >= 1500) {
      addFactor('jupiter_roundtrip', 'Severe Round-Trip Loss', 20, 'high', `Round-trip loss ${loss} bps (SOL -> token -> SOL)`);
    } else if (loss >= 500) {
      addFactor('jupiter_roundtrip', 'Elevated Round-Trip Loss', 10, 'medium', `Round-trip loss ${loss} bps (SOL -> token -> SOL)`);
    } else if (loss < 200) {
      addFactor(
        'jupiter_roundtrip',
        'Clean Round-Trip Symmetry',
        0,
        'pass',
        `Round-trip loss ${loss} bps across ${(jupiterRoundTrip.routeLabels || []).join(' → ') || 'Jupiter'}`,
      );
    }
  }

  riskScore = Math.max(0, Math.min(100, riskScore));

  let verdict = 'ALLOW_WATCH';
  let maxSuggestedExposurePct = 3;
  if (riskScore >= 60) {
    verdict = 'BLOCK_HIGH_RISK';
    maxSuggestedExposurePct = 0;
  } else if (riskScore >= 30) {
    verdict = 'CAUTION';
    maxSuggestedExposurePct = 1;
  }

  return {
    riskScore,
    verdict,
    guardrails: {
      readAllowed: true,
      writeRequiresConfirmation: true,
      autonomousSwapPermitted: false,
      maxSuggestedExposurePct,
    },
    metrics: {
      ageHours: ageHours !== null ? Math.round(ageHours * 100) / 100 : null,
      washRatio: Math.round(washRatio * 100) / 100,
      buySharePct: Math.round(buyShare * 1000) / 10,
      gtScore,
      totalSupply: tDataAttr.normalized_total_supply || tDataAttr.total_supply || null,
    },
    tapeSummary: tape,
    jupiterQuote,
    jupiterRoundTrip,
    onchainMint,
    factors,
  };
}
