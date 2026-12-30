export const isNum = (n) => typeof n === 'number' && Number.isFinite(n);
const obj = (x) => x && typeof x === 'object' && !Array.isArray(x) ? x : {};
const arr = (x) => Array.isArray(x) ? x : [];
const str = (x, fallback = '') => typeof x === 'string' ? x : fallback;
const num = (x) => isNum(x) ? x : null;
const positive = (x) => isNum(x) && x > 0;
const nonneg = (x) => isNum(x) && x >= 0 ? x : 0;
const date = (x) => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : '';
const SIGNALS = new Set(['acc_bullish', 'accumulation', 'bullish', 'bearish', 'neutral']);

export function validHistory(b) {
  return !!b && !!date(b.date) && positive(b.open) && positive(b.high) && positive(b.low) && positive(b.close)
    && b.high >= b.low;
}

export function sanitizeScreener(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.stocks)) {
    throw new Error('Format data screener tidak valid.');
  }
  const seen = new Set();
  const stocks = [];
  for (const s of raw.stocks) {
    if (!s || typeof s !== 'object' || typeof s.ticker !== 'string' || !s.ticker || seen.has(s.ticker)) continue;
    seen.add(s.ticker);
    const k = obj(s.kronos);
    stocks.push({
      ticker: s.ticker,
      name: str(s.name, s.ticker),
      sector: str(s.sector, 'Lainnya'),
      lastDate: date(s.lastDate),
      lastClose: positive(s.lastClose) ? s.lastClose : null,
      ret1dPct: num(s.ret1dPct),
      ret5dPct: num(s.ret5dPct),
      ret20dPct: num(s.ret20dPct),
      volume: nonneg(s.volume),
      avgVol20d: nonneg(s.avgVol20d),
      relVol: isNum(s.relVol) && s.relVol >= 0 ? s.relVol : null,
      volumeSpike: s.volumeSpike === true,
      cmf20: num(s.cmf20),
      obvTrend: str(s.obvTrend, '-'),
      obvSlope10d: num(s.obvSlope10d),
      obvSlope20d: num(s.obvSlope20d),
      obvDivergence: str(s.obvDivergence) || null,
      candlePattern: str(s.candlePattern) || null,
      kronos: {
        expectedReturn5dPct: num(k.expectedReturn5dPct),
        p10Return5dPct: num(k.p10Return5dPct),
        p90Return5dPct: num(k.p90Return5dPct),
        p10Close5d: num(k.p10Close5d),
        p50Close5d: num(k.p50Close5d),
        p90Close5d: num(k.p90Close5d),
        bullishPathsPct: num(k.bullishPathsPct),
        forecast: arr(k.forecast).slice(0, 10).filter((f) =>
          f && date(f.date) && positive(f.p10) && positive(f.p50) && positive(f.p90)
          && f.p10 <= f.p50 && f.p50 <= f.p90
        ).map((f) => ({ date: f.date, p10: f.p10, p50: f.p50, p90: f.p90 }))
      },
      signal: str(s.signal, 'Netral'),
      signalKey: SIGNALS.has(s.signalKey) ? s.signalKey : 'neutral',
      score: num(s.score),
      reasons: arr(s.reasons).filter((r) => typeof r === 'string'),
      history: arr(s.history).slice(-60).filter(validHistory).map((b) => ({
        date: b.date, open: b.open, high: b.high, low: b.low, close: b.close, volume: nonneg(b.volume)
      }))
    });
  }
  const summary = {};
  const rs = obj(raw.summary);
  for (const key of ['totalUniverse','succeeded','accBullishCount','accumulationCount','bullishCount','bearishCount','neutralCount','volumeSpikeCount']) {
    summary[key] = isNum(rs[key]) ? rs[key] : 0;
  }
  const top = obj(rs.topKronosPick);
  summary.topKronosPick = typeof top.ticker === 'string'
    ? { ticker: top.ticker, expectedReturn5dPct: num(top.expectedReturn5dPct), signal: str(top.signal) }
    : null;
  summary.failed = arr(rs.failed).filter((x) => typeof x === 'string');
  return {
    generatedAtWib: str(raw.generatedAtWib),
    generatedAtIso: str(raw.generatedAtIso),
    marketDate: date(raw.marketDate),
    universe: str(raw.universe),
    model: str(raw.model),
    horizonDays: num(raw.horizonDays),
    sampleCount: num(raw.sampleCount),
    runtimeSeconds: num(raw.runtimeSeconds),
    summary,
    stocks
  };
}

export function mergeLive(s, prices) {
  if (!prices || typeof prices !== 'object' || !Object.prototype.hasOwnProperty.call(prices, s.ticker)) return s;
  const lp = prices[s.ticker];
  if (!lp || typeof lp !== 'object' || !positive(lp.price)) return s;
  return {
    ...s,
    lastClose: lp.price,
    ret1dPct: isNum(lp.changePct) ? lp.changePct : s.ret1dPct,
    volume: isNum(lp.volume) && lp.volume >= 0 ? lp.volume : s.volume,
    lastDate: date(lp.marketDate) || s.lastDate,
    isLive: true
  };
}
