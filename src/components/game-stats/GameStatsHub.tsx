// src/components/game-stats/GameStatsHub.tsx
// Single nav entry point for the Game Stats feature, split into two
// top-level tabs for coaches/admins: Games (create/track/edit individual
// games) and Reports (build cross-game reports and revisit saved ones).
// Players skip the tab split entirely -- they get a read-only list of
// published games and can only open reports. RLS keeps draft games, raw
// possessions, and saved report filters out of their queries, so there's
// no client-side gating to get wrong here.

import { useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";
import { finishGame, isGameFinal, computeFinalScore, reopenGame, endQuarter, reopenQuarter, nextOpenQuarter, syncQueue, listSavedReports, deleteSavedReport, listSeasons, gameFormat, periodsInPlay, periodLabel, addGamePeriod, removeLastPeriod, suggestedPeriodMinutes, addPeriodLabel, periodCount, overtimeCount, lengthsEditable, emptyRegulationPeriods, getGamePossessionsMerged, fetchGameHeader, tidyGameOrder, clearGameTracking, countTracked, DEFAULT_GAME_FORMAT, type GameFormat, type GameType, type SavedReport, type Possession } from "../../lib/gameStats";
import GamesHistory from "../coach/GamesHistory";
import { prepareGameForOffline, prepareSharedForOffline } from "../../lib/offlinePrep";
import GameTracker from "../coach/GameTracker";
import GameReport, { ReportScope } from "./GameReport";
import PossessionEditor from "./PossessionEditor";
import ReportBuilder from "./ReportBuilder";
import GoalsManager from "./GoalsManager";
import SyncIssuesViewer from "./SyncIssuesViewer";
import GameFormatEditor from "./GameFormatEditor";
import { confirmNavAway } from "../../lib/navGuard";
import { useHelpTopic } from "../../lib/help";
import ShiftEntry from "./ShiftEntry";
import LineupsTab from "./LineupsTab";
import ReportWithPlayers from "../stats/ReportWithPlayers";
import PlayerStatsTab from "../stats/PlayerStatsTab";

interface Props {
  /** Opens straight into this game rather than the games list. */
  initialGameId?: string | null;
  /** Which view to open it in — "track" (default) or "report". */
  initialView?: string | null;
  currentUserRole: "player" | "coach" | "admin";
  userId: string;
}

type GamesView =
  | { mode: "list" }
  | { mode: "track"; gameId: string }
  | { mode: "report"; gameId: string; opponent: string }
  | { mode: "edit"; gameId: string; opponent: string }
  | { mode: "shifts"; gameId: string }
  | { mode: "sync" };

type ReportsView = { mode: "history" } | { mode: "builder"; saved?: SavedReport };

/** Which periods the game report covers: any set of them, or the whole game. */
type ReportSel = { kind: "periods"; periods: number[] } | { kind: "game" };

export default function GameStatsHub({ currentUserRole, userId, initialGameId, initialView }: Props) {
  const [topTab, setTopTab] = useState<"games" | "reports" | "lineups" | "players" | "goals">("games");
  // Opening straight into a game is what tapping a Schedule row means.
  // Without this the hub always started on its list, so Tracker and Report
  // both landed on the same front door rather than the game you tapped.
  const [gamesView, setGamesView] = useState<GamesView>(
    initialGameId
      ? { mode: initialView === "report" ? "report" : "track", gameId: initialGameId } as GamesView
      : { mode: "list" }
  );
  const [reportsView, setReportsView] = useState<ReportsView>({ mode: "history" });
  const [quarter, setQuarter] = useState(1);
  const [gameFinal, setGameFinal] = useState<boolean | null>(null);
  const [closedQuarters, setClosedQuarters] = useState<number[]>([]);
  const [format, setFormat] = useState<GameFormat>(DEFAULT_GAME_FORMAT);
  const [gameType, setGameType] = useState<GameType>("regular");
  const [rosterId, setRosterId] = useState<string | null>(null);
  const [activeOpponent, setActiveOpponent] = useState<string>("");
  const [finishing, setFinishing] = useState(false);
  const [finalUs, setFinalUs] = useState("");
  const [finalThem, setFinalThem] = useState("");
  const [notesDraft, setNotesDraft] = useState("");
  const [trackedCount, setTrackedCount] = useState<number | null>(null);
  // Bumped after a clear so the tracker reloads from scratch.
  const [trackerNonce, setTrackerNonce] = useState(0);
  const [reportSel, setReportSel] = useState<ReportSel>({ kind: "game" });

  // Every view that shows one game needs its row loaded. "shifts" was
  // missing here, so opening shift entry straight from the games list left
  // gameType/rosterId/format at their defaults -- which meant a practice
  // never got its Team 1 / Team 2 switcher.
  const activeGameId =
    gamesView.mode === "track" || gamesView.mode === "report" || gamesView.mode === "edit" || gamesView.mode === "shifts"
      ? gamesView.gameId
      : null;

  useEffect(() => {
    if (!activeGameId) { setGameFinal(null); setActiveOpponent(""); setClosedQuarters([]); setFormat(DEFAULT_GAME_FORMAT); setGameType("regular"); setRosterId(null); return; }
    // Opening a game online saves what it needs to keep going offline.
    void prepareSharedForOffline().then(() => prepareGameForOffline(activeGameId));
    fetchGameHeader(activeGameId)
      .then(({ data }) => {
        setGameFinal(data ? isGameFinal(data as any) : false);
        setActiveOpponent((data as any)?.opponent ?? "");
        const closed = ((data as any)?.closed_quarters as number[] | null) ?? [];
        const fmt = gameFormat(data as any);
        setClosedQuarters(closed);
        setFormat(fmt);
        setGameType((((data as any)?.game_type) as GameType) ?? "regular");
        setRosterId(((data as any)?.roster_id as string | null) ?? null);
        // The full-game scope is hidden for practices, so a practice can't be
        // left sitting on it with no pill selected.
        if ((((data as any)?.game_type) as GameType) === "practice") setReportSel({ kind: "periods", periods: [1] });
        setQuarter(nextOpenQuarter(closed, periodCount(fmt)));
        // Pick up where the game left off: the period of the last possession
        // entered, if it's still open (not just the first open period).
        getGamePossessionsMerged(activeGameId).then(({ possessions }) => {
          const last = [...possessions].sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? "")).pop();
          if (last && !closed.includes(last.quarter) && last.quarter <= periodCount(fmt)) setQuarter(last.quarter);
        }).catch(() => undefined);
      });
  }, [activeGameId]);

  /**
   * Clear one period's tracking, or the whole game's (SQL 236): its
   * possessions and lineup data go; the game stays. The period reopens and
   * the tracker starts it over.
   */
  async function handleClear(gameId: string, q: number | null) {
    const n = await countTracked(gameId, q);
    const what = q == null ? "the whole game" : periodLabel(format, q);
    const later = q == null ? "" : `\n\nPeriods after it renumber themselves once you track ${periodLabel(format, q)} again.`;
    if (!window.confirm(`Clear ${what}? This deletes ${n} possession${n === 1 ? "" : "s"} and ${q == null ? "all" : "that period's"} lineup changes. The game itself stays.${later}\n\nThis can't be undone.`)) return;
    const res = await clearGameTracking(gameId, q, closedQuarters);
    if (res.error) { alert(res.error); return; }
    setClosedQuarters(res.closedQuarters);
    setQuarter(q ?? 1);
    setTrackerNonce((x) => x + 1);
  }

  async function startFinishing(gameId: string) {
    setFinishing(true);
    setFinalUs("");
    setFinalThem("");
    setTrackedCount(null);
    const { data: gameRow } = await supabase.from("games").select("notes").eq("id", gameId).maybeSingle();
    setNotesDraft((gameRow as any)?.notes ?? "");
    // Try to push anything still stuck locally before reading the score --
    // best moment to catch a sync problem, since a stale pre-fill would
    // otherwise just look like a mystery instead of a clue.
    await syncQueue();
    await tidyGameOrder(gameId);
    const { data } = await supabase.from("possessions").select("*").eq("game_id", gameId);
    const possessions = (data as Possession[]) ?? [];
    const score = computeFinalScore(possessions);
    setFinalUs(String(score.us));
    setFinalThem(String(score.them));
    setTrackedCount(possessions.length);
  }

  async function handleFinish(gameId: string) {
    const us = Number(finalUs);
    const them = Number(finalThem);
    if (Number.isNaN(us) || Number.isNaN(them)) return;
    const { error } = await finishGame(gameId, us, them, notesDraft.trim() || undefined);
    if (!error) {
      setGameFinal(true);
      setFinishing(false);
    }
  }

  async function handleEndQuarter(gameId: string, q: number) {
    if (!window.confirm(`End ${periodLabel(format, q)}? No new possessions can be logged against it until you reopen it.`)) return;
    const { error, closedQuarters: next } = await endQuarter(gameId, q, closedQuarters);
    if (error) { alert("Error: " + error); return; }
    setClosedQuarters(next);
    setQuarter(nextOpenQuarter(next, periodCount(format)));
  }

  // Overtime is stored as a count on the game rather than inferred from
  // logged possessions, so the tab can exist before anything is tracked
  // against it. Removing one is only offered while it's still empty.
  // Every format asks for the length. Adding a period happens a handful of
  // times a season, so a prefilled prompt costs less than a minutes field
  // on the create form for every game.
  async function handleAddPeriod(gameId: string) {
    // You can't reach overtime without playing out regulation, so an empty
    // regulation period means this was probably a misclick. Warn, don't
    // block -- entering a game from film out of order is legitimate.
    if (!lengthsEditable(format)) {
      const empty = await emptyRegulationPeriods(gameId, format);
      if (empty.length) {
        const names = empty.map((p) => periodLabel(format, p)).join(", ");
        if (!window.confirm(`${names} ${empty.length === 1 ? "has" : "have"} no possessions logged yet. Add an overtime anyway?`)) return;
      }
    }
    const answer = window.prompt("Minutes for this period?", String(suggestedPeriodMinutes(format)));
    if (answer === null) return;
    const minutes = Number(answer);
    if (!minutes || minutes < 1 || minutes > 30) { alert("Enter a number of minutes between 1 and 30."); return; }
    const { error, format: next } = await addGamePeriod(gameId, format, minutes);
    if (error) { alert("Error: " + error); return; }
    setFormat(next);
    setQuarter(periodCount(next));
  }

  async function handleRemovePeriod(gameId: string) {
    if (periodCount(format) <= 1) return;
    const { error, format: next } = await removeLastPeriod(gameId, format);
    if (error) { alert(error); return; }
    setFormat(next);
    setQuarter(nextOpenQuarter(closedQuarters, periodCount(next)));
  }

  async function handleReopenQuarter(gameId: string, q: number) {
    const { error, closedQuarters: next } = await reopenQuarter(gameId, q, closedQuarters);
    if (error) { alert("Error: " + error); return; }
    setClosedQuarters(next);
  }

  // Each Analytics tab has its own help. Players have no tabs (the page's own
  // help covers them), and the tracker registers its own topic, so the hub
  // steps aside while it's open.
  useHelpTopic(
    currentUserRole === "player" || (topTab === "games" && gamesView.mode === "track")
      ? null
      : `analytics-${topTab}`
  );

  if (currentUserRole === "player") {
    return <PlayerGamesList userId={userId} />;
  }

  return (
    <div>
      <div className="role-tabs" style={{ marginBottom: 12, width: "100%", maxWidth: 1400 }}>
        <button className={`role-tab ${topTab === "games" ? "active" : ""}`} onClick={() => setTopTab("games")}>Games</button>
        <button className={`role-tab ${topTab === "reports" ? "active" : ""}`} onClick={() => setTopTab("reports")}>Reports</button>
        <button className={`role-tab ${topTab === "lineups" ? "active" : ""}`} onClick={() => setTopTab("lineups")}>Lineups</button>
        <button className={`role-tab ${topTab === "players" ? "active" : ""}`} onClick={() => setTopTab("players")}>Players</button>
        <button className={`role-tab ${topTab === "goals" ? "active" : ""}`} onClick={() => setTopTab("goals")}>Goals</button>
      </div>

      {topTab === "games" && (
        <GamesTab
          userId={userId}
          view={gamesView}
          setView={setGamesView}
          quarter={quarter}
          setQuarter={setQuarter}
          gameFinal={gameFinal}
          activeOpponent={activeOpponent}
          setGameFinal={setGameFinal}
          closedQuarters={closedQuarters}
          format={format}
          setFormat={setFormat}
          gameType={gameType}
          rosterId={rosterId}
          onRosterChange={setRosterId}
          onEndQuarter={handleEndQuarter}
          onReopenQuarter={handleReopenQuarter}
          onAddPeriod={handleAddPeriod}
          onRemovePeriod={handleRemovePeriod}
          onClear={handleClear}
          trackerNonce={trackerNonce}
          finishing={finishing}
          setFinishing={setFinishing}
          finalUs={finalUs}
          setFinalUs={setFinalUs}
          finalThem={finalThem}
          setFinalThem={setFinalThem}
          notesDraft={notesDraft}
          setNotesDraft={setNotesDraft}
          trackedCount={trackedCount}
          startFinishing={startFinishing}
          handleFinish={handleFinish}
          reportSel={reportSel}
          setReportSel={setReportSel}
        />
      )}

      {topTab === "reports" && (
        <ReportsTab userId={userId} view={reportsView} setView={setReportsView} />
      )}

      {topTab === "lineups" && <LineupsTab userId={userId} />}
      {topTab === "players" && <PlayerStatsTab />}

      {topTab === "goals" && <GoalsManager userId={userId} />}
    </div>
  );
}

function GamesTab({
  userId,
  view,
  setView,
  quarter,
  setQuarter,
  gameFinal,
  setGameFinal,
  activeOpponent,
  closedQuarters,
  format,
  setFormat,
  gameType,
  rosterId,
  onRosterChange,
  onEndQuarter,
  onReopenQuarter,
  onAddPeriod,
  onRemovePeriod,
  onClear,
  trackerNonce,
  finishing,
  setFinishing,
  finalUs,
  setFinalUs,
  finalThem,
  setFinalThem,
  notesDraft,
  setNotesDraft,
  trackedCount,
  startFinishing,
  handleFinish,
  reportSel,
  setReportSel,
}: {
  userId: string;
  view: GamesView;
  setView: (v: GamesView) => void;
  quarter: number;
  setQuarter: (q: number) => void;
  gameFinal: boolean | null;
  setGameFinal: (v: boolean | null) => void;
  activeOpponent: string;
  closedQuarters: number[];
  format: GameFormat;
  setFormat: (f: GameFormat) => void;
  gameType: GameType;
  rosterId: string | null;
  onRosterChange: (id: string | null) => void;
  onEndQuarter: (gameId: string, q: number) => void;
  onReopenQuarter: (gameId: string, q: number) => void;
  onAddPeriod: (gameId: string) => void;
  onRemovePeriod: (gameId: string) => void;
  onClear: (gameId: string, q: number | null) => Promise<void>;
  trackerNonce: number;
  finishing: boolean;
  setFinishing: (b: boolean) => void;
  finalUs: string;
  setFinalUs: (s: string) => void;
  finalThem: string;
  setFinalThem: (s: string) => void;
  notesDraft: string;
  setNotesDraft: (s: string) => void;
  trackedCount: number | null;
  startFinishing: (gameId: string) => void;
  handleFinish: (gameId: string) => void;
  reportSel: ReportSel;
  setReportSel: (s: ReportSel) => void;
}) {
  const [clearOpen, setClearOpen] = useState(false);
  if (view.mode === "list") {
    return (
      <div>
        <button onClick={() => setView({ mode: "sync" })} style={{ ...backBtn, marginBottom: 10 }}>
          🔄 Sync queue
        </button>
        <GamesHistory
          userId={userId}
          onOpenGame={(gameId) => setView({ mode: "track", gameId })}
          onOpenShifts={(gameId) => setView({ mode: "shifts", gameId })}
          onEditGame={(gameId, opponent) => setView({ mode: "edit", gameId, opponent })}
          onViewReport={(gameId, opponent) => { setReportSel({ kind: "game" }); setView({ mode: "report", gameId, opponent }); }}
        />
      </div>
    );
  }

  if (view.mode === "sync") {
    return (
      <div>
        <button onClick={() => setView({ mode: "list" })} style={{ ...backBtn, marginBottom: 10 }}>← Games</button>
        <SyncIssuesViewer />
      </div>
    );
  }

  if (view.mode === "edit") {
    if (gameFinal === false) {
      return (
        <div>
          <button onClick={() => setView({ mode: "list" })} style={{ ...backBtn, marginBottom: 10 }}>← Games</button>
          <div className="card">This game hasn't been finished yet -- finish it first (final score) before correcting possessions.</div>
        </div>
      );
    }
    return (
      <div>
        <div style={{ display: "flex", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
          <button onClick={() => setView({ mode: "list" })} style={backBtn}>← Games</button>
          <button
            onClick={() => { setReportSel({ kind: "game" }); setView({ mode: "report", gameId: view.gameId, opponent: activeOpponent }); }}
            style={backBtn}
          >
            Stats →
          </button>
          <GameFormatEditor
            gameId={view.gameId}
            format={format}
            gameType={gameType}
            onSaved={(f) => setFormat(f)}
          />
          <button
            onClick={async () => {
              if (!window.confirm("Reopen this game for tracking? Its final score will be cleared until you finish it again.")) return;
              await reopenGame(view.gameId);
              setGameFinal(false);
              setView({ mode: "track", gameId: view.gameId });
            }}
            style={backBtn}
          >
            Reopen for tracking
          </button>
        </div>
        <PossessionEditor gameId={view.gameId} opponent={activeOpponent} format={format} />
      </div>
    );
  }

  if (view.mode === "shifts") {
    return (
      <div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
          <button onClick={() => setView({ mode: "list" })} style={backBtn}>← Games</button>
          <button onClick={() => setView({ mode: "track", gameId: view.gameId })} style={backBtn}>← Back to tracker</button>
        </div>
        <ShiftEntry gameId={view.gameId} userId={userId} rosterId={rosterId} format={format} intrasquad={gameType === "practice"} onRosterChange={onRosterChange} />
      </div>
    );
  }

  if (view.mode === "track") {
    const quarterClosed = closedQuarters.includes(quarter);
    return (
      <div>
        <div style={{ display: "flex", gap: 8, marginBottom: 10, alignItems: "center", flexWrap: "wrap" }}>
          <button onClick={() => { if (confirmNavAway()) setView({ mode: "list" }); }} style={backBtn}>← Games</button>
          <div className="role-tabs" style={{ margin: 0 }}>
            {periodsInPlay(format).map((q) => (
              <button key={q} className={`role-tab ${quarter === q ? "active" : ""}`} onClick={() => setQuarter(q)}>
                {periodLabel(format, q)}{closedQuarters.includes(q) ? " 🔒" : ""}
              </button>
            ))}
          </div>
          {!gameFinal && <button onClick={() => onAddPeriod(view.gameId)} style={backBtn}>{addPeriodLabel(format)}</button>}
          {!gameFinal && (lengthsEditable(format) ? periodCount(format) > 1 : overtimeCount(format) > 0) && (
            <button onClick={() => onRemovePeriod(view.gameId)} style={backBtn}>
              Remove {periodLabel(format, periodCount(format))}
            </button>
          )}
          <button
            onClick={() => { if (!confirmNavAway()) return; setReportSel({ kind: "periods", periods: [quarter] }); setView({ mode: "report", gameId: view.gameId, opponent: "" }); }}
            style={backBtn}
          >
            View report →
          </button>
          <button onClick={() => { if (confirmNavAway()) setView({ mode: "shifts", gameId: view.gameId }); }} style={backBtn}>Shifts</button>
          {!gameFinal && !quarterClosed && (
            <button onClick={() => onEndQuarter(view.gameId, quarter)} style={backBtn}>End {periodLabel(format, quarter)}</button>
          )}
          {!gameFinal && quarterClosed && (
            <button onClick={() => onReopenQuarter(view.gameId, quarter)} style={backBtn}>Reopen {periodLabel(format, quarter)}</button>
          )}
          {!gameFinal && <button onClick={() => startFinishing(view.gameId)} style={backBtn}>Finish game</button>}
          {!gameFinal && <button onClick={() => setClearOpen((v) => !v)} style={backBtn}>Clear…</button>}
          <GameFormatEditor
            gameId={view.gameId}
            format={format}
            gameType={gameType}
            onSaved={(f) => { setFormat(f); if (quarter > periodCount(f)) setQuarter(1); }}
          />
        </div>
        {finishing && (
          <div className="card" style={{ width: "100%", maxWidth: 1400, marginBottom: 10 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ fontSize: 12, color: "var(--muted)" }}>Final score — Us</span>
              <input type="number" value={finalUs} onChange={(e) => setFinalUs(e.target.value)} style={{ width: 56, padding: "6px 8px", borderRadius: 6, border: "1px solid var(--border)", background: "var(--surface2)", color: "var(--text)" }} />
              <span style={{ fontSize: 12, color: "var(--muted)" }}>Them</span>
              <input type="number" value={finalThem} onChange={(e) => setFinalThem(e.target.value)} style={{ width: 56, padding: "6px 8px", borderRadius: 6, border: "1px solid var(--border)", background: "var(--surface2)", color: "var(--text)" }} />
              <button className="btn-primary" style={{ width: "auto", padding: "6px 14px" }} onClick={() => handleFinish(view.gameId)}>Save</button>
              <button style={{ ...backBtn, background: "transparent" }} onClick={() => setFinishing(false)}>Cancel</button>
            </div>
            <textarea
              value={notesDraft}
              onChange={(e) => setNotesDraft(e.target.value)}
              placeholder="Notes about this game (optional) — e.g. played zone 2nd half, starters in foul trouble Q3…"
              rows={2}
              style={{ width: "100%", marginTop: 8, padding: "8px 10px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface2)", color: "var(--text)", fontFamily: "inherit", fontSize: 13, resize: "vertical" }}
            />
            {trackedCount != null && (
              <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 6 }}>
                Pre-filled from {trackedCount} tracked possession{trackedCount === 1 ? "" : "s"} — if that looks way off from the real final score, some possessions likely didn't sync.
              </div>
            )}
          </div>
        )}
        {clearOpen && !gameFinal && (
          <div className="card" style={{ width: "100%", maxWidth: 1400, marginBottom: 10, borderColor: "#8a2f2f" }}>
            <div style={{ fontSize: 13, marginBottom: 8 }}>
              Start over: clearing deletes the tracked possessions and lineup changes. The game itself (opponent, roster, final score) stays.
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <span style={{ fontSize: 12, color: "var(--muted)" }}>Clear one:</span>
              {periodsInPlay(format).map((q) => (
                <button key={q} style={{ ...backBtn, color: "#c2402f" }}
                  onClick={async () => { if (!confirmNavAway()) return; await onClear(view.gameId, q); setClearOpen(false); }}>
                  {periodLabel(format, q)}
                </button>
              ))}
              <span style={{ width: 10 }} />
              <button style={{ ...backBtn, color: "#fff", background: "#8a2f2f", borderColor: "#8a2f2f" }}
                onClick={async () => { if (!confirmNavAway()) return; await onClear(view.gameId, null); setClearOpen(false); }}>
                Clear all tracking
              </button>
              <button style={{ ...backBtn, background: "transparent" }} onClick={() => setClearOpen(false)}>Cancel</button>
            </div>
          </div>
        )}
        {quarterClosed ? (
          <div className="card" style={{ width: "100%", maxWidth: 1400 }}>
            {periodLabel(format, quarter)} is closed to new tracking. Use "Reopen {periodLabel(format, quarter)}" above if that happened too early, or switch to another period tab.
          </div>
        ) : (
          <GameTracker key={`${view.gameId}-${trackerNonce}`} gameId={view.gameId} userId={userId} quarter={quarter} format={format}
            intrasquad={gameType === "practice"} opponent={activeOpponent} />
        )}
      </div>
    );
  }

  // view.mode === "report"
  // Any mix of periods (Q2 + Q3, say). The shortcuts just set the mix;
  // "2nd half" is regulation only and overtime is its own choice, so a
  // double-OT game's second half isn't quietly twelve minutes longer.
  const allPeriods = periodsInPlay(format);
  const regulation = allPeriods.filter((p) => p <= format.regulation_periods);
  const overtimes = allPeriods.filter((p) => p > format.regulation_periods);
  const split = Math.ceil(format.regulation_periods / 2);
  const firstHalf = regulation.filter((p) => p <= split);
  const secondHalf = regulation.filter((p) => p > split);
  const picked = reportSel.kind === "game" ? allPeriods : [...reportSel.periods].sort((a, b) => a - b);
  const same = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i]);
  const pick = (periods: number[]) => {
    const sorted = [...new Set(periods)].sort((a, b) => a - b);
    if (gameType !== "practice" && same(sorted, allPeriods)) setReportSel({ kind: "game" });
    else setReportSel({ kind: "periods", periods: sorted });
  };
  // From the full game, a tap means "just this one"; after that taps add and remove.
  const toggle = (q: number) => {
    if (reportSel.kind === "game") { pick([q]); return; }
    const next = picked.includes(q) ? picked.filter((x) => x !== q) : [...picked, q];
    if (next.length) pick(next);
  };
  const scope: ReportScope =
    reportSel.kind === "game" ? { kind: "game", gameId: view.gameId } : { kind: "periods", gameId: view.gameId, periods: picked };
  const isQuarters = format.period_format === "quarters";
  const title =
    reportSel.kind === "game" ? "Full game" :
    isQuarters && same(picked, firstHalf) ? `1st half (${firstHalf.map((p) => periodLabel(format, p)).join("-")})` :
    isQuarters && same(picked, secondHalf) ? `2nd half (${secondHalf.map((p) => periodLabel(format, p)).join("-")})` :
    isQuarters && overtimes.length && same(picked, [...secondHalf, ...overtimes]) ? `2nd half + OT (${[...secondHalf, ...overtimes].map((p) => periodLabel(format, p)).join("-")})` :
    picked.map((p) => periodLabel(format, p)).join(" + ");
  const shortcut = (label: string, periods: number[]) => (
    <button key={label} onClick={() => pick(periods)}
      style={{ ...pillBtn(reportSel.kind !== "game" ? same(picked, periods) : same(allPeriods, periods)), fontSize: 12, padding: "4px 10px" }}>{label}</button>
  );

  return (
    <div>
      <div style={{ display: "flex", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
        <button onClick={() => setView({ mode: "track", gameId: view.gameId })} style={backBtn}>← Back to tracker</button>
        {gameFinal && (
          <button onClick={() => setView({ mode: "edit", gameId: view.gameId, opponent: activeOpponent })} style={backBtn}>Edit stats</button>
        )}
        <button onClick={() => setView({ mode: "shifts", gameId: view.gameId })} style={backBtn}>Shifts</button>
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 6 }}>
        {allPeriods.map((q) => (
          <button key={q} onClick={() => toggle(q)} style={pillBtn(reportSel.kind === "periods" && picked.includes(q))}
            title={reportSel.kind === "game" ? `Just ${periodLabel(format, q)}` : picked.includes(q) ? `Take ${periodLabel(format, q)} out` : `Add ${periodLabel(format, q)}`}>
            {periodLabel(format, q)}
          </button>
        ))}
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 10, fontSize: 12, color: "var(--muted)" }}>
        <span>Tap periods to combine them, or:</span>
        {isQuarters && firstHalf.length > 0 && shortcut("1st half", firstHalf)}
        {isQuarters && secondHalf.length > 0 && shortcut("2nd half", secondHalf)}
        {isQuarters && overtimes.length > 0 && shortcut("2nd half + OT", [...secondHalf, ...overtimes])}
        {gameType !== "practice" && (
          <button onClick={() => setReportSel({ kind: "game" })} style={{ ...pillBtn(reportSel.kind === "game"), fontSize: 12, padding: "4px 10px" }}>Full game</button>
        )}
      </div>
      <ReportWithPlayers gameId={view.gameId} canManage={true}>
        <GameReport scope={scope} title={title} variant={reportSel.kind === "game" ? "full" : "in_game"} canManage={true} />
      </ReportWithPlayers>
    </div>
  );
}

function ReportsTab({ userId, view, setView }: { userId: string; view: ReportsView; setView: (v: ReportsView) => void }) {
  const [history, setHistory] = useState<SavedReport[] | null>(null);
  const [seasons, setSeasons] = useState<string[] | null>(null);
  const [selectedSeason, setSelectedSeason] = useState<string>(currentSeason());

  useEffect(() => {
    listSeasons().then((s) => {
      setSeasons(s);
      // Default to the current season if it has any games; otherwise fall
      // back to the most recent season that actually exists, so a coach
      // opening this for the first time in a new season with no games
      // logged yet doesn't land on an empty, unselectable season.
      if (s.length && !s.includes(currentSeason())) setSelectedSeason(s[0]);
    });
  }, []);

  useEffect(() => { if (view.mode === "history") loadHistory(); }, [view.mode, selectedSeason]);

  async function loadHistory() {
    const { data } = await listSavedReports(selectedSeason);
    setHistory((data as SavedReport[]) ?? []);
  }

  async function remove(id: string) {
    if (!window.confirm("Delete this saved report?")) return;
    const { error } = await deleteSavedReport(id);
    if (!error) setHistory((h) => (h ?? []).filter((r) => r.id !== id));
  }

  if (view.mode === "builder") {
    return (
      <div>
        <button onClick={() => setView({ mode: "history" })} style={{ ...backBtn, marginBottom: 10 }}>← Reports</button>
        <ReportBuilder season={selectedSeason} userId={userId} initial={view.saved} onSaved={loadHistory} />
      </div>
    );
  }

  return (
    <div className="card" style={{ width: "100%", maxWidth: 1400 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, flexWrap: "wrap", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 13, color: "var(--muted)" }}>Reports ·</span>
          {seasons && seasons.length > 1 ? (
            <select
              value={selectedSeason}
              onChange={(e) => setSelectedSeason(e.target.value)}
              style={{ padding: "4px 8px", fontSize: 13, borderRadius: 6, border: "1px solid var(--border)", background: "var(--surface2)", color: "var(--text)" }}
            >
              {seasons.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          ) : (
            <span style={{ fontSize: 13, color: "var(--muted)" }}>{selectedSeason}</span>
          )}
        </div>
        <button className="btn-primary" style={{ padding: "6px 14px", width: "auto" }} onClick={() => setView({ mode: "builder" })}>
          Create report
        </button>
      </div>

      {history === null && <div style={{ fontSize: 13, color: "var(--muted)" }}>Loading…</div>}
      {history?.length === 0 && <div style={{ fontSize: 13, color: "var(--muted)" }}>No reports saved yet this season.</div>}
      {history?.map((r) => (
        <div key={r.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 0", borderTop: "1px solid var(--border)" }}>
          <div style={{ cursor: "pointer" }} onClick={() => setView({ mode: "builder", saved: r })}>
            <span style={{ fontSize: 14 }}>{r.label}</span>{" "}
            <span style={{ fontSize: 12, color: "var(--muted)" }}>· {new Date(r.created_at).toLocaleDateString()}</span>
          </div>
          <button style={{ ...backBtn, background: "transparent", color: "#8a2f2f" }} onClick={() => remove(r.id)}>Delete</button>
        </div>
      ))}
    </div>
  );
}

function PlayerGamesList({ userId }: { userId: string }) {
  // Players only ever see published games (RLS-enforced) and have no
  // Games/Reports split -- just a list that opens straight into a report.
  type View = { mode: "list" } | { mode: "report"; gameId: string; opponent: string };
  const [view, setView] = useState<View>({ mode: "list" });
  const [games, setGames] = useState<{ id: string; opponent: string; game_date: string; final_score_us: number | null; final_score_them: number | null }[] | null>(null);

  useEffect(() => {
    supabase
      .from("games")
      .select("id, opponent, game_date, final_score_us, final_score_them")
      .eq("track_stats", true)
      .order("game_date", { ascending: false })
      .then(({ data }) => setGames(data ?? []));
  }, []);

  if (view.mode === "report") {
    return (
      <div>
        <button onClick={() => setView({ mode: "list" })} style={backBtn}>← Games</button>
        <ReportWithPlayers gameId={view.gameId} canManage={false}>
          <GameReport scope={{ kind: "game", gameId: view.gameId }} title={`vs ${view.opponent}`} />
        </ReportWithPlayers>
      </div>
    );
  }

  if (games === null) {
    return <div className="card">Loading games…</div>;
  }

  return (
    <div className="card" style={{ width: "100%", maxWidth: 1400 }}>
      <div style={{ fontSize: 13, color: "var(--muted)", marginBottom: 10 }}>Games</div>
      {games.map((g) => (
        <div
          key={g.id}
          onClick={() => setView({ mode: "report", gameId: g.id, opponent: g.opponent })}
          style={{ padding: "10px 0", borderTop: "1px solid var(--border)", cursor: "pointer" }}
        >
          <span style={{ fontSize: 14 }}>vs {g.opponent}</span>{" "}
          <span style={{ fontSize: 12, color: "var(--muted)" }}>
            · {g.game_date}
            {g.final_score_us != null && g.final_score_them != null
              ? ` · ${g.final_score_us > g.final_score_them ? "W" : "L"} ${g.final_score_us}-${g.final_score_them}`
              : ""}
          </span>
        </div>
      ))}
    </div>
  );
}

function currentSeason(): string {
  const d = new Date();
  const year = d.getFullYear();
  const month = d.getMonth() + 1;
  return month >= 8 ? `${year}-${year + 1}` : `${year - 1}-${year}`;
}

const backBtn: React.CSSProperties = {
  padding: "6px 12px",
  fontSize: 13,
  borderRadius: 8,
  border: "1px solid var(--border)",
  background: "var(--surface2)",
  color: "var(--text)",
  cursor: "pointer",
};

function pillBtn(active: boolean): React.CSSProperties {
  return {
    padding: "6px 14px",
    fontSize: 13,
    borderRadius: 20,
    border: `1px solid ${active ? "var(--royal-light)" : "var(--border)"}`,
    background: active ? "var(--royal)" : "var(--surface2)",
    color: active ? "#fff" : "var(--text)",
    cursor: "pointer",
  };
}
