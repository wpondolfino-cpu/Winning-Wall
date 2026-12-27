// src/components/film/LinkedClips.tsx
// On a scout sheet's offense set / BLOB / SLOB: the clips linked to it
// (SQL 249). Coaches: 🎬 Link clips opens a picker of the team's clips
// (search, tick, ▶ to preview); linked clips show as chips with ✕.
// Players: "▶ Watch N clips". Tapping any clip plays it in the clip popup,
// with Next › through the set's other clips.

import { useEffect, useMemo, useState } from "react";
import { clock, getClipsByIds, getTeamClips, type FilmClip } from "../../lib/filmClips";
import ClipPopup from "./ClipPopup";

export default function LinkedClips({ setName, team, opponentId, ids, canManage, onChange }: {
  setName: string;
  team: string;
  opponentId: string | null;
  ids: string[];
  canManage: boolean;
  onChange: (ids: string[]) => void;
}) {
  const [clips, setClips] = useState<FilmClip[]>([]);
  const [popup, setPopup] = useState<number | null>(null);
  const [picking, setPicking] = useState(false);
  const key = ids.join(",");
  useEffect(() => { getClipsByIds(ids).then(setClips); }, [key]);

  const chip: React.CSSProperties = {
    display: "inline-flex", alignItems: "center", gap: 6, background: "rgba(26,63,168,0.1)", color: "var(--royal-light)",
    border: "none", borderRadius: 999, padding: "4px 10px", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "inherit",
  };

  if (!canManage) {
    if (!clips.length) return null;
    return (
      <>
        <button type="button" onClick={() => setPopup(0)}
          style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "6px 12px", fontSize: 12.5, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>
          ▶ Watch {clips.length} clip{clips.length === 1 ? "" : "s"}
        </button>
        {popup != null && <ClipPopup clips={clips} index={popup} onIndex={setPopup} onClose={() => setPopup(null)} />}
      </>
    );
  }

  return (
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", flex: 1, minWidth: 0 }}>
      <button type="button" onClick={() => setPicking(true)}
        style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "6px 12px", fontSize: 12.5, fontWeight: 700, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap" }}>
        🎬 Link clips
      </button>
      {clips.map((c, i) => (
        <span key={c.id} style={chip}>
          <span onClick={() => setPopup(i)} title="Play">▶ {c.title} · {clock(c.end_seconds - c.start_seconds)}</span>
          <button type="button" aria-label={`Unlink "${c.title}"`} onClick={() => onChange(ids.filter(x => x !== c.id))}
            style={{ background: "none", border: "none", color: "inherit", cursor: "pointer", padding: 0, fontSize: 12 }}>✕</button>
        </span>
      ))}
      {popup != null && <ClipPopup clips={clips} index={popup} onIndex={setPopup} onClose={() => setPopup(null)} />}
      {picking && <ClipPicker setName={setName} team={team} opponentId={opponentId} selected={ids}
        onClose={() => setPicking(false)} onDone={next => { setPicking(false); onChange(next); }} />}
    </div>
  );
}

function ClipPicker({ setName, team, opponentId, selected, onClose, onDone }: {
  setName: string; team: string; opponentId: string | null; selected: string[];
  onClose: () => void; onDone: (ids: string[]) => void;
}) {
  const [all, setAll] = useState<(FilmClip & { playlist_title: string })[] | null>(null);
  const [picked, setPicked] = useState<string[]>(selected);
  const [q, setQ] = useState("");
  const [preview, setPreview] = useState<number | null>(null);
  useEffect(() => { getTeamClips(team, opponentId).then(setAll); }, [team, opponentId]);

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    const list = all ?? [];
    // Picked ones first, then the rest; search matches name, note or playlist.
    const hit = (c: FilmClip & { playlist_title: string }) => !t || `${c.title} ${c.note ?? ""} ${c.playlist_title}`.toLowerCase().includes(t);
    return [...list.filter(c => picked.includes(c.id) && hit(c)), ...list.filter(c => !picked.includes(c.id) && hit(c))];
  }, [all, q, picked]);
  const multi = new Set((all ?? []).map(c => c.playlist_title)).size > 1;

  return (
    <div className="modal-overlay open" onClick={onClose} style={{ zIndex: 10000 }}>
      <div className="log-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 560, width: "94%", maxHeight: "85vh", display: "flex", flexDirection: "column" }}>
        <button className="modal-close" onClick={onClose} aria-label="Close">✕</button>
        <h3 style={{ margin: "0 30px 8px 0" }}>Link clips to {setName || "this set"}</h3>
        <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Search clips…"
          style={{ fontSize: 13, padding: "7px 10px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontFamily: "inherit", marginBottom: 8 }} />
        <div style={{ overflowY: "auto", flex: 1, minHeight: 120 }}>
          {all === null && <div style={{ fontSize: 13, color: "var(--muted)" }}>Loading…</div>}
          {all?.length === 0 && <div style={{ fontSize: 13, color: "var(--muted)" }}>No clips for {team} yet. Open a game from 🎬 Games and use the clip bar under the video.</div>}
          {shown.map(c => {
            const on = picked.includes(c.id);
            return (
              <div key={c.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 2px", borderTop: "1px solid var(--border)" }}>
                <input type="checkbox" checked={on} aria-label={`Link "${c.title}"`}
                  onChange={() => setPicked(p => on ? p.filter(x => x !== c.id) : [...p, c.id])} />
                <span style={{ flex: 1, minWidth: 0, cursor: "pointer" }} onClick={() => setPicked(p => on ? p.filter(x => x !== c.id) : [...p, c.id])}>
                  <span style={{ display: "block", fontSize: 13.5, fontWeight: 600 }}>{c.title}</span>
                  <span style={{ display: "block", fontSize: 11.5, color: "var(--muted)" }}>
                    {clock(c.start_seconds)} · {clock(c.end_seconds - c.start_seconds)}{multi ? ` · ${c.playlist_title}` : ""}
                  </span>
                </span>
                <button type="button" aria-label={`Preview "${c.title}"`} onClick={() => setPreview(shown.indexOf(c))}
                  style={{ width: 28, height: 28, borderRadius: 999, border: "none", background: "var(--surface2)", color: "var(--text)", cursor: "pointer", fontSize: 11 }}>▶</button>
              </div>
            );
          })}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10 }}>
          <span style={{ fontSize: 12.5, color: "var(--muted)" }}>{picked.length} linked</span>
          <span style={{ flex: 1 }} />
          <button type="button" onClick={onClose} style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "7px 14px", cursor: "pointer", fontFamily: "inherit", color: "var(--text)" }}>Cancel</button>
          <button type="button" onClick={() => onDone(picked)} style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "7px 16px", fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>Done</button>
        </div>
        {preview != null && <ClipPopup clips={shown} index={preview} onIndex={setPreview} onClose={() => setPreview(null)} />}
      </div>
    </div>
  );
}
