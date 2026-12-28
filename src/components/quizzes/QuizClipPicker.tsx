// src/components/quizzes/QuizClipPicker.tsx
// 🎬 Attach a clip to a quiz question: pick a playlist, then one of its
// clips (▶ to preview). Players watch the clip, then the answers appear.
// Works in any quiz -- scout, playbook, or your own.

import { useEffect, useState } from "react";
import { clock, getClips, getPlaylists, type FilmClip, type FilmPlaylist } from "../../lib/filmClips";
import type { QuizClip } from "../../lib/quizzes";
import ClipPopup from "../film/ClipPopup";
import { inputStyle } from "../../lib/inputStyle";
import { smallBtn } from "./quizStyles";

export default function QuizClipPicker({ onPick, onCancel }: { onPick: (clip: QuizClip) => void; onCancel: () => void }) {
  const [playlists, setPlaylists] = useState<FilmPlaylist[] | null>(null);
  const [listId, setListId] = useState("");
  const [clips, setClips] = useState<FilmClip[] | null>(null);
  const [preview, setPreview] = useState<number | null>(null);

  useEffect(() => {
    getPlaylists().then(list => {
      setPlaylists(list);
      if (list.length) setListId(list[0].id);
    }).catch(() => setPlaylists([]));
  }, []);
  useEffect(() => {
    if (!listId) return;
    setClips(null);
    getClips(listId).then(setClips).catch(() => setClips([]));
  }, [listId]);

  return (
    <div style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 10, marginBottom: 10, background: "var(--surface2)" }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 8 }}>
        <span style={{ fontSize: 13, fontWeight: 600, flex: 1 }}>🎬 Pick a clip</span>
        <button type="button" onClick={onCancel} style={smallBtn}>Cancel</button>
      </div>
      {playlists === null ? <div style={{ fontSize: 12, color: "var(--muted)" }}>Loading playlists…</div>
        : playlists.length === 0 ? <div style={{ fontSize: 12, color: "var(--muted)" }}>No playlists yet. Make clips from a film on a team's page first.</div>
        : (
          <>
            <select value={listId} onChange={e => setListId(e.target.value)} style={{ ...inputStyle, width: "100%", marginBottom: 8 }}>
              {playlists.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
            </select>
            {clips === null ? <div style={{ fontSize: 12, color: "var(--muted)" }}>Loading clips…</div>
              : clips.length === 0 ? <div style={{ fontSize: 12, color: "var(--muted)" }}>No clips in this playlist.</div>
              : clips.map((c, i) => (
                <div key={c.id} style={{ display: "flex", gap: 8, alignItems: "center", padding: "5px 0", borderTop: i ? "1px solid var(--border)" : "none", fontSize: 13 }}>
                  <button type="button" onClick={() => setPreview(i)} style={smallBtn} aria-label={`Preview ${c.title}`}>▶</button>
                  <span style={{ flex: 1, minWidth: 0 }}>{c.title || "Clip"} <span style={{ fontSize: 11, color: "var(--muted)" }}>{clock(c.start_seconds)}–{clock(c.end_seconds)}</span></span>
                  <button type="button" onClick={() => onPick({ youtube_id: c.youtube_id, start: c.start_seconds, end: c.end_seconds })} style={smallBtn}>Use</button>
                </div>
              ))}
          </>
        )}
      {preview != null && clips && <ClipPopup clips={clips} index={preview} onIndex={setPreview} onClose={() => setPreview(null)} />}
    </div>
  );
}
