// src/lib/lineups.ts
// Lineup tracker data layer. Kept out of gameStats.ts on purpose -- that
// file is already 1000+ lines and this is a separate concern that only
// consumes possessions, never produces them.
//
// The core idea: shifts are stored, lineups are derived. A shift is one
// continuous stretch with the same five on the floor, recorded by where it
// STARTS. A possession belongs to the latest shift whose start_sequence is
// at or before its own, so nothing ever has to be written back onto the
// possessions table and the live tracker is untouched.

import { supabase } from "./supabase";
import type { Possession } from "./gameStats";

export type ShiftSide = "us" | "opponent";

/** "Team 1" and "Team 2" in a practice. Games only ever use the us side. */
export const SIDE_LABEL: Record<ShiftSide, string> = { us: "Team 1", opponent: "Team 2" };

export interface Shift {
  id: string;
  game_id: string;
  quarter: number;
  start_sequence: number;
  player_ids: string[];
  start_clock_seconds: number | null;
  source: "post_game" | "live";
  /** Which squad this five belongs to. Always "us" for a real game. */
  side: ShiftSide;
  created_at: string;
}

export type FoulLevel = "2nd" | "3rd" | "4th" | "5th";
export const FOUL_LEVELS: FoulLevel[] = ["2nd", "3rd", "4th", "5th"];

export interface LineupEvent {
  id: string;
  game_id: string;
  quarter: number;
  sequence: number;
  player_id: string;
  event_type: "foul_trouble";
  detail: FoulLevel | null;
  created_at: string;
}

export interface LineupPlayer {
  id: string;
  name: string;
  jersey: number | null;
  /** True when they belong to another roster and were called up to this one. */
  called_up: boolean;
}

// ── Reads ────────────────────────────────────────────────────────

export async function listShifts(gameId: string): Promise<Shift[]> {
  const { data, error } = await supabase
    .from("shifts")
    .select("*")
    .eq("game_id", gameId)
    .order("start_sequence", { ascending: true });
  // A missing table or an RLS block would otherwise read as "no shifts yet".
  if (error) throw new Error(`Couldn't load shifts: ${error.message}`);
  return (data ?? []) as Shift[];
}

export async function listLineupEvents(gameId: string): Promise<LineupEvent[]> {
  const { data, error } = await supabase
    .from("lineup_events")
    .select("*")
    .eq("game_id", gameId)
    .order("sequence", { ascending: true });
  if (error) throw new Error(`Couldn't load foul trouble events: ${error.message}`);
  return (data ?? []) as LineupEvent[];
}

/** On this team: home, or a team they swing to (SQL 230). */
function onTeam(p: any, rosterId: string | null): boolean {
  return !!rosterId && (p.home_roster_id === rosterId || (p.extra_roster_ids ?? []).includes(rosterId));
}

/**
 * Who's available for this game: the roster's own players, plus anyone
 * called up for this specific game (flagged, so the bench shows them
 * differently).
 *
 * A game with no roster_id falls back to every player rather than an empty
 * bench. Passing no gameId skips call-ups -- useful where the list is only
 * needed to turn ids into names.
 */
export async function listGamePlayers(rosterId: string | null, gameId?: string): Promise<LineupPlayer[]> {
  const calledUp = gameId ? await listCallUpIds(gameId) : new Set<string>();

  const { data, error } = await supabase
    .from("profiles")
    .select("id, name, jersey, home_roster_id, extra_roster_ids")
    .eq("role", "player")
    .order("jersey", { ascending: true, nullsFirst: false });

  // Surfacing this matters: a bad column name makes PostgREST reject the
  // whole request, and swallowing that into an empty array looks exactly
  // like "nobody is on this roster".
  if (error) throw new Error(`Couldn't load players: ${error.message}`);

  const rows = (data ?? []) as any[];
  const mapped: LineupPlayer[] = rows
    // Home team, a team they swing to (SQL 230), or called up for this game.
    .filter((p) => !rosterId || onTeam(p, rosterId) || calledUp.has(p.id))
    .map((p) => ({
      id: p.id,
      name: p.name ?? "",
      jersey: p.jersey ?? null,
      called_up: !!rosterId && !onTeam(p, rosterId) && calledUp.has(p.id),
    }));

  // Roster players first, call-ups after, each by jersey then name.
  return mapped.sort((a, b) => {
    if (a.called_up !== b.called_up) return a.called_up ? 1 : -1;
    if (a.jersey != null && b.jersey != null) return a.jersey - b.jersey;
    if (a.jersey != null) return -1;
    if (b.jersey != null) return 1;
    return a.name.localeCompare(b.name);
  });
}

/** Player ids called up for this specific game. */
export async function listCallUpIds(gameId: string): Promise<Set<string>> {
  const { data, error } = await supabase.from("game_call_ups").select("player_id").eq("game_id", gameId);
  if (error) throw new Error(`Couldn't load call-ups: ${error.message}`);
  return new Set(((data ?? []) as any[]).map((r) => r.player_id as string));
}

/**
 * Players eligible to be called up: anyone with the player role who isn't
 * already on this roster. Returns their own roster's name so the picker can
 * say where they're coming from.
 */
export async function listCallUpCandidates(rosterId: string | null): Promise<(LineupPlayer & { fromRoster: string })[]> {
  const [{ data, error }, { data: rosters }] = await Promise.all([
    supabase.from("profiles").select("id, name, jersey, home_roster_id, extra_roster_ids").eq("role", "player"),
    supabase.from("rosters").select("id, name"),
  ]);
  if (error) throw new Error(`Couldn't load players: ${error.message}`);
  const rosterName = new Map(((rosters ?? []) as any[]).map((r) => [r.id, r.name as string]));
  return ((data ?? []) as any[])
    .filter((p) => !onTeam(p, rosterId))
    .map((p) => ({
      id: p.id,
      name: p.name ?? "",
      jersey: p.jersey ?? null,
      called_up: true,
      fromRoster: rosterName.get(p.home_roster_id) ?? "no roster",
    }))
    .sort((a, b) => a.fromRoster.localeCompare(b.fromRoster) || (a.jersey ?? 999) - (b.jersey ?? 999) || a.name.localeCompare(b.name));
}

export async function addCallUp(gameId: string, playerId: string, userId: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from("game_call_ups").insert({ game_id: gameId, player_id: playerId, created_by: userId });
  return { error: error?.message ?? null };
}

export async function removeCallUp(gameId: string, playerId: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from("game_call_ups").delete().eq("game_id", gameId).eq("player_id", playerId);
  return { error: error?.message ?? null };
}

/**
 * The five that started the most recent game with any shifts entered, so a
 * new game's first shift can be prefilled. Restricted to the same roster --
 * last season's varsity starters are no help for a JV game.
 */
export async function lastStartingFive(rosterId: string | null, excludeGameId: string): Promise<string[] | null> {
  let q = supabase.from("games").select("id, game_date").eq("track_stats", true).order("game_date", { ascending: false }).limit(25);
  if (rosterId) q = q.eq("roster_id", rosterId);
  const { data: games } = await q;
  const ids = (games ?? []).map((g: any) => g.id).filter((id: string) => id !== excludeGameId);
  if (!ids.length) return null;

  const { data: shifts } = await supabase
    .from("shifts")
    .select("game_id, player_ids, start_sequence")
    .in("game_id", ids)
    .order("start_sequence", { ascending: true });
  if (!shifts?.length) return null;

  // Walk games newest-first and take the first one that has a shift.
  for (const id of ids) {
    const first = (shifts as any[]).find((s) => s.game_id === id);
    if (first) return first.player_ids as string[];
  }
  return null;
}

// ── Writes ───────────────────────────────────────────────────────

export async function createShift(
  gameId: string,
  quarter: number,
  startSequence: number,
  playerIds: string[],
  userId: string,
  side: ShiftSide = "us",
  startClockSeconds?: number | null,
): Promise<{ error: string | null; shift: Shift | null }> {
  if (playerIds.length !== 5) return { error: "A shift needs exactly five players.", shift: null };
  const { data, error } = await supabase
    .from("shifts")
    .insert({
      // Made here, not by the database, so a sub entered with no wifi has
      // its real id from the start and later changes to it line up.
      id: crypto.randomUUID(),
      game_id: gameId,
      quarter,
      start_sequence: startSequence,
      player_ids: playerIds,
      start_clock_seconds: startClockSeconds ?? null,
      side,
      created_by: userId,
    })
    .select()
    .single();
  return { error: error?.message ?? null, shift: (data as Shift) ?? null };
}

/**
 * Changes who's on the floor for an existing shift.
 *
 * Cascade is deliberate. The editor works in swap terms even though the
 * database stores absolute fives, so correcting "10 in for 32" to "10 in
 * for 21" has to follow through every later shift -- otherwise you'd fix
 * one shift and leave the rest of the game built on the wrong five. The
 * cascade stops at the first later shift that already mentions either
 * player, since that shift set them deliberately.
 */
export async function updateShiftFive(
  shiftId: string,
  playerIds: string[],
  allShifts: Shift[],
): Promise<{ error: string | null; shifts: Shift[] }> {
  if (playerIds.length !== 5) return { error: "A shift needs exactly five players.", shifts: allShifts };

  const target = allShifts.find((s) => s.id === shiftId);
  if (!target) return { error: "Shift not found.", shifts: allShifts };
  // Only this side cascades. Fixing who was on for Team 1 tells you nothing
  // about who was on for Team 2.
  const ordered = allShifts
    .filter((s) => (s.side ?? "us") === (target.side ?? "us"))
    .sort((a, b) => a.start_sequence - b.start_sequence);
  const idx = ordered.findIndex((s) => s.id === shiftId);
  if (idx < 0) return { error: "Shift not found.", shifts: allShifts };

  const before = ordered[idx].player_ids;
  const removed = before.filter((p) => !playerIds.includes(p));
  const added = playerIds.filter((p) => !before.includes(p));

  const updates: { id: string; player_ids: string[] }[] = [{ id: shiftId, player_ids: playerIds }];

  for (let i = idx + 1; i < ordered.length; i++) {
    const five = ordered[i].player_ids;
    // A later shift that already decided about either player wins.
    const touched = [...removed, ...added].some((p) => {
      const prev = ordered[i - 1].player_ids;
      return five.includes(p) !== prev.includes(p);
    });
    if (touched) break;
    let next = five;
    removed.forEach((p) => { next = next.filter((x) => x !== p); });
    added.forEach((p) => { if (!next.includes(p)) next = [...next, p]; });
    if (next.length !== 5) break;
    if (next.join(",") === five.join(",")) continue;
    updates.push({ id: ordered[i].id, player_ids: next });
  }

  for (const u of updates) {
    const { error } = await supabase.from("shifts").update({ player_ids: u.player_ids }).eq("id", u.id);
    if (error) return { error: error.message, shifts: allShifts };
  }

  const byId = new Map(updates.map((u) => [u.id, u.player_ids]));
  return {
    error: null,
    shifts: allShifts.map((s) => (byId.has(s.id) ? { ...s, player_ids: byId.get(s.id)! } : s)),
  };
}

/**
 * Assigns (or reassigns) which roster a game's players come from. Games
 * created before migration 102 have no roster, so they offer every player
 * until this is set.
 */
export async function setGameRoster(gameId: string, rosterId: string | null): Promise<{ error: string | null }> {
  const { error } = await supabase.from("games").update({ roster_id: rosterId }).eq("id", gameId);
  return { error: error?.message ?? null };
}

export async function deleteShift(shiftId: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from("shifts").delete().eq("id", shiftId);
  return { error: error?.message ?? null };
}

/** Sets or clears the game-clock reading for when a shift came on. */
export async function setShiftClock(shiftId: string, seconds: number | null): Promise<{ error: string | null }> {
  const { error } = await supabase.from("shifts").update({ start_clock_seconds: seconds }).eq("id", shiftId);
  return { error: error?.message ?? null };
}

export async function addFoulTrouble(
  gameId: string,
  quarter: number,
  sequence: number,
  playerId: string,
  detail: FoulLevel,
  userId: string,
): Promise<{ error: string | null; event: LineupEvent | null }> {
  const { data, error } = await supabase
    .from("lineup_events")
    .insert({ id: crypto.randomUUID(), game_id: gameId, quarter, sequence, player_id: playerId, event_type: "foul_trouble", detail, created_by: userId })
    .select()
    .single();
  return { error: error?.message ?? null, event: (data as LineupEvent) ?? null };
}

export async function deleteLineupEvent(id: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from("lineup_events").delete().eq("id", id);
  return { error: error?.message ?? null };
}

// ── Deriving lineups from shifts ─────────────────────────────────

/** The shift covering a given possession on one side -- the latest one starting at or before it. */
export function shiftForSequence(shifts: Shift[], sequence: number, side: ShiftSide = "us"): Shift | null {
  let found: Shift | null = null;
  for (const s of shifts) {
    if ((s.side ?? "us") !== side) continue;
    if (s.start_sequence <= sequence) {
      if (!found || s.start_sequence > found.start_sequence) found = s;
    }
  }
  return found;
}

/**
 * A five that plays through the end of a period is still one shift, but
 * the clock and the stint list work a period at a time. So for the math,
 * a shift whose possessions run into later periods gets a stand-in piece
 * for each of them, starting at that period's first possession it covers,
 * at the top of the period. Its id is the real one + "~p<period>";
 * baseShiftId() gives the real one back. Nothing is saved: the shift
 * list you entered doesn't change.
 */
export type SplitShift = Shift & { continues?: string };
export const baseShiftId = (id: string) => id.split("~")[0];
export function splitShiftsAtPeriods(possessions: Possession[], shifts: Shift[]): SplitShift[] {
  const out: SplitShift[] = [...shifts];
  const sides = [...new Set(shifts.map((x) => x.side ?? "us"))] as ShiftSide[];
  const bySeq = [...possessions].sort((a, b) => a.sequence - b.sequence);
  for (const side of sides) {
    const mine = shifts.filter((x) => (x.side ?? "us") === side);
    const added = new Set<string>();
    for (const p of bySeq) {
      const s = shiftForSequence(mine, p.sequence, side);
      if (!s || p.quarter === s.quarter) continue;
      const id = `${s.id}~p${p.quarter}`;
      if (added.has(id)) continue;
      added.add(id);
      out.push({ ...s, id, quarter: p.quarter, start_sequence: p.sequence, start_clock_seconds: null, continues: s.id });
    }
  }
  return out;
}

/**
 * Possession id -> the shift on each end of it.
 *
 * One rule covers games and practices both: offence goes to the latest
 * shift on the side that has the ball, defence to the latest shift on the
 * other side. In a game only "us" shifts exist, so our own possessions find
 * no defensive shift and theirs find no offensive one -- which is precisely
 * the old single-shift behaviour, just expressed once.
 */
export function assignPossessionSides(
  possessions: Possession[],
  shifts: Shift[],
): Map<string, { off: string | null; def: string | null }> {
  const sorted = [...shifts].sort((a, b) => a.start_sequence - b.start_sequence);
  const byId = new Map(sorted.map((s) => [s.id, s]));
  const out = new Map<string, { off: string | null; def: string | null }>();
  for (const p of possessions) {
    const ballSide: ShiftSide = p.team === "us" ? "us" : "opponent";
    const otherSide: ShiftSide = ballSide === "us" ? "opponent" : "us";

    // An override wins outright, but only on the side it belongs to -- a
    // second free throw reassigned to the five that earned it says nothing
    // about who was defending.
    const override = (p as any).shift_override_id ? byId.get((p as any).shift_override_id) : null;
    const overrideSide = override ? (override.side ?? "us") : null;

    out.set(p.id, {
      off: overrideSide === ballSide ? override!.id : shiftForSequence(sorted, p.sequence, ballSide)?.id ?? null,
      def: overrideSide === otherSide ? override!.id : shiftForSequence(sorted, p.sequence, otherSide)?.id ?? null,
    });
  }
  return out;
}

/** Pins one possession to a specific shift, overriding the derived rule. Null clears it. */
export async function setPossessionShift(possessionId: string, shiftId: string | null): Promise<{ error: string | null }> {
  const { error } = await supabase.from("possessions").update({ shift_override_id: shiftId }).eq("id", possessionId);
  return { error: error?.message ?? null };
}

/** Possession id -> shift id for the "us" side only. Kept for the entry screen, which paints one side at a time. */
export function assignPossessions(possessions: Possession[], shifts: Shift[], side: ShiftSide = "us"): Map<string, string> {
  const sorted = [...shifts].sort((a, b) => a.start_sequence - b.start_sequence);
  const byId = new Map(sorted.map((x) => [x.id, x]));
  const out = new Map<string, string>();
  for (const p of possessions) {
    const ov = (p as any).shift_override_id ? byId.get((p as any).shift_override_id) : null;
    if (ov && (ov.side ?? "us") === side) { out.set(p.id, ov.id); continue; }
    const s = shiftForSequence(sorted, p.sequence, side);
    if (s) out.set(p.id, s.id);
  }
  return out;
}

/**
 * A colour for each shift by WHO is out there, not by position in the list:
 * the starting five (the game's first shift) is always gold; any other five
 * used more than once gets its own colour, every time it comes back; a five
 * used only once takes one of two greys, alternating, so two one-off fives
 * in a row still read as two. See-through tints, so text stays readable in
 * either theme. Pass one squad's shifts, in game order.
 */
export const STARTER_COLOR = { bg: "rgba(239,159,39,0.16)", line: "#BA7517" };
const REPEAT_COLORS = [
  { bg: "rgba(127,119,221,0.16)", line: "#6A62C9" }, // purple
  { bg: "rgba(29,158,117,0.16)", line: "#1D8A68" },  // teal
  { bg: "rgba(216,90,48,0.15)", line: "#C4502A" },   // coral
  { bg: "rgba(55,138,221,0.16)", line: "#2F7BC6" },  // blue
  { bg: "rgba(212,83,126,0.15)", line: "#C04A73" },  // pink
  { bg: "rgba(99,153,34,0.16)", line: "#5A8A1F" },   // green
  { bg: "rgba(226,75,74,0.14)", line: "#C94443" },   // red
  { bg: "rgba(160,120,60,0.16)", line: "#8F6A35" },  // brown
];
const ONE_OFF_COLORS = [
  { bg: "rgba(136,135,128,0.07)", line: "#A9A8A1" },
  { bg: "rgba(136,135,128,0.18)", line: "#6F6E69" },
];
export function lineupColors(orderedShifts: Shift[]): Map<string, { bg: string; line: string }> {
  const out = new Map<string, { bg: string; line: string }>();
  if (!orderedShifts.length) return out;
  const uses = new Map<string, number>();
  orderedShifts.forEach((s) => { const k = lineupKey(s.player_ids); uses.set(k, (uses.get(k) ?? 0) + 1); });
  const starters = lineupKey(orderedShifts[0].player_ids);
  const repeatColor = new Map<string, { bg: string; line: string }>();
  let oneOff = 0;
  orderedShifts.forEach((s) => {
    const k = lineupKey(s.player_ids);
    if (k === starters) { out.set(s.id, STARTER_COLOR); return; }
    if ((uses.get(k) ?? 0) > 1) {
      if (!repeatColor.has(k)) repeatColor.set(k, REPEAT_COLORS[repeatColor.size % REPEAT_COLORS.length]);
      out.set(s.id, repeatColor.get(k)!);
      return;
    }
    out.set(s.id, ONE_OFF_COLORS[oneOff++ % 2]);
  });
  return out;
}

/** A stable key for a set of five, so the same five in a different order groups together. */
export function lineupKey(playerIds: string[]): string {
  return [...playerIds].sort().join("|");
}

// ── Invariants ───────────────────────────────────────────────────

/**
 * Arithmetic checks that either pass or scream. With no type checker in
 * the loop and shift entry being manual, these catch both entry mistakes
 * and aggregation bugs -- a shift with six players, a shift covering zero
 * possessions, possessions with no shift at all.
 */
export function validateShifts(possessions: Possession[], shifts: Shift[], sides: ShiftSide[] = ["us"]): string[] {
  const problems: string[] = [];
  const multi = sides.length > 1;
  const tag = (side: ShiftSide) => (multi ? `${SIDE_LABEL[side]}: ` : "");

  for (const side of sides) {
    const sorted = shifts.filter((s) => (s.side ?? "us") === side).sort((a, b) => a.start_sequence - b.start_sequence);

    sorted.forEach((s) => {
      if (s.player_ids.length !== 5) {
        problems.push(`${tag(side)}a shift starting at #${s.start_sequence} has ${s.player_ids.length} players, not 5.`);
      }
      if (new Set(s.player_ids).size !== s.player_ids.length) {
        problems.push(`${tag(side)}a shift starting at #${s.start_sequence} lists the same player twice.`);
      }
    });

    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].start_sequence === sorted[i - 1].start_sequence) {
        problems.push(`${tag(side)}two shifts both start at #${sorted[i].start_sequence}.`);
      }
    }

    const assigned = assignPossessions(possessions, shifts, side);
    const unassigned = possessions.filter((p) => !assigned.has(p.id));
    if (unassigned.length) {
      const first = unassigned.reduce((m, p) => (p.sequence < m ? p.sequence : m), Infinity);
      problems.push(`${tag(side)}${unassigned.length} possession${unassigned.length === 1 ? "" : "s"} before the first shift (from #${first}).`);
    }

    const covered = new Set(assigned.values());
    sorted.forEach((s) => {
      if (!covered.has(s.id) && possessions.length) {
        problems.push(`${tag(side)}the shift starting at #${s.start_sequence} covers no possessions.`);
      }
    });

    // A five that plays through a period change is fine: the stats split
    // it at the change on their own (splitShiftsAtPeriods).
  }

  // Intrasquad only: nobody can be on both squads at once.
  if (multi) {
    const usShifts = shifts.filter((s) => (s.side ?? "us") === "us");
    possessions.forEach((p) => {
      const a = shiftForSequence(usShifts, p.sequence, "us");
      const b = shiftForSequence(shifts, p.sequence, "opponent");
      if (!a || !b) return;
      const both = a.player_ids.filter((id) => b.player_ids.includes(id));
      if (both.length) {
        problems.push(`At #${p.sequence}, ${both.length} player${both.length === 1 ? " is" : "s are"} listed on both squads at once.`);
      }
    });
  }

  return [...new Set(problems)];
}
