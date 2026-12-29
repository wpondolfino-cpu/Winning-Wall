// src/components/film/ClipBar.tsx
// The clip bar along the bottom of Watch & scout: pick the team's playlist,
// Start here / End here (type a time or ±2s), name it, + Add. The team gets
// a playlist named after it the first time you add a clip; "+ New
// playlist…" makes another. Uses the big video above it -- no second player.
// S and E (Watch & scout's shortcuts) call markStart / markEnd.
//
// Set: (optional, starts at "— none —") links the clip to an offense set,
// BLOB or SLOB on the scout sheet beside the video (SQL 249). "+ New
// offense set / BLOB / SLOB…" makes one, named like the clip (if one by
// that name is already there, it uses that instead of a double).

import { forwardRef, useEffect, useImperativeHandle, useState } from "react";
import type { YouTubePlayerHandle } from "./YouTubePlayer";
import { TimeBox } from "./ClipsManager";
import { addClip, clock, createPlaylist, getClips, getPlaylists, playlistsOfTeam, type FilmPlaylist } from "../../lib/filmClips";
import {
  getOpponents, createOpponent, getOffenseSets, getSpecials, createOffenseSet, createSpecial, updateOffenseSet, updateSpecial,
  type ScoutOffenseSet, type ScoutSpecial,
} from "../../lib/scoutSheets";
import { shortTeamName, teamKey } from "../../lib/scoutingCalendar";

export interface ClipBarState { playlistId: string | null; start: number | null; end: number | null; name: string }
export interface ClipBarHandle { markStart: () => void; markEnd: () => void }

const NEW = "__new";

const ClipBar = forwardRef<ClipBarHandle, {
  team: string;
  ytId: string;
  /** The Scouting calendar film it's from (kept on the clip), if any. */
  sourceVideoId: string | null;
  player: { current: YouTubePlayerHandle | null };
  dark: boolean;
  initial?: ClipBarState | null;
  onState?: (s: ClipBarState) => void;
  /** The scout sheet beside the video (for the Set menu). */
  sheetId?: string | null;
  /** A set was made or a clip linked: the scout panel should refresh. */
  onSheetChanged?: () => void;
}>(function ClipBar({ team, ytId, sourceVideoId, player, dark, initial, onState, sheetId, onSheetChanged }, ref) {
  const [opponentId, setOpponentId] = useState<string | null>(null);
  const [lists, setLists] = useState<FilmPlaylist[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [plId, setPlId] = useState<string | null>(initial?.playlistId ?? null);
  const [start, setStart] = useState<number | null>(initial?.start ?? null);
  const [end, setEnd] = useState<number | null>(initial?.end ?? null);
  const [name, setName] = useState(initial?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // "▶ Check" plays only the clip (the video stops at its end); after Add the
  // film carries on from there without that stop.
  const [checked, setChecked] = useState(false);
  // Set: menu -- the sheet's sets, BLOBs and SLOBs.
  const [sets, setSets] = useState<ScoutOffenseSet[]>([]);
  const [specials, setSpecials] = useState<ScoutSpecial[]>([]);
  const [setPick, setSetPick] = useState("");   // "", "set:<id>", "blob:<id>", "slob:<id>", "new:set" / "new:blob" / "new:slob"
  const loadSets = () => {
    if (!sheetId) return;
    getOffenseSets(sheetId).then(setSets).catch(() => {});
    getSpecials(sheetId).then(setSpecials).catch(() => {});
  };
  useEffect(loadSets, [sheetId]);

  const now = () => Math.round((player.current?.currentTime() ?? 0) * 10) / 10;
  useImperativeHandle(ref, () => ({ markStart: () => setStart(now()), markEnd: () => setEnd(now()) }));
  useEffect(() => { onState?.({ playlistId: plId, start, end, name }); }, [plId, start, end, name]);

  // This team's playlists (their team page), the one named after the team first.
  useEffect(() => {
    let off = false;
    (async () => {
      const opp = (await getOpponents().catch(() => [])).find(o => teamKey(o.name) === teamKey(team)) ?? null;
      const mine = playlistsOfTeam(await getPlaylists(), team, opp?.id ?? null)
        .sort((a, b) => (teamKey(b.title) === teamKey(team) ? 1 : 0) - (teamKey(a.title) === teamKey(team) ? 1 : 0));
      if (off) return;
      setOpponentId(opp?.id ?? null);
      setLists(mine);
      setPlId(id => id && mine.some(p => p.id === id) ? id : mine[0]?.id ?? null);
      const n = await Promise.all(mine.map(async p => [p.id, (await getClips(p.id)).length] as const));
      if (!off) setCounts(Object.fromEntries(n));
    })();
    return () => { off = true; };
  }, [team]);

  async function ensureOpponent(): Promise<string | null> {
    if (opponentId) return opponentId;
    try { const o = await createOpponent(shortTeamName(team)); setOpponentId(o.id); return o.id; } catch { return null; }
  }
  async function newPlaylist(title: string): Promise<string | null> {
    const oid = await ensureOpponent();
    const { playlist, error } = await createPlaylist(title, shortTeamName(team), oid);
    if (error || !playlist) { setMsg({ ok: false, text: error ?? "Couldn't make the playlist." }); return null; }
    setLists(ls => [...(ls ?? []), playlist]);
    setCounts(c => ({ ...c, [playlist.id]: 0 }));
    setPlId(playlist.id);
    return playlist.id;
  }

  /** Link the new clip to the picked set (making it first, named after the clip, for "+ New"). Returns the set's name. */
  async function linkToSet(clipId: string, clipName: string): Promise<string> {
    const [what, ref] = setPick.split(":");
    if (what === "new") {
      const kind = ref as "set" | "blob" | "slob";
      // The new set takes the clip's name -- no pop-up. (A clip always has
      // a name: + Add needs one.) Same name as a set already there = that set.
      const nm = clipName.trim();
      if (!nm) return "";
      const same = (x: { call_name: string }) => x.call_name.trim().toLowerCase() === nm.toLowerCase();
      if (kind === "set") {
        const s = sets.find(same) ?? await createOffenseSet(sheetId!, nm);
        await updateOffenseSet(s.id, { linked_clip_ids: [...(s.linked_clip_ids ?? []), clipId] } as any);
        setSetPick(`set:${s.id}`);
      } else {
        const s = specials.find(x => x.kind === kind && same(x)) ?? await createSpecial(sheetId!, kind, nm);
        await updateSpecial(s.id, { linked_clip_ids: [...(s.linked_clip_ids ?? []), clipId] } as any);
        setSetPick(`${kind}:${s.id}`);
      }
      loadSets(); onSheetChanged?.();
      return nm;
    }
    if (what === "set") {
      const s = sets.find(x => x.id === ref); if (!s) return "";
      await updateOffenseSet(s.id, { linked_clip_ids: [...(s.linked_clip_ids ?? []), clipId] } as any);
      loadSets(); onSheetChanged?.();
      return s.call_name;
    }
    const s = specials.find(x => x.id === ref); if (!s) return "";
    await updateSpecial(s.id, { linked_clip_ids: [...(s.linked_clip_ids ?? []), clipId] } as any);
    loadSets(); onSheetChanged?.();
    return s.call_name;
  }

  const ok = start != null && end != null && end > start && end - start <= 900 && name.trim().length > 0;
  const problem = start != null && end != null && end <= start ? "End has to be after the start."
    : start != null && end != null && end - start > 900 ? "Keep a clip under 15 minutes." : null;

  async function add() {
    if (!ok || busy) return;
    setBusy(true); setMsg(null);
    const id = plId ?? await newPlaylist(shortTeamName(team));
    if (!id) { setBusy(false); return; }
    const added = await addClip(id, { youtube_id: ytId, start_seconds: start!, end_seconds: end!, title: name, note: null, source_video_id: sourceVideoId }, counts[id] ?? 0);
    setBusy(false);
    if (added.error) { setMsg({ ok: false, text: added.error }); return; }
    setCounts(c => ({ ...c, [id]: (c[id] ?? 0) + 1 }));
    let linkedTo = "", linkErr = "";
    if (setPick && sheetId && added.id) {
      try { linkedTo = await linkToSet(added.id, name.trim()); }
      catch (e: any) { linkErr = `Clip saved, but couldn't link it to the set: ${e?.message ?? "error"}${/linked_clip_ids/.test(e?.message ?? "") ? ". Run SQL 249 first." : ""}`; }
    }
    setMsg(linkErr ? { ok: false, text: linkErr } : { ok: true, text: `Added "${name.trim()}"${linkedTo ? ` and linked it to ${linkedTo}` : ""}` });
    setName(""); setStart(end); setEnd(null);
    if (checked) { player.current?.load(ytId, end!); setChecked(false); }
    setTimeout(() => setMsg(null), 2500);
  }

  const c = dark
    ? { bg: "rgba(20,20,20,0.97)", line: "#333", text: "#fff", muted: "#aaa", field: "#111", border: "#555" }
    : { bg: "var(--surface)", line: "var(--border)", text: "var(--text)", muted: "var(--muted)", field: "var(--surface2)", border: "var(--border)" };
  const b = (kind: "start" | "end" | "go" | "plain", off = false): React.CSSProperties => ({
    fontSize: 12.5, fontWeight: 600, padding: "5px 10px", borderRadius: 8, fontFamily: "inherit", whiteSpace: "nowrap",
    cursor: off ? "default" : "pointer", opacity: off ? 0.5 : 1,
    border: kind === "plain" ? `1px solid ${c.border}` : "none",
    background: kind === "start" ? "#2f9e5a" : kind === "end" || kind === "go" ? "var(--royal)" : "transparent",
    color: kind === "plain" ? c.text : "#fff",
  });
  const marker = (w: "s" | "e") => {
    const v = w === "s" ? start : end;
    const set = w === "s" ? setStart : setEnd;
    const nudge = (d: number) => set(x => { const n = Math.max(0, (x ?? now()) + d); player.current?.seekTo(n); return n; });
    return (
      <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
        <button type="button" title={w === "s" ? "Start here (S)" : "End here (E)"} style={b(w === "s" ? (v != null ? "start" : "go") : (v != null ? "start" : "end"))} onClick={() => set(now())}>
          {w === "s" ? "Start here" : "End here"}
        </button>
        <TimeBox value={v} dark={dark} onSet={sec => { set(sec); player.current?.seekTo(sec); }} />
        <button type="button" disabled={v == null} style={{ ...b("plain", v == null), padding: "5px 7px" }} onClick={() => nudge(-2)}>−2s</button>
        <button type="button" disabled={v == null} style={{ ...b("plain", v == null), padding: "5px 7px" }} onClick={() => nudge(2)}>+2s</button>
      </span>
    );
  };

  return (
    <div style={{ background: c.bg, borderTop: `1px solid ${c.line}`, padding: "8px 10px", display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", color: c.text }}>
      <select value={plId ?? ""} aria-label="Playlist"
        onChange={async e => {
          if (e.target.value !== NEW) { setPlId(e.target.value || null); return; }
          const t = window.prompt("Name the new playlist:", `${shortTeamName(team)} `)?.trim();
          if (t) await newPlaylist(t);
        }}
        style={{ fontSize: 12.5, padding: "5px 7px", borderRadius: 8, border: `1px solid ${c.border}`, background: c.field, color: c.text, fontFamily: "inherit", maxWidth: 220 }}>
        {lists !== null && lists.length === 0 && <option value="">{shortTeamName(team)} (made with your first clip)</option>}
        {(lists ?? []).map(p => <option key={p.id} value={p.id}>{p.title} · {counts[p.id] ?? 0}</option>)}
        <option value={NEW}>+ New playlist…</option>
      </select>
      {marker("s")}
      {marker("e")}
      <input value={name} onChange={e => setName(e.target.value)} maxLength={80} placeholder="Clip name"
        onKeyDown={e => { if (e.key === "Enter") add(); }}
        style={{ flex: "1 1 130px", minWidth: 110, fontSize: 13, padding: "6px 9px", borderRadius: 8, border: `1px solid ${c.border}`, background: c.field, color: c.text, fontFamily: "inherit" }} />
      {sheetId && (
        <select value={setPick} onChange={e => setSetPick(e.target.value)} aria-label="Link to a set"
          title="Also link this clip to a set on the scout sheet"
          style={{ fontSize: 12.5, padding: "5px 7px", borderRadius: 8, border: `1px solid ${setPick ? "var(--royal-light)" : c.border}`, background: c.field, color: c.text, fontFamily: "inherit", maxWidth: 200 }}>
          <option value="">Set: — none —</option>
          {sets.length > 0 && <optgroup label="Offense sets">{sets.map(s => <option key={s.id} value={`set:${s.id}`}>Set: {s.call_name || "(no name)"}</option>)}</optgroup>}
          {specials.some(s => s.kind === "blob") && <optgroup label="BLOBs">{specials.filter(s => s.kind === "blob").map(s => <option key={s.id} value={`blob:${s.id}`}>BLOB: {s.call_name || "(no name)"}</option>)}</optgroup>}
          {specials.some(s => s.kind === "slob") && <optgroup label="SLOBs">{specials.filter(s => s.kind === "slob").map(s => <option key={s.id} value={`slob:${s.id}`}>SLOB: {s.call_name || "(no name)"}</option>)}</optgroup>}
          <optgroup label="New">
            <option value="new:set">+ New offense set (clip's name)</option>
            <option value="new:blob">+ New BLOB (clip's name)</option>
            <option value="new:slob">+ New SLOB (clip's name)</option>
          </optgroup>
        </select>
      )}
      <button type="button" disabled={start == null || end == null || end <= start} style={b("plain", start == null || end == null || end <= start)}
        title="Play just this clip" onClick={() => { if (start != null && end != null) { player.current?.load(ytId, start, end); setChecked(true); } }}>▶ Check</button>
      <button type="button" disabled={!ok || busy} style={b("go", !ok || busy)} onClick={add}>{busy ? "Adding…" : "+ Add"}</button>
      {(problem || msg) && (
        <span style={{ flexBasis: "100%", fontSize: 12, fontWeight: 600, color: problem || (msg && !msg.ok) ? "#e57373" : "#4caf72" }}>
          {problem ?? (msg!.ok ? `✓ ${msg!.text}. Next clip starts at ${clock(start ?? 0)}.` : msg!.text)}
        </span>
      )}
    </div>
  );
});

export default ClipBar;
