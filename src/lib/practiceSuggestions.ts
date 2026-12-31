// src/lib/practiceSuggestions.ts
import { supabase } from "./supabase";
import { StatRow, StatGoal, Possession, computeTeamStats, goalDirection } from "./gameStats";

export interface SuggestionItem {
  stat_key: string;
  label: string;
  team: "us" | "opponent";
  side: "offense" | "defense"; // us = offense, opponent = defense (what we allowed)
  value: number;
  goal: number;
  ratio: number; // same normalization as the existing red/yellow/green coloring — <1 under goal, >1 over
  raw?: string;
  note?: string | null; // weaknesses only; strengths never carry a note
  /**
   * Games in a row this stat has missed its goal, counting back from the
   * newest game in the report (0 for strengths). Worked out from the games
   * themselves each time -- opening a report never changes it.
   */
  streak: number;
  /** The stat is a percentage: show "44%" against "goal 70%". */
  percent?: boolean;
  /** Which part of the game it was judged on (Practice focus tab): "Season", "Transition", "Half court". */
  scope?: string;
  /** A lower-is-better stat held to zero: reads "held to 0" (its ratio is capped, not infinite). */
  heldToZero?: boolean;
}

export interface PracticeSuggestions {
  weaknesses: SuggestionItem[]; // up to 4 (2 offense + 2 defense), ties shown in full
  strengths: SuggestionItem[];  // up to 4 (2 offense + 2 defense), ties shown in full
}

function sampleFromRaw(raw?: string): number | null {
  if (!raw) return null;
  const m = raw.match(/\/\s*(\d+)/);
  return m ? Number(m[1]) : null;
}

function goalFor(goals: StatGoal[], key: string, team: "us" | "opponent"): StatGoal | undefined {
  return goals.find(g => g.stat_key === key && g.team === team);
}

interface Candidate extends SuggestionItem {
  eligible: boolean;
}

function buildCandidates(rows: StatRow[], goals: StatGoal[], team: "us" | "opponent"): Candidate[] {
  const side: "offense" | "defense" = team === "us" ? "offense" : "defense";
  return rows
    .filter(r => r.goal != null)
    .map(r => {
      const g = goalFor(goals, r.key, team);
      // An Opponent goal left blank runs the other way from ours, same as
      // the report's coloring (scoreAgainstGoal).
      const direction = goalDirection(goals, r.key, team) ?? "higher_better";
      // Lower-is-better held to 0 would divide by zero ("Infinity% over"):
      // it's capped, and shown as "held to 0".
      const heldToZero = direction === "lower_better" && r.value === 0;
      const ratio = direction === "higher_better" ? r.value / (r.goal as number) : heldToZero ? 3 : (r.goal as number) / r.value;
      const sample = sampleFromRaw(r.raw);
      const minSample = g?.min_sample_size ?? null;
      const eligible = !(minSample != null && sample != null && sample < minSample);
      return {
        stat_key: r.key, label: r.label, team, side,
        value: r.value, goal: r.goal as number, ratio, raw: r.raw,
        // A rate with a made/attempted line under it is a percentage.
        percent: !!r.raw && /\d+\s*\/\s*\d+/.test(r.raw) && !r.display,
        note: g?.note ?? null, streak: 0, eligible, heldToZero,
      };
    });
}

function pickTopTwoEachSide(items: Candidate[], direction: "worst" | "best", n = 2): SuggestionItem[] {
  const offense = items.filter(i => i.side === "offense").sort((a, b) => direction === "worst" ? a.ratio - b.ratio : b.ratio - a.ratio);
  const defense = items.filter(i => i.side === "defense").sort((a, b) => direction === "worst" ? a.ratio - b.ratio : b.ratio - a.ratio);

  function withTies(sorted: Candidate[]): Candidate[] {
    if (sorted.length <= n) return sorted;
    const cutoff = sorted[n - 1].ratio;
    return sorted.filter((c, i) => i < n || c.ratio === cutoff);
  }

  return [...withTies(offense), ...withTies(defense)];
}

/**
 * For each flagged stat, how many games in a row it's missed its goal:
 * the newest game in the report first, then the games before it (same
 * kind -- games, scrimmages or practices -- tracked, up to 12 back). A game
 * where it hit the goal ends the run; a game with too little of it to judge
 * (under the goal's minimum sample) is skipped rather than counted.
 */
async function gamesInARow(flagged: SuggestionItem[], possessions: Possession[], goals: StatGoal[], trip?: string): Promise<Map<string, number>> {
  const inReport = [...new Set(possessions.map(p => p.game_id))];
  const { data: reportGames } = await supabase.from("games").select("id, game_date, game_type").in("id", inReport);
  const rg = (reportGames ?? []) as { id: string; game_date: string; game_type: string }[];
  if (!rg.length) return new Map();
  const newest = rg.reduce((a, b) => (b.game_date > a.game_date ? b : a)).game_date;
  const types = [...new Set(rg.map(g => g.game_type))];
  const { data: recent } = await supabase.from("games").select("id, game_date")
    .eq("track_stats", true).in("game_type", types).lte("game_date", newest)
    .order("game_date", { ascending: false }).limit(12);
  const games = (recent ?? []) as { id: string; game_date: string }[];
  if (!games.length) return new Map();
  const { data: poss } = await supabase.from("possessions").select("*").in("game_id", games.map(g => g.id));
  const byGame = new Map<string, Possession[]>();
  // A transition goal is judged on each game's transition trips only, etc.
  ((poss ?? []) as Possession[]).filter(p => !trip || p.possession_type === trip).forEach(p => { const l = byGame.get(p.game_id); l ? l.push(p) : byGame.set(p.game_id, [p]); });

  const counts = new Map<string, number>();
  const running = new Set(flagged.map(f => `${f.team}:${f.stat_key}`));
  for (const g of games) {
    const ps = byGame.get(g.id);
    if (!ps?.length || !running.size) continue;
    const rows = {
      us: buildCandidates(computeTeamStats(ps, "us", goals), goals, "us"),
      opponent: buildCandidates(computeTeamStats(ps, "opponent", goals), goals, "opponent"),
    };
    for (const key of [...running]) {
      const [team, stat] = key.split(/:(.+)/) as ["us" | "opponent", string];
      const c = rows[team].find(r => r.stat_key === stat);
      if (!c || !c.eligible) continue;           // too little to judge: skip this game
      if (c.ratio < 1) counts.set(key, (counts.get(key) ?? 0) + 1);
      else running.delete(key);                    // hit the goal: the run ends
    }
  }
  return counts;
}

export async function computePracticeSuggestions(usStats: StatRow[], oppStats: StatRow[], goals: StatGoal[], possessions: Possession[] = []): Promise<PracticeSuggestions> {
  const all = [...buildCandidates(usStats, goals, "us"), ...buildCandidates(oppStats, goals, "opponent")]
    .filter(c => c.eligible);

  const weaknessCandidates = all.filter(c => c.ratio < 1);
  const strengthCandidates = all.filter(c => c.ratio > 1);

  const weaknesses = pickTopTwoEachSide(weaknessCandidates, "worst");
  const strengths = pickTopTwoEachSide(strengthCandidates, "best");

  if (weaknesses.length && possessions.length) {
    try {
      const streaks = await gamesInARow(weaknesses, possessions, goals);
      weaknesses.forEach(w => { w.streak = streaks.get(`${w.team}:${w.stat_key}`) ?? 1; });
    } catch { /* no streak shown */ }
  }

  return { weaknesses, strengths };
}

/**
 * Practice focus tab: one list per side, each stat judged on the part of
 * the game it belongs to. The season pool reads every trip against the
 * season goals; a Transition / Half court pool reads only those trips,
 * only the stats that tab shows, and only that part's own goals -- so a
 * half-court page can't flag "Transition % 0%". Up to 3 work-ons and 3
 * doing-wells per side; a number from too few to lean on is left out.
 */
/** Practice focus tab: how many work-ons and doing-wells per list. */
export const FOCUS_PER_LIST = 3;

export interface FocusPool {
  scope: string;
  us: StatRow[];
  opponent: StatRow[];
  goals: StatGoal[];
  /** Only these stat keys (null = all). */
  keys: string[] | null;
  /** possession_type for the games-in-a-row check. */
  trip?: string;
}

export async function computeFocus(pools: FocusPool[], possessions: Possession[]): Promise<PracticeSuggestions> {
  const tagged: { c: Candidate; pool: FocusPool }[] = [];
  for (const pool of pools) {
    const keep = (r: StatRow) => (!pool.keys || pool.keys.includes(r.key)) && !(r.sampleN != null && r.sampleMin != null && r.sampleN < r.sampleMin);
    for (const team of ["us", "opponent"] as const) {
      buildCandidates(pool[team].filter(keep), pool.goals, team)
        .filter(c => c.eligible && Number.isFinite(c.ratio))
        .forEach(c => tagged.push({ c: { ...c, scope: pool.scope }, pool }));
    }
  }
  const weaknesses = pickTopTwoEachSide(tagged.map(t => t.c).filter(c => c.ratio < 1), "worst", FOCUS_PER_LIST);
  const strengths = pickTopTwoEachSide(tagged.map(t => t.c).filter(c => c.ratio > 1), "best", FOCUS_PER_LIST);

  if (weaknesses.length && possessions.length) {
    for (const pool of pools) {
      const mine = weaknesses.filter(w => w.scope === pool.scope);
      if (!mine.length) continue;
      try {
        const streaks = await gamesInARow(mine, possessions, pool.goals, pool.trip);
        mine.forEach(w => { w.streak = streaks.get(`${w.team}:${w.stat_key}`) ?? 1; });
      } catch { /* no streak shown */ }
    }
  }
  return { weaknesses, strengths };
}
