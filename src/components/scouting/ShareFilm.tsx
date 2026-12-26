// src/components/scouting/ShareFilm.tsx
// On a Scouting calendar film link: share it with the teams you pick (with
// a note for players), and see who's watched it. YouTube shows real watch
// time; Hudl / Drive / NFHS show who opened it and when.

import { useEffect, useMemo, useState } from "react";
import { supabase } from "../../lib/supabase";
import { getRosters, type RosterWithCount } from "../../lib/practicePlanner";
import { shareFilm, getFilmWatch, filmTotalsByPlayer, type FilmWatchRow } from "../../lib/filmShare";
import { formatDuration, formatWhen } from "../../lib/playViewTime";

interface Player { id: string; name: string; home_roster_id: string | null; extra_roster_ids: string[] | null }

export default function ShareFilm({ videoId, sharedRosterIds, playerNote, isYouTube, onSaved }: {
  videoId: string;
  sharedRosterIds: string[];
  playerNote: string | null;
  isYouTube: boolean;
  onSaved: (rosterIds: string[], note: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [teams, setTeams] = useState<RosterWithCount[]>([]);
  const [picked, setPicked] = useState<string[]>(sharedRosterIds);
  const [note, setNote] = useState(playerNote ?? "");
  const [players, setPlayers] = useState<Player[]>([]);
  const [watch, setWatch] = useState<FilmWatchRow[]>([]);
  const [busy, setBusy] = useState(false);
  const shared = sharedRosterIds.length > 0;

  useEffect(() => {
    if (!open) return;
    getRosters().then(setTeams).catch(() => undefined);
    supabase.from("profiles").select("id, name, home_roster_id, extra_roster_ids").eq("role", "player")
      .then(({ data }) => setPlayers((data ?? []) as Player[]));
    if (shared) getFilmWatch(videoId).then(setWatch);
  }, [open, videoId, shared]);
  useEffect(() => { setPicked(sharedRosterIds); setNote(playerNote ?? ""); }, [sharedRosterIds.join(","), playerNote]);

  const teamName = (id: string) => teams.find(t => t.id === id)?.name ?? "a team";
  const label = shared ? `Shared · ${sharedRosterIds.map(teamName).join(", ") || "players"}` : "Share with players";

  // Players on the shared teams, who hasn't watched first.
  const totals = useMemo(() => filmTotalsByPlayer(watch), [watch]);
  const audience = useMemo(() => players
    .filter(p => [p.home_roster_id, ...(p.extra_roster_ids ?? [])].some(r => r && sharedRosterIds.includes(r)))
    .sort((a, b) => {
      const ta = totals.get(a.id), tb = totals.get(b.id);
      const wa = ta ? (isYouTube ? ta.seconds : ta.opens) : 0, wb = tb ? (isYouTube ? tb.seconds : tb.opens) : 0;
      return (wa > 0 ? 1 : 0) - (wb > 0 ? 1 : 0) || wb - wa || a.name.localeCompare(b.name);
    }), [players, sharedRosterIds.join(","), totals, isYouTube]);
  const watchedCount = audience.filter(p => (totals.get(p.id)?.opens ?? 0) > 0 || (totals.get(p.id)?.seconds ?? 0) > 0).length;

  async function save(ids: string[]) {
    setBusy(true);
    const { error } = await shareFilm(videoId, ids, note);
    setBusy(false);
    if (error) { alert(error.includes("shared_roster_ids") ? "Run SQL 243 in Supabase first, then try again." : error); return; }
    onSaved(ids, note.trim() || null);
    if (!ids.length) setOpen(false);
  }

  const chip = (on: boolean): React.CSSProperties => ({
    fontSize: 11.5, padding: "3px 10px", borderRadius: 999, cursor: "pointer", fontFamily: "inherit",
    border: `1px solid ${on ? "#2f9e5a" : "var(--border)"}`, background: on ? "#2f9e5a" : "transparent", color: on ? "#fff" : "var(--text)",
  });

  return (
    <>
      <button type="button" onClick={() => setOpen(o => !o)} style={chip(shared)} title="Let players on the teams you pick watch this film">
        {shared ? "✓ " : "👥 "}{label}
      </button>
      {open && (
        <div style={{ flexBasis: "100%", marginTop: 6, padding: "10px 12px", borderRadius: 10, border: "1px solid var(--border)", background: "var(--surface1, var(--surface))" }}>
          <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>Share with</div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
            {teams.map(t => {
              const on = picked.includes(t.id);
              return <button key={t.id} type="button" onClick={() => setPicked(p => on ? p.filter(x => x !== t.id) : [...p, t.id])} style={chip(on)}>{t.name}</button>;
            })}
          </div>
          <input value={note} onChange={e => setNote(e.target.value)} maxLength={200}
            placeholder="Note for players (optional): watch their press breaks, 2nd quarter"
            style={{ width: "100%", boxSizing: "border-box", fontSize: 12.5, padding: "6px 9px", borderRadius: 7, border: "1px solid var(--border)", background: "var(--surface2)", color: "var(--text)", fontFamily: "inherit", marginBottom: 8 }} />
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button type="button" disabled={busy || !picked.length} onClick={() => save(picked)}
              style={{ ...chip(true), background: "var(--royal)", borderColor: "var(--royal)", opacity: picked.length ? 1 : 0.5 }}>
              {busy ? "Saving…" : shared ? "Save" : "Share"}
            </button>
            {shared && <button type="button" disabled={busy} onClick={() => save([])} style={chip(false)}>Stop sharing</button>}
            <button type="button" onClick={() => setOpen(false)} style={chip(false)}>Close</button>
          </div>
          {!isYouTube && (
            <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 6 }}>
              This link opens outside the app, so you'll see who opened it and when, not minutes. A YouTube link (Unlisted is fine) gets real watch time.
            </div>
          )}

          {shared && audience.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}>Who's watched · {watchedCount} of {audience.length}</div>
              {audience.map(p => {
                const t = totals.get(p.id);
                const seen = t && (t.seconds > 0 || t.opens > 0);
                return (
                  <div key={p.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12.5, padding: "3px 0", borderTop: "1px solid var(--border)" }}>
                    <span style={{ color: seen ? "var(--text)" : "var(--muted)" }}>{p.name}</span>
                    <span style={{ color: "var(--muted)" }}>
                      {!seen ? "not yet"
                        : isYouTube ? `${formatDuration(t!.seconds)} watched · ${formatWhen(t!.last)}`
                        : `opened ${t!.opens}× · ${formatWhen(t!.last)}`}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </>
  );
}
