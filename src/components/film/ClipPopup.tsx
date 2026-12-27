// src/components/film/ClipPopup.tsx
// Tap a clip in a playlist: it plays in a popup over the page -- just that
// clip, start to end. Under the video: ↺ Replay, −5s / ▶ ❚❚ / +5s (kept
// inside the clip), and where you are in it. When the clip ends, a big
// ↺ Replay shows over the video. ‹ Previous / Next › step through the
// playlist; ✕ (or Esc, or a tap outside) closes it, right where you were.
// Keys on a computer: Space play/pause, ← → 5 seconds, R replay,
// [ and ] previous / next clip. Coaches' viewing isn't counted.
// ⛶ Full screen takes the video AND these controls (YouTube's own full-screen
// button is hidden here -- it left Replay and ±5s behind).
//
// ✎ Edit (when onSaved is given): rename the clip and move its start / end.
// While editing, the film plays around the clip (not stopped at its end), so
// you can set a start earlier or an end later: "Start here" / "End here",
// type a time, or ±1s. ▶ Check plays the new start-to-end. Save or Cancel.

import { useEffect, useRef, useState } from "react";
import YouTubePlayer, { type YouTubePlayerHandle } from "./YouTubePlayer";
import { clock, updateClip, type FilmClip } from "../../lib/filmClips";
import { TimeBox } from "./ClipsManager";

export default function ClipPopup({ clips, index, onIndex, onClose, onSaved }: {
  clips: FilmClip[]; index: number; onIndex: (i: number) => void; onClose: () => void;
  /** Coaches: allows ✎ Edit; called with the saved changes. */
  onSaved?: (id: string, patch: Partial<FilmClip>) => void;
}) {
  const clip = clips[index];
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const [eStart, setEStart] = useState(0);
  const [eEnd, setEEnd] = useState(0);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const player = useRef<YouTubePlayerHandle>(null);
  const [playing, setPlaying] = useState(false);
  const [ended, setEnded] = useState(false);
  const [at, setAt] = useState(0);   // seconds into the clip
  const stage = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  const fsEl = () => (document.fullscreenElement ?? (document as any).webkitFullscreenElement ?? null) as Element | null;
  useEffect(() => {
    const on = () => { if (!fsEl()) setFull(false); };
    document.addEventListener("fullscreenchange", on);
    document.addEventListener("webkitfullscreenchange", on);
    return () => { document.removeEventListener("fullscreenchange", on); document.removeEventListener("webkitfullscreenchange", on); };
  }, []);
  async function toggleFull() {
    const el = stage.current as any;
    if (full) {
      setFull(false);
      try { if (fsEl()) await (document.exitFullscreen?.() ?? (document as any).webkitExitFullscreen?.()); } catch { /* already out */ }
      return;
    }
    setFull(true);
    try { if (el?.requestFullscreen) await el.requestFullscreen(); else if (el?.webkitRequestFullscreen) el.webkitRequestFullscreen(); }
    catch { /* iPhone: the window-filling view still works */ }
  }

  useEffect(() => { setEnded(false); setAt(0); setEditing(false); setErr(null); }, [clip?.id]);

  // Editing: the film plays freely from a little before the clip.
  const now = () => Math.round((player.current?.currentTime() ?? 0) * 10) / 10;
  function startEdit() {
    if (!clip) return;
    setTitle(clip.title); setEStart(clip.start_seconds); setEEnd(clip.end_seconds); setErr(null); setEditing(true);
    player.current?.load(clip.youtube_id, Math.max(0, clip.start_seconds - 5));
    setEnded(false);
  }
  function cancelEdit() {
    setEditing(false); setErr(null);
    if (clip) player.current?.load(clip.youtube_id, clip.start_seconds, clip.end_seconds);
  }
  const editProblem = !title.trim() ? "Give the clip a name." : eEnd <= eStart ? "End has to be after the start." : eEnd - eStart > 900 ? "Keep a clip under 15 minutes." : null;
  async function saveEdit() {
    if (!clip || editProblem) return;
    setSaving(true);
    const patch = { title: title.trim(), start_seconds: Math.round(eStart * 10) / 10, end_seconds: Math.round(eEnd * 10) / 10 };
    const { error } = await updateClip(clip.id, patch);
    setSaving(false);
    if (error) { setErr(error); return; }
    onSaved?.(clip.id, patch);
    setEditing(false);
    player.current?.load(clip.youtube_id, patch.start_seconds, patch.end_seconds);
  }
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
    if (editing) { player.current.seekTo(Math.max(0, sec)); return; }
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
    const el = e.target as HTMLElement | null;
    if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;   // typing a name / time
    if (e.key === "Escape") { if (full) { if (!fsEl()) setFull(false); } else onClose(); }
    else if (e.key.toLowerCase() === "f" && !editing) toggleFull();
    else if (e.key === " ") { e.preventDefault(); toggle(); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); nudge(-5); }
    else if (e.key === "ArrowRight") { e.preventDefault(); nudge(5); }
    else if (e.key.toLowerCase() === "r" && !editing) replay();
    else if (e.key.toLowerCase() === "s" && editing) setEStart(now());
    else if (e.key.toLowerCase() === "e" && editing) setEEnd(now());
    else if (e.key === "[" && index > 0 && !editing) onIndex(index - 1);
    else if (e.key === "]" && index < clips.length - 1 && !editing) onIndex(index + 1);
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
        <div style={{ margin: "0 32px 8px 0", display: "flex", alignItems: "flex-start", gap: 10 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 16, fontWeight: 700 }}>{index + 1}. {clip.title}</div>
          <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
            {clock(clip.start_seconds)}–{clock(clip.end_seconds)} · {clock(len)}{clip.note ? ` · ${clip.note}` : ""}
          </div>
          </div>
          {onSaved && !editing && <button type="button" onClick={startEdit} style={btn()}>✎ Edit</button>}
        </div>
        <div ref={stage} style={full
          ? { position: "fixed", inset: 0, zIndex: 10002, background: "#000", display: "flex", flexDirection: "column", paddingBottom: "env(safe-area-inset-bottom)" }
          : {}}>
        {full && (
          <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 12px", color: "#fff", background: "#141414" }}>
            <span style={{ fontSize: 14, fontWeight: 700, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{index + 1}. {clip.title}</span>
            <span style={{ fontSize: 12.5, color: "#bbb" }}>Clip {index + 1} of {clips.length}</span>
          </div>
        )}
        <div style={full ? { position: "relative", flex: 1, minHeight: 0 } : { position: "relative" }}>
          {/* A new player per clip, so each one starts at its own start. */}
          <YouTubePlayer key={clip.id} ref={player} videoId={clip.youtube_id} start={clip.start_seconds} end={clip.end_seconds} autoplay fill={full} noFullscreen
            onPlayingChange={p => { setPlaying(p); if (p) setEnded(false); }} onEnded={() => { setEnded(true); setPlaying(false); setAt(len); }} />
          {ended && !editing && (
            <button type="button" onClick={replay} aria-label="Replay clip"
              style={{ position: "absolute", inset: 0, margin: "auto", width: 150, height: 56, borderRadius: 999, border: "none",
                background: "rgba(0,0,0,0.75)", color: "#fff", fontSize: 18, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>
              ↺ Replay
            </button>
          )}
        </div>

        {editing && (
          <div style={{ marginTop: 10, padding: 10, borderRadius: 10, border: "1px solid var(--royal-light)", display: "grid", gap: 8 }}>
            <input value={title} onChange={e => setTitle(e.target.value)} maxLength={80} aria-label="Clip name"
              style={{ fontSize: 14, padding: "7px 10px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontFamily: "inherit" }} />
            <div style={{ display: "flex", gap: 14, flexWrap: "wrap", alignItems: "center" }}>
              {(["s", "e"] as const).map(w => {
                const v = w === "s" ? eStart : eEnd;
                const set = w === "s" ? setEStart : setEEnd;
                return (
                  <span key={w} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                    <button type="button" onClick={() => set(now())} title={w === "s" ? "Start here (S)" : "End here (E)"}
                      style={{ ...btn(false, true), background: w === "s" ? "#2f9e5a" : "var(--royal)" }}>{w === "s" ? "Start here" : "End here"}</button>
                    <TimeBox value={v} onSet={sec => { set(sec); player.current?.seekTo(sec); }} />
                    <button type="button" onClick={() => { const n = Math.max(0, v - 1); set(n); player.current?.seekTo(n); }} style={{ ...btn(), padding: "6px 8px" }}>−1s</button>
                    <button type="button" onClick={() => { const n = v + 1; set(n); player.current?.seekTo(n); }} style={{ ...btn(), padding: "6px 8px" }}>+1s</button>
                  </span>
                );
              })}
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ fontSize: 12.5, color: editProblem ? "var(--danger-text, #c0392b)" : "var(--muted)" }}>
                {editProblem ?? `New clip: ${clock(eStart)}–${clock(eEnd)} · ${clock(eEnd - eStart)}`}
              </span>
              <span style={{ flex: 1 }} />
              <button type="button" disabled={!!editProblem} onClick={() => player.current?.load(clip.youtube_id, eStart, eEnd)} style={btn(!!editProblem)}>▶ Check</button>
              <button type="button" onClick={cancelEdit} style={btn()}>Cancel</button>
              <button type="button" disabled={!!editProblem || saving} onClick={saveEdit} style={btn(!!editProblem || saving, true)}>{saving ? "Saving…" : "Save"}</button>
            </div>
            {err && <div style={{ fontSize: 12.5, color: "var(--danger-text, #c0392b)" }}>{err}</div>}
            <div style={{ fontSize: 11.5, color: "var(--muted)" }}>The film plays past the clip while you edit. Keys: S start · E end · ← → 5 seconds · Space play/pause.</div>
          </div>
        )}

        {/* Clip controls */}
        {!editing && <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: full ? 0 : 10, flexWrap: "wrap", justifyContent: "center",
          ...(full ? { padding: "10px 12px", background: "#141414" } : {}) }}>
          <button type="button" onClick={replay} style={btn()} title="Replay (R)">↺ Replay</button>
          <button type="button" onClick={() => nudge(-5)} style={btn()} title="Back 5 seconds (←)">−5s</button>
          <button type="button" onClick={toggle} style={{ ...btn(false, true), minWidth: 64 }} title="Play / pause (Space)">{playing ? "❚❚" : "▶"}</button>
          <button type="button" onClick={() => nudge(5)} style={btn()} title="Forward 5 seconds (→)">+5s</button>
          <span style={{ fontSize: 13, color: full ? "#bbb" : "var(--muted)", minWidth: 80, textAlign: "center" }}>{clock(at)} / {clock(len)}</span>
          {full && <>
            <button type="button" disabled={index === 0} onClick={() => onIndex(index - 1)} style={btn(index === 0)} title="Previous clip ([)">‹ Prev</button>
            <button type="button" disabled={index >= clips.length - 1} onClick={() => onIndex(index + 1)} style={btn(index >= clips.length - 1)} title="Next clip (])">Next ›</button>
          </>}
          <button type="button" onClick={toggleFull} style={btn()} title="Full screen (F)">{full ? "✕ Exit full screen" : "⛶ Full screen"}</button>
        </div>}
        </div>

        {!editing && !full && <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10 }}>
          <button type="button" disabled={index === 0} onClick={() => onIndex(index - 1)} style={btn(index === 0)}>‹ Previous</button>
          <span style={{ flex: 1, textAlign: "center", fontSize: 12.5, color: "var(--muted)" }}>Clip {index + 1} of {clips.length}</span>
          <button type="button" disabled={index >= clips.length - 1} onClick={() => onIndex(index + 1)} style={btn(index >= clips.length - 1)}>Next ›</button>
        </div>}
      </div>
    </div>
  );
}
