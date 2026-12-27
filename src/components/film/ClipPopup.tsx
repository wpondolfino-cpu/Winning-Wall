// src/components/film/ClipPopup.tsx
// Tap a clip in a playlist: it plays in a popup over the page -- just that
// clip, start to end. ‹ › step through the playlist; ✕ (or Esc, or a tap
// outside) closes it and you're right where you were. Coaches' viewing
// isn't counted as watch time.

import { useEffect } from "react";
import YouTubePlayer from "./YouTubePlayer";
import { clock, type FilmClip } from "../../lib/filmClips";

export default function ClipPopup({ clips, index, onIndex, onClose }: {
  clips: FilmClip[]; index: number; onIndex: (i: number) => void; onClose: () => void;
}) {
  const clip = clips[index];
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft" && index > 0) onIndex(index - 1);
      if (e.key === "ArrowRight" && index < clips.length - 1) onIndex(index + 1);
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [index, clips.length]);
  if (!clip) return null;

  const nav = (off: boolean): React.CSSProperties => ({
    background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "6px 12px", fontSize: 13, fontWeight: 600,
    color: off ? "var(--muted)" : "var(--text)", cursor: off ? "default" : "pointer", opacity: off ? 0.5 : 1, fontFamily: "inherit",
  });
  return (
    <div className="modal-overlay open" onClick={onClose} style={{ zIndex: 10001 }}>
      <div className="log-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 900, width: "94%" }}>
        <button className="modal-close" onClick={onClose} aria-label="Close">✕</button>
        <div style={{ margin: "0 32px 8px 0" }}>
          <div style={{ fontSize: 16, fontWeight: 700 }}>{index + 1}. {clip.title}</div>
          <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
            {clock(clip.start_seconds)}–{clock(clip.end_seconds)} · {clock(clip.end_seconds - clip.start_seconds)}{clip.note ? ` · ${clip.note}` : ""}
          </div>
        </div>
        {/* A new player per clip, so each one starts at its own start. */}
        <YouTubePlayer key={clip.id} videoId={clip.youtube_id} start={clip.start_seconds} end={clip.end_seconds} autoplay />
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10 }}>
          <button type="button" disabled={index === 0} onClick={() => onIndex(index - 1)} style={nav(index === 0)}>‹ Previous</button>
          <span style={{ flex: 1, textAlign: "center", fontSize: 12.5, color: "var(--muted)" }}>{index + 1} of {clips.length}</span>
          <button type="button" disabled={index >= clips.length - 1} onClick={() => onIndex(index + 1)} style={nav(index >= clips.length - 1)}>Next ›</button>
        </div>
      </div>
    </div>
  );
}
