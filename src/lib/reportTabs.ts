// src/lib/reportTabs.ts
// What goes on each Offense / Defense report tab, and the goals each tab
// uses. See components/game-stats/ReportTabs.tsx.

import type { StatGoal, StatDef } from "./gameStats";

export type ReportSide = "all" | "offense" | "defense" | "focus";
export type ReportTabKey = "all" | "transition" | "half_court" | "calls" | "specials";
export interface ReportView { side: ReportSide; tab: ReportTabKey }

interface TabDef {
  label: string;
  /** Only these trips (possession_type), or null for every trip. */
  trip: "transition" | "half_court" | null;
  /** Stat keys in the order they show. */
  stats: string[];
  /** Worked out from every trip, with the season goals (not the tab's). */
  fromAll: string[];
}

export const REPORT_TABS: Record<"offense" | "defense", Record<Exclude<ReportTabKey, "all">, TabDef>> = {
  offense: {
    transition: {
      label: "Transition", trip: "transition",
      stats: ["transition_ppp", "transition_pct", "efg_pct", "fg2_pct", "fg3_pct", "ft_pct", "ts_pct", "total_shots",
        "shot_quality", "oreb_pct", "second_chance_points", "tov_pct", "points_off_live_to", "prev_possession"],
      fromAll: ["transition_ppp", "transition_pct", "points_off_live_to"],
    },
    half_court: {
      label: "Half court", trip: "half_court",
      stats: ["halfcourt_ppp", "efg_pct", "fg2_pct", "fg3_pct", "three_rate", "ft_pct", "ft_rate", "ts_pct", "total_shots",
        "shot_quality", "quality_conversion", "paint_touch_single", "paint_touch_both", "paint_impact",
        "tov_pct", "turnover_breakdown", "oreb_pct", "second_chance_ppp", "second_chance_points"],
      fromAll: ["halfcourt_ppp", "paint_touch_single", "paint_touch_both"],
    },
    calls: { label: "Calls", trip: null, stats: ["half_court_structure", "set_plays"], fromAll: [] },
    specials: { label: "Specials", trip: null, stats: ["oob_plays", "press_break"], fromAll: [] },
  },
  // Their numbers against us, colored by the Opponent goals.
  defense: {
    transition: {
      label: "Transition", trip: "transition",
      stats: ["transition_ppp", "transition_pct", "efg_pct", "fg2_pct", "fg3_pct", "ft_pct", "ts_pct", "total_shots",
        "shot_quality", "oreb_pct", "second_chance_points", "tov_pct", "points_off_live_to"],
      fromAll: ["transition_ppp", "transition_pct", "points_off_live_to"],
    },
    half_court: {
      label: "Half court", trip: "half_court",
      stats: ["halfcourt_ppp", "efg_pct", "fg2_pct", "fg3_pct", "three_rate", "ft_pct", "ft_rate", "ts_pct", "total_shots",
        "shot_quality", "quality_conversion", "paint_touch_single", "paint_touch_both", "paint_impact",
        "tov_pct", "turnover_breakdown", "oreb_pct", "second_chance_ppp", "second_chance_points"],
      fromAll: ["halfcourt_ppp", "paint_touch_single", "paint_touch_both"],
    },
    calls: { label: "Calls", trip: null, stats: ["def_calls"], fromAll: [] },
    specials: { label: "Specials", trip: null, stats: ["def_oob", "def_press"], fromAll: [] },
  },
};

/** The Defense tab blocks: not in the report order, so defined here. */
export const TAB_ONLY_STATS: StatDef[] = [
  { key: "def_calls", label: "Our defenses", kind: "def_calls", inGame: false },
  { key: "def_oob", label: "Their BLOB / SLOB", kind: "def_oob", inGame: false },
  { key: "def_press", label: "Our press", kind: "def_press", inGame: false },
];

/**
 * Season goals that already mean one part of the game (Transition pts/look
 * is a transition number) keep applying on that tab. Everything else uses
 * the tab's own goal -- "transition:efg_pct" -- or none: a season eFG% goal
 * isn't the bar for transition shots.
 */
const ALREADY_CONTEXTUAL = new Set(["transition_ppp", "transition_pct", "halfcourt_ppp", "paint_touch_single", "paint_touch_both", "points_off_live_to"]);

export function contextGoals(goals: StatGoal[], tab: ReportTabKey): StatGoal[] {
  if (tab === "calls" || tab === "specials" || tab === "all") return goals;
  const prefix = `${tab}:`;
  return [
    ...goals.filter((g) => ALREADY_CONTEXTUAL.has(g.stat_key)),
    ...goals.filter((g) => g.stat_key.startsWith(prefix)).map((g) => ({ ...g, stat_key: g.stat_key.slice(prefix.length) })),
  ];
}

/** Only a part's own goals ("transition:efg_pct" -> efg_pct), for the Practice focus tab. */
export function partGoals(goals: StatGoal[], tab: "transition" | "half_court"): StatGoal[] {
  const prefix = `${tab}:`;
  return goals.filter((g) => g.stat_key.startsWith(prefix)).map((g) => ({ ...g, stat_key: g.stat_key.slice(prefix.length) }));
}

/** The goals you can set per tab (Goals tab, "Goals by part of the game"). */
const CONTEXT_GOAL_KEYS: Record<"transition" | "half_court", { key: string; label: string; dir: "higher_better" | "lower_better" }[]> = {
  transition: [
    { key: "efg_pct", label: "eFG%", dir: "higher_better" },
    { key: "fg3_pct", label: "3PT FG%", dir: "higher_better" },
    { key: "ts_pct", label: "True shooting %", dir: "higher_better" },
    { key: "quality_shot_pct", label: "Quality shots %", dir: "higher_better" },
    { key: "oreb_pct", label: "OREB%", dir: "higher_better" },
    { key: "tov_pct", label: "TOV%", dir: "lower_better" },
  ],
  half_court: [
    { key: "efg_pct", label: "eFG%", dir: "higher_better" },
    { key: "fg2_pct", label: "2PT FG%", dir: "higher_better" },
    { key: "fg3_pct", label: "3PT FG%", dir: "higher_better" },
    { key: "three_rate", label: "3PT rate %", dir: "higher_better" },
    { key: "ft_rate", label: "FT rate %", dir: "higher_better" },
    { key: "ts_pct", label: "True shooting %", dir: "higher_better" },
    { key: "quality_shot_pct", label: "Quality shots %", dir: "higher_better" },
    { key: "oreb_pct", label: "OREB%", dir: "higher_better" },
    { key: "tov_pct", label: "TOV%", dir: "lower_better" },
    { key: "second_chance_ppp", label: "Second chance PPP", dir: "higher_better" },
  ],
};

export const CONTEXT_GOAL_STATS: StatDef[] = (["transition", "half_court"] as const).flatMap((tab) =>
  CONTEXT_GOAL_KEYS[tab].map((s) => ({
    key: `${tab}:${s.key}`,
    label: `${tab === "transition" ? "Transition" : "Half court"} · ${s.label}`,
    kind: "number" as const,
    inGame: false,
    defaultDirection: s.dir,
  } as StatDef)),
);

/**
 * Saved reports keep their view in `sections` as "view:offense:transition",
 * so no new column is needed. Old saved reports map from their trip filter.
 */
export function viewFromSaved(sections: string[] | null | undefined, category?: string | null): ReportView {
  const tag = (sections ?? []).find((x) => x.startsWith("view:"));
  if (tag) {
    const [, side, tab] = tag.split(":");
    return { side: (side as ReportSide) ?? "all", tab: (tab as ReportTabKey) ?? "all" };
  }
  if (category === "transition") return { side: "offense", tab: "transition" };
  if (category === "half_court") return { side: "offense", tab: "half_court" };
  if (category === "blob" || category === "slob" || category === "press_break") return { side: "offense", tab: "specials" };
  return { side: "all", tab: "all" };
}
export const viewTag = (v: ReportView) => `view:${v.side}:${v.tab}`;
