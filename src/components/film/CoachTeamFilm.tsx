// src/components/film/CoachTeamFilm.tsx
// Coaches, on a team's Scout page: everything film for that team in one
// place. Every film of the team from the Scouting calendar (shared or not):
// ▶ Watch opens Watch & scout -- the video with this team's scout sheet
// beside it and the clip bar under it. Sharing a whole film with players
// stays on each film. Then the team's clip playlists (TeamPlaylists).

import { useEffect, useState } from "react";
import { getTeamFilms, type TeamFilmRow } from "../../lib/watchScout";
import { videoInfo } from "../../lib/scoutingCalendar";
import ShareFilm from "../scouting/ShareFilm";
import TeamPlaylists from "./TeamPlaylists";

const small = (main = false): React.CSSProperties => ({
  fontSize: 12.5, fontWeight: 600, padding: "5px 11px", borderRadius: 8, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap",
  border: `1px solid ${main ? "var(--royal)" : "var(--border)"}`, background: main ? "var(--royal)" : "var(--surface)", color: main ? "#fff" : "var(--text)",
  textDecoration: "none", display: "inline-block",
});

export default function CoachTeamFilm({ team, opponentId, published, onWatch }: {
  team: string;
  opponentId: string | null;
  /** The team has a published scout sheet. */
  published: boolean;
  /** Open Watch & scout on this film (null = the team's newest film / where you left off). */
  onWatch: (filmUrl: string | null) => void;
}) {
  const [films, setFilms] = useState<TeamFilmRow[] | null>(null);
  useEffect(() => { setFilms(null); getTeamFilms(team).then(setFilms); }, [team]);

  if (!films) return null;
  return (
    <div style={{ marginBottom: 18 }}>
      <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 6 }}>🎬 Film</div>
      {films.length === 0 ? (
        <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 8 }}>
          No film of {team} yet. Add a link to one of their games on the Scouting Calendar.
        </div>
      ) : (
        <div style={{ display: "grid", gap: 8 }}>
          {films.map(f => {
            const info = videoInfo(f.url);
            return (
              <div key={f.id} style={{ border: "1px solid var(--border)", borderRadius: 10, padding: "8px 10px", background: "var(--surface2)" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <div style={{ flex: 1, minWidth: 180 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>{f.label}</div>
                    <div style={{ fontSize: 12, color: "var(--muted)" }}>{info.label}{f.youtube ? " · watch, scout and clip" : ""}</div>
                  </div>
                  {f.youtube
                    ? <button type="button" onClick={() => onWatch(f.url)} style={small(true)}>▶ Watch</button>
                    : <a href={f.url} target="_blank" rel="noopener noreferrer" style={small(true)}>Open in {info.label} ↗</a>}
                </div>
                <div style={{ marginTop: 6 }}>
                  <ShareFilm videoId={f.id} sharedRosterIds={f.shared_roster_ids} playerNote={f.player_note} isYouTube={f.youtube}
                    onSaved={(ids, note) => setFilms(fs => (fs ?? []).map(x => x.id === f.id ? { ...x, shared_roster_ids: ids, player_note: note, shared_at: ids.length ? new Date().toISOString() : null } : x))} />
                </div>
              </div>
            );
          })}
        </div>
      )}
      <TeamPlaylists team={team} opponentId={opponentId} published={published}
        onAddClips={() => onWatch(films.find(f => f.youtube)?.url ?? null)} />
    </div>
  );
}
