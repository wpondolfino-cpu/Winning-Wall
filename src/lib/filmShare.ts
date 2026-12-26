// src/lib/filmShare.ts
// Scouting film shared with players (SQL 243), and how much they watch.
//
// A coach shares one film link from the Scouting calendar with the teams
// they pick, with an optional note. Players on those teams see it under
// "Film to watch" on their Scouting tab (and on that team's scout sheet).
//
// Watching:
//   YouTube plays inside the app, and only seconds actually PLAYING count
//     (useFilmWatchTimer). Paused or left sitting doesn't count.
//   Hudl / Drive / NFHS open somewhere else, so all the app can know is
//     that they opened it (recordFilmOpen).
// Time goes through record_film_watch(), which only counts a film shared
// with the player's team and caps each send.

import { useRef } from "react";
import { supabase } from "./supabase";
import { useActiveTimer } from "./playViewTime";
import { shortTeamName, teamKey } from "./scoutingCalendar";

function localDay(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// ── Coaches: sharing ────────────────────────────────────────

export async function shareFilm(videoId: string, rosterIds: string[], note: string | null): Promise<{ error: string | null }> {
  const { error } = await supabase.from("scouting_videos").update({
    shared_roster_ids: rosterIds,
    player_note: note?.trim() || null,
    shared_at: rosterIds.length ? new Date().toISOString() : null,
  }).eq("id", videoId);
  return { error: error?.message ?? null };
}

export interface FilmWatchRow { player_id: string; video_id: string; day: string; seconds: number; opens: number; last_at: string }

/** Every player's watching of one film (coaches). Empty before SQL 243. */
export async function getFilmWatch(videoId: string): Promise<FilmWatchRow[]> {
  const { data, error } = await supabase.from("film_watch_time").select("player_id, video_id, day, seconds, opens, last_at").eq("video_id", videoId);
  if (error) return [];
  return (data ?? []) as FilmWatchRow[];
}

/** All game-film watching since a day (or ever), for the Film study page. */
export async function getFilmWatchSince(fromDay: string | null): Promise<FilmWatchRow[]> {
  let q = supabase.from("film_watch_time").select("player_id, video_id, day, seconds, opens, last_at");
  if (fromDay) q = q.gte("day", fromDay);
  const { data, error } = await q.limit(20000);
  if (error) return [];
  return (data ?? []) as FilmWatchRow[];
}

/** Per player: total seconds, opens, last time. */
export function filmTotalsByPlayer(rows: FilmWatchRow[]): Map<string, { seconds: number; opens: number; last: string | null }> {
  const m = new Map<string, { seconds: number; opens: number; last: string | null }>();
  for (const r of rows) {
    const t = m.get(r.player_id) ?? { seconds: 0, opens: 0, last: null };
    t.seconds += r.seconds; t.opens += r.opens;
    if (!t.last || r.last_at > t.last) t.last = r.last_at;
    m.set(r.player_id, t);
  }
  return m;
}

// ── Players: what's shared with them ────────────────────────

export interface SharedFilm {
  id: string;
  url: string;
  note: string | null;          // the coach's own label ("2nd half only")
  player_note: string | null;   // what to watch for
  shared_at: string | null;
  game_date: string;
  away_team: string;
  home_team: string;
}

/** Films shared with the signed-in player's teams (the database returns only those). */
export async function getMySharedFilms(): Promise<SharedFilm[]> {
  const { data, error } = await supabase.from("scouting_videos")
    .select("id, url, note, player_note, shared_at, shared_roster_ids, scouting_games(game_date, away_team, home_team)")
    .not("shared_at", "is", null)
    .order("shared_at", { ascending: false });
  if (error) return [];
  return ((data ?? []) as any[])
    .filter(v => (v.shared_roster_ids ?? []).length > 0)
    .map(v => {
      const g = Array.isArray(v.scouting_games) ? v.scouting_games[0] : v.scouting_games;
      return {
        id: v.id, url: v.url, note: v.note, player_note: v.player_note, shared_at: v.shared_at,
        game_date: g?.game_date ?? "", away_team: shortTeamName(g?.away_team ?? ""), home_team: shortTeamName(g?.home_team ?? ""),
      };
    });
}

/** Films that show a team, for that team's scout sheet. */
export function filmsOfTeam(films: SharedFilm[], team: string): SharedFilm[] {
  const k = teamKey(team);
  return films.filter(f => teamKey(f.away_team) === k || teamKey(f.home_team) === k);
}

// ── Recording ───────────────────────────────────────────────

async function send(videoId: string, seconds: number, opens: number): Promise<boolean> {
  const { error } = await supabase.rpc("record_film_watch", { p_video: videoId, p_seconds: seconds, p_opens: opens, p_day: localDay() });
  return !error;
}

/** Opening a film that plays somewhere else (Hudl, Drive, NFHS): all we can count. */
export function recordFilmOpen(videoId: string): void {
  void send(videoId, 0, 1);
}

/**
 * Counts seconds while a YouTube film is actually playing (playing() true),
 * the app in front. Sent every 30 seconds and when it closes; a failed send
 * waits for the next one. Pass enabled=false for coaches.
 */
export function useFilmWatchTimer(videoId: string | null, enabled: boolean, playing: () => boolean) {
  const ref = useRef(playing);
  ref.current = playing;
  useActiveTimer(videoId, enabled, (seconds, opens) => (videoId ? send(videoId, seconds, opens) : Promise.resolve(true)), () => ref.current(), true);
}
