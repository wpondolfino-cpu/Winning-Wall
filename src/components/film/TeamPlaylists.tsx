// src/components/film/TeamPlaylists.tsx
// Coaches, on a team's page: that team's clip playlists (made with the clip
// bar in Watch & scout). Open one to rename it, reorder / edit / remove
// clips, watch it the way players will, see who's watched, or delete it.
// Players see a team's playlists once its scout sheet is published (SQL 246).

import { useEffect, useMemo, useState } from "react";
import { supabase } from "../../lib/supabase";
import {
  clock, getPlaylists, getClips, playlistsOfTeam, updatePlaylist, deletePlaylist, deleteClip, reorderClips, getPlaylistWatch,
  type FilmPlaylist, type FilmClip, type PlaylistWatchRow,
} from "../../lib/filmClips";
import { filmTotalsByPlayer, type FilmWatchRow } from "../../lib/filmShare";
import { formatDuration, formatWhen } from "../../lib/playViewTime";
import { ClipRow } from "./ClipsManager";
import PlaylistPlayer from "./PlaylistPlayer";
import ClipPopup from "./ClipPopup";

const btn = (main = false): React.CSSProperties => ({
  fontSize: 12.5, fontWeight: 600, padding: "5px 11px", borderRadius: 8, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap",
  border: `1px solid ${main ? "var(--royal)" : "var(--border)"}`, background: main ? "var(--royal)" : "var(--surface)", color: main ? "#fff" : "var(--text)",
});

export default function TeamPlaylists({ team, opponentId, published, onAddClips }: {
  team: string;
  opponentId: string | null;
  /** The team has a published scout sheet (so players can see these). */
  published: boolean;
  /** Opens Watch & scout to make clips. */
  onAddClips: () => void;
}) {
  const [lists, setLists] = useState<FilmPlaylist[] | null>(null);
  const [clips, setClips] = useState<Record<string, FilmClip[]>>({});
  const [open, setOpen] = useState<string | null>(null);

  const load = async () => {
    const mine = playlistsOfTeam(await getPlaylists(), team, opponentId);
    setLists(mine);
    const entries = await Promise.all(mine.map(async p => [p.id, await getClips(p.id)] as const));
    setClips(Object.fromEntries(entries));
  };
  useEffect(() => { load(); }, [team, opponentId]);

  if (!lists) return null;
  return (
    <div style={{ marginTop: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
        <div style={{ fontSize: 14, fontWeight: 700 }}>🎬 Clip playlists</div>
        <span style={{ fontSize: 12, color: published ? "var(--success-text, #2f9e5a)" : "var(--muted)" }}>
          {published ? "· players can see these (scout sheet published)" : "· players see these once the scout sheet is published"}
        </span>
      </div>
      {lists.length === 0 && (
        <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 6 }}>
          No clips yet. Open a film and use the clip bar under the video. The first clip makes a "{team}" playlist.
        </div>
      )}
      <div style={{ display: "grid", gap: 8 }}>
        {lists.map(p => {
          const cs = clips[p.id] ?? [];
          const total = cs.reduce((t, c) => t + (c.end_seconds - c.start_seconds), 0);
          const isOpen = open === p.id;
          return (
            <div key={p.id} style={{ border: "1px solid var(--border)", borderRadius: 10, padding: "8px 10px", background: "var(--surface2)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>{p.title}</div>
                  <div style={{ fontSize: 12, color: "var(--muted)" }}>{cs.length} clip{cs.length === 1 ? "" : "s"}{cs.length ? ` · ${clock(total)}` : ""}</div>
                </div>
                <button type="button" onClick={() => setOpen(isOpen ? null : p.id)} style={btn(!isOpen)}>{isOpen ? "Close" : "Open"}</button>
              </div>
              {isOpen && (
                <PlaylistDetail playlist={p} clips={cs}
                  onClips={next => setClips(c => ({ ...c, [p.id]: next }))}
                  onRenamed={title => setLists(ls => (ls ?? []).map(x => x.id === p.id ? { ...x, title } : x))}
                  onDeleted={() => { setOpen(null); load(); }} />
              )}
            </div>
          );
        })}
      </div>
      <button type="button" onClick={onAddClips} style={{ ...btn(), marginTop: 8 }}>✂ Make clips</button>
    </div>
  );
}

interface Player { id: string; name: string }

function PlaylistDetail({ playlist, clips, onClips, onRenamed, onDeleted }: {
  playlist: FilmPlaylist; clips: FilmClip[];
  onClips: (c: FilmClip[]) => void; onRenamed: (t: string) => void; onDeleted: () => void;
}) {
  const [title, setTitle] = useState(playlist.title);
  const [watching, setWatching] = useState(false);
  // The clip playing in the popup (index), if any.
  const [popup, setPopup] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [players, setPlayers] = useState<Player[]>([]);
  const [watch, setWatch] = useState<PlaylistWatchRow[]>([]);
  useEffect(() => {
    getPlaylistWatch(playlist.id).then(setWatch);
    supabase.from("profiles").select("id, name").eq("role", "player").then(({ data }) => setPlayers((data ?? []) as Player[]));
  }, [playlist.id]);
  const totals = useMemo(() => filmTotalsByPlayer(watch as unknown as FilmWatchRow[]), [watch]);
  const watched = players.filter(p => (totals.get(p.id)?.seconds ?? 0) > 0)
    .sort((a, b) => (totals.get(b.id)!.seconds - totals.get(a.id)!.seconds) || a.name.localeCompare(b.name));

  async function saveOrder(next: FilmClip[]) {
    onClips(next);
    const { error } = await reorderClips(next.map(c => c.id));
    if (error) setErr(error);
  }
  function move(i: number, d: -1 | 1) {
    const j = i + d;
    if (j < 0 || j >= clips.length) return;
    const next = [...clips];
    [next[i], next[j]] = [next[j], next[i]];
    saveOrder(next);
  }

  // Computers: drag a clip by its ⠿ handle to a new spot (the arrows stay for phones).
  const canDrag = typeof window !== "undefined" && window.matchMedia?.("(hover: hover) and (pointer: fine)").matches;
  const [armed, setArmed] = useState<string | null>(null);     // mouse is down on this clip's handle
  const [dragId, setDragId] = useState<string | null>(null);
  const [overAt, setOverAt] = useState<number | null>(null);  // drop line goes above this row (clips.length = after the last)
  function drop() {
    if (dragId == null || overAt == null) return;
    const from = clips.findIndex(c => c.id === dragId);
    let to = overAt > from ? overAt - 1 : overAt;
    if (from < 0 || to === from) return;
    const next = [...clips];
    const [m] = next.splice(from, 1);
    next.splice(to, 0, m);
    saveOrder(next);
  }
  const endDrag = () => { setDragId(null); setOverAt(null); setArmed(null); };

  return (
    <div style={{ marginTop: 8, display: "grid", gap: 10 }}>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        <input value={title} onChange={e => setTitle(e.target.value)} maxLength={80} aria-label="Playlist name"
          onBlur={async () => {
            if (!title.trim() || title === playlist.title) { setTitle(playlist.title); return; }
            const { error } = await updatePlaylist(playlist.id, { title: title.trim() });
            if (error) setErr(error); else onRenamed(title.trim());
          }}
          style={{ flex: 1, minWidth: 160, fontSize: 13, padding: "6px 9px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontFamily: "inherit" }} />
        <button type="button" disabled={!clips.length} onClick={() => setWatching(w => !w)} style={btn(!watching)}>{watching ? "Stop" : "▶ Watch like players"}</button>
        <button type="button" style={{ ...btn(), color: "var(--danger-text, #c0392b)" }} onClick={async () => {
          if (!confirm(`Delete "${playlist.title}" and its ${clips.length} clip${clips.length === 1 ? "" : "s"}? The game film itself isn't touched.`)) return;
          const { error } = await deletePlaylist(playlist.id);
          if (error) setErr(error); else onDeleted();
        }}>Delete</button>
      </div>
      {err && <div style={{ fontSize: 12, color: "var(--danger-text, #c0392b)" }}>{err}</div>}
      {watching && <PlaylistPlayer key={clips.map(c => c.id).join(",")} playlistId={playlist.id} clips={clips} counted={false} />}
      <div>
        {clips.length === 0 && <div style={{ fontSize: 12.5, color: "var(--muted)" }}>No clips in this playlist.</div>}
        {clips.map((c, i) => (
          <div key={c.id} draggable={canDrag && armed === c.id}
            onDragStart={e => { setDragId(c.id); e.dataTransfer.effectAllowed = "move"; try { e.dataTransfer.setData("text/plain", c.id); } catch { /* fine */ } }}
            onDragOver={e => {
              if (!dragId) return;
              e.preventDefault();
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              setOverAt(e.clientY < r.top + r.height / 2 ? i : i + 1);
            }}
            onDrop={e => { e.preventDefault(); drop(); endDrag(); }}
            onDragEnd={endDrag}
            style={{ opacity: dragId === c.id ? 0.4 : 1,
              boxShadow: overAt === i && dragId ? "inset 0 2px 0 var(--royal)" : overAt === i + 1 && i === clips.length - 1 && dragId ? "inset 0 -2px 0 var(--royal)" : "none" }}>
          <ClipRow clip={c} index={i} last={i === clips.length - 1} onPlay={() => setPopup(i)}
            handle={canDrag ? (
              <span title="Drag to move" aria-hidden="true" onMouseDown={() => setArmed(c.id)} onMouseUp={() => setArmed(null)}
                style={{ cursor: "grab", color: "var(--muted)", fontSize: 15, padding: "0 2px", userSelect: "none" }}>⠿</span>
            ) : undefined}
            onMove={d => move(i, d)} onSaved={patch => onClips(clips.map(x => x.id === c.id ? { ...x, ...patch } : x))}
            onDelete={async () => {
              if (!confirm(`Remove clip "${c.title}"?`)) return;
              const { error } = await deleteClip(c.id);
              if (error) setErr(error); else onClips(clips.filter(x => x.id !== c.id));
            }} onError={setErr} />
          </div>
        ))}
      </div>
      {popup != null && <ClipPopup clips={clips} index={popup} onIndex={setPopup} onClose={() => setPopup(null)} />}
      <div style={{ fontSize: 12.5 }}>
        <b>Who's watched · {watched.length}</b>
        {watched.length === 0
          ? <span style={{ color: "var(--muted)" }}> · nobody yet</span>
          : watched.map(p => (
            <div key={p.id} style={{ display: "flex", justifyContent: "space-between", padding: "3px 0", borderTop: "1px solid var(--border)" }}>
              <span>{p.name}</span>
              <span style={{ color: "var(--muted)" }}>{formatDuration(totals.get(p.id)!.seconds)} · {formatWhen(totals.get(p.id)!.last)}</span>
            </div>
          ))}
      </div>
    </div>
  );
}
