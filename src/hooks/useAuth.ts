// src/hooks/useAuth.ts
import { useEffect, useState } from "react";
import { User, Session } from "@supabase/supabase-js";
import { supabase, getProfile, Profile } from "../lib/supabase";
import { setOfflineUser } from "../lib/offlineFetch";
import { keepSessionCopy } from "../lib/offlineSignIn";

/**
 * The session this browser has kept, read straight from storage. With no
 * connection, an expired sign-in can't be renewed, so getSession() comes
 * back empty even though the person never signed out -- this is how the
 * app still knows who they are (and opens their saved data) until the
 * connection is back and the sign-in renews itself.
 */
function storedSession(): Session | null {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) ?? "";
      if (!/^sb-.+-auth-token$/.test(k)) continue;
      const v = JSON.parse(localStorage.getItem(k) ?? "null");
      const s = v?.currentSession ?? v;
      if (s?.user?.id && s?.refresh_token) return s as Session;
    }
  } catch { /* nothing usable */ }
  return null;
}

/** getSession, but never left hanging on gym wifi that connects to nothing. */
async function sessionOrStored(): Promise<{ session: Session | null; offline: boolean }> {
  const stored = storedSession();
  // No connection at all: don't ask the sign-in library anything (it would
  // try to renew the sign-in and wait); who's signed in is right here.
  if (stored && typeof navigator !== "undefined" && !navigator.onLine) return { session: stored, offline: true };
  const timeout = new Promise<"slow">((r) => setTimeout(() => r("slow"), 8000));
  const got = await Promise.race([supabase.auth.getSession().catch(() => ({ data: { session: null }, error: true }) as any), timeout]);
  if (got !== "slow" && got.data?.session) return { session: got.data.session, offline: false };
  // No session back: signed out for real (nothing stored), or just no
  // connection to renew it (still stored).
  if (stored && (got === "slow" || got.error || !navigator.onLine)) return { session: stored, offline: true };
  return { session: null, offline: false };
}

export type AuthState =
  | "loading"
  | "invite"        // came from an invite link — must set password
  | "recovery"      // came from a password reset link
  | "authenticated" // fully logged in
  | "unauthenticated";

export function useAuth() {
  const [user, setUser]       = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [authState, setAuthState] = useState<AuthState>("loading");

  // Something to tell the person about a sign-in link they just opened:
  // "you're now signed in as Marcus", or "that link has expired".
  const [linkNotice, setLinkNotice] = useState<string | null>(null);

  useEffect(() => {
    // ── A sign-in link? ──
    // Invite, one-time sign-in and password-reset links land here with
    // #access_token=…&type=… in the address (or #error=… when Supabase
    // turned the link down).
    const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const accessToken = params.get("access_token");
    const tokenType = params.get("type");
    const clearAddress = () => window.history.replaceState(window.history.state, document.title, window.location.pathname + window.location.search);

    async function normalCheck() {
      const { session } = await sessionOrStored();
      setSession(session);
      setUser(session?.user ?? null);
      setOfflineUser(session?.user?.id ?? null);
      if (session?.user) loadProfile(session.user.id);
      else setAuthState("unauthenticated");
    }

    if (params.get("error")) {
      clearAddress();
      const code = params.get("error_code") ?? "";
      setLinkNotice(/expired|otp/i.test(code + " " + (params.get("error_description") ?? ""))
        ? "That sign-in link has expired or was already used. Ask whoever sent it to make you a new one."
        : `That sign-in link didn't work: ${params.get("error_description") ?? params.get("error")}.`);
      normalCheck();
    } else if (accessToken) {
      (async () => {
        // Whoever was signed in here before the link was opened.
        const { data: { session: before } } = await supabase.auth.getSession();
        // The link's account takes over, even if someone else was signed in.
        const { data, error } = await supabase.auth.setSession({ access_token: accessToken, refresh_token: params.get("refresh_token") ?? "" });
        clearAddress();
        if (error || !data.session) {
          setLinkNotice("That sign-in link didn't work. It may have expired; ask whoever sent it to make you a new one.");
          normalCheck();
          return;
        }
        const now = data.session.user;
        if (before?.user && before.user.id !== now.id) {
          const who = (now.user_metadata as any)?.name || now.email || "the invited account";
          setLinkNotice(`You're now signed in as ${who}, from the link you opened. To get back to your own account, sign out and sign in again.`);
        }
        setSession(data.session);
        setUser(now);
        setOfflineUser(now.id);
        // Invites always start with choosing a password; reset links too.
        if (tokenType === "invite" || tokenType === "signup") setAuthState("invite");
        else if (tokenType === "recovery") setAuthState("recovery");
        loadProfile(now.id);
      })();
    } else {
      normalCheck();
    }

    // Listen for auth state changes
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      // No session only means signed out when it says so. Offline, the
      // sign-in can't renew and comes back empty; that isn't signing out.
      if (!session && event !== "SIGNED_OUT") return;
      keepSessionCopy(session);
      setSession(session);
      setUser(session?.user ?? null);
      setOfflineUser(session?.user?.id ?? null);
      if (session?.user) {
        loadProfile(session.user.id);
      } else {
        setProfile(null);
        setAuthState("unauthenticated");
      }
    });

    // Signed in offline (LoginPage, offlineSignIn.ts): the sign-in is back on the device.
    const onOfflineSignIn = () => { void normalCheck(); };
    window.addEventListener("ww-offline-signin", onOfflineSignIn);

    return () => { subscription.unsubscribe(); window.removeEventListener("ww-offline-signin", onOfflineSignIn); };
  }, []);

  async function loadProfile(userId: string) {
    // The profile as last loaded on this device: with no connection it's
    // what the app opens with, so a gym with no wifi never means signing in.
    const keptKey = `ww_profile_${userId}`;
    const kept = (): Profile | null => { try { return JSON.parse(localStorage.getItem(keptKey) ?? "null"); } catch { return null; } };
    if (typeof navigator !== "undefined" && !navigator.onLine && kept()) {
      setProfile(kept());
      setAuthState(prev => (prev === "invite" || prev === "recovery" ? prev : "authenticated"));
      return;
    }
    try {
      // Slow or dead wifi: don't sit on the loading screen; use the kept profile.
      const p = await Promise.race([
        getProfile(userId),
        new Promise<"slow">((r) => setTimeout(() => r("slow"), 10000)),
      ]);
      if (p === "slow" || (!p && kept() && !navigator.onLine)) {
        const k = kept();
        if (k) {
          setProfile(k);
          setAuthState(prev => (prev === "invite" || prev === "recovery" ? prev : "authenticated"));
          if (p === "slow") getProfile(userId).then((fresh) => { if (fresh) { setProfile(fresh); try { localStorage.setItem(keptKey, JSON.stringify(fresh)); } catch { /* full */ } } }).catch(() => undefined);
          return;
        }
        if (p === "slow") { setAuthState("unauthenticated"); return; }
      }
      if (p) { try { localStorage.setItem(keptKey, JSON.stringify(p)); } catch { /* full */ } }
      setProfile(p as Profile | null);
      // Only set authenticated if not already in invite/recovery flow
      setAuthState(prev => {
        if (prev === "invite" || prev === "recovery") return prev;
        return p ? "authenticated" : "unauthenticated";
      });
    } catch {
      // A failed load with a kept profile is a bad connection, not a sign-out.
      const k = kept();
      if (k) { setProfile(k); setAuthState(prev => (prev === "invite" || prev === "recovery" ? prev : "authenticated")); }
      else setAuthState("unauthenticated");
    }
  }

  return { user, profile, session, authState, linkNotice, clearLinkNotice: () => setLinkNotice(null) };
}
