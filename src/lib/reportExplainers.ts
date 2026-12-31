// src/lib/reportExplainers.ts
// What every heading, column and card label on the team report means.
// The numbered stat rows use STAT_EXPLAINERS (gameStats.ts); these cover
// everything else -- the blocks, their columns and the small labels inside
// them -- so anything on the report can be tapped and explained.

import { STAT_EXPLAINERS } from "./gameStats";

export interface Explainer { what: string; how?: string }

export const TERM_EXPLAINERS: Record<string, Explainer> = {
  // ---- Looks vs possessions (used all over) ----
  looks: {
    what: "A look is one try at running offense. It ends with a shot, a turnover or a trip to the line. An offensive rebound and reset starts a new look, and so does a BLOB/SLOB or press break that flows into the half court -- so one possession can have several looks. The % beside it is this group's share of all the looks here.",
    how: "count of looks",
  },
  pts_shot: {
    what: "Field-goal points per shot taken. Free throws and turnovers are left out, so it says only how well the shots themselves went in.",
    how: "(2 x 2PM + 3 x 3PM) / FGA",
  },
  pts_look: {
    what: "Points per try at running offense, free throws included and turnovers counted as zero. The best single \"was this good offense\" number. Lower than pts/shot when a group turns it over; a possession with an offensive rebound is two looks, so pts/look runs a bit under pts/possession.",
    how: "all points on these looks / looks",
  },
  look_to_pct: { what: "Share of these looks that ended in a turnover.", how: "turnovers / looks" },
  fg_pct: { what: "Field goal percentage: shots made out of shots taken, twos and threes together. Rebounded misses count as attempts.", how: "FGM / FGA" },

  // ---- Shot quality ----
  shot_quality: {
    what: "The grade given to each shot when it was tracked, rebounded misses included. Great and Good are the shots we want (together they're \"quality shots\"); Live is a shot we can live with; Tough is one we'd rather not take. On the defense side it's the shots we gave up, so fewer great and good is better.",
    how: "share of graded shots at each grade",
  },
  shot_grades: {
    what: "Great and Good are the shots we want (quality shots). Live is a shot we can live with. Tough is one we'd rather not take. The bar shows the share of graded shots at each grade.",
  },
  conv_efg: {
    what: "eFG% on the shots of that grade only -- how often great shots, good shots and so on actually went in. Made out of taken is shown beside it.",
    how: "(FGM + 0.5 x 3PM) / FGA, per grade",
  },

  // ---- Play calls ----
  set_plays: {
    what: "Every offensive play we called, grouped into man sets, motion and zone sets: how many times each was run, how often it scored and how many points it averaged. Plays that weren't called in these games are left off.",
  },
  play_calls: { what: "Times this play was run. A play re-run after an offensive rebound counts again.", how: "looks with this call" },
  play_scored: { what: "Share of the times it was run that scored at least one point (free throws count).", how: "looks that scored / looks" },
  play_ppp: {
    what: "Points per time it was run. Only the points scored on that look count: if it fizzles and you reset into something else, the next call gets those points.",
    how: "points / looks",
  },

  // ---- Half court structure cards ----
  hc_vs_man: { what: "Our half-court looks against man -- everything we didn't run a zone set against. Big number: points per look. Under it: looks and total points.", how: "points / looks" },
  hc_vs_zone: { what: "Our half-court looks against a zone (any look where we ran a zone set). Big number: points per look.", how: "points / looks" },
  hc_set: { what: "Half-court looks where we ran a called man set. Big number: points per look.", how: "points / looks" },
  hc_motion: { what: "Half-court looks where we ran motion. Big number: points per look.", how: "points / looks" },
  hc_zone_set: { what: "Half-court looks where we ran a zone set. Big number: points per look.", how: "points / looks" },
  hc_unscripted: { what: "Half-court looks tagged unscripted -- no called set or motion: broken plays, early offense, freelance. Big number: points per look.", how: "points / looks" },
  inb_vs_man: { what: "Our BLOB/SLOB looks when they were in man. Big number: points per inbounds look. The line under the cards says how many were tagged.", how: "points / inbounds looks" },
  inb_vs_zone: { what: "Our BLOB/SLOB looks when they were in a zone. Big number: points per inbounds look.", how: "points / inbounds looks" },

  // ---- After their possession ----
  after_score: { what: "Our trips right after they scored -- we're taking it out against a set defense. Big number: points per trip.", how: "points / trips" },
  after_miss: { what: "Our trips right after they missed -- the chance to run off the rebound. Big number: points per trip.", how: "points / trips" },
  after_turnover: { what: "Our trips right after they turned it over. Big number: points per trip.", how: "points / trips" },

  // ---- BLOB / SLOB ----
  oob_plays: {
    what: "Baseline (BLOB) and sideline (SLOB) out-of-bounds plays, and each called play underneath. Putbacks after an inbounds miss aren't counted as inbounds plays.",
  },
  oob_direct: {
    what: "The inbounds play itself produced the shot. \"4-for-9 direct\" means 9 shots came straight off the play and 4 of those trips scored.",
    how: "direct shots that scored / direct shots",
  },
  oob_ppp: {
    what: "Points per inbounds play, counting only points scored on the play itself. A play that flowed into a set scores 0 here -- the set gets those points.",
    how: "points on the inbounds look / inbounds plays",
  },
  oob_flowed: {
    what: "The play didn't get a shot, so we flowed into our half-court offense. The number in brackets is how many of those trips still scored afterwards.",
  },
  oob_to: { what: "Turnovers right off the inbounds play." },

  // ---- Press break ----
  press_trips: { what: "Our trips that started against their press.", how: "count of trips" },
  press_ppp: { what: "Everything we scored on trips that started against the press, per trip.", how: "points / press trips" },
  press_broken: {
    what: "Got out of the press: into transition, into a half-court look, to the line, or drew a foul, jump ball or out of bounds that kept it our ball.",
    how: "broken / press trips",
  },
  press_tov: { what: "Turnovers against the press.", how: "turnovers / press trips" },
  press_points_off: {
    what: "Free throws straight off the break plus what the transition look it broke into scored. A break that turns into a half-court look and scores counts as a half-court score -- the press had no part in it.",
  },
  press_types: { what: "Each press we faced: times faced, times broken, turnovers and points per trip." },

  // ---- Defense ----
  defense_schemes: {
    what: "How their offense did against our man, our zone and our press. Man and zone are per look (a press that fell back into man is a man look after it); the press is per trip -- everything they scored on a trip that started against it.",
  },
  def_calls_n: { what: "Times they ran offense against this defense: looks for man and zone, trips for the press." },
  def_pts_allowed: { what: "Points they scored against this defense." },
  def_stops: { what: "Share of their looks against this defense where they scored nothing.", how: "looks with 0 points / looks" },
  def_ppp: { what: "Points they scored per look against this defense (per trip for the press). Lower is better.", how: "points allowed / looks" },
  def_to_forced: { what: "Turnovers they committed against this defense." },
  def_fg: { what: "Their shooting against this defense: shots made out of shots taken." },
  our_defenses: {
    what: "Each defense we called (Blue, White, Green...): how many of their looks it was in, points allowed per look, turnovers it forced and their shooting against it. A press that broke down into man or zone is one look for the press and another for what we got into.",
    how: "points allowed / looks, per call",
  },
  def_press_line: {
    what: "What their trips against our press turned into: turnovers we forced, and how often it broke down into man, zone or transition, or ended in a foul, out of bounds or a trip to the line.",
  },
  their_inb_vs_man: { what: "Their BLOB/SLOB looks when we were in man. Big number: points per inbounds look they scored. Lower is better.", how: "points / inbounds looks" },
  their_inb_vs_zone: { what: "Their BLOB/SLOB looks when we were in a zone. Big number: points per inbounds look they scored. Lower is better.", how: "points / inbounds looks" },
  their_oob: {
    what: "Their baseline (BLOB) and sideline (SLOB) inbounds plays against us: how many came straight off the play, how many flowed into their half-court offense, turnovers we forced, and points per inbounds play.",
  },
  our_press: {
    what: "Our presses: how their trips against each press went. Points are per trip -- everything they scored on a trip that started against it. Lower is better.",
  },

  // ---- Turnovers ----
  tov_live: { what: "Live-ball turnovers: steals and deflections where play keeps going, so the other team can run right away. The costly kind." },
  tov_dead: { what: "Dead-ball turnovers: travels, out of bounds, violations -- play stops and the other team takes it out." },
  tov_charge: { what: "Offensive fouls, charges included." },
  tov_live_pct: { what: "Share of turnovers that were live-ball. Lower is better on offense, since those turn into transition the other way.", how: "live / all turnovers" },

  // ---- By period ----
  per_poss: { what: "Our trips in that period." },
  per_our_ppp: { what: "Points we scored per trip in that period.", how: "our points / our trips" },
  per_their_ppp: { what: "Points they scored per trip in that period.", how: "their points / their trips" },
  per_margin: { what: "Scoreboard difference for the period: our points minus theirs, free throws included." },

  // ---- Streaks ----
  streaks: { what: "Runs of three or more trips in a row, counted game by game (a run doesn't carry into the next game)." },
  scoring_runs: { what: "Times a team scored on 3 or more trips in a row. Best = the longest run." },
  stop_runs: { what: "Times a team's defense got 3 or more stops in a row (the other team didn't score). Best = the longest run." },
};

export function explainerFor(key: string): Explainer | null {
  return TERM_EXPLAINERS[key] ?? STAT_EXPLAINERS[key] ?? null;
}
