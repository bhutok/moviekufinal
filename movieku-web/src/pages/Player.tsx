import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft, Info, LoaderCircle, PlayCircle,
  AlertTriangle, RefreshCw, ChevronDown,
} from "lucide-react";
import { getPlaybackSources, type PlaybackSource } from "../services/stream";

export default function Player() {
  const { type = "movie", id = "" } = useParams();
  const nav      = useNavigate();
  const location = useLocation();
  const state    = location.state as { title?: string; season?: string; episode?: string } | null;
  const title    = state?.title   || "Tontonan";
  const season   = state?.season;
  const episode  = state?.episode;

  const videoRef = useRef<HTMLVideoElement>(null);

  const [sources,  setSources]  = useState<PlaybackSource[]>([]);
  const [active,   setActive]   = useState(0);
  const [loading,  setLoading]  = useState(true);
  const [error,    setError]    = useState("");
  const [retryKey, setRetryKey] = useState(0);
  const [showPicker, setShowPicker] = useState(false);

  // ── Fetch semua sumber paralel ──────────────────────────────────────────────
  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true); setError(""); setSources([]); setActive(0);

    getPlaybackSources(
      type === "series" ? "series" : "movie",
      decodeURIComponent(id),
      ctrl.signal,
      season,
      episode
    )
      .then(items => { setSources(items); setLoading(false); })
      .catch(err  => {
        if (err.name !== "AbortError") {
          setError(err.message || "Provider tidak dapat dihubungi.");
          setLoading(false);
        }
      });

    return () => ctrl.abort();
  }, [type, id, season, episode, retryKey]);

  // ── Load & play saat sumber aktif berubah ──────────────────────────────────
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !sources[active]) return;
    video.load();
    video.play().catch(() => undefined);
  }, [sources, active]);

  // ── Jika sumber aktif error, coba sumber berikutnya (seperti PoeFilm) ──────
  const handleVideoError = () => {
    if (active + 1 < sources.length) {
      setActive(i => i + 1);
    } else {
      setError("Semua sumber yang tersedia gagal diputar. Coba lagi nanti.");
    }
  };

  const mimeType = (s: PlaybackSource) =>
    s.type === "hls"  ? "application/vnd.apple.mpegurl" :
    s.type === "webm" ? "video/webm" :
    s.type === "mkv"  ? "video/x-matroska" : "video/mp4";

  const currentSource = sources[active];

  return (
    <section className="player-page">
      <button className="back-link" onClick={() => nav(-1)}>
        <ArrowLeft /> Kembali ke detail
      </button>

      <div className="player-heading">
        <div>
          <span className="eyebrow">MOVIEKU PLAYER</span>
          <h1>{title}</h1>
          <p className="muted">
            {type === "series" ? "Series" : "Film"} · {decodeURIComponent(id)}
            {season && episode ? ` · S${season}E${episode}` : ""}
          </p>
        </div>
      </div>

      {/* ── Stage ─────────────────────────────────────────────────────────── */}
      <div className="player-stage">
        {loading ? (
          <div className="player-empty">
            <LoaderCircle className="spin" size={48} />
            <h2>Mencari sumber tontonan…</h2>
            <p>Semua provider sedang dicek secara paralel. Mohon tunggu.</p>
          </div>
        ) : sources.length > 0 && !error ? (
          <video
            ref={videoRef}
            className="movie-video"
            controls
            playsInline
            autoPlay
            onError={handleVideoError}
          >
            <source src={currentSource.url} type={mimeType(currentSource)} />
            Browser tidak mendukung format video ini.
          </video>
        ) : (
          <div className="player-empty">
            <PlayCircle size={58} />
            <h2>{error || "Sumber tontonan tidak ditemukan"}</h2>
            <p>
              Provider tidak menemukan link untuk judul ini saat ini.
              Coba lagi nanti atau pilih judul lain.
            </p>
            {!loading && (
              <button className="ghost-btn" onClick={() => setRetryKey(k => k + 1)}>
                <RefreshCw size={16} /> Coba lagi
              </button>
            )}
          </div>
        )}
      </div>

      {/* ── Source picker — semua sumber ditampilkan seperti PoeFilm ─────── */}
      {sources.length > 0 && (
        <div className="source-bar">
          <button
            className="source-toggle"
            onClick={() => setShowPicker(p => !p)}
          >
            <Info size={15} />
            Sumber {active + 1}/{sources.length}: <b>{currentSource.label}</b>
            <ChevronDown size={14} style={{ transform: showPicker ? "rotate(180deg)" : "none", transition: ".2s" }} />
          </button>

          {showPicker && (
            <div className="source-list">
              {sources.map((s, i) => (
                <button
                  key={s.url}
                  className={`source-item${i === active ? " active" : ""}`}
                  onClick={() => { setActive(i); setShowPicker(false); setError(""); }}
                >
                  <span className="source-badge">{s.type.toUpperCase()}</span>
                  {s.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="notice">
        <Info size={17} />
        Pemutaran menggunakan providers. HLS bergantung pada dukungan browser
        dan kebijakan CORS dari host video.
      </div>

      {error && (
        <div className="notice error">
          <AlertTriangle size={17} /> {error}
        </div>
      )}
    </section>
  );
}
