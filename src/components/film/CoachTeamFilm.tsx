// src/components/film/CoachTeamFilm.tsx
// Coaches, on a team's Scout page: every film of that team from the
// Scouting calendar (shared or not), the same place players see theirs.
// Each film: ▶ Watch here (not counted as watch time), 📝 Watch & scout,
// ✂ Make clips (YouTube), and sharing with "who's watched". Then the
// team's clip playlists.

import { useEffect, useState } from "react";
import { getTeamFilms, type TeamFilmRow } from "../../lib/watchScout";
import { getYouTubeId } from "../../lib/youtube";
import { videoInfo } from "../../lib/scoutingCalendar";
import YouTubePlayer from "./YouTubePlayer";
import ShareFilm from "../scouting/ShareFilm";
import PlaylistsForPlayers from "./PlaylistsForPlayers";
import type { ClipSource } from "./ClipsManager";

const small = (main = false): React.CSSProperties => ({
  fontSize: 12.5, fontWeight: 600, padding: "5px 11px", borderRadius: 8, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap",
  border: `1px solid ${main ? "var(--royal)" : "var(--border)"}`, background: main ? "var(--royal)" : "var(--surface)", color: main ? "#fff" : "var(--text)",
  textDecoration: "none", display: "inline-block",
});

export default function CoachTeamFilm({ team, onWatchAndScout, onMakeClips }: {
  team: string;
  onWatchAndScout: (filmUrl: string) => void;
  onMakeClips?: (film: ClipSource) => void;
}) {
  const [films, setFilms] = useState<TeamFilmRow[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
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
        <div style={{ display: "grid", gap: 8, marginBottom: 10 }}>
          {films.map(f => {
            const info = videoInfo(f.url);
            const yt = f.youtube ? getYouTubeId(f.url) : null;
            const isOpen = open === f.id;
            return (
              <div key={f.id} style={{ border: "1px solid var(--border)", borderRadius: 10, padding: "8px 10px", background: "var(--surface2)" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <div style={{ flex: 1, minWidth: 180 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>{f.label}</div>
                    <div style={{ fontSize: 12, color: "var(--muted)" }}>{info.label}</div>
                  </div>
                  {yt ? (
                    <>
                      <button type="button" onClick={() => setOpen(isOpen ? null : f.id)} style={small(!isOpen)}>{isOpen ? "Close" : "▶ Watch"}</button>
                      <button type="button" onClick={() => onWatchAndScout(f.url)} style={small()}>📝 Watch &amp; scout</button>
                      {onMakeClips && (
                        <button type="button" style={small()}
                          onClick={() => onMakeClips({ url: f.url, videoId: f.id, label: f.label, teams: [f.away_team, f.home_team] })}>✂ Make clips</button>
                      )}
                    </>
                  ) : (
                    <a href={f.url} target="_blank" rel="noopener noreferrer" style={small(true)}>Open in {info.label} ↗</a>
                  )}
                </div>
                {isOpen && yt && <div style={{ marginTop: 8 }}><YouTubePlayer videoId={yt} autoplay /></div>}
                <div style={{ marginTop: 6 }}>
                  <ShareFilm videoId={f.id} sharedRosterIds={f.shared_roster_ids} playerNote={f.player_note} isYouTube={f.youtube}
                    onSaved={(ids, note) => setFilms(fs => (fs ?? []).map(x => x.id === f.id ? { ...x, shared_roster_ids: ids, player_note: note, shared_at: ids.length ? new Date().toISOString() : null } : x))} />
                </div>
              </div>
            );
          })}
        </div>
      )}
      <PlaylistsForPlayers team={team} counted={false} includeUnshared />
    </div>
  );
}
