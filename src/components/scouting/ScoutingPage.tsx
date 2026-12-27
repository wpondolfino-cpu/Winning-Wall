// src/components/scouting/ScoutingPage.tsx
// The coaches' Scouting page: two tabs.
//   Calendar      -- other teams' games and who's scouting them (live or film)
//   Scout Sheets  -- the opponent reports, exactly as before
//   Clips         -- cut YouTube film into clip playlists for players
// The Calendar's "Open scout sheet" jumps to the Scout Sheets tab on that
// game's sheet. Players don't come here; they keep their own Scout page
// (sheets only).

import { useEffect, useState } from "react";
import ScoutingCalendar from "./ScoutingCalendar";
import ScoutSheetsHub from "./ScoutSheetsHub";
import ClipsManager, { type ClipSource } from "../film/ClipsManager";

type Tab = "calendar" | "sheets" | "clips";
const KEY = "ww.scoutingTab";

interface Props {
  /** Set when the Schedule opens a game's scout sheet. */
  initialGameId?: string | null;
}

export default function ScoutingPage({ initialGameId }: Props) {
  const [tab, setTab] = useState<Tab>(() => {
    if (initialGameId) return "sheets";
    try { const t = localStorage.getItem(KEY) as Tab; return t === "sheets" || t === "clips" ? t : "calendar"; } catch { return "calendar"; }
  });
  // Which sheet to open on the Scout Sheets tab: a game's (from the Schedule
  // or the Calendar), or a team's sheet with no game (a team we don't play).
  const [sheetGameId, setSheetGameId] = useState<string | null>(initialGameId ?? null);
  const [looseSheet, setLooseSheet] = useState<{ sheetId: string; opponentId: string } | null>(null);
  // The film "✂ Make clips" was tapped on (Calendar), opened on the Clips tab.
  const [clipFilm, setClipFilm] = useState<ClipSource | null>(null);
  // A Calendar film opened in Watch & scout (on the Scout Sheets tab).
  const [watchFilm, setWatchFilm] = useState<{ url: string; teams: string[]; n: number } | null>(null);

  useEffect(() => { if (initialGameId) { setSheetGameId(initialGameId); setTab("sheets"); } }, [initialGameId]);
  useEffect(() => { try { localStorage.setItem(KEY, tab); } catch { /* fine */ } }, [tab]);

  const label: Record<Tab, string> = { calendar: "Calendar", sheets: "Scout Sheets", clips: "🎬 Clips" };
  return (
    <div style={{ width: "100%", maxWidth: 1400, margin: "0 auto" }}>
      <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 24, color: "var(--title)", letterSpacing: 1, marginBottom: 10 }}>Scouting</div>
      <div role="tablist" style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 16, paddingBottom: 12, borderBottom: "1px solid var(--border)" }}>
        {(["calendar", "sheets", "clips"] as Tab[]).map(t => (
          <button key={t} type="button" role="tab" aria-selected={tab === t}
            onClick={() => { setTab(t); if (t === "sheets") { setSheetGameId(null); setLooseSheet(null); setWatchFilm(null); } if (t === "clips") setClipFilm(null); }}
            style={{
              fontSize: 13, fontWeight: 600, padding: "7px 16px", borderRadius: 999, cursor: "pointer", fontFamily: "inherit",
              background: tab === t ? "var(--royal)" : "var(--surface2)", color: tab === t ? "#fff" : "var(--text)",
              border: tab === t ? "1px solid var(--royal)" : "1px solid var(--border)",
            }}>
            {label[t]}
          </button>
        ))}
      </div>
      {tab === "calendar" && (
        <ScoutingCalendar
          onOpenSheet={id => { setLooseSheet(null); setSheetGameId(id); setTab("sheets"); }}
          onOpenLooseSheet={t => { setSheetGameId(null); setLooseSheet(t); setTab("sheets"); }}
          onMakeClips={f => { setClipFilm(f); setTab("clips"); }}
          onWatchAndScout={f => { setSheetGameId(null); setLooseSheet(null); setWatchFilm({ ...f, n: Date.now() }); setTab("sheets"); }} />
      )}
      {tab === "sheets" && (
        <ScoutSheetsHub canManage={true} initialGameId={sheetGameId} initialSheet={looseSheet}
          initialWatch={watchFilm} onMakeClips={f => { setClipFilm(f); setTab("clips"); }}
          key={watchFilm ? `watch-${watchFilm.n}` : sheetGameId ?? looseSheet?.sheetId ?? "list"} />
      )}
      {tab === "clips" && <ClipsManager initialFilm={clipFilm} />}
    </div>
  );
}
