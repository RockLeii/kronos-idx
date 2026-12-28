import { useEffect, useState } from 'preact/hooks';

function fmtPct(n) {
  if (n == null || Number.isNaN(n)) return '-';
  const sign = n > 0 ? '+' : '';
  return sign + n.toFixed(2).replace('.', ',') + '%';
}

function fmtPct1(n) {
  if (n == null || Number.isNaN(n)) return '-';
  return n.toFixed(1).replace('.', ',') + '%';
}

function fmtRp(n) {
  if (n == null || Number.isNaN(n)) return '-';
  return 'Rp' + Math.round(n).toLocaleString('id-ID');
}

function fmtDateId(iso) {
  if (!iso) return '-';
  const [y, m, d] = iso.split('-');
  const months = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  return parseInt(d, 10) + ' ' + months[parseInt(m, 10)] + ' ' + y;
}

function fmtShortDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  const months = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  return parseInt(d, 10) + ' ' + months[parseInt(m, 10)] + ' ' + y.slice(2);
}

function EquityChart({ curve }) {
  const [hoverIdx, setHoverIdx] = useState(null);

  if (!curve || curve.length < 2) {
    return <div class="empty-state">Data kurva ekuitas tidak tersedia.</div>;
  }

  const W = 680;
  const H = 220;
  const padL = 10;
  const padR = 54;
  const padT = 14;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const vals = [];
  for (const pt of curve) {
    vals.push(pt.strategy, pt.ihsg, 100);
  }
  const minV = Math.min(...vals);
  const maxV = Math.max(...vals);
  const span = Math.max(maxV - minV, 5);
  const yMin = minV - span * 0.08;
  const yMax = maxV + span * 0.08;

  const xAt = (i) => padL + (i / (curve.length - 1)) * plotW;
  const yAt = (v) => padT + ((yMax - v) / (yMax - yMin)) * plotH;

  const stratLine = curve.map((pt, i) => xAt(i).toFixed(1) + ',' + yAt(pt.strategy).toFixed(1)).join(' ');
  const ihsgLine = curve.map((pt, i) => xAt(i).toFixed(1) + ',' + yAt(pt.ihsg).toFixed(1)).join(' ');

  const yTicks = [0, 0.33, 0.66, 1].map((t) => yMin + (yMax - yMin) * t);
  const xTickIdx = [0, Math.floor(curve.length / 3), Math.floor((2 * curve.length) / 3), curve.length - 1]
    .filter((v, idx, arr) => arr.indexOf(v) === idx);

  const active = hoverIdx != null ? curve[hoverIdx] : curve[curve.length - 1];

  return (
    <div class="bt-chart-card">
      <div class="chart-head">
        <div class="chart-legend">
          <span class="legend-item"><span class="swatch" style="background:#1d4ed8" />Akumulasi Kuat (Net Fee 0,40%)</span>
          <span class="legend-item"><span class="swatch" style="background:#6b7280" />IHSG (^JKSE)</span>
        </div>
        <div class="num" style="font-size:12px">
          <span>{fmtDateId(active.date)} · </span>
          <strong style="color:#1d4ed8">Strategi {(active.strategy - 100 >= 0 ? '+' : '') + (active.strategy - 100).toFixed(1).replace('.', ',')}%</strong>
          <span> · </span>
          <span class="muted">IHSG {(active.ihsg - 100 >= 0 ? '+' : '') + (active.ihsg - 100).toFixed(1).replace('.', ',')}%</span>
        </div>
      </div>

      <svg
        viewBox={'0 0 ' + W + ' ' + H}
        style="width:100%;height:auto;display:block;touch-action:pan-y"
        onMouseLeave={() => setHoverIdx(null)}
        aria-label="Kurva ekuitas strategi Akumulasi Kuat dibanding IHSG"
      >
        {yTicks.map((v, i) => {
          const y = yAt(v);
          const pct = v - 100;
          return (
            <g key={i}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="#eef0f3" stroke-width="1" />
              <text x={W - padR + 5} y={y + 3.5} font-size="10" fill="#6b7280" class="num">
                {(pct >= 0 ? '+' : '') + Math.round(pct)}%
              </text>
            </g>
          );
        })}

        {/* 100 breakeven line */}
        <line x1={padL} y1={yAt(100)} x2={W - padR} y2={yAt(100)} stroke="#d1d5db" stroke-width="1" stroke-dasharray="4,3" />

        {/* IHSG line */}
        <polyline points={ihsgLine} fill="none" stroke="#6b7280" stroke-width="1.6" stroke-dasharray="4,3" stroke-linejoin="round" />

        {/* Strategy line */}
        <polyline points={stratLine} fill="none" stroke="#1d4ed8" stroke-width="2.2" stroke-linejoin="round" />

        {hoverIdx != null && (
          <g>
            <line x1={xAt(hoverIdx)} y1={padT} x2={xAt(hoverIdx)} y2={H - padB} stroke="#9ca3af" stroke-width="1" stroke-dasharray="2,2" />
            <circle cx={xAt(hoverIdx)} cy={yAt(curve[hoverIdx].strategy)} r="3.5" fill="#1d4ed8" />
            <circle cx={xAt(hoverIdx)} cy={yAt(curve[hoverIdx].ihsg)} r="3" fill="#6b7280" />
          </g>
        )}

        {/* Hit zones */}
        {curve.map((pt, i) => {
          const step = plotW / curve.length;
          return (
            <rect
              key={pt.date}
              x={padL + i * step}
              y={padT}
              width={Math.max(step, 4)}
              height={plotH}
              fill="transparent"
              onMouseEnter={() => setHoverIdx(i)}
              onClick={() => setHoverIdx(i)}
            />
          );
        })}

        {xTickIdx.map((i) => (
          <text
            key={i}
            x={xAt(i)}
            y={H - 6}
            text-anchor={i === 0 ? 'start' : i === curve.length - 1 ? 'end' : 'middle'}
            font-size="10"
            fill="#6b7280"
          >
            {fmtShortDate(curve[i].date)}
          </text>
        ))}
      </svg>
    </div>
  );
}

export function BacktestView() {
  const [bt, setBt] = useState(null);
  const [err, setErr] = useState(null);
  const [horizon, setHorizon] = useState('10H');
  const [showAllTrades, setShowAllTrades] = useState(false);

  useEffect(() => {
    fetch('/data/backtest.json')
      .then((r) => {
        if (!r.ok) throw new Error('Gagal memuat data backtest (HTTP ' + r.status + ')');
        return r.json();
      })
      .then((json) => setBt(json))
      .catch((e) => setErr(e.message));
  }, []);

  if (err) {
    return (
      <div class="empty-state" style="background:#fff;border:1px solid var(--border);border-radius:8px;margin-top:14px">
        <p style="font-weight:600;color:var(--bear)">{err}</p>
      </div>
    );
  }

  if (!bt) {
    return <div class="empty-state" style="margin-top:24px">Memuat hasil backtest...</div>;
  }

  const sum = bt.aiOfficeSummary;
  const hData = bt.ruleBacktest.horizons[horizon];
  const kuat = hData.signals.akumulasi_kuat;
  const port = hData.portfolio;
  const kwf = bt.kronosWalkForward;

  const sigOrder = ['akumulasi_kuat', 'akumulasi_pola', 'akumulasi', 'distribusi', 'baseline_lq45'];
  const tradesToShow = showAllTrades ? hData.recentTrades : hData.recentTrades.slice(0, 12);

  const verdictTone = sum.verdict.includes('Positif') ? 'bull' : sum.verdict.includes('Tipis') ? 'neutral' : 'bear';

  return (
    <div class="bt-wrap">
      {/* Answer-first Verdict */}
      <section class={'bt-verdict bt-verdict-' + verdictTone} aria-label="Kesimpulan backtest">
        <div class="bt-verdict-top">
          <div class="bt-verdict-head">
            <span class="bt-verdict-kicker">KESIMPULAN JUJUR BACKTEST ({fmtDateId(bt.periodStart)} – {fmtDateId(bt.periodEnd)})</span>
            <h2>{sum.verdict}</h2>
          </div>
          <span class="bt-verdict-meta num">
            {bt.stocksTested} saham LQ45 · Fee {bt.feeRoundtripPct.toFixed(2).replace('.', ',')}% PP · Update {bt.generatedAtWib}
          </span>
        </div>
        <p class="bt-verdict-desc">{sum.verdictDetail}</p>
      </section>

      {/* PART 1: 2-Year Rule Backtest */}
      <section class="bt-section" aria-label="Backtest Aturan Akumulasi 2 Tahun">
        <div class="bt-section-head">
          <div>
            <h3 class="section-title">1. Backtest Aturan Akumulasi &amp; Teknikal (2 Tahun, 45 LQ45)</h3>
            <div class="section-hint">Tanpa lookahead: sinyal di close hari t, beli open t+1, jual close t+H, potong fee 0,40% PP.</div>
          </div>
          <div class="horizon-toggle" role="tablist" aria-label="Pilih periode tahan">
            {['5H', '10H', '20H'].map((h) => (
              <button
                key={h}
                role="tab"
                aria-selected={horizon === h}
                class={'filter-btn' + (horizon === h ? ' active' : '')}
                onClick={() => setHorizon(h)}
              >
                Tahan {h}
              </button>
            ))}
          </div>
        </div>

        {/* 4 KPI cards for active horizon */}
        <div class="kpi-grid">
          <div class="kpi-card kpi-static">
            <div class="kpi-label">Portofolio ({horizon})</div>
            <div class={'kpi-val num ' + (port.totalReturnPct >= 0 ? 'pos' : 'neg')}>{fmtPct(port.totalReturnPct)}</div>
            <div class="kpi-sub num">
              IHSG {fmtPct(port.ihsgReturnPct)} · Alpha <strong class={port.alphaPct >= 0 ? 'pos' : 'neg'}>{fmtPct(port.alphaPct)}</strong>
            </div>
          </div>

          <div class="kpi-card kpi-static">
            <div class="kpi-label">Win Rate ({horizon})</div>
            <div class="kpi-val num">{fmtPct1(kuat.winRatePct)}</div>
            <div class="kpi-sub num">{kuat.tradeCount} transaksi (slot portofolio: {port.executedTrades})</div>
          </div>

          <div class="kpi-card kpi-static">
            <div class="kpi-label">Avg Net / Trade</div>
            <div class={'kpi-val num ' + (kuat.avgNetReturnPct >= 0 ? 'pos' : 'neg')}>{fmtPct(kuat.avgNetReturnPct)}</div>
            <div class="kpi-sub num">Profit Factor {kuat.profitFactor.toFixed(2).replace('.', ',')} · Median {fmtPct(kuat.medianNetReturnPct)}</div>
          </div>

          <div class="kpi-card kpi-static">
            <div class="kpi-label">Max Drawdown</div>
            <div class="kpi-val num neg">{fmtPct(port.maxDrawdownPct)}</div>
            <div class="kpi-sub num">IHSG DD {fmtPct(port.ihsgMaxDrawdownPct)} · Sharpe {port.sharpe.toFixed(2).replace('.', ',')}</div>
          </div>
        </div>

        {/* Equity Curve SVG */}
        <EquityChart curve={port.curve} />

        {/* Signal Breakdown Table */}
        <div class="bt-subhead">Perbandingan Semua Aturan Sinyal (Tahan {horizon}, Net Fee 0,40%)</div>
        <div class="table-wrap bt-table-box">
          <table class="screener bt-table">
            <thead>
              <tr>
                <th class="left" style="width:36%">Aturan Sinyal</th>
                <th style="width:12%">Transaksi</th>
                <th style="width:13%">Win Rate</th>
                <th style="width:13%">Avg Net</th>
                <th class="col-med" style="width:13%">Median Net</th>
                <th style="width:13%">Profit Factor</th>
              </tr>
            </thead>
            <tbody>
              {sigOrder.map((k) => {
                const s = hData.signals[k];
                if (!s) return null;
                return (
                  <tr key={k} class="bt-row-static">
                    <td class="left" style="font-weight:600">{s.label}</td>
                    <td class="num">{s.tradeCount}</td>
                    <td class="num">{fmtPct1(s.winRatePct)}</td>
                    <td class={'num ' + (s.avgNetReturnPct >= 0 ? 'pos' : 'neg')} style="font-weight:700">{fmtPct(s.avgNetReturnPct)}</td>
                    <td class={'col-med num ' + (s.medianNetReturnPct >= 0 ? 'pos' : 'neg')}>{fmtPct(s.medianNetReturnPct)}</td>
                    <td class="num">{s.profitFactor.toFixed(2).replace('.', ',')}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Recent Closed Trades */}
        <div class="bt-subhead-row">
          <span class="bt-subhead" style="margin:0">Log Transaksi Terakhir — Akumulasi Kuat ({horizon})</span>
          {hData.recentTrades.length > 12 && (
            <button class="reset-btn" style="height:26px;font-size:11.5px" onClick={() => setShowAllTrades((v) => !v)}>
              {showAllTrades ? 'Ringkas (12)' : 'Lihat semua (' + hData.recentTrades.length + ')'}
            </button>
          )}
        </div>
        <div class="table-wrap bt-table-box">
          <table class="screener bt-table">
            <thead>
              <tr>
                <th class="left" style="width:22%">Emiten</th>
                <th class="left" style="width:30%">Masuk → Keluar</th>
                <th class="col-med" style="width:20%">Harga</th>
                <th class="col-med" style="width:12%">CMF20</th>
                <th style="width:16%">Net Return</th>
              </tr>
            </thead>
            <tbody>
              {tradesToShow.map((tr, i) => (
                <tr key={tr.ticker + tr.entryDate + i} class="bt-row-static">
                  <td class="left">
                    <div class="cell-ticker">{tr.ticker}</div>
                    <div class="cell-sub">{tr.sector}</div>
                  </td>
                  <td class="left num" style="font-size:12px">
                    {fmtShortDate(tr.entryDate)} → {fmtShortDate(tr.exitDate)}
                  </td>
                  <td class="col-med num" style="font-size:12px">
                    {fmtRp(tr.entryPrice)} → {fmtRp(tr.exitPrice)}
                  </td>
                  <td class="col-med num pos">+{tr.cmf20.toFixed(2).replace('.', ',')}</td>
                  <td class={'num ' + (tr.netReturnPct >= 0 ? 'pos' : 'neg')} style="font-weight:700">
                    {fmtPct(tr.netReturnPct)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* PART 2: Real Kronos-small Walk-Forward Validation */}
      <section class="bt-section" aria-label="Validasi Walk-Forward Model Kronos-small">
        <div class="bt-section-head">
          <div>
            <h3 class="section-title">2. Validasi Walk-Forward Model Kronos-small (Out-of-Sample)</h3>
            <div class="section-hint">
              Inferensi asli <code>{kwf.model}</code> di {kwf.cutoffCount} tanggal historis ({fmtDateId(kwf.cutoffDates[0])} – {fmtDateId(kwf.cutoffDates[kwf.cutoffDates.length - 1])}), total {kwf.totalPredictions} prediksi 5H ({kwf.mcPathsPerCutoff} jalur MC/saham).
            </div>
          </div>
        </div>

        <div class="kpi-grid">
          <div class="kpi-card kpi-static">
            <div class="kpi-label">Akurasi Arah (5H)</div>
            <div class={'kpi-val num ' + (kwf.directionalAccuracyPct >= 52 ? 'pos' : '')}>{fmtPct1(kwf.directionalAccuracyPct)}</div>
            <div class="kpi-sub">dari {kwf.totalPredictions} prediksi (koin = 50%)</div>
          </div>

          <div class="kpi-card kpi-static">
            <div class="kpi-label">Cakupan Pita p10–p90</div>
            <div class="kpi-val num">{fmtPct1(kwf.p10p90CoveragePct)}</div>
            <div class="kpi-sub">ideal ~80% (pita IDX cenderung sempit)</div>
          </div>

          <div class="kpi-card kpi-static">
            <div class="kpi-label">Spread Bullish vs Bearish</div>
            <div class={'kpi-val num ' + (kwf.bullishVsBearishSpreadPct >= 0 ? 'pos' : 'neg')}>{fmtPct(kwf.bullishVsBearishSpreadPct)}</div>
            <div class="kpi-sub">selisih aktual 5H sinyal naik vs turun</div>
          </div>

          <div class="kpi-card kpi-static">
            <div class="kpi-label">Rata-rata Error (MAE)</div>
            <div class="kpi-val num">{fmtPct1(kwf.maePct)}</div>
            <div class="kpi-sub num">Pred {fmtPct(kwf.meanPred5dPct)} vs Aktual {fmtPct(kwf.meanActual5dPct)}</div>
          </div>
        </div>

        <div class="bt-subhead">Hasil Aktual 5 Hari per Kategori Sinyal Kronos IDX (Out-of-Sample)</div>
        <div class="table-wrap bt-table-box">
          <table class="screener bt-table">
            <thead>
              <tr>
                <th class="left" style="width:32%">Sinyal Kronos IDX</th>
                <th style="width:10%">n</th>
                <th style="width:15%">Win Rate Net</th>
                <th class="col-med" style="width:14%">Avg Pred 5H</th>
                <th style="width:14%">Avg Aktual 5H</th>
                <th style="width:15%">Avg Net 5H</th>
              </tr>
            </thead>
            <tbody>
              {kwf.bySignal.map((b) => (
                <tr key={b.signalKey} class="bt-row-static">
                  <td class="left"><span class={'badge badge-' + b.signalKey}>{b.label}</span></td>
                  <td class="num">{b.count}</td>
                  <td class="num">{fmtPct1(b.winRateNetPct)}</td>
                  <td class={'col-med num ' + (b.avgPred5dPct >= 0 ? 'pos' : 'neg')}>{fmtPct(b.avgPred5dPct)}</td>
                  <td class={'num ' + (b.avgActual5dPct >= 0 ? 'pos' : 'neg')}>{fmtPct(b.avgActual5dPct)}</td>
                  <td class={'num ' + (b.avgNet5dPct >= 0 ? 'pos' : 'neg')} style="font-weight:700">{fmtPct(b.avgNet5dPct)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div class="bt-subhead">Akurasi per Tanggal Cut-off Historis (Bi-Weekly)</div>
        <div class="table-wrap bt-table-box">
          <table class="screener bt-table">
            <thead>
              <tr>
                <th class="left" style="width:24%">Tanggal Cut-off</th>
                <th style="width:10%">n</th>
                <th style="width:17%">Akurasi Arah</th>
                <th style="width:17%">Pita p10–p90</th>
                <th class="col-med" style="width:16%">Avg Pred 5H</th>
                <th style="width:16%">Avg Aktual 5H</th>
              </tr>
            </thead>
            <tbody>
              {kwf.snapshots.map((sn) => (
                <tr key={sn.cutoffDate} class="bt-row-static">
                  <td class="left num" style="font-weight:600">{fmtDateId(sn.cutoffDate)}</td>
                  <td class="num">{sn.stocks}</td>
                  <td class={'num ' + (sn.directionalAccuracyPct >= 50 ? 'pos' : 'neg')} style="font-weight:600">{fmtPct1(sn.directionalAccuracyPct)}</td>
                  <td class="num">{fmtPct1(sn.p10p90CoveragePct)}</td>
                  <td class={'col-med num ' + (sn.meanPred5dPct >= 0 ? 'pos' : 'neg')}>{fmtPct(sn.meanPred5dPct)}</td>
                  <td class={'num ' + (sn.meanActual5dPct >= 0 ? 'pos' : 'neg')}>{fmtPct(sn.meanActual5dPct)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Methodology & Caveats */}
      <section class="bt-caveats" aria-label="Metodologi dan catatan penting">
        <h3>Metodologi &amp; Catatan Jujur</h3>
        <p style="margin:0 0 8px">{bt.executionRule}</p>
        <ul>
          {bt.caveats.map((c, idx) => (
            <li key={idx}>{c}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}
