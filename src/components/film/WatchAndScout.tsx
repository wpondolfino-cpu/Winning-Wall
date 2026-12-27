// src/components/film/WatchAndScout.tsx
// Coaches: a team's film with its scout sheet beside it, so you can watch
// and write the scout at the same time.
//   - Video ~70%, scout ~30% (phones: video on top, scout below).
//   - 📝 Hide / Show scout gives the video the whole width.
//   - The scout shows one section at a time (menu + Prev / Next); it
//     saves as you type, like it always has.
//   - ⏱ Insert time types the video's time ("⏱14:05") where your cursor is;
//     the times in a section are listed below it -- tap one to jump there.
//   - ⛶ Full screen takes the video AND the scout full screen (iPhone:
//     fills the window, which is as far as Apple allows).
// Opened from a scout sheet (▶ Watch & scout), the Calendar
// (📝 Watch & scout on a film) or a team's 🎬 Film list.

import { useEffect, useMemo, useRef, useState } from "react";
import ScoutSheetBuilder from "../scouting/ScoutSheetBuilder";
import YouTubePlayer, { type YouTubePlayerHandle } from "./YouTubePlayer";
import { getYouTubeId, parseClock } from "../../lib/youtube";
import { clock } from "../../lib/filmClips";
import { getTeamFilms, type TeamFilmRow } from "../../lib/watchScout";
import { teamKey } from "../../lib/scoutingCalendar";

export interface WatchTarget {
  /** The team being scouted ("Cambridge Rindge-Latin"). */
  team: string;
  /** The scout sheet to open beside the film; null = they don't have one yet. */
  sheetId: string | null;
  /** Start on this film (its url), else the team's newest YouTube film. */
  filmUrl?: string | null;
  /** From a Calendar film with two teams: offer to scout the other one. */
  teams?: string[];
}

// "⏱14:05" -- not [14:05]: square brackets already mark quiz words in a scout sheet.
const TIME_RE = /⏱\s?(\d{1,2}:\d{2}(?::\d{2})?)/g;
const topBtn = (on = false, dark = false): React.CSSProperties => ({
  fontSize: 12.5, fontWeight: 600, padding: "5px 11px", borderRadius: 8, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap",
  border: `1px solid ${on ? "var(--royal)" : dark ? "#555" : "var(--border)"}`,
  background: on ? "var(--royal)" : dark ? "transparent" : "var(--surface2)", color: on || dark ? "#fff" : "var(--text)",
});

export default function WatchAndScout({ target, onClose, onSwitchTeam, onStartSheet }: {
  target: WatchTarget;
  onClose: () => void;
  /** Scout the other team in the film instead. */
  onSwitchTeam?: (team: string, filmUrl: string | null) => void;
  /** Make a scout sheet for this team (they have none yet). */
  onStartSheet?: () => Promise<void>;
}) {
  const [films, setFilms] = useState<TeamFilmRow[] | null>(null);
  const [url, setUrl] = useState<string | null>(target.filmUrl ?? null);
  const [showScout, setShowScout] = useState(true);
  const [full, setFull] = useState(false);
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.innerWidth < 760);
  const [nowT, setNowT] = useState(0);
  const [times, setTimes] = useState<{ label: string; sec: number }[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const player = useRef<YouTubePlayerHandle>(null);
  const stage = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const lastField = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);

  useEffect(() => {
    getTeamFilms(target.team).then(fs => {
      setFilms(fs);
      setUrl(u => u && fs.some(f => f.url === u) ? u : (fs.find(f => f.youtube)?.url ?? u));
    });
  }, [target.team]);

  const ytId = url ? getYouTubeId(url) : null;
  const ytFilms = useMemo(() => {
    const list = (films ?? []).filter(f => f.youtube);
    // A Calendar film that doesn't show this team's name the same way is still offered.
    if (url && getYouTubeId(url) && !list.some(f => f.url === url)) list.unshift({ url, label: "This film" } as TeamFilmRow);
    return list;
  }, [films, url]);
  const otherFilms = (films ?? []).filter(f => !f.youtube);

  useEffect(() => {
    const r = () => setNarrow(window.innerWidth < 760);
    window.addEventListener("resize", r);
    return () => window.removeEventListener("resize", r);
  }, []);

  // Live clock.
  useEffect(() => {
    if (!ytId) return;
    const id = window.setInterval(() => setNowT(Math.round((player.current?.currentTime() ?? 0) * 10) / 10), 400);
    return () => window.clearInterval(id);
  }, [ytId]);

  // Remember the last text box you were typing in (Insert time goes there),
  // and list the [mm:ss] times written in the section you're looking at.
  useEffect(() => {
    const el = panel.current;
    if (!el) return;
    const focus = (e: FocusEvent) => {
      const t = e.target as HTMLElement;
      if ((t instanceof HTMLTextAreaElement) || (t instanceof HTMLInputElement && (t.type === "text" || t.type === "search" || t.type === ""))) lastField.current = t;
    };
    const scan = () => {
      const found: { label: string; sec: number }[] = [];
      const seen = new Set<string>();
      el.querySelectorAll("input, textarea").forEach(n => {
        const v = (n as HTMLInputElement).value ?? "";
        for (const m of v.matchAll(TIME_RE)) {
          const sec = parseClock(m[1]);
          if (sec == null || Number.isNaN(sec) || seen.has(m[1])) continue;
          seen.add(m[1]); found.push({ label: m[1], sec });
        }
      });
      found.sort((a, b) => a.sec - b.sec);
      setTimes(prev => prev.length === found.length && prev.every((p, i) => p.label === found[i].label) ? prev : found);
    };
    el.addEventListener("focusin", focus);
    el.addEventListener("input", scan);
    const id = window.setInterval(scan, 1500);
    scan();
    return () => { el.removeEventListener("focusin", focus); el.removeEventListener("input", scan); window.clearInterval(id); };
  }, [showScout, target.sheetId]);

  function insertTime() {
    const f = lastField.current;
    const stamp = `⏱${clock(nowT)} `;
    if (!f || !document.contains(f) || f.disabled || f.readOnly) {
      setErr("Tap in a scout box first, then ⏱ Insert time.");
      setTimeout(() => setErr(null), 2500);
      return;
    }
    const startAt = f.selectionStart ?? f.value.length, endAt = f.selectionEnd ?? f.value.length;
    const next = f.value.slice(0, startAt) + stamp + f.value.slice(endAt);
    // Set it the way typing does, so the sheet's own save picks it up.
    const proto = f instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(f, next);
    f.dispatchEvent(new Event("input", { bubbles: true }));
    f.focus();
    const caret = startAt + stamp.length;
    requestAnimationFrame(() => { try { f.setSelectionRange(caret, caret); } catch { /* some inputs can't */ } });
  }

  // Full screen: real full screen where allowed, else fill the window.
  const fsEl = () => (document.fullscreenElement ?? (document as any).webkitFullscreenElement ?? null) as Element | null;
  useEffect(() => {
    const on = () => { if (!fsEl()) setFull(false); };
    document.addEventListener("fullscreenchange", on);
    document.addEventListener("webkitfullscreenchange", on);
    return () => { document.removeEventListener("fullscreenchange", on); document.removeEventListener("webkitfullscreenchange", on); };
  }, []);
  async function toggleFull() {
    const el = stage.current as any;
    if (full) {
      setFull(false);
      try { if (fsEl()) await (document.exitFullscreen?.() ?? (document as any).webkitExitFullscreen?.()); } catch { /* already out */ }
      return;
    }
    setFull(true);
    try {
      if (el?.requestFullscreen) await el.requestFullscreen();
      else if (el?.webkitRequestFullscreen) el.webkitRequestFullscreen();
    } catch { /* the window-filling view still works */ }
  }

  const dark = full;
  const side = showScout && !narrow;
  // Both teams in the film that's playing can be scouted from here, however
  // Watch & scout was opened (and after picking another film).
  const playing = (films ?? []).find(f => f.url === url);
  const filmTeams = playing ? [playing.away_team, playing.home_team] : (target.teams ?? []);
  const otherTeams = [...new Set(filmTeams.filter(t => t && teamKey(t) !== teamKey(target.team)))];

  return (
    <div ref={stage} style={full
      ? { position: "fixed", inset: 0, zIndex: 10000, background: "#000", display: "flex", flexDirection: "column", paddingBottom: "env(safe-area-inset-bottom)" }
      : { display: "flex", flexDirection: "column", height: "calc(100vh - 150px)", minHeight: 480 }}>

      {/* Top bar */}
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", padding: dark ? "6px 10px" : "0 0 10px",
        background: dark ? "#141414" : "transparent", borderBottom: dark ? "1px solid #333" : "none" }}>
        {!full && <button type="button" onClick={onClose} style={topBtn()}>‹ Back</button>}
        <select value={url ?? ""} onChange={e => setUrl(e.target.value || null)} aria-label="Film"
          style={{ fontSize: 13, padding: "5px 8px", borderRadius: 8, maxWidth: 360, fontFamily: "inherit",
            border: `1px solid ${dark ? "#555" : "var(--border)"}`, background: dark ? "#111" : "var(--surface2)", color: dark ? "#fff" : "var(--text)" }}>
          {!ytFilms.length && <option value="">No YouTube film for {target.team} yet</option>}
          {ytFilms.map(f => <option key={f.url} value={f.url}>{f.label}</option>)}
        </select>
        <span style={{ fontSize: 12.5, color: dark ? "#bbb" : "var(--muted)" }}>Now {clock(nowT)}</span>
        <span style={{ flex: 1 }} />
        <button type="button" onClick={() => setShowScout(s => !s)} style={topBtn(showScout, dark)}>📝 {showScout ? "Hide scout" : "Show scout"}</button>
        <button type="button" onClick={toggleFull} style={topBtn(false, dark)}>{full ? "✕ Exit full screen" : "⛶ Full screen"}</button>
      </div>

      {/* Video + scout */}
      <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: side ? "row" : "column", gap: dark ? 0 : 12 }}>
        <div style={{ flex: side ? 7 : showScout ? "0 0 auto" : 1, minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column", justifyContent: dark ? "center" : "flex-start" }}>
          {ytId ? (
            <div style={{ position: "relative", width: "100%", aspectRatio: "16 / 9", maxHeight: "100%", margin: "0 auto",
              ...(side || !showScout ? {} : { maxHeight: "45vh" }) }}>
              <YouTubePlayer key={ytId} ref={player} videoId={ytId} fill onError={setErr} />
            </div>
          ) : (
            <div style={{ padding: 16, borderRadius: 10, background: dark ? "#111" : "var(--surface2)", color: dark ? "#ddd" : "var(--text)", fontSize: 13 }}>
              {films === null ? "Loading film…" : `No YouTube film for ${target.team} yet. Add a YouTube link to one of their games on the Calendar.`}
              {otherFilms.length > 0 && (
                <div style={{ marginTop: 8 }}>
                  Other film (opens in its own app):{" "}
                  {otherFilms.map(f => <a key={f.id} href={f.url} target="_blank" rel="noopener noreferrer" style={{ marginRight: 10 }}>{f.label} ↗</a>)}
                </div>
              )}
            </div>
          )}
          {err && <div style={{ fontSize: 12, color: "#e57373", marginTop: 4, padding: dark ? "0 10px" : 0 }}>{err}</div>}
        </div>

        {showScout && (
          <div style={{ flex: side ? 3 : 1, minWidth: side ? 300 : 0, minHeight: 0, display: "flex", flexDirection: "column",
            background: "var(--surface)", border: dark ? "none" : "1px solid var(--border)", borderLeft: dark && side ? "1px solid #333" : undefined,
            borderRadius: dark ? 0 : 12, overflow: "hidden" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 10px", borderBottom: "1px solid var(--border)", flexWrap: "wrap" }}>
              {otherTeams.length > 0 && onSwitchTeam ? (
                <select value={target.team} onChange={e => onSwitchTeam(e.target.value, url)} aria-label="Team to scout"
                  style={{ fontSize: 13, fontWeight: 700, padding: "3px 6px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface2)", color: "var(--text)", fontFamily: "inherit" }}>
                  {[target.team, ...otherTeams].map(t => <option key={t} value={t}>Scouting: {t}</option>)}
                </select>
              ) : <span style={{ fontSize: 13, fontWeight: 700 }}>Scouting: {target.team}</span>}
              <span style={{ flex: 1 }} />
              {target.sheetId && ytId && (
                <button type="button" onMouseDown={e => e.preventDefault()} onClick={insertTime}
                  title="Type the video's time where your cursor is" style={{ ...topBtn(), padding: "3px 9px", fontSize: 12 }}>
                  ⏱ Insert {clock(nowT)}
                </button>
              )}
            </div>
            <div ref={panel} style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
              {target.sheetId ? (
                <ScoutSheetBuilder key={target.sheetId} scoutSheetId={target.sheetId} canManage embedded onClose={onClose} />
              ) : (
                <div style={{ padding: 14, fontSize: 13 }}>
                  <div style={{ marginBottom: 10 }}>{target.team} doesn't have a scout sheet yet.</div>
                  <button type="button" disabled={starting || !onStartSheet} style={topBtn(true)}
                    onClick={async () => { if (!onStartSheet) return; setStarting(true); try { await onStartSheet(); } finally { setStarting(false); } }}>
                    {starting ? "Starting…" : `Start a scout sheet for ${target.team}`}
                  </button>
                </div>
              )}
            </div>
            {times.length > 0 && (
              <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", padding: "6px 10px", borderTop: "1px solid var(--border)", fontSize: 12 }}>
                <span style={{ color: "var(--muted)" }}>Jump to:</span>
                {times.map(t => (
                  <button key={t.label} type="button" onClick={() => { player.current?.seekTo(t.sec); player.current?.play(); }}
                    style={{ ...topBtn(), padding: "2px 8px", fontSize: 12 }}>⏱ {t.label}</button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
