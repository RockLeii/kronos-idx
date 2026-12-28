const LQ45_TICKERS = [
  "AADI","ADMR","ADRO","AKRA","AMMN","AMRT","ANTM","ASII","BBCA","BBNI",
  "BBRI","BBTN","BMRI","BRPT","BUMI","CPIN","DEWA","ELSA","EMTK","ERAA",
  "ESSA","EXCL","GGRM","GOTO","HRTA","ICBP","INCO","INDF","INDY","INKP",
  "ISAT","ITMG","JPFA","KLBF","MBMA","MDKA","MEDC","PGAS","PTBA","PWON",
  "SMGR","TLKM","UNTR","UNVR","WIFI"
];

const WEBHOOK_URL = "https://api2.cursor.sh/automations/webhook/c7499913-1611-5e4e-8288-a346692d2368";
const COOLDOWN_SEC = 180;
const LIVE_CACHE_SEC = 60;

let lastRescanMs = 0;

function formatWib(date = new Date()) {
  const wibMs = date.getTime() + 7 * 3600 * 1000;
  const d = new Date(wibMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  return {
    full: `${yyyy}-${mm}-${dd} ${hh}:${mi} WIB`,
    time: `${hh}:${mi} WIB`,
    date: `${yyyy}-${mm}-${dd}`
  };
}

function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (origin === "https://kronos-idx.pages.dev") return true;
  if (/^https:\/\/[a-z0-9-]+\.kronos-idx\.pages\.dev$/.test(origin)) return true;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return true;
  return false;
}

function corsHeaders(request, allowAnyGet = false) {
  const origin = request.headers.get("Origin") || "";
  let allowOrigin = "https://kronos-idx.pages.dev";
  if (isAllowedOrigin(origin)) {
    allowOrigin = origin;
  } else if (allowAnyGet) {
    allowOrigin = "*";
  }
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}

function jsonResp(data, status, request, allowAnyGet = false, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders(request, allowAnyGet),
      ...extraHeaders
    }
  });
}

async function fetchOneTicker(ticker) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${ticker}.JK?range=5d&interval=1d`;
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "Accept": "application/json"
      }
    });
    if (!res.ok) return null;
    const data = await res.json();
    const r = data?.chart?.result?.[0];
    if (!r) return null;

    const meta = r.meta || {};
    const ts = r.timestamp || [];
    const q = r.indicators?.quote?.[0] || {};
    const closes = q.close || [];
    const vols = q.volume || [];

    // Find valid non-null bars
    const valid = [];
    for (let i = 0; i < ts.length; i++) {
      const c = closes[i];
      if (c != null && !Number.isNaN(c) && c > 0) {
        valid.push({
          ts: ts[i],
          close: Number(c),
          volume: vols[i] != null && !Number.isNaN(vols[i]) ? Math.round(Number(vols[i])) : 0
        });
      }
    }

    const lastBar = valid[valid.length - 1];
    const prevBar = valid.length >= 2 ? valid[valid.length - 2] : null;

    const price = Number(meta.regularMarketPrice || lastBar?.close || 0);
    if (!price || price <= 0) return null;

    const prevClose = Number(
      prevBar?.close || meta.previousClose || meta.chartPreviousClose || price
    );
    const changePct = prevClose > 0 ? Number(((price / prevClose - 1) * 100).toFixed(2)) : 0;
    const volume = Math.round(Number(meta.regularMarketVolume ?? lastBar?.volume ?? 0));
    const marketTs = meta.regularMarketTime || lastBar?.ts || Math.floor(Date.now() / 1000);
    const marketDate = formatWib(new Date(marketTs * 1000)).date;

    return {
      ticker,
      price: Number(price.toFixed(2)),
      prevClose: Number(prevClose.toFixed(2)),
      changePct,
      volume,
      marketDate
    };
  } catch {
    return null;
  }
}

async function handleLivePrices(request, ctx) {
  const cache = caches.default;
  const cacheKey = new Request("https://kronos-refresh.internal/api/live-prices-v1", { method: "GET" });
  const cached = await cache.match(cacheKey);
  if (cached) {
    const body = await cached.text();
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "X-Cache": "HIT",
        ...corsHeaders(request, true)
      }
    });
  }

  const prices = {};
  const chunkSize = 15;
  for (let i = 0; i < LQ45_TICKERS.length; i += chunkSize) {
    const chunk = LQ45_TICKERS.slice(i, i + chunkSize);
    const results = await Promise.all(chunk.map(fetchOneTicker));
    for (const item of results) {
      if (item) {
        const { ticker, ...rest } = item;
        prices[ticker] = rest;
      }
    }
  }

  const count = Object.keys(prices).length;
  const nowWib = formatWib(new Date());
  const payload = {
    ok: count > 0,
    fetchedAtWib: nowWib.full,
    fetchedTimeWib: nowWib.time,
    count,
    total: LQ45_TICKERS.length,
    prices
  };

  const respBody = JSON.stringify(payload);
  if (count >= 25) {
    const toCache = new Response(respBody, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": `public, max-age=${LIVE_CACHE_SEC}`
      }
    });
    ctx.waitUntil(cache.put(cacheKey, toCache));
  }

  return new Response(respBody, {
    status: count > 0 ? 200 : 502,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "X-Cache": "MISS",
      ...corsHeaders(request, true)
    }
  });
}

async function signPayload(secret, timestampSec, body) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(`${timestampSec}.${body}`));
  const bytes = new Uint8Array(sigBuf);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return `t=${timestampSec},v1=${hex}`;
}

async function handleRescan(request, env, ctx) {
  const origin = request.headers.get("Origin") || "";
  if (origin && !isAllowedOrigin(origin)) {
    return jsonResp({ ok: false, error: "Origin not allowed" }, 403, request, false);
  }

  if (!env.WEBHOOK_SECRET) {
    return jsonResp({ ok: false, error: "Webhook secret belum dikonfigurasi" }, 500, request, false);
  }

  const nowMs = Date.now();
  const cache = caches.default;
  const cdKey = new Request("https://kronos-refresh.internal/api/rescan-cooldown-v1", { method: "GET" });

  // Check module-level cooldown first
  const elapsedSec = Math.floor((nowMs - lastRescanMs) / 1000);
  if (lastRescanMs > 0 && elapsedSec < COOLDOWN_SEC) {
    const retryAfterSec = COOLDOWN_SEC - elapsedSec;
    return jsonResp({
      ok: false,
      status: "cooldown",
      retryAfterSec,
      message: `Baru saja dipicu. Tunggu ${retryAfterSec} detik sebelum scan ulang.`
    }, 429, request, false);
  }

  // Check edge cache cooldown
  const cachedCd = await cache.match(cdKey);
  if (cachedCd) {
    const cdData = await cachedCd.json().catch(() => ({}));
    const cdElapsed = cdData.ts ? Math.floor((nowMs - cdData.ts) / 1000) : 0;
    const retryAfterSec = Math.max(1, COOLDOWN_SEC - cdElapsed);
    return jsonResp({
      ok: false,
      status: "cooldown",
      retryAfterSec,
      message: `Baru saja dipicu. Tunggu ${retryAfterSec} detik sebelum scan ulang.`
    }, 429, request, false);
  }

  const body = JSON.stringify({
    source: "kronos-idx-web",
    requestedAt: new Date(nowMs).toISOString()
  });
  const tsSec = Math.floor(nowMs / 1000);
  const sigHeader = await signPayload(env.WEBHOOK_SECRET, tsSec, body);

  try {
    const upstream = await fetch(WEBHOOK_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Kronos-Signature": sigHeader
      },
      body
    });

    if (!upstream.ok) {
      return jsonResp({
        ok: false,
        status: "upstream_error",
        upstreamStatus: upstream.status,
        message: "Gagal memicu scan ulang Kronos AI. Coba lagi sebentar."
      }, 502, request, false);
    }

    lastRescanMs = nowMs;
    const cdResp = new Response(JSON.stringify({ ts: nowMs }), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": `public, max-age=${COOLDOWN_SEC}`
      }
    });
    ctx.waitUntil(cache.put(cdKey, cdResp));

    return jsonResp({
      ok: true,
      status: "triggered",
      message: "Scan ulang Kronos AI dimulai (~1–2 menit)"
    }, 200, request, false);
  } catch {
    return jsonResp({
      ok: false,
      status: "network_error",
      message: "Koneksi ke layanan scan gagal. Coba lagi sebentar."
    }, 502, request, false);
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: corsHeaders(request, url.pathname === "/api/live-prices")
      });
    }

    if (url.pathname === "/api/live-prices" && request.method === "GET") {
      return handleLivePrices(request, ctx);
    }

    if (url.pathname === "/api/rescan" && request.method === "POST") {
      return handleRescan(request, env, ctx);
    }

    if (url.pathname === "/" || url.pathname === "/health") {
      return jsonResp({ ok: true, service: "kronos-refresh", timeWib: formatWib().full }, 200, request, true);
    }

    return jsonResp({ ok: false, error: "Not found" }, 404, request, true);
  }
};
