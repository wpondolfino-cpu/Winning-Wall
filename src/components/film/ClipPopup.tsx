// src/components/film/ClipPopup.tsx
// Tap a clip in a playlist: it plays in a popup over the page -- just that
// clip, start to end. Under the video: ↺ Replay, −5s / ▶ ❚❚ / +5s (kept
// inside the clip), and where you are in it. When the clip ends, a big
// ↺ Replay shows over the video. ‹ Previous / Next › step through the
// playlist; ✕ (or Esc, or a tap outside) closes it, right where you were.
// Keys on a computer: Space play/pause, ← → 5 seconds, R replay,
// [ and ] previous / next clip. Coaches' viewing isn't counted.

import { useEffect, useRef, useState } from "react";
import YouTubePlayer, { type YouTubePlayerHandle } from "./YouTubePlayer";
import { clock, type FilmClip } from "../../lib/filmClips";

export default function ClipPopup({ clips, index, onIndex, onClose }: {
  clips: FilmClip[]; index: number; onIndex: (i: number) => void; onClose: () => void;
}) {
  const clip = clips[index];
  const player = useRef<YouTubePlayerHandle>(null);
  const [playing, setPlaying] = useState(false);
  const [ended, setEnded] = useState(false);
  const [at, setAt] = useState(0);   // seconds into the clip

  useEffect(() => { setEnded(false); setAt(0); }, [clip?.id]);
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!clip || !player.current) return;
      setAt(Math.max(0, Math.min(clip.end_seconds - clip.start_seconds, (player.current.currentTime() || clip.start_seconds) - clip.start_seconds)));
    }, 300);
    return () => window.clearInterval(id);
  }, [clip?.id]);

  // Within the clip only. After it ends YouTube needs the clip loaded again.
  const goTo = (sec: number) => {
    if (!clip || !player.current) return;
    const s = Math.max(clip.start_seconds, Math.min(clip.end_seconds - 0.5, sec));
    if (ended) { player.current.load(clip.youtube_id, s, clip.end_seconds); setEnded(false); }
    else player.current.seekTo(s);
  };
  const replay = () => { if (clip && player.current) { player.current.load(clip.youtube_id, clip.start_seconds, clip.end_seconds); setEnded(false); } };
  const nudge = (d: number) => goTo((player.current?.currentTime() ?? clip.start_seconds) + d);
  const toggle = () => { if (ended) replay(); else if (playing) player.current?.pause(); else player.current?.play(); };

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Escape") onClose();
    else if (e.key === " ") { e.preventDefault(); toggle(); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); nudge(-5); }
    else if (e.key === "ArrowRight") { e.preventDefault(); nudge(5); }
    else if (e.key.toLowerCase() === "r") replay();
    else if (e.key === "[" && index > 0) onIndex(index - 1);
    else if (e.key === "]" && index < clips.length - 1) onIndex(index + 1);
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);
  if (!clip) return null;

  const len = clip.end_seconds - clip.start_seconds;
  const btn = (off = false, main = false): React.CSSProperties => ({
    background: main ? "var(--royal)" : "var(--surface2)", border: main ? "none" : "1px solid var(--border)", borderRadius: 8, padding: "7px 13px",
    fontSize: 13, fontWeight: 700, color: main ? "#fff" : off ? "var(--muted)" : "var(--text)", cursor: off ? "default" : "pointer",
    opacity: off ? 0.5 : 1, fontFamily: "inherit", whiteSpace: "nowrap",
  });
  return (
    <div className="modal-overlay open" onClick={onClose} style={{ zIndex: 10001 }}>
      <div className="log-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 900, width: "94%" }}>
        <button className="modal-close" onClick={onClose} aria-label="Close">✕</button>
        <div style={{ margin: "0 32px 8px 0" }}>
          <div style={{ fontSize: 16, fontWeight: 700 }}>{index + 1}. {clip.title}</div>
          <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
            {clock(clip.start_seconds)}–{clock(clip.end_seconds)} · {clock(len)}{clip.note ? ` · ${clip.note}` : ""}
          </div>
        </div>
        <div style={{ position: "relative" }}>
          {/* A new player per clip, so each one starts at its own start. */}
          <YouTubePlayer key={clip.id} ref={player} videoId={clip.youtube_id} start={clip.start_seconds} end={clip.end_seconds} autoplay
            onPlayingChange={p => { setPlaying(p); if (p) setEnded(false); }} onEnded={() => { setEnded(true); setPlaying(false); setAt(len); }} />
          {ended && (
            <button type="button" onClick={replay} aria-label="Replay clip"
              style={{ position: "absolute", inset: 0, margin: "auto", width: 150, height: 56, borderRadius: 999, border: "none",
                background: "rgba(0,0,0,0.75)", color: "#fff", fontSize: 18, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>
              ↺ Replay
            </button>
          )}
        </div>

        {/* Clip controls */}
        <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 10, flexWrap: "wrap", justifyContent: "center" }}>
          <button type="button" onClick={replay} style={btn()} title="Replay (R)">↺ Replay</button>
          <button type="button" onClick={() => nudge(-5)} style={btn()} title="Back 5 seconds (←)">−5s</button>
          <button type="button" onClick={toggle} style={{ ...btn(false, true), minWidth: 64 }} title="Play / pause (Space)">{playing ? "❚❚" : "▶"}</button>
          <button type="button" onClick={() => nudge(5)} style={btn()} title="Forward 5 seconds (→)">+5s</button>
          <span style={{ fontSize: 13, color: "var(--muted)", minWidth: 80, textAlign: "center" }}>{clock(at)} / {clock(len)}</span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10 }}>
          <button type="button" disabled={index === 0} onClick={() => onIndex(index - 1)} style={btn(index === 0)}>‹ Previous</button>
          <span style={{ flex: 1, textAlign: "center", fontSize: 12.5, color: "var(--muted)" }}>Clip {index + 1} of {clips.length}</span>
          <button type="button" disabled={index >= clips.length - 1} onClick={() => onIndex(index + 1)} style={btn(index >= clips.length - 1)}>Next ›</button>
        </div>
      </div>
    </div>
  );
}
