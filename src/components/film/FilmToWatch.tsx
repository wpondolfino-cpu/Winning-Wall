// src/components/film/FilmToWatch.tsx
// Players: game film your coaches shared with your team, grouped by the
// team it's scouting (the next one we play first). YouTube plays here and
// counts the time it's actually playing; other links open in their own
// app and count as opened. Shows nothing when nothing's shared.

import { useEffect, useMemo, useState } from "react";
import { getMySharedFilms, filmsOfTeam, recordFilmOpen, useFilmWatchTimer, type SharedFilm } from "../../lib/filmShare";
import { getOurUpcomingGames, teamKey, videoInfo, type OurGame } from "../../lib/scoutingCalendar";
import { shortDate } from "../../lib/periods";
import { getYouTubeId } from "../../lib/youtube";
import YouTubePlayer from "./YouTubePlayer";
import PlaylistsForPlayers from "./PlaylistsForPlayers";

function FilmRow({ f, counted }: { f: SharedFilm; counted: boolean }) {
  const info = videoInfo(f.url);
  const yt = info.kind === "youtube" ? getYouTubeId(f.url) : null;
  const [open, setOpen] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useFilmWatchTimer(open && yt ? f.id : null, counted, () => playing);
  return (
    <div style={{ border: "1px solid var(--border)", borderRadius: 10, padding: "8px 10px", background: "var(--surface2)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 13.5, fontWeight: 600 }}>{f.away_team} @ {f.home_team}{f.game_date ? ` · ${shortDate(f.game_date)}` : ""}</div>
          <div style={{ fontSize: 12, color: "var(--muted)" }}>
            {info.label}{f.note ? ` · ${f.note}` : ""}
          </div>
          {f.player_note && <div style={{ fontSize: 12.5, marginTop: 2 }}>📝 {f.player_note}</div>}
        </div>
        {yt ? (
          <button type="button" onClick={() => setOpen(o => !o)}
            style={{ fontSize: 12.5, fontWeight: 600, padding: "6px 12px", borderRadius: 8, border: "none", background: "var(--royal)", color: "#fff", cursor: "pointer", fontFamily: "inherit" }}>
            {open ? "Close" : "▶ Watch"}
          </button>
        ) : (
          <a href={f.url} target="_blank" rel="noopener noreferrer" onClick={() => { if (counted) recordFilmOpen(f.id); }}
            style={{ fontSize: 12.5, fontWeight: 600, padding: "6px 12px", borderRadius: 8, background: "var(--royal)", color: "#fff", textDecoration: "none" }}>
            Watch in {info.label} ↗
          </a>
        )}
      </div>
      {open && yt && (
        <div style={{ marginTop: 8 }}>
          <YouTubePlayer videoId={yt} autoplay onPlayingChange={setPlaying} onError={setErr} />
          {err && (
            <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>
              {err} <a href={f.url} target="_blank" rel="noopener noreferrer">Open in YouTube ↗</a>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * team: only films of this team (on its scout sheet). counted: false for
 * coaches looking at the player view, so their viewing isn't recorded.
 */
export default function FilmToWatch({ team, counted = true }: { team?: string; counted?: boolean }) {
  const [films, setFilms] = useState<SharedFilm[] | null>(null);
  const [ours, setOurs] = useState<Map<string, OurGame[]>>(new Map());
  useEffect(() => {
    getMySharedFilms().then(setFilms).catch(() => setFilms([]));
    getOurUpcomingGames().then(setOurs).catch(() => undefined);
  }, []);

  // Group by the team being scouted: the side of the game we play next.
  const groups = useMemo(() => {
    if (!films) return [];
    const list = team ? filmsOfTeam(films, team) : films;
    const by = new Map<string, { name: string; next: OurGame | null; films: SharedFilm[] }>();
    for (const f of list) {
      const sides = [f.away_team, f.home_team];
      const scouted = team ?? sides.find(s => ours.has(teamKey(s))) ?? f.away_team;
      const k = teamKey(scouted);
      const g = by.get(k) ?? { name: scouted, next: ours.get(k)?.[0] ?? null, films: [] };
      g.films.push(f);
      by.set(k, g);
    }
    return [...by.values()].sort((a, b) => (a.next?.game_date ?? "9999").localeCompare(b.next?.game_date ?? "9999") || a.name.localeCompare(b.name));
  }, [films, ours, team]);

  if (!films || (!groups.length && !team)) return <PlaylistsForPlayers counted={counted} team={team} />;
  return (
    <div style={{ marginBottom: 16 }}>
      <PlaylistsForPlayers counted={counted} team={team} />
      {groups.length > 0 && (
        <>
          <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 6 }}>🎬 Film to watch</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {groups.map(g => (
              <div key={g.name}>
                <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 4 }}>
                  {g.name}{g.next ? ` · we play them ${shortDate(g.next.game_date)}` : ""}
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {g.films.map(f => <FilmRow key={f.id} f={f} counted={counted} />)}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
