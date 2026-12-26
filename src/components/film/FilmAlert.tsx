// src/components/film/FilmAlert.tsx
// Players' Scout page: instead of listing every shared film above the
// opponents, a short alert names the teams with film to watch, and each
// opponent row gets a 🎬 badge. The films themselves are on the team's page.
//   useFilmByTeam()  -- what's shared, by team, and what's still unwatched
//   <FilmAlert>      -- the alert ("Film to watch: Cambridge · 2 new")
//   <FilmBadge>      -- the badge on an opponent row
// Film for a team that isn't in the opponents list (and playlists not
// tied to a team) opens right in the alert.

import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "../../lib/supabase";
import { getMySharedFilms } from "../../lib/filmShare";
import { getPlaylists } from "../../lib/filmClips";
import { teamKey, shortTeamName } from "../../lib/scoutingCalendar";
import FilmToWatch from "./FilmToWatch";
import PlaylistsForPlayers from "./PlaylistsForPlayers";

export interface TeamFilm { key: string; name: string; total: number; unwatched: number }

/** Shared films and playlists, counted by team. refresh() after watching. */
export function useFilmByTeam(enabled: boolean, opponentNames: string[]) {
  const oppKeys = opponentNames.map(teamKey).sort().join("|");
  const [byTeam, setByTeam] = useState<Map<string, TeamFilm>>(new Map());
  const [untagged, setUntagged] = useState({ total: 0, unwatched: 0 });

  const refresh = useCallback(async () => {
    if (!enabled) return;
    const [films, lists, watch] = await Promise.all([
      getMySharedFilms(),
      getPlaylists().then(ls => ls.filter(p => p.shared_roster_ids.length > 0)),
      (async () => { const r = await supabase.from("film_watch_time").select("video_id, playlist_id, seconds, opens"); return (r.data ?? []) as any[]; })(),
    ]);
    const seen = new Set(watch.filter(w => (w.seconds ?? 0) > 0 || (w.opens ?? 0) > 0).flatMap(w => [w.video_id, w.playlist_id]).filter(Boolean));
    const m = new Map<string, TeamFilm>();
    const add = (team: string, watched: boolean) => {
      const key = teamKey(team);
      if (!key || key === "tba") return;
      const t = m.get(key) ?? { key, name: shortTeamName(team), total: 0, unwatched: 0 };
      t.total++; if (!watched) t.unwatched++;
      m.set(key, t);
    };
    // A film counts for the team(s) in it that are on the opponents list ("BC @ Cambridge"
    // is Cambridge film, not BC). If neither team is on the list, both show.
    const opp = new Set(oppKeys.split("|").filter(Boolean));
    for (const f of films) {
      const teams = [f.away_team, f.home_team];
      const ours = teams.filter(t => opp.has(teamKey(t)));
      for (const t of ours.length ? ours : teams) add(t, seen.has(f.id));
    }
    let ut = { total: 0, unwatched: 0 };
    for (const p of lists) {
      if (p.opponent) add(p.opponent, seen.has(p.id));
      else ut = { total: ut.total + 1, unwatched: ut.unwatched + (seen.has(p.id) ? 0 : 1) };
    }
    setByTeam(m); setUntagged(ut);
  }, [enabled, oppKeys]);

  useEffect(() => { refresh(); }, [refresh]);
  return { byTeam, untagged, refresh };
}

const pill = (strong: boolean): React.CSSProperties => ({
  fontSize: 11.5, fontWeight: 700, padding: "2px 8px", borderRadius: 999, whiteSpace: "nowrap",
  background: strong ? "var(--royal)" : "var(--surface1, var(--surface))", color: strong ? "#fff" : "var(--muted)",
  border: strong ? "1px solid var(--royal)" : "1px solid var(--border)",
});

/** On an opponent row: "🎬 2 new" (blue) or "🎬 2" once all watched. */
export function FilmBadge({ film }: { film?: TeamFilm }) {
  if (!film || !film.total) return null;
  return <span style={{ ...pill(film.unwatched > 0), marginLeft: "auto" }}>🎬 {film.unwatched > 0 ? `${film.unwatched} new` : film.total}</span>;
}

/**
 * Above the opponents: which teams have film nobody's watched yet. Tapping a
 * team opens its page (onOpen). Teams not in the opponents list, and
 * playlists with no team, open right here.
 */
export function FilmAlert<O extends { id: string; name: string }>({ byTeam, untagged, opponents, onOpen }: {
  byTeam: Map<string, TeamFilm>; untagged: { total: number; unwatched: number };
  opponents: O[]; onOpen: (o: O) => void;
}) {
  const [inline, setInline] = useState<string | null>(null);
  const oppByKey = useMemo(() => new Map(opponents.map(o => [teamKey(o.name), o])), [opponents]);
  // Only teams with something new; a team we don't have a page for still shows if it has film.
  const teams = [...byTeam.values()].filter(t => t.unwatched > 0).sort((a, b) => b.unwatched - a.unwatched || a.name.localeCompare(b.name));
  if (!teams.length && !untagged.unwatched) return null;

  return (
    <div style={{ marginBottom: 12, padding: "10px 12px", borderRadius: 12, border: "1px solid var(--royal)", background: "rgba(26,63,168,0.08)" }}>
      <div style={{ fontSize: 13.5, fontWeight: 700, marginBottom: 6 }}>🎬 Film to watch</div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {teams.map(t => {
          const o = oppByKey.get(t.key);
          return (
            <button key={t.key} type="button" onClick={() => o ? onOpen(o) : setInline(inline === t.key ? null : t.key)}
              style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 600, padding: "5px 10px", borderRadius: 999, cursor: "pointer", fontFamily: "inherit",
                border: "1px solid var(--border)", background: inline === t.key ? "var(--surface2)" : "var(--surface)", color: "var(--text)" }}>
              {o?.name ?? t.name} <span style={pill(true)}>{t.unwatched} new</span>
            </button>
          );
        })}
        {untagged.unwatched > 0 && (
          <button type="button" onClick={() => setInline(inline === "__clips" ? null : "__clips")}
            style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 600, padding: "5px 10px", borderRadius: 999, cursor: "pointer", fontFamily: "inherit",
              border: "1px solid var(--border)", background: inline === "__clips" ? "var(--surface2)" : "var(--surface)", color: "var(--text)" }}>
            Clip playlists <span style={pill(true)}>{untagged.unwatched} new</span>
          </button>
        )}
      </div>
      {inline && (
        <div style={{ marginTop: 10 }}>
          {inline === "__clips"
            ? <PlaylistsForPlayers untaggedOnly />
            : <FilmToWatch team={byTeam.get(inline)?.name ?? inline} />}
        </div>
      )}
    </div>
  );
}
