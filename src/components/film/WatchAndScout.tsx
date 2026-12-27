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
//   - The clip bar along the bottom makes clips into the team's playlists
//     (ClipBar), from the same video -- watch, scout and clip in one place.
//   - Laptop keys (not while typing): Space play/pause, ← → 5 seconds,
//     S start, E end, T insert time.
//   - Leave and come back: the film, the spot, and a half-made clip are
//     remembered on this device for 3 days.
// Opened from a team's page (🎬 Film), a scout sheet, or a Calendar film.

import { useEffect, useMemo, useRef, useState } from "react";
import ScoutSheetBuilder from "../scouting/ScoutSheetBuilder";
import YouTubePlayer, { type YouTubePlayerHandle } from "./YouTubePlayer";
import { getYouTubeId, parseClock } from "../../lib/youtube";
import { clock } from "../../lib/filmClips";
import { getTeamFilms, type TeamFilmRow } from "../../lib/watchScout";
import { teamKey } from "../../lib/scoutingCalendar";
import ClipBar, { type ClipBarHandle, type ClipBarState } from "./ClipBar";

// ── Pick up where you left off (this device, 3 days) ────────
interface Resume { team: string; url: string; t: number; clip: ClipBarState | null; savedAt: number }
const RESUME_KEY = "ww-film-resume";
function readResume(team: string, filmUrl: string | null | undefined): Resume | null {
  try {
    const r = JSON.parse(localStorage.getItem(RESUME_KEY) ?? "null") as Resume | null;
    if (!r || r.team !== teamKey(team) || Date.now() - r.savedAt > 3 * 24 * 3600 * 1000) return null;
    if (filmUrl && filmUrl !== r.url) return null;
    return r;
  } catch { return null; }
}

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
  const [resume] = useState(() => readResume(target.team, target.filmUrl));
  const [films, setFilms] = useState<TeamFilmRow[] | null>(null);
  const [url, setUrl] = useState<string | null>(target.filmUrl ?? resume?.url ?? null);
  const [resumedAt, setResumedAt] = useState<number | null>(resume && resume.t > 5 ? resume.t : null);
  const [showScout, setShowScout] = useState(true);
  const [showClips, setShowClips] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const clipBar = useRef<ClipBarHandle>(null);
  const clipState = useRef<ClipBarState | null>(resume?.clip ?? null);
  // The clip bar made a set / linked a clip: refresh the scout panel.
  const [sheetVersion, setSheetVersion] = useState(0);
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
  // The spot to open the film at, when picking up again (only that film).
  const openAt = resume && url === resume.url && resume.t > 0 ? resume.t : undefined;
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

  // Remember the film, the spot and a half-made clip, every few seconds and on leaving.
  const save = () => {
    if (!url) return;
    const t = player.current?.currentTime() ?? 0;
    try {
      const prev = JSON.parse(localStorage.getItem(RESUME_KEY) ?? "null") as Resume | null;
      const keepT = t > 0 ? t : (prev && prev.url === url && prev.team === teamKey(target.team) ? prev.t : 0);
      localStorage.setItem(RESUME_KEY, JSON.stringify({ team: teamKey(target.team), url, t: Math.round(keepT), clip: clipState.current, savedAt: Date.now() }));
    } catch { /* private mode */ }
  };
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    const id = window.setInterval(() => saveRef.current(), 4000);
    const hide = () => { if (document.visibilityState === "hidden") saveRef.current(); };
    document.addEventListener("visibilitychange", hide);
    return () => { window.clearInterval(id); document.removeEventListener("visibilitychange", hide); saveRef.current(); };
  }, []);

  // Laptop keys -- never while typing in a box.
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    const el = e.target as HTMLElement | null;
    if (!ytId || e.metaKey || e.ctrlKey || e.altKey) return;
    if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
    const k = e.key.toLowerCase();
    if (k === " ") { e.preventDefault(); isPlaying ? player.current?.pause() : player.current?.play(); }
    else if (k === "arrowleft") { e.preventDefault(); player.current?.seekTo(Math.max(0, (player.current?.currentTime() ?? 0) - 5)); }
    else if (k === "arrowright") { e.preventDefault(); player.current?.seekTo((player.current?.currentTime() ?? 0) + 5); }
    else if (k === "s" && showClips) { e.preventDefault(); clipBar.current?.markStart(); }
    else if (k === "e" && showClips) { e.preventDefault(); clipBar.current?.markEnd(); }
    else if (k === "t" && showScout && target.sheetId) { e.preventDefault(); insertTime(); }
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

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
  const currentFilm = (films ?? []).find(f => f.url === url);
  const filmTeams = currentFilm ? [currentFilm.away_team, currentFilm.home_team] : (target.teams ?? []);
  const otherTeams = [...new Set(filmTeams.filter(t => t && teamKey(t) !== teamKey(target.team)))];

  return (
    <div ref={stage} style={full
      ? { position: "fixed", inset: 0, zIndex: 10000, background: "#000", display: "flex", flexDirection: "column", paddingBottom: "env(safe-area-inset-bottom)" }
      : { display: "flex", flexDirection: "column", height: "calc(100vh - 150px)", minHeight: 480 }}>

      {/* Top bar */}
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", padding: dark ? "6px 10px" : "0 0 10px",
        background: dark ? "#141414" : "transparent", borderBottom: dark ? "1px solid #333" : "none" }}>
        {!full && <button type="button" onClick={onClose} style={topBtn()}>‹ Back</button>}
        <select value={url ?? ""} onChange={e => {
            setUrl(e.target.value || null); setResumedAt(null);
            // A half-made clip belongs to the film it was marked on.
            clipState.current = clipState.current ? { ...clipState.current, start: null, end: null } : null;
          }} aria-label="Film"
          style={{ fontSize: 13, padding: "5px 8px", borderRadius: 8, maxWidth: 360, fontFamily: "inherit",
            border: `1px solid ${dark ? "#555" : "var(--border)"}`, background: dark ? "#111" : "var(--surface2)", color: dark ? "#fff" : "var(--text)" }}>
          {!ytFilms.length && <option value="">No YouTube film for {target.team} yet</option>}
          {ytFilms.map(f => <option key={f.url} value={f.url}>{f.label}</option>)}
        </select>
        <span style={{ fontSize: 12.5, color: dark ? "#bbb" : "var(--muted)" }}>Now {clock(nowT)}</span>
        <span style={{ flex: 1 }} />
        <button type="button" onClick={() => setShowScout(s => !s)} style={topBtn(showScout, dark)}>📝 {showScout ? "Hide scout" : "Show scout"}</button>
        {ytId && <button type="button" onClick={() => setShowClips(s => !s)} style={topBtn(showClips, dark)}>✂ {showClips ? "Hide clips" : "Show clips"}</button>}
        <button type="button" onClick={toggleFull} style={topBtn(false, dark)}>{full ? "✕ Exit full screen" : "⛶ Full screen"}</button>
      </div>

      {resumedAt != null && ytId && (
        <div style={{ fontSize: 12.5, margin: dark ? 0 : "0 0 8px", padding: "6px 10px", borderRadius: dark ? 0 : 8, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap",
          background: dark ? "#1b2a55" : "rgba(26,63,168,0.1)", color: dark ? "#fff" : "var(--text)" }}>
          <span>↩ Picked up where you left off at <b>{clock(resumedAt)}</b>.</span>
          <button type="button" style={{ ...topBtn(false, dark), padding: "2px 8px", fontSize: 12 }}
            onClick={() => { player.current?.seekTo(0); clipState.current = null; try { localStorage.removeItem(RESUME_KEY); } catch { /* fine */ } setResumedAt(null); }}>Start from the beginning</button>
          <button type="button" aria-label="Hide" style={{ ...topBtn(false, dark), padding: "2px 8px", fontSize: 12 }} onClick={() => setResumedAt(null)}>✕</button>
        </div>
      )}

      {/* Video + clip bar | scout */}
      <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: side ? "row" : "column", gap: dark ? 0 : 12 }}>
        <div style={{ flex: side ? 7 : showScout ? "0 0 auto" : 1, minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column",
          borderRadius: dark ? 0 : 12, overflow: "hidden", background: "#000" }}>
          {ytId ? (
            <>
              {/* Fills the space (narrow screens with the scout open: a 16:9 box). */}
              <div style={side || !showScout
                ? { position: "relative", flex: 1, minHeight: 200 }
                : { position: "relative", width: "100%", aspectRatio: "16 / 9", maxHeight: "45vh" }}>
                <YouTubePlayer key={ytId} ref={player} videoId={ytId} start={openAt} fill onError={setErr} onPlayingChange={setIsPlaying} />
              </div>
              {showClips && (
                <ClipBar key={`${teamKey(target.team)}|${ytId}`} ref={clipBar} team={target.team} ytId={ytId}
                  sourceVideoId={currentFilm?.id ?? null} player={player} dark
                  initial={clipState.current} onState={st => { clipState.current = st; }}
                  sheetId={target.sheetId} onSheetChanged={() => setSheetVersion(v => v + 1)} />
              )}
            </>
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
                <ScoutSheetBuilder key={target.sheetId} scoutSheetId={target.sheetId} canManage embedded onClose={onClose} reloadSignal={sheetVersion} />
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
