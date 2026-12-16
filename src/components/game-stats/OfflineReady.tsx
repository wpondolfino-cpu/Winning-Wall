// src/components/game-stats/OfflineReady.tsx
// A line at the top of the games list saying whether this phone is ready
// to track with no wifi: the app saved on it, and the coming games saved.
// So you can check before you leave for the gym, instead of finding out
// there.

import { useEffect, useState } from "react";
import { onGamesReady } from "../../lib/offlinePrep";

export default function OfflineReady({ upcoming }: { upcoming: number }) {
  const [appSaved, setAppSaved] = useState<boolean | null>(null);
  const [games, setGames] = useState(0);

  useEffect(() => onGamesReady((ids) => setGames(ids.size)), []);
  useEffect(() => {
    (async () => {
      try {
        const reg = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
        const shells = "caches" in window ? (await caches.keys()).filter((k) => k.startsWith("ww-shell-")) : [];
        let files = 0;
        for (const k of shells) files += (await (await caches.open(k)).keys()).length;
        setAppSaved(!!reg?.active && files > 5);
      } catch { setAppSaved(false); }
    })();
  }, []);

  if (appSaved == null) return null;
  const good = appSaved && (upcoming === 0 || games >= Math.min(upcoming, 8));
  return (
    <div role="status" style={{
      display: "flex", gap: 10, alignItems: "flex-start", padding: "8px 12px", marginBottom: 12, borderRadius: 10, fontSize: 12.5, lineHeight: 1.5,
      background: good ? "rgba(40,180,80,0.10)" : "rgba(240,192,64,0.12)",
      border: `1px solid ${good ? "rgba(40,180,80,0.35)" : "rgba(186,117,23,0.5)"}`,
    }}>
      <span aria-hidden="true" style={{ fontSize: 16 }}>{good ? "📴" : "⚠️"}</span>
      <div>
        <div style={{ fontWeight: 700 }}>{good ? "Ready to track offline on this device" : "Not ready for offline yet"}</div>
        <div style={{ color: "var(--muted)" }}>
          {appSaved ? "✓ App saved on this device" : "✗ App not saved on this device yet — close the app completely and open it again while online"}
          {" · "}
          {upcoming === 0 ? "no games in the next 10 days" : `${Math.min(games, upcoming)} of ${Math.min(upcoming, 8)} coming game${upcoming === 1 ? "" : "s"} saved`}
          {!good && appSaved && games < Math.min(upcoming, 8) ? " (still saving — give it a few seconds)" : ""}
        </div>
      </div>
    </div>
  );
}
