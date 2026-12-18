// src/lib/offlineWarmup.ts
// Saving what people will want with no wifi, before they need it.
//
// offlineFetch.ts keeps a copy of every read this device makes, but only
// reads that actually happened: a player who never opened a playbook online
// couldn't open it in a gym. This runs, while online, the same reads the
// screens make, so they're on the device ahead of time:
//
//   Players: their playbooks and every play in them, plays shared with
//            them, the roster names plays show, this week's film study.
//            ("Quiz myself" is built from these on the phone, so it comes
//            with them.)
//   Coaches: the same for their own plays, plus the next 7 days of
//            practices (the plan, wins and attendance screens) and their
//            most recent game-day sheets.
//
// Every read goes through the same helper the screen uses: a saved read is
// only found again if it's asked for exactly the same way. Quiet: anything
// that fails just isn't saved. Nothing here can see more than the person
// already can -- it's their own reads, through the same rules.

import { supabase } from "./supabase";
import { getOfflineUser, isOffline } from "./offlineFetch";
import {
  getMyPlays, getPlaysSharedWithMe, getMyAssignedPlaybooks, getPlaybookPlays, getRoster, getMyForkOrigins,
} from "./plays";
import { getMyStudyThisWeek } from "./playViewTime";
import {
  getPractice, getRosters, getPracticePrintData, getWinnableDrills, getAttendanceOverrides,
  getPracticeWeeks, getPracticesInWeeks, getSeasons, getCurrentSeason,
} from "./practicePlanner";
import { getPracticeWins } from "./practiceWins";
import { getGameDaySheets, getGameDaySheet, getGameDayCalls, getSections } from "./gameDaySheets";

const AGAIN_MS = 15 * 60 * 1000;
const MAX_PLAYBOOKS = 25;
const MAX_PRACTICES = 10;
const MAX_SHEETS = 5;
const lastRun = new Map<string, number>();

const quiet = <T,>(p: Promise<T> | PromiseLike<T>) => Promise.resolve(p).catch(() => undefined);
/** One at a time, so the app stays quick while this runs. */
async function each<T>(items: T[], fn: (t: T) => Promise<unknown>) { for (const t of items) await quiet(fn(t)); }

function dayOffset(days: number): string {
  const d = new Date(); d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function warmPlays(userId: string) {
  const [, , playbooks] = await Promise.all([
    quiet(getMyPlays()), quiet(getPlaysSharedWithMe()), quiet(getMyAssignedPlaybooks()),
    quiet(getRoster()), quiet(getMyForkOrigins()), quiet(getMyStudyThisWeek(userId)),
  ]);
  await each((playbooks ?? []).slice(0, MAX_PLAYBOOKS), (pb) => getPlaybookPlays(pb.id));
}

async function warmPractices() {
  // The Practices page itself, so there's a way in.
  const [weeks] = await Promise.all([
    quiet(getPracticeWeeks()), quiet(getRosters(true)), quiet(getSeasons()), quiet(getCurrentSeason()),
  ]);
  if (weeks?.length) await quiet(getPracticesInWeeks(weeks.map((w) => w.id)));
  const { data } = await supabase.from("practices").select("id, is_template")
    .gte("practice_date", dayOffset(-1)).lte("practice_date", dayOffset(7))
    .order("practice_date", { ascending: true });
  const ids = ((data ?? []) as { id: string; is_template?: boolean | null }[])
    .filter((p) => !p.is_template).map((p) => p.id).slice(0, MAX_PRACTICES);
  if (!ids.length) return;
  // Shared by every practice's wins screen.
  await Promise.all([
    quiet(getRosters()),
    quiet(supabase.from("profiles").select("id,name,home_roster_id,extra_roster_ids").eq("role", "player")),
  ]);
  await each(ids, async (id) => {
    await quiet(getPractice(id));
    await quiet(getPracticePrintData(id));
    await quiet(getPracticeWins(id));
    await quiet(getAttendanceOverrides(id));
    await quiet(getWinnableDrills(id));
  });
}

async function warmGameDay() {
  const sheets = await getGameDaySheets();
  const recent = [...sheets].sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? "")).slice(0, MAX_SHEETS);
  await each(recent, async (s) => {
    await Promise.all([quiet(getGameDaySheet(s.id)), quiet(getGameDayCalls(s.id)), quiet(getSections(s.id))]);
  });
}

/** Called once the person is signed in, and again now and then while the app is open. */
export async function warmForOffline(role: string | null | undefined): Promise<void> {
  const userId = getOfflineUser();
  if (!userId || isOffline() || (typeof navigator !== "undefined" && !navigator.onLine)) return;
  const key = `${userId}|${role}`;
  const last = lastRun.get(key);
  if (last && Date.now() - last < AGAIN_MS) return;
  lastRun.set(key, Date.now());

  await quiet(warmPlays(userId));
  if (role === "coach" || role === "admin") {
    await quiet(warmPractices());
    await quiet(warmGameDay());
  }
}
