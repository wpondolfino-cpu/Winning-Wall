// src/components/film/SheetFilm.tsx
// On a scout sheet, under its header:
//   🎬 Games (coaches): the team's games with film. Tap one to open the watch
//     screen on it -- video, this sheet beside it, clip bar under it.
//     Hudl / Drive / NFHS links open in their own app.
//   ▶ Clips (everyone; players see it on published sheets): the team's clip
//     playlists, with ▶ Play all.

import { useEffect, useState } from "react";
import { getTeamFilms, type TeamFilmRow } from "../../lib/watchScout";
import { videoInfo } from "../../lib/scoutingCalendar";
import PlaylistsForPlayers from "./PlaylistsForPlayers";

export type SheetFilmPanel = "games" | "clips" | null;

export function SheetFilmButtons({ canManage, open, onOpen }: {
  canManage: boolean; open: SheetFilmPanel; onOpen: (p: SheetFilmPanel) => void;
}) {
  const b = (on: boolean): React.CSSProperties => ({
    background: on ? "var(--royal)" : "var(--surface2)", color: on ? "#fff" : "var(--text)",
    border: on ? "1px solid var(--royal)" : "1px solid var(--border)", borderRadius: 8, padding: "5px 12px",
    fontSize: 12.5, fontWeight: 600, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap",
  });
  return (
    <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
      {canManage && (
        <button type="button" onClick={() => onOpen(open === "games" ? null : "games")} style={b(open === "games")}
          title="This team's games with film: open one to watch, scout and make clips">🎬 Games</button>
      )}
      <button type="button" onClick={() => onOpen(open === "clips" ? null : "clips")} style={b(open === "clips")}
        title="This team's clip playlists">▶ Clips</button>
    </span>
  );
}

export function SheetFilmPanelView({ team, panel, canManage, onOpenGame, onClose }: {
  team: string; panel: SheetFilmPanel; canManage: boolean;
  onOpenGame: (filmUrl: string) => void; onClose: () => void;
}) {
  if (!panel) return null;
  return (
    <div style={{ border: "1px solid var(--border)", borderRadius: 12, padding: "10px 12px", marginBottom: 12, background: "var(--surface2)" }}>
      <div style={{ display: "flex", alignItems: "center", marginBottom: 8 }}>
        <span style={{ fontSize: 13, fontWeight: 700 }}>{panel === "games" ? `🎬 ${team} games with film` : `▶ ${team} clips`}</span>
        <button type="button" onClick={onClose} aria-label="Close"
          style={{ marginLeft: "auto", background: "none", border: "none", color: "var(--muted)", cursor: "pointer", fontSize: 14 }}>✕</button>
      </div>
      {panel === "games"
        ? <GamesList team={team} onOpenGame={onOpenGame} />
        : <ClipsList team={team} canManage={canManage} />}
    </div>
  );
}

function GamesList({ team, onOpenGame }: { team: string; onOpenGame: (url: string) => void }) {
  const [films, setFilms] = useState<TeamFilmRow[] | null>(null);
  useEffect(() => { getTeamFilms(team).then(setFilms); }, [team]);
  if (!films) return <div style={{ fontSize: 12.5, color: "var(--muted)" }}>Loading…</div>;
  if (!films.length) return <div style={{ fontSize: 12.5, color: "var(--muted)" }}>No film of {team} yet. Add a link to one of their games on the Scouting Calendar.</div>;
  return (
    <div style={{ display: "grid", gap: 6 }}>
      {films.map(f => {
        const info = videoInfo(f.url);
        const rowStyle: React.CSSProperties = {
          display: "flex", alignItems: "center", gap: 8, width: "100%", textAlign: "left", padding: "9px 11px", borderRadius: 9,
          border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", cursor: "pointer", fontFamily: "inherit", textDecoration: "none",
        };
        const inner = (
          <>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: "block", fontSize: 13.5, fontWeight: 600 }}>{f.label}</span>
              <span style={{ display: "block", fontSize: 11.5, color: "var(--muted)" }}>{f.youtube ? "Watch, scout and clip" : `Opens in ${info.label}`}</span>
            </span>
            <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--royal-light)" }}>{f.youtube ? "▶ Open" : "↗"}</span>
          </>
        );
        return f.youtube
          ? <button key={f.id} type="button" onClick={() => onOpenGame(f.url)} style={rowStyle}>{inner}</button>
          : <a key={f.id} href={f.url} target="_blank" rel="noopener noreferrer" style={rowStyle}>{inner}</a>;
      })}
    </div>
  );
}

function ClipsList({ team, canManage }: { team: string; canManage: boolean }) {
  const [empty, setEmpty] = useState(false);
  return (
    <>
      {/* Coaches' viewing isn't counted; players' is. */}
      <PlaylistsForPlayers team={team} counted={!canManage} onLoaded={n => setEmpty(n === 0)} />
      {empty && (
        <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
          {canManage ? "No clips yet. Open a game from 🎬 Games and use the clip bar under the video." : `No clips for ${team} yet.`}
        </div>
      )}
    </>
  );
}
