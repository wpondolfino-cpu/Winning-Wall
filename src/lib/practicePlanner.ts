// src/lib/practicePlanner.ts
// Shared types + data access for the Practice Planner feature.
// Time ranges are never stored — always computed from a practice's
// start_time plus the running sum of prior blocks' duration_minutes,
// so reordering or editing a duration reflows automatically.

import { supabase } from "./supabase";
import { loadAcademicYear } from "./teamDesigner";
import { shortLabels } from "./nicknames";
import { getDrillLinkedPlays } from "./plays";

// ── Types ────────────────────────────────────────────────────

export interface Roster {
  id: string;
  name: string;
  color: string;
  roster_type: "permanent" | "seasonal";
  status: "active" | "archived";
  default_coach_name: string | null;
  sort_order: number;
  created_at: string;
}

export interface RosterWithCount extends Roster {
  member_count: number;
}

export interface AttendanceOverride {
  id: string;
  practice_id: string;
  player_id: string;
  override_type: "call_up" | "absent";
  /** Only meaningful on an absence. true = excused, false = unexcused,
   *  null = the coach hasn't said. Deliberately separate from
   *  override_type so anything asking "is this player out" — the grouping
   *  warning included — never has to know about it. */
  excused: boolean | null;
  reason: string | null;
  /** Which of the practice's rosters this call-up is joining — only set for override_type "call_up". Lets a mixed practice (e.g. Varsity + JV) show a called-up player in the right team section instead of one undifferentiated list. */
  called_up_to_roster_id: string | null;
}

export interface Season {
  id: string;
  name: string;
  is_current: boolean;
  created_at: string;
  /** When it begins. It runs until the next season starts — there's no end
   *  date, so no date can fall outside every season. */
  start_date: string | null;
}

/** A season plus what's in it, for the list in Settings. */
export interface SeasonSummary extends Season {
  games: number;
  practices: number;
  archived: boolean;
}

export interface PracticeWeek {
  id: string;
  name: string;
  /** The shared season this week belongs to — set automatically to whatever season is current at the time the week is created. */
  season_id: string | null;
  created_at: string;
}

export interface Practice {
  /** Tryout practices draw from the tryout pool instead of the roster; regular practices never see the pool. */
  is_tryout?: boolean;
  id: string;
  week_id: string | null;
  practice_date: string;
  start_time: string; // "HH:MM:SS"
  /** Per-team start / end on a combined practice (SQL 231). A team with no entry uses start_time / expected_end_time. */
  team_times?: TeamTimes | null;
  /** Coach-set, for parents. Wins over the end worked out from the blocks. */
  expected_end_time?: string | null;
  roster_ids: string[];
  status: "draft" | "published";
  /** Set by the explicit "Complete attendance" action on the Practice Day screen. Overwritten (not logged) on every later re-completion — null means attendance hasn't been taken yet. */
  attendance_taken_at: string | null;
  /** People out who the coach has said the groups are fine without ("Groups are set", SQL 227). They stay crossed out but stop the warnings. */
  groups_ok_ids?: string[];
  created_at: string;
  updated_at: string;
}

export interface PracticeBlock {
  id: string;
  practice_id: string;
  order_index: number;
  duration_minutes: number;
  /**
   * fixed    — people are assigned to a station and stay there.
   * rotating — groups belong to the block and move between stations, each
   *            splitting whoever arrives by its own rule.
   */
  station_mode: "fixed" | "rotating";
  /** 💧 A water break after this block. A marker only: it takes no minutes. */
  water_break?: boolean;
}

export interface RotationGroup {
  id: string;
  block_id: string;
  group_index: number;
  member_ids: string[];
}

export interface BlockSegment {
  id: string;
  block_id: string;
  scope_type: "roster" | "combined";
  roster_id: string | null;
  /**
   * How this section's drills run when it has more than one (SQL 232).
   * stations: at the same time, groups rotate (the default).
   * sequence: one after another, with the same group.
   */
  run_mode?: "stations" | "sequence";
}

/** Whether a section's drills run one after another (SQL 232). */
export function isSequence(seg: { run_mode?: string | null } | null | undefined): boolean {
  return seg?.run_mode === "sequence";
}

/**
 * Start and end of each drill run one after another, from the block's
 * start ("3:50 PM"): [{start: "3:50", end: "3:57"}, ...].
 */
export function sequenceTimes(blockStart: string, durations: number[]): { start: string; end: string }[] {
  const m = blockStart.match(/(\d+):(\d+)\s*(AM|PM)?/i);
  if (!m) return durations.map(() => ({ start: "", end: "" }));
  let h = Number(m[1]) % 12;
  if ((m[3] ?? "").toUpperCase() === "PM") h += 12;
  if (!m[3] && Number(m[1]) >= 12) h = Number(m[1]);
  let cur = h * 60 + Number(m[2]);
  const fmt = (t: number) => { const hh = Math.floor(t / 60) % 24; return `${((hh + 11) % 12) + 1}:${String(t % 60).padStart(2, "0")}`; };
  return durations.map(d => { const start = fmt(cur); cur += d; return { start, end: fmt(cur) }; });
}

export interface SegmentDrill {
  id: string;
  segment_id: string;
  drill_id: string | null;
  order_index: number;
  label: string | null;
  duration_minutes: number;
  goal_text: string | null;
  coach_name: string | null; // legacy single free-text field, superseded by coach_ids
  coach_ids: string[];       // real coach/admin profile ids — supports multiple coaches per drill
  group_size: number | null;
  num_groups: number | null;
  /**
   * Who is at this station.
   *
   * Only meaningful when the segment holds more than one drill — that's
   * what makes them stations. Empty means the drill's groups pool from
   * everyone attending, which is how every practice behaved before
   * stations existed.
   */
  station_member_ids: string[];
  station_tryout_member_ids: string[];
  /** Only read on a rotating block — how this station divides whoever arrives. */
  split_rule: "none" | "teams" | "size" | "size_exact";
  split_n: number | null;
  /** Overrides the library drill for this placement. Null = follow the library. */
  is_competitive: boolean | null;
  /** 🎥 Film this drill. A marker only. */
  film?: boolean;
  /**
   * A specific split for a particular rotation group at this station,
   * keyed by group index as a string. Absent = use split_rule.
   *
   * Keyed by group rather than round because each group meets each
   * station once, so the group is the stable identity — a round number
   * would shift if the stations were reordered.
   */
  split_overrides: Record<string, string[][]>;
}

// ── Rosters ──────────────────────────────────────────────────

export async function getRosters(includeArchived = false): Promise<RosterWithCount[]> {
  let query = supabase.from("rosters").select("*").order("sort_order", { ascending: true });
  if (!includeArchived) query = query.eq("status", "active");
  const { data: rosters, error } = await query;
  if (error) { console.error("Failed to load rosters:", error); return []; }

  const { data: counts } = await supabase
    .from("profiles")
    .select("home_roster_id")
    .not("home_roster_id", "is", null);

  const countMap: Record<string, number> = {};
  (counts ?? []).forEach((p: any) => {
    countMap[p.home_roster_id] = (countMap[p.home_roster_id] ?? 0) + 1;
  });

  return (rosters ?? []).map(r => ({ ...r, member_count: countMap[r.id] ?? 0 }));
}

export async function createRoster(input: {
  name: string;
  color: string;
  roster_type: "permanent" | "seasonal";
  default_coach_name?: string;
}): Promise<{ error: string | null }> {
  const { data: { user } } = await supabase.auth.getUser();
  const { data: existing } = await supabase.from("rosters").select("sort_order").order("sort_order", { ascending: false }).limit(1);
  const nextOrder = (existing?.[0]?.sort_order ?? -1) + 1;
  const { error } = await supabase.from("rosters").insert({
    name: input.name.trim(),
    color: input.color,
    roster_type: input.roster_type,
    default_coach_name: input.default_coach_name?.trim() || null,
    sort_order: nextOrder,
    created_by: user?.id,
  });
  if (error) return { error: error.code === "23505" ? "A roster with that name already exists." : error.message };
  return { error: null };
}

export async function updateRoster(id: string, patch: Partial<Pick<Roster, "name" | "color" | "default_coach_name">>): Promise<{ error: string | null }> {
  const { error } = await supabase.from("rosters").update(patch).eq("id", id);
  return { error: error?.message ?? null };
}

export async function archiveRoster(id: string): Promise<{ error: string | null }> {
  // Only seasonal rosters should ever be archived — permanent ones
  // (Varsity/JV/Freshman) always stay in the active picker.
  const { error } = await supabase.from("rosters").update({ status: "archived" }).eq("id", id);
  return { error: error?.message ?? null };
}

export async function restoreRoster(id: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from("rosters").update({ status: "active" }).eq("id", id);
  return { error: error?.message ?? null };
}

export async function setPlayerRoster(playerId: string, rosterId: string | null): Promise<{ error: string | null }> {
  const { error } = await supabase.from("profiles").update({ home_roster_id: rosterId }).eq("id", playerId);
  return { error: error?.message ?? null };
}

// ── Attendance overrides (per-practice, never touches home roster) ─

export async function getAttendanceOverrides(practiceId: string): Promise<AttendanceOverride[]> {
  const { data, error } = await supabase
    .from("practice_attendance_overrides")
    .select("*")
    .eq("practice_id", practiceId);
  if (error) { console.error("Failed to load attendance overrides:", error); return []; }
  return data ?? [];
}

export async function setAttendanceOverride(
  practiceId: string,
  playerId: string,
  overrideType: "call_up" | "absent",
  reason?: string,
  calledUpToRosterId?: string | null,
  excused?: boolean | null
): Promise<{ error: string | null }> {
  const { error } = await supabase
    .from("practice_attendance_overrides")
    .upsert(
      {
        practice_id: practiceId, player_id: playerId, override_type: overrideType,
        reason: reason?.trim() || null,
        excused: overrideType === "absent" ? (excused ?? null) : null,
        called_up_to_roster_id: overrideType === "call_up" ? (calledUpToRosterId ?? null) : null,
      },
      { onConflict: "practice_id,player_id" }
    );
  return { error: error?.message ?? null };
}

/** Set (or clear) whether an existing absence was excused. */
export async function setAbsenceExcused(
  practiceId: string, playerId: string, excused: boolean | null
): Promise<{ error: string | null }> {
  const { error } = await supabase
    .from("practice_attendance_overrides")
    .update({ excused })
    .eq("practice_id", practiceId)
    .eq("player_id", playerId)
    .eq("override_type", "absent");
  return { error: error?.message ?? null };
}

export async function clearAttendanceOverride(practiceId: string, playerId: string): Promise<{ error: string | null }> {
  const { error } = await supabase
    .from("practice_attendance_overrides")
    .delete()
    .eq("practice_id", practiceId)
    .eq("player_id", playerId);
  return { error: error?.message ?? null };
}

/**
 * One player's attendance, a row per season.
 *
 * Attendance is recorded by exception — a row exists only when someone is
 * out — so "present" has to be derived, and the denominator is the part
 * that has to be got right. Only practices where attendance was actually
 * completed are counted: a practice nobody checked looks identical to one
 * where everyone showed up, and counting it would quietly flatter the
 * whole roster.
 *
 * `awaiting` is how many published, already-happened practices are still
 * missing attendance, so the caller can say why the totals are lower than
 * expected rather than leaving it to be discovered.
 *
 * Deliberately returns counts and not a percentage. The denominator is a
 * judgement — call-ups, mid-season joiners, practices nobody took — and a
 * percentage would present that judgement as a fact.
 */
export interface SeasonAttendance {
  seasonId: string | null;
  seasonName: string;
  practices: number;
  absences: number;
  excused: number;
  unexcused: number;
  /** Absences recorded before excused/unexcused existed, or not yet answered. */
  unanswered: number;
  awaiting: number;
}

export async function getPlayerAttendance(playerId: string): Promise<SeasonAttendance[]> {
  const [{ data: profile }, { data: seasons }, { data: weeks }] = await Promise.all([
    supabase.from("profiles").select("home_roster_id, extra_roster_ids").eq("id", playerId).single(),
    supabase.from("seasons").select("id,name,created_at").order("created_at", { ascending: false }),
    supabase.from("practice_weeks").select("id,season_id"),
  ]);
  const rosterId = (profile as any)?.home_roster_id ?? null;
  const myTeams = teamsOf((profile ?? {}) as TeamMember);
  if (!rosterId && !myTeams.length) return [];

  const seasonOfWeek = new Map<string, string | null>(((weeks ?? []) as any[]).map(w => [w.id, w.season_id]));

  // Every practice this player's roster was part of.
  const { data: practices } = await supabase
    .from("practices")
    .select("id, week_id, practice_date, status, attendance_taken_at, roster_ids")
    .eq("is_template", false)   // a template would inflate the denominator
    .overlaps("roster_ids", myTeams);   // home team and any team they swing to

  const mine = (practices ?? []) as any[];
  const ids = mine.map(p => p.id);
  const { data: overrides } = ids.length
    ? await supabase.from("practice_attendance_overrides")
        .select("practice_id, override_type, excused")
        .eq("player_id", playerId).in("practice_id", ids)
    : { data: [] as any[] };

  const absenceOf = new Map<string, { excused: boolean | null }>();
  for (const o of (overrides ?? []) as any[]) {
    if (o.override_type === "absent") absenceOf.set(o.practice_id, { excused: o.excused });
  }

  const today = new Date().toISOString().slice(0, 10);
  const bySeason = new Map<string | null, SeasonAttendance>();
  const nameOf = new Map<string, string>(((seasons ?? []) as any[]).map(s => [s.id, s.name]));

  for (const p of mine) {
    const seasonId = p.week_id ? seasonOfWeek.get(p.week_id) ?? null : null;
    let row = bySeason.get(seasonId);
    if (!row) {
      row = {
        seasonId,
        seasonName: seasonId ? (nameOf.get(seasonId) ?? "Unknown season") : "No season",
        practices: 0, absences: 0, excused: 0, unexcused: 0, unanswered: 0, awaiting: 0,
      };
      bySeason.set(seasonId, row);
    }
    const happened = p.practice_date <= today;
    if (p.status !== "published" || !happened) continue;
    if (!p.attendance_taken_at) { row.awaiting += 1; continue; }

    row.practices += 1;
    const absence = absenceOf.get(p.id);
    if (!absence) continue;
    row.absences += 1;
    if (absence.excused === true) row.excused += 1;
    else if (absence.excused === false) row.unexcused += 1;
    else row.unanswered += 1;
  }

  // Newest season first, matching how seasons are listed everywhere else.
  const order = ((seasons ?? []) as any[]).map(s => s.id);
  return [...bySeason.values()]
    .filter(r => r.practices > 0 || r.awaiting > 0)
    .sort((a, b) => order.indexOf(a.seasonId ?? "") - order.indexOf(b.seasonId ?? ""));
}

/** Stamps (or re-stamps) attendance_taken_at with the current time — called by the explicit "Complete attendance" action, never automatically on a checkbox toggle. Overwrites any prior value; no history is kept. */
export async function markAttendanceTaken(practiceId: string): Promise<{ error: string | null }> {
  const { error } = await supabase
    .from("practices")
    .update({ attendance_taken_at: new Date().toISOString() })
    .eq("id", practiceId);
  return { error: error?.message ?? null };
}

/** Best-effort "last name" for sort purposes — the profile schema only stores one free-text name field, so this takes the last whitespace-separated token (e.g. "Marcus Boyd" -> "Boyd"). Falls back to the full name for single-word entries. */
export function lastNameKey(name: string): string {
  const parts = name.trim().split(/\s+/);
  return (parts[parts.length - 1] || name).toLowerCase();
}

// Computes who actually shows up to a practice: home-roster members
// of the practice's roster_ids, minus anyone absent, plus any call-ups.
// This drives groups, headcounts and the warning badge.
//
// It does NOT mirror public.is_effective_attendee(), though it used to
// claim to. That SQL function decides who may SEE a practice's plan, and
// deliberately keeps absent players in — a player off sick should still
// be able to read what they missed. Same inputs, different question.
// ── Team times on a combined practice (SQL 231) ─────────────
export type TeamTimes = Record<string, { start?: string | null; end?: string | null }>;
type Timed = { start_time: string; expected_end_time?: string | null; team_times?: TeamTimes | null; roster_ids: string[] };
const hm = (t: string | null | undefined) => (t ? t.slice(0, 5) : null);
/** 3:30 PM */
export function clock12(t: string | null | undefined): string {
  if (!t) return "";
  const [h, m] = t.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
/** A team's start and end at this practice (its own, else the practice's). */
export function teamTime(p: Timed, rosterId: string | null | undefined): { start: string; end: string | null } {
  const t = rosterId ? p.team_times?.[rosterId] : undefined;
  return { start: hm(t?.start) ?? hm(p.start_time) ?? "", end: hm(t?.end) ?? hm(p.expected_end_time) };
}
/** The time for the first of these teams that's in the practice (home first). */
export function myTeamTime(p: Timed, myTeams: string[]): { start: string; end: string | null; team: string | null } {
  const team = myTeams.find(id => p.roster_ids.includes(id)) ?? null;
  return { ...teamTime(p, team), team };
}
/** Whether the teams of this practice don't all share one start and end. */
export function hasTeamTimes(p: Timed): boolean {
  if (p.roster_ids.length < 2) return false;
  const all = p.roster_ids.map(id => teamTime(p, id));
  return all.some(t => t.start !== all[0].start || t.end !== all[0].end);
}
/**
 * One "Varsity 3:00–5:30 PM" per team, in the teams' own order (as on the
 * Rosters page: Varsity, JV, Freshman), or [] when every team shares the
 * practice's time.
 */
export function teamTimesLines(p: Timed, rosters: { id: string; name: string }[]): string[] {
  if (!hasTeamTimes(p)) return [];
  const pos = (id: string) => { const i = rosters.findIndex(r => r.id === id); return i < 0 ? 999 : i; };
  return [...p.roster_ids].sort((a, b) => pos(a) - pos(b)).map(id => {
    const t = teamTime(p, id);
    const name = rosters.find(r => r.id === id)?.name ?? "Team";
    return `${name} ${clock12(t.start)}${t.end ? `–${clock12(t.end)}` : ""}`;
  });
}
/** "Varsity 3:00 PM · JV 3:30–5:00 PM", or null when every team shares the practice's time. */
export function teamTimesLabel(p: Timed, rosters: { id: string; name: string }[]): string | null {
  const lines = teamTimesLines(p, rosters);
  return lines.length ? lines.join(" · ") : null;
}

// ── Swing players (SQL 230) ─────────────────────────────────
// A player has one home team and can also play for others
// (extra_roster_ids). On those teams they're expected at practices and
// games like anyone else; leaderboards, stats and records stay home-only.
export type TeamMember = { home_roster_id?: string | null; extra_roster_ids?: string[] | null };
/** Every team this player plays for, home first. */
export function teamsOf(p: TeamMember): string[] {
  return [...(p.home_roster_id ? [p.home_roster_id] : []), ...(p.extra_roster_ids ?? []).filter(id => id !== p.home_roster_id)];
}
/** Whether they play for this team (home or swing). */
export function playsFor(p: TeamMember, rosterId: string | null | undefined): boolean {
  return !!rosterId && teamsOf(p).includes(rosterId);
}
/**
 * Which of a practice's teams they're there with: their home team if it's
 * one of them, otherwise the first team they swing to. Null if none, so a
 * swing player in a Varsity + JV practice counts once, under home.
 */
export function practiceTeamOf(p: TeamMember, practiceRosterIds: string[]): string | null {
  return teamsOf(p).find(id => practiceRosterIds.includes(id)) ?? null;
}

/**
 * The team a player is with AT THIS PRACTICE: the team they were called up
 * to, if they were, else their own (practiceTeamOf). A JV kid called up to
 * varsity is varsity for the whole practice -- varsity's split blocks,
 * groups, stations, printout and totals -- and out of JV's.
 */
export function practiceTeamFor(
  p: TeamMember & { id: string },
  practiceRosterIds: string[],
  overrides: { player_id: string; override_type: string; called_up_to_roster_id?: string | null }[],
): string | null {
  const up = overrides.find(o => o.player_id === p.id && o.override_type === "call_up" && o.called_up_to_roster_id);
  if (up && practiceRosterIds.includes(up.called_up_to_roster_id as string)) return up.called_up_to_roster_id as string;
  return practiceTeamOf(p, practiceRosterIds);
}

/**
 * The team one level down (Varsity -> JV -> Freshman), by the teams' order.
 * Call-ups and borrowing come from here; the bottom team has none.
 */
export function rosterBelow<R extends { id: string; sort_order: number; status?: string }>(rosters: R[], rosterId: string): R | null {
  const ordered = rosters.filter(r => r.status !== "archived").sort((a, b) => a.sort_order - b.sort_order);
  const i = ordered.findIndex(r => r.id === rosterId);
  return i >= 0 ? ordered[i + 1] ?? null : null;
}

export function computeEffectiveAttendees<
  P extends { id: string; home_roster_id: string | null; extra_roster_ids?: string[] | null }
>(allPlayers: P[], practiceRosterIds: string[], overrides: AttendanceOverride[]): P[] {
  const excused = new Set(overrides.filter(o => o.override_type === "absent").map(o => o.player_id));
  const calledUpIds = overrides.filter(o => o.override_type === "call_up").map(o => o.player_id);

  const base = allPlayers.filter(
    p => practiceTeamOf(p, practiceRosterIds) !== null && !excused.has(p.id)
  );
  const calledUp = allPlayers.filter(p => calledUpIds.includes(p.id) && !base.some(b => b.id === p.id));
  return [...base, ...calledUp];
}

// ── Time math — the core "no stored time ranges" rule ───────

export interface TimedBlock extends PracticeBlock {
  start: string; // "H:MM AM/PM"
  end: string;
}

function formatClock(totalMinutesFromMidnight: number): string {
  let h = Math.floor(totalMinutesFromMidnight / 60) % 24;
  const m = totalMinutesFromMidnight % 60;
  const ampm = h >= 12 ? "PM" : "AM";
  h = h % 12; if (h === 0) h = 12;
  return `${h}:${String(m).padStart(2, "0")} ${ampm}`;
}

// startTime is "HH:MM:SS" (24-hour, as stored in Postgres `time`).
// Blocks must already be sorted by order_index.
export function computeBlockTimes(startTime: string, blocks: PracticeBlock[]): TimedBlock[] {
  const [sh, sm] = startTime.split(":").map(Number);
  let cursor = sh * 60 + sm;
  return blocks.map(b => {
    const start = formatClock(cursor);
    cursor += b.duration_minutes;
    const end = formatClock(cursor);
    return { ...b, start, end };
  });
}

export function totalDurationMinutes(blocks: PracticeBlock[]): number {
  return blocks.reduce((sum, b) => sum + b.duration_minutes, 0);
}

export function formatDuration(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

// Per-roster column totals, for the "columns don't match" soft warning.
export function columnTotals(
  blocks: PracticeBlock[],
  segmentsByBlock: Record<string, BlockSegment[]>,
  rosterIds: string[],
  /**
   * When teams arrive or leave at different times ("JV arrives 3:30"):
   * the practice start, in minutes after midnight, and each team's window.
   * A team only gets the part of a block it's actually there for.
   */
  timing?: { startMin: number; windows: Record<string, { start?: number | null; end?: number | null }> }
): Record<string, number> {
  const totals: Record<string, number> = {};
  rosterIds.forEach(id => { totals[id] = 0; });
  let cursor = timing?.startMin ?? 0;
  blocks.forEach(b => {
    const from = cursor, to = cursor + (b.duration_minutes || 0);
    cursor = to;
    const minutesFor = (id: string) => {
      const w = timing?.windows[id];
      if (!timing || !w) return b.duration_minutes;
      const a = Math.max(from, w.start ?? from), z = Math.min(to, w.end ?? to);
      return Math.max(0, z - a);
    };
    const segs = segmentsByBlock[b.id] ?? [];
    const combined = segs.some(s => s.scope_type === "combined");
    if (combined) {
      // A combined segment counts toward every column at once.
      rosterIds.forEach(id => { totals[id] += minutesFor(id); });
    } else {
      segs.forEach(s => {
        if (s.roster_id && totals[s.roster_id] !== undefined) totals[s.roster_id] += minutesFor(s.roster_id);
      });
    }
  });
  return totals;
}

/**
 * Brings a Drill Library entry (a scored `workouts` row) into the practice
 * library so it can be used in a practice.
 *
 * The two libraries are deliberately NOT one table -- a workout carries
 * scoring type, personal bests and leaderboard ranking, a practice drill
 * carries duration, group size and a linked play. Merging them would mean
 * a row where half the columns are null depending on which kind it is.
 *
 * So instead of making the picker polymorphic, a player drill is COPIED in
 * on first use. Everything downstream keeps dealing with one kind of drill,
 * and the copy is a normal practice drill afterwards -- editable, with its
 * own duration and group defaults, without touching the workout players are
 * being scored on.
 *
 * Reuses an existing copy with the same title rather than making a second
 * one, so pulling the same shooting drill into three practices doesn't
 * leave three entries in the library.
 */
export async function importWorkoutAsPracticeDrill(w: { id: string; title: string; description?: string | null; video_url?: string | null; }): Promise<PracticeDrillLibraryDrill | null> {
  const { data: existing } = await supabase
    .from("practice_drills_library").select("*").ilike("title", w.title).limit(1);
  if (existing && existing.length) return existing[0] as PracticeDrillLibraryDrill;

  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase.from("practice_drills_library").insert({
    title: w.title,
    description: w.description ?? null,
    video_url: w.video_url ?? null,
    created_by: user?.id,
  }).select().single();
  if (error) { console.error("Could not import drill:", error); return null; }
  return data as PracticeDrillLibraryDrill;
}

// ── Tryouts ──────────────────────────────────────────────────
//
// A tryout player is NOT a profile. profiles.id references auth.users, so
// no account means no profile -- and that's the right outcome anyway: a
// flagged profile would surface in leaderboards, rankings, roster counts,
// H2H opponents, badges and push targets, each needing a filter forever.
// Nothing outside this section joins to tryout_players.

export interface TryoutPlayer {
  id: string;
  season_id: string | null;
  name: string;
  jersey: number | null;
  grade: number | null;
  /** @deprecated Superseded by roster_ids. Still written, read by nothing. */
  tryout_group: "upper" | "freshman" | null;
  /**
   * Which rosters this player is in contention for.
   *
   * A tryout practice offers anyone overlapping its own roster_ids, so a
   * freshman tryout stops handing you the varsity hopefuls. Someone being
   * pulled up is just in contention for both — no special case needed.
   *
   * Empty means nobody has said yet. Deliberately not derived from grade:
   * which teams a player is up for is a judgement, and guessing it would
   * put names in front of the wrong tryout.
   */
  roster_ids: string[];
  linked_profile_id: string | null;
  /** What practice plans print. Blank = automatic short form; a linked kid uses their account's. (SQL 212) */
  nickname?: string | null;
  notes: string | null;
  status: "active" | "cut";
  created_at: string;
}

/** The pool for a season. Pass includeCut when reviewing decisions; group building wants active only. */
export async function getTryoutPlayers(
  seasonId: string | null, includeCut = false, rosterIds?: string[]
): Promise<TryoutPlayer[]> {
  let q = supabase.from("tryout_players").select("*");
  q = seasonId ? q.eq("season_id", seasonId) : q.is("season_id", null);
  if (!includeCut) q = q.eq("status", "active");
  // Anyone in contention for one of these rosters. Players with none set
  // are included rather than hidden — a name nobody has assigned yet
  // should still be findable, not silently dropped from every tryout.
  if (rosterIds?.length) q = q.or(`roster_ids.ov.{${rosterIds.join(",")}},roster_ids.eq.{}`);
  const { data, error } = await q.order("name", { ascending: true });
  if (error) { console.error("Failed to load tryout players:", error); return []; }
  return data ?? [];
}

/** Freshmen try out separately, so the group defaults from grade — but it's stored, not derived at read time, so a freshman at the varsity tryout can be moved. */
/** @deprecated Kept only so the legacy tryout_group column keeps a value. Which teams a player is up for now lives in roster_ids and is set, not derived. */
export function groupForGrade(grade: number | null): "upper" | "freshman" | null {
  if (grade == null) return null;
  return grade <= 9 ? "freshman" : "upper";
}

export async function addTryoutPlayer(
  seasonId: string | null, name: string, grade?: number | null, jersey?: number | null, rosterIds?: string[]
): Promise<{ id: string | null; error: string | null }> {
  const trimmed = name.trim();
  if (!trimmed) return { id: null, error: "Name can't be blank." };
  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase.from("tryout_players")
    .insert({ season_id: seasonId, name: trimmed, grade: grade ?? null, tryout_group: groupForGrade(grade ?? null), roster_ids: rosterIds ?? [], jersey: jersey ?? null, created_by: user?.id })
    .select("id").single();
  return { id: data?.id ?? null, error: error?.message ?? null };
}

/**
 * Reads a pasted tryout list, one player per line, the way sign-in sheets
 * and school exports actually come:
 *   Connor Houle                 name
 *   Connor Houle, 10             name, grade
 *   Houle, Connor                last, first  -> "Connor Houle"
 *   Houle, Connor, 10            last, first, grade
 *   Houle <tab> Connor <tab> Jr  spreadsheet columns, same rules
 * After a comma, a number (9, 10th, Gr 11) or Fr/So/Jr/Sr is a grade;
 * anything else is a first name. Stray spaces are tidied and an
 * ALL-CAPS name is put in normal capitals.
 */
export function parseTryoutPaste(block: string): { name: string; grade: number | null }[] {
  const GRADE_WORDS: Record<string, number> = { fr: 9, freshman: 9, so: 10, soph: 10, sophomore: 10, jr: 11, junior: 11, sr: 12, senior: 12 };
  const gradeOf = (raw: string): number | null => {
    const t = raw.trim().toLowerCase().replace(/\./g, "");
    if (!t) return null;
    if (t in GRADE_WORDS) return GRADE_WORDS[t];
    const m = t.match(/^(?:gr(?:ade)?\s*)?(\d{1,2})(?:st|nd|rd|th)?$/);
    if (!m) return null;
    const n = parseInt(m[1], 10);
    return n >= 6 && n <= 12 ? n : null;
  };
  const tidy = (s: string) => s.replace(/\s+/g, " ").trim();
  // Only fixes a name typed in all capitals ("HANRAHAN"); anything mixed is left as typed.
  const caps = (s: string) => s.split(" ").map(w =>
    w.length > 1 && w === w.toUpperCase() && /[A-Z]/.test(w)
      ? w.toLowerCase().replace(/(^|[-'])([a-z])/g, (_, p, c) => p + c.toUpperCase())
      : w).join(" ");

  const SUFFIX = /^(jr|sr|ii|iii|iv)\.?$/i;
  return block.split(/\r?\n/).map(line => {
    // Columns: a comma, a tab, or a run of 2+ spaces (a spreadsheet pasted as text).
    const parts = line.split(/\s*[,\t]\s*|\s{2,}/).map(tidy).filter(Boolean);
    if (!parts.length) return null;
    let grade: number | null = null;
    // A grade can be the last piece: "Houle, Connor, 10" or "Connor Houle, 10".
    if (parts.length > 1 && gradeOf(parts[parts.length - 1]) != null) grade = gradeOf(parts.pop()!);
    // ...or a number on the end after one space: "Houle, Connor 12".
    if (grade == null) {
      const m = parts[parts.length - 1].match(/^(.*\S)\s+(\d{1,2}(?:st|nd|rd|th)?)$/i);
      if (m && gradeOf(m[2]) != null) { grade = gradeOf(m[2]); parts[parts.length - 1] = m[1]; }
    }
    // Two pieces left means "Last, First". A Jr/III on the first name
    // belongs after the last: "Smith, John Jr" -> "John Smith Jr".
    let name: string;
    if (parts.length >= 2) {
      const first = parts.slice(1).join(" ").split(" ");
      const suffix = first.length > 1 && SUFFIX.test(first[first.length - 1]) ? first.pop()! : "";
      name = `${first.join(" ")} ${parts[0]}${suffix ? " " + suffix : ""}`;
    } else name = parts[0];
    return { name: caps(tidy(name)), grade };
  }).filter((r): r is { name: string; grade: number | null } => Boolean(r && r.name));
}

// ── Matching pool names to player accounts ──────────────────

/** A player account a tryout name might belong to. */
export interface PlayerAccountLite { id: string; name: string; graduation_year: number | null }

/** This program's player accounts (row security keeps it to the program). */
export async function getPlayerAccounts(): Promise<PlayerAccountLite[]> {
  const { data, error } = await supabase.from("profiles").select("id, name, graduation_year").eq("role", "player");
  if (error) { console.error("Failed to load player accounts:", error); return []; }
  return ((data ?? []) as PlayerAccountLite[]).filter(p => p.name);
}

// Common short names, both ways round.
const NICKNAMES: string[][] = [
  ["christopher", "chris", "topher"], ["michael", "mike", "mikey"], ["matthew", "matt"], ["nicholas", "nick", "nico"],
  ["nicholai", "nick", "nico"], ["benjamin", "ben", "benny"], ["jonathan", "jon", "john"], ["john", "jack", "johnny"],
  ["james", "jim", "jimmy", "jamie"], ["joseph", "joe", "joey"], ["joshua", "josh"], ["daniel", "dan", "danny"],
  ["anthony", "tony", "ant"], ["william", "will", "bill", "billy", "liam"], ["robert", "rob", "bob", "bobby", "robbie"],
  ["richard", "rich", "rick", "ricky"], ["thomas", "tom", "tommy"], ["alexander", "alex", "xander"], ["andrew", "andy", "drew"],
  ["zachary", "zach", "zack"], ["samuel", "sam", "sammy"], ["edward", "ed", "eddie", "ted"], ["timothy", "tim", "timmy"],
  ["jacob", "jake"], ["nathaniel", "nate", "nathan"], ["nathan", "nate"], ["gabriel", "gabe"], ["elijah", "eli"],
  ["cameron", "cam"], ["dominic", "dom"], ["jeffrey", "jeff"], ["kenneth", "ken", "kenny"], ["steven", "steve"],
  ["stephen", "steve"], ["patrick", "pat"], ["peter", "pete"], ["maxwell", "max"], ["maximilian", "max"],
  ["isaiah", "zay"], ["jayden", "jay"], ["jason", "jay"], ["cody", "dakota"], ["frederick", "fred", "freddie"],
  ["federico", "fede"], ["gregory", "greg"], ["jeremiah", "jerry"], ["lawrence", "larry"], ["leonardo", "leo"],
  ["mathew", "matt"], ["raymond", "ray"], ["ronald", "ron"], ["theodore", "theo", "ted"], ["vincent", "vince", "vinny"],
];
const nickGroups = new Map<string, Set<string>>();
for (const group of NICKNAMES) for (const n of group) {
  if (!nickGroups.has(n)) nickGroups.set(n, new Set());
  group.forEach(m => nickGroups.get(n)!.add(m));
}
const nameWords = (n: string) => n.toLowerCase().replace(/[^a-z\s'-]/g, " ").replace(/['-]/g, "").split(/\s+/).filter(w => w && !/^(jr|sr|ii|iii|iv)$/.test(w));
const nameKey = (n: string) => nameWords(n).join("");

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/** Could two first names be the same kid? Chris/Christopher, Mike/Michael, one typo. */
function firstNamesMatch(a: string, b: string): boolean {
  if (a === b) return true;
  if (nickGroups.get(a)?.has(b)) return true;
  if (a.length >= 3 && b.length >= 3 && (a.startsWith(b) || b.startsWith(a))) return true;
  return a.length >= 4 && b.length >= 4 && editDistance(a, b) <= 1;
}

/**
 * Which account a tryout name belongs to.
 *   exact -- the same name (ignoring capitals, spaces, punctuation and
 *            Jr/III) on exactly one account: safe to link on its own.
 *   close -- accounts that are probably the same kid under a different
 *            spelling (Christopher / Chris Jones, a one-letter typo in the
 *            last name): asked about, never linked without a tap.
 */
export function matchAccount(name: string, accounts: PlayerAccountLite[]): { exact: PlayerAccountLite | null; close: PlayerAccountLite[] } {
  const key = nameKey(name);
  const same = accounts.filter(a => nameKey(a.name) === key);
  if (same.length === 1) return { exact: same[0], close: [] };
  if (same.length > 1) return { exact: null, close: same };          // two kids with one name: ask
  const w = nameWords(name);
  if (w.length < 2) return { exact: null, close: [] };
  const first = w[0], last = w.slice(1).join("");
  const close = accounts.filter(a => {
    const aw = nameWords(a.name);
    if (aw.length < 2) return false;
    const aFirst = aw[0], aLast = aw.slice(1).join("");
    const lastOk = aLast === last || (last.length >= 5 && editDistance(aLast, last) <= (last.length >= 7 ? 2 : 1))
      || aw[aw.length - 1] === w[w.length - 1];                      // middle name on one side only
    return lastOk && firstNamesMatch(first, aFirst);
  });
  return { exact: null, close: close.slice(0, 4) };
}

/** A tryout name that might be a player with an account: shown to the coach to confirm. */
export interface LinkSuggestion { tryoutId: string; name: string; candidates: PlayerAccountLite[] }

/**
 * Links pool names to accounts: exact matches straight away, close ones
 * returned to ask about. Names already linked, or whose account is
 * already linked to another pool name, are left alone. "Not him" answers
 * are skipped via dismissed (tryout ids).
 */
export async function linkPoolToAccounts(
  pool: TryoutPlayer[], accounts: PlayerAccountLite[], dismissed: Set<string> = new Set()
): Promise<{ linked: number; suggestions: LinkSuggestion[] }> {
  const taken = new Set(pool.map(p => p.linked_profile_id).filter(Boolean) as string[]);
  let linked = 0;
  const suggestions: LinkSuggestion[] = [];
  for (const p of pool) {
    if (p.linked_profile_id || dismissed.has(p.id)) continue;
    const free = accounts.filter(a => !taken.has(a.id));
    const { exact, close } = matchAccount(p.name, free);
    if (exact) {
      const { error } = await linkTryoutPlayer(p.id, exact);
      if (!error) { taken.add(exact.id); linked++; }
    } else if (close.length) {
      suggestions.push({ tryoutId: p.id, name: p.name, candidates: close });
    }
  }
  return { linked, suggestions };
}

/**
 * Bulk add from a pasted list. Forty kids at a tryout is a lot of typing
 * one at a time. Every name is put in contention for rosterIds -- the
 * teams of the tryout practice it was pasted from, as Add does -- and a
 * name already in this season's pool is skipped rather than doubled.
 * Names are then matched to player accounts (see linkPoolToAccounts).
 */
export async function addTryoutPlayersBulk(
  seasonId: string | null, block: string, rosterIds: string[] = []
): Promise<{ added: number; skipped: number; linked: number; suggestions: LinkSuggestion[]; error: string | null }> {
  const none = { linked: 0, suggestions: [] as LinkSuggestion[] };
  const rows = parseTryoutPaste(block);
  if (!rows.length) return { added: 0, skipped: 0, ...none, error: "Nothing to add." };
  const [existing, accounts] = await Promise.all([getTryoutPlayers(seasonId, true), getPlayerAccounts()]);
  // Already in the pool -- by name, or as the account that name links to.
  const have = new Set(existing.map(p => nameKey(p.name)));
  existing.forEach(p => { const acct = accounts.find(a => a.id === p.linked_profile_id); if (acct) have.add(nameKey(acct.name)); });
  const fresh = rows.filter(r => { const k = nameKey(r.name); if (have.has(k)) return false; have.add(k); return true; });
  if (!fresh.length) return { added: 0, skipped: rows.length, ...none, error: null };
  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase.from("tryout_players")
    .insert(fresh.map(r => ({ season_id: seasonId, name: r.name, grade: r.grade, tryout_group: groupForGrade(r.grade), roster_ids: rosterIds, created_by: user?.id })))
    .select("*");
  if (error) return { added: 0, skipped: 0, ...none, error: error.message };
  // Accounts already linked to someone in the pool can't be linked twice.
  const result = await linkPoolToAccounts([...existing.filter(p => p.linked_profile_id), ...((data ?? []) as TryoutPlayer[])], accounts);
  return { added: fresh.length, skipped: rows.length - fresh.length, linked: result.linked, suggestions: result.suggestions, error: null };
}

/**
 * Link a pool name to a player's account. The pool entry takes the
 * account's name ("Federico Cavallini" becomes "Freddy Cavallini") and drops
 * its own nickname, so the account's nickname is used everywhere.
 */
export async function linkTryoutPlayer(id: string, account: PlayerAccountLite): Promise<{ error: string | null }> {
  return updateTryoutPlayer(id, { linked_profile_id: account.id, name: account.name, nickname: null });
}

/**
 * Linked pool entries whose account has been renamed since (or that were
 * linked before names followed the account) catch up to the account's name.
 * Returns how many changed.
 */
export async function syncLinkedTryoutNames(pool: TryoutPlayer[], accounts: PlayerAccountLite[]): Promise<number> {
  const byId = new Map(accounts.map(a => [a.id, a]));
  let n = 0;
  for (const p of pool) {
    const acct = p.linked_profile_id ? byId.get(p.linked_profile_id) : undefined;
    if (!acct || (acct.name === p.name && !p.nickname)) continue;
    const { error } = await updateTryoutPlayer(p.id, { name: acct.name, nickname: null });
    if (!error) n++;
  }
  return n;
}

export async function updateTryoutPlayer(id: string, patch: Partial<Pick<TryoutPlayer, "name" | "jersey" | "grade" | "tryout_group" | "roster_ids" | "notes" | "status" | "linked_profile_id" | "nickname">>): Promise<{ error: string | null }> {
  const { error } = await supabase.from("tryout_players").update(patch).eq("id", id);
  return { error: error?.message ?? null };
}

export async function deleteTryoutPlayer(id: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from("tryout_players").delete().eq("id", id);
  return { error: error?.message ?? null };
}

/** Wipes the pool once cuts are made. Cascades take group memberships and attendance with it — tryout data is disposable by design. */
export async function clearTryoutPool(seasonId: string | null): Promise<{ error: string | null }> {
  const { error } = await supabase.rpc("clear_tryout_pool", { p_season_id: seasonId });
  return { error: error?.message ?? null };
}

// Tryout pool attendance (SQL 224) works like practice_attendance_overrides:
// every pool kid is assumed to be there, and a row with present = false
// marks one who isn't. No excused/unexcused for tryouts.
export async function getTryoutAbsent(practiceId: string): Promise<Set<string>> {
  const { data, error } = await supabase.from("tryout_attendance").select("tryout_player_id,present").eq("practice_id", practiceId);
  if (error || !data) return new Set();
  return new Set((data as any[]).filter(r => r.present === false).map(r => r.tryout_player_id));
}

/** Mark a pool kid out (or back in) for one tryout practice. */
export async function setTryoutAbsent(practiceId: string, tryoutPlayerId: string, absent: boolean): Promise<{ error: string | null }> {
  const { error } = absent
    ? await supabase.from("tryout_attendance")
        .upsert({ practice_id: practiceId, tryout_player_id: tryoutPlayerId, present: false }, { onConflict: "practice_id,tryout_player_id" })
    : await supabase.from("tryout_attendance").delete().eq("practice_id", practiceId).eq("tryout_player_id", tryoutPlayerId);
  return { error: error?.message ?? null };
}

// ── Practice weeks ───────────────────────────────────────────

export async function getPracticeWeeks(): Promise<PracticeWeek[]> {
  const { data, error } = await supabase
    .from("practice_weeks")
    .select("*")
    .order("created_at", { ascending: false }); // newest first, per spec
  if (error) { console.error("Failed to load practice weeks:", error); return []; }
  return data ?? [];
}

/** Sunday-Saturday span containing a date — the same rule week_for_date uses. */
export function weekSpanFor(dateISO: string): { start: string; end: string } {
  const d = new Date(dateISO + "T00:00:00Z");
  const start = new Date(d);
  start.setUTCDate(d.getUTCDate() - d.getUTCDay());
  const end = new Date(start);
  end.setUTCDate(start.getUTCDate() + 6);
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

/**
 * A named week, with a date range.
 *
 * The range isn't decoration: week_for_date only matches weeks that have
 * one, so a week created without dates is invisible to the code that
 * files practices — and a practice for that same span would create a
 * duplicate date-named week beside it. `anchorDate` is the practice
 * you're making the week for.
 */
export async function createPracticeWeek(
  name: string, anchorDate?: string
): Promise<{ id: string | null; error: string | null }> {
  const { data: { user } } = await supabase.auth.getUser();
  const current = await getCurrentSeason();
  const span = anchorDate ? weekSpanFor(anchorDate) : null;
  const { data, error } = await supabase
    .from("practice_weeks")
    .insert({
      name: name.trim(), created_by: user?.id, season_id: current?.id ?? null,
      start_date: span?.start ?? null, end_date: span?.end ?? null,
    })
    .select("id")
    .single();
  return { id: data?.id ?? null, error: error?.message ?? null };
}

/** Move every practice in one week to another. */
export async function movePracticesToWeek(fromWeekId: string, toWeekId: string): Promise<{ error: string | null }> {
  const { error } = await supabase
    .from("practices")
    .update({ week_id: toWeekId, updated_at: new Date().toISOString() })
    .eq("week_id", fromWeekId);
  return { error: error?.message ?? null };
}

// Suggests "Week N" (opponent left blank) based on the highest
// "Week <number>" name found so far — a typing saver, not a hard rule.
export function suggestNextWeekName(existingWeeks: PracticeWeek[]): string {
  let maxN = 0;
  existingWeeks.forEach(w => {
    const match = w.name.match(/week\s*(\d+)/i);
    if (match) maxN = Math.max(maxN, parseInt(match[1], 10));
  });
  return `Week ${maxN + 1}`;
}

// ── Seasons (one shared season across every team) ──────────────

export async function getSeasons(): Promise<Season[]> {
  const { data, error } = await supabase.from("seasons").select("*").order("created_at", { ascending: false });
  if (error) { console.error("Failed to load seasons:", error); return []; }
  return data ?? [];
}

export async function getCurrentSeason(): Promise<Season | null> {
  const { data, error } = await supabase.from("seasons").select("*").eq("is_current", true).maybeSingle();
  if (error) { console.error("Failed to load current season:", error); return null; }
  return data;
}

/** "2026-27"-style default for the upcoming season, based on today's date — a season is assumed to start mid-year (around July), so a suggestion made anytime from July through December proposes thisYear-nextYear, and January through June proposes lastYear-thisYear. Always just a starting point in the "Start new season" prompt, not enforced. */
/**
 * The season after this one, by name.
 *
 * Derived from the season that's ending rather than from today's date:
 * a rollover in March closes 2026-27 and opens 2027-28, whereas anything
 * reading the calendar would say 2026-27 again. Falls back to the date
 * when there's no season to count from, or its name isn't a school year.
 */
export function nextSeasonNameAfter(currentName?: string | null): string {
  const m = (currentName ?? "").match(/^(\d{4})\s*-\s*(\d{2,4})$/);
  if (m) {
    const start = parseInt(m[1], 10) + 1;
    return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
  }
  return suggestNextSeasonName();
}

export function suggestNextSeasonName(): string {
  const now = new Date();
  const y = now.getFullYear();
  const startYear = now.getMonth() >= 6 ? y : y - 1; // getMonth() is 0-based; 6 = July
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
}

/** Closes out whatever season is current and opens a new one. Existing weeks keep whatever season_id they already had — only weeks created after this point pick up the new season. */
/**
 * Every season with what it holds.
 *
 * The counts are here so an accidental rollover is visible — an empty
 * season made by mistake reads as empty — and so a real season can be
 * told from a test one before anything is deleted.
 */
export async function getSeasonSummaries(): Promise<SeasonSummary[]> {
  const seasons = await getSeasons();
  const [{ data: games }, { data: weeks }, { data: arch }, { data: archIn }] = await Promise.all([
    supabase.from("games").select("season_id"),
    supabase.from("practice_weeks").select("id, season_id"),
    supabase.from("season_history").select("season_id"),
    supabase.from("inseason_history").select("season_id"),
  ]);
  const weekIds = new Map<string, string | null>(((weeks ?? []) as any[]).map(w => [w.id, w.season_id]));
  const { data: practices } = await supabase.from("practices").select("week_id").eq("is_template", false);

  const gameCount = new Map<string, number>();
  for (const g of (games ?? []) as any[]) if (g.season_id) gameCount.set(g.season_id, (gameCount.get(g.season_id) ?? 0) + 1);
  const practiceCount = new Map<string, number>();
  for (const p of (practices ?? []) as any[]) {
    const sid = p.week_id ? weekIds.get(p.week_id) : null;
    if (sid) practiceCount.set(sid, (practiceCount.get(sid) ?? 0) + 1);
  }
  const archived = new Set<string>([...((arch ?? []) as any[]), ...((archIn ?? []) as any[])]
    .map(a => a.season_id).filter(Boolean));

  return seasons.map(s => ({
    ...s,
    games: gameCount.get(s.id) ?? 0,
    practices: practiceCount.get(s.id) ?? 0,
    archived: archived.has(s.id),
  }));
}

/** Make an earlier season current again — the way back the app never had. */
export async function setCurrentSeason(id: string): Promise<{ error: string | null }> {
  // Cleared first: the database allows only one current season at a time.
  const { error: clear } = await supabase.from("seasons").update({ is_current: false }).eq("is_current", true);
  if (clear) return { error: clear.message };
  const { error } = await supabase.from("seasons").update({ is_current: true }).eq("id", id);
  if (error) return { error: error.message };
  // Grades follow the current season, so going back one moves them back.
  // A correction, not a new year: graduates keep their rosters.
  await syncGradesToSeason(false);
  return { error: null };
}

export async function updateSeason(id: string, patch: { name?: string; start_date?: string | null }): Promise<{ error: string | null }> {
  const clean: any = {};
  if (patch.name !== undefined) clean.name = patch.name.trim();
  if (patch.start_date !== undefined) clean.start_date = patch.start_date || null;
  const { error } = await supabase.from("seasons").update(clean).eq("id", id);
  if (error) return { error: error.message };
  // Moving the current season's start date can move which class is
  // "seniors". Idempotent, so harmless when it doesn't.
  if (patch.start_date !== undefined) await syncGradesToSeason(false);
  return { error: null };
}

/**
 * Delete a season.
 *
 * Games and archives fall back to no season rather than being deleted —
 * losing a season shouldn't lose a year of games. They show as unassigned
 * in Settings until they're placed.
 */
export async function deleteSeason(id: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from("seasons").delete().eq("id", id);
  return { error: error?.message ?? null };
}

/** What starting a season did to players, for the summary shown afterwards. */
export interface GradeSync {
  academic_year: number;
  grades_moved: number;
  alumni_cleared: number;
  missing_year: number;
}

/**
 * Brings every player's leaderboard group in line with the current season
 * (migration 144) and refreshes the cached grade boundary. Pass true only
 * when a NEW season starts: it also takes graduates off their home roster
 * and clears their jersey.
 */
export async function syncGradesToSeason(clearAlumniRosters: boolean): Promise<GradeSync | null> {
  const { data, error } = await supabase.rpc("sync_grades_to_season", { p_clear_alumni_rosters: clearAlumniRosters });
  await loadAcademicYear(true);
  if (error) { console.error("Grade sync failed:", error); return null; }
  return data as GradeSync;
}

export async function startNewSeason(name: string, startDate?: string): Promise<{ id: string | null; error: string | null; sync?: GradeSync | null }> {
  const { data: { user } } = await supabase.auth.getUser();
  const { error: clearError } = await supabase.from("seasons").update({ is_current: false }).eq("is_current", true);
  if (clearError) return { id: null, error: clearError.message };
  const { data, error } = await supabase
    .from("seasons")
    // Starts today unless told otherwise. The date is what everything else
    // files against, so a season without one would swallow nothing.
    .insert({ name: name.trim(), is_current: true, start_date: startDate ?? new Date().toISOString().slice(0, 10), created_by: user?.id })
    .select("id")
    .single();
  if (error) return { id: null, error: error.message };
  // Everyone moves up a grade the moment the season starts. Runs after the
  // insert so it reads the new season; the leaderboard archive (when there
  // is one) has already run by now, so past seasons keep their labels.
  const sync = await syncGradesToSeason(true);
  return { id: data?.id ?? null, error: null, sync };
}

// ── Practices CRUD ───────────────────────────────────────────

export async function createPractice(input: {
  practice_date: string;
  start_time: string;
  expected_end_time?: string | null;
  roster_ids: string[];
  week_id?: string | null;
  is_tryout?: boolean;
}): Promise<{ id: string | null; error: string | null }> {
  const { data: { user } } = await supabase.auth.getUser();
  // Files by DATE, not by "most recent week".
  //
  // Every listing path filters by week, so a null week_id means a
  // practice that exists with nowhere in the UI to appear. Nothing offers
  // that as a choice any more, and this fallback means the default path
  // can't produce one either.
  //
  // The old fallback grabbed whatever week was created last, which put a
  // practice for Aug 24 inside a week labelled Aug 17-23 — a header
  // visibly contradicting the rows under it. Weeks have date ranges now
  // (migration 115), so the right week can be found, or created.
  let weekId = input.week_id ?? null;
  if (!weekId) {
    const { data } = await supabase.rpc("week_for_date", { p_date: input.practice_date, p_season_id: (await getCurrentSeason())?.id ?? null });
    weekId = (data as string) ?? null;
  }
  const { data, error } = await supabase
    .from("practices")
    .insert({
      practice_date: input.practice_date,
      start_time: input.start_time,
      // Listed explicitly because this insert names its columns — a field
      // left out here is dropped without any error.
      expected_end_time: input.expected_end_time ?? null,
      roster_ids: input.roster_ids,
      week_id: weekId,
      is_tryout: input.is_tryout ?? false,
      status: "draft",
      created_by: user?.id,
    })
    .select("id")
    .single();
  return { id: data?.id ?? null, error: error?.message ?? null };
}

export async function updatePractice(id: string, patch: Partial<Pick<Practice, "practice_date" | "start_time" | "roster_ids" | "week_id" | "team_times">>): Promise<{ error: string | null }> {
  const { error } = await supabase.from("practices").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id);
  return { error: error?.message ?? null };
}

/** "Groups are set": the warnings stop for everyone out right now. Pass [] to undo. */
export async function setGroupsConfirmed(id: string, outIds: string[]): Promise<{ error: string | null }> {
  const { error } = await supabase.from("practices").update({ groups_ok_ids: outIds }).eq("id", id);
  return { error: error?.message ?? null };
}

export async function setPracticeStatus(id: string, status: "draft" | "published"): Promise<{ error: string | null }> {
  const { error } = await supabase.from("practices").update({ status }).eq("id", id);
  return { error: error?.message ?? null };
}

export async function deletePractice(id: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from("practices").delete().eq("id", id);
  return { error: error?.message ?? null };
}

export async function getPractice(id: string): Promise<Practice | null> {
  const { data, error } = await supabase.from("practices").select("*").eq("id", id).single();
  if (error) { console.error("Failed to load practice:", error); return null; }
  return data;
}

// Player-facing: the single most recent published practice for their
// roster. Read-only, no history -- once a newer practice publishes,
// this naturally returns that one instead (nothing "deleted", the
// old one just stops being the most recent published match).
export async function getCurrentPublishedPracticeForRoster(rosterId: string | string[]): Promise<Practice | null> {
  const ids = Array.isArray(rosterId) ? rosterId : [rosterId];
  if (!ids.length) return null;
  const { data, error } = await supabase.from("practices").select("*")
    .eq("status", "published")
    .overlaps("roster_ids", ids)
    .order("practice_date", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) { console.error("Failed to load current practice:", error); return null; }
  return data;
}

/**
 * Every practice in these weeks, in one request (by date), grouped by
 * week. The Practices page used to ask once per week.
 */
export async function getPracticesInWeeks(weekIds: string[]): Promise<Record<string, Practice[]>> {
  const out: Record<string, Practice[]> = Object.fromEntries(weekIds.map(id => [id, [] as Practice[]]));
  const rows = await selectIn<Practice>("practices", "*", "week_id", weekIds, q => q.order("practice_date", { ascending: true }));
  for (const p of rows) if (p.week_id && out[p.week_id]) out[p.week_id].push(p);
  return out;
}

// Clones a whole practice — blocks, segments, and drills — into a new
// draft practice. Attendance overrides and group assignments are NOT
// copied (those are day-specific), so the copy starts clean.
/**
 * Practices you could copy a drill out of, newest first.
 *
 * Kept deliberately thin — id, date and how many drills — because the
 * picker loads this for every practice you've ever run and only fetches
 * the drills for the one you actually open.
 */
export interface PastPracticeSummary { id: string; practice_date: string; }

export async function getPastPracticesForCopy(excludeId: string): Promise<PastPracticeSummary[]> {
  // Deliberately no drill count. Getting one means joining segment_drills
  // through two tables for every practice you've ever run, and the count
  // only saves a tap on the rare practice that turns out to be empty —
  // which the next screen says plainly anyway.
  const { data } = await supabase
    .from("practices").select("id, practice_date")
    .neq("id", excludeId)
    .eq("is_template", false)   // a template has no real date to show
    .order("practice_date", { ascending: false });
  return (data ?? []) as PastPracticeSummary[];
}

/** Every drill placement in one practice, for the copy picker. */
export interface CopyableDrill {
  drill: SegmentDrill;
  title: string;
  groupCount: number;
  coachCount: number;
}

export async function getCopyableDrills(practiceId: string): Promise<CopyableDrill[]> {
  const [blocks, library] = await Promise.all([
    getPracticeBlocks(practiceId), getPracticeDrillLibrary(),
  ]);
  const titleById = Object.fromEntries(library.drills.map(d => [d.id, d.title]));
  const out: CopyableDrill[] = [];
  for (const block of blocks) {
    for (const seg of await getSegments(block.id)) {
      for (const d of await getSegmentDrills(seg.id)) {
        const groups = await getSegmentDrillGroups(d.id);
        out.push({
          drill: d,
          title: (d.drill_id ? titleById[d.drill_id] : null) ?? d.label ?? "Untitled drill",
          groupCount: groups.length,
          coachCount: (d.coach_ids ?? []).length,
        });
      }
    }
  }
  return out;
}

/**
 * Copy a drill placement into another practice, with everything that
 * belongs to the placement rather than the library drill: the sub-label,
 * duration, note, coaches, groups, station membership and split rule.
 *
 * Groups are filtered to people actually at the target practice. A group
 * saved three weeks ago can easily hold someone who has since left, and
 * copying it verbatim would print a name that won't be there — the
 * attention badge wouldn't catch it either, since it only counts players
 * marked absent, and someone off the roster isn't marked anything.
 *
 * Returns what was dropped so the caller can say so rather than letting
 * it be discovered on the sheet.
 */
export async function copyDrillToSegment(
  sourceDrillId: string, targetSegmentId: string, orderIndex: number, attendeeIds: string[]
): Promise<{ id: string | null; droppedFromGroups: number; error: string | null }> {
  const { data: src } = await supabase.from("segment_drills").select("*").eq("id", sourceDrillId).single();
  if (!src) return { id: null, droppedFromGroups: 0, error: "That drill no longer exists." };

  const attending = new Set(attendeeIds);
  const keep = (ids: string[]) => (ids ?? []).filter(id => attending.has(id));

  const { id: newId, error } = await createSegmentDrill(targetSegmentId, {
    drill_id: src.drill_id, order_index: orderIndex, label: src.label,
    duration_minutes: src.duration_minutes, goal_text: src.goal_text,
    coach_name: src.coach_name, coach_ids: src.coach_ids ?? [],
    group_size: src.group_size, num_groups: src.num_groups,
    split_rule: src.split_rule ?? "none", split_n: src.split_n ?? null,
    film: src.film ?? false,
    station_member_ids: keep(src.station_member_ids),
    station_tryout_member_ids: keep(src.station_tryout_member_ids),
  } as any);
  if (error || !newId) return { id: null, droppedFromGroups: 0, error: error ?? "Couldn't create the drill." };

  const groups = await getSegmentDrillGroups(sourceDrillId);
  const { dropped, placed } = await copyGroupsTo(newId, groups, keep);
  // The teams inside each group come along too, the same as duplicating a practice.
  const teams = carryTeams(src.split_overrides, placed, keep);
  if (Object.keys(teams).length) await setAllSplitOverrides(newId, teams);
  return { id: newId, droppedFromGroups: dropped, error: null };
}

/**
 * Copy one practice's blocks, segments and drills into another.
 *
 * Shared by duplicate and by starting from a template, so the two can't
 * drift — the inline version this replaced had silently fallen behind,
 * dropping coach assignments, station membership and split rules because
 * it predated them.
 *
 * `withPeople` decides whether anything naming actual players comes
 * along. A duplicate of last Tuesday should keep its groups; a template
 * should not, because a template carrying November's groups into March is
 * the same staleness problem as a saved arrangement.
 */
/**
 * A reusable starting point. No date, no week — so every listing path
 * that filters by week already excludes it, which is the whole reason
 * templates live in the practices table rather than a parallel one.
 */
export interface PracticeTemplate {
  id: string;
  template_name: string;
  roster_label: string | null;
  created_at: string;
  blockCount: number;
  drillCount: number;
}

export async function getPracticeTemplates(): Promise<PracticeTemplate[]> {
  const { data, error } = await supabase
    .from("practices")
    .select("id, template_name, roster_label, created_at")
    .eq("is_template", true)
    .order("created_at", { ascending: false });
  if (error) { console.error("Failed to load templates:", error); return []; }
  const rows = (data ?? []) as any[];
  return Promise.all(rows.map(async r => {
    const blocks = await getPracticeBlocks(r.id);
    let drillCount = 0;
    for (const b of blocks) {
      for (const seg of await getSegments(b.id)) drillCount += (await getSegmentDrills(seg.id)).length;
    }
    return {
      ...r, template_name: r.template_name ?? "Untitled template",
      blockCount: blocks.length, drillCount,
    };
  }));
}

/**
 * Save a practice's shape as a template.
 *
 * Groups, station membership and split overrides are deliberately left
 * behind: they name specific people on a specific day, and a template
 * carrying November's groups into March is the staleness problem saved
 * arrangements already have. Everything else — structure, durations,
 * drills, notes, coaches, split rules — comes across.
 */
export async function savePracticeAsTemplate(
  practiceId: string, name: string, rosterLabel?: string | null, withDrills = true
): Promise<{ id: string | null; error: string | null }> {
  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase
    .from("practices")
    .insert({
      is_template: true, template_name: name.trim(),
      roster_label: rosterLabel?.trim() || null,
      // A template is dateless, but the column is not nullable — today's
      // date is a placeholder nothing reads, since is_template excludes it
      // from every path that looks at dates.
      practice_date: new Date().toISOString().slice(0, 10),
      start_time: "00:00:00", roster_ids: [], week_id: null,
      status: "draft", created_by: user?.id,
    })
    .select("id").single();
  if (error || !data) return { id: null, error: error?.message ?? "Couldn't create the template." };

  // "Timings only" isn't a different kind of template — it's the same
  // copy with the drills left out. Nothing records which it was, because
  // the picker can just read what's in it, and a description computed
  // from the content can't fall out of step with the content.
  await copyPracticeContents(practiceId, data.id, { withPeople: false, withDrills });
  return { id: data.id, error: null };
}

/** A blank template, built from scratch (+ New template on the Practices page). */
export async function createEmptyTemplate(name: string, rosterLabel?: string | null): Promise<{ id: string | null; error: string | null }> {
  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase
    .from("practices")
    .insert({
      is_template: true, template_name: name.trim() || "Untitled template",
      roster_label: rosterLabel?.trim() || null,
      // Same placeholders as savePracticeAsTemplate: nothing reads them.
      practice_date: new Date().toISOString().slice(0, 10),
      start_time: "00:00:00", roster_ids: [], week_id: null,
      status: "draft", created_by: user?.id,
    })
    .select("id").single();
  if (error || !data) return { id: null, error: error?.message ?? "Couldn't create the template." };
  return { id: data.id, error: null };
}

/**
 * Pour a template's blocks into an existing practice.
 *   add     -- after the blocks already there (the default)
 *   replace -- the practice's own blocks are deleted first
 */
export async function applyTemplateToPractice(
  templateId: string, practiceId: string, mode: "add" | "replace" = "add"
): Promise<{ error: string | null }> {
  try {
    const existing = await getPracticeBlocks(practiceId);
    let orderOffset = 0;
    if (mode === "replace") {
      for (const b of existing) {
        const { error } = await deleteBlock(b.id);
        if (error) return { error };
      }
    } else if (existing.length) {
      orderOffset = Math.max(...existing.map(b => b.order_index)) + 1;
    }
    await copyPracticeContents(templateId, practiceId, { withPeople: false, orderOffset });
    return { error: null };
  } catch (e: any) {
    return { error: e.message ?? "Couldn't apply the template." };
  }
}

export async function renamePracticeTemplate(id: string, name: string, rosterLabel?: string | null): Promise<{ error: string | null }> {
  const { error } = await supabase.from("practices")
    .update({ template_name: name.trim(), roster_label: rosterLabel?.trim() || null }).eq("id", id);
  return { error: error?.message ?? null };
}

export async function deletePracticeTemplate(id: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from("practices").delete().eq("id", id).eq("is_template", true);
  return { error: error?.message ?? null };
}

/**
 * Where practice time actually went, by drill category.
 *
 * Clock minutes, not coaching minutes: a five-minute block running three
 * stations counts as five, so the categories add up to the real length of
 * the practices behind them. Fifteen would answer a different question —
 * how much work happened — and would make the totals disagree with the
 * calendar.
 *
 * Published practices only. A draft you never ran shouldn't be in a
 * season total, and neither should a template.
 *
 * Drills with no category are reported rather than dropped. Silently
 * losing their minutes would make every other number look bigger than it
 * is, so they get a row that says to go and tag them.
 */
/**
 * Where practice time actually went, by drill tag.
 *
 * Tags rather than category, because a five-minute drill is often two
 * skills at once — dribbling AND finishing — and a single category can't
 * say so. A tag can, and "Stations" stops being pressed into service as a
 * category when it's really a shape.
 *
 * The consequence, stated plainly: tag minutes DON'T add up to the length
 * of your practices. That five-minute drill gives five minutes to both
 * tags. So a percentage here is "this share of practice time touched that
 * tag", measured against real practice minutes — coherent, and not
 * expected to reach 100.
 *
 * Clock minutes, so a five-minute block of three stations counts as five.
 * Published practices only, and never a template.
 */
export interface TagMinutes {
  tag: string | null;   // null = the untagged row
  minutes: number;
  practiceCount: number;
  drillIds: string[];   // what to offer when you click through to tag them
}

export interface PracticeTimeReport {
  totalMinutes: number;
  practiceCount: number;
  rows: TagMinutes[];
}

export async function getPracticeTimeReport(
  seasonId: string | null, rosterId?: string | null
): Promise<PracticeTimeReport> {
  const [{ data: weeks }, library] = await Promise.all([
    supabase.from("practice_weeks").select("id, season_id"),
    getPracticeDrillLibrary(),
  ]);
  const { tagsByDrill } = library;
  const weeksInScope = new Set(
    ((weeks ?? []) as any[])
      .filter(w => seasonId === null || w.season_id === seasonId)
      .map(w => w.id)
  );

  const { data: practices } = await supabase
    .from("practices")
    .select("id, week_id, roster_ids")
    .eq("is_template", false)
    .eq("status", "published");

  const inScope = ((practices ?? []) as any[]).filter(p =>
    p.week_id && weeksInScope.has(p.week_id) &&
    (!rosterId || (p.roster_ids ?? []).includes(rosterId))
  );
  if (!inScope.length) return { totalMinutes: 0, practiceCount: 0, rows: [] };

  const minutes = new Map<string | null, number>();
  const seenIn = new Map<string | null, Set<string>>();
  const drillsFor = new Map<string | null, Set<string>>();
  let totalMinutes = 0;

  const add = (key: string | null, mins: number, practiceId: string, libraryDrillId?: string | null) => {
    minutes.set(key, (minutes.get(key) ?? 0) + mins);
    if (!seenIn.has(key)) seenIn.set(key, new Set());
    seenIn.get(key)!.add(practiceId);
    if (libraryDrillId) {
      if (!drillsFor.has(key)) drillsFor.set(key, new Set());
      drillsFor.get(key)!.add(libraryDrillId);
    }
  };

  for (const p of inScope) {
    for (const block of await getPracticeBlocks(p.id)) {
      // The block's own duration is the clock time, however many drills or
      // parallel stations sit inside it.
      totalMinutes += block.duration_minutes;
      const drills = (await Promise.all(
        (await getSegments(block.id)).map(seg => getSegmentDrills(seg.id))
      )).flat();

      if (drills.length === 0) { add(null, block.duration_minutes, p.id); continue; }

      // Share the block's clock minutes out by each drill's own duration,
      // so parallel stations split the block rather than multiplying it.
      const weights = drills.map(d => d.duration_minutes || 1);
      const totalWeight = weights.reduce((a, b) => a + b, 0);
      drills.forEach((d, i) => {
        const share = (weights[i] / totalWeight) * block.duration_minutes;
        const tags = d.drill_id ? (tagsByDrill[d.drill_id] ?? []) : [];
        if (tags.length === 0) { add(null, share, p.id, d.drill_id); return; }
        // Every tag gets the drill's full minutes — that's the point, and
        // why the column doesn't sum to the practice length.
        tags.forEach(t => add(t, share, p.id, d.drill_id));
      });
    }
  }

  const rows: TagMinutes[] = [...minutes.entries()]
    .map(([tag, m]) => ({
      tag,
      minutes: Math.round(m),
      practiceCount: seenIn.get(tag)?.size ?? 0,
      drillIds: [...(drillsFor.get(tag) ?? [])],
    }))
    .filter(r => r.minutes > 0)
    .sort((a, b) => b.minutes - a.minutes);

  return { totalMinutes: Math.round(totalMinutes), practiceCount: inScope.length, rows };
}

/** The drills behind the untagged row, so they can be tagged in place. */
export async function getDrillsByIds(ids: string[]): Promise<{ id: string; title: string; tags: string[] }[]> {
  if (!ids.length) return [];
  const [{ data: drills }, { data: links }] = await Promise.all([
    supabase.from("practice_drills_library").select("id,title").in("id", ids),
    supabase.from("practice_drill_tag_links").select("drill_id,tag_name").in("drill_id", ids),
  ]);
  const tags: Record<string, string[]> = {};
  ((links ?? []) as any[]).forEach(l => { (tags[l.drill_id] ??= []).push(l.tag_name); });
  return ((drills ?? []) as any[])
    .map(d => ({ id: d.id, title: d.title, tags: tags[d.id] ?? [] }))
    .sort((a, b) => a.title.localeCompare(b.title));
}

/** Replace one drill's tags — the whole set, since that's how they're stored. */
export async function setDrillTags(drillId: string, tags: string[]): Promise<{ error: string | null }> {
  await supabase.from("practice_drill_tag_links").delete().eq("drill_id", drillId);
  const clean = [...new Set(tags.map(t => t.trim()).filter(Boolean))];
  if (clean.length) {
    // tag_name is a foreign key onto practice_drill_tags, so a tag that
    // doesn't exist yet has to be created before it can be linked —
    // otherwise a brand-new tag fails the constraint.
    await ensureTagsExist(clean);
    const { error } = await supabase.from("practice_drill_tag_links")
      .insert(clean.map(t => ({ drill_id: drillId, tag_name: t })));
    if (error) return { error: error.message };
  }
  return { error: null };
}

/** Every tag already in use, for suggesting rather than retyping. */
export async function getAllDrillTags(): Promise<string[]> {
  const { data } = await supabase.from("practice_drill_tag_links").select("tag_name");
  return [...new Set(((data ?? []) as any[]).map(t => t.tag_name))].sort();
}

export async function copyPracticeContents(
  fromPracticeId: string, toPracticeId: string, opts: { withPeople: boolean; withDrills?: boolean; orderOffset?: number }
): Promise<void> {
  const withDrills = opts.withDrills !== false;
  const blocks = await getPracticeBlocks(fromPracticeId);
  for (const block of blocks) {
    // orderOffset puts the copies after blocks already in the practice.
    const { id: newBlockId } = await createBlock(toPracticeId, block.duration_minutes, block.order_index + (opts.orderOffset ?? 0));
    if (!newBlockId) continue;
    if (block.station_mode === "rotating") await setBlockStationMode(newBlockId, "rotating");
    if (block.water_break) await updateBlock(newBlockId, { water_break: true });
    if (opts.withPeople && block.station_mode === "rotating") {
      const rot = await getRotationGroups(block.id);
      if (rot.length) await setRotationGroups(newBlockId, rot.map(g => g.member_ids));
    }

    for (const seg of await getSegments(block.id)) {
      const { id: newSegId } = await createSegment(newBlockId, seg.scope_type, seg.roster_id);
      if (!newSegId) continue;
      if (isSequence(seg)) await setSegmentRunMode(newSegId, "sequence");
      if (!withDrills) continue;
      for (const d of await getSegmentDrills(seg.id)) {
        const { id: newDrillId } = await createSegmentDrill(newSegId, {
          drill_id: d.drill_id, order_index: d.order_index, label: d.label,
          duration_minutes: d.duration_minutes, goal_text: d.goal_text,
          coach_name: d.coach_name, coach_ids: d.coach_ids ?? [],
          group_size: d.group_size, num_groups: d.num_groups,
          is_competitive: d.is_competitive ?? null,
          film: d.film ?? false,
          split_rule: d.split_rule ?? "none", split_n: d.split_n ?? null,
          // Named players only travel on a duplicate.
          station_member_ids: opts.withPeople ? (d.station_member_ids ?? []) : [],
          station_tryout_member_ids: opts.withPeople ? (d.station_tryout_member_ids ?? []) : [],
          split_overrides: {},
        } as any);
        if (!newDrillId || !opts.withPeople) continue;

        const groups = await getSegmentDrillGroups(d.id);
        // A station drill's teams belong to the block's rotation groups,
        // which are copied as they are, so they come along unchanged.
        if (!groups.length && Object.keys(d.split_overrides ?? {}).length) await setAllSplitOverrides(newDrillId, d.split_overrides);
        if (groups.length) {
          const { placed } = await copyGroupsTo(newDrillId, groups);
          const teams = carryTeams(d.split_overrides, placed);
          if (Object.keys(teams).length) await setAllSplitOverrides(newDrillId, teams);
        }
      }
    }
  }
}

export async function duplicatePractice(id: string, newDate: string): Promise<{ id: string | null; error: string | null }> {
  const original = await getPractice(id);
  if (!original) return { id: null, error: "Practice not found." };

  const { id: newId, error: createErr } = await createPractice({
    practice_date: newDate,
    start_time: original.start_time,
    roster_ids: original.roster_ids,
    week_id: original.week_id,
  });
  if (createErr || !newId) return { id: null, error: createErr };
  // Team start / end times come along (SQL 231).
  if (original.team_times && Object.keys(original.team_times).length) {
    await supabase.from("practices").update({ team_times: original.team_times }).eq("id", newId);
  }

  await copyPracticeContents(id, newId, { withPeople: true });
  return { id: newId, error: null };
}

// ── Blocks ───────────────────────────────────────────────────

export async function getPracticeBlocks(practiceId: string): Promise<PracticeBlock[]> {
  const { data, error } = await supabase.from("practice_blocks").select("*").eq("practice_id", practiceId).order("order_index", { ascending: true });
  if (error) { console.error("Failed to load blocks:", error); return []; }
  return data ?? [];
}

export async function createBlock(practiceId: string, durationMinutes: number, orderIndex?: number): Promise<{ id: string | null; error: string | null }> {
  let idx = orderIndex;
  if (idx === undefined) {
    const existing = await getPracticeBlocks(practiceId);
    idx = existing.length;
  }
  const { data, error } = await supabase.from("practice_blocks")
    .insert({ practice_id: practiceId, duration_minutes: durationMinutes, order_index: idx })
    .select("id").single();
  return { id: data?.id ?? null, error: error?.message ?? null };
}

export async function updateBlock(id: string, patch: Partial<Pick<PracticeBlock, "duration_minutes" | "order_index" | "water_break">>): Promise<{ error: string | null }> {
  const { error } = await supabase.from("practice_blocks").update(patch).eq("id", id);
  return { error: error?.message ?? null };
}

export async function deleteBlock(id: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from("practice_blocks").delete().eq("id", id);
  return { error: error?.message ?? null };
}

export async function reorderBlocks(orderedIds: string[]): Promise<void> {
  await Promise.all(orderedIds.map((id, i) => supabase.from("practice_blocks").update({ order_index: i }).eq("id", id)));
}

// ── Segments ─────────────────────────────────────────────────

export async function getSegments(blockId: string): Promise<BlockSegment[]> {
  const { data, error } = await supabase.from("block_segments").select("*").eq("block_id", blockId);
  if (error) { console.error("Failed to load segments:", error); return []; }
  return data ?? [];
}

export async function createSegment(blockId: string, scopeType: "roster" | "combined", rosterId: string | null): Promise<{ id: string | null; error: string | null }> {
  const { data, error } = await supabase.from("block_segments")
    .insert({ block_id: blockId, scope_type: scopeType, roster_id: scopeType === "roster" ? rosterId : null })
    .select("id").single();
  return { id: data?.id ?? null, error: error?.message ?? null };
}

/** Stations or one after another, for a section with 2+ drills (SQL 232). */
export async function setSegmentRunMode(id: string, mode: "stations" | "sequence"): Promise<{ error: string | null }> {
  const { error } = await supabase.from("block_segments").update({ run_mode: mode }).eq("id", id);
  return { error: error?.message ?? null };
}

export async function deleteSegment(id: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from("block_segments").delete().eq("id", id);
  return { error: error?.message ?? null };
}

// ── Segment drills ───────────────────────────────────────────

export async function getSegmentDrills(segmentId: string): Promise<SegmentDrill[]> {
  const { data, error } = await supabase.from("segment_drills").select("*").eq("segment_id", segmentId).order("order_index", { ascending: true });
  if (error) { console.error("Failed to load segment drills:", error); return []; }
  return data ?? [];
}

export async function createSegmentDrill(segmentId: string, input: Partial<Omit<SegmentDrill, "id" | "segment_id">>): Promise<{ id: string | null; error: string | null }> {
  const { data, error } = await supabase.from("segment_drills")
    .insert({ segment_id: segmentId, ...input })
    .select("id").single();
  return { id: data?.id ?? null, error: error?.message ?? null };
}

export async function updateSegmentDrill(id: string, patch: Partial<Omit<SegmentDrill, "id" | "segment_id">>): Promise<{ error: string | null }> {
  const { error } = await supabase.from("segment_drills").update(patch).eq("id", id);
  return { error: error?.message ?? null };
}

/**
 * Deal the people at a block across its stations.
 *
 * One write per drill rather than a single row, because a station is a
 * property of the drill it belongs to — nothing else needs to know the
 * split exists, including the code that reads groups.
 */
/**
 * Divide a rotating group at one station.
 *
 * Deterministic, and that isn't an implementation detail — the printout
 * has to agree with the app, so the same group at the same station must
 * always split the same way. Members are taken in order, which also means
 * reordering a group in the dialog is how you change who ends up with
 * whom.
 *
 * Nobody is left out: "groups of 2" on five people makes 2 + 3 rather
 * than two pairs and a spare, because sitting a player out of a shooting
 * drill isn't what the rule meant.
 */
export function splitForStation(
  memberIds: string[], rule: "none" | "teams" | "size" | "size_exact", n: number | null
): string[][] {
  if (rule === "none" || !n || n < 1 || memberIds.length === 0) return [memberIds];

  if (rule === "teams") {
    const sides: string[][] = Array.from({ length: Math.min(n, memberIds.length) }, () => []);
    memberIds.forEach((id, i) => sides[i % sides.length].push(id));
    return sides;
  }

  // Two ways to make groups of n, and which is right depends on the drill.
  //
  // "size" — the spare joins a group. Three in pairs makes a three, which
  // is better than leaving someone alone at a basket for form shooting.
  //
  // "size_exact" — the groups stay exactly n and the spare waits. Three at
  // a two-person drill is a pair and one rotating in, because the drill
  // physically can't take three.
  const whole = Math.floor(memberIds.length / n);
  if (whole === 0) return [memberIds];
  const out: string[][] = Array.from({ length: whole }, (_, i) => memberIds.slice(i * n, i * n + n));
  const spare = memberIds.slice(whole * n);
  if (rule === "size_exact") return spare.length ? [...out, spare] : out;
  spare.forEach((id, i) => out[i % out.length].push(id));
  return out;
}

/**
 * Which group is at which station, per round.
 *
 * Generated rather than configured: group i starts at station i and
 * everyone shifts along by one each round, which is how a rotation is
 * actually run. Returns rounds[roundIndex][stationIndex] = group index.
 */
/**
 * The split a group actually gets at a station — the coach's override if
 * there is one, otherwise the rule applied to whoever's there.
 *
 * Everything that needs a split goes through this, so the dialog, the
 * printout and the wins tool can't disagree about what's happening at a
 * station.
 */
export function resolvedSplit(
  drill: Pick<SegmentDrill, "split_rule" | "split_n" | "split_overrides">,
  groupIndex: number,
  memberIds: string[]
): { parts: string[][]; overridden: boolean } {
  const override = drill.split_overrides?.[String(groupIndex)];
  if (override && override.length > 0) {
    // Anyone added to the group since the override was set would otherwise
    // silently vanish from the sheet, so they're appended rather than lost.
    const placed = new Set(override.flat());
    const missing = memberIds.filter(id => !placed.has(id));
    const parts = override.map(part => part.filter(id => memberIds.includes(id)));
    if (missing.length) parts[parts.length - 1] = [...parts[parts.length - 1], ...missing];
    return { parts: parts.filter(p => p.length > 0), overridden: true };
  }
  return { parts: splitForStation(memberIds, drill.split_rule ?? "none", drill.split_n ?? null), overridden: false };
}

export function rotationSchedule(groupCount: number, stationCount: number): number[][] {
  const rounds = Math.max(groupCount, stationCount);
  return Array.from({ length: rounds }, (_, r) =>
    Array.from({ length: stationCount }, (_, st) => (st - r + groupCount * rounds) % groupCount)
  );
}

export async function getRotationGroups(blockId: string): Promise<RotationGroup[]> {
  const { data, error } = await supabase
    .from("block_rotation_groups").select("*")
    .eq("block_id", blockId).order("group_index", { ascending: true });
  if (error) { console.error("Failed to load rotation groups:", error); return []; }
  return data ?? [];
}

export async function setRotationGroups(blockId: string, groups: string[][]): Promise<{ error: string | null }> {
  await supabase.from("block_rotation_groups").delete().eq("block_id", blockId);
  if (groups.length === 0) return { error: null };
  const { error } = await supabase.from("block_rotation_groups").insert(
    groups.map((member_ids, group_index) => ({ block_id: blockId, group_index, member_ids }))
  );
  return { error: error?.message ?? null };
}

export async function setBlockStationMode(blockId: string, mode: "fixed" | "rotating"): Promise<{ error: string | null }> {
  const { error } = await supabase.from("practice_blocks").update({ station_mode: mode }).eq("id", blockId);
  return { error: error?.message ?? null };
}

/** Save (or clear, with null) one group's split at this station. */
export async function setSplitOverride(
  drillId: string, groupIndex: number, parts: string[][] | null
): Promise<{ error: string | null }> {
  const { data } = await supabase.from("segment_drills").select("split_overrides").eq("id", drillId).single();
  const current = ((data as any)?.split_overrides ?? {}) as Record<string, string[][]>;
  const next = { ...current };
  if (parts) next[String(groupIndex)] = parts; else delete next[String(groupIndex)];
  const { error } = await supabase.from("segment_drills").update({ split_overrides: next }).eq("id", drillId);
  return { error: error?.message ?? null };
}

/** Saves every group's teams on a drill at once (keyed by group index). */
export async function setAllSplitOverrides(drillId: string, overrides: Record<string, string[][]>): Promise<{ error: string | null }> {
  const { error } = await supabase.from("segment_drills").update({ split_overrides: overrides }).eq("id", drillId);
  return { error: error?.message ?? null };
}

/** Drops every hand-made team split on a drill (new groups or a new rule make them stale). */
export async function clearSplitOverrides(drillId: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from("segment_drills").update({ split_overrides: {} }).eq("id", drillId);
  return { error: error?.message ?? null };
}

/**
 * Teams inside one group of a drill's groups (the Groups box's "Teams in
 * each group"). Members are put in a fixed order first, since group
 * members come back from the database in no particular order and the
 * split has to come out the same in the app and on the printout.
 */
export function teamsInGroup(
  drill: Pick<SegmentDrill, "split_rule" | "split_n" | "split_overrides">, groupIndex: number, memberIds: string[]
): string[][] {
  return resolvedSplit(drill, groupIndex, [...memberIds].sort()).parts;
}

export async function setDrillSplitRule(
  drillId: string, rule: "none" | "teams" | "size" | "size_exact", n: number | null
): Promise<{ error: string | null }> {
  const { error } = await supabase
    .from("segment_drills")
    .update({ split_rule: rule, split_n: rule === "none" ? null : n })
    .eq("id", drillId);
  return { error: error?.message ?? null };
}

export async function setStationMembers(
  assignments: { drillId: string; memberIds: string[]; tryoutIds?: string[] }[]
): Promise<{ error: string | null }> {
  for (const a of assignments) {
    const { error } = await supabase
      .from("segment_drills")
      .update({
        station_member_ids: a.memberIds,
        station_tryout_member_ids: a.tryoutIds ?? [],
      })
      .eq("id", a.drillId);
    if (error) return { error: error.message };
  }
  return { error: null };
}

/** Drop the station split for a whole block, back to pooling from everyone. */
export async function clearStationMembers(drillIds: string[]): Promise<{ error: string | null }> {
  const { error } = await supabase
    .from("segment_drills")
    .update({ station_member_ids: [], station_tryout_member_ids: [] })
    .in("id", drillIds);
  return { error: error?.message ?? null };
}

export async function deleteSegmentDrill(id: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from("segment_drills").delete().eq("id", id);
  return { error: error?.message ?? null };
}

export async function reorderSegmentDrills(orderedIds: string[]): Promise<void> {
  await Promise.all(orderedIds.map((id, i) => supabase.from("segment_drills").update({ order_index: i }).eq("id", id)));
}

// Evenly re-splits a segment's drills across the parent block's
// duration (e.g. 4 stations in a 20-min block -> 5 min each). Called
// when a drill is added to/removed from a multi-drill segment; any
// manual per-drill edit made afterward is left alone until the next
// add/remove.
export async function autoSplitSegmentDrillDurations(segmentId: string, blockDurationMinutes: number): Promise<void> {
  const drills = await getSegmentDrills(segmentId);
  if (drills.length === 0) return;
  const each = Math.max(1, Math.floor(blockDurationMinutes / drills.length));
  await Promise.all(drills.map(d => updateSegmentDrill(d.id, { duration_minutes: each })));
}

// ── Saved groupings (coach-only, e.g. "Varsity Starters") ────

export interface SavedGrouping {
  group_labels?: (string | null)[] | null;
  id: string;
  name: string;
  roster_id: string;
  updated_at: string;
  /** The season it was saved in (migration 145). Null only if no season existed. */
  season_id?: string | null;
  /** Teams inside each group, saved with it (SQL 213). teams[i] lines up with group i. */
  team_split?: SavedTeamSplit | null;
}
export interface SavedTeamSplit { rule: "teams" | "size" | "size_exact"; n: number; teams: string[][][] }

/**
 * Splits saved groupings into this season's and older ones. Null counts
 * as current -- it only happens when no season existed, and hiding those
 * would hide everything.
 */
export function splitGroupingsBySeason<T extends { season_id?: string | null }>(list: T[], currentSeasonId: string | null): { current: T[]; previous: T[] } {
  if (!currentSeasonId) return { current: list, previous: [] };
  const current: T[] = [], previous: T[] = [];
  for (const g of list) (g.season_id && g.season_id !== currentSeasonId ? previous : current).push(g);
  return { current, previous };
}

/** Saved groupings from before the current season, across every roster -- what the new-season cleanup offers to delete. */
export async function getPreviousSeasonGroupingIds(): Promise<string[]> {
  const cur = await getCurrentSeason();
  if (!cur) return [];
  const { data, error } = await supabase.from("saved_groupings").select("id, season_id").neq("season_id", cur.id);
  if (error) { console.error("Failed to load old groupings:", error); return []; }
  return (data ?? []).map((r: any) => r.id);
}

export async function deleteSavedGroupings(ids: string[]): Promise<{ error: string | null }> {
  if (!ids.length) return { error: null };
  const { error } = await supabase.from("saved_groupings").delete().in("id", ids);
  return { error: error?.message ?? null };
}

export async function getSavedGroupings(rosterId: string): Promise<SavedGrouping[]> {
  const { data, error } = await supabase.from("saved_groupings").select("*").eq("roster_id", rosterId).order("name", { ascending: true });
  if (error) { console.error("Failed to load saved groupings:", error); return []; }
  return data ?? [];
}

/**
 * Members of a saved grouping as an ARRANGEMENT -- an array of groups.
 *
 * A saved grouping used to be one named group, which fits "Starters" and
 * not "3 on 3 groups, week 1". group_index (migration 111) turns it into
 * a list of groups; anything saved before this lands at index 0, so an
 * old one-group grouping comes back as a single-element array and every
 * existing caller behaves exactly as before.
 */
export async function getSavedGroupingArrangement(groupingId: string): Promise<string[][]> {
  const { data, error } = await supabase.from("saved_grouping_members")
    .select("player_id, tryout_player_id, group_index").eq("grouping_id", groupingId).order("group_index");
  if (error || !data) return [];
  const groups: string[][] = [];
  for (const row of data as any[]) {
    const idx = row.group_index ?? 0;
    while (groups.length <= idx) groups.push([]);
    groups[idx].push(row.player_id ?? row.tryout_player_id);
  }
  return groups;
}

export async function getSavedGroupingMembers(groupingId: string): Promise<string[]> {
  const { data, error } = await supabase.from("saved_grouping_members").select("player_id").eq("grouping_id", groupingId);
  if (error) return [];
  return (data ?? []).map((r: any) => r.player_id);
}

/** Saves a whole arrangement -- the shape the group generator produces. Labels are index-aligned; leave them out and the UI derives Group 1, 2, 3. */
export async function createSavedArrangement(
  name: string, rosterId: string, groups: string[][], labels?: (string | null)[], tryoutIds?: Set<string>,
  teamSplit?: SavedTeamSplit | null,
): Promise<{ id: string | null; error: string | null; teamsSkipped?: boolean }> {
  const clean = groups.filter(g => g.length > 0);
  if (!clean.length) return { id: null, error: "Nothing to save." };
  const base = { name: name.trim(), roster_id: rosterId, group_labels: labels ?? null };
  let teamsSkipped = false;
  // One row type for both shapes (Supabase's types reject a union here).
  const row: Record<string, unknown> = teamSplit ? { ...base, team_split: teamSplit } : base;
  let res = await supabase.from("saved_groupings").insert(row as any).select("id").single();
  // Before SQL 213 there's no team_split column: save the groups anyway.
  if (res.error && teamSplit && /team_split/i.test(res.error.message)) {
    teamsSkipped = true;
    res = await supabase.from("saved_groupings").insert(base).select("id").single();
  }
  const { data, error } = res;
  if (error || !data) return { id: null, error: error?.message ?? "Could not save." };
  const rows = clean.flatMap((g, gi) => g.map(pid => memberRow({ grouping_id: data.id, group_index: gi }, pid, tryoutIds)));
  const { error: memberErr } = await supabase.from("saved_grouping_members").insert(rows);
  if (memberErr) return { id: data.id, error: memberErr.message };
  return { id: data.id, error: null, teamsSkipped };
}

export async function createSavedGrouping(name: string, rosterId: string, memberIds: string[]): Promise<{ id: string | null; error: string | null }> {
  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase.from("saved_groupings")
    .insert({ name: name.trim(), roster_id: rosterId, created_by: user?.id })
    .select("id").single();
  if (error || !data?.id) return { id: null, error: error?.code === "23505" ? "A grouping with that name already exists for this roster." : error?.message ?? "Unknown error" };
  if (memberIds.length > 0) {
    await supabase.from("saved_grouping_members").insert(memberIds.map(pid => ({ grouping_id: data.id, player_id: pid })));
  }
  return { id: data.id, error: null };
}

export async function updateSavedGroupingMembers(groupingId: string, memberIds: string[]): Promise<{ error: string | null }> {
  await supabase.from("saved_grouping_members").delete().eq("grouping_id", groupingId);
  if (memberIds.length > 0) {
    const { error } = await supabase.from("saved_grouping_members").insert(memberIds.map(pid => ({ grouping_id: groupingId, player_id: pid })));
    if (error) return { error: error.message };
  }
  await supabase.from("saved_groupings").update({ updated_at: new Date().toISOString() }).eq("id", groupingId);
  return { error: null };
}

export async function renameSavedGrouping(groupingId: string, name: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from("saved_groupings").update({ name: name.trim() }).eq("id", groupingId);
  return { error: error?.message ?? null };
}

export async function deleteSavedGrouping(groupingId: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from("saved_groupings").delete().eq("id", groupingId);
  return { error: error?.message ?? null };
}

// ── Group generation (client-side algorithm) ────────────────

// Distributes players into `numGroups` groups of up to `groupSize`,
// spreading each roster's players round-robin across the groups so a
// mixed segment ends up close to even per team (e.g. 4 Varsity/2 JV
// when counts don't divide evenly is fine — see chat). Anyone beyond
// a group's size cap lands in `bench`.
// Distributes players into `numGroups` groups, spreading each roster's
// players round-robin across the groups so a mixed segment ends up
// close to even per team (e.g. 4 Varsity/2 JV when counts don't divide
// evenly is fine — see chat). `groupSize` is a target, not a hard cap —
// when the count doesn't divide cleanly some groups end up with one
// extra rather than benching anyone; the coach can drag players
// between groups afterward if a different split is wanted.
export function generateBalancedGroups<P extends { id: string; home_roster_id: string | null }>(
  players: P[], groupSize: number, numGroups: number
): { groups: string[][] } {
  const groups: string[][] = Array.from({ length: numGroups }, () => []);
  const byRoster: Record<string, P[]> = {};
  players.forEach(p => {
    const key = p.home_roster_id ?? "_none";
    (byRoster[key] ??= []).push(p);
  });
  // Shuffled within each team, and each team starts dealing at a different
  // group, so Generate gives a new mix every tap -- still spread evenly
  // across teams, but never the same groups just because the list is.
  let start = Math.floor(Math.random() * Math.max(1, numGroups));
  Object.values(byRoster).forEach(list => {
    shuffleInPlace(list).forEach((p, i) => groups[(start + i) % numGroups].push(p.id));
    start = (start + list.length) % Math.max(1, numGroups);
  });
  return { groups };
}

/** Fisher–Yates, in place. */
export function shuffleInPlace<T>(a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// A–Z, then AA, AB… so a big practice never falls back to numbers.
export const groupLetter = (i: number): string => i < 26 ? String.fromCharCode(65 + i) : groupLetter(Math.floor(i / 26) - 1) + String.fromCharCode(65 + (i % 26));
const GROUP_LABELS = Array.from({ length: 52 }, (_, i) => `Group ${groupLetter(i)}`);

const CLASS_NAMES: Record<number, string> = { 12: "Seniors", 11: "Juniors", 10: "Sophomores", 9: "Freshmen" };
const knownGrade = (g: number | null | undefined) => (g != null && g >= 9 && g <= 12 ? g : null);

/**
 * One group per grade: seniors together, juniors together, and so on,
 * oldest first, each named for its class. Players with no grade aren't
 * placed (they stay on the bench to be dragged in).
 */
export function generateGroupsByGrade<P extends { id: string; grade?: number | null }>(players: P[]): { groups: string[][]; labels: string[] } {
  const groups: string[][] = [], labels: string[] = [];
  for (const g of [12, 11, 10, 9]) {
    const ids = players.filter(p => knownGrade(p.grade) === g).map(p => p.id);
    if (ids.length) { groups.push(ids); labels.push(CLASS_NAMES[g]); }
  }
  return { groups, labels };
}

/**
 * The chosen number of groups, with each grade spread evenly across them:
 * seniors are dealt out first, then juniors carry on from where the
 * seniors stopped, so group sizes stay within one of each other and every
 * group gets its share of each class. Players with no grade stay on the
 * bench.
 */
/**
 * Groups already made elsewhere in this practice, to reuse in another
 * block: each other block's rotation groups, or its fixed stations' crews.
 * Labelled by start time ("3:30 PM block").
 */
export async function getOtherBlockGroups(practiceId: string, excludeBlockId: string): Promise<{ blockId: string; label: string; groups: string[][] }[]> {
  const [practice, blocks] = await Promise.all([getPractice(practiceId), getPracticeBlocks(practiceId)]);
  if (!practice) return [];
  const timed = computeBlockTimes(practice.start_time, blocks).filter(b => b.id !== excludeBlockId);
  const [rot, segs] = await Promise.all([
    selectIn<RotationGroup>("block_rotation_groups", "*", "block_id", timed.map(b => b.id), q => q.order("group_index", { ascending: true })),
    selectIn<BlockSegment>("block_segments", "*", "block_id", timed.map(b => b.id)),
  ]);
  const drills = await selectIn<SegmentDrill>("segment_drills", "*", "segment_id", segs.map(sg => sg.id), q => q.order("order_index", { ascending: true }));
  const out: { blockId: string; label: string; groups: string[][] }[] = [];
  for (const b of timed) {
    let groups = rot.filter(r => r.block_id === b.id).map(r => r.member_ids).filter(g => g.length);
    if (!groups.length) {
      const segIds = new Set(segs.filter(sg => sg.block_id === b.id).map(sg => sg.id));
      groups = drills.filter(d => segIds.has(d.segment_id))
        .map(d => [...(d.station_member_ids ?? []), ...(d.station_tryout_member_ids ?? [])]).filter(g => g.length);
    }
    if (groups.length) out.push({ blockId: b.id, label: `${b.start} block`, groups });
  }
  return out;
}

export function generateGradeMixedGroups<P extends { id: string; grade?: number | null }>(players: P[], numGroups: number): { groups: string[][] } {
  const n = Math.max(1, numGroups);
  const groups: string[][] = Array.from({ length: n }, () => []);
  let k = 0;
  for (const g of [12, 11, 10, 9]) {
    const list = players.filter(p => knownGrade(p.grade) === g);
    // Shuffle within a class so regenerating gives a different mix.
    for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
    for (const p of list) { groups[k % n].push(p.id); k++; }
  }
  return { groups };
}

/**
 * Group writes for one drill run one at a time.
 *
 * Replacing a drill's groups is "delete them all, then insert the new
 * ones". Two of those overlapping (a double-tapped Generate, or Generate
 * while a saved set is still loading) interleave: the second delete
 * lands after the first has inserted some groups, and both finish
 * inserting, so groups show up twice. Queuing writes per drill stops that.
 */
const groupWrites = new Map<string, Promise<unknown>>();
function serialGroupWrite<T>(segmentDrillId: string, fn: () => Promise<T>): Promise<T> {
  const prev = groupWrites.get(segmentDrillId) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  groupWrites.set(segmentDrillId, next);
  next.finally(() => { if (groupWrites.get(segmentDrillId) === next) groupWrites.delete(segmentDrillId); }).catch(() => undefined);
  return next;
}

/** Removes every group on a drill. Used before loading a saved arrangement, which replaces rather than appends. */
export async function clearSegmentDrillGroups(segmentDrillId: string): Promise<{ error: string | null }> {
  return serialGroupWrite(segmentDrillId, async () => {
    const { error } = await supabase.from("segment_drill_groups").delete().eq("segment_drill_id", segmentDrillId);
    return { error: error?.message ?? null };
  });
}

// Replaces whatever groups currently exist on a segment_drill with a
// freshly generated set. This is the "snapshot" moment — editing a
// saved grouping later never touches what gets written here.
export async function saveGeneratedGroups(segmentDrillId: string, groups: string[][], tryoutIds?: Set<string>, labels?: string[]): Promise<{ error: string | null }> {
  return serialGroupWrite(segmentDrillId, () => saveGeneratedGroupsNow(segmentDrillId, groups, tryoutIds, labels));
}
async function saveGeneratedGroupsNow(segmentDrillId: string, groups: string[][], tryoutIds?: Set<string>, labels?: string[]): Promise<{ error: string | null }> {
  // Places and coaches stay put by position: Group A's hoop and coach are
  // still Group A's after regenerating.
  const { data: before } = await supabase.from("segment_drill_groups").select("order_index, location, coach_ids").eq("segment_drill_id", segmentDrillId);
  const kept = new Map<number, { location: string | null; coach_ids: string[] }>(
    ((before ?? []) as any[]).map(g => [g.order_index, { location: g.location ?? null, coach_ids: g.coach_ids ?? [] }]));
  // Every write is checked: a failure partway used to leave groups missing
  // players with nothing said.
  const { error: delError } = await supabase.from("segment_drill_groups").delete().eq("segment_drill_id", segmentDrillId);
  if (delError) return { error: delError.message };
  for (let i = 0; i < groups.length; i++) {
    const { data, error } = await supabase.from("segment_drill_groups")
      .insert({ segment_drill_id: segmentDrillId, group_label: labels?.[i] ?? GROUP_LABELS[i] ?? `Group ${i + 1}`, order_index: i,
                ...(kept.get(i) ?? {}) })
      .select("id").single();
    if (error || !data?.id) return { error: error?.message ?? "Failed to create group" };
    if (groups[i].length > 0) {
      const { error: memError } = await supabase.from("segment_drill_group_members").insert(groups[i].map(pid => memberRow({ group_id: data.id }, pid, tryoutIds)));
      if (memError) return { error: memError.message };
    }
  }
  return { error: null };
}

/** Adds one empty group at the end ("Group E" after D). Returns its id. */
export async function addEmptyGroup(segmentDrillId: string): Promise<{ id: string | null; error: string | null }> {
  return serialGroupWrite(segmentDrillId, async () => {
    const { data: rows } = await supabase.from("segment_drill_groups").select("order_index").eq("segment_drill_id", segmentDrillId);
    const at = ((rows ?? []) as any[]).reduce((m, r) => Math.max(m, (r.order_index ?? -1) + 1), 0);
    const { data, error } = await supabase.from("segment_drill_groups")
      .insert({ segment_drill_id: segmentDrillId, group_label: GROUP_LABELS[at] ?? `Group ${at + 1}`, order_index: at })
      .select("id").single();
    return { id: (data as any)?.id ?? null, error: error?.message ?? null };
  });
}

/**
 * Removes one group. Anyone in it goes back to the bench. The groups
 * after it move up a spot (Group E becomes D) and keep their own teams,
 * hoops and coaches.
 */
export async function removeGroup(segmentDrillId: string, groupId: string): Promise<{ error: string | null }> {
  return serialGroupWrite(segmentDrillId, async () => {
    const { data: rows, error: readErr } = await supabase.from("segment_drill_groups")
      .select("id, order_index, group_label").eq("segment_drill_id", segmentDrillId).order("order_index");
    if (readErr) return { error: readErr.message };
    const list = (rows ?? []) as { id: string; order_index: number; group_label: string | null }[];
    const at = list.findIndex(g => g.id === groupId);
    if (at < 0) return { error: null };
    const { error: memErr } = await supabase.from("segment_drill_group_members").delete().eq("group_id", groupId);
    if (memErr) return { error: memErr.message };
    const { error: delErr } = await supabase.from("segment_drill_groups").delete().eq("id", groupId);
    if (delErr) return { error: delErr.message };
    // Close the gap. A label is only renamed if it was the default one.
    for (let i = at + 1; i < list.length; i++) {
      const g = list[i];
      const label = g.group_label === GROUP_LABELS[i] ? GROUP_LABELS[i - 1] : g.group_label;
      const { error } = await supabase.from("segment_drill_groups").update({ order_index: i - 1, group_label: label }).eq("id", g.id);
      if (error) return { error: error.message };
    }
    // Teams set by hand are kept by group position, so they move up too.
    const { data: d } = await supabase.from("segment_drills").select("split_overrides").eq("id", segmentDrillId).maybeSingle();
    const ov = ((d as any)?.split_overrides ?? {}) as Record<string, string[][]>;
    if (Object.keys(ov).length) {
      const next: Record<string, string[][]> = {};
      for (const [k, v] of Object.entries(ov)) {
        const n = Number(k);
        if (n < at) next[k] = v;
        else if (n > at) next[String(n - 1)] = v;
      }
      const { error } = await supabase.from("segment_drills").update({ split_overrides: next }).eq("id", segmentDrillId);
      if (error) return { error: error.message };
    }
    return { error: null };
  });
}

// Drops a saved grouping (e.g. "Varsity Starters") into a segment_drill
// as one snapshotted group, alongside whatever else is already there.
/**
 * Loads every group in an arrangement into a drill at once.
 *
 * The single-group version below stays for the callers that want one
 * group appended. This one is what a saved "3s Week 1" needs -- it would
 * otherwise have to be loaded a group at a time.
 */
export async function assignSavedArrangementToSegmentDrill(
  segmentDrillId: string, grouping: SavedGrouping, startOrderIndex: number, tryoutIds?: Set<string>
): Promise<{ error: string | null; groupsAdded: number }> {
  const arrangement = await getSavedGroupingArrangement(grouping.id);
  if (!arrangement.length) return { error: "That saved grouping has no players in it.", groupsAdded: 0 };
  const labels = (grouping as any).group_labels as (string | null)[] | null;
  for (let gi = 0; gi < arrangement.length; gi++) {
    const label = labels?.[gi] || (arrangement.length === 1 ? grouping.name : `${grouping.name} — ${gi + 1}`);
    const { data, error } = await supabase.from("segment_drill_groups")
      .insert({ segment_drill_id: segmentDrillId, group_label: label, source_saved_grouping_id: grouping.id, order_index: startOrderIndex + gi })
      .select("id").single();
    if (error || !data) return { error: error?.message ?? "Could not load grouping.", groupsAdded: gi };
    if (arrangement[gi].length) {
      const { error: memError } = await supabase.from("segment_drill_group_members")
        .insert(arrangement[gi].map(pid => memberRow({ group_id: data.id }, pid, tryoutIds)));
      if (memError) return { error: memError.message, groupsAdded: gi };
    }
  }
  return { error: null, groupsAdded: arrangement.length };
}

export interface SegmentDrillGroup {
  id: string;
  segment_drill_id: string;
  group_label: string | null;
  source_saved_grouping_id: string | null;
  order_index: number;
  /** Participant ids — profile ids and tryout ids mixed, since neither can collide with the other. */
  member_ids: string[];
  /** The subset of member_ids that are tryout-pool names, so callers know which column to write and which list to resolve names from. */
  tryout_member_ids?: string[];
  /** Where this group goes, e.g. "Hoop 1" (208). */
  location?: string | null;
  /** Coaches running this group (208). Shown instead of the drill's coaches when set. */
  coach_ids?: string[];
}

/**
 * Copies groups (with their members, place and coaches) onto another
 * drill. `keep` filters members (e.g. dropping players who aren't on the
 * new practice); a group left empty is skipped.
 *
 * Duplicating a practice used to write members straight into the group
 * row, which has no such column, so the copy failed and groups silently
 * didn't come along. Members go in their own table, like everywhere else.
 */
async function copyGroupsTo(newDrillId: string, groups: SegmentDrillGroup[], keep?: (ids: string[]) => string[]): Promise<{ dropped: number; placed: Map<number, number> }> {
  let dropped = 0, order = 0;
  // Old group position -> new one. Empty groups are skipped, so later
  // groups move up, and the teams (kept by group position) have to follow.
  const placed = new Map<number, number>();
  for (const [oldIndex, g] of groups.entries()) {
    const members = keep ? keep(g.member_ids) : g.member_ids;
    dropped += g.member_ids.length - members.length;
    if (!members.length) continue;
    const { data, error } = await supabase.from("segment_drill_groups").insert({
      segment_drill_id: newDrillId, group_label: g.group_label, order_index: order++,
      // Only sent when set, so copying still works before 208 is run.
      ...(g.location ? { location: g.location } : {}), ...(g.coach_ids?.length ? { coach_ids: g.coach_ids } : {}),
    }).select("id").single();
    if (error || !data?.id) continue;
    placed.set(oldIndex, order - 1);
    const tryouts = new Set(g.tryout_member_ids ?? []);
    await supabase.from("segment_drill_group_members").insert(members.map(pid => memberRow({ group_id: data.id }, pid, tryouts)));
  }
  return { dropped, placed };
}

/**
 * A drill's hand-arranged teams, moved onto copied groups: each group's
 * teams follow the group to its new position, players who didn't come
 * along are dropped, and empty teams go.
 */
function carryTeams(overrides: Record<string, string[][]> | null | undefined, placed: Map<number, number>, keep?: (ids: string[]) => string[]): Record<string, string[][]> {
  const out: Record<string, string[][]> = {};
  for (const [k, teams] of Object.entries(overrides ?? {})) {
    const to = placed.get(Number(k));
    if (to == null) continue;
    const kept = teams.map(t => keep ? keep(t) : t).filter(t => t.length > 0);
    if (kept.length) out[String(to)] = kept;
  }
  return out;
}

/**
 * "Same as Blob off": gives a drill the groups of another drill in the
 * same practice -- labels, players, places, coaches, and the teams
 * inside each group. Whatever groups the drill had are replaced.
 */
export async function copyDrillGroups(fromDrillId: string, toDrillId: string): Promise<{ error: string | null }> {
  const { data: src } = await supabase.from("segment_drills").select("split_rule, split_n, split_overrides").eq("id", fromDrillId).single();
  const groups = await getSegmentDrillGroups(fromDrillId);
  if (!groups.length) return { error: "That drill has no groups yet." };
  const { error: clearErr } = await clearSegmentDrillGroups(toDrillId);
  if (clearErr) return { error: clearErr };
  const { placed } = await copyGroupsTo(toDrillId, groups);
  const teams = carryTeams((src as any)?.split_overrides, placed);
  const { error } = await supabase.from("segment_drills").update({
    split_rule: (src as any)?.split_rule ?? "none", split_n: (src as any)?.split_n ?? null, split_overrides: teams,
  }).eq("id", toDrillId);
  return { error: error?.message ?? null };
}

/** Sets a group's place and coaches (from the drill's Coach window). */
export async function updateGroupPlaceAndCoaches(groupId: string, patch: { location?: string | null; coach_ids?: string[] }): Promise<{ error: string | null }> {
  const { error } = await supabase.from("segment_drill_groups").update(patch).eq("id", groupId);
  return { error: error?.message ?? null };
}

/**
 * A group member is either a real profile or a tryout-pool name.
 *
 * member_ids stays a FLAT list of participant ids either way, because
 * profile ids and tryout ids are both uuids and can never collide. That
 * keeps every drag-and-drop path in the grouping editor unchanged --
 * only the write layer needs to know which column an id belongs in, and
 * only name lookup needs to know which list to resolve against.
 */
function memberColumn(isTryout: boolean): "player_id" | "tryout_player_id" {
  return isTryout ? "tryout_player_id" : "player_id";
}

/** Routes a participant id into the right column. tryoutIds is the caller's set of pool ids; anything not in it is a real profile. */
function memberRow(base: Record<string, any>, id: string, tryoutIds?: Set<string>) {
  return { ...base, [memberColumn(Boolean(tryoutIds?.has(id)))]: id };
}

export async function getSegmentDrillGroups(segmentDrillId: string): Promise<SegmentDrillGroup[]> {
  const { data: groups, error } = await supabase.from("segment_drill_groups").select("*").eq("segment_drill_id", segmentDrillId).order("order_index", { ascending: true });
  if (error || !groups) return [];
  const { data: members } = await supabase.from("segment_drill_group_members").select("*").in("group_id", groups.map((g: any) => g.id));
  // The order a coach dragged them into (SQL 219); anyone without a spot
  // yet comes after, in the order they were added.
  const ordered = ((members ?? []) as any[]).map((m, i) => ({ m, i }))
    .sort((a, b) => (a.m.position ?? 1e9) - (b.m.position ?? 1e9) || a.i - b.i).map(x => x.m);
  return groups.map((g: any) => ({
    ...g,
    member_ids: ordered.filter((m: any) => m.group_id === g.id).map((m: any) => m.player_id ?? m.tryout_player_id),
    tryout_member_ids: ordered.filter((m: any) => m.group_id === g.id && m.tryout_player_id).map((m: any) => m.tryout_player_id),
  }));
}

/** Saves the order of a group's players, top to bottom (SQL 219). */
export async function setGroupMemberOrder(groupId: string, orderedIds: string[], tryoutIds?: Set<string>): Promise<{ error: string | null }> {
  for (const [i, id] of orderedIds.entries()) {
    const { error } = await supabase.from("segment_drill_group_members")
      .update({ position: i }).eq("group_id", groupId).eq(memberColumn(Boolean(tryoutIds?.has(id))), id);
    if (error) return { error: /position/i.test(error.message) ? "Run SQL 219 in Supabase so the order can be saved." : error.message };
  }
  return { error: null };
}

export async function movePlayerBetweenGroups(fromGroupId: string, toGroupId: string, playerId: string, isTryout = false): Promise<{ error: string | null }> {
  const col = memberColumn(isTryout);
  await supabase.from("segment_drill_group_members").delete().eq("group_id", fromGroupId).eq(col, playerId);
  const { error } = await supabase.from("segment_drill_group_members").insert({ group_id: toGroupId, [col]: playerId });
  return { error: error?.message ?? null };
}

export async function removeGroupMember(groupId: string, playerId: string, isTryout = false): Promise<{ error: string | null }> {
  const { error } = await supabase.from("segment_drill_group_members").delete().eq("group_id", groupId).eq(memberColumn(isTryout), playerId);
  return { error: error?.message ?? null };
}

export async function addGroupMember(groupId: string, playerId: string, isTryout = false): Promise<{ error: string | null }> {
  const { error } = await supabase.from("segment_drill_group_members").insert({ group_id: groupId, [memberColumn(isTryout)]: playerId });
  return { error: error?.message ?? null };
}

// Counts how many groups across a whole practice contain a player
// who's excused for that practice — drives the "N groups need
// attention" badge in the weeks list without opening every block.
/**
 * Rows where `column` is any of `ids`, asked for in chunks so a long list
 * doesn't make a request URL too long for the server. Errors are logged
 * and treated as no rows, like the single loaders.
 */
async function selectIn<T = any>(table: string, columns: string, column: string, ids: string[], shape?: (q: any) => any): Promise<T[]> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (!unique.length) return [];
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += 100) chunks.push(unique.slice(i, i + 100));
  const results = await Promise.all(chunks.map(async chunk => {
    let q: any = supabase.from(table).select(columns).in(column, chunk);
    if (shape) q = shape(q);
    const { data, error } = await q;
    if (error) { console.error(`Failed to load ${table}:`, error); return []; }
    return (data ?? []) as T[];
  }));
  return results.flat();
}

/**
 * The "needs attention" badge for many practices at once: how many groups
 * (or group-less stations) hold someone marked absent. Same rule as
 * getPracticeAttentionCount below, but a handful of requests in total --
 * absences, then blocks, segments, drills and groups for just the
 * practices that have someone out -- instead of a chain of requests per
 * block, segment and drill of every practice.
 */
export async function getPracticeAttentionCounts(practiceIds: string[]): Promise<Record<string, number>> {
  const counts: Record<string, number> = Object.fromEntries(practiceIds.map(id => [id, 0]));
  if (!practiceIds.length) return counts;

  const [overrides, tryoutOut, confirmed] = await Promise.all([
    selectIn<any>("practice_attendance_overrides", "practice_id, player_id, override_type", "practice_id", practiceIds),
    selectIn<any>("tryout_attendance", "practice_id, tryout_player_id, present", "practice_id", practiceIds),
    // "Groups are set" (SQL 227). Before that's run this comes back empty.
    selectIn<any>("practices", "id, groups_ok_ids", "id", practiceIds),
  ]);
  const okOf = new Map<string, Set<string>>(confirmed.map(p => [p.id, new Set<string>(p.groups_ok_ids ?? [])]));
  const excused = new Map<string, Set<string>>();
  const out = (practiceId: string, id: string) => {
    if (okOf.get(practiceId)?.has(id)) return;          // coach said the groups are fine without them
    if (!excused.has(practiceId)) excused.set(practiceId, new Set());
    excused.get(practiceId)!.add(id);
  };
  for (const o of overrides) if (o.override_type === "absent") out(o.practice_id, o.player_id);
  // Tryout pool kids marked out count the same (SQL 224).
  for (const t of tryoutOut) if (t.present === false) out(t.practice_id, t.tryout_player_id);
  if (!excused.size) return counts;                     // nobody out anywhere: nothing to walk

  const blocks = await selectIn<any>("practice_blocks", "id, practice_id", "practice_id", [...excused.keys()]);
  const practiceOfBlock = new Map(blocks.map(b => [b.id, b.practice_id]));
  const segs = await selectIn<any>("block_segments", "id, block_id", "block_id", blocks.map(b => b.id));
  const practiceOfSeg = new Map(segs.map(sg => [sg.id, practiceOfBlock.get(sg.block_id)]));
  const drills = await selectIn<any>("segment_drills", "id, segment_id, station_member_ids, station_tryout_member_ids", "segment_id", segs.map(sg => sg.id));
  const groups = await selectIn<any>("segment_drill_groups", "id, segment_drill_id", "segment_drill_id", drills.map(d => d.id));
  const members = await selectIn<any>("segment_drill_group_members", "group_id, player_id, tryout_player_id", "group_id", groups.map(g => g.id));

  const membersOf = new Map<string, string[]>();
  for (const m of members) {
    const id = m.player_id ?? m.tryout_player_id;
    if (!membersOf.has(m.group_id)) membersOf.set(m.group_id, []);
    membersOf.get(m.group_id)!.push(id);
  }
  const groupsOf = new Map<string, string[]>();
  for (const g of groups) {
    if (!groupsOf.has(g.segment_drill_id)) groupsOf.set(g.segment_drill_id, []);
    groupsOf.get(g.segment_drill_id)!.push(g.id);
  }

  for (const d of drills) {
    const practiceId = practiceOfSeg.get(d.segment_id);
    const out = practiceId ? excused.get(practiceId) : undefined;
    if (!practiceId || !out) continue;
    const gs = groupsOf.get(d.id) ?? [];
    if (gs.length) {
      counts[practiceId] += gs.filter(gid => (membersOf.get(gid) ?? []).some(pid => out.has(pid))).length;
    } else {
      // A station with no groups of its own still has people at it.
      const stationMembers = [...(d.station_member_ids ?? []), ...(d.station_tryout_member_ids ?? [])];
      if (stationMembers.some((pid: string) => out.has(pid))) counts[practiceId] += 1;
    }
  }
  return counts;
}

/**
 * How many groups in this practice have this person in them: drill groups,
 * a station's people when it has no groups, and rotation groups. Practice
 * Day uses it to say "Owen is in 2 groups" when someone's marked absent.
 */
export async function countGroupsHolding(practiceId: string, personId: string): Promise<number> {
  const blocks = await selectIn<any>("practice_blocks", "id", "practice_id", [practiceId]);
  const blockIds = blocks.map(b => b.id);
  const [segs, rots] = await Promise.all([
    selectIn<any>("block_segments", "id", "block_id", blockIds),
    selectIn<any>("block_rotation_groups", "member_ids", "block_id", blockIds),
  ]);
  const drills = await selectIn<any>("segment_drills", "id, station_member_ids, station_tryout_member_ids", "segment_id", segs.map(sg => sg.id));
  const groups = await selectIn<any>("segment_drill_groups", "id, segment_drill_id", "segment_drill_id", drills.map(d => d.id));
  const members = await selectIn<any>("segment_drill_group_members", "group_id, player_id, tryout_player_id", "group_id", groups.map(g => g.id));
  const inGroup = new Set(members.filter(m => (m.player_id ?? m.tryout_player_id) === personId).map(m => m.group_id));
  const withGroups = new Set(groups.map(g => g.segment_drill_id));
  let n = inGroup.size;
  for (const d of drills) {
    if (withGroups.has(d.id)) continue;
    if ([...(d.station_member_ids ?? []), ...(d.station_tryout_member_ids ?? [])].includes(personId)) n += 1;
  }
  n += rots.filter(r => (r.member_ids ?? []).includes(personId)).length;
  return n;
}

export async function getPracticeAttentionCount(practiceId: string): Promise<number> {
  const [overrides, tryoutOut] = await Promise.all([getAttendanceOverrides(practiceId), getTryoutAbsent(practiceId)]);
  const excused = new Set([...overrides.filter(o => o.override_type === "absent").map(o => o.player_id), ...tryoutOut]);
  if (excused.size === 0) return 0;

  const blocks = await getPracticeBlocks(practiceId);
  let count = 0;
  for (const block of blocks) {
    const segs = await getSegments(block.id);
    for (const seg of segs) {
      const drills = await getSegmentDrills(seg.id);
      for (const drill of drills) {
        const groups = await getSegmentDrillGroups(drill.id);
        if (groups.length > 0) {
          count += groups.filter(g => g.member_ids.some(pid => excused.has(pid))).length;
          continue;
        }
        // A station with no groups of its own still has people at it, and
        // one of them being out is exactly what this badge is for — it
        // would otherwise print an absent player's name on the sheet with
        // nothing to say so. Counted as one, the same as any other group
        // holding someone who isn't there.
        const stationMembers = [...(drill.station_member_ids ?? []), ...(drill.station_tryout_member_ids ?? [])];
        if (stationMembers.some(pid => excused.has(pid))) count += 1;
      }
    }
  }
  return count;
}

// ── Practice drill library (Phase 2) ─────────────────────────

export interface PracticeDrillCategory { name: string; sort_order: number; }

export interface PracticeDrillLibraryDrill {
  id: string;
  title: string;
  description: string | null;
  video_url: string | null;
  category_name: string | null;
  default_duration_minutes: number | null;
  default_group_size: number | null;
  default_num_groups: number | null;
  /** Whether this drill has a winner — drives what the wins tool offers. */
  is_competitive: boolean;
  linked_play_id: string | null;
  /** The drill's own diagram, drawn in the play designer (SQL 214). */
  diagram_play_id?: string | null;
  is_starred: boolean;
  created_at: string;
}

export async function getPracticeDrillCategories(): Promise<PracticeDrillCategory[]> {
  const { data, error } = await supabase.from("practice_drill_categories").select("*").order("sort_order", { ascending: true });
  if (error) { console.error("Failed to load practice drill categories:", error); return []; }
  return data ?? [];
}

export async function createPracticeDrillCategory(name: string): Promise<{ error: string | null }> {
  const { data: existing } = await supabase.from("practice_drill_categories").select("sort_order").order("sort_order", { ascending: false }).limit(1);
  const nextOrder = (existing?.[0]?.sort_order ?? -1) + 1;
  const { error } = await supabase.from("practice_drill_categories").insert({ name: name.trim(), sort_order: nextOrder });
  return { error: error?.code === "23505" ? "That category already exists." : error?.message ?? null };
}

export async function getPracticeDrillTags(): Promise<string[]> {
  const { data, error } = await supabase.from("practice_drill_tags").select("name").order("name", { ascending: true });
  if (error) return [];
  return (data ?? []).map((r: any) => r.name);
}

async function ensureTagsExist(tagNames: string[]): Promise<void> {
  if (tagNames.length === 0) return;
  // Tags are per program (migration 180); the program is filled in by the
  // database, so a tag that already exists in this program is left alone.
  await supabase.from("practice_drill_tags").upsert(tagNames.map(name => ({ name })), { onConflict: "program_id,name", ignoreDuplicates: true });
}

export interface DrillFilters {
  categoryName?: string | null;
  tags?: string[];
  starredOnly?: boolean;
  search?: string;
}

// Returns drills plus a tag map (drillId -> tag names) so the UI can
// filter/display without an extra round trip per card.
export async function getPracticeDrillLibrary(filters: DrillFilters = {}): Promise<{ drills: PracticeDrillLibraryDrill[]; tagsByDrill: Record<string, string[]> }> {
  let query = supabase.from("practice_drills_library").select("*").order("title", { ascending: true });
  if (filters.categoryName) query = query.eq("category_name", filters.categoryName);
  if (filters.starredOnly) query = query.eq("is_starred", true);
  if (filters.search) query = query.ilike("title", `%${filters.search}%`);
  const { data: drills, error } = await query;
  if (error) { console.error("Failed to load practice drill library:", error); return { drills: [], tagsByDrill: {} }; }

  const ids = (drills ?? []).map(d => d.id);
  const { data: tagLinks } = ids.length > 0
    ? await supabase.from("practice_drill_tag_links").select("drill_id,tag_name").in("drill_id", ids)
    : { data: [] as any[] };
  const tagsByDrill: Record<string, string[]> = {};
  (tagLinks ?? []).forEach((t: any) => { (tagsByDrill[t.drill_id] ??= []).push(t.tag_name); });

  let result = drills ?? [];
  if (filters.tags && filters.tags.length > 0) {
    result = result.filter(d => filters.tags!.every(t => (tagsByDrill[d.id] ?? []).includes(t)));
  }
  return { drills: result, tagsByDrill };
}

export async function createPracticeDrill(input: {
  title: string; description?: string; video_url?: string; category_name?: string | null;
  default_duration_minutes?: number | null; default_group_size?: number | null; default_num_groups?: number | null;
  is_competitive?: boolean;
  linked_play_id?: string | null; tags?: string[];
}): Promise<{ id: string | null; error: string | null }> {
  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase.from("practice_drills_library").insert({
    title: input.title.trim(),
    description: input.description?.trim() || null,
    video_url: input.video_url?.trim() || null,
    category_name: input.category_name || null,
    default_duration_minutes: input.default_duration_minutes ?? null,
    default_group_size: input.default_group_size ?? null,
    default_num_groups: input.default_num_groups ?? null,
    linked_play_id: input.linked_play_id || null,
    created_by: user?.id,
  }).select("id").single();
  if (error || !data?.id) return { id: null, error: error?.message ?? "Failed to create drill" };
  if (input.tags && input.tags.length > 0) {
    await ensureTagsExist(input.tags);
    await supabase.from("practice_drill_tag_links").insert(input.tags.map(t => ({ drill_id: data.id, tag_name: t })));
  }
  return { id: data.id, error: null };
}

export async function updatePracticeDrill(id: string, input: Partial<{
  title: string; description: string | null; video_url: string | null; category_name: string | null;
  default_duration_minutes: number | null; default_group_size: number | null; default_num_groups: number | null;
  linked_play_id: string | null; tags: string[]; is_competitive: boolean;
  diagram_play_id: string | null;
}>): Promise<{ error: string | null }> {
  const { tags, ...rest } = input;
  // .select() so a save that changed nothing is caught: when the database
  // won't let this account edit the drill (e.g. it belongs to another
  // program), the update quietly matches no rows instead of failing.
  const { data, error } = await supabase.from("practice_drills_library")
    .update({ ...rest, updated_at: new Date().toISOString() }).eq("id", id).select("id");
  if (error) return { error: error.message };
  if (!data || data.length === 0) return { error: "The drill library didn't accept the change (this drill may belong to another program, or your account can't edit it)." };
  if (tags !== undefined) {
    await supabase.from("practice_drill_tag_links").delete().eq("drill_id", id);
    if (tags.length > 0) {
      await ensureTagsExist(tags);
      await supabase.from("practice_drill_tag_links").insert(tags.map(t => ({ drill_id: id, tag_name: t })));
    }
  }
  return { error: null };
}

export async function deletePracticeDrill(id: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from("practice_drills_library").delete().eq("id", id);
  return { error: error?.message ?? null };
}

export async function toggleDrillStar(id: string, starred: boolean): Promise<{ error: string | null }> {
  const { error } = await supabase.from("practice_drills_library").update({ is_starred: starred }).eq("id", id);
  return { error: error?.message ?? null };
}

// Last several distinct drills used across any practice, most recent
// first — surfaced at the top of the picker per the "recently used" ask.
export async function getRecentlyUsedDrills(limit = 8): Promise<PracticeDrillLibraryDrill[]> {
  const { data: recent, error } = await supabase
    .from("segment_drills")
    .select("drill_id,created_at")
    .not("drill_id", "is", null)
    .order("created_at", { ascending: false })
    .limit(50); // over-fetch, then dedupe client-side
  if (error || !recent) return [];
  const orderedIds: string[] = [];
  recent.forEach((r: any) => { if (!orderedIds.includes(r.drill_id)) orderedIds.push(r.drill_id); });
  const ids = orderedIds.slice(0, limit);
  if (ids.length === 0) return [];
  const { data: drills } = await supabase.from("practice_drills_library").select("*").in("id", ids);
  const byId = Object.fromEntries((drills ?? []).map((d: any) => [d.id, d]));
  return ids.map(id => byId[id]).filter(Boolean);
}

export async function getPlaysForLinking(): Promise<{ id: string; title: string }[]> {
  // "*" rather than naming kind, so this still works before SQL 214.
  const { data, error } = await supabase.from("plays").select("*").order("title", { ascending: true });
  if (error) return [];
  // Drill diagrams aren't plays to link to.
  return ((data ?? []) as any[]).filter(p => p.kind !== "drill").map(p => ({ id: p.id, title: p.title }));
}

// ── Assignable coaches (for the multi-coach picker on a drill) ────

export interface CoachLite { id: string; name: string; }

export async function getAssignableCoaches(): Promise<CoachLite[]> {
  const { data, error } = await supabase.from("profiles").select("id,name").in("role", ["coach", "admin"]).order("name", { ascending: true });
  if (error) { console.error("Failed to load coaches:", error); return []; }
  return data ?? [];
}

// Permanently removes a roster. Any player whose home_roster_id
// pointed here reverts to "no roster" (the FK is ON DELETE SET NULL).
// Saved groupings tied to this roster are deleted too (their own FK
// cascades). Past practices keep whatever roster ids they already
// stored — this doesn't rewrite practice history, it just means that
// id no longer resolves to a real roster name if displayed later.
export async function deleteRoster(id: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from("rosters").delete().eq("id", id);
  return { error: error?.message ?? null };
}

// ── Bulk roster assignment (used by the "Add Players" picker) ────

export interface PlayerForRosterPicker { id: string; name: string; home_roster_id: string | null; extra_roster_ids?: string[] | null; }

export async function getAllPlayersLite(): Promise<PlayerForRosterPicker[]> {
  const { data, error } = await supabase.from("profiles").select("id,name,home_roster_id,extra_roster_ids").eq("role", "player").order("name", { ascending: true });
  if (error) { console.error("Failed to load players:", error); return []; }
  return data ?? [];
}

export async function bulkSetPlayerRoster(playerIds: string[], rosterId: string): Promise<{ error: string | null }> {
  if (playerIds.length === 0) return { error: null };
  const { error } = await supabase.from("profiles").update({ home_roster_id: rosterId }).in("id", playerIds);
  return { error: error?.message ?? null };
}

// ── Print data assembly ──────────────────────────────────────
// Gathers everything needed to render a clean printable sheet for one
// or more practices: schedule (time/drill/goal/coach) plus group
// assignments, all names resolved (rosters, drills, coaches, players)
// instead of raw ids.

export interface PrintDrillGroup {
  label: string; memberNames: string[];
  /** Where the group goes and who runs it (208), when set. */
  place?: string | null; coachNames?: string[];
  /** Teams inside this group, when the drill splits each group (e.g. 4 v 4 at each hoop). */
  teams?: string[][];
}
export interface PrintDrill {
  title: string; label: string | null; duration_minutes: number;
  goal_text: string | null; coachNames: string[]; groups: PrintDrillGroup[];
  /** 🎥 Being filmed. */
  film?: boolean;
  /** The drill's diagram from the Drill Library, if it has one. */
  diagram?: import("./plays").Play | null;
  /** The play linked to the drill (SQL 217), to watch alongside it. */
  play?: import("./plays").Play | null;
  /** One after another (SQL 232): its number in the section and its own times, "3:57"–"4:10". */
  seq?: number; at?: string; until?: string;
}
export interface PrintSegment {
  rosterName: string | null; drills: PrintDrill[];
  /** The drills run one after another, with the same group (SQL 232). */
  sequence?: boolean;
}
/**
 * A rotating block, written out in full.
 *
 * `grid[roundIndex][stationIndex]` is the group letter at that station in
 * that round, and `stations` carries every round's exact split by name —
 * because a coach standing at one station needs to know who they've got
 * and how they're divided, not a rule to apply in their head.
 */
export interface PrintRotation {
  groups: { label: string; memberNames: string[] }[];
  grid: string[][];
  stations: {
    title: string;
    film?: boolean;
    ruleText: string;
    coachNames: string[];
    rounds: { round: number; groupLabel: string; parts: string[][] }[];
  }[];
}
export interface PrintBlock {
  start: string; end: string; duration_minutes: number; segments: PrintSegment[];
  /** 💧 A water break after this block. */
  water_break?: boolean;
  /** Set only when this block's stations rotate. */
  rotation?: PrintRotation;
}
/**
 * A rotating block's station minutes, as set on each drill in the
 * designer. `each` is the shared time when every station has the same
 * minutes ("5 min each"); otherwise null, and `per` gives each station
 * its own. Leftover block time (a buffer) is left as is, never spread.
 */
export function stationMinutes(b: PrintBlock): { each: number | null; per: (number | null)[] } {
  const n = b.rotation?.stations.length ?? 0;
  const drills = b.segments[0]?.drills ?? [];
  const per = Array.from({ length: n }, (_, i) => {
    const m = drills[i]?.duration_minutes;
    return typeof m === "number" && m > 0 ? m : null;
  });
  const set = per.filter((m): m is number => m != null);
  if (set.length === 0) {
    // No drill minutes saved: share the block out across the rounds.
    const each = Math.round(b.duration_minutes / Math.max(1, b.rotation?.grid.length ?? 1));
    return { each, per: per.map(() => each) };
  }
  return { each: set.length === n && set.every(m => m === set[0]) ? set[0] : null, per };
}

export interface PrintPractice {
  id: string; practice_date: string; start_time: string; rosterNames: string[]; blocks: PrintBlock[];
  /** "Varsity 3:00 PM · JV 3:30–5:00 PM" when teams have their own times (SQL 231). */
  teamTimes?: string | null;
  /**
   * Every drill the practice uses, once each, in practice order, with its
   * Drill Library description -- the back page of the printout, for a
   * coach who doesn't know how a drill runs. Outlines aren't drills yet,
   * so they're left off.
   */
  drillDescriptions: { title: string; minutes: number; description: string | null; film: boolean; diagram?: import("./plays").Play | null; play?: import("./plays").Play | null }[];
  /** Film / Stats / General notes (SQL 233), coaches only. Null when there are none or the reader isn't a coach. */
  coachNotes?: CoachNotes | null;
}

// ── Coach notes (SQL 233) ───────────────────────────────────────
// Film, Stats and General notes for one practice. Their own table, which
// only the program's coaches can read: a published practice never shows
// them to players or parents.

export interface CoachNotes { film: string; stats: string; general: string; }

export function hasCoachNotes(n: CoachNotes | null | undefined): n is CoachNotes {
  return !!n && !!(n.film.trim() || n.stats.trim() || n.general.trim());
}

export async function getCoachNotes(practiceId: string): Promise<CoachNotes | null> {
  const { data, error } = await supabase.from("practice_coach_notes")
    .select("film, stats, general_notes").eq("practice_id", practiceId).maybeSingle();
  if (error || !data) return null;
  return { film: (data as any).film ?? "", stats: (data as any).stats ?? "", general: (data as any).general_notes ?? "" };
}

export async function saveCoachNotes(practiceId: string, notes: CoachNotes): Promise<{ error: string | null }> {
  const { error } = await supabase.from("practice_coach_notes").upsert({
    practice_id: practiceId, film: notes.film, stats: notes.stats, general_notes: notes.general,
    updated_at: new Date().toISOString(),
  }, { onConflict: "practice_id" });
  return { error: error ? (/practice_coach_notes/.test(error.message) ? "Run SQL 233 first." : error.message) : null };
}

/** "split into 2 teams" / "groups of 2" / "keep together", for the sheet. */
function splitRuleText(rule: string, n: number | null): string {
  if (rule === "teams" && n) return `split into ${n} team${n === 1 ? "" : "s"}`;
  if (rule === "size" && n) return `groups of ${n}`;
  if (rule === "size_exact" && n) return `groups of exactly ${n}`;
  return "keep together";
}

/**
 * The drills in a practice that somebody can win.
 *
 * Offered by the wins tool instead of a free-text box: typing a drill
 * name between blocks is the worst possible input, and it's what makes
 * "Shell Drill" and "shell drill" two different rows in the history.
 *
 * A placement's own flag wins over the library's, so a drill you're
 * running competitively tonight can be included without changing what it
 * means everywhere else.
 */
export interface WinnableDrill {
  drillId: string;
  title: string;
  label: string | null;
  /**
   * What to offer as one-tap winners.
   *
   * On a rotating block these are the block's rotation groups, since "Group
   * B won" is the natural thing to log and they're the same people at
   * every station. Otherwise it's the drill's own groups. Empty means the
   * tool falls back to individual names.
   */
  groups: { label: string; memberIds: string[]; teams?: string[][] }[];
  /** Only that station's people, when a FIXED station split is in play. */
  poolIds: string[] | null;
}

export async function getWinnableDrills(practiceId: string): Promise<WinnableDrill[]> {
  // A handful of batched requests, one per level, instead of one per
  // block, section and drill (a big tryout practice took several seconds).
  const blocks = await getPracticeBlocks(practiceId);
  const blockIds = blocks.map(b => b.id);
  const [segs, rots] = await Promise.all([
    selectIn<BlockSegment>("block_segments", "*", "block_id", blockIds),
    selectIn<RotationGroup>("block_rotation_groups", "*", "block_id", blocks.filter(b => b.station_mode === "rotating").map(b => b.id),
      q => q.order("group_index", { ascending: true })),
  ]);
  const drills = await selectIn<SegmentDrill>("segment_drills", "*", "segment_id", segs.map(s => s.id),
    q => q.order("order_index", { ascending: true }));
  const libIds = drills.filter(d => d.drill_id && d.is_competitive !== false).map(d => d.drill_id as string);
  const libRows = await selectIn<{ id: string; title: string; is_competitive: boolean }>("practice_drills_library", "id, title, is_competitive", "id", libIds);
  const libById = Object.fromEntries(libRows.map(d => [d.id, d]));

  const isWinnable = (d: SegmentDrill) => d.is_competitive ?? (d.drill_id ? libById[d.drill_id]?.is_competitive : false) ?? false;
  const winnable = drills.filter(isWinnable);
  const groups = await selectIn<any>("segment_drill_groups", "*", "segment_drill_id", winnable.map(d => d.id),
    q => q.order("order_index", { ascending: true }));
  const members = await selectIn<any>("segment_drill_group_members", "*", "group_id", groups.map(g => g.id));
  // The order a coach dragged them into (SQL 219), then the order added.
  const orderedMembers = members.map((m, i) => ({ m, i }))
    .sort((a, b) => (a.m.position ?? 1e9) - (b.m.position ?? 1e9) || a.i - b.i).map(x => x.m);

  const segsByBlock = new Map<string, BlockSegment[]>();
  for (const sg of segs) segsByBlock.set(sg.block_id, [...(segsByBlock.get(sg.block_id) ?? []), sg]);
  const drillsBySeg = new Map<string, SegmentDrill[]>();
  for (const d of winnable) drillsBySeg.set(d.segment_id, [...(drillsBySeg.get(d.segment_id) ?? []), d]);

  const out: WinnableDrill[] = [];
  for (const block of blocks) {
    // On a rotating block the useful unit is the rotation group: "Group B
    // won" is the natural thing to log, and it's the same people at every
    // station.
    const blockRotating = block.station_mode === "rotating";
    for (const seg of segsByBlock.get(block.id) ?? []) {
      // Drills one after another (SQL 232) keep their own groups, and the
      // whole section is in each one.
      const rotating = blockRotating && !isSequence(seg);
      const rotGroups = rotating ? rots.filter(r => r.block_id === block.id) : [];
      const seq = isSequence(seg);
      for (const d of (drillsBySeg.get(seg.id) ?? []).slice().sort((a, b) => a.order_index - b.order_index)) {
        const lib = d.drill_id ? libById[d.drill_id] : undefined;
        const station = [...(d.station_member_ids ?? []), ...(d.station_tryout_member_ids ?? [])];
        // A rotating station splits whoever arrives, so its sub-teams only
        // exist for one round. The rotation groups are worth offering.
        // A group split into teams ("8 at the station, 4 on 4") offers each
        // team too, the same teams the printout and the Stations box show.
        const ruled = d.split_rule && d.split_rule !== "none";
        // Split exactly as the printout does: rotation groups as they are,
        // a drill's own groups through teamsInGroup.
        const withTeams = (gi: number, memberIds: string[], rotation = false) => {
          if (!ruled && !d.split_overrides?.[String(gi)]?.length) return undefined;
          const parts = (rotation ? resolvedSplit(d, gi, memberIds).parts : teamsInGroup(d, gi, memberIds)).filter(t => t.length > 0);
          return parts.length > 1 ? parts : undefined;
        };
        const ownGroups = groups.filter(g => g.segment_drill_id === d.id);
        let offered: { label: string; memberIds: string[]; teams?: string[][] }[] = rotating && rotGroups.length > 0
          ? rotGroups.map((g, i) => ({ label: `Group ${groupLetter(i)}`, memberIds: g.member_ids, teams: withTeams(i, g.member_ids, true) }))
          : ownGroups.map((g, gi) => {
              const memberIds = orderedMembers.filter(m => m.group_id === g.id).map(m => m.player_id ?? m.tryout_player_id);
              return { label: g.group_label ?? "Group", memberIds, teams: withTeams(gi, memberIds) };
            });
        // A fixed station with no groups of its own, split by its rule: the
        // station's people are the group, in their teams (as it prints).
        if (!(rotating && rotGroups.length > 0) && (ruled || ownGroups.length === 0) && !seq && station.length > 0 && ruled) {
          const parts = resolvedSplit(d, 0, station).parts.filter(t => t.length > 0);
          if (parts.length > 1) offered = [{ label: "At this station", memberIds: station, teams: parts }];
        }
        out.push({
          drillId: d.id,
          title: lib?.title ?? d.label ?? "Untitled drill",
          label: d.drill_id ? d.label : null,   // an outline's words are its title; don't show them twice
          groups: offered,
          // Rotating stations see the whole block, so no pool narrowing.
          poolIds: !rotating && !seq && station.length ? station : null,
        });
      }
    }
  }
  return out;
}

export async function getPracticePrintData(practiceId: string): Promise<PrintPractice | null> {
  const practice = await getPractice(practiceId);
  if (!practice) return null;

  // Coaches print by short name ("Nick"), settled among the coaches so
  // two Nicks become "Nick M." and "Nick R.". select("*") so a missing
  // nickname column (before SQL 212) just means no nicknames.
  const [allRosters, coachRes, blocks] = await Promise.all([
    getRosters(true),
    supabase.from("profiles").select("*").in("role", ["coach", "admin"]),
    getPracticeBlocks(practiceId),
  ]);
  const rosterNameById = Object.fromEntries(allRosters.map(r => [r.id, r.name]));
  const coachNameById = shortLabels(((coachRes.data ?? []) as any[]).map(c => ({ id: c.id, name: c.name ?? "", nickname: c.nickname })));

  // Everything under the blocks in a few batched requests -- segments, then
  // drills, then their groups, rotation groups and drill titles together --
  // instead of a chain of requests per segment and per drill.
  const allSegs = await selectIn<BlockSegment>("block_segments", "*", "block_id", blocks.map(b => b.id));
  const allSegDrills = await selectIn<SegmentDrill>("segment_drills", "*", "segment_id", allSegs.map(sg => sg.id),
    q => q.order("order_index", { ascending: true }));
  const rotatingIds = blocks.filter(b => b.station_mode === "rotating").map(b => b.id);
  const [groupRows, rotRows, titleRows] = await Promise.all([
    selectIn<any>("segment_drill_groups", "*", "segment_drill_id", allSegDrills.map(d => d.id), q => q.order("order_index", { ascending: true })),
    selectIn<RotationGroup>("block_rotation_groups", "*", "block_id", rotatingIds, q => q.order("group_index", { ascending: true })),
    // Only the titles of drills this practice uses, not the whole library.
    selectIn<{ id: string; title: string; description: string | null; diagram_play_id?: string | null }>("practice_drills_library", "*", "id", allSegDrills.map(d => d.drill_id).filter(Boolean) as string[]),
  ]);
  // Each drill's diagram, for the back page and the player's view.
  const diagramIds = titleRows.map(d => d.diagram_play_id).filter(Boolean) as string[];
  const diagramRows = diagramIds.length ? await selectIn<any>("plays", "*", "id", diagramIds) : [];
  const diagramById = Object.fromEntries(diagramRows.map((pl: any) => [pl.id, pl]));
  const drillDiagramById = Object.fromEntries(titleRows.map(d => [d.id, d.diagram_play_id ? diagramById[d.diagram_play_id] ?? null : null]));
  // And the plays linked to them, read-only (players can't open plays directly).
  const linkedPlayByDrill = await getDrillLinkedPlays(titleRows.filter((d: any) => d.linked_play_id).map(d => d.id));
  // In the order the coach dragged them into (SQL 219); unplaced ones after, as added.
  const memberRows = (await selectIn<any>("segment_drill_group_members", "*", "group_id", groupRows.map(g => g.id)))
    .map((m, i) => ({ m, i })).sort((a, b) => (a.m.position ?? 1e9) - (b.m.position ?? 1e9) || a.i - b.i).map(x => x.m);
  const drillTitleById = Object.fromEntries(titleRows.map(d => [d.id, d.title]));
  const drillDescById = Object.fromEntries(titleRows.map(d => [d.id, d.description]));

  const segsByBlock = new Map<string, BlockSegment[]>();
  allSegs.forEach(sg => { if (!segsByBlock.has(sg.block_id)) segsByBlock.set(sg.block_id, []); segsByBlock.get(sg.block_id)!.push(sg); });
  const drillsBySegId = new Map<string, SegmentDrill[]>();
  allSegDrills.forEach(d => { if (!drillsBySegId.has(d.segment_id)) drillsBySegId.set(d.segment_id, []); drillsBySegId.get(d.segment_id)!.push(d); });
  const membersByGroup = new Map<string, any[]>();
  memberRows.forEach(m => { if (!membersByGroup.has(m.group_id)) membersByGroup.set(m.group_id, []); membersByGroup.get(m.group_id)!.push(m); });
  // Same shape getSegmentDrillGroups gives.
  const groupsByDrill = new Map<string, SegmentDrillGroup[]>();
  groupRows.forEach(g => {
    const ms = membersByGroup.get(g.id) ?? [];
    const group: SegmentDrillGroup = {
      ...g,
      member_ids: ms.map(m => m.player_id ?? m.tryout_player_id),
      tryout_member_ids: ms.filter(m => m.tryout_player_id).map(m => m.tryout_player_id),
    };
    if (!groupsByDrill.has(g.segment_drill_id)) groupsByDrill.set(g.segment_drill_id, []);
    groupsByDrill.get(g.segment_drill_id)!.push(group);
  });
  const rotByBlock = new Map<string, RotationGroup[]>();
  rotRows.forEach(r => { if (!rotByBlock.has(r.block_id)) rotByBlock.set(r.block_id, []); rotByBlock.get(r.block_id)!.push(r); });

  const timed = computeBlockTimes(practice.start_time, blocks);

  // Collect every player id referenced in any group so we can resolve
  // names in one batch instead of per-group round trips.
  const allMemberIds = new Set<string>();
  const blockPrintData: PrintBlock[] = [];

  for (const block of timed) {
    const segs = segsByBlock.get(block.id) ?? [];
    const segPrintData: PrintSegment[] = [];
    for (const seg of segs) {
      const drills = drillsBySegId.get(seg.id) ?? [];
      const drillPrintData: PrintDrill[] = [];
      // One after another: each drill gets its own number and times, and
      // a station's people don't apply (it's the whole section each time).
      const seq = isSequence(seg) && drills.length > 1;
      const seqTimes = seq ? sequenceTimes(block.start, drills.map(d => d.duration_minutes)) : [];
      for (const [di, d] of drills.entries()) {
        let groups = groupsByDrill.get(d.id) ?? [];
        // A station with no groups of its own still has people at it, and
        // the printout is where you find out who. Rather than writing the
        // station's members out as a real group — which splitting the
        // station into 4v4 would then overwrite — it's synthesised here,
        // so station_member_ids stays the only record of who's where.
        const stationMembers = seq ? [] : [...(d.station_member_ids ?? []), ...(d.station_tryout_member_ids ?? [])];
        // A split rule wins over any manual groups left on the drill. The
        // rule is what the Stations dialog shows and what the row reports,
        // so the sheet has to agree with it — otherwise old groups from
        // before the rule was set would quietly print instead.
        const ruled = d.split_rule && d.split_rule !== "none";
        // Groups made in the Groups box that are split into teams there.
        let teamsByGroup: string[][][] | null = null;
        if ((ruled || groups.length === 0) && stationMembers.length > 0) {
          // A fixed station can carry a split rule too, so the sheet shows
          // the sides rather than one undifferentiated list of eight.
          const { parts } = resolvedSplit(d, 0, stationMembers);
          groups = parts.map((members, i) => ({
            id: `station-${d.id}-${i}`, segment_drill_id: d.id, order_index: i,
            // A fixed station's split is teams at that hoop: "Team 1", "Team 2".
            group_label: parts.length === 1 ? "At this station" : `Team ${i + 1}`,
            source_saved_grouping_id: null,
            member_ids: members,
          }));
        } else if (ruled && groups.length > 0) {
          teamsByGroup = groups.map((g, gi) => teamsInGroup(d, gi, g.member_ids));
        }
        groups.forEach(g => g.member_ids.forEach(id => allMemberIds.add(id)));
        drillPrintData.push({
          title: d.drill_id ? (drillTitleById[d.drill_id] ?? "Untitled drill") : (d.label ?? "Untitled drill"),
          label: d.drill_id ? d.label : null, // avoid double-showing label as both title and label for legacy ad-hoc entries
          duration_minutes: d.duration_minutes,
          goal_text: d.goal_text,
          coachNames: (d.coach_ids ?? []).map(id => coachNameById[id]).filter(Boolean) as string[],
          groups: groups.map(g => ({ label: g.group_label ?? "Group", memberNames: [] /* filled below */ })),
          film: !!d.film,
          diagram: d.drill_id ? drillDiagramById[d.drill_id] ?? null : null,
          play: d.drill_id ? linkedPlayByDrill[d.drill_id] ?? null : null,
          ...(seq ? { seq: di + 1, at: seqTimes[di].start, until: seqTimes[di].end } : {}),
        });
        // stash raw groups temporarily on the drill for name-filling after batch lookup
        (drillPrintData[drillPrintData.length - 1] as any)._rawGroups = groups;
        (drillPrintData[drillPrintData.length - 1] as any)._teams = teamsByGroup;
      }
      segPrintData.push({
        rosterName: seg.scope_type === "roster" && seg.roster_id ? (rosterNameById[seg.roster_id] ?? null) : null,
        drills: drillPrintData,
        ...(seq ? { sequence: true } : {}),
        // Which team's section, for tagging borrowed players; removed below.
        ...({ _rosterId: seg.scope_type === "roster" ? seg.roster_id ?? null : null } as {}),
      });
    }
    // A rotating block is written out in full: the grid of who's where
    // each round, then every station's exact split by name. A coach at one
    // station shouldn't have to apply a rule in their head.
    let rotation: PrintRotation | undefined;
    // Drills one after another don't rotate.
    if ((block as any).station_mode === "rotating" && !(segs[0] && isSequence(segs[0]))) {
      const rotGroups = rotByBlock.get(block.id) ?? [];
      const rotDrills = segs.length ? (drillsBySegId.get(segs[0].id) ?? []) : [];
      if (rotGroups.length > 0 && rotDrills.length > 0) {
        rotGroups.forEach(g => g.member_ids.forEach(id => allMemberIds.add(id)));
        const letter = groupLetter;
        const sched = rotationSchedule(rotGroups.length, rotDrills.length);
        rotation = {
          groups: rotGroups.map((g, i) => ({ label: `Group ${letter(i)}`, memberNames: g.member_ids as any })),
          grid: sched.map(row => row.map(gi => letter(gi))),
          stations: rotDrills.map((d, si) => ({
            title: d.drill_id ? (drillTitleById[d.drill_id] ?? "Untitled drill") : (d.label ?? `Station ${si + 1}`),
            film: !!d.film,
            ruleText: splitRuleText(d.split_rule ?? "none", d.split_n ?? null),
            coachNames: (d.coach_ids ?? []).map(id => coachNameById[id]).filter(Boolean) as string[],
            rounds: sched.map((row, r) => ({
              round: r + 1,
              groupLabel: `Group ${letter(row[si])}`,
              parts: resolvedSplit(d, row[si], rotGroups[row[si]].member_ids).parts as any,
            })),
          })),
        };
      }
    }

    blockPrintData.push({ start: block.start, end: block.end, duration_minutes: block.duration_minutes, segments: segPrintData, rotation, water_break: !!(block as any).water_break });
  }

  // Names for everyone in a group: player accounts, and tryout-pool kids
  // (who have no account, so they'd otherwise print as blanks).
  // Players print by short name too ("Ben", "Chris J."), settled across
  // everyone on this practice so a player reads the same all down the
  // sheet. A pool kid linked to an account uses the account's nickname.
  const [memberProfiles, memberTryouts, absentRows, tryoutOut] = await Promise.all([
    selectIn<any>("profiles", "*", "id", Array.from(allMemberIds)),
    selectIn<any>("tryout_players", "*", "id", Array.from(allMemberIds)),
    supabase.from("practice_attendance_overrides").select("player_id, override_type, called_up_to_roster_id").eq("practice_id", practiceId),
    getTryoutAbsent(practiceId),
  ]);
  // Out today: left off the sheet. They stay in their groups in the app
  // (crossed out), so a coach who doesn't re-balance still prints clean.
  const overrideRows = (absentRows.data ?? []) as { player_id: string; override_type: string; called_up_to_roster_id: string | null }[];
  const outToday = new Set<string>([...overrideRows.filter(r => r.override_type === "absent").map(r => r.player_id), ...tryoutOut]);
  // A player in another team's section (borrowed for a drill) prints tagged
  // with their team: "Sam (JV)". Called-up players count as the team they
  // were called up to, so they print plain.
  const teamOfMember = new Map<string, string | null>(memberProfiles.map((p: any) => [p.id, practiceTeamFor(p, practice.roster_ids ?? [], overrideRows)]));
  const tagFor = (id: string, sectionRoster: string | null | undefined) => {
    if (!sectionRoster) return "";
    const t = teamOfMember.get(id);
    return t && t !== sectionRoster ? ` (${rosterNameById[t] ?? "other team"})` : "";
  };
  const linkedIds = memberTryouts.map((t: any) => t.linked_profile_id).filter((id: string | null) => id && !memberProfiles.some((p: any) => p.id === id));
  const linkedProfiles = linkedIds.length ? await selectIn<any>("profiles", "*", "id", linkedIds) : [];
  const nickByProfile = Object.fromEntries([...memberProfiles, ...linkedProfiles].map((p: any) => [p.id, p.nickname ?? null]));
  const nameById = shortLabels([
    ...memberTryouts.map((t: any) => {
      // A pool kid linked to an account prints as that account: its name and nickname.
      const acct = t.linked_profile_id ? [...memberProfiles, ...linkedProfiles].find((p: any) => p.id === t.linked_profile_id) : null;
      return acct
        ? { id: t.id, name: acct.name ?? t.name ?? "", nickname: acct.nickname ?? null }
        : { id: t.id, name: t.name ?? "", nickname: t.nickname || null };
    }),
    ...memberProfiles.map((p: any) => ({ id: p.id, name: p.name ?? "", nickname: p.nickname })),
  ]);
  outToday.forEach(id => { delete nameById[id]; });

  blockPrintData.forEach(b => {
    if (!b.rotation) return;
    b.rotation.groups.forEach(g => { g.memberNames = (g.memberNames as any as string[]).map(id => nameById[id]).filter(Boolean); });
    b.rotation.stations.forEach(st => st.rounds.forEach(rd => {
      rd.parts = rd.parts.map(part => (part as any as string[]).map(id => nameById[id]).filter(Boolean));
    }));
  });

  blockPrintData.forEach(b => b.segments.forEach((s: any) => { const sec = s._rosterId as string | null | undefined; delete s._rosterId; s.drills.forEach((d: any) => {
    const raw = d._rawGroups as SegmentDrillGroup[] | undefined;
    const teams = d._teams as string[][][] | null | undefined;
    const named = (id: string) => (nameById[id] ? nameById[id] + tagFor(id, sec) : "");
    if (raw) d.groups = raw.map((g, gi) => ({
      label: g.group_label ?? "Group", memberNames: g.member_ids.map(named).filter(Boolean),
      place: g.location ?? null,
      coachNames: (g.coach_ids ?? []).map(id => coachNameById[id]).filter(Boolean) as string[],
      ...(teams?.[gi] && teams[gi].length > 1
        ? { teams: teams[gi].map(t => t.map(named).filter(Boolean)) } : {}),
    }));
    delete d._rawGroups;
    delete d._teams;
  }); }));

  // The back page: each drill once, in the order it first comes up, with
  // its minutes added up if it's used in more than one block.
  const descOrder: string[] = [];
  const descInfo = new Map<string, { minutes: number; film: boolean }>();
  for (const block of timed) {
    for (const seg of segsByBlock.get(block.id) ?? []) {
      for (const d of drillsBySegId.get(seg.id) ?? []) {
        if (!d.drill_id) continue;
        const cur = descInfo.get(d.drill_id);
        if (cur) { cur.minutes += d.duration_minutes; cur.film = cur.film || !!d.film; }
        else { descOrder.push(d.drill_id); descInfo.set(d.drill_id, { minutes: d.duration_minutes, film: !!d.film }); }
      }
    }
  }

  return {
    id: practice.id,
    practice_date: practice.practice_date,
    start_time: practice.start_time,
    rosterNames: practice.roster_ids.map(id => rosterNameById[id]).filter(Boolean) as string[],
    teamTimes: teamTimesLabel(practice, Object.entries(rosterNameById).map(([id, name]) => ({ id, name: String(name) }))),
    blocks: blockPrintData,
    drillDescriptions: descOrder.map(id => ({
      title: drillTitleById[id] ?? "Untitled drill",
      minutes: descInfo.get(id)!.minutes,
      description: drillDescById[id]?.trim() || null,
      film: descInfo.get(id)!.film,
      diagram: drillDiagramById[id] ?? null,
      play: linkedPlayByDrill[id] ?? null,
    })),
    // Coaches only: anyone else gets nothing back from this table.
    coachNotes: await getCoachNotes(practice.id).then(n => hasCoachNotes(n) ? n : null).catch(() => null),
  };
}

// Batched group-count lookup for a set of segment_drills — powers the
// "N groups" chip in the builder without opening the full editor.
export async function getGroupCountsForDrills(segmentDrillIds: string[]): Promise<Record<string, number>> {
  if (segmentDrillIds.length === 0) return {};
  const { data, error } = await supabase.from("segment_drill_groups").select("segment_drill_id").in("segment_drill_id", segmentDrillIds);
  if (error || !data) return {};
  const counts: Record<string, number> = {};
  data.forEach((row: any) => { counts[row.segment_drill_id] = (counts[row.segment_drill_id] ?? 0) + 1; });
  return counts;
}

// ── Practice week rename/delete ──────────────────────────────
// Deleting a week does NOT delete its practices — practices.week_id
// is ON DELETE SET NULL, so they just become "no week" instead of
// disappearing. Renaming is a simple in-place update.

export async function renamePracticeWeek(id: string, name: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from("practice_weeks").update({ name: name.trim() }).eq("id", id);
  return { error: error?.message ?? null };
}

/**
 * Tells the head coaches that practices were just deleted, so a mistake is
 * caught while they're still in Recently deleted. Fire and forget: a failed
 * notification never blocks the delete.
 */
export function notifyPracticesDeleted(practiceIds: string[]): void {
  if (!practiceIds.length) return;
  supabase.functions.invoke("send-push", { body: { practicesDeleted: { practiceIds } } }).catch(() => {});
}

/** Sets the teams a player also plays for (besides home). Coaches only. */
export async function setExtraRosters(playerId: string, rosterIds: string[]): Promise<{ error: string | null }> {
  const { error } = await supabase.from("profiles").update({ extra_roster_ids: rosterIds }).eq("id", playerId);
  return { error: error?.message ?? null };
}

export async function deletePracticeWeek(id: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from("practice_weeks").delete().eq("id", id);
  return { error: error?.message ?? null };
}

// ── Practice from a pasted plan (lib/practicePaste.ts) ──────────
/**
 * Make a draft practice from a plan the coach pasted and checked. One
 * part per team column; a part with no team is the whole practice.
 * If anything fails partway, the half-made practice is removed.
 */
export async function createPracticeFromPlan(plan: {
  practice_date: string;
  start_time: string; // "HH:MM"
  roster_ids: string[];
  is_tryout: boolean;
  blocks: {
    duration_minutes: number;
    water_break: boolean;
    parts: { roster_id: string | null; drill_id: string | null; label: string | null; goal_text: string | null }[];
  }[];
}): Promise<{ id: string }> {
  const { id: practiceId, error } = await createPractice({
    practice_date: plan.practice_date,
    start_time: plan.start_time.length === 5 ? plan.start_time + ":00" : plan.start_time,
    roster_ids: plan.roster_ids,
    is_tryout: plan.is_tryout,
  });
  if (error || !practiceId) throw new Error(error ?? "Couldn't create the practice.");
  try {
    for (let bi = 0; bi < plan.blocks.length; bi++) {
      const b = plan.blocks[bi];
      const { id: blockId, error: bErr } = await createBlock(practiceId, b.duration_minutes, bi);
      if (bErr || !blockId) throw new Error(bErr ?? "Couldn't add a block.");
      if (b.water_break) {
        const { error: wErr } = await updateBlock(blockId, { water_break: true });
        if (wErr) throw new Error(wErr);
      }
      for (const part of b.parts) {
        const { id: segId, error: sErr } = await createSegment(blockId, part.roster_id ? "roster" : "combined", part.roster_id);
        if (sErr || !segId) throw new Error(sErr ?? "Couldn't add a team column.");
        const { error: dErr } = await createSegmentDrill(segId, {
          drill_id: part.drill_id, order_index: 0, label: part.label, duration_minutes: b.duration_minutes,
          goal_text: part.goal_text, coach_ids: [],
        });
        if (dErr) throw new Error(dErr);
      }
    }
  } catch (e) {
    await deletePractice(practiceId);
    throw e;
  }
  return { id: practiceId };
}

// ── Re-importable export (hidden data embedded in a PDF) ────────
// Rosters are captured by name and relinked (or set to "combined"
// scope if no match) on import, since a total data loss means the
// original roster IDs won't exist anymore. Drill titles are always
// preserved as plain labels rather than re-linked to a specific
// library entry (a segment drill can exist with no drill_id at all).
// Coach and player-group assignments are shown in the exported PDF
// for reference but not reconstructed as live links on import --
// relinking individual people reliably by name is a meaningfully
// different, more error-prone problem than relinking a shared team
// roster, and out of scope for this pass.
export const PRACTICE_EXPORT_SCHEMA_VERSION = 1;

export async function practiceToExportPayload(practiceId: string) {
  const practice = await getPractice(practiceId);
  if (!practice) throw new Error("Practice not found");
  const printData = await getPracticePrintData(practiceId);
  if (!printData) throw new Error("Couldn't load practice content");
  const allRosters = await getRosters(true);
  const rosterNames = practice.roster_ids.map(id => allRosters.find(r => r.id === id)?.name).filter(Boolean) as string[];

  return {
    practice_date: practice.practice_date,
    start_time: practice.start_time,
    rosterNames,
    blocks: printData.blocks.map(b => ({
      duration_minutes: b.duration_minutes,
      segments: b.segments.map(s => ({
        rosterName: s.rosterName,
        drills: s.drills.map(d => ({
          title: d.title, label: d.label, duration_minutes: d.duration_minutes, goal_text: d.goal_text,
          coachNames: d.coachNames, groups: d.groups,
        })),
      })),
    })),
  };
}

export async function importPracticeFromExportPayload(payload: Awaited<ReturnType<typeof practiceToExportPayload>>): Promise<{ id: string }> {
  const allRosters = await getRosters(true);
  const relinkedRosterIds = payload.rosterNames
    .map(name => allRosters.find(r => r.name === name)?.id)
    .filter((id): id is string => !!id);

  const { id: practiceId, error } = await createPractice({
    practice_date: payload.practice_date,
    start_time: payload.start_time,
    roster_ids: relinkedRosterIds,
  });
  if (error || !practiceId) throw new Error(error ?? "Couldn't create practice");

  for (let bi = 0; bi < payload.blocks.length; bi++) {
    const block = payload.blocks[bi];
    const { data: blockRow, error: blockErr } = await supabase.from("practice_blocks")
      .insert({ practice_id: practiceId, order_index: bi, duration_minutes: block.duration_minutes })
      .select("id").single();
    if (blockErr) throw blockErr;

    for (const segment of block.segments) {
      const rosterId = segment.rosterName ? allRosters.find(r => r.name === segment.rosterName)?.id ?? null : null;
      const { data: segRow, error: segErr } = await supabase.from("block_segments")
        .insert({ block_id: blockRow.id, scope_type: rosterId ? "roster" : "combined", roster_id: rosterId })
        .select("id").single();
      if (segErr) throw segErr;

      for (let di = 0; di < segment.drills.length; di++) {
        const drill = segment.drills[di];
        await supabase.from("segment_drills").insert({
          segment_id: segRow.id,
          drill_id: null, // not relinked to the library — see note above
          order_index: di,
          label: drill.label ?? drill.title,
          duration_minutes: drill.duration_minutes,
          goal_text: drill.goal_text,
          coach_name: drill.coachNames.length ? drill.coachNames.join(", ") : null,
          coach_ids: [],
        });
      }
    }
  }

  return { id: practiceId };
}

// ── Groups still to make ──────────────────────────────────────
// The check behind the blue Groups buttons' backstops: the popup at
// Publish and the box above the print preview. Something needs groups when
//   - it's a station block (2+ drills side by side, Stations mode) with no
//     Station Groups and nobody placed at a station, or
//   - it's a drill set to split ("groups of 3", "2 teams") or one carrying a
//     number of groups from the library, with no groups made.
// A whole-team drill never needs them.

export interface MissingGroup {
  /** The element to scroll to in Practice Builder. */
  scrollId: string;
  title: string;
  /** When the block starts, "4:00 PM". */
  time: string | null;
  /** "station groups", "groups of 3"… */
  what: string;
}

export function findMissingGroups(input: {
  blocks: PracticeBlock[];
  segByBlock: Record<string, BlockSegment[]>;
  drillsBySeg: Record<string, SegmentDrill[]>;
  /** segment_drill_id → how many groups it has. */
  groupCounts: Record<string, number>;
  /** Blocks with rotation groups made. */
  blocksWithStationGroups: Set<string>;
  titleOf: (d: SegmentDrill) => string;
  startTime?: string | null;
}): MissingGroup[] {
  const sorted = [...input.blocks].sort((a, b) => a.order_index - b.order_index);
  const timed = input.startTime ? computeBlockTimes(input.startTime, sorted) : null;
  const out: MissingGroup[] = [];
  sorted.forEach((block, bi) => {
    const time = timed ? timed[bi].start : null;
    for (const seg of input.segByBlock[block.id] ?? []) {
      const drills = [...(input.drillsBySeg[seg.id] ?? [])].sort((a, b) => a.order_index - b.order_index);
      const seq = isSequence(seg);
      if (drills.length > 1 && !seq) {
        const placed = input.blocksWithStationGroups.has(block.id)
          || drills.some(d => (d.station_member_ids ?? []).length + (d.station_tryout_member_ids ?? []).length > 0);
        if (!placed) out.push({ scrollId: `pb-stations-${block.id}`, title: drills.map(input.titleOf).join(" / "), time, what: "station groups" });
        continue;
      }
      for (const d of drills) {
        const ruled = d.split_rule && d.split_rule !== "none";
        const wantsGroups = ruled || (d.num_groups ?? 0) > 1 || (d.group_size ?? 0) > 0;
        if (!wantsGroups) continue;
        const has = (input.groupCounts[d.id] ?? 0) > 0
          || (!seq && (d.station_member_ids ?? []).length + (d.station_tryout_member_ids ?? []).length > 0);
        if (has) continue;
        out.push({
          scrollId: `pb-drill-${d.id}`, title: input.titleOf(d), time,
          what: ruled ? splitRuleText(d.split_rule, d.split_n ?? null)
            : d.num_groups ? `${d.num_groups} groups` : `groups of ${d.group_size}`,
        });
      }
    }
  });
  return out;
}

/** The same check, loaded from the database (the print preview). */
export async function getMissingGroups(practiceId: string): Promise<MissingGroup[]> {
  const practice = await getPractice(practiceId);
  if (!practice) return [];
  const blocks = await getPracticeBlocks(practiceId);
  const blockIds = blocks.map(b => b.id);
  const [segs, rots] = await Promise.all([
    selectIn<BlockSegment>("block_segments", "*", "block_id", blockIds),
    selectIn<RotationGroup>("block_rotation_groups", "*", "block_id", blockIds),
  ]);
  const drills = await selectIn<SegmentDrill>("segment_drills", "*", "segment_id", segs.map(s => s.id));
  const [groups, lib] = await Promise.all([
    selectIn<{ segment_drill_id: string }>("segment_drill_groups", "segment_drill_id", "segment_drill_id", drills.map(d => d.id)),
    selectIn<{ id: string; title: string }>("practice_drills_library", "id, title", "id", drills.filter(d => d.drill_id).map(d => d.drill_id as string)),
  ]);
  const segByBlock: Record<string, BlockSegment[]> = {};
  segs.forEach(s => (segByBlock[s.block_id] ??= []).push(s));
  const drillsBySeg: Record<string, SegmentDrill[]> = {};
  drills.forEach(d => (drillsBySeg[d.segment_id] ??= []).push(d));
  const groupCounts: Record<string, number> = {};
  groups.forEach(g => { groupCounts[g.segment_drill_id] = (groupCounts[g.segment_drill_id] ?? 0) + 1; });
  const titleById = Object.fromEntries(lib.map(l => [l.id, l.title]));
  return findMissingGroups({
    blocks, segByBlock, drillsBySeg, groupCounts,
    blocksWithStationGroups: new Set(rots.map(r => r.block_id)),
    titleOf: d => (d.drill_id ? titleById[d.drill_id] : null) ?? d.label ?? "Untitled drill",
    startTime: practice.start_time,
  });
}
