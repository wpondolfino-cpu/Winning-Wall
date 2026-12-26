// src/lib/playViewTime.ts
// How long players spend on plays (SQL 240).
//
// usePlayViewTimer runs while a player has a play open. It counts seconds
// only while the app is in front and they're using it: after two minutes
// with no touch, scroll or key, counting pauses until they're back. A video
// they've tapped into (an embedded YouTube clip) counts as using it. Every
// 30 seconds, and when they leave the play, the time is sent; a send that
// fails (no connection) is kept and goes with the next one.
//
// Coaches read it back here: per playbook, per shared play, and across
// everything for the Film study page.

import { useEffect, useRef } from "react";
import { supabase } from "./supabase";

const IDLE_MS = 2 * 60 * 1000;
const SEND_EVERY_MS = 30 * 1000;
/** Watching a video in a frame gets no touches through to us; allow this long. */
const VIDEO_IDLE_MS = 15 * 60 * 1000;

function localDay(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * The shared clock: counts seconds while `key` is set and enabled, the app
 * is in front and someone is using it, and hands them to `sender` every 30
 * seconds and at the end. A failed send is kept for the next one.
 */
export function useActiveTimer(
  key: string | null, enabled: boolean,
  sender: (seconds: number, opens: number) => Promise<boolean>,
  busy?: () => boolean,
  /** Count ONLY while busy() is true -- game film: seconds actually playing, nothing else. */
  onlyWhileBusy = false,
) {
  const onlyRef = useRef(onlyWhileBusy);
  onlyRef.current = onlyWhileBusy;
  const lastActive = useRef(Date.now());
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const senderRef = useRef(sender);
  senderRef.current = sender;

  useEffect(() => {
    if (!enabled || !key) return;
    const send0 = senderRef.current;
    // This opening's own tally, so a late send never lands on the next one.
    const pending = { current: { seconds: 0, opens: 1 } };
    lastActive.current = Date.now();
    let sending = false;

    const touch = () => { lastActive.current = Date.now(); };
    const events = ["pointerdown", "keydown", "wheel", "touchstart", "scroll"] as const;
    events.forEach((e) => window.addEventListener(e, touch, { passive: true, capture: true }));

    const tick = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      const inVideo = document.activeElement?.tagName === "IFRAME";
      const idle = Date.now() - lastActive.current;
      if (onlyRef.current ? busyRef.current?.() : (busyRef.current?.() || idle < (inVideo ? VIDEO_IDLE_MS : IDLE_MS))) pending.current.seconds += 1;
    }, 1000);

    const send = async () => {
      if (sending) return;
      const { seconds, opens } = pending.current;
      if (seconds <= 0 && opens <= 0) return;
      pending.current = { seconds: 0, opens: 0 };
      sending = true;
      // Over 15 minutes waiting (a long time with no connection) goes in more than one send.
      let left = seconds, o = opens, failed = 0, failedOpens = 0;
      do {
        const sNow = Math.min(left, 900), oNow = Math.min(o, 5);
        if (!(await send0(sNow, oNow))) { failed += sNow; failedOpens += oNow; }
        left -= sNow; o = Math.max(0, o - 5);
      } while (left > 0);
      // Not sent (no connection, or SQL 240 not run yet): try again next time.
      pending.current.seconds += failed;
      pending.current.opens += failedOpens;
      sending = false;
    };
    const every = window.setInterval(() => { void send(); }, SEND_EVERY_MS);
    const onHide = () => { if (document.visibilityState === "hidden") void send(); };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onHide);

    return () => {
      events.forEach((e) => window.removeEventListener(e, touch, { capture: true } as any));
      window.clearInterval(tick);
      window.clearInterval(every);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onHide);
      void send();
    };
  }, [key, enabled]);
}

/** Counts a player's time on one play. Pass enabled=false for coaches. */
export function usePlayViewTimer(
  playId: string | null | undefined, playbookId: string | null | undefined, enabled: boolean,
  /** True while something is playing for them (Play all), which counts as using it. */
  busy?: () => boolean,
) {
  useActiveTimer(playId ? `${playId}|${playbookId ?? ""}` : null, enabled, async (seconds, opens) => {
    const { error } = await supabase.rpc("record_play_view", {
      p_play: playId, p_playbook: playbookId ?? null, p_seconds: seconds, p_opens: opens, p_day: localDay(),
    });
    return !error;
  }, busy);
}

/** Counts a player's time taking a Quiz myself quiz. `runKey` changes per quiz taken. */
export function useSelfQuizTimer(runKey: string | null) {
  useActiveTimer(runKey, !!runKey, async (seconds, quizzes) => {
    const { error } = await supabase.rpc("record_self_quiz", { p_seconds: seconds, p_quizzes: quizzes, p_day: localDay() });
    return !error;
  });
}

// ── Reading it back (coaches) ─────────────────────────────────

export interface ViewTimeRow {
  player_id: string;
  play_id: string;
  playbook_id: string | null;
  day: string;
  seconds: number;
  opens: number;
  last_viewed_at: string;
}

export interface PlayerViewTotal {
  seconds: number;
  opens: number;
  last: string | null;
  /** By play id. */
  byPlay: Map<string, { seconds: number; opens: number; last: string | null }>;
  /** By playbook id ("" = plays shared on their own). */
  byPlaybook: Map<string, { seconds: number; opens: number; last: string | null }>;
}

/** Adds rows up per player (and within that, per play and per playbook). */
export function totalsByPlayer(rows: ViewTimeRow[]): Map<string, PlayerViewTotal> {
  const out = new Map<string, PlayerViewTotal>();
  const later = (a: string | null, b: string) => (!a || b > a ? b : a);
  for (const r of rows) {
    let t = out.get(r.player_id);
    if (!t) { t = { seconds: 0, opens: 0, last: null, byPlay: new Map(), byPlaybook: new Map() }; out.set(r.player_id, t); }
    t.seconds += r.seconds; t.opens += r.opens; t.last = later(t.last, r.last_viewed_at);
    const p = t.byPlay.get(r.play_id) ?? { seconds: 0, opens: 0, last: null };
    p.seconds += r.seconds; p.opens += r.opens; p.last = later(p.last, r.last_viewed_at);
    t.byPlay.set(r.play_id, p);
    const key = r.playbook_id ?? "";
    const b = t.byPlaybook.get(key) ?? { seconds: 0, opens: 0, last: null };
    b.seconds += r.seconds; b.opens += r.opens; b.last = later(b.last, r.last_viewed_at);
    t.byPlaybook.set(key, b);
  }
  return out;
}

const COLS = "player_id, play_id, playbook_id, day, seconds, opens, last_viewed_at";

/** Everything recorded inside one playbook. Empty before SQL 240. */
export async function getPlaybookViewTime(playbookId: string): Promise<ViewTimeRow[]> {
  const { data, error } = await supabase.from("play_view_time").select(COLS).eq("playbook_id", playbookId);
  if (error) return [];
  return (data ?? []) as ViewTimeRow[];
}

/** Time on one play shared on its own (not inside a playbook). */
export async function getSharedPlayViewTime(playId: string): Promise<ViewTimeRow[]> {
  const { data, error } = await supabase.from("play_view_time").select(COLS).eq("play_id", playId).is("playbook_id", null);
  if (error) return [];
  return (data ?? []) as ViewTimeRow[];
}

/** Everything since a day (YYYY-MM-DD), or ever with null -- for Film study. */
export async function getViewTimeSince(fromDay: string | null): Promise<ViewTimeRow[]> {
  let q = supabase.from("play_view_time").select(COLS);
  if (fromDay) q = q.gte("day", fromDay);
  const { data, error } = await q.limit(20000);
  if (error) return [];
  return (data ?? []) as ViewTimeRow[];
}

export function dayOffset(days: number): string {
  return localDay(new Date(Date.now() - days * 24 * 3600 * 1000));
}

/** "14m 20s", "1h 05m", "45s"; a dash for nothing. */
export function formatDuration(seconds: number): string {
  if (!seconds) return "—";
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = seconds % 60;
  if (h) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m) return `${m}m ${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}

/** "Today 6:42 PM", "Yesterday", "Dec 3". */
export function formatWhen(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const today = localDay();
  const day = localDay(d);
  if (day === today) return `Today ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  if (day === localDay(new Date(Date.now() - 86400000))) return "Yesterday";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/**
 * What each player has been given to study: every play in the playbooks
 * assigned to them (not hidden), and every play shared with them on its
 * own. For Film study's "opened N of M".
 */
export async function getAssignedPlaysByPlayer(): Promise<Map<string, Set<string>>> {
  const [pbShares, pbPlays, playShares] = await Promise.all([
    supabase.from("playbook_shares").select("shared_with, playbook_id"),
    supabase.from("playbook_plays").select("playbook_id, play_id, hidden"),
    supabase.from("play_shares").select("shared_with, play_id").is("revoked_at", null),
  ]);
  const playsIn = new Map<string, string[]>();
  for (const r of ((pbPlays.data ?? []) as any[])) {
    if (r.hidden) continue;
    playsIn.set(r.playbook_id, [...(playsIn.get(r.playbook_id) ?? []), r.play_id]);
  }
  const out = new Map<string, Set<string>>();
  const add = (who: string, id: string) => { if (!out.has(who)) out.set(who, new Set()); out.get(who)!.add(id); };
  for (const r of ((pbShares.data ?? []) as any[])) (playsIn.get(r.playbook_id) ?? []).forEach((id) => add(r.shared_with, id));
  for (const r of ((playShares.data ?? []) as any[])) add(r.shared_with, r.play_id);
  return out;
}

/** Play titles by id, for naming plays in Film study. */
export async function getPlayTitles(ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await supabase.from("plays").select("id, title").in("id", ids.slice(i, i + 200));
    ((data ?? []) as any[]).forEach((p) => out.set(p.id, p.title));
  }
  return out;
}

export interface SelfQuizRow { player_id: string; day: string; seconds: number; quizzes: number; last_at: string; }

/** Quiz myself time since a day, or ever with null. Empty before SQL 240. */
export async function getSelfQuizTimeSince(fromDay: string | null): Promise<SelfQuizRow[]> {
  let q = supabase.from("self_quiz_time").select("player_id, day, seconds, quizzes, last_at");
  if (fromDay) q = q.gte("day", fromDay);
  const { data, error } = await q.limit(20000);
  if (error) return [];
  return (data ?? []) as SelfQuizRow[];
}

/** The first day of this week (Sunday), as YYYY-MM-DD. */
export function weekStart(): string {
  return dayOffset(new Date().getDay());
}

/**
 * A player's own film study this week: plays plus Quiz myself. Only their
 * own rows come back (the database allows nothing else for a player).
 */
export async function getMyStudyThisWeek(userId: string): Promise<{ seconds: number; playSeconds: number; quizSeconds: number; filmSeconds: number }> {
  const from = weekStart();
  const [plays, quizzes, film] = await Promise.all([
    supabase.from("play_view_time").select("seconds").eq("player_id", userId).gte("day", from),
    supabase.from("self_quiz_time").select("seconds").eq("player_id", userId).gte("day", from),
    // Game film (SQL 243/244): YouTube time actually playing.
    supabase.from("film_watch_time").select("seconds").eq("player_id", userId).gte("day", from),
  ]);
  const sum = (r: any) => ((r.data ?? []) as { seconds: number }[]).reduce((t, x) => t + (x.seconds ?? 0), 0);
  const playSeconds = plays.error ? 0 : sum(plays);
  const quizSeconds = quizzes.error ? 0 : sum(quizzes);
  const filmSeconds = film.error ? 0 : sum(film);
  return { seconds: playSeconds + quizSeconds + filmSeconds, playSeconds, quizSeconds, filmSeconds };
}
