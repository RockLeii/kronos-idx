import { useState } from 'preact/hooks';
import { validHistory, isNum } from './sanitize.js';

function fmtRp(n) {
  if (!isNum(n)) return '-';
  return 'Rp' + Math.round(n).toLocaleString('id-ID');
}

function fmtShortDate(iso) {
  if (typeof iso !== 'string' || !iso) return '';
  const [, m, d] = iso.split('-');
  const months = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  return parseInt(d, 10) + ' ' + months[parseInt(m, 10)];
}

function fmtVol(v) {
  if (v >= 1e9) return (v / 1e9).toFixed(1) + 'M';
  if (v >= 1e6) return (v / 1e6).toFixed(1) + 'Jt';
  if (v >= 1e3) return (v / 1e3).toFixed(0) + 'Rb';
  return String(v);
}

export function StockChart({ stock }) {
  const [hoverIdx, setHoverIdx] = useState(null);

  const hist = (Array.isArray(stock?.history) ? stock.history : []).slice(-45).filter(validHistory);
  const fc = (Array.isArray(stock?.kronos?.forecast) ? stock.kronos.forecast : []).slice(0, 10)
    .filter((f) => f && isNum(f.p10) && isNum(f.p50) && isNum(f.p90) && f.p10 > 0 && f.p10 <= f.p50 && f.p50 <= f.p90);
  const totalBars = hist.length + fc.length;

  if (hist.length === 0) {
    return <div class="empty-state">Data chart tidak tersedia.</div>;
  }

  const W = 620;
  const H = 270;
  const padL = 8;
  const padR = 58;
  const padT = 14;
  const priceH = 176;
  const volTop = padT + priceH + 10;
  const volH = 42;
  const plotW = W - padL - padR;

  const allPrices = [];
  for (const b of hist) {
    allPrices.push(b.high, b.low);
  }
  for (const f of fc) {
    allPrices.push(f.p10, f.p90, f.p50);
  }
  const minP = Math.min(...allPrices);
  const maxP = Math.max(...allPrices);
  const spanP = Math.max(maxP - minP, minP * 0.02, 1);
  const yMin = minP - spanP * 0.06;
  const yMax = maxP + spanP * 0.06;

  const maxVol = Math.max(1, ...hist.map((b) => b.volume || 0));

  const xAt = (i) => padL + ((i + 0.5) / totalBars) * plotW;
  const yPrice = (p) => padT + ((yMax - p) / (yMax - yMin)) * priceH;
  const yVol = (v) => volTop + volH - (v / maxVol) * volH;
  const candleW = Math.max(3, Math.min(9, (plotW / totalBars) * 0.62));

  // Build Kronos p10-p90 shaded polygon anchored at last historical close
  const lastHistIdx = hist.length - 1;
  const lastHistClose = hist[lastHistIdx].close;

  const upperPts = [[xAt(lastHistIdx), yPrice(lastHistClose)]];
  const lowerPts = [[xAt(lastHistIdx), yPrice(lastHistClose)]];
  const medianPts = [[xAt(lastHistIdx), yPrice(lastHistClose)]];

  fc.forEach((f, idx) => {
    const x = xAt(hist.length + idx);
    upperPts.push([x, yPrice(f.p90)]);
    lowerPts.push([x, yPrice(f.p10)]);
    medianPts.push([x, yPrice(f.p50)]);
  });

  const bandPolygon = [
    ...upperPts,
    ...lowerPts.slice().reverse()
  ].map(([x, y]) => x.toFixed(1) + ',' + y.toFixed(1)).join(' ');

  const medianLine = medianPts.map(([x, y]) => x.toFixed(1) + ',' + y.toFixed(1)).join(' ');

  // Horizontal grid lines (4 ticks)
  const yTicks = [0, 0.33, 0.66, 1].map((t) => yMin + (yMax - yMin) * t);

  // X-axis date ticks
  const xTickIndices = [0, Math.floor(hist.length / 2), lastHistIdx, totalBars - 1]
    .filter((v, idx, arr) => v >= 0 && v < totalBars && arr.indexOf(v) === idx);

  const dateAt = (i) => (i < hist.length ? hist[i].date : fc[i - hist.length]?.date);

  const activeInfo = hoverIdx != null
    ? (hoverIdx < hist.length
        ? { type: 'hist', ...hist[hoverIdx] }
        : { type: 'fc', ...fc[hoverIdx - hist.length] })
    : null;

  const sepX = xAt(lastHistIdx) + (plotW / totalBars) * 0.5;

  return (
    <div class="chart-box">
      <div class="chart-head">
        <div class="chart-legend">
          <span class="legend-item"><span class="swatch" style="background:#059669" />Naik</span>
          <span class="legend-item"><span class="swatch" style="background:#dc2626" />Turun</span>
          <span class="legend-item"><span class="swatch" style="background:#1d4ed8" />Kronos p50</span>
          <span class="legend-item"><span class="swatch" style="background:rgba(29,78,216,0.22)" />Rentang p10–p90</span>
        </div>
        <div class="num" style="min-height:17px">
          {activeInfo ? (
            activeInfo.type === 'hist' ? (
              <span>
                {fmtShortDate(activeInfo.date)} · O:{Math.round(activeInfo.open)} H:{Math.round(activeInfo.high)} L:{Math.round(activeInfo.low)} C:{Math.round(activeInfo.close)} · Vol {fmtVol(activeInfo.volume)}
              </span>
            ) : (
              <span style="color:#1d4ed8;font-weight:600">
                Prediksi {fmtShortDate(activeInfo.date)} · p10:{fmtRp(activeInfo.p10)} · p50:{fmtRp(activeInfo.p50)} · p90:{fmtRp(activeInfo.p90)}
              </span>
            )
          ) : (
            <span class="muted">45 hari terakhir + prediksi 5 hari Kronos</span>
          )}
        </div>
      </div>

      <svg
        viewBox={'0 0 ' + W + ' ' + H}
        style="width:100%;height:auto;display:block;touch-action:pan-y"
        onMouseLeave={() => setHoverIdx(null)}
        aria-label={'Chart candlestick dan prediksi Kronos untuk ' + stock.ticker}
      >
        {/* Price gridlines */}
        {yTicks.map((val, idx) => {
          const y = yPrice(val);
          return (
            <g key={idx}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="#eef0f3" stroke-width="1" />
              <text x={W - padR + 5} y={y + 3.5} font-size="10" fill="#6b7280" class="num">
                {Math.round(val).toLocaleString('id-ID')}
              </text>
            </g>
          );
        })}

        {/* Forecast background tint */}
        <rect
          x={sepX}
          y={padT}
          width={Math.max(0, W - padR - sepX)}
          height={priceH}
          fill="#eff6ff"
          fill-opacity="0.45"
        />

        {/* Separator line */}
        <line x1={sepX} y1={padT} x2={sepX} y2={volTop + volH} stroke="#93c5fd" stroke-width="1" stroke-dasharray="3,3" />

        {/* Historical candles & volume */}
        {hist.map((b, i) => {
          const x = xAt(i);
          const up = b.close >= b.open;
          const color = up ? '#059669' : '#dc2626';
          const bodyTop = yPrice(Math.max(b.open, b.close));
          const bodyBot = yPrice(Math.min(b.open, b.close));
          const bodyH = Math.max(1.5, bodyBot - bodyTop);
          const vy = yVol(b.volume || 0);
          return (
            <g key={b.date}>
              <line x1={x} y1={yPrice(b.high)} x2={x} y2={yPrice(b.low)} stroke={color} stroke-width="1.2" />
              <rect x={x - candleW / 2} y={bodyTop} width={candleW} height={bodyH} fill={color} rx="0.5" />
              <rect
                x={x - candleW / 2}
                y={vy}
                width={candleW}
                height={Math.max(1, volTop + volH - vy)}
                fill={color}
                fill-opacity="0.28"
              />
            </g>
          );
        })}

        {/* Kronos p10-p90 shaded band */}
        {fc.length > 0 && (
          <polygon points={bandPolygon} fill="#1d4ed8" fill-opacity="0.16" />
        )}

        {/* Kronos p50 median line & dots */}
        {fc.length > 0 && (
          <g>
            <polyline points={medianLine} fill="none" stroke="#1d4ed8" stroke-width="2" stroke-linejoin="round" />
            {fc.map((f, idx) => (
              <circle
                key={f.date}
                cx={xAt(hist.length + idx)}
                cy={yPrice(f.p50)}
                r="2.8"
                fill="#1d4ed8"
              />
            ))}
          </g>
        )}

        {/* Hover vertical guide */}
        {hoverIdx != null && (
          <line
            x1={xAt(hoverIdx)}
            y1={padT}
            x2={xAt(hoverIdx)}
            y2={volTop + volH}
            stroke="#374151"
            stroke-width="1"
            stroke-dasharray="2,2"
          />
        )}

        {/* Interactive hit zones */}
        {Array.from({ length: totalBars }).map((_, i) => {
          const step = plotW / totalBars;
          return (
            <rect
              key={i}
              x={padL + i * step}
              y={padT}
              width={step}
              height={volTop + volH - padT}
              fill="transparent"
              onMouseEnter={() => setHoverIdx(i)}
              onClick={() => setHoverIdx(i)}
            />
          );
        })}

        {/* X-axis labels */}
        {xTickIndices.map((i) => (
          <text
            key={i}
            x={xAt(i)}
            y={H - 6}
            text-anchor={i === 0 ? 'start' : i === totalBars - 1 ? 'end' : 'middle'}
            font-size="10"
            fill={i >= hist.length ? '#1d4ed8' : '#6b7280'}
          >
            {fmtShortDate(dateAt(i))}
          </text>
        ))}
      </svg>
      <div class="chart-note">
        Garis biru = prediksi tengah (<strong>p50</strong>) 5 hari bursa ke depan · Area biru muda = rentang <strong>p10–p90</strong> dari 10 simulasi (makin sempit makin konsisten).
      </div>
    </div>
  );
}
