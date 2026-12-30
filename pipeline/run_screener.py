#!/usr/bin/env python3
"""
IDX Kronos Candlestick & Accumulation Screener Pipeline
Fetches daily OHLCV from Yahoo Finance (.JK) for LQ45 constituents,
runs real NeoQuasar/Kronos-small Monte Carlo inference (pred_len=5, sample_count=10),
computes deterministic accumulation/distribution & candlestick pattern signals,
and writes public/data/screener.json.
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
from kronos_model.kronos import calc_time_stamps, sample_from_logits
from lq45 import LQ45_EFFECTIVE_NOTE, LQ45_STOCKS

WIB = ZoneInfo("Asia/Jakarta")
MODEL_ID = "NeoQuasar/Kronos-small"
TOKENIZER_ID = "NeoQuasar/Kronos-Tokenizer-base"
LOOKBACK_BARS = 160
MIN_BARS = 60
HISTORY_OUT_BARS = 60
PRED_LEN = 5
SAMPLE_COUNT = 10
MAX_CONTEXT = 512
CLIP_VAL = 5.0
TEMPERATURE = 1.0
TOP_P = 0.9


def fetch_yahoo_ohlcv(ticker: str, retries: int = 3) -> pd.DataFrame | None:
    symbol = f"{ticker}.JK"
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?range=1y&interval=1d"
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
                if any(not math.isfinite(x) for x in (o, h, l, c)) or h < l:
                    continue
                v_clean = float(v) if (v is not None and math.isfinite(v) and v >= 0) else 0.0
                dt_wib = datetime.datetime.fromtimestamp(ts, tz=WIB)
                date_str = dt_wib.strftime("%Y-%m-%d")
                rows.append({
                    "date": date_str,
                    "timestamp": pd.Timestamp(date_str),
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
            if len(df) < MIN_BARS:
                return None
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


def next_trading_dates(last_date_str: str, count: int) -> list[str]:
    d = datetime.date.fromisoformat(last_date_str)
    out = []
    while len(out) < count:
        d += datetime.timedelta(days=1)
        if d.weekday() < 5:
            out.append(d.isoformat())
    return out


def predict_kronos_mc(
    model: Kronos,
    tokenizer: KronosTokenizer,
    df: pd.DataFrame,
    future_dates: list[str],
    pred_len: int = PRED_LEN,
    sample_count: int = SAMPLE_COUNT,
    T: float = TEMPERATURE,
    top_p: float = TOP_P,
    device: str = "cpu",
) -> np.ndarray:
    """
    Runs Kronos autoregressive inference keeping all Monte Carlo paths.
    Returns array of shape (sample_count, pred_len, 6) for [open, high, low, close, volume, amount].
    """
    sub = df.tail(LOOKBACK_BARS).copy().reset_index(drop=True)
    price_cols = ["open", "high", "low", "close"]
    sub["amount"] = sub["volume"] * sub[price_cols].mean(axis=1)

    x_ts = pd.Series(pd.to_datetime(sub["date"]))
    y_ts = pd.Series(pd.to_datetime(future_dates))

    x_time_df = calc_time_stamps(x_ts)
    y_time_df = calc_time_stamps(y_ts)

    x = sub[price_cols + ["volume", "amount"]].values.astype(np.float32)
    x_mean, x_std = np.mean(x, axis=0), np.std(x, axis=0)
    x_norm = np.clip((x - x_mean) / (x_std + 1e-5), -CLIP_VAL, CLIP_VAL)

    x_tensor = torch.from_numpy(x_norm[np.newaxis, :]).to(device)
    x_stamp = torch.from_numpy(x_time_df.values.astype(np.float32)[np.newaxis, :]).to(device)
    y_stamp = torch.from_numpy(y_time_df.values.astype(np.float32)[np.newaxis, :]).to(device)

    with torch.no_grad():
        x_rep = x_tensor.unsqueeze(1).repeat(1, sample_count, 1, 1).reshape(-1, x_tensor.size(1), x_tensor.size(2))
        xs_rep = x_stamp.unsqueeze(1).repeat(1, sample_count, 1, 1).reshape(-1, x_stamp.size(1), x_stamp.size(2))
        ys_rep = y_stamp.unsqueeze(1).repeat(1, sample_count, 1, 1).reshape(-1, y_stamp.size(1), y_stamp.size(2))

        x_token = tokenizer.encode(x_rep, half=True)
        initial_seq_len = x_rep.size(1)
        batch_size = x_token[0].size(0)
        total_seq_len = initial_seq_len + pred_len
        full_stamp = torch.cat([xs_rep, ys_rep], dim=1)

        generated_pre = x_token[0].new_empty(batch_size, pred_len)
        generated_post = x_token[1].new_empty(batch_size, pred_len)

        pre_buffer = x_token[0].new_zeros(batch_size, MAX_CONTEXT)
        post_buffer = x_token[1].new_zeros(batch_size, MAX_CONTEXT)
        buffer_len = min(initial_seq_len, MAX_CONTEXT)
        start_idx = max(0, initial_seq_len - MAX_CONTEXT)
        pre_buffer[:, :buffer_len] = x_token[0][:, start_idx : start_idx + buffer_len]
        post_buffer[:, :buffer_len] = x_token[1][:, start_idx : start_idx + buffer_len]

        for i in range(pred_len):
            current_seq_len = initial_seq_len + i
            window_len = min(current_seq_len, MAX_CONTEXT)
            if current_seq_len <= MAX_CONTEXT:
                input_tokens = [pre_buffer[:, :window_len], post_buffer[:, :window_len]]
            else:
                input_tokens = [pre_buffer, post_buffer]

            ctx_end = current_seq_len
            ctx_start = max(0, ctx_end - MAX_CONTEXT)
            current_stamp = full_stamp[:, ctx_start:ctx_end, :].contiguous()

            s1_logits, context = model.decode_s1(input_tokens[0], input_tokens[1], current_stamp)
            s1_logits = s1_logits[:, -1, :]
            sample_pre = sample_from_logits(s1_logits, temperature=T, top_k=0, top_p=top_p, sample_logits=True)

            s2_logits = model.decode_s2(context, sample_pre)
            s2_logits = s2_logits[:, -1, :]
            sample_post = sample_from_logits(s2_logits, temperature=T, top_k=0, top_p=top_p, sample_logits=True)

            generated_pre[:, i] = sample_pre.squeeze(-1)
            generated_post[:, i] = sample_post.squeeze(-1)

            if current_seq_len < MAX_CONTEXT:
                pre_buffer[:, current_seq_len] = sample_pre.squeeze(-1)
                post_buffer[:, current_seq_len] = sample_post.squeeze(-1)
            else:
                pre_buffer.copy_(torch.roll(pre_buffer, shifts=-1, dims=1))
                post_buffer.copy_(torch.roll(post_buffer, shifts=-1, dims=1))
                pre_buffer[:, -1] = sample_pre.squeeze(-1)
                post_buffer[:, -1] = sample_post.squeeze(-1)

        full_pre = torch.cat([x_token[0], generated_pre], dim=1)
        full_post = torch.cat([x_token[1], generated_post], dim=1)
        ctx_start = max(0, total_seq_len - MAX_CONTEXT)
        z = tokenizer.decode(
            [full_pre[:, ctx_start:total_seq_len].contiguous(), full_post[:, ctx_start:total_seq_len].contiguous()],
            half=True,
        )
        # z shape: (sample_count, decoded_len, 6)
        z_pred = z[:, -pred_len:, :].cpu().numpy()

    # Denormalize
    denorm = z_pred * (x_std + 1e-5) + x_mean
    # Clamp prices & volume to positive values
    denorm[:, :, :4] = np.maximum(denorm[:, :, :4], 1.0)
    denorm[:, :, 4] = np.maximum(denorm[:, :, 4], 0.0)
    return denorm


def detect_candlestick_pattern(df: pd.DataFrame) -> str | None:
    if len(df) < 5:
        return None
    c0 = df.iloc[-1]
    c1 = df.iloc[-2]
    c2 = df.iloc[-3]

    o0, h0, l0, cl0 = c0["open"], c0["high"], c0["low"], c0["close"]
    o1, h1, l1, cl1 = c1["open"], c1["high"], c1["low"], c1["close"]
    o2, h2, l2, cl2 = c2["open"], c2["high"], c2["low"], c2["close"]

    rng0 = max(h0 - l0, 1e-9)
    body0 = abs(cl0 - o0)
    upper0 = h0 - max(o0, cl0)
    lower0 = min(o0, cl0) - l0

    rng1 = max(h1 - l1, 1e-9)
    body1 = abs(cl1 - o1)
    rng2 = max(h2 - l2, 1e-9)
    body2 = abs(cl2 - o2)

    ret5 = (cl0 / df.iloc[-6]["close"] - 1.0) * 100.0 if len(df) >= 6 else 0.0
    ret1 = (cl0 / cl1 - 1.0) * 100.0

    # 3-bar patterns first
    if (
        cl2 < o2 and body2 / rng2 >= 0.45
        and body1 / rng1 <= 0.35
        and cl0 > o0 and body0 / rng0 >= 0.45
        and cl0 >= (o2 + cl2) / 2.0
    ):
        return "Morning Star"
    if (
        cl2 > o2 and body2 / rng2 >= 0.45
        and body1 / rng1 <= 0.35
        and cl0 < o0 and body0 / rng0 >= 0.45
        and cl0 <= (o2 + cl2) / 2.0
    ):
        return "Evening Star"

    # 2-bar engulfing
    if cl1 < o1 and cl0 > o0 and o0 <= cl1 and cl0 >= o1 and body0 > body1 * 1.05:
        return "Bullish Engulfing"
    if cl1 > o1 and cl0 < o0 and o0 >= cl1 and cl0 <= o1 and body0 > body1 * 1.05:
        return "Bearish Engulfing"

    # Single-bar patterns
    if body0 / rng0 <= 0.12 and (h0 - l0) > 0:
        return "Doji"
    if body0 > 0 and lower0 >= 2.0 * body0 and upper0 <= 0.45 * body0 and ret5 <= 1.0:
        return "Hammer"
    if body0 > 0 and upper0 >= 2.0 * body0 and lower0 <= 0.45 * body0 and ret5 >= -1.0:
        return "Shooting Star"
    if body0 / rng0 >= 0.85 and ret1 >= 1.5:
        return "Marubozu Bullish"
    if body0 / rng0 >= 0.85 and ret1 <= -1.5:
        return "Marubozu Bearish"

    return None


def compute_indicators(df: pd.DataFrame) -> dict:
    closes = df["close"].values
    highs = df["high"].values
    lows = df["low"].values
    vols = df["volume"].values

    last_close = float(closes[-1])
    ret1d = float((closes[-1] / closes[-2] - 1.0) * 100.0) if len(closes) >= 2 else 0.0
    ret5d = float((closes[-1] / closes[-6] - 1.0) * 100.0) if len(closes) >= 6 else 0.0
    ret10d = float((closes[-1] / closes[-11] - 1.0) * 100.0) if len(closes) >= 11 else 0.0
    ret20d = float((closes[-1] / closes[-21] - 1.0) * 100.0) if len(closes) >= 21 else 0.0

    # Relative volume vs previous 20 trading days
    prev20_vols = vols[-21:-1] if len(vols) >= 21 else vols[:-1]
    avg_vol_20d = float(np.mean(prev20_vols)) if len(prev20_vols) > 0 else float(vols[-1])
    today_vol = float(vols[-1])
    rel_vol = float(today_vol / avg_vol_20d) if avg_vol_20d > 0 else 1.0
    volume_spike = rel_vol >= 1.5

    # OBV
    obv = np.zeros(len(closes), dtype=np.float64)
    for i in range(1, len(closes)):
        if closes[i] > closes[i - 1]:
            obv[i] = obv[i - 1] + vols[i]
        elif closes[i] < closes[i - 1]:
            obv[i] = obv[i - 1] - vols[i]
        else:
            obv[i] = obv[i - 1]

    obv_slope_10d = 0.0
    if len(obv) >= 11 and avg_vol_20d > 0:
        obv_slope_10d = float((obv[-1] - obv[-11]) / (avg_vol_20d * 10.0))
    obv_slope_20d = 0.0
    if len(obv) >= 21 and avg_vol_20d > 0:
        obv_slope_20d = float((obv[-1] - obv[-21]) / (avg_vol_20d * 20.0))

    if obv_slope_10d > 0.12:
        obv_trend = "Naik"
    elif obv_slope_10d < -0.12:
        obv_trend = "Turun"
    else:
        obv_trend = "Datar"

    obv_divergence = None
    if ret10d <= -1.0 and obv_slope_10d >= 0.18:
        obv_divergence = "Bullish Div"
    elif ret10d >= 1.0 and obv_slope_10d <= -0.18:
        obv_divergence = "Bearish Div"

    # Chaikin Money Flow (20)
    h20, l20, c20, v20 = highs[-20:], lows[-20:], closes[-20:], vols[-20:]
    hl_diff = h20 - l20
    mfm = np.where(hl_diff > 0, ((c20 - l20) - (h20 - c20)) / np.where(hl_diff > 0, hl_diff, 1.0), 0.0)
    mfv = mfm * v20
    vol_sum_20 = float(np.sum(v20))
    cmf20 = float(np.sum(mfv) / vol_sum_20) if vol_sum_20 > 0 else 0.0

    candle_pattern = detect_candlestick_pattern(df)

    return {
        "lastClose": round(last_close, 2),
        "ret1dPct": round(ret1d, 2),
        "ret5dPct": round(ret5d, 2),
        "ret20dPct": round(ret20d, 2),
        "volume": int(round(today_vol)),
        "avgVol20d": int(round(avg_vol_20d)),
        "relVol": round(rel_vol, 2),
        "volumeSpike": bool(volume_spike),
        "cmf20": round(cmf20, 3),
        "obvTrend": obv_trend,
        "obvSlope10d": round(obv_slope_10d, 3),
        "obvSlope20d": round(obv_slope_20d, 3),
        "obvDivergence": obv_divergence,
        "candlePattern": candle_pattern,
    }


def classify_signal(ind: dict, kronos_summary: dict) -> tuple[str, str, float, list[str]]:
    exp_ret = kronos_summary["expectedReturn5dPct"]
    bull_pct = kronos_summary["bullishPathsPct"]
    cmf = ind["cmf20"]
    obv_trend = ind["obvTrend"]
    obv_div = ind["obvDivergence"]
    rel_vol = ind["relVol"]
    pattern = ind["candlePattern"]

    is_acc = (cmf >= 0.06 and obv_trend == "Naik") or (obv_div == "Bullish Div") or (cmf >= 0.15)
    is_dist = (cmf <= -0.06 and obv_trend == "Turun") or (obv_div == "Bearish Div") or (cmf <= -0.15)
    is_k_bull = (exp_ret >= 0.8 and bull_pct >= 60.0)
    is_k_bear = (exp_ret <= -0.8 and bull_pct <= 40.0)

    if is_acc and is_k_bull:
        signal, key = "Akumulasi + Bullish", "acc_bullish"
    elif is_acc and not is_k_bear:
        signal, key = "Akumulasi", "accumulation"
    elif is_k_bull and not is_dist:
        signal, key = "Bullish", "bullish"
    elif (is_dist and is_k_bear) or (is_k_bear and not is_acc) or (is_dist and not is_k_bull):
        signal, key = "Distribusi / Bearish", "bearish"
    else:
        signal, key = "Netral", "neutral"

    reasons = []
    sign_str = "+" if exp_ret >= 0 else ""
    reasons.append(f"Kronos 5H {sign_str}{exp_ret:.2f}% ({int(round(bull_pct))}% jalur naik)")
    if cmf >= 0.06:
        reasons.append(f"CMF20 +{cmf:.2f} (arus masuk)")
    elif cmf <= -0.06:
        reasons.append(f"CMF20 {cmf:.2f} (arus keluar)")
    if obv_div:
        reasons.append(f"OBV {obv_div}")
    elif obv_trend != "Datar":
        reasons.append(f"OBV 10H {obv_trend.lower()}")
    if rel_vol >= 1.5:
        reasons.append(f"Volume spike {rel_vol:.2f}x")
    if pattern:
        reasons.append(f"Pola: {pattern}")

    # Transparent composite score for default sorting
    tier_bonus = {"acc_bullish": 30.0, "accumulation": 18.0, "bullish": 14.0, "neutral": 0.0, "bearish": -15.0}[key]
    score = (
        tier_bonus
        + exp_ret * 2.5
        + (bull_pct - 50.0) * 0.25
        + cmf * 35.0
        + (3.0 if obv_trend == "Naik" else (-3.0 if obv_trend == "Turun" else 0.0))
        + (2.5 if rel_vol >= 1.5 and ind["ret1dPct"] >= 0 else 0.0)
    )
    return signal, key, round(float(score), 2), reasons


def validate_stock(stock: dict) -> None:
    """Reject non-finite or incomplete values before publishing a stock."""
    def check(value, path="stock"):
        if isinstance(value, dict):
            for key, child in value.items():
                check(child, f"{path}.{key}")
        elif isinstance(value, (list, tuple)):
            for i, child in enumerate(value):
                check(child, f"{path}[{i}]")
        elif isinstance(value, float) and not math.isfinite(value):
            raise ValueError(f"Non-finite number at {path}")
        elif isinstance(value, np.generic):
            raise ValueError(f"Non-native numeric value at {path}")

    check(stock)
    if not stock.get("history") or len(stock["kronos"].get("forecast", [])) != PRED_LEN:
        raise ValueError("Missing history or forecast bars")
    for bar in stock["history"]:
        if any(bar[k] <= 0 for k in ("open", "high", "low", "close")) or bar["high"] < bar["low"] or bar["volume"] < 0:
            raise ValueError("Invalid historical candle")
    for bar in stock["kronos"]["forecast"]:
        if not (0 < bar["p10"] <= bar["p50"] <= bar["p90"]):
            raise ValueError("Invalid forecast band")


def main() -> None:
    t0 = time.time()
    torch.set_num_threads(min(8, os.cpu_count() or 4))
    device = "cpu"
    print(f"[Kronos IDX] Loading {MODEL_ID} + {TOKENIZER_ID} on {device} (threads={torch.get_num_threads()})...", flush=True)

    tokenizer = KronosTokenizer.from_pretrained(TOKENIZER_ID).to(device)
    model = Kronos.from_pretrained(MODEL_ID).to(device)
    tokenizer.eval()
    model.eval()
    t_load = time.time() - t0
    print(f"[Kronos IDX] Model loaded in {t_load:.1f}s. Running LQ45 ({len(LQ45_STOCKS)} stocks)...", flush=True)

    stocks_out = []
    failed = []
    latest_market_date = ""

    for idx, (ticker, name, sector) in enumerate(LQ45_STOCKS, start=1):
        t_stock = time.time()
        df = fetch_yahoo_ohlcv(ticker)
        if df is None:
            failed.append(ticker)
            print(f"[{idx:02d}/{len(LQ45_STOCKS)}] {ticker}: FAILED fetch", flush=True)
            time.sleep(0.35)
            continue

        try:
            last_date = str(df.iloc[-1]["date"])

            future_dates = next_trading_dates(last_date, PRED_LEN)

            # Deterministic per-ticker seed for reproducible Monte Carlo paths
            seed = 20261221 + idx * 131
            torch.manual_seed(seed)
            np.random.seed(seed)

            mc_paths = predict_kronos_mc(model, tokenizer, df, future_dates, PRED_LEN, SAMPLE_COUNT, TEMPERATURE, TOP_P, device)
            # mc_paths shape: (SAMPLE_COUNT, PRED_LEN, 6)
            last_close = float(df.iloc[-1]["close"])

            forecast_bars = []
            for d_idx, fdate in enumerate(future_dates):
                closes_d = mc_paths[:, d_idx, 3]
                opens_d = mc_paths[:, d_idx, 0]
                highs_d = mc_paths[:, d_idx, 1]
                lows_d = mc_paths[:, d_idx, 2]
                vols_d = mc_paths[:, d_idx, 4]
                forecast_bars.append({
                    "date": fdate,
                    "p10": round(float(np.percentile(closes_d, 10)), 2),
                    "p50": round(float(np.percentile(closes_d, 50)), 2),
                    "p90": round(float(np.percentile(closes_d, 90)), 2),
                    "open": round(float(np.median(opens_d)), 2),
                    "high": round(float(np.median(highs_d)), 2),
                    "low": round(float(np.median(lows_d)), 2),
                    "volume": int(round(float(np.median(vols_d)))),
                })

            day5_closes = mc_paths[:, -1, 3]
            p10_5d = float(np.percentile(day5_closes, 10))
            p50_5d = float(np.percentile(day5_closes, 50))
            p90_5d = float(np.percentile(day5_closes, 90))
            exp_ret_5d = (p50_5d / last_close - 1.0) * 100.0
            p10_ret_5d = (p10_5d / last_close - 1.0) * 100.0
            p90_ret_5d = (p90_5d / last_close - 1.0) * 100.0
            bullish_paths_pct = float(np.mean(day5_closes > last_close) * 100.0)

            kronos_summary = {
                "expectedReturn5dPct": round(exp_ret_5d, 2),
                "p10Return5dPct": round(p10_ret_5d, 2),
                "p90Return5dPct": round(p90_ret_5d, 2),
                "p10Close5d": round(p10_5d, 2),
                "p50Close5d": round(p50_5d, 2),
                "p90Close5d": round(p90_5d, 2),
                "bullishPathsPct": round(bullish_paths_pct, 1),
                "forecast": forecast_bars,
            }

            ind = compute_indicators(df)
            signal, signal_key, score, reasons = classify_signal(ind, kronos_summary)

            hist_df = df.tail(HISTORY_OUT_BARS)
            history = [
                {
                    "date": str(row["date"]),
                    "open": round(float(row["open"]), 2),
                    "high": round(float(row["high"]), 2),
                    "low": round(float(row["low"]), 2),
                    "close": round(float(row["close"]), 2),
                    "volume": int(round(float(row["volume"]))),
                }
                for _, row in hist_df.iterrows()
            ]

            stocks_candidate = {
                "ticker": ticker,
                "name": name,
                "sector": sector,
                "lastDate": last_date,
                **ind,
                "kronos": kronos_summary,
                "signal": signal,
                "signalKey": signal_key,
                "score": score,
                "reasons": reasons,
                "history": history,
            }
            validate_stock(stocks_candidate)
            stocks_out.append(stocks_candidate)
            if last_date > latest_market_date:
                latest_market_date = last_date
        except Exception as e:
            failed.append(ticker)
            print(f"[{idx:02d}/{len(LQ45_STOCKS)}] {ticker}: SKIPPED invalid data: {e}", flush=True)
            time.sleep(0.35)
            continue

        dt_s = time.time() - t_stock
        print(
            f"[{idx:02d}/{len(LQ45_STOCKS)}] {ticker:4s} close={last_close:7.0f} "
            f"K5D={exp_ret_5d:+5.2f}% ({bullish_paths_pct:4.0f}% up) CMF={ind['cmf20']:+.2f} "
            f"sig={signal} ({dt_s:.1f}s)",
            flush=True,
        )
        time.sleep(0.35)

    # Sort by score descending
    stocks_out.sort(key=lambda s: s["score"], reverse=True)

    total_runtime = round(time.time() - t0, 1)
    now_wib = datetime.datetime.now(tz=WIB)
    top_bull = max(stocks_out, key=lambda s: s["kronos"]["expectedReturn5dPct"]) if stocks_out else None

    payload = {
        "generatedAtWib": now_wib.strftime("%Y-%m-%d %H:%M WIB"),
        "generatedAtIso": now_wib.isoformat(),
        "marketDate": latest_market_date,
        "universe": LQ45_EFFECTIVE_NOTE,
        "model": MODEL_ID,
        "tokenizer": TOKENIZER_ID,
        "horizonDays": PRED_LEN,
        "sampleCount": SAMPLE_COUNT,
        "runtimeSeconds": total_runtime,
        "summary": {
            "totalUniverse": len(LQ45_STOCKS),
            "succeeded": len(stocks_out),
            "failed": failed,
            "accBullishCount": sum(1 for s in stocks_out if s["signalKey"] == "acc_bullish"),
            "accumulationCount": sum(1 for s in stocks_out if s["signalKey"] in ("acc_bullish", "accumulation")),
            "bullishCount": sum(1 for s in stocks_out if s["signalKey"] in ("acc_bullish", "bullish")),
            "bearishCount": sum(1 for s in stocks_out if s["signalKey"] == "bearish"),
            "neutralCount": sum(1 for s in stocks_out if s["signalKey"] == "neutral"),
            "volumeSpikeCount": sum(1 for s in stocks_out if s["volumeSpike"]),
            "topKronosPick": {
                "ticker": top_bull["ticker"],
                "expectedReturn5dPct": top_bull["kronos"]["expectedReturn5dPct"],
                "signal": top_bull["signal"],
            } if top_bull else None,
        },
        "stocks": stocks_out,
    }

    out_path = PROJECT_ROOT / "public" / "data" / "screener.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if not stocks_out:
        raise RuntimeError("No valid stocks; keeping the previous screener.json")
    serialized = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    tmp_path = out_path.with_suffix(".json.tmp")
    tmp_path.write_text(serialized, encoding="utf-8")
    os.replace(tmp_path, out_path)

    print(
        f"\n[Kronos IDX] DONE in {total_runtime}s! Succeeded: {len(stocks_out)}/{len(LQ45_STOCKS)} "
        f"(failed: {failed}). Saved -> {out_path} ({out_path.stat().st_size / 1024:.1f} KB)",
        flush=True,
    )


if __name__ == "__main__":
    main()
