import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { StockChart } from './Chart.jsx';
import { GuideModal } from './GuideModal.jsx';
import { BacktestView } from './BacktestView.jsx';
import { sanitizeScreener, mergeLive, isNum } from './sanitize.js';
import { ErrorBoundary } from './ErrorBoundary.jsx';

function fmtRp(n) {
  if (!isNum(n)) return '-';
  return 'Rp' + Math.round(n).toLocaleString('id-ID');
}

function fmtPct(n) {
  if (!isNum(n)) return '-';
  const sign = n > 0 ? '+' : '';
  return sign + n.toFixed(2).replace('.', ',') + '%';
}

function fmtCmf(n) {
  if (!isNum(n)) return '-';
  const sign = n > 0 ? '+' : '';
  return sign + n.toFixed(2).replace('.', ',');
}

function fmtDateId(iso) {
  if (typeof iso !== 'string' || !iso) return '-';
  const [y, m, d] = iso.split('-');
  const months = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  return parseInt(d, 10) + ' ' + months[parseInt(m, 10)] + ' ' + y;
}

const WORKER_BASE = 'https://kronos-refresh.iota-projects.workers.dev';

const SIGNAL_FILTERS = [
  { id: 'all', label: 'Semua' },
  { id: 'accumulation', label: 'Akumulasi' },
  { id: 'bullish', label: 'Bullish' },
  { id: 'bearish', label: 'Bearish' },
  { id: 'volume_spike', label: 'Volume Spike' }
];

export function App() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [query, setQuery] = useState('');
  const [sector, setSector] = useState('ALL');
  const [sigFilter, setSigFilter] = useState('all');
  const [sortCol, setSortCol] = useState('score');
  const [sortDir, setSortDir] = useState('desc');
  const [selected, setSelected] = useState(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [view, setView] = useState(() => (window.location.hash === '#backtest' ? 'backtest' : 'screener'));
  const [livePrices, setLivePrices] = useState(null);
  const [liveTimeWib, setLiveTimeWib] = useState(null);
  const [liveLoading, setLiveLoading] = useState(false);
  const [rescanState, setRescanState] = useState(null); // { tone: 'info'|'ok'|'err', text: string, busy: boolean }
  const pollTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    };
  }, []);

  const handleLivePrices = async () => {
    if (liveLoading) return;
    setLiveLoading(true);
    try {
      const r = await fetch(WORKER_BASE + '/api/live-prices');
      const j = await r.json();
      if (!r.ok || !j?.ok || !j.prices || typeof j.prices !== 'object' || Array.isArray(j.prices)) throw new Error(typeof j?.error === 'string' ? j.error : 'Gagal ambil harga live');
      setLivePrices(j.prices);
      const liveTime = j.fetchedTimeWib || j.fetchedAtWib;
      setLiveTimeWib(typeof liveTime === 'string' ? liveTime : 'Live');
    } catch (e) {
      setRescanState({ tone: 'err', text: 'Harga live gagal dimuat: ' + e.message, busy: false });
    } finally {
      setLiveLoading(false);
    }
  };

  const handleRescan = async () => {
    if (rescanState?.busy) return;
    const prevStamp = data?.generatedAtWib || '';
    const prevIso = data?.generatedAtIso || '';

    setRescanState({ tone: 'info', text: 'Memicu scan ulang Kronos AI...', busy: true });
    try {
      const r = await fetch(WORKER_BASE + '/api/rescan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trigger: 'ui' })
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) {
        setRescanState({
          tone: 'err',
          text: typeof j?.message === 'string' ? j.message : 'Gagal memicu scan ulang (HTTP ' + r.status + ')',
          busy: false
        });
        return;
      }
      setRescanState({ tone: 'info', text: 'Menghitung ulang Kronos AI (~1–2 mnt)...', busy: true });
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
      let attempts = 0;
      let inFlight = false;
      const timer = setInterval(async () => {
        if (pollTimerRef.current !== timer) return;
        attempts += 1;
        if (attempts > 12) {
          clearInterval(timer);
          pollTimerRef.current = null;
          setRescanState({ tone: 'info', text: 'Scan masih berjalan di latar. Muat ulang sebentar lagi.', busy: false });
          return;
        }
        if (!inFlight) {
          inFlight = true;
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 10000);
          try {
            const pr = await fetch('/data/screener.json?t=' + Date.now(), { cache: 'no-store', signal: controller.signal });
            if (pr.ok) {
              const fresh = sanitizeScreener(await pr.json());
              if (pollTimerRef.current !== timer) return;
              const changed = prevIso ? fresh.generatedAtIso !== prevIso : fresh.generatedAtWib !== prevStamp;
              if (fresh.generatedAtWib && changed) {
                clearInterval(timer);
                pollTimerRef.current = null;
                setData(fresh);
                setLivePrices(null);
                setLiveTimeWib(null);
                setRescanState({ tone: 'ok', text: 'Data AI diperbarui (' + fresh.generatedAtWib + ')', busy: false });
                return;
              }
            }
          } catch {} finally {
            clearTimeout(timeout);
            inFlight = false;
          }
        }
        if (attempts >= 12 && pollTimerRef.current === timer) {
          clearInterval(timer);
          pollTimerRef.current = null;
          setRescanState({ tone: 'info', text: 'Scan masih berjalan di latar. Muat ulang sebentar lagi.', busy: false });
        }
      }, 15000);
      pollTimerRef.current = timer;
    } catch {
      setRescanState({ tone: 'err', text: 'Koneksi ke server refresh gagal. Coba lagi sebentar.', busy: false });
    }
  };

  useEffect(() => {
    fetch('/data/screener.json', { cache: 'no-cache' })
      .then((r) => {
        if (!r.ok) throw new Error('Gagal memuat data screener (HTTP ' + r.status + ')');
        return r.json();
      })
      .then((json) => setData(sanitizeScreener(json)))
      .catch((err) => setError(err.message));
  }, []);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') { setSelected(null); setGuideOpen(false); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const mergedStocks = useMemo(() => {
    if (!data?.stocks) return [];
    if (!livePrices) return data.stocks;
    return data.stocks.map((s) => mergeLive(s, livePrices));
  }, [data, livePrices]);

  const activeSelected = useMemo(() => {
    if (!selected) return null;
    return mergedStocks.find((s) => s.ticker === selected.ticker) || selected;
  }, [selected, mergedStocks]);

  const sectors = useMemo(() => {
    return Array.from(new Set(mergedStocks.map((s) => s.sector))).sort();
  }, [mergedStocks]);

  const topPicks = useMemo(() => {
    return mergedStocks.slice(0, 3);
  }, [mergedStocks]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = mergedStocks.filter((s) => {
      if (q && !s.ticker.toLowerCase().includes(q) && !s.name.toLowerCase().includes(q)) {
        return false;
      }
      if (sector !== 'ALL' && s.sector !== sector) {
        return false;
      }
      if (sigFilter === 'accumulation') {
        return s.signalKey === 'acc_bullish' || s.signalKey === 'accumulation';
      }
      if (sigFilter === 'bullish') {
        return s.signalKey === 'acc_bullish' || s.signalKey === 'bullish';
      }
      if (sigFilter === 'bearish') {
        return s.signalKey === 'bearish';
      }
      if (sigFilter === 'volume_spike') {
        return s.volumeSpike;
      }
      return true;
    });

    const getVal = (s) => {
      switch (sortCol) {
        case 'ticker': return s.ticker;
        case 'lastClose': return s.lastClose;
        case 'ret1dPct': return s.ret1dPct;
        case 'kronos5d': return s.kronos.expectedReturn5dPct;
        case 'bullPaths': return s.kronos.bullishPathsPct;
        case 'cmf20': return s.cmf20;
        case 'obv': return s.obvSlope10d;
        case 'relVol': return s.relVol;
        case 'score':
        default: return s.score;
      }
    };

    return list.slice().sort((a, b) => {
      const va = getVal(a);
      const vb = getVal(b);
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      if (typeof va === 'string') {
        return sortDir === 'asc' ? va.localeCompare(vb) : vb.localeCompare(va);
      }
      return sortDir === 'asc' ? va - vb : vb - va;
    });
  }, [mergedStocks, query, sector, sigFilter, sortCol, sortDir]);

  const toggleSort = (col) => {
    if (sortCol === col) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortCol(col);
      setSortDir(col === 'ticker' ? 'asc' : 'desc');
    }
  };

  const sortArrow = (col) => {
    if (sortCol !== col) return '';
    return sortDir === 'desc' ? ' ↓' : ' ↑';
  };

  const resetFilters = () => {
    setQuery('');
    setSector('ALL');
    setSigFilter('all');
  };

  if (error) {
    return (
      <div class="main">
        <div class="empty-state" style="background:#fff;border:1px solid #e5e7eb;border-radius:8px;margin-top:24px">
          <p style="font-weight:600;color:#b91c1c">{error}</p>
          <p>Coba muat ulang halaman beberapa saat lagi.</p>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div class="main">
        <div class="empty-state" style="margin-top:32px">Memuat data screener LQ45...</div>
      </div>
    );
  }

  const sum = data.summary || {};

  return (
    <>
      <header class="topbar">
        <div class="topbar-inner">
          <div class="topbar-row-main">
            <div class="brand">
              <h1>Kronos IDX</h1>
              <span class="brand-sub">Screener Candlestick &amp; Akumulasi LQ45</span>
            </div>
            <div class="topbar-actions">
              <div class="view-tabs" role="tablist" aria-label="Pilih tampilan">
                <button
                  role="tab"
                  aria-selected={view === 'screener'}
                  class={'view-tab' + (view === 'screener' ? ' active' : '')}
                  onClick={() => { setView('screener'); history.replaceState(null, '', '#'); }}
                >
                  Screener
                </button>
                <button
                  role="tab"
                  aria-selected={view === 'backtest'}
                  class={'view-tab' + (view === 'backtest' ? ' active' : '')}
                  onClick={() => { setView('backtest'); history.replaceState(null, '', '#backtest'); }}
                >
                  Backtest
                </button>
              </div>
              <button class="guide-btn" onClick={() => setGuideOpen(true)} aria-label="Buka panduan penggunaan">
                <span class="guide-btn-icon" aria-hidden="true">?</span>
                <span>Panduan</span>
              </button>
            </div>
          </div>
          <div class="topbar-meta-row">
            <div class="meta-line num">
              <span>Data: {fmtDateId(data.marketDate)}</span>
              <span class="meta-dot">·</span>
              <span>AI: {data.generatedAtWib}</span>
              {liveTimeWib && (
                <span class="live-pill" title="Harga intraday terbaru dari Yahoo Finance">
                  <span class="live-dot" aria-hidden="true" />
                  Live {liveTimeWib}
                </span>
              )}
            </div>
            <div class="refresh-actions">
              <button
                class="refresh-btn"
                onClick={handleLivePrices}
                disabled={liveLoading}
                title="Ambil harga & perubahan % terbaru (~1 detik)"
              >
                {liveLoading ? 'Memuat...' : '↻ Harga Live'}
              </button>
              <button
                class="refresh-btn refresh-btn-ai"
                onClick={handleRescan}
                disabled={!!rescanState?.busy}
                title="Hitung ulang prediksi Kronos AI & indikator (~1–2 menit)"
              >
                {rescanState?.busy ? 'Scanning...' : '↻ Scan AI'}
              </button>
            </div>
          </div>
          {rescanState && (
            <div class={'rescan-banner rescan-' + rescanState.tone} role="status">
              <span>{rescanState.text}</span>
              {!rescanState.busy && (
                <button class="rescan-dismiss" onClick={() => setRescanState(null)} aria-label="Tutup status">×</button>
              )}
            </div>
          )}
        </div>
      </header>

      <main class="main">
        {view === 'backtest' ? (
          <ErrorBoundary label="Backtest gagal ditampilkan." resetKey={view}><BacktestView /></ErrorBoundary>
        ) : (
        <>
        {/* Answer-first KPI strip */}
        <section class="kpi-grid" aria-label="Ringkasan pasar LQ45">
          <button class="kpi-card" onClick={() => setSigFilter('accumulation')}>
            <div class="kpi-label">Akumulasi</div>
            <div class="kpi-val num" style="color:var(--acc)">{sum.accumulationCount ?? 0}</div>
            <div class="kpi-sub">{sum.accBullishCount ?? 0} Akumulasi + Bullish</div>
          </button>

          <button class="kpi-card" onClick={() => setSigFilter('bullish')}>
            <div class="kpi-label">Kronos Bullish</div>
            <div class="kpi-val num pos">{sum.bullishCount ?? 0}</div>
            <div class="kpi-sub">dari {sum.succeeded ?? 0} emiten LQ45</div>
          </button>

          <button class="kpi-card" onClick={() => setSigFilter('bearish')}>
            <div class="kpi-label">Distribusi / Bearish</div>
            <div class="kpi-val num neg">{sum.bearishCount ?? 0}</div>
            <div class="kpi-sub">{sum.neutralCount ?? 0} netral / campuran</div>
          </button>

          <button
            class="kpi-card"
            onClick={() => {
              const found = data.stocks.find((s) => s.ticker === sum.topKronosPick?.ticker);
              if (found) setSelected(found);
            }}
          >
            <div class="kpi-label">Tertinggi Kronos 5H</div>
            <div class="kpi-val num pos">
              {sum.topKronosPick ? sum.topKronosPick.ticker + ' ' + fmtPct(sum.topKronosPick.expectedReturn5dPct) : '-'}
            </div>
            <div class="kpi-sub">Klik buat liat chart &amp; sinyal</div>
          </button>
        </section>

        {/* Top 3 Conviction Picks */}
        <section aria-label="Sinyal terkuat hari ini">
          <div class="section-head">
            <h2 class="section-title">Sinyal Terkuat Hari Ini</h2>
            <span class="section-hint">Klik kartu untuk chart &amp; rentang p10–p90</span>
          </div>
          <div class="picks-grid">
            {topPicks.map((s) => (
              <ErrorBoundary key={s.ticker} label={s.ticker}>
              <button key={s.ticker} class="pick-card" onClick={() => setSelected(s)}>
                <div class="pick-top">
                  <span class="pick-ticker">{s.ticker}</span>
                  <span class={'badge badge-' + s.signalKey}>{s.signal}</span>
                </div>
                <div class="pick-name">{s.name} · {s.sector}</div>
                <div class="pick-metrics num">
                  <span class="pick-price">{fmtRp(s.lastClose)}</span>
                  <span class={'pick-k5d ' + (s.kronos.expectedReturn5dPct >= 0 ? 'pos' : 'neg')}>
                    5H {fmtPct(s.kronos.expectedReturn5dPct)} ({isNum(s.kronos.bullishPathsPct) ? Math.round(s.kronos.bullishPathsPct) + '%' : '-'} naik)
                  </span>
                </div>
                <div class="pick-reasons">{s.reasons.join(' · ')}</div>
              </button>
              </ErrorBoundary>
            ))}
          </div>
        </section>

        {/* Filter & Search Toolbar */}
        <section aria-label="Daftar screener LQ45">
          <div class="toolbar">
            <div class="toolbar-row">
              <input
                type="search"
                class="search-input"
                placeholder="Cari kode atau nama emiten (mis. BBCA, Astra)..."
                value={query}
                onInput={(e) => setQuery(e.currentTarget.value)}
                aria-label="Cari saham"
              />
              <select
                class="sector-select"
                value={sector}
                onChange={(e) => setSector(e.currentTarget.value)}
                aria-label="Filter sektor"
              >
                <option value="ALL">Semua Sektor</option>
                {sectors.map((sec) => (
                  <option key={sec} value={sec}>{sec}</option>
                ))}
              </select>
            </div>
            <div class="filter-tabs" role="tablist" aria-label="Filter sinyal">
              {SIGNAL_FILTERS.map((f) => (
                <button
                  key={f.id}
                  role="tab"
                  aria-selected={sigFilter === f.id}
                  class={'filter-btn' + (sigFilter === f.id ? ' active' : '')}
                  onClick={() => setSigFilter(f.id)}
                >
                  {f.label}
                  {f.id === 'all' ? ' (' + data.stocks.length + ')' : ''}
                  {f.id === 'volume_spike' ? ' (' + (sum.volumeSpikeCount ?? 0) + ')' : ''}
                </button>
              ))}
            </div>
          </div>

          {/* Dense Screener Table */}
          <div class="table-wrap">
            {filtered.length === 0 ? (
              <div class="empty-state">
                <p>
                  {sigFilter === 'volume_spike'
                    ? 'Belum ada saham LQ45 dengan volume >= 1,5x rata-rata 20 hari di sesi ini (volume intraday biasanya baru penuh setelah penutupan 16:15 WIB).'
                    : 'Tidak ada saham yang cocok dengan filter atau pencarian lo.'}
                </p>
                <button class="reset-btn" onClick={resetFilters}>Reset filter</button>
              </div>
            ) : (
              <table class="screener">
                <thead>
                  <tr>
                    <th class="left" style="width:24%" onClick={() => toggleSort('ticker')}>Emiten{sortArrow('ticker')}</th>
                    <th style="width:12%" onClick={() => toggleSort('lastClose')}>Harga{sortArrow('lastClose')}</th>
                    <th class="col-1d" style="width:9%" onClick={() => toggleSort('ret1dPct')}>1H{sortArrow('ret1dPct')}</th>
                    <th style="width:13%" onClick={() => toggleSort('kronos5d')}>Kronos 5H{sortArrow('kronos5d')}</th>
                    <th class="col-paths" style="width:10%" onClick={() => toggleSort('bullPaths')}>Jalur Naik{sortArrow('bullPaths')}</th>
                    <th class="col-cmf" style="width:9%" onClick={() => toggleSort('cmf20')}>CMF20{sortArrow('cmf20')}</th>
                    <th class="col-obv" style="width:8%" onClick={() => toggleSort('obv')}>OBV{sortArrow('obv')}</th>
                    <th class="col-relvol" style="width:8%" onClick={() => toggleSort('relVol')}>Rel Vol{sortArrow('relVol')}</th>
                    <th style="width:17%" onClick={() => toggleSort('score')}>Sinyal{sortArrow('score')}</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((s) => (
                    <ErrorBoundary key={s.ticker} row label={s.ticker}>
                    <tr key={s.ticker} onClick={() => setSelected(s)}>
                      <td class="left">
                        <div class="cell-ticker">
                          <span>{s.ticker}</span>
                          {s.candlePattern && <span class="pattern-tag">{s.candlePattern}</span>}
                        </div>
                        <div class="cell-sub">{s.name}</div>
                      </td>
                      <td class="num">
                        <div style="font-weight:600">{fmtRp(s.lastClose)}</div>
                        <div class="cell-sub">{s.sector}</div>
                      </td>
                      <td class={'col-1d num ' + (s.ret1dPct >= 0 ? 'pos' : 'neg')}>
                        {fmtPct(s.ret1dPct)}
                      </td>
                      <td class={'num ' + (s.kronos.expectedReturn5dPct >= 0 ? 'pos' : 'neg')} style="font-weight:700">
                        {fmtPct(s.kronos.expectedReturn5dPct)}
                      </td>
                      <td class="col-paths num">
                        {isNum(s.kronos.bullishPathsPct) ? Math.round(s.kronos.bullishPathsPct) + '%' : '-'}
                      </td>
                      <td class={'col-cmf num ' + (s.cmf20 > 0.04 ? 'pos' : s.cmf20 < -0.04 ? 'neg' : 'muted')}>
                        {fmtCmf(s.cmf20)}
                      </td>
                      <td class={'col-obv ' + (s.obvTrend === 'Naik' ? 'pos' : s.obvTrend === 'Turun' ? 'neg' : 'muted')}>
                        {s.obvDivergence || s.obvTrend}
                      </td>
                      <td class="col-relvol num">
                        {isNum(s.relVol) ? s.relVol.toFixed(2).replace('.', ',') + 'x' : '-'}
                      </td>
                      <td>
                        <span class={'badge badge-' + s.signalKey}>{s.signal}</span>
                      </td>
                    </tr>
                    </ErrorBoundary>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>

        </>
        )}

        <footer class="footer">
          <div>
            <strong>Disclaimer:</strong> Bukan ajakan beli atau jual (DYOR). Prediksi berasal dari model open-source Kronos (<code>{data.model}</code>) dan data harga harian Yahoo Finance.
          </div>
          <div>
            Konstituen: {data.universe} · Dihitung pada {data.generatedAtWib} ({data.runtimeSeconds} detik di CPU).
          </div>
        </footer>
      </main>

      {/* Detail Drawer */}
      {activeSelected && (
        <div
          class="drawer-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelected(null);
          }}
        >
          <aside class="drawer" role="dialog" aria-modal="true" aria-label={'Detail ' + activeSelected.ticker}>
            <div class="drawer-header">
              <div>
                <div class="drawer-title-row">
                  <h2 class="drawer-ticker">{activeSelected.ticker}</h2>
                  <span class={'badge badge-' + activeSelected.signalKey}>{activeSelected.signal}</span>
                  {activeSelected.candlePattern && <span class="pattern-tag">{activeSelected.candlePattern}</span>}
                </div>
                <div class="muted" style="font-size:12.5px;margin-top:2px">
                  {activeSelected.name} · {activeSelected.sector}
                </div>
              </div>
              <button class="drawer-close" onClick={() => setSelected(null)} aria-label="Tutup detail">×</button>
            </div>

            <div class="drawer-price-bar num">
              <span class="drawer-price">{fmtRp(activeSelected.lastClose)}</span>
              <span class={activeSelected.ret1dPct >= 0 ? 'pos' : 'neg'} style="font-weight:600">
                1H {fmtPct(activeSelected.ret1dPct)}
              </span>
              <span class="muted">5H {fmtPct(activeSelected.ret5dPct)}</span>
              <span class="muted">20H {fmtPct(activeSelected.ret20dPct)}</span>
            </div>

            <ErrorBoundary key={activeSelected.ticker} label="Detail saham ini gagal ditampilkan.">
            <StockChart stock={activeSelected} />

            <div class="detail-grid">
              <div class="detail-card">
                <h3>Prediksi Kronos (5 Hari Bursa)</h3>
                <div class="kv-row">
                  <span class="muted">Target Median (p50)</span>
                  <strong class={'num ' + (activeSelected.kronos.expectedReturn5dPct >= 0 ? 'pos' : 'neg')}>
                    {fmtRp(activeSelected.kronos.p50Close5d)} ({fmtPct(activeSelected.kronos.expectedReturn5dPct)})
                  </strong>
                </div>
                <div class="kv-row">
                  <span class="muted">Rentang p10 – p90</span>
                  <span class="num">{fmtRp(activeSelected.kronos.p10Close5d)} – {fmtRp(activeSelected.kronos.p90Close5d)}</span>
                </div>
                <div class="kv-row">
                  <span class="muted">Jalur Bullish</span>
                  <strong class="num">{isNum(activeSelected.kronos.bullishPathsPct) ? Math.round(activeSelected.kronos.bullishPathsPct) + '%' + (isNum(data.sampleCount) ? ' dari ' + data.sampleCount + ' simulasi' : '') : '-'}</strong>
                </div>
                <div class="kv-row">
                  <span class="muted">Model</span>
                  <span style="font-size:11.5px">{data.model}</span>
                </div>
              </div>

              <div class="detail-card">
                <h3>Akumulasi &amp; Candlestick</h3>
                <div class="kv-row">
                  <span class="muted">CMF (20 hari)</span>
                  <strong class={'num ' + (activeSelected.cmf20 > 0.04 ? 'pos' : activeSelected.cmf20 < -0.04 ? 'neg' : '')}>
                    {fmtCmf(activeSelected.cmf20)}
                  </strong>
                </div>
                <div class="kv-row">
                  <span class="muted">Tren OBV (10H)</span>
                  <span class={activeSelected.obvTrend === 'Naik' ? 'pos' : activeSelected.obvTrend === 'Turun' ? 'neg' : ''}>
                    {activeSelected.obvTrend}{activeSelected.obvDivergence ? ' (' + activeSelected.obvDivergence + ')' : ''}
                  </span>
                </div>
                <div class="kv-row">
                  <span class="muted">Relative Volume</span>
                  <span class="num">{isNum(activeSelected.relVol) ? activeSelected.relVol.toFixed(2).replace('.', ',') + 'x rata-rata 20H' : '-'}</span>
                </div>
                <div class="kv-row">
                  <span class="muted">Pola Candlestick</span>
                  <span>{activeSelected.candlePattern || 'Tidak ada pola klasik'}</span>
                </div>
              </div>
            </div>

            <div class="reasons-box">
              <h3>Kenapa Sinyal Ini Muncul</h3>
              <ul class="reasons-list">
                {activeSelected.reasons.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
              <div class="muted" style="font-size:11.5px;margin-top:8px">
                Tanggal data terakhir: {fmtDateId(activeSelected.lastDate)} · Update screener: {data.generatedAtWib}
              </div>
            </div>
            </ErrorBoundary>
          </aside>
        </div>
      )}
      {guideOpen && <ErrorBoundary label="Panduan gagal ditampilkan."><GuideModal onClose={() => setGuideOpen(false)} /></ErrorBoundary>}
    </>
  );
}
