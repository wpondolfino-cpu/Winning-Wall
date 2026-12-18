// src/lib/offlinePrep.ts
// Getting games ready to track with no wifi. While online, this runs the
// same reads the tracker, shift entry and game report make for each game
// coming up, so they're saved on the device (offlineFetch.ts) before the
// coach walks into a gym with no connection.
//
// Every read here goes through the same helper the screen itself uses:
// a saved read is only found again if it's asked for exactly the same way.

import {
  fetchGameHeader, fetchReportGame, fetchReportBasics, fetchActivePlayCalls, fetchOurTeamName,
  fetchDrawnPlaysForCategory, getGamePossessionsMerged, type PlayCallCategory,
} from "./gameStats";
import { listShifts, listLineupEvents, listGamePlayers } from "./lineups";
import { getRosters } from "./practicePlanner";
import { isOffline, getOfflineUser } from "./offlineFetch";

const DRAWN: PlayCallCategory[] = ["set", "motion", "blob", "slob", "zone"];
const done = new Map<string, number>();
/**
 * Games saved on this device, for the "ready offline" line. Kept in storage
 * (per person, with when) so it's still right after the app is reopened
 * with no connection -- when nothing new can be saved, but what was saved
 * earlier is all there.
 */
const READY_KEY = "ww-offline-ready";
const KEEP_MS = 14 * 24 * 3600 * 1000;
type ReadyStore = Record<string, Record<string, number>>; // user -> game -> saved at
function readStore(): ReadyStore {
  try { return JSON.parse(localStorage.getItem(READY_KEY) ?? "{}") ?? {}; } catch { return {}; }
}
function readyFor(user: string | null): Set<string> {
  const mine = user ? readStore()[user] ?? {} : {};
  return new Set(Object.entries(mine).filter(([, at]) => Date.now() - at < KEEP_MS).map(([id]) => id));
}
function markReady(gameId: string) {
  const user = getOfflineUser();
  if (!user) return;
  try {
    const store = readStore();
    const mine = store[user] ?? {};
    mine[gameId] = Date.now();
    for (const [id, at] of Object.entries(mine)) if (Date.now() - at > KEEP_MS) delete mine[id];
    store[user] = mine;
    localStorage.setItem(READY_KEY, JSON.stringify(store));
  } catch { /* storage full */ }
}
const readyListeners = new Set<(ids: Set<string>) => void>();
export function onGamesReady(cb: (ids: Set<string>) => void): () => void {
  readyListeners.add(cb); cb(readyFor(getOfflineUser()));
  return () => { readyListeners.delete(cb); };
}
const AGAIN_MS = 10 * 60 * 1000;

/** Saves what one game's tracker, shift entry and report need. Quiet: failures just mean less is saved. */
export async function prepareGameForOffline(gameId: string): Promise<void> {
  if (isOffline() || (typeof navigator !== "undefined" && !navigator.onLine)) return;
  const last = done.get(gameId);
  if (last && Date.now() - last < AGAIN_MS) return;
  done.set(gameId, Date.now());
  const quiet = <T,>(p: Promise<T> | PromiseLike<T>) => Promise.resolve(p).catch(() => undefined);
  const head: any = await quiet(fetchGameHeader(gameId));
  const rosterId = (head?.data?.roster_id as string | null) ?? null;
  await Promise.all([
    quiet(getGamePossessionsMerged(gameId)),
    quiet(fetchOurTeamName(gameId)),
    quiet(listShifts(gameId)),
    quiet(listLineupEvents(gameId)),
    quiet(listGamePlayers(rosterId, gameId)),
    quiet(fetchReportGame(gameId)),
  ]);
  if (head?.data) {
    markReady(gameId);
    const now = readyFor(getOfflineUser());
    readyListeners.forEach((cb) => cb(now));
  }
}

/** Once per visit: what every game shares (play calls, report setup, rosters). */
let sharedAt = 0;
export async function prepareSharedForOffline(): Promise<void> {
  if (isOffline() || Date.now() - sharedAt < AGAIN_MS) return;
  sharedAt = Date.now();
  await Promise.all([
    Promise.resolve(fetchActivePlayCalls()).catch(() => undefined),
    fetchReportBasics().catch(() => undefined),
    getRosters().catch(() => undefined),
    ...DRAWN.map((c) => fetchDrawnPlaysForCategory(c).catch(() => undefined)),
  ]);
}

/**
 * Games worth getting ready: from yesterday through the next ten days and
 * not finished. A game in progress on another device counts too.
 */
export function upcomingGameIds(games: { id: string; game_date?: string | null; final_score_us?: number | null; final_score_them?: number | null }[]): string[] {
  const today = new Date();
  const from = new Date(today.getTime() - 24 * 3600 * 1000).toISOString().slice(0, 10);
  const to = new Date(today.getTime() + 10 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  return games
    .filter((g) => g.game_date && g.game_date >= from && g.game_date <= to)
    .filter((g) => g.final_score_us == null || g.final_score_them == null)
    .map((g) => g.id);
}

/** Gets the coming games ready, one at a time so the app stays quick. */
export async function prepareUpcomingForOffline(games: Parameters<typeof upcomingGameIds>[0]): Promise<void> {
  const ids = upcomingGameIds(games).slice(0, 8);
  if (!ids.length) return;
  await prepareSharedForOffline();
  for (const id of ids) await prepareGameForOffline(id);
}
