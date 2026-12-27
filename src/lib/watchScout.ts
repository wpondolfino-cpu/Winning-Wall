// src/lib/watchScout.ts
// Coaches: a team's game film, and which scout sheet to open beside it in
// Watch & scout.

import { supabase } from "./supabase";
import { shortTeamName, teamKey, getOurUpcomingGames, videoInfo } from "./scoutingCalendar";
import { ensureScoutSheetForGame, findLooseScoutSheet, getOpponents, getScoutSheetsForOpponent } from "./scoutSheets";
import { shortDate } from "./periods";

export interface TeamFilmRow {
  id: string;
  url: string;
  note: string | null;
  player_note: string | null;
  shared_roster_ids: string[];
  shared_at: string | null;
  game_date: string;
  away_team: string;
  home_team: string;
  /** "BC @ Cambridge · Dec 22 · 2nd half" */
  label: string;
  youtube: boolean;
}

/** Every film on the Scouting calendar that shows this team, newest first (coaches see all, shared or not). */
export async function getTeamFilms(team: string): Promise<TeamFilmRow[]> {
  const k = teamKey(team);
  if (!k) return [];
  const { data, error } = await supabase.from("scouting_videos")
    .select("id, url, note, player_note, shared_roster_ids, shared_at, scouting_games(game_date, away_team, home_team)");
  if (error) return [];
  return ((data ?? []) as any[])
    .map(v => {
      const g = Array.isArray(v.scouting_games) ? v.scouting_games[0] : v.scouting_games;
      const away = shortTeamName(g?.away_team ?? ""), home = shortTeamName(g?.home_team ?? "");
      const date = g?.game_date ?? "";
      return {
        id: v.id, url: v.url, note: v.note ?? null, player_note: v.player_note ?? null,
        shared_roster_ids: v.shared_roster_ids ?? [], shared_at: v.shared_at ?? null,
        game_date: date, away_team: away, home_team: home,
        label: `${away} @ ${home}${date ? ` · ${shortDate(date)}` : ""}${v.note ? ` · ${v.note}` : ""}`,
        youtube: videoInfo(v.url).kind === "youtube",
      } as TeamFilmRow;
    })
    .filter(f => teamKey(f.away_team) === k || teamKey(f.home_team) === k)
    .sort((a, b) => b.game_date.localeCompare(a.game_date));
}

/**
 * Of the teams in a film ("BC @ Cambridge"), the one to scout: the one we
 * play next, else one that already has a scout sheet, else the home team.
 */
export async function pickTeamToScout(teams: string[]): Promise<string> {
  const list = teams.filter(Boolean);
  if (list.length <= 1) return list[0] ?? "";
  try {
    const upcoming = await getOurUpcomingGames();
    const next = list
      .map(t => ({ t, g: upcoming.get(teamKey(t))?.[0] }))
      .filter(x => x.g)
      .sort((a, b) => a.g!.game_date.localeCompare(b.g!.game_date))[0];
    if (next) return next.t;
    const opps = await getOpponents();
    for (const t of list) {
      const o = opps.find(o => teamKey(o.name) === teamKey(t));
      if (o && (await getScoutSheetsForOpponent(o.id)).length) return t;
    }
  } catch { /* fall back below */ }
  return list[list.length - 1];
}

/**
 * The scout sheet to open for a team: the sheet for our next game against
 * them (made if needed, as opening a game's sheet always does), else their
 * sheet that isn't tied to a game, else their newest sheet. null = they
 * have none yet (Watch & scout offers to start one).
 */
export async function resolveScoutSheet(team: string): Promise<{ sheetId: string; opponentId: string } | null> {
  const k = teamKey(team);
  const next = (await getOurUpcomingGames().catch(() => new Map())).get(k)?.[0];
  if (next) {
    const { sheet, opponentId } = await ensureScoutSheetForGame(next.id);
    return { sheetId: sheet.id, opponentId };
  }
  const loose = await findLooseScoutSheet(team).catch(() => null);
  if (loose) return loose;
  const o = (await getOpponents()).find(o => teamKey(o.name) === k);
  if (!o) return null;
  const sheets = (await getScoutSheetsForOpponent(o.id)) as any[];
  return sheets.length ? { sheetId: sheets[0].id, opponentId: o.id } : null;
}
