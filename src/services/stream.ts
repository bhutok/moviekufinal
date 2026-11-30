/**
 * stream.ts — Movieku stream resolver
 *
 * Provider script-nya CommonJS (exports.getStream = ...).
 * Browser tidak bisa import() CommonJS langsung.
 * Solusi: fetch teks script → eval dengan wrapper yang inject `exports` object.
 * Semua request provider lewat /api/proxy (Cloudflare Function) → bebas CORS.
 */

export interface PlaybackSource {
  label: string;
  url: string;
  type: "hls" | "mp4" | "webm" | "mkv";
  quality?: string;
  headers?: Record<string, string>;
}

// ─── Proxy helper ─────────────────────────────────────────────────────────────
function proxyUrl(url: string, referer?: string): string {
  let p = `/api/proxy?url=${encodeURIComponent(url)}`;
  if (referer) p += `&referer=${encodeURIComponent(referer)}`;
  return p;
}

// ─── Deteksi tipe media ───────────────────────────────────────────────────────
function detectType(url: string, hint?: string): PlaybackSource["type"] {
  const u = (url || "").toLowerCase();
  if (u.includes(".m3u8") || hint === "hls" || hint === "m3u8") return "hls";
  if (u.includes(".webm") || hint === "webm") return "webm";
  if (u.includes(".mkv")  || hint === "mkv")  return "mkv";
  return "mp4";
}

// ─── axios-compat — semua request lewat /api/proxy ───────────────────────────
function makeAxios(signal?: AbortSignal) {
  async function doFetch(
    url: string,
    opts: { headers?: Record<string, string>; method?: string; data?: unknown } = {}
  ) {
    const referer = (() => { try { return new URL(url).origin + "/"; } catch { return ""; } })();
    const res = await fetch(proxyUrl(url, referer), {
      method: opts.method || "GET",
      headers: { Accept: "application/json, text/html, */*", ...opts.headers },
      body: opts.data ? JSON.stringify(opts.data) : undefined,
      signal,
    });
    const text = await res.text();
    let data: unknown = text;
    try { data = JSON.parse(text); } catch { /* biarkan text */ }
    return { data, status: res.status };
  }

  return Object.assign(
    (urlOrCfg: string | { url?: string; headers?: Record<string, string> }) =>
      doFetch(
        typeof urlOrCfg === "string" ? urlOrCfg : (urlOrCfg.url || ""),
        typeof urlOrCfg === "object" ? urlOrCfg : {}
      ),
    {
      get:  (url: string, cfg?: { headers?: Record<string, string> }) =>
              doFetch(url, { method: "GET",  ...cfg }),
      post: (url: string, data?: unknown, cfg?: { headers?: Record<string, string> }) =>
              doFetch(url, { method: "POST", data, ...cfg }),
    }
  );
}

// ─── providerContext (sama persis yang PoeFilm inject ke provider) ────────────
function makeProviderContext(signal?: AbortSignal) {
  return {
    axios: makeAxios(signal),
    Aes: null,
    cheerio: (typeof window !== "undefined" ? (window as unknown as Record<string, unknown>).__cheerio : undefined),
    openWebView: undefined as undefined,
    commonHeaders: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
    },
  };
}

// ─── Load & eval CommonJS provider script ─────────────────────────────────────
// Provider file pakai `exports.getStream = ...` (CommonJS)
// Browser tidak bisa import() langsung — kita fetch teks lalu eval dengan wrapper
const _scriptCache = new Map<string, { getStream: Function }>();

async function loadProviderScript(providerValue: string): Promise<{ getStream: Function } | null> {
  if (_scriptCache.has(providerValue)) return _scriptCache.get(providerValue)!;

  try {
    const res = await fetch(`/providers/dist/${providerValue}/stream.js`);
    if (!res.ok) return null;
    const code = await res.text();

    // Bungkus CommonJS dalam function yang inject `exports` dan `module`
    // eslint-disable-next-line no-new-func
    const factory = new Function("exports", "module", "require", "process", code);
    const exports: Record<string, unknown> = {};
    const mod = { exports };
    // inject process stub agar provider yang pakai process.env tidak crash
    const processStub = { env: {} };
    factory(exports, mod, () => ({}), processStub);

    const result = (mod.exports as Record<string, unknown>);
    if (typeof result.getStream !== "function") return null;

    _scriptCache.set(providerValue, result as { getStream: Function });
    return result as { getStream: Function };
  } catch (e) {
    console.warn(`[loadProvider] ${providerValue} gagal load:`, e);
    return null;
  }
}

// ─── Normalize output provider ke PlaybackSource[] ───────────────────────────
function normalize(
  raw: Array<{
    link?: string; url?: string;
    server?: string; name?: string;
    type?: string; quality?: string;
    headers?: Record<string, string>;
  }>,
  fallbackLabel: string
): PlaybackSource[] {
  return raw.flatMap(s => {
    const url = s.link || s.url || "";
    if (!url || url.startsWith("magnet:")) return []; // skip torrent
    const qualityMatch = (s.name || s.server || "").match(/(\d{3,4})p/);
    const quality = qualityMatch ? qualityMatch[1] + "p" : (s.quality || "");
    const qualitySuffix = quality ? " · " + quality : "";
    const label = (s.server || s.name || fallbackLabel) + qualitySuffix;
    return [{ label, url, type: detectType(url, s.type), quality: quality || undefined, headers: s.headers }];
  });
}

// ─── Timeout wrapper ──────────────────────────────────────────────────────────
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(v => { clearTimeout(t); resolve(v); }).catch(e => { clearTimeout(t); reject(e); });
  });
}

// ─── TMDB lookup ──────────────────────────────────────────────────────────────
const _tmdbCache: Record<string, string> = {};

async function getTmdbId(imdbId: string, type: "movie" | "series", signal?: AbortSignal): Promise<string> {
  if (_tmdbCache[imdbId]) return _tmdbCache[imdbId];
  try {
    const res = await fetch(
      proxyUrl(`https://api.themoviedb.org/3/find/${imdbId}?external_source=imdb_id`),
      { signal, headers: { Accept: "application/json" } }
    );
    if (!res.ok) return "";
    const data = await res.json() as {
      movie_results?: Array<{ id: number }>;
      tv_results?: Array<{ id: number }>;
    };
    const results = type === "series" ? data.tv_results : data.movie_results;
    const id = String(results?.[0]?.id || "");
    if (id) _tmdbCache[imdbId] = id;
    return id;
  } catch { return ""; }
}

// ─── Build link payload (format yang dipakai semua provider) ─────────────────
function buildLink(
  imdbId: string, tmdbId: string,
  type: "movie" | "series",
  season?: string, episode?: string,
): string {
  return JSON.stringify({ imdbId, tmdbId: tmdbId || "", type, season: season || "", episode: episode || "" });
}

// ─── Jalankan satu provider ───────────────────────────────────────────────────
async function runProvider(
  providerValue: string,
  displayName: string,
  link: string,
  type: "movie" | "series",
  signal?: AbortSignal,
): Promise<PlaybackSource[]> {
  const mod = await loadProviderScript(providerValue);
  if (!mod) return [];

  try {
    const raw = await mod.getStream({
      link,
      type,
      signal,
      providerContext: makeProviderContext(signal),
    });
    if (!Array.isArray(raw)) return [];
    return normalize(raw, displayName);
  } catch (e) {
    console.warn(`[${displayName}] getStream gagal:`, e);
    return [];
  }
}

// ─── Manifest ────────────────────────────────────────────────────────────────
interface ProviderManifest {
  display_name: string;
  value: string;
  disabled: boolean;
}

let _manifestCache: ProviderManifest[] | null = null;

async function getManifest(): Promise<ProviderManifest[]> {
  if (_manifestCache) return _manifestCache;
  try {
    const res = await fetch("/providers/manifest.json", { cache: "no-cache" });
    _manifestCache = await res.json() as ProviderManifest[];
    return _manifestCache;
  } catch { return []; }
}

// ═══════════════════════════════════════════════════════════════════════════════
// ENTRY POINT
// ═══════════════════════════════════════════════════════════════════════════════
export async function getPlaybackSources(
  type: "movie" | "series",
  imdbId: string,
  signal?: AbortSignal,
  season?: string,
  episode?: string,
): Promise<PlaybackSource[]> {

  const TIMEOUT = 25_000;

  const [manifest, tmdbId] = await Promise.all([
    getManifest(),
    getTmdbId(imdbId, type, signal).catch(() => ""),
  ]);

  const link = buildLink(imdbId, tmdbId, type, season, episode);
  const active = manifest.filter(p => !p.disabled);

  if (active.length === 0) throw new Error("Tidak ada provider yang aktif.");

  // Jalankan semua provider paralel — race ke yang pertama berhasil
  const results = await Promise.allSettled(
    active.map(p =>
      withTimeout(runProvider(p.value, p.display_name, link, type, signal), TIMEOUT)
        .catch(() => [] as PlaybackSource[])
    )
  );

  const all: PlaybackSource[] = [];
  for (const r of results) {
    if (r.status === "fulfilled") all.push(...r.value);
  }

  // Deduplikasi URL
  const seen = new Set<string>();
  const unique = all.filter(s => {
    if (seen.has(s.url)) return false;
    seen.add(s.url);
    return true;
  });

  if (unique.length === 0) {
    throw new Error("Semua provider tidak menemukan sumber. Coba judul lain.");
  }

  return unique;
}
