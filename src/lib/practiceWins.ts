// src/lib/practiceWins.ts
import { supabase } from "./supabase";

export interface PracticeWin {
  id: string;
  practice_id: string;
  /** The account that won. Null for a tryout pool kid with no account yet (SQL 226). */
  player_id: string | null;
  /** The tryout pool kid that won, on a tryout practice. */
  tryout_player_id?: string | null;
  drill_name: string | null;
  /** Which appearance of the drill in the practice (segment_drills.id, SQL 238). Null on older wins and typed-in ones. */
  segment_drill_id?: string | null;
  logged_by: string;
  created_at: string;
}

export async function getPracticeWins(practiceId: string): Promise<PracticeWin[]> {
  const { data, error } = await supabase.from("practice_wins").select("*")
    .eq("practice_id", practiceId).order("created_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

// Logs one win per selected player (a multi-winner tap for a
// team-format drill) — all sharing the same drill name and timestamp
// cluster, which is also what a single Undo removes as a group.
export async function logPracticeWin(practiceId: string, playerIds: string[], drillName: string): Promise<PracticeWin[]> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");
  const rows = playerIds.map(playerId => ({
    // Made here, not by the database, so a win logged with no wifi can be
    // undone before it's sent (offlineFetch.ts).
    id: crypto.randomUUID(),
    practice_id: practiceId,
    player_id: playerId,
    drill_name: drillName.trim() || null,
    logged_by: user.id,
  }));
  const { data, error } = await supabase.from("practice_wins").insert(rows).select();
  if (error) throw error;
  return data ?? [];
}

/**
 * Logs one win per winner. A winner is an account, a tryout pool kid, or
 * both (a pool kid with a linked account). A pool kid's account-less
 * wins move onto their account when they link one (SQL 226).
 */
export async function logPracticeWinsFor(
  practiceId: string,
  winners: { player_id: string | null; tryout_player_id: string | null }[],
  drillName: string,
  /** The drill's row in this practice, so a drill run twice keeps two tallies (SQL 238). */
  segmentDrillId: string | null = null,
): Promise<PracticeWin[]> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");
  const rows = winners
    .filter(w => w.player_id || w.tryout_player_id)
    .map(w => ({
      // Made here so a win logged with no wifi can be undone before it's sent.
      id: crypto.randomUUID(),
      practice_id: practiceId,
      player_id: w.player_id,
      // Only sent when there is one, so this still works before SQL 226.
      ...(w.tryout_player_id ? { tryout_player_id: w.tryout_player_id } : {}),
      drill_name: drillName.trim() || null,
      ...(segmentDrillId ? { segment_drill_id: segmentDrillId } : {}),
      logged_by: user.id,
    }));
  if (!rows.length) return [];
  const { data, error } = await supabase.from("practice_wins").insert(rows).select();
  if (error && segmentDrillId && /segment_drill_id/.test(error.message ?? "")) {
    // SQL 238 not run yet: log it the old way rather than lose the win.
    const plain = rows.map(({ segment_drill_id: _drop, ...r }: any) => r);
    const retry = await supabase.from("practice_wins").insert(plain).select();
    if (retry.error) throw retry.error;
    return retry.data ?? [];
  }
  if (error) throw error;
  return data ?? [];
}

export async function deletePracticeWins(ids: string[]) {
  if (!ids.length) return;
  const { error } = await supabase.from("practice_wins").delete().in("id", ids);
  if (error) throw error;
}

export interface PracticeWinStanding {
  player_id: string;
  name: string;
  home_roster_id: string | null;
  /** The in-season total: practice wins + quiz place points. Ranking and crowning use this. */
  wins: number;
  /** The two parts of it (SQL 251). */
  practiceWins: number;
  quizPoints: number;
}

/**
 * Quiz top-3 points (3, 2, 1 -- SQL 251) per player, dated when each quiz
 * closed. Quizzes that have closed are paid out first, so a quiz that
 * closed overnight already counts. Empty before SQL 251.
 */
export async function getQuizPlacePoints(periodStart?: Date, periodEnd?: Date): Promise<Map<string, number>> {
  try {
    await supabase.rpc("quiz_award_due");
    const { data, error } = await supabase.rpc("quiz_place_points", {
      p_start: periodStart?.toISOString() ?? null, p_end: periodEnd?.toISOString() ?? null,
    });
    if (error) return new Map();
    return new Map(((data ?? []) as any[]).map(r => [r.player_id as string, Number(r.points)]));
  } catch { return new Map(); }
}

// Standings for the in-season leaderboard. periodStart/periodEnd scope
// to the running competition (Current tab); omit both for the
// season-long cumulative total (Season tab). Filters to rostered
// players only -- non-rostered players never appear on this
// leaderboard, matching the nav/mode rules.
export async function getPracticeWinStandings(periodStart?: Date, periodEnd?: Date): Promise<PracticeWinStanding[]> {
  let query = supabase.from("practice_wins").select("player_id, created_at");
  if (periodStart) query = query.gte("created_at", periodStart.toISOString());
  if (periodEnd) query = query.lt("created_at", periodEnd.toISOString());
  const [{ data: wins, error: winsErr }, { data: players, error: playersErr }, quiz] = await Promise.all([
    query,
    supabase.from("profiles").select("id, name, home_roster_id").eq("role", "player").not("home_roster_id", "is", null),
    getQuizPlacePoints(periodStart, periodEnd),
  ]);
  if (winsErr) throw winsErr;
  if (playersErr) throw playersErr;

  const counts = new Map<string, number>();
  (wins ?? []).forEach(w => { if (w.player_id) counts.set(w.player_id, (counts.get(w.player_id) ?? 0) + 1); });

  return (players ?? [])
    .map(p => {
      const practiceWins = counts.get(p.id) ?? 0;
      const quizPoints = quiz.get(p.id) ?? 0;
      return { player_id: p.id, name: p.name, home_roster_id: p.home_roster_id, wins: practiceWins + quizPoints, practiceWins, quizPoints };
    })
    .sort((a, b) => b.wins - a.wins);
}
