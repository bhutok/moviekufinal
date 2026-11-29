/**
 * Cloudflare Pages Function: /api/proxy
 *
 * Meniru cara kerja OkHttp di PoeFilm/native Android:
 * - Tidak ada CORS restriction (server-side request)
 * - Forward header penting (Referer, Origin, Cookie dari query)
 * - Support POST body (untuk provider yang butuh POST)
 * - Timeout per-request
 * - Cache GET response singkat untuk mengurangi repeated fetch
 */

const TIMEOUT_MS = 20_000;
const CACHE_TTL  = 30;        // detik — Cache-Control max-age untuk GET JSON

export async function onRequest(context) {
  const { request } = context;
  const url = new URL(request.url);

  // ── CORS preflight ──────────────────────────────────────────────────────────
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  // ── Validasi target URL ─────────────────────────────────────────────────────
  const target  = url.searchParams.get("url");
  const referer = url.searchParams.get("referer") || "";   // opsional dari client

  if (!target) return jsonErr("Parameter ?url diperlukan", 400);

  let targetUrl;
  try {
    targetUrl = new URL(target);
    if (!["https:", "http:"].includes(targetUrl.protocol)) throw new Error();
  } catch {
    return jsonErr("URL tidak valid", 400);
  }

  // ── Bangun headers upstream (mirip commonHeaders PoeFilm) ──────────────────
  const upstreamHeaders = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
      "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    Accept:
      "application/json, text/html, application/xhtml+xml, */*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    Origin:  targetUrl.origin,
    Referer: referer || targetUrl.origin + "/",
  };

  // Teruskan Content-Type kalau POST
  const clientCT = request.headers.get("Content-Type");
  if (clientCT) upstreamHeaders["Content-Type"] = clientCT;

  // ── Fetch upstream dengan timeout ───────────────────────────────────────────
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  let upstream;
  try {
    upstream = await fetch(targetUrl.toString(), {
      method:  request.method === "POST" ? "POST" : "GET",
      headers: upstreamHeaders,
      body:    request.method === "POST" ? request.body : undefined,
      signal:  controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    if (err.name === "AbortError")
      return jsonErr("Upstream timeout setelah " + TIMEOUT_MS / 1000 + "s", 504);
    return jsonErr("Proxy fetch gagal: " + (err.message || "unknown"), 502);
  }
  clearTimeout(timer);

  // ── Teruskan response ke client ─────────────────────────────────────────────
  const contentType = upstream.headers.get("Content-Type") || "application/octet-stream";
  const isJson = contentType.includes("json");

  const responseHeaders = {
    "Content-Type": contentType,
    // Cache GET JSON singkat; stream/m3u8 jangan di-cache
    "Cache-Control": isJson && request.method === "GET"
      ? `public, max-age=${CACHE_TTL}`
      : "no-store",
    ...corsHeaders(),
  };

  return new Response(upstream.body, {
    status:  upstream.status,
    headers: responseHeaders,
  });
}

// ── Helpers ─────────────────────────────────────────────────────────────────
function jsonErr(msg, status) {
  return new Response(JSON.stringify({ error: msg }), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders() },
  });
}

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin":  "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept, Range, Authorization",
  };
}
