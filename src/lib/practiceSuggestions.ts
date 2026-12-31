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
      const ratio = direction === "higher_better" ? r.value / (r.goal as number) : (r.goal as number) / r.value;
      const sample = sampleFromRaw(r.raw);
      const minSample = g?.min_sample_size ?? null;
      const eligible = !(minSample != null && sample != null && sample < minSample);
      return {
        stat_key: r.key, label: r.label, team, side,
        value: r.value, goal: r.goal as number, ratio, raw: r.raw,
        // A rate with a made/attempted line under it is a percentage.
        percent: !!r.raw && /\d+\s*\/\s*\d+/.test(r.raw) && !r.display,
        note: g?.note ?? null, streak: 0, eligible,
      };
    });
}

function pickTopTwoEachSide(items: Candidate[], direction: "worst" | "best"): SuggestionItem[] {
  const offense = items.filter(i => i.side === "offense").sort((a, b) => direction === "worst" ? a.ratio - b.ratio : b.ratio - a.ratio);
  const defense = items.filter(i => i.side === "defense").sort((a, b) => direction === "worst" ? a.ratio - b.ratio : b.ratio - a.ratio);

  function withTies(sorted: Candidate[]): Candidate[] {
    if (sorted.length <= 2) return sorted;
    const cutoff = sorted[1].ratio;
    return sorted.filter((c, i) => i < 2 || c.ratio === cutoff);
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
async function gamesInARow(flagged: SuggestionItem[], possessions: Possession[], goals: StatGoal[]): Promise<Map<string, number>> {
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
  ((poss ?? []) as Possession[]).forEach(p => { const l = byGame.get(p.game_id); l ? l.push(p) : byGame.set(p.game_id, [p]); });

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
