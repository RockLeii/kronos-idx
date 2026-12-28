#!/usr/bin/env python3
"""
IDX Kronos Signal Backtest & Walk-Forward Validation Pipeline
Produces public/data/backtest.json with:
  1. 2-Year Walk-Forward Rule Backtest (45 LQ45 stocks vs ^JKSE IHSG, 5H/10H/20H, 0.40% round-trip fee, next-day open entry).
  2. Real Out-of-Sample Walk-Forward Validation of NeoQuasar/Kronos-small across 8 historical bi-weekly cutoffs (~360 forecasts).
Strictly no lookahead bias.
"""

import datetime
import json
import math
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import torch

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
sys.path.insert(0, str(SCRIPT_DIR))

from kronos_model import Kronos, KronosTokenizer
from lq45 import LQ45_EFFECTIVE_NOTE, LQ45_STOCKS
from run_screener import (
    MODEL_ID,
    TOKENIZER_ID,
    classify_signal,
    compute_indicators,
    next_trading_dates,
    predict_kronos_mc,
)

WIB = ZoneInfo("Asia/Jakarta")
FEE_ROUNDTRIP_PCT = 0.40  # ~0.15% buy + ~0.25% sell on IDX
HORIZONS = [5, 10, 20]
KRONOS_CUTOFF_COUNT = 8
KRONOS_STEP_DAYS = 10  # bi-weekly (10 trading days)
KRONOS_MC_PATHS = 6    # 6 Monte Carlo paths per stock per cutoff (~360 total out-of-sample forecasts)
WARMUP_BARS = 25
MAX_CONCURRENT_SLOTS = 10

BULLISH_PATTERNS = {"Bullish Engulfing", "Hammer", "Morning Star", "Marubozu Bullish"}


def fetch_yahoo_2y(symbol: str, retries: int = 3) -> pd.DataFrame | None:
    enc_sym = urllib.parse.quote(symbol, safe="") if hasattr(urllib, "parse") else symbol.replace("^", "%5E")
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{enc_sym}?range=2y&interval=1d"
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "Accept": "application/json",
    }
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=20) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            result = data.get("chart", {}).get("result")
            if not result:
                return None
            r = result[0]
            ts_list = r.get("timestamp") or []
            q = (r.get("indicators", {}).get("quote") or [{}])[0]
            opens = q.get("open") or []
            highs = q.get("high") or []
            lows = q.get("low") or []
            closes = q.get("close") or []
            vols = q.get("volume") or []

            rows = []
            for i, ts in enumerate(ts_list):
                if i >= len(closes):
                    break
                o, h, l, c = opens[i], highs[i], lows[i], closes[i]
                v = vols[i] if i < len(vols) else 0
                if o is None or h is None or l is None or c is None:
                    continue
                if c <= 0 or o <= 0 or h <= 0 or l <= 0:
                    continue
                if any(math.isnan(x) for x in (o, h, l, c)):
                    continue
                v_clean = float(v) if (v is not None and not math.isnan(v) and v >= 0) else 0.0
                dt_wib = datetime.datetime.fromtimestamp(ts, tz=WIB)
                date_str = dt_wib.strftime("%Y-%m-%d")
                rows.append({
                    "date": date_str,
                    "open": float(o),
                    "high": float(h),
                    "low": float(l),
                    "close": float(c),
                    "volume": v_clean,
                })
            if not rows:
                return None
            df = pd.DataFrame(rows)
            df = df.drop_duplicates(subset=["date"], keep="last").sort_values("date").reset_index(drop=True)
            return df
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504) and attempt < retries - 1:
                time.sleep(1.5 * (attempt + 1))
                continue
            print(f"  [WARN] {symbol} HTTP {e.code}", flush=True)
            return None
        except Exception as e:
            if attempt < retries - 1:
                time.sleep(1.0 * (attempt + 1))
                continue
            print(f"  [WARN] {symbol} error: {e}", flush=True)
            return None
    return None


def compute_fast_rule_series(df: pd.DataFrame) -> list[dict]:
    """
    Vectorized-friendly day-by-day indicator pass with strict no-lookahead.
    Returns list of dicts aligned to df index (None for warmup rows).
    """
    n = len(df)
    closes = df["close"].values.astype(np.float64)
    opens = df["open"].values.astype(np.float64)
    highs = df["high"].values.astype(np.float64)
    lows = df["low"].values.astype(np.float64)
    vols = df["volume"].values.astype(np.float64)

    # Cumulative OBV
    obv = np.zeros(n, dtype=np.float64)
    for i in range(1, n):
        if closes[i] > closes[i - 1]:
            obv[i] = obv[i - 1] + vols[i]
        elif closes[i] < closes[i - 1]:
            obv[i] = obv[i - 1] - vols[i]
        else:
            obv[i] = obv[i - 1]

    # Money flow volume per bar
    hl = highs - lows
    mfm = np.where(hl > 0, ((closes - lows) - (highs - closes)) / np.where(hl > 0, hl, 1.0), 0.0)
    mfv = mfm * vols

    out = [None] * n
    for t in range(WARMUP_BARS, n):
        avg_vol_20 = float(np.mean(vols[t - 20 : t]))
        rel_vol = float(vols[t] / avg_vol_20) if avg_vol_20 > 0 else 1.0
        vol_sum_20 = float(np.sum(vols[t - 19 : t + 1]))
        cmf20 = float(np.sum(mfv[t - 19 : t + 1]) / vol_sum_20) if vol_sum_20 > 0 else 0.0

        obv_slope_10 = float((obv[t] - obv[t - 10]) / (avg_vol_20 * 10.0)) if avg_vol_20 > 0 else 0.0
        if obv_slope_10 > 0.12:
            obv_trend = "Naik"
        elif obv_slope_10 < -0.12:
            obv_trend = "Turun"
        else:
            obv_trend = "Datar"

        ret5 = float((closes[t] / closes[t - 5] - 1.0) * 100.0)
        ret10 = float((closes[t] / closes[t - 10] - 1.0) * 100.0)
        ret1 = float((closes[t] / closes[t - 1] - 1.0) * 100.0)

        obv_div = None
        if ret10 <= -1.0 and obv_slope_10 >= 0.18:
            obv_div = "Bullish Div"
        elif ret10 >= 1.0 and obv_slope_10 <= -0.18:
            obv_div = "Bearish Div"

        # Candlestick pattern at t (using only t-2, t-1, t)
        pattern = None
        o0, h0, l0, cl0 = opens[t], highs[t], lows[t], closes[t]
        o1, h1, l1, cl1 = opens[t - 1], highs[t - 1], lows[t - 1], closes[t - 1]
        o2, h2, l2, cl2 = opens[t - 2], highs[t - 2], lows[t - 2], closes[t - 2]
        rng0 = max(h0 - l0, 1e-9)
        body0 = abs(cl0 - o0)
        upper0 = h0 - max(o0, cl0)
        lower0 = min(o0, cl0) - l0
        rng1 = max(h1 - l1, 1e-9)
        body1 = abs(cl1 - o1)
        rng2 = max(h2 - l2, 1e-9)
        body2 = abs(cl2 - o2)

        if cl2 < o2 and body2 / rng2 >= 0.45 and body1 / rng1 <= 0.35 and cl0 > o0 and body0 / rng0 >= 0.45 and cl0 >= (o2 + cl2) / 2.0:
            pattern = "Morning Star"
        elif cl2 > o2 and body2 / rng2 >= 0.45 and body1 / rng1 <= 0.35 and cl0 < o0 and body0 / rng0 >= 0.45 and cl0 <= (o2 + cl2) / 2.0:
            pattern = "Evening Star"
        elif cl1 < o1 and cl0 > o0 and o0 <= cl1 and cl0 >= o1 and body0 > body1 * 1.05:
            pattern = "Bullish Engulfing"
        elif cl1 > o1 and cl0 < o0 and o0 >= cl1 and cl0 <= o1 and body0 > body1 * 1.05:
            pattern = "Bearish Engulfing"
        elif body0 / rng0 <= 0.12 and (h0 - l0) > 0:
            pattern = "Doji"
        elif body0 > 0 and lower0 >= 2.0 * body0 and upper0 <= 0.45 * body0 and ret5 <= 1.0:
            pattern = "Hammer"
        elif body0 > 0 and upper0 >= 2.0 * body0 and lower0 <= 0.45 * body0 and ret5 >= -1.0:
            pattern = "Shooting Star"
        elif body0 / rng0 >= 0.85 and ret1 >= 1.5:
            pattern = "Marubozu Bullish"
        elif body0 / rng0 >= 0.85 and ret1 <= -1.5:
            pattern = "Marubozu Bearish"

        is_acc = (cmf20 >= 0.06 and obv_trend == "Naik") or (obv_div == "Bullish Div") or (cmf20 >= 0.15)
        is_dist = (cmf20 <= -0.06 and obv_trend == "Turun") or (obv_div == "Bearish Div") or (cmf20 <= -0.15)

        out[t] = {
            "cmf20": cmf20,
            "obvTrend": obv_trend,
            "obvDiv": obv_div,
            "relVol": rel_vol,
            "ret5": ret5,
            "pattern": pattern,
            "is_acc": is_acc,
            "is_dist": is_dist,
            "akumulasi_kuat": bool(is_acc and ret5 >= 0.0),
            "akumulasi_pola": bool(is_acc and ((pattern in BULLISH_PATTERNS) or rel_vol >= 1.5)),
            "akumulasi": bool(is_acc),
            "distribusi": bool(is_dist),
        }
    return out


def summarize_trades(trades: list[dict]) -> dict:
    if not trades:
        return {
            "tradeCount": 0,
            "winRatePct": 0.0,
            "avgNetReturnPct": 0.0,
            "medianNetReturnPct": 0.0,
            "avgGrossReturnPct": 0.0,
            "profitFactor": 0.0,
            "bestTradePct": 0.0,
            "worstTradePct": 0.0,
        }
    nets = np.array([t["netReturnPct"] for t in trades], dtype=np.float64)
    gross = np.array([t["grossReturnPct"] for t in trades], dtype=np.float64)
    wins = nets[nets > 0]
    losses = nets[nets < 0]
    win_sum = float(np.sum(wins))
    loss_sum = abs(float(np.sum(losses)))
    pf = round(win_sum / loss_sum, 2) if loss_sum > 1e-9 else (99.0 if win_sum > 0 else 0.0)
    return {
        "tradeCount": int(len(trades)),
        "winRatePct": round(float(np.mean(nets > 0) * 100.0), 1),
        "avgNetReturnPct": round(float(np.mean(nets)), 2),
        "medianNetReturnPct": round(float(np.median(nets)), 2),
        "avgGrossReturnPct": round(float(np.mean(gross)), 2),
        "profitFactor": pf,
        "bestTradePct": round(float(np.max(nets)), 2),
        "worstTradePct": round(float(np.min(nets)), 2),
    }


def simulate_portfolio_equity(
    trades: list[dict],
    stock_dfs: dict[str, pd.DataFrame],
    ihsg_df: pd.DataFrame,
    max_slots: int = MAX_CONCURRENT_SLOTS,
) -> dict:
    """
    Simulates an equal-weight, non-leveraged portfolio (max_slots concurrent positions,
    each taking 1/max_slots of current equity at entry, 0.40% round-trip fee, idle cash = 0%).
    Marked-to-market daily along IHSG calendar dates.
    """
    if not trades or ihsg_df is None or len(ihsg_df) < 30:
        return {"totalReturnPct": 0.0, "ihsgReturnPct": 0.0, "alphaPct": 0.0, "maxDrawdownPct": 0.0, "ihsgMaxDrawdownPct": 0.0, "sharpe": 0.0, "executedTrades": 0, "curve": []}

    # Fast lookup: ticker -> {date: close}
    price_map = {}
    for tk, df in stock_dfs.items():
        price_map[tk] = dict(zip(df["date"].values, df["close"].values))

    # Group candidate trades by entryDate (sorted by cmf20 desc so strongest signals get slots first)
    by_entry: dict[str, list[dict]] = {}
    for tr in trades:
        by_entry.setdefault(tr["entryDate"], []).append(tr)
    for d in by_entry:
        by_entry[d].sort(key=lambda x: x["cmf20"], reverse=True)

    # Calendar starts at first trade entry date
    first_entry = min(by_entry.keys())
    cal_df = ihsg_df[ihsg_df["date"] >= first_entry].reset_index(drop=True)
    if len(cal_df) < 10:
        return {"totalReturnPct": 0.0, "ihsgReturnPct": 0.0, "alphaPct": 0.0, "maxDrawdownPct": 0.0, "ihsgMaxDrawdownPct": 0.0, "sharpe": 0.0, "executedTrades": 0, "curve": []}

    cash = 100.0
    active: list[dict] = []  # {ticker, exitDate, shares, entryCost, lastPrice}
    executed = 0
    eq_series = []
    ihsg_base = float(cal_df.iloc[0]["close"])

    buy_fee = (FEE_ROUNDTRIP_PCT * 0.375) / 100.0   # 0.15%
    sell_fee = (FEE_ROUNDTRIP_PCT * 0.625) / 100.0  # 0.25%

    for _, row in cal_df.iterrows():
        dt = str(row["date"])

        # 1. Enter new positions at today's open (up to max_slots)
        if dt in by_entry and len(active) < max_slots:
            held_tickers = {p["ticker"] for p in active}
            # Estimate current equity for sizing
            cur_eq = cash + sum(p["shares"] * p["lastPrice"] for p in active)
            slot_size = cur_eq / max_slots
            for cand in by_entry[dt]:
                if len(active) >= max_slots:
                    break
                if cand["ticker"] in held_tickers:
                    continue
                alloc = min(slot_size, cash)
                if alloc < 1.0:
                    break
                entry_px = cand["entryPrice"]
                shares = (alloc * (1.0 - buy_fee)) / entry_px
                cash -= alloc
                active.append({
                    "ticker": cand["ticker"],
                    "exitDate": cand["exitDate"],
                    "shares": shares,
                    "lastPrice": entry_px,
                    "exitPrice": cand["exitPrice"],
                })
                held_tickers.add(cand["ticker"])
                executed += 1

        # 2. Mark-to-market & exit positions due today at close
        still_active = []
        for p in active:
            px = price_map.get(p["ticker"], {}).get(dt, p["lastPrice"])
            p["lastPrice"] = float(px)
            if dt >= p["exitDate"]:
                proceeds = p["shares"] * p["exitPrice"] * (1.0 - sell_fee)
                cash += proceeds
            else:
                still_active.append(p)
        active = still_active

        total_eq = cash + sum(p["shares"] * p["lastPrice"] for p in active)
        ihsg_eq = (float(row["close"]) / ihsg_base) * 100.0
        eq_series.append((dt, total_eq, ihsg_eq))

    eq_vals = np.array([x[1] for x in eq_series], dtype=np.float64)
    ihsg_vals = np.array([x[2] for x in eq_series], dtype=np.float64)

    # Max drawdown
    peaks = np.maximum.accumulate(eq_vals)
    dds = (eq_vals / peaks - 1.0) * 100.0
    max_dd = float(np.min(dds))

    ihsg_peaks = np.maximum.accumulate(ihsg_vals)
    ihsg_max_dd = float(np.min((ihsg_vals / ihsg_peaks - 1.0) * 100.0))

    # Annualized Sharpe (rf=0)
    daily_rets = np.diff(eq_vals) / eq_vals[:-1]
    std = float(np.std(daily_rets))
    sharpe = float((np.mean(daily_rets) / std) * math.sqrt(245)) if std > 1e-9 else 0.0

    total_ret = float(eq_vals[-1] - 100.0)
    ihsg_ret = float(ihsg_vals[-1] - 100.0)

    # Downsample curve to ~90 points for clean SVG & compact JSON
    step = max(1, len(eq_series) // 90)
    sampled = [eq_series[i] for i in range(0, len(eq_series), step)]
    if sampled[-1][0] != eq_series[-1][0]:
        sampled.append(eq_series[-1])

    curve = [
        {"date": d, "strategy": round(e, 2), "ihsg": round(ih, 2)}
        for d, e, ih in sampled
    ]

    return {
        "totalReturnPct": round(total_ret, 2),
        "ihsgReturnPct": round(ihsg_ret, 2),
        "alphaPct": round(total_ret - ihsg_ret, 2),
        "maxDrawdownPct": round(max_dd, 2),
        "ihsgMaxDrawdownPct": round(ihsg_max_dd, 2),
        "sharpe": round(sharpe, 2),
        "executedTrades": executed,
        "curve": curve,
    }


def run_rule_backtest(stock_dfs: dict[str, pd.DataFrame], meta_map: dict[str, tuple[str, str]], ihsg_df: pd.DataFrame) -> dict:
    signal_defs = [
        ("akumulasi_kuat", "Akumulasi Kuat (CMF+OBV & Tren 5H >= 0%)"),
        ("akumulasi_pola", "Akumulasi + Pola/Volume Spike"),
        ("akumulasi", "Semua Sinyal Akumulasi"),
        ("distribusi", "Distribusi / Tekanan Jual (Kontra)"),
    ]

    # Precompute daily indicators per stock
    ind_map = {tk: compute_fast_rule_series(df) for tk, df in stock_dfs.items()}

    horizons_out = {}
    for h in HORIZONS:
        sig_stats = {}
        all_trades_by_sig: dict[str, list[dict]] = {k: [] for k, _ in signal_defs}
        baseline_nets = []

        for tk, df in stock_dfs.items():
            inds = ind_map[tk]
            n = len(df)
            opens = df["open"].values
            closes = df["close"].values
            dates = df["date"].values
            name, sector = meta_map[tk]

            # Baseline unconditional non-overlapping H-day trades
            for t in range(WARMUP_BARS, n - h - 1, h):
                ep = float(opens[t + 1])
                xp = float(closes[t + h])
                if ep > 0:
                    gross = (xp / ep - 1.0) * 100.0
                    baseline_nets.append(gross - FEE_ROUNDTRIP_PCT)

            for sig_key, sig_label in signal_defs:
                next_allowed_t = WARMUP_BARS
                for t in range(WARMUP_BARS, n - h - 1):
                    if t < next_allowed_t:
                        continue
                    row_ind = inds[t]
                    if row_ind is None or not row_ind[sig_key]:
                        continue
                    ep = float(opens[t + 1])
                    xp = float(closes[t + h])
                    if ep <= 0 or xp <= 0:
                        continue
                    gross = (xp / ep - 1.0) * 100.0
                    net = gross - FEE_ROUNDTRIP_PCT
                    all_trades_by_sig[sig_key].append({
                        "ticker": tk,
                        "name": name,
                        "sector": sector,
                        "signalKey": sig_key,
                        "signalLabel": sig_label,
                        "signalDate": str(dates[t]),
                        "entryDate": str(dates[t + 1]),
                        "exitDate": str(dates[t + h]),
                        "entryPrice": round(ep, 2),
                        "exitPrice": round(xp, 2),
                        "grossReturnPct": round(gross, 2),
                        "netReturnPct": round(net, 2),
                        "cmf20": round(row_ind["cmf20"], 3),
                        "obvTrend": row_ind["obvTrend"],
                        "candlePattern": row_ind["pattern"],
                    })
                    next_allowed_t = t + h  # non-overlapping cooldown per stock

        for sig_key, sig_label in signal_defs:
            st = summarize_trades(all_trades_by_sig[sig_key])
            sig_stats[sig_key] = {"label": sig_label, **st}

        # Baseline summary
        b_arr = np.array(baseline_nets, dtype=np.float64) if baseline_nets else np.array([0.0])
        sig_stats["baseline_lq45"] = {
            "label": "Baseline Acak LQ45 (Tanpa Filter)",
            "tradeCount": int(len(baseline_nets)),
            "winRatePct": round(float(np.mean(b_arr > 0) * 100.0), 1),
            "avgNetReturnPct": round(float(np.mean(b_arr)), 2),
            "medianNetReturnPct": round(float(np.median(b_arr)), 2),
            "avgGrossReturnPct": round(float(np.mean(b_arr) + FEE_ROUNDTRIP_PCT), 2),
            "profitFactor": round(
                float(np.sum(b_arr[b_arr > 0])) / max(abs(float(np.sum(b_arr[b_arr < 0]))), 1e-9), 2
            ),
            "bestTradePct": round(float(np.max(b_arr)), 2),
            "worstTradePct": round(float(np.min(b_arr)), 2),
        }

        # Portfolio equity simulation on primary signal ("akumulasi_kuat")
        port_kuat = simulate_portfolio_equity(all_trades_by_sig["akumulasi_kuat"], stock_dfs, ihsg_df)
        port_all = simulate_portfolio_equity(all_trades_by_sig["akumulasi"], stock_dfs, ihsg_df)

        # Recent 30 closed trades from primary signal ("akumulasi_kuat")
        recent_trades = sorted(all_trades_by_sig["akumulasi_kuat"], key=lambda x: x["exitDate"], reverse=True)[:30]

        horizons_out[f"{h}H"] = {
            "holdingDays": h,
            "signals": sig_stats,
            "portfolio": port_kuat,
            "portfolioAllAcc": {
                "totalReturnPct": port_all["totalReturnPct"],
                "alphaPct": port_all["alphaPct"],
                "maxDrawdownPct": port_all["maxDrawdownPct"],
                "sharpe": port_all["sharpe"],
                "executedTrades": port_all["executedTrades"],
            },
            "recentTrades": recent_trades,
        }

    return horizons_out


def run_kronos_walkforward(stock_dfs: dict[str, pd.DataFrame], ihsg_df: pd.DataFrame) -> dict:
    """
    Real out-of-sample walk-forward validation of NeoQuasar/Kronos-small across
    KRONOS_CUTOFF_COUNT historical bi-weekly cutoffs on all LQ45 stocks.
    """
    t0 = time.time()
    torch.set_num_threads(min(8, os.cpu_count() or 4))
    device = "cpu"
    print(f"[Backtest] Loading {MODEL_ID} + {TOKENIZER_ID} for walk-forward validation...", flush=True)
    tokenizer = KronosTokenizer.from_pretrained(TOKENIZER_ID).to(device)
    model = Kronos.from_pretrained(MODEL_ID).to(device)
    tokenizer.eval()
    model.eval()

    # Pick 8 cutoff dates from IHSG trading calendar, spaced every 10 trading days,
    # ending at index -7 so every cutoff has a full 5-trading-day future outcome!
    ihsg_dates = list(ihsg_df["date"].values)
    last_valid_idx = len(ihsg_dates) - 7
    cutoff_indices = [last_valid_idx - i * KRONOS_STEP_DAYS for i in range(KRONOS_CUTOFF_COUNT)]
    cutoff_indices.reverse()
    cutoff_dates = [str(ihsg_dates[i]) for i in cutoff_indices if i >= 165]

    print(f"[Backtest] Kronos-small walk-forward cutoffs ({len(cutoff_dates)} dates): {cutoff_dates}", flush=True)

    records = []
    snapshot_summaries = []

    for c_idx, c_date in enumerate(cutoff_dates, start=1):
        t_snap = time.time()
        snap_recs = []

        for s_idx, (tk, df) in enumerate(stock_dfs.items()):
            # Find index matching or immediately before c_date
            idx_arr = np.where(df["date"].values <= c_date)[0]
            if len(idx_arr) < 120:
                continue
            t = int(idx_arr[-1])
            if t + 5 >= len(df):
                continue

            hist_slice = df.iloc[: t + 1].copy().reset_index(drop=True)
            last_date = str(hist_slice.iloc[-1]["date"])
            last_close = float(hist_slice.iloc[-1]["close"])
            future_dates = next_trading_dates(last_date, 5)

            seed = 20261228 + c_idx * 1009 + s_idx * 37
            torch.manual_seed(seed)
            np.random.seed(seed)

            mc_paths = predict_kronos_mc(
                model, tokenizer, hist_slice, future_dates,
                pred_len=5, sample_count=KRONOS_MC_PATHS, device=device,
            )
            day5_closes = mc_paths[:, -1, 3]
            p10_5d = float(np.percentile(day5_closes, 10))
            p50_5d = float(np.percentile(day5_closes, 50))
            p90_5d = float(np.percentile(day5_closes, 90))
            exp_ret_5d = (p50_5d / last_close - 1.0) * 100.0
            bull_pct = float(np.mean(day5_closes > last_close) * 100.0)

            actual_close_5d = float(df.iloc[t + 5]["close"])
            actual_open_next = float(df.iloc[t + 1]["open"])
            actual_ret_5d = (actual_close_5d / last_close - 1.0) * 100.0
            trade_net_5d = (actual_close_5d / actual_open_next - 1.0) * 100.0 - FEE_ROUNDTRIP_PCT

            dir_hit = (exp_ret_5d >= 0 and actual_ret_5d >= 0) or (exp_ret_5d < 0 and actual_ret_5d < 0)
            in_band = (p10_5d <= actual_close_5d <= p90_5d)

            ind = compute_indicators(hist_slice)
            kronos_sum = {
                "expectedReturn5dPct": round(exp_ret_5d, 2),
                "bullishPathsPct": round(bull_pct, 1),
            }
            signal_label, signal_key, _, _ = classify_signal(ind, kronos_sum)

            rec = {
                "cutoffDate": c_date,
                "ticker": tk,
                "signalKey": signal_key,
                "signalLabel": signal_label,
                "pred5dPct": round(exp_ret_5d, 2),
                "actual5dPct": round(actual_ret_5d, 2),
                "tradeNet5dPct": round(trade_net_5d, 2),
                "absErrPct": round(abs(exp_ret_5d - actual_ret_5d), 2),
                "dirHit": bool(dir_hit),
                "inBand": bool(in_band),
            }
            records.append(rec)
            snap_recs.append(rec)

        if snap_recs:
            snapshot_summaries.append({
                "cutoffDate": c_date,
                "stocks": len(snap_recs),
                "directionalAccuracyPct": round(float(np.mean([r["dirHit"] for r in snap_recs]) * 100.0), 1),
                "p10p90CoveragePct": round(float(np.mean([r["inBand"] for r in snap_recs]) * 100.0), 1),
                "meanPred5dPct": round(float(np.mean([r["pred5dPct"] for r in snap_recs])), 2),
                "meanActual5dPct": round(float(np.mean([r["actual5dPct"] for r in snap_recs])), 2),
            })
        print(
            f"  [{c_idx}/{len(cutoff_dates)}] {c_date}: n={len(snap_recs)} "
            f"dirAcc={snapshot_summaries[-1]['directionalAccuracyPct']}% "
            f"p10-90={snapshot_summaries[-1]['p10p90CoveragePct']}% ({time.time() - t_snap:.1f}s)",
            flush=True,
        )

    # Aggregate stats
    total_n = len(records)
    dir_acc = round(float(np.mean([r["dirHit"] for r in records]) * 100.0), 1) if total_n else 0.0
    band_cov = round(float(np.mean([r["inBand"] for r in records]) * 100.0), 1) if total_n else 0.0
    mean_pred = round(float(np.mean([r["pred5dPct"] for r in records])), 2) if total_n else 0.0
    mean_act = round(float(np.mean([r["actual5dPct"] for r in records])), 2) if total_n else 0.0
    mae_pct = round(float(np.mean([r["absErrPct"] for r in records])), 2) if total_n else 0.0

    # Breakdown by Kronos IDX signal key
    bucket_order = [
        ("acc_bullish", "Akumulasi + Bullish"),
        ("accumulation", "Akumulasi"),
        ("bullish", "Bullish"),
        ("neutral", "Netral"),
        ("bearish", "Distribusi / Bearish"),
    ]
    by_signal = []
    for key, label in bucket_order:
        sub = [r for r in records if r["signalKey"] == key]
        if not sub:
            by_signal.append({
                "signalKey": key, "label": label, "count": 0,
                "winRateNetPct": 0.0, "avgActual5dPct": 0.0, "avgNet5dPct": 0.0, "avgPred5dPct": 0.0,
            })
        else:
            by_signal.append({
                "signalKey": key,
                "label": label,
                "count": len(sub),
                "winRateNetPct": round(float(np.mean([r["tradeNet5dPct"] > 0 for r in sub]) * 100.0), 1),
                "avgActual5dPct": round(float(np.mean([r["actual5dPct"] for r in sub])), 2),
                "avgNet5dPct": round(float(np.mean([r["tradeNet5dPct"] for r in sub])), 2),
                "avgPred5dPct": round(float(np.mean([r["pred5dPct"] for r in sub])), 2),
            })

    bull_group = [r["actual5dPct"] for r in records if r["signalKey"] in ("acc_bullish", "bullish")]
    bear_group = [r["actual5dPct"] for r in records if r["signalKey"] == "bearish"]
    spread_pct = round(
        (float(np.mean(bull_group)) if bull_group else 0.0) - (float(np.mean(bear_group)) if bear_group else 0.0),
        2,
    )

    return {
        "model": MODEL_ID,
        "mcPathsPerCutoff": KRONOS_MC_PATHS,
        "horizonDays": 5,
        "cutoffCount": len(cutoff_dates),
        "cutoffDates": cutoff_dates,
        "totalPredictions": total_n,
        "directionalAccuracyPct": dir_acc,
        "p10p90CoveragePct": band_cov,
        "meanPred5dPct": mean_pred,
        "meanActual5dPct": mean_act,
        "maePct": mae_pct,
        "bullishVsBearishSpreadPct": spread_pct,
        "runtimeSeconds": round(time.time() - t0, 1),
        "bySignal": by_signal,
        "snapshots": snapshot_summaries,
    }


def main() -> None:
    t_start = time.time()
    print(f"[Backtest] Fetching 2Y daily OHLCV for ^JKSE + {len(LQ45_STOCKS)} LQ45 stocks...", flush=True)

    ihsg_df = fetch_yahoo_2y("^JKSE")
    if ihsg_df is None:
        raise RuntimeError("Failed to fetch ^JKSE benchmark")
    print(f"  ^JKSE: {len(ihsg_df)} bars ({ihsg_df.iloc[0]['date']} .. {ihsg_df.iloc[-1]['date']})", flush=True)

    stock_dfs: dict[str, pd.DataFrame] = {}
    meta_map: dict[str, tuple[str, str]] = {}
    failed: list[str] = []

    for idx, (tk, name, sector) in enumerate(LQ45_STOCKS, start=1):
        df = fetch_yahoo_2y(f"{tk}.JK")
        if df is None or len(df) < 120:
            failed.append(tk)
            print(f"  [{idx:02d}/45] {tk}: FAILED or too short", flush=True)
        else:
            stock_dfs[tk] = df
            meta_map[tk] = (name, sector)
        time.sleep(0.22)

    print(f"[Backtest] Fetched {len(stock_dfs)}/45 stocks (failed: {failed}). Running 2Y rule backtest...", flush=True)
    rule_horizons = run_rule_backtest(stock_dfs, meta_map, ihsg_df)

    print("[Backtest] Running real Kronos-small out-of-sample walk-forward validation...", flush=True)
    kronos_wf = run_kronos_walkforward(stock_dfs, ihsg_df)

    # Period bounds
    period_start = str(ihsg_df.iloc[WARMUP_BARS]["date"])
    period_end = str(ihsg_df.iloc[-1]["date"])
    now_wib = datetime.datetime.now(tz=WIB)

    # Primary headline summary (10H Akumulasi Kuat + Kronos-small WF) for both UI & AI Office
    h10 = rule_horizons["10H"]
    h5 = rule_horizons["5H"]
    kuat10 = h10["signals"]["akumulasi_kuat"]
    port10 = h10["portfolio"]

    # Honest automated verdict
    if port10["alphaPct"] > 0 and kuat10["avgNetReturnPct"] > 0:
        verdict = "Positif vs IHSG"
        verdict_detail = (
            f"Strategi Akumulasi Kuat (tahan 10H, net fee 0,40%) cetak return portofolio "
            f"{port10['totalReturnPct']:+.2f}% vs IHSG {port10['ihsgReturnPct']:+.2f}% "
            f"(alpha {port10['alphaPct']:+.2f}%), win rate {kuat10['winRatePct']}% dari {kuat10['tradeCount']} transaksi."
        )
    elif kuat10["avgNetReturnPct"] > 0:
        verdict = "Cuan Tipis, Kalah IHSG"
        verdict_detail = (
            f"Rata-rata transaksi Akumulasi Kuat 10H masih positif ({kuat10['avgNetReturnPct']:+.2f}% net), "
            f"tapi return portofolio ({port10['totalReturnPct']:+.2f}%) masih di bawah IHSG ({port10['ihsgReturnPct']:+.2f}%)."
        )
    else:
        verdict = "Belum Konsisten Cuan"
        verdict_detail = (
            f"Di periode ini, rata-rata net return Akumulasi Kuat 10H adalah {kuat10['avgNetReturnPct']:+.2f}% "
            f"(win rate {kuat10['winRatePct']}%, portofolio {port10['totalReturnPct']:+.2f}% vs IHSG {port10['ihsgReturnPct']:+.2f}%). "
            f"Gunakan hanya sebagai filter awal bersama fundamental."
        )

    payload = {
        "generatedAtWib": now_wib.strftime("%Y-%m-%d %H:%M WIB"),
        "generatedAtIso": now_wib.isoformat(),
        "periodStart": period_start,
        "periodEnd": period_end,
        "universe": LQ45_EFFECTIVE_NOTE,
        "stocksTested": len(stock_dfs),
        "failedStocks": failed,
        "benchmark": "^JKSE (IHSG)",
        "feeRoundtripPct": FEE_ROUNDTRIP_PCT,
        "executionRule": "Sinyal dihitung saat penutupan hari t (tanpa data masa depan), beli di harga open hari t+1, jual di harga close hari t+H, dipotong biaya transaksi pulang-pergi 0,40% (beli ~0,15% + jual ~0,25%).",
        "maxConcurrentSlots": MAX_CONCURRENT_SLOTS,
        "totalRuntimeSeconds": round(time.time() - t_start, 1),
        "aiOfficeSummary": {
            "verdict": verdict,
            "verdictDetail": verdict_detail,
            "primaryHorizon": "10H",
            "tradeCount": kuat10["tradeCount"],
            "winRatePct": kuat10["winRatePct"],
            "avgNetReturnPct": kuat10["avgNetReturnPct"],
            "profitFactor": kuat10["profitFactor"],
            "portfolioReturnPct": port10["totalReturnPct"],
            "ihsgReturnPct": port10["ihsgReturnPct"],
            "alphaPct": port10["alphaPct"],
            "maxDrawdownPct": port10["maxDrawdownPct"],
            "kronosDirectionalAccuracyPct": kronos_wf["directionalAccuracyPct"],
            "kronosP10P90CoveragePct": kronos_wf["p10p90CoveragePct"],
            "kronosBullBearSpreadPct": kronos_wf["bullishVsBearishSpreadPct"],
            "generatedAtWib": now_wib.strftime("%Y-%m-%d %H:%M WIB"),
        },
        "ruleBacktest": {
            "horizons": rule_horizons,
        },
        "kronosWalkForward": kronos_wf,
        "caveats": [
            "Survivorship bias: daftar yang diuji adalah 45 konstituen LQ45 terbaru (efektif 18 Nov 2026), bukan konstituen historis tiap kuartal di 2025.",
            "Eksekusi memakai harga open hari berikutnya (t+1) dan close hari keluar (t+H) dari Yahoo Finance tanpa simulasi slippage atau antrean bid/offer.",
            "Validasi walk-forward Kronos-small memakai 6 jalur Monte Carlo per saham di 8 tanggal cut-off historis (total ~360 prediksi out-of-sample) agar tetap cepat di CPU.",
            "Hasil historis tidak menjamin performa masa depan — bukan ajakan beli atau jual (DYOR).",
        ],
    }

    out_path = PROJECT_ROOT / "public" / "data" / "backtest.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))

    print(
        f"\n[Backtest] DONE in {payload['totalRuntimeSeconds']}s! Saved -> {out_path} ({out_path.stat().st_size / 1024:.1f} KB)",
        flush=True,
    )
    print(f"[Backtest] Verdict: {verdict} — {verdict_detail}", flush=True)


if __name__ == "__main__":
    main()
