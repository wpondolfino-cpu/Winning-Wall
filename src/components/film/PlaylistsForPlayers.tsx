// src/components/film/PlaylistsForPlayers.tsx
// Players: clip playlists a coach shared with their team (SQL 244), on the
// Scout page. With team set (an opponent's scout sheet), only playlists
// about that team. "▶ Play all" plays the clips back to back.

import { useEffect, useState } from "react";
import { clock, getPlaylists, getClips, playlistsOfTeam, type FilmPlaylist, type FilmClip } from "../../lib/filmClips";
import PlaylistPlayer from "./PlaylistPlayer";

/** includeUnshared: coaches, on a team's page -- their playlists about that team whether shared yet or not. */
export default function PlaylistsForPlayers({ team, counted = true, untaggedOnly = false, includeUnshared = false, onLoaded }: { team?: string; counted?: boolean; untaggedOnly?: boolean; includeUnshared?: boolean; onLoaded?: (count: number) => void }) {
  const [lists, setLists] = useState<FilmPlaylist[] | null>(null);
  const [clips, setClips] = useState<Record<string, FilmClip[]>>({});
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    getPlaylists().then(async all => {
      // The database only hands players the playlists they can see: shared with
      // their team, or the team's scout sheet is published (SQL 246).
      const mine = all;
      const shown = team ? playlistsOfTeam(mine, team) : untaggedOnly ? mine.filter(p => !p.opponent) : mine;
      setLists(shown);
      onLoaded?.(shown.length);
      const entries = await Promise.all(shown.map(async p => [p.id, await getClips(p.id)] as const));
      setClips(Object.fromEntries(entries));
    });
  }, [team, untaggedOnly, includeUnshared]);

  if (!lists || !lists.length) return null;
  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>🎬 Clip playlists</div>
      <div style={{ display: "grid", gap: 8 }}>
        {lists.map(p => {
          const cs = clips[p.id] ?? [];
          const total = cs.reduce((t, c) => t + (c.end_seconds - c.start_seconds), 0);
          const isOpen = open === p.id;
          return (
            <div key={p.id} style={{ border: "1px solid var(--border)", borderRadius: 12, padding: 10, background: "var(--surface)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 700 }}>{p.title}</div>
                  <div style={{ fontSize: 12, color: "var(--muted)" }}>
                    {cs.length} clip{cs.length === 1 ? "" : "s"}{cs.length ? ` · ${clock(total)}` : ""}{!team && p.opponent ? ` · ${p.opponent}` : ""}
                    {includeUnshared && (p.shared_roster_ids.length ? " · shared" : " · not shared yet (Clips tab)")}
                  </div>
                </div>
                <button type="button" disabled={!cs.length} onClick={() => setOpen(isOpen ? null : p.id)}
                  style={{ fontSize: 12.5, fontWeight: 600, padding: "6px 12px", borderRadius: 8, cursor: cs.length ? "pointer" : "default", fontFamily: "inherit",
                    border: "1px solid var(--royal)", background: isOpen ? "var(--surface2)" : "var(--royal)", color: isOpen ? "var(--text)" : "#fff", opacity: cs.length ? 1 : 0.5 }}>
                  {isOpen ? "Close" : "▶ Play all"}
                </button>
              </div>
              {p.player_note && <div style={{ fontSize: 12.5, marginTop: 6, padding: "6px 9px", borderRadius: 8, background: "var(--surface2)" }}>📝 {p.player_note}</div>}
              {isOpen && <div style={{ marginTop: 8 }}><PlaylistPlayer playlistId={p.id} clips={cs} counted={counted} /></div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
