// src/components/film/ClipsManager.tsx
// Scouting → 🎬 Clips (coaches). Cut YouTube film into clips and put them in
// playlists for players:
//   1. Pick a playlist (or start one: "Cambridge press breaks").
//   2. Pick a film (any YouTube film on the Scouting calendar, or paste a link),
//      play it, tap "Start here" and "End here" (±2 s to fix them), name it, Add.
//   3. Reorder clips, add a note on any, then share with the teams you pick.
// Nothing is cut or downloaded: a clip is a start and end second on the video.

import { useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "../../lib/supabase";
import { getYouTubeId, parseClock } from "../../lib/youtube";
import { getRosters, type RosterWithCount } from "../../lib/practicePlanner";
import { getScoutingGames, isoDate, addDays, shortTeamName, videoInfo } from "../../lib/scoutingCalendar";
import { filmTotalsByPlayer, type FilmWatchRow } from "../../lib/filmShare";
import { formatDuration, formatWhen } from "../../lib/playViewTime";
import {
  clock, getPlaylists, createPlaylist, updatePlaylist, sharePlaylist, deletePlaylist,
  getClips, addClip, updateClip, deleteClip, reorderClips, getPlaylistWatch,
  type FilmPlaylist, type FilmClip, type PlaylistWatchRow,
} from "../../lib/filmClips";
import YouTubePlayer, { type YouTubePlayerHandle } from "./YouTubePlayer";
import PlaylistPlayer from "./PlaylistPlayer";

import type { ClipSource } from "../../lib/filmClips";
export type { ClipSource };

interface Player { id: string; name: string; home_roster_id: string | null; extra_roster_ids: string[] | null }

// ── Pick up where you left off (this device, 3 days) ────────
interface Resume { playlistId: string; film: ClipSource; t: number; start: number | null; end: number | null; name: string; note: string; savedAt: number }
const RESUME_KEY = "ww-clip-resume";
const RESUME_MS = 3 * 24 * 3600 * 1000;
function readResume(): Resume | null {
  try {
    const r = JSON.parse(localStorage.getItem(RESUME_KEY) ?? "null") as Resume | null;
    if (!r || !r.playlistId || !r.film?.url || Date.now() - r.savedAt > RESUME_MS) return null;
    return r;
  } catch { return null; }
}
function writeResume(r: Omit<Resume, "savedAt"> | null) {
  try { r ? localStorage.setItem(RESUME_KEY, JSON.stringify({ ...r, savedAt: Date.now() })) : localStorage.removeItem(RESUME_KEY); } catch { /* private mode */ }
}

const box: React.CSSProperties = { border: "1px solid var(--border)", borderRadius: 12, padding: 12, background: "var(--surface)" };
const field: React.CSSProperties = { fontSize: 13, padding: "7px 9px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface2)", color: "var(--text)", fontFamily: "inherit", boxSizing: "border-box" };
const btn = (kind: "main" | "plain" | "ok" | "danger" = "plain", off = false): React.CSSProperties => ({
  fontSize: 12.5, fontWeight: 600, padding: "6px 12px", borderRadius: 8, cursor: off ? "default" : "pointer", fontFamily: "inherit", opacity: off ? 0.5 : 1,
  border: `1px solid ${kind === "main" ? "var(--royal)" : kind === "ok" ? "#2f9e5a" : kind === "danger" ? "#c0392b" : "var(--border)"}`,
  background: kind === "main" ? "var(--royal)" : kind === "ok" ? "#2f9e5a" : "var(--surface2)",
  color: kind === "main" || kind === "ok" ? "#fff" : kind === "danger" ? "#c0392b" : "var(--text)",
});
const chip = (on: boolean): React.CSSProperties => ({
  fontSize: 11.5, padding: "3px 10px", borderRadius: 999, cursor: "pointer", fontFamily: "inherit",
  border: `1px solid ${on ? "#2f9e5a" : "var(--border)"}`, background: on ? "#2f9e5a" : "transparent", color: on ? "#fff" : "var(--text)",
});

export default function ClipsManager({ initialFilm }: { initialFilm?: ClipSource | null }) {
  const [playlists, setPlaylists] = useState<FilmPlaylist[] | null>(null);
  // Coming back to the tab reopens the playlist you were cutting (unless the Calendar sent a different film).
  const [resume] = useState<Resume | null>(() => {
    const r = readResume();
    return r && (!initialFilm || initialFilm.url === r.film.url) ? r : null;
  });
  const [openId, setOpenId] = useState<string | null>(resume?.playlistId ?? null);
  const [films, setFilms] = useState<ClipSource[]>([]);
  const [teams, setTeams] = useState<RosterWithCount[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [newOpp, setNewOpp] = useState("");

  const reload = () => getPlaylists().then(setPlaylists);
  useEffect(() => {
    reload();
    getRosters().then(setTeams).catch(() => undefined);
    // Every YouTube film on the Scouting calendar this season (newest first).
    const today = new Date();
    getScoutingGames(isoDate(addDays(today, -200)), isoDate(addDays(today, 30))).then(gs => {
      const out: ClipSource[] = [];
      for (const g of [...gs].sort((a, b) => b.game_date.localeCompare(a.game_date)))
        for (const v of g.videos ?? [])
          if (videoInfo(v.url).kind === "youtube")
            out.push({ url: v.url, videoId: v.id, label: `${shortTeamName(g.away_team)} @ ${shortTeamName(g.home_team)} · ${g.game_date.slice(5).replace("-", "/")}${v.note ? ` · ${v.note}` : ""}`, teams: [g.away_team, g.home_team] });
      setFilms(out);
    }).catch(() => undefined);
  }, []);

  const open = playlists?.find(p => p.id === openId) ?? null;
  const teamName = (id: string) => teams.find(t => t.id === id)?.name ?? "a team";

  async function create() {
    if (!newTitle.trim()) return;
    const { playlist, error } = await createPlaylist(newTitle, newOpp || initialFilm?.teams?.[0] || null);
    if (error || !playlist) { setErr(error ?? "Couldn't make the playlist."); return; }
    setNewTitle(""); setNewOpp("");
    setPlaylists(ps => [playlist, ...(ps ?? [])]);
    setOpenId(playlist.id);
  }

  // The remembered playlist was deleted: forget it.
  useEffect(() => {
    if (playlists && openId && !playlists.some(p => p.id === openId)) { setOpenId(null); writeResume(null); }
  }, [playlists, openId]);

  if (playlists === null) return <div style={{ color: "var(--muted)", fontSize: 13 }}>Loading…</div>;

  if (open) return (
    <PlaylistEditor key={open.id} playlist={open} films={films} initialFilm={initialFilm ?? null}
      resume={resume?.playlistId === open.id ? resume : null} teams={teams} teamName={teamName}
      onBack={() => { setOpenId(null); writeResume(null); reload(); }}
      onChanged={p => setPlaylists(ps => (ps ?? []).map(x => x.id === p.id ? p : x))}
      onDeleted={() => { setPlaylists(ps => (ps ?? []).filter(x => x.id !== open.id)); setOpenId(null); }} />
  );

  return (
    <div style={{ display: "grid", gap: 12, maxWidth: 820 }}>
      <div style={{ fontSize: 13, color: "var(--muted)" }}>
        Cut YouTube film into short clips, put them in order, and share the playlist with the teams you pick. Players watch them back to back, and you see who's watched.
      </div>
      {initialFilm && (
        <div style={{ ...box, borderColor: "var(--royal)", fontSize: 13 }}>
          ✂ Making clips from <b>{initialFilm.label}</b>. Pick a playlist below or start a new one.
        </div>
      )}
      <div style={box}>
        <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>New playlist</div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <input value={newTitle} onChange={e => setNewTitle(e.target.value)} maxLength={80} placeholder="Name: Cambridge press breaks" style={{ ...field, flex: "2 1 200px" }}
            onKeyDown={e => { if (e.key === "Enter") create(); }} />
          <input value={newOpp} onChange={e => setNewOpp(e.target.value)} maxLength={80} placeholder={`Team it's about (optional)${initialFilm?.teams?.length ? `: ${initialFilm.teams[0]}` : ""}`} style={{ ...field, flex: "1 1 160px" }} list="clip-teams" />
          <datalist id="clip-teams">{[...new Set(films.flatMap(f => f.teams ?? []))].map(t => <option key={t} value={t} />)}</datalist>
          <button type="button" onClick={create} disabled={!newTitle.trim()} style={btn("main", !newTitle.trim())}>+ Make it</button>
        </div>
        <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 4 }}>Name the team it's about and the playlist also shows on that team's scout sheet for players.</div>
        {err && <div style={{ fontSize: 12, color: "#c0392b", marginTop: 6 }}>{err}</div>}
      </div>

      {playlists.length === 0 && <div style={{ fontSize: 13, color: "var(--muted)" }}>No playlists yet.</div>}
      {playlists.map(p => (
        <button key={p.id} type="button" onClick={() => setOpenId(p.id)}
          style={{ ...box, display: "flex", alignItems: "center", gap: 10, textAlign: "left", cursor: "pointer", font: "inherit", color: "var(--text)" }}>
          <span style={{ fontSize: 20 }}>🎬</span>
          <span style={{ flex: 1, minWidth: 0 }}>
            <span style={{ display: "block", fontSize: 14, fontWeight: 700 }}>{p.title}</span>
            <span style={{ display: "block", fontSize: 12, color: "var(--muted)" }}>
              {[p.opponent, p.shared_roster_ids.length ? `Shared · ${p.shared_roster_ids.map(teamName).join(", ")}` : "Not shared yet"].filter(Boolean).join(" · ")}
            </span>
          </span>
          <span style={{ fontSize: 12, color: "var(--royal-text, var(--royal))", fontWeight: 600 }}>{initialFilm ? "Add clips ›" : "Open ›"}</span>
        </button>
      ))}
    </div>
  );
}

// ── One playlist: clip maker, clip list, sharing ────────────

function PlaylistEditor({ playlist, films, initialFilm, resume, teams, teamName, onBack, onChanged, onDeleted }: {
  playlist: FilmPlaylist; films: ClipSource[]; initialFilm: ClipSource | null; resume: Resume | null; teams: RosterWithCount[];
  teamName: (id: string) => string;
  onBack: () => void; onChanged: (p: FilmPlaylist) => void; onDeleted: () => void;
}) {
  const [clips, setClips] = useState<FilmClip[]>([]);
  const [mode, setMode] = useState<"make" | "preview">(initialFilm ? "make" : "make");
  const [err, setErr] = useState<string | null>(null);
  const [title, setTitle] = useState(playlist.title);
  const reloadClips = () => getClips(playlist.id).then(setClips);
  useEffect(() => { reloadClips(); }, [playlist.id]);

  async function move(i: number, d: -1 | 1) {
    const j = i + d;
    if (j < 0 || j >= clips.length) return;
    const next = [...clips];
    [next[i], next[j]] = [next[j], next[i]];
    setClips(next);
    const { error } = await reorderClips(next.map(c => c.id));
    if (error) setErr(error);
  }

  return (
    <div style={{ display: "grid", gap: 12, maxWidth: 900 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <button type="button" onClick={onBack} style={btn()}>‹ Playlists</button>
        <input value={title} onChange={e => setTitle(e.target.value)} maxLength={80} style={{ ...field, flex: 1, fontSize: 15, fontWeight: 700, minWidth: 180 }}
          onBlur={async () => {
            if (!title.trim() || title === playlist.title) { setTitle(playlist.title); return; }
            const { error } = await updatePlaylist(playlist.id, { title: title.trim() });
            if (error) setErr(error); else onChanged({ ...playlist, title: title.trim() });
          }} />
        <button type="button" style={btn("danger")} onClick={async () => {
          if (!confirm(`Delete "${playlist.title}" and its ${clips.length} clip${clips.length === 1 ? "" : "s"}? The film itself isn't touched.`)) return;
          const { error } = await deletePlaylist(playlist.id);
          if (error) setErr(error); else onDeleted();
        }}>Delete</button>
      </div>
      {err && <div style={{ fontSize: 12, color: "#c0392b" }}>{err}</div>}

      <div style={{ display: "flex", gap: 6 }}>
        <button type="button" onClick={() => setMode("make")} style={chip(mode === "make")}>✂ Make clips</button>
        <button type="button" onClick={() => setMode("preview")} disabled={!clips.length} style={{ ...chip(mode === "preview"), opacity: clips.length ? 1 : 0.5 }}>▶ Watch it like players will</button>
      </div>

      {mode === "make"
        ? <ClipMaker playlistId={playlist.id} films={films} initialFilm={initialFilm} resume={resume} onAdd={async c => {
            const { error } = await addClip(playlist.id, c, clips.length);
            if (error) { setErr(error); return false; }
            await reloadClips();
            return true;
          }} />
        : <div style={box}><PlaylistPlayer key={clips.map(c => c.id).join(",")} playlistId={playlist.id} clips={clips} counted={false} /></div>}

      <div style={box}>
        <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>Clips in order · {clips.length}</div>
        {clips.length === 0 && <div style={{ fontSize: 12.5, color: "var(--muted)" }}>No clips yet. Make one above.</div>}
        {clips.map((c, i) => <ClipRow key={c.id} clip={c} index={i} last={i === clips.length - 1}
          onMove={d => move(i, d)} onSaved={patch => setClips(cs => cs.map(x => x.id === c.id ? { ...x, ...patch } : x))}
          onDelete={async () => {
            if (!confirm(`Remove clip "${c.title}"?`)) return;
            const { error } = await deleteClip(c.id);
            if (error) setErr(error); else setClips(cs => cs.filter(x => x.id !== c.id));
          }} onError={setErr} />)}
      </div>

      <SharePlaylist playlist={playlist} teams={teams} teamName={teamName} hasClips={clips.length > 0} onChanged={onChanged} />
    </div>
  );
}

export function ClipRow({ clip, index, last, onMove, onSaved, onDelete, onError, handle, onPlay }: {
  clip: FilmClip; index: number; last: boolean;
  /** Tap the clip (or ▶) to watch it in a popup. */
  onPlay?: () => void;
  /** A drag handle shown before the number (computers: drag to reorder). */
  handle?: React.ReactNode;
  onMove: (d: -1 | 1) => void; onSaved: (patch: Partial<FilmClip>) => void; onDelete: () => void; onError: (e: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [t, setT] = useState(clip.title);
  const [n, setN] = useState(clip.note ?? "");
  const small: React.CSSProperties = { ...btn(), padding: "3px 8px", fontSize: 12 };
  return (
    <div style={{ borderTop: index ? "1px solid var(--border)" : "none", padding: "6px 0" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        {handle}
        <span style={{ width: 20, color: "var(--muted)", fontSize: 12.5 }}>{index + 1}</span>
        {onPlay && (
          <button type="button" aria-label={`Play "${clip.title}"`} title="Play this clip" onClick={onPlay}
            style={{ width: 28, height: 28, borderRadius: 999, border: "none", background: "var(--royal)", color: "#fff", fontSize: 11, cursor: "pointer", flexShrink: 0, fontFamily: "inherit" }}>▶</button>
        )}
        <span style={{ flex: 1, minWidth: 0, cursor: onPlay ? "pointer" : "default" }} onClick={onPlay}>
          <span style={{ display: "block", fontSize: 13.5, fontWeight: 600 }}>{clip.title}</span>
          <span style={{ display: "block", fontSize: 11.5, color: "var(--muted)" }}>
            {clock(clip.start_seconds)}–{clock(clip.end_seconds)} · {clock(clip.end_seconds - clip.start_seconds)}{clip.note ? ` · ${clip.note}` : ""}
          </span>
        </span>
        <button type="button" aria-label="Move up" disabled={index === 0} onClick={() => onMove(-1)} style={{ ...small, opacity: index === 0 ? 0.4 : 1 }}>▲</button>
        <button type="button" aria-label="Move down" disabled={last} onClick={() => onMove(1)} style={{ ...small, opacity: last ? 0.4 : 1 }}>▼</button>
        <button type="button" aria-label="Edit clip" onClick={() => setEditing(e => !e)} style={small}>✎</button>
        <button type="button" aria-label="Remove clip" onClick={onDelete} style={{ ...small, color: "#c0392b" }}>✕</button>
      </div>
      {editing && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", margin: "6px 0 0 26px" }}>
          <input value={t} onChange={e => setT(e.target.value)} maxLength={80} style={{ ...field, flex: "1 1 160px" }} />
          <input value={n} onChange={e => setN(e.target.value)} maxLength={200} placeholder="Note for players (optional)" style={{ ...field, flex: "2 1 220px" }} />
          <button type="button" style={btn("main", !t.trim())} disabled={!t.trim()} onClick={async () => {
            const patch = { title: t.trim(), note: n.trim() || null };
            const { error } = await updateClip(clip.id, patch);
            if (error) onError(error); else { onSaved(patch); setEditing(false); }
          }}>Save</button>
        </div>
      )}
    </div>
  );
}

// ── The clip maker ──────────────────────────────────────────

function ClipMaker({ playlistId, films, initialFilm, resume, onAdd }: {
  playlistId: string; films: ClipSource[]; initialFilm: ClipSource | null; resume: Resume | null;
  onAdd: (c: { youtube_id: string; start_seconds: number; end_seconds: number; title: string; note: string | null; source_video_id: string | null }) => Promise<boolean>;
}) {
  const [film, setFilm] = useState<ClipSource | null>(resume?.film ?? initialFilm);
  const [paste, setPaste] = useState("");
  const [start, setStart] = useState<number | null>(resume?.start ?? null);
  const [end, setEnd] = useState<number | null>(resume?.end ?? null);
  const [name, setName] = useState(resume?.name ?? "");
  const [note, setNote] = useState(resume?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [playErr, setPlayErr] = useState<string | null>(null);
  // Where the video opens: the spot you left it at, when picking up again.
  const [openAt, setOpenAt] = useState<number | undefined>(resume && resume.t > 0 ? resume.t : undefined);
  const [resumed, setResumed] = useState<number | null>(resume && resume.t > 0 ? resume.t : null);
  const [nowT, setNowT] = useState(0);
  const [full, setFull] = useState(false);
  const player = useRef<YouTubePlayerHandle>(null);
  const stage = useRef<HTMLDivElement>(null);
  const ytId = film ? getYouTubeId(film.url) : null;
  const allFilms = useMemo(() => {
    const list = [...films];
    for (const f of [initialFilm, resume?.film]) if (f && !list.some(x => x.url === f.url)) list.unshift(f);
    return list;
  }, [films, initialFilm, resume]);

  const now = () => Math.round((player.current?.currentTime() ?? 0) * 10) / 10;

  // Live clock while the film plays.
  useEffect(() => {
    if (!ytId) return;
    const id = window.setInterval(() => setNowT(now()), 400);
    return () => window.clearInterval(id);
  }, [ytId]);

  // Remember your place on this device: every few seconds, on every change, and when leaving.
  const latest = useRef({ film, start, end, name, note, t: 0 });
  latest.current = { film, start, end, name, note, t: latest.current.t };
  const save = () => {
    const l = latest.current;
    if (!l.film) return;
    const t = player.current ? now() : 0;
    if (t > 0) l.t = t;
    writeResume({ playlistId, film: l.film, t: l.t || (openAt ?? 0), start: l.start, end: l.end, name: l.name, note: l.note });
  };
  useEffect(() => { save(); }, [film?.url, start, end, name, note]);
  useEffect(() => {
    const id = window.setInterval(save, 4000);
    const hide = () => { if (document.visibilityState === "hidden") save(); };
    document.addEventListener("visibilitychange", hide);
    return () => { window.clearInterval(id); document.removeEventListener("visibilitychange", hide); save(); };
  }, [playlistId]);

  // Full screen: the video AND the clip bar. Real full screen where the
  // browser allows it (computers, Android, iPad); otherwise (iPhone) the
  // clip maker fills the window.
  const fsEl = () => (document.fullscreenElement ?? (document as any).webkitFullscreenElement ?? null) as Element | null;
  useEffect(() => {
    const on = () => { if (!fsEl()) setFull(false); };
    document.addEventListener("fullscreenchange", on);
    document.addEventListener("webkitfullscreenchange", on);
    return () => { document.removeEventListener("fullscreenchange", on); document.removeEventListener("webkitfullscreenchange", on); };
  }, []);
  useEffect(() => {
    if (!full) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !fsEl()) setFull(false); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [full]);
  async function toggleFull() {
    const el = stage.current as any;
    if (full) {
      setFull(false);
      try { if (fsEl()) await (document.exitFullscreen?.() ?? (document as any).webkitExitFullscreen?.()); } catch { /* already out */ }
      return;
    }
    setFull(true);
    try {
      if (el?.requestFullscreen) await el.requestFullscreen();
      else if (el?.webkitRequestFullscreen) el.webkitRequestFullscreen();
    } catch { /* not allowed here: the window-filling view still works */ }
  }

  const pickFilm = (f: ClipSource | null) => { setFilm(f); setStart(null); setEnd(null); setPlayErr(null); setOpenAt(undefined); setResumed(null); latest.current.t = 0; };
  const nudge = (which: "s" | "e", d: number) => {
    const set = which === "s" ? setStart : setEnd;
    set(v => {
      const next = Math.max(0, (v ?? now()) + d);
      player.current?.seekTo(next);
      return next;
    });
  };
  const ok = start != null && end != null && end > start && end - start <= 900 && name.trim().length > 0;
  const problem = start != null && end != null && end <= start ? "End has to be after the start."
    : start != null && end != null && end - start > 900 ? "Keep a clip under 15 minutes." : null;

  async function add() {
    if (!ok || !ytId) return;
    setBusy(true);
    const added = await onAdd({ youtube_id: ytId, start_seconds: start!, end_seconds: end!, title: name, note: note.trim() || null, source_video_id: film?.videoId ?? null });
    setBusy(false);
    if (added) {
      setMsg(`Added "${name.trim()}".`); setName(""); setNote(""); setStart(end); setEnd(null);
      player.current?.load(ytId, end!);
      setTimeout(() => setMsg(null), 2500);
    }
  }

  const dark = full;
  const darkBtn: React.CSSProperties = dark ? { background: "transparent", color: "#fff", borderColor: "#555" } : {};
  const markers = (["s", "e"] as const).map(w => {
    const v = w === "s" ? start : end;
    return (
      <div key={w} style={{ display: "flex", alignItems: "center", gap: 6, padding: dark ? 0 : 8, borderRadius: 10, background: dark ? "transparent" : "var(--surface2)" }}>
        <button type="button" style={btn(v != null ? "ok" : "main")} onClick={() => (w === "s" ? setStart : setEnd)(now())}>
          {w === "s" ? "Start here" : "End here"}
        </button>
        <TimeBox value={v} dark={dark} onSet={sec => { (w === "s" ? setStart : setEnd)(sec); player.current?.seekTo(sec); }} />
        <button type="button" style={{ ...btn("plain", v == null), ...darkBtn }} disabled={v == null} onClick={() => nudge(w, -2)}>−2s</button>
        <button type="button" style={{ ...btn("plain", v == null), ...darkBtn }} disabled={v == null} onClick={() => nudge(w, 2)}>+2s</button>
      </div>
    );
  });

  return (
    <div style={box}>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
        <select value={film?.url ?? ""} onChange={e => pickFilm(allFilms.find(x => x.url === e.target.value) ?? null)}
          style={{ ...field, flex: "2 1 240px" }}>
          <option value="">Pick a YouTube film from the Scouting calendar…</option>
          {allFilms.map(f => <option key={f.url} value={f.url}>{f.label}</option>)}
        </select>
        <input value={paste} onChange={e => setPaste(e.target.value)} placeholder="…or paste a YouTube link" style={{ ...field, flex: "1 1 180px" }} />
        <button type="button" disabled={!getYouTubeId(paste)} style={btn("plain", !getYouTubeId(paste))}
          onClick={() => { pickFilm({ url: paste.trim(), label: "Pasted link" }); setPaste(""); }}>Load</button>
      </div>
      {paste && !getYouTubeId(paste) && <div style={{ fontSize: 11.5, color: "var(--muted)", marginBottom: 6 }}>That isn't a YouTube link. Clips only work with YouTube (Unlisted is fine).</div>}
      {resumed != null && ytId && (
        <div style={{ fontSize: 12.5, marginBottom: 8, padding: "6px 10px", borderRadius: 8, background: "rgba(26,63,168,0.1)", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span>↩ Picked up where you left off at <b>{clock(resumed)}</b>.</span>
          <button type="button" style={{ ...btn(), padding: "2px 8px", fontSize: 12 }} onClick={() => { writeResume(null); pickFilm(null); setName(""); setNote(""); }}>Start fresh</button>
          <button type="button" aria-label="Hide" style={{ ...btn(), padding: "2px 8px", fontSize: 12 }} onClick={() => setResumed(null)}>✕</button>
        </div>
      )}

      {!ytId ? (
        <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
          Pick a film to start. Tip: on the Calendar, YouTube films have a ✂ Make clips button.
        </div>
      ) : (
        <>
          {/* The stage: what goes full screen. The player stays mounted either way. */}
          <div ref={stage} style={full ? {
            position: "fixed", inset: 0, zIndex: 10000, background: "#000", display: "flex", flexDirection: "column",
            paddingBottom: "env(safe-area-inset-bottom)",
          } : {}}>
            <div style={full ? { position: "relative", flex: 1, minHeight: 0 } : { position: "relative" }}>
              <YouTubePlayer key={ytId} ref={player} videoId={ytId} start={openAt} fill={full} onError={setPlayErr} />
              <span style={{ position: "absolute", top: 8, left: 8, fontSize: 13, fontWeight: 700, color: "#fff", background: "rgba(0,0,0,0.6)", padding: "3px 10px", borderRadius: 999, pointerEvents: "none" }}>
                Now {clock(nowT)}
              </span>
              <button type="button" onClick={toggleFull}
                style={{ position: "absolute", top: 8, right: 8, fontSize: 12, fontWeight: 600, padding: "5px 10px", borderRadius: 8, border: "1px solid #555", background: "rgba(0,0,0,0.6)", color: "#fff", cursor: "pointer", fontFamily: "inherit" }}>
                {full ? "✕ Exit full screen" : "⛶ Full screen"}
              </button>
            </div>
            {full && (
              <div style={{ background: "rgba(20,20,20,0.97)", borderTop: "1px solid #333", padding: "8px 10px", display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
                {markers}
                <input value={name} onChange={e => setName(e.target.value)} maxLength={80} placeholder="Clip name"
                  onKeyDown={e => { if (e.key === "Enter") add(); }}
                  style={{ ...field, flex: "1 1 140px", background: "#111", color: "#fff", borderColor: "#555" }} />
                <button type="button" disabled={!ok || busy} style={btn("main", !ok || busy)} onClick={add}>{busy ? "Adding…" : "+ Add"}</button>
                {(problem || msg) && <span style={{ fontSize: 12.5, fontWeight: 600, color: problem ? "#ff8a80" : "#6fdc8c", flexBasis: "100%" }}>{problem ?? `✓ ${msg}`}</span>}
              </div>
            )}
          </div>
          {playErr && <div style={{ fontSize: 12, color: "#c0392b", marginTop: 4 }}>{playErr}</div>}
          {!full && (
            <>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 8, marginTop: 8 }}>{markers}</div>
              {problem && <div style={{ fontSize: 12, color: "#c0392b", marginTop: 6 }}>{problem}</div>}
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
                <input value={name} onChange={e => setName(e.target.value)} maxLength={80} placeholder="Clip name: 1-3-1 press break" style={{ ...field, flex: "1 1 180px" }} />
                <input value={note} onChange={e => setNote(e.target.value)} maxLength={200} placeholder="Note for players (optional): watch the weak-side wing" style={{ ...field, flex: "2 1 240px" }} />
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8, alignItems: "center" }}>
                <button type="button" disabled={start == null || end == null || end <= start} style={btn("plain", start == null || end == null || end <= start)}
                  onClick={() => { if (start != null && end != null && ytId) player.current?.load(ytId, start, end); }}>▶ Check the clip</button>
                <button type="button" disabled={!ok || busy} style={btn("main", !ok || busy)} onClick={add}>{busy ? "Adding…" : "+ Add to playlist"}</button>
                {msg && <span style={{ fontSize: 12.5, color: "#2f9e5a", fontWeight: 600 }}>✓ {msg}</span>}
              </div>
              <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 6 }}>
                Play the film, tap Start here when the clip begins and End here when it's over, or tap a time and type it (12:34). After you add one, the next clip starts where that one ended. Leave and come back, and it picks up where you were (on this device).
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

/** The clip's start or end time: tap it and type ("12:34", "1:02:03" or "754" seconds). */
export function TimeBox({ value, onSet, dark = false }: { value: number | null; onSet: (seconds: number) => void; dark?: boolean }) {
  const [text, setText] = useState(value != null ? clock(value) : "");
  const [bad, setBad] = useState(false);
  useEffect(() => { setText(value != null ? clock(value) : ""); setBad(false); }, [value]);
  const commit = () => {
    const sec = parseClock(text);
    if (sec == null) { setText(value != null ? clock(value) : ""); setBad(false); return; }
    if (Number.isNaN(sec)) { setBad(true); return; }
    setBad(false);
    if (sec !== value) onSet(sec);
  };
  return (
    <input value={text} onChange={e => { setText(e.target.value); setBad(false); }} onBlur={commit}
      onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
      onFocus={e => e.target.select()} placeholder="–:––" inputMode="numeric" aria-label="Type a time, like 12:34"
      title="Tap and type a time, like 12:34"
      style={{ width: 72, fontSize: 15, fontWeight: 700, textAlign: "center", padding: "5px 4px", borderRadius: 8, fontFamily: "inherit",
        border: `1px solid ${bad ? "#c0392b" : dark ? "#555" : "var(--border)"}`, background: dark ? "#111" : "var(--surface)", color: dark ? "#fff" : "var(--text)" }} />
  );
}

// ── Sharing + who's watched ─────────────────────────────────

function SharePlaylist({ playlist, teams, teamName, hasClips, onChanged }: {
  playlist: FilmPlaylist; teams: RosterWithCount[]; teamName: (id: string) => string; hasClips: boolean;
  onChanged: (p: FilmPlaylist) => void;
}) {
  const [picked, setPicked] = useState<string[]>(playlist.shared_roster_ids);
  const [note, setNote] = useState(playlist.player_note ?? "");
  const [busy, setBusy] = useState(false);
  const [players, setPlayers] = useState<Player[]>([]);
  const [watch, setWatch] = useState<PlaylistWatchRow[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const shared = playlist.shared_roster_ids.length > 0;

  useEffect(() => {
    if (!shared) return;
    supabase.from("profiles").select("id, name, home_roster_id, extra_roster_ids").eq("role", "player")
      .then(({ data }) => setPlayers((data ?? []) as Player[]));
    getPlaylistWatch(playlist.id).then(setWatch);
  }, [playlist.id, shared]);

  const totals = useMemo(() => filmTotalsByPlayer(watch as unknown as FilmWatchRow[]), [watch]);
  const audience = useMemo(() => players
    .filter(p => [p.home_roster_id, ...(p.extra_roster_ids ?? [])].some(r => r && playlist.shared_roster_ids.includes(r)))
    .sort((a, b) => {
      const wa = totals.get(a.id)?.seconds ?? 0, wb = totals.get(b.id)?.seconds ?? 0;
      return (wa > 0 ? 1 : 0) - (wb > 0 ? 1 : 0) || wb - wa || a.name.localeCompare(b.name);
    }), [players, playlist.shared_roster_ids.join(","), totals]);
  const watched = audience.filter(p => (totals.get(p.id)?.seconds ?? 0) > 0).length;

  async function save(ids: string[]) {
    setBusy(true); setErr(null);
    const { error } = await sharePlaylist(playlist.id, ids, note);
    setBusy(false);
    if (error) { setErr(error); return; }
    onChanged({ ...playlist, shared_roster_ids: ids, player_note: note.trim() || null, shared_at: ids.length ? new Date().toISOString() : null });
  }

  return (
    <div style={box}>
      <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>
        {shared ? `✓ Shared · ${playlist.shared_roster_ids.map(teamName).join(", ")}` : "Share with players"}
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
        {teams.map(t => {
          const on = picked.includes(t.id);
          return <button key={t.id} type="button" onClick={() => setPicked(p => on ? p.filter(x => x !== t.id) : [...p, t.id])} style={chip(on)}>{t.name}</button>;
        })}
      </div>
      <input value={note} onChange={e => setNote(e.target.value)} maxLength={200} placeholder="Note for players (optional): watch these before Friday"
        style={{ ...field, width: "100%", marginBottom: 8 }} />
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        <button type="button" disabled={busy || !picked.length || !hasClips} onClick={() => save(picked)} style={btn("main", busy || !picked.length || !hasClips)}>
          {busy ? "Saving…" : shared ? "Save" : "Share"}
        </button>
        {shared && <button type="button" disabled={busy} onClick={() => save([])} style={btn()}>Stop sharing</button>}
      </div>
      {!hasClips && <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 6 }}>Add a clip first.</div>}
      {err && <div style={{ fontSize: 12, color: "#c0392b", marginTop: 6 }}>{err}</div>}

      {shared && audience.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}>Who's watched · {watched} of {audience.length}</div>
          {audience.map(p => {
            const t = totals.get(p.id);
            const seen = !!t && t.seconds > 0;
            return (
              <div key={p.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12.5, padding: "3px 0", borderTop: "1px solid var(--border)" }}>
                <span style={{ color: seen ? "var(--text)" : "var(--muted)" }}>{p.name}</span>
                <span style={{ color: "var(--muted)" }}>{seen ? `${formatDuration(t!.seconds)} watched · ${formatWhen(t!.last)}` : "not yet"}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
