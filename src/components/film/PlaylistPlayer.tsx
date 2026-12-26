// src/components/film/PlaylistPlayer.tsx
// Plays a playlist's clips back to back: each clip is a YouTube video
// between two seconds, so the player jumps to the next one when a clip
// ends (a short pause while it loads). Tap any clip to jump to it.
// counted: players' watch time is recorded (only while a clip is playing).

import { useEffect, useRef, useState } from "react";
import YouTubePlayer, { type YouTubePlayerHandle } from "./YouTubePlayer";
import { clock, usePlaylistWatchTimer, type FilmClip } from "../../lib/filmClips";

export default function PlaylistPlayer({ playlistId, clips, counted }: { playlistId: string; clips: FilmClip[]; counted: boolean }) {
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [autoNext, setAutoNext] = useState(true);
  const player = useRef<YouTubePlayerHandle>(null);
  const first = useRef(true);
  usePlaylistWatchTimer(playlistId, counted, () => playing);

  const clip = clips[i];
  // The first clip loads with the player; every later one swaps in.
  useEffect(() => {
    if (!clip) return;
    if (first.current) { first.current = false; return; }
    setErr(null);
    player.current?.load(clip.youtube_id, clip.start_seconds, clip.end_seconds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [i]);

  if (!clips.length) return <div style={{ fontSize: 13, color: "var(--muted)" }}>No clips in this playlist yet.</div>;
  const total = clips.reduce((t, c) => t + (c.end_seconds - c.start_seconds), 0);

  return (
    <div>
      <YouTubePlayer ref={player} videoId={clips[0].youtube_id} start={clips[0].start_seconds} end={clips[0].end_seconds}
        onPlayingChange={setPlaying} onError={setErr}
        onEnded={() => { if (autoNext && i < clips.length - 1) setI(i + 1); }} />
      {err && <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>Clip {i + 1}: {err}</div>}
      <div style={{ display: "flex", alignItems: "center", gap: 8, margin: "8px 0", flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 700 }}>{i + 1}. {clip?.title}</div>
          {clip?.note && <div style={{ fontSize: 12.5, color: "var(--muted)" }}>{clip.note}</div>}
        </div>
        <button type="button" disabled={i === 0} onClick={() => setI(i - 1)} style={navBtn(i === 0)}>‹ Prev</button>
        <button type="button" disabled={i >= clips.length - 1} onClick={() => setI(i + 1)} style={navBtn(i >= clips.length - 1)}>Next ›</button>
        <label style={{ fontSize: 12, color: "var(--muted)", display: "flex", alignItems: "center", gap: 4, cursor: "pointer" }}>
          <input type="checkbox" checked={autoNext} onChange={e => setAutoNext(e.target.checked)} /> Play all
        </label>
      </div>
      <div style={{ border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden" }}>
        {clips.map((c, k) => (
          <button key={c.id} type="button" onClick={() => { if (k === i) { player.current?.seekTo(c.start_seconds); player.current?.play(); } else setI(k); }}
            style={{ display: "flex", gap: 8, width: "100%", padding: "7px 10px", border: "none", borderTop: k ? "1px solid var(--border)" : "none",
              background: k === i ? "rgba(26,63,168,0.12)" : "var(--surface2)", color: "var(--text)", font: "inherit", fontSize: 13, textAlign: "left", cursor: "pointer" }}>
            <span style={{ color: "var(--muted)", width: 18 }}>{k === i && playing ? "▶" : k + 1}</span>
            <span style={{ flex: 1 }}>{c.title}</span>
            <span style={{ color: "var(--muted)" }}>{clock(c.end_seconds - c.start_seconds)}</span>
          </button>
        ))}
      </div>
      <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 4 }}>{clips.length} clip{clips.length === 1 ? "" : "s"} · {clock(total)} in all</div>
    </div>
  );
}

const navBtn = (off: boolean): React.CSSProperties => ({
  fontSize: 12, padding: "5px 10px", borderRadius: 7, border: "1px solid var(--border)", background: "var(--surface2)",
  color: off ? "var(--muted)" : "var(--text)", cursor: off ? "default" : "pointer", fontFamily: "inherit", opacity: off ? 0.5 : 1,
});
