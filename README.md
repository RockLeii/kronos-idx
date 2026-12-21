# Kronos IDX — Screener Candlestick & Akumulasi LQ45

Static PWA screener for IDX LQ45 stocks combining real **NeoQuasar/Kronos-small** (24.7M-parameter financial candlestick foundation model, MIT license) 5-day Monte Carlo forecasts with deterministic accumulation/distribution (OBV, CMF20, Relative Volume) and classic candlestick pattern detection.

## Architecture
- `pipeline/run_screener.py` — Fetches daily OHLCV from Yahoo Finance (`.JK`) for all 45 official LQ45 constituents (BEI effective 18 Nov 2026 – 29 Jan 2027), runs `NeoQuasar/Kronos-small` + `NeoQuasar/Kronos-Tokenizer-base` on CPU (`pred_len=5`, `sample_count=10` raw Monte Carlo paths for p10/p50/p90 bands & % bullish paths), computes OBV/CMF/RelVol/candlestick patterns, and outputs `public/data/screener.json`.
- `src/` — Lightweight Vite + Preact static PWA deployed on Cloudflare Pages.

## Run Locally
```bash
# 1. Refresh screener.json with live Yahoo Finance + Kronos-small inference
python3 pipeline/run_screener.py

# 2. Build frontend
npm install
npm run build
```

## Disclaimer
Experimental AI candlestick screener for informational purposes only — **not financial advice (DYOR)**.
