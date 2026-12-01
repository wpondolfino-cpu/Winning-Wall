// src/lib/practicePlan.ts
// The week / month practice plan (SQL 228): rows down the side (Offense,
// Defense, Specials...), a few words per day and row, and a short label
// per day. A practice on a planned day shows that day's items at the top
// ("Today's plan") until they're checked off.
//
// Items belong to one team (roster_id) or to every team (null). A team's
// plan shows its own items and the every-team ones.

import { supabase } from "./supabase";

export interface PlanRow { id: string; label: string; order_index: number; }
export interface PlanItem {
  id: string;
  roster_id: string | null;
  plan_date: string;            // yyyy-mm-dd
  row_id: string;
  body: string;
  order_index: number;
  covered_at: string | null;
  covered_practice_id: string | null;
}
export interface PlanDay { id: string; roster_id: string | null; plan_date: string; label: string; }

export const DEFAULT_PLAN_ROWS = ["Offense", "Defense", "Specials"];

// ── Dates (all yyyy-mm-dd, worked in UTC so time zones never shift a day) ──
const d2s = (d: Date) => d.toISOString().slice(0, 10);
const s2d = (s: string) => new Date(s + "T00:00:00Z");
export function addDays(date: string, n: number): string { const d = s2d(date); d.setUTCDate(d.getUTCDate() + n); return d2s(d); }
/** The Sunday that starts this date's week. */
export function weekStart(date: string): string { const d = s2d(date); return addDays(date, -d.getUTCDay()); }
export function todayStr(): string {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
}
export function weekDates(start: string): string[] { return Array.from({ length: 7 }, (_, i) => addDays(start, i)); }
/** Every date shown on a month calendar: whole weeks, Sunday first. */
export function monthGrid(anyDayInMonth: string): string[] {
  const first = anyDayInMonth.slice(0, 8) + "01";
  const d = s2d(first); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(0);
  const last = d2s(d);
  const out: string[] = [];
  for (let x = weekStart(first); x <= last || s2d(x).getUTCDay() !== 0; x = addDays(x, 1)) out.push(x);
  return out;
}

/** Whether a team (or every team, when null) sees this item. */
export function itemForTeam(item: { roster_id: string | null }, rosterId: string | null): boolean {
  return rosterId === null || item.roster_id === null || item.roster_id === rosterId;
}

// ── Rows ────────────────────────────────────────────────────────
/** The program's rows. The first time, it starts with Offense / Defense / Specials. */
export async function getPlanRows(): Promise<{ rows: PlanRow[]; error: string | null }> {
  const { data, error } = await supabase.from("practice_plan_rows").select("id, label, order_index").order("order_index");
  if (error) return { rows: [], error: error.message };
  if ((data ?? []).length) return { rows: data as PlanRow[], error: null };
  const { data: made, error: e2 } = await supabase.from("practice_plan_rows")
    .insert(DEFAULT_PLAN_ROWS.map((label, i) => ({ label, order_index: i }))).select("id, label, order_index");
  return { rows: ((made ?? []) as PlanRow[]).sort((a, b) => a.order_index - b.order_index), error: e2?.message ?? null };
}
export async function addPlanRow(label: string, at: number): Promise<{ row: PlanRow | null; error: string | null }> {
  const { data, error } = await supabase.from("practice_plan_rows").insert({ label: label.trim(), order_index: at }).select("id, label, order_index").single();
  return { row: (data as PlanRow) ?? null, error: error?.message ?? null };
}
export async function renamePlanRow(id: string, label: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from("practice_plan_rows").update({ label: label.trim() }).eq("id", id);
  return { error: error?.message ?? null };
}
/** Deletes the row and everything planned in it, on every day. */
export async function deletePlanRow(id: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from("practice_plan_rows").delete().eq("id", id);
  return { error: error?.message ?? null };
}
export async function reorderPlanRows(ids: string[]): Promise<{ error: string | null }> {
  for (let i = 0; i < ids.length; i++) {
    const { error } = await supabase.from("practice_plan_rows").update({ order_index: i }).eq("id", ids[i]);
    if (error) return { error: error.message };
  }
  return { error: null };
}
export async function countItemsInRow(id: string): Promise<number> {
  const { count } = await supabase.from("practice_plan_items").select("id", { count: "exact", head: true }).eq("row_id", id);
  return count ?? 0;
}

// ── Items and day labels ────────────────────────────────────────
const ITEM_COLS = "id, roster_id, plan_date, row_id, body, order_index, covered_at, covered_practice_id";

/** Everything planned between two dates (inclusive), every team. Filter with itemForTeam. */
export async function getPlanRange(from: string, to: string): Promise<{ items: PlanItem[]; days: PlanDay[]; error: string | null }> {
  const [it, dy] = await Promise.all([
    supabase.from("practice_plan_items").select(ITEM_COLS).gte("plan_date", from).lte("plan_date", to).order("order_index"),
    supabase.from("practice_plan_days").select("id, roster_id, plan_date, label").gte("plan_date", from).lte("plan_date", to),
  ]);
  return { items: (it.data ?? []) as PlanItem[], days: (dy.data ?? []) as PlanDay[], error: it.error?.message ?? dy.error?.message ?? null };
}

export async function addPlanItem(input: { plan_date: string; row_id: string; roster_id: string | null; body: string; order_index: number }): Promise<{ item: PlanItem | null; error: string | null }> {
  const { data, error } = await supabase.from("practice_plan_items").insert({ ...input, body: input.body.trim() }).select(ITEM_COLS).single();
  return { item: (data as PlanItem) ?? null, error: error?.message ?? null };
}
export async function updatePlanItem(id: string, patch: Partial<Pick<PlanItem, "body" | "plan_date" | "row_id" | "order_index" | "covered_at" | "covered_practice_id">>): Promise<{ error: string | null }> {
  const { error } = await supabase.from("practice_plan_items").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id);
  return { error: error?.message ?? null };
}
export async function deletePlanItem(id: string): Promise<{ error: string | null }> {
  const { error } = await supabase.from("practice_plan_items").delete().eq("id", id);
  return { error: error?.message ?? null };
}
/** Checks an item off (in a practice, or by hand when practiceId is null), or back on. */
export function setItemCovered(id: string, covered: boolean, practiceId: string | null = null) {
  return updatePlanItem(id, covered ? { covered_at: new Date().toISOString(), covered_practice_id: practiceId } : { covered_at: null, covered_practice_id: null });
}

/** Sets, changes or (with an empty label) clears a day's label. */
export async function setDayLabel(date: string, rosterId: string | null, label: string, existing: PlanDay | undefined): Promise<{ error: string | null }> {
  const words = label.trim();
  if (existing) {
    const { error } = words
      ? await supabase.from("practice_plan_days").update({ label: words }).eq("id", existing.id)
      : await supabase.from("practice_plan_days").delete().eq("id", existing.id);
    return { error: error?.message ?? null };
  }
  if (!words) return { error: null };
  const { error } = await supabase.from("practice_plan_days").insert({ plan_date: date, roster_id: rosterId, label: words });
  return { error: error?.message ?? null };
}

/**
 * Copies one week's plan into another, shifted by the same number of days:
 * the items (not checked off) and the day labels. Adds to whatever the
 * other week already has. Only what this team sees is copied.
 */
export async function copyPlanWeek(fromStart: string, toStart: string, rosterId: string | null): Promise<{ copied: number; error: string | null }> {
  const { items, days, error } = await getPlanRange(fromStart, addDays(fromStart, 6));
  if (error) return { copied: 0, error };
  const shift = Math.round((s2d(toStart).getTime() - s2d(fromStart).getTime()) / 86400000);
  const mine = items.filter(i => itemForTeam(i, rosterId));
  if (mine.length) {
    const { error: e } = await supabase.from("practice_plan_items").insert(mine.map(i => ({
      roster_id: i.roster_id, plan_date: addDays(i.plan_date, shift), row_id: i.row_id, body: i.body, order_index: i.order_index,
    })));
    if (e) return { copied: 0, error: e.message };
  }
  const { days: there } = await getPlanRange(toStart, addDays(toStart, 6));
  for (const d of days.filter(x => itemForTeam(x, rosterId))) {
    const date = addDays(d.plan_date, shift);
    if (there.some(t => t.plan_date === date && t.roster_id === d.roster_id)) continue;   // keep a label already there
    await supabase.from("practice_plan_days").insert({ plan_date: date, roster_id: d.roster_id, label: d.label });
  }
  return { copied: mine.length, error: null };
}

// ── Practices ───────────────────────────────────────────────────
export interface PracticeLite { id: string; practice_date: string; start_time: string; roster_ids: string[]; }

/** What a practice's day has planned for its teams. */
export async function getPlanForPractice(p: PracticeLite): Promise<{ items: PlanItem[]; rows: PlanRow[]; error: string | null }> {
  const [{ data, error }, rowsRes] = await Promise.all([
    supabase.from("practice_plan_items").select(ITEM_COLS).eq("plan_date", p.practice_date).order("order_index"),
    supabase.from("practice_plan_rows").select("id, label, order_index").order("order_index"),
  ]);
  if (error) return { items: [], rows: [], error: error.message };
  const items = ((data ?? []) as PlanItem[]).filter(i => i.roster_id === null || p.roster_ids.includes(i.roster_id));
  return { items, rows: (rowsRes.data ?? []) as PlanRow[], error: null };
}

/** The next practice after this date for any of these teams (or any team), if there is one. */
export async function nextPracticeAfter(date: string, rosterIds: string[] | null): Promise<PracticeLite | null> {
  let q: any = supabase.from("practices").select("id, practice_date, start_time, roster_ids")
    .gt("practice_date", date).eq("is_template", false).order("practice_date").order("start_time").limit(1);
  if (rosterIds && rosterIds.length) q = q.overlaps("roster_ids", rosterIds);
  const { data } = await q;
  return ((data ?? [])[0] as PracticeLite) ?? null;
}

/**
 * Moves items to the day of the next practice (for the item's team).
 * With no practice made yet, they go to the next day.
 */
export async function moveToNextPractice(items: PlanItem[], fromDate: string, rosterIds: string[] | null): Promise<{ to: string; error: string | null }> {
  const next = await nextPracticeAfter(fromDate, rosterIds);
  const to = next?.practice_date ?? addDays(fromDate, 1);
  const { data: there } = await supabase.from("practice_plan_items").select("order_index").eq("plan_date", to);
  let at = ((there ?? []) as any[]).reduce((m, r) => Math.max(m, r.order_index + 1), 0);
  for (const i of items) {
    const { error } = await updatePlanItem(i.id, { plan_date: to, order_index: at++ });
    if (error) return { to, error };
  }
  return { to, error: null };
}

/** For the practices list: how many items are still to plan, per practice. */
export async function uncoveredCounts(practices: PracticeLite[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  if (!practices.length) return out;
  const dates = practices.map(p => p.practice_date).sort();
  const { data, error } = await supabase.from("practice_plan_items").select("roster_id, plan_date, covered_at")
    .gte("plan_date", dates[0]).lte("plan_date", dates[dates.length - 1]).is("covered_at", null);
  if (error) return out;   // before SQL 228: no badges
  for (const p of practices) {
    out[p.id] = ((data ?? []) as any[]).filter(i => i.plan_date === p.practice_date && (i.roster_id === null || p.roster_ids.includes(i.roster_id))).length;
  }
  return out;
}
