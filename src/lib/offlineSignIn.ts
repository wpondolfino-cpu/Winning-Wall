// src/lib/offlineSignIn.ts
// Signing in with no connection, for the last account signed in on this
// device. Normally signing in has to reach the sign-in server; in a gym with
// no wifi a coach who got signed out would be locked out of the tracker.
//
// What's kept on the device (kept through Sign out; replaced when someone
// else signs in on it):
//   - the email and a scrambled form of the password (PBKDF2, 150,000
//     rounds with a random salt). The password itself is never kept, and
//     the scrambled form can't be turned back into it.
//   - a copy of that account's sign-in, so it can be put back.
// Signing in offline with that same email and password puts the copy back.
// When the connection returns, the sign-in renews itself as usual (or, if
// the account was signed out somewhere else, asks to sign in again).

import type { Session } from "@supabase/supabase-js";
import { supabase } from "./supabase";

const LOGIN_KEY = "ww-offline-login";
const SESSION_KEY = "ww-offline-session";
const ROUNDS = 150_000;

type Kept = { email: string; userId: string; salt: string; hash: string };

const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b as ArrayBuffer)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const norm = (email: string) => email.trim().toLowerCase();

async function scramble(password: string, salt: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password) as unknown as BufferSource, "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: salt as unknown as BufferSource, iterations: ROUNDS }, key, 256);
  return b64(bits);
}

/** Where supabase-js keeps the sign-in on this device. */
function authStorageKey(): string {
  const k = (supabase.auth as any).storageKey;
  if (typeof k === "string" && k) return k;
  const host = new URL((supabase as any).supabaseUrl ?? (import.meta as any).env.VITE_SUPABASE_URL).hostname;
  return `sb-${host.split(".")[0]}-auth-token`;
}

/** After a real sign-in: remember this account for signing in offline. */
export async function rememberForOffline(email: string, password: string, session: Session | null): Promise<void> {
  try {
    if (!session?.user || !crypto?.subtle) return;
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const kept: Kept = { email: norm(email), userId: session.user.id, salt: b64(salt), hash: await scramble(password, salt) };
    localStorage.setItem(LOGIN_KEY, JSON.stringify(kept));
    keepSessionCopy(session);
  } catch { /* not remembered; online sign-in still works */ }
}

/** Keep the latest sign-in for the remembered account (it renews about hourly). */
export function keepSessionCopy(session: Session | null): void {
  try {
    if (!session?.user || !session.refresh_token) return;
    const kept: Kept | null = JSON.parse(localStorage.getItem(LOGIN_KEY) ?? "null");
    if (!kept || kept.userId !== session.user.id) return;
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch { /* storage full */ }
}

/** Whose sign-in is kept on this device, if anyone's. */
export function rememberedUserId(): string | null {
  try { return (JSON.parse(localStorage.getItem(LOGIN_KEY) ?? "null") as Kept | null)?.userId ?? null; } catch { return null; }
}

/**
 * Erase the kept sign-in. Sign out does NOT call this (a coach who signs
 * out by habit can still get back in at a gym with no wifi); signing in as
 * someone else replaces it instead.
 */
export function forgetOfflineSignIn(): void {
  try { localStorage.removeItem(LOGIN_KEY); localStorage.removeItem(SESSION_KEY); } catch { /* */ }
}

/** Is this error just "couldn't reach the server"? */
export function isNoConnection(e: any): boolean {
  if (typeof navigator !== "undefined" && !navigator.onLine) return true;
  const m = `${e?.name ?? ""} ${e?.message ?? ""}`;
  return /Load failed|Failed to fetch|NetworkError|network|AuthRetryableFetchError|timed? ?out/i.test(m) || e?.status === 0;
}

export type OfflineSignInResult = "ok" | "wrong-password" | "not-this-device";

/** With no connection: sign in to the remembered account if the email and password match. */
export async function tryOfflineSignIn(email: string, password: string): Promise<OfflineSignInResult> {
  try {
    const kept: Kept | null = JSON.parse(localStorage.getItem(LOGIN_KEY) ?? "null");
    const copy = localStorage.getItem(SESSION_KEY);
    if (!kept || !copy || kept.email !== norm(email) || !crypto?.subtle) return "not-this-device";
    if ((await scramble(password, unb64(kept.salt))) !== kept.hash) return "wrong-password";
    const session = JSON.parse(copy);
    if (session?.user?.id !== kept.userId) return "not-this-device";
    localStorage.setItem(authStorageKey(), copy);
    // useAuth picks the sign-in back up from the device.
    window.dispatchEvent(new Event("ww-offline-signin"));
    return "ok";
  } catch {
    return "not-this-device";
  }
}
