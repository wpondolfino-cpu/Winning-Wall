// src/lib/filmClips.ts
// Clips and playlists from YouTube film (SQL 244).
//
// A clip is a YouTube video between two seconds ("4:12 to 4:31") with a
// name; nothing is cut or downloaded, the app's player just starts and
// stops there. A playlist is clips in order, from any number of games,
// shared with the teams a coach picks -- like a single film (filmShare.ts).
// Players' watch time on a playlist counts only while a clip is playing.

import { useRef } from "react";
import { supabase } from "./supabase";
import { useActiveTimer } from "./playViewTime";
import { teamKey } from "./scoutingCalendar";

export interface FilmPlaylist {
  id: string;
  title: string;
  opponent: string | null;
  /** The team page it lives on (SQL 246). Players see it once that team's scout sheet is published. */
  opponent_id?: string | null;
  player_note: string | null;
  shared_roster_ids: string[];
  shared_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface FilmClip {
  id: string;
  playlist_id: string;
  youtube_id: string;
  start_seconds: number;
  end_seconds: number;
  title: string;
  note: string | null;
  source_video_id: string | null;
  sort_order: number;
}

type Result = { error: string | null };
const msg = (e: any): string | null => {
  if (!e) return null;
  const m = e.message ?? String(e);
  return /film_playlists|film_clips/.test(m) && /does not exist|schema cache/.test(m) ? "Run SQL 244 in Supabase first, then try again." : m;
};

/** "4:12", "1:02:05". */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
}

// ── Playlists ───────────────────────────────────────────────

/** Coaches: every playlist. Players: only ones shared with their team (the database decides). */
export async function getPlaylists(): Promise<FilmPlaylist[]> {
  const { data, error } = await supabase.from("film_playlists").select("*").order("updated_at", { ascending: false });
  if (error) return [];
  return ((data ?? []) as FilmPlaylist[]).map(p => ({ ...p, shared_roster_ids: p.shared_roster_ids ?? [] }));
}

export async function createPlaylist(title: string, opponent: string | null, opponentId: string | null = null): Promise<{ playlist: FilmPlaylist | null; error: string | null }> {
  const { data: { session } } = await supabase.auth.getSession();
  const row: Record<string, unknown> = { title: title.trim(), opponent: opponent?.trim() || null, created_by: session?.user?.id ?? null };
  if (opponentId) row.opponent_id = opponentId;
  const { data, error } = await supabase.from("film_playlists")
    .insert(row)
    .select().single();
  return { playlist: data ? { ...(data as FilmPlaylist), shared_roster_ids: (data as FilmPlaylist).shared_roster_ids ?? [] } : null, error: msg(error) };
}

export async function updatePlaylist(id: string, patch: Partial<Pick<FilmPlaylist, "title" | "opponent" | "player_note">>): Promise<Result> {
  const { error } = await supabase.from("film_playlists").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id);
  return { error: msg(error) };
}

export async function sharePlaylist(id: string, rosterIds: string[], note: string | null): Promise<Result> {
  const { error } = await supabase.from("film_playlists").update({
    shared_roster_ids: rosterIds, player_note: note?.trim() || null,
    shared_at: rosterIds.length ? new Date().toISOString() : null, updated_at: new Date().toISOString(),
  }).eq("id", id);
  return { error: msg(error) };
}

export async function deletePlaylist(id: string): Promise<Result> {
  const { error } = await supabase.from("film_playlists").delete().eq("id", id);
  return { error: msg(error) };
}

/** Playlists on a team's page: by the team page itself, or the team name they were given. */
export function playlistsOfTeam(list: FilmPlaylist[], team: string, opponentId?: string | null): FilmPlaylist[] {
  const k = teamKey(team);
  return list.filter(p => (opponentId && p.opponent_id === opponentId) || (p.opponent && teamKey(p.opponent) === k));
}

/** A film to clip from (a Calendar film, or a pasted YouTube link). */
export interface ClipSource { url: string; videoId?: string | null; label: string; teams?: string[] }

// ── Clips ───────────────────────────────────────────────────

export async function getClips(playlistId: string): Promise<FilmClip[]> {
  const { data, error } = await supabase.from("film_clips").select("*").eq("playlist_id", playlistId).order("sort_order").order("created_at");
  if (error) return [];
  return ((data ?? []) as any[]).map(c => ({ ...c, start_seconds: Number(c.start_seconds), end_seconds: Number(c.end_seconds) }));
}

export async function addClip(playlistId: string, clip: { youtube_id: string; start_seconds: number; end_seconds: number; title: string; note?: string | null; source_video_id?: string | null }, sortOrder: number): Promise<Result & { id?: string }> {
  const { data: { session } } = await supabase.auth.getSession();
  const { data: made, error } = await supabase.from("film_clips").insert({
    playlist_id: playlistId, youtube_id: clip.youtube_id,
    start_seconds: Math.round(clip.start_seconds * 10) / 10, end_seconds: Math.round(clip.end_seconds * 10) / 10,
    title: clip.title.trim(), note: clip.note?.trim() || null, source_video_id: clip.source_video_id ?? null,
    sort_order: sortOrder, created_by: session?.user?.id ?? null,
  }).select("id").single();
  if (!error) await supabase.from("film_playlists").update({ updated_at: new Date().toISOString() }).eq("id", playlistId);
  return { error: msg(error), id: (made as { id: string } | null)?.id };
}

/** Clips by id (in that order), for a scout set's linked clips. Clips you can't see, or deleted ones, are left out. */
export async function getClipsByIds(ids: string[]): Promise<FilmClip[]> {
  if (!ids.length) return [];
  const { data, error } = await supabase.from("film_clips").select("*").in("id", ids);
  if (error) return [];
  const byId = new Map(((data ?? []) as any[]).map(c => [c.id, { ...c, start_seconds: Number(c.start_seconds), end_seconds: Number(c.end_seconds) } as FilmClip]));
  return ids.map(id => byId.get(id)).filter(Boolean) as FilmClip[];
}

/** Every clip in a team's playlists, with its playlist's name (the Link clips picker). */
export async function getTeamClips(team: string, opponentId?: string | null): Promise<(FilmClip & { playlist_title: string })[]> {
  const lists = playlistsOfTeam(await getPlaylists(), team, opponentId);
  const all = await Promise.all(lists.map(async p => (await getClips(p.id)).map(c => ({ ...c, playlist_title: p.title }))));
  return all.flat();
}

export async function updateClip(id: string, patch: Partial<Pick<FilmClip, "title" | "note" | "start_seconds" | "end_seconds">>): Promise<Result> {
  const { error } = await supabase.from("film_clips").update(patch).eq("id", id);
  return { error: msg(error) };
}

export async function deleteClip(id: string): Promise<Result> {
  const { error } = await supabase.from("film_clips").delete().eq("id", id);
  return { error: msg(error) };
}

/** Save a new order: the clips' ids, first to last. */
export async function reorderClips(ids: string[]): Promise<Result> {
  const results = await Promise.all(ids.map((id, i) => supabase.from("film_clips").update({ sort_order: i }).eq("id", id)));
  return { error: msg(results.find(r => r.error)?.error) };
}

// ── Watch time ──────────────────────────────────────────────

export interface PlaylistWatchRow { player_id: string; playlist_id: string; seconds: number; opens: number; last_at: string }

export async function getPlaylistWatch(playlistId: string): Promise<PlaylistWatchRow[]> {
  const { data, error } = await supabase.from("film_watch_time").select("player_id, playlist_id, seconds, opens, last_at").eq("playlist_id", playlistId);
  if (error) return [];
  return (data ?? []) as PlaylistWatchRow[];
}

function localDay(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Counts seconds while a clip in this playlist is actually playing. Pass enabled=false for coaches. */
export function usePlaylistWatchTimer(playlistId: string | null, enabled: boolean, playing: () => boolean) {
  const ref = useRef(playing);
  ref.current = playing;
  useActiveTimer(playlistId ? `pl|${playlistId}` : null, enabled, async (seconds, opens) => {
    if (!playlistId) return true;
    const { error } = await supabase.rpc("record_playlist_watch", { p_playlist: playlistId, p_seconds: seconds, p_opens: opens, p_day: localDay() });
    return !error;
  }, () => ref.current(), true);
}
