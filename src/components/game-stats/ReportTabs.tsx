// src/components/game-stats/ReportTabs.tsx
// The report, organized the way a coach reads it:
//
//   All      -- everything, us and them side by side (the report as it was)
//   Offense  -- our numbers against our goals, one part of the game per tab:
//               All · Transition · Half court · Calls · Specials
//   Defense  -- their numbers against us, against the Opponent goals:
//               All · Transition · Half court · Calls (our man / zone calls)
//               · Specials (their BLOB / SLOB, our press)
//
// Every stat lives in exactly one tab. Transition and Half court look at
// just those trips; a few numbers that need every trip (Transition % of
// looks, pts/look by look type, points off live turnovers, "after their
// possession") are still worked out from all of them. Each tab can carry
// its own goals ("transition:efg_pct" in stat_goals); stats with no goal of
// their own show plain. Practice focus is a tab of its own (PracticeFocusTab).
// Print prints the tab you're on.

import { useMemo, useState } from "react";
import { ReportBody, type BoxScore, type ReportVariant } from "./GameReport";
import PracticeFocusTab from "./PracticeFocusTab";
import type { Possession, PlayCall, StatGoal, StatDef, Team } from "../../lib/gameStats";
import { REPORT_TABS, TAB_ONLY_STATS, contextGoals, type ReportSide, type ReportTabKey, type ReportView } from "../../lib/reportTabs";

interface Props {
  possessions: Possession[];
  playCalls: PlayCall[];
  goals: StatGoal[];
  statOrder: StatDef[];
  title: string;
  /** What the All tab is: "custom" in the report builder, "full" for one game. */
  variant: ReportVariant;
  opponentName?: string;
  isPractice?: boolean;
  canManage?: boolean;
  boxScore?: BoxScore | null;
  perGame?: boolean;
  onPerGame?: (v: boolean) => void;
  view?: ReportView;
  onView?: (v: ReportView) => void;
}

const SIDES: { key: ReportSide; label: string }[] = [
  { key: "all", label: "All" },
  { key: "offense", label: "Offense" },
  { key: "defense", label: "Defense" },
  { key: "focus", label: "Practice focus" },
];
const TABS: { key: ReportTabKey; label: string }[] = [
  { key: "all", label: "All" },
  { key: "transition", label: "Transition" },
  { key: "half_court", label: "Half court" },
  { key: "calls", label: "Calls" },
  { key: "specials", label: "Specials" },
];

export default function ReportTabs(props: Props) {
  const { possessions, playCalls, goals, statOrder, title, variant, opponentName, isPractice, canManage, boxScore } = props;
  const [ownView, setOwnView] = useState<ReportView>({ side: "all", tab: "all" });
  const view = props.view ?? ownView;
  const setView = (v: ReportView) => { props.onView ? props.onView(v) : setOwnView(v); };
  const [ownPerGame, setOwnPerGame] = useState(false);
  const perGame = props.perGame ?? ownPerGame;
  const setPerGame = (v: boolean) => { props.onPerGame ? props.onPerGame(v) : setOwnPerGame(v); };

  const pill = (on: boolean, big = false): React.CSSProperties => ({
    padding: big ? "7px 16px" : "5px 12px", borderRadius: 999, fontSize: big ? 14 : 13, cursor: "pointer", fontFamily: "inherit",
    border: `1px solid ${on ? "var(--royal)" : "var(--border)"}`, background: on ? "var(--royal)" : "var(--surface2)",
    color: on ? "#fff" : "var(--text)", fontWeight: on ? 700 : 500,
  });

  const team: Team = view.side === "defense" ? "opponent" : "us";
  const byKey = useMemo(() => new Map([...statOrder, ...TAB_ONLY_STATS].map((s) => [s.key, s])), [statOrder]);
  const gameCount = new Set(possessions.map((p) => p.game_id)).size;

  const section = (key: Exclude<ReportTabKey, "all">, bare: boolean) => {
    const t = REPORT_TABS[view.side === "defense" ? "defense" : "offense"][key];
    const trips = t.trip ? possessions.filter((p) => p.possession_type === t.trip) : possessions;
    const order = t.stats.map((k) => byKey.get(k)).filter(Boolean) as StatDef[];
    return (
      <ReportBody
        key={`${view.side}-${key}`}
        possessions={trips}
        allPossessions={possessions}
        rowsFromAll={t.fromAll}
        globalGoals={goals}
        goals={contextGoals(goals, key)}
        playCalls={playCalls}
        statOrder={order}
        variant="custom"
        side={team}
        title={`${title} · ${view.side === "defense" ? "Defense" : "Offense"} · ${t.label}`}
        opponentName={opponentName}
        isPractice={isPractice}
        canManage={canManage}
        perGame={perGame}
        onPerGame={setPerGame}
        bare={bare}
        focus={false}
        heading={bare ? t.label : undefined}
      />
    );
  };

  return (
    <div>
      <div className="gs-no-print" style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
        {SIDES.map((x) => (
          <button key={x.key} type="button" onClick={() => setView({ side: x.key, tab: view.tab })} style={pill(view.side === x.key, true)}>{x.label}</button>
        ))}
      </div>
      {(view.side === "offense" || view.side === "defense") && (
        <div className="gs-no-print" style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
          {TABS.map((x) => (
            <button key={x.key} type="button" onClick={() => setView({ side: view.side, tab: x.key })} style={pill(view.tab === x.key)}>{x.label}</button>
          ))}
        </div>
      )}

      {view.side === "focus" ? (
        <PracticeFocusTab possessions={possessions} playCalls={playCalls} goals={goals} canManage={canManage} title={title} />
      ) : view.side === "all" ? (
        <ReportBody possessions={possessions} playCalls={playCalls} goals={goals} statOrder={statOrder} variant={variant} focus={false}
          title={title} opponentName={opponentName} isPractice={isPractice} canManage={canManage} boxScore={boxScore}
          perGame={perGame} onPerGame={setPerGame} />
      ) : view.tab === "all" ? (
        // The side's tabs on one page; one card, so Print takes all of it.
        <div className="card gs-report-printable" style={{ width: "100%", maxWidth: 1400 }}>
          <style>{`
            @media print {
              body * { visibility: hidden; }
              .gs-report-printable, .gs-report-printable * { visibility: visible; }
              .gs-report-printable { position: absolute; left: 0; top: 0; width: 100%; }
              .gs-no-print { display: none !important; }
            }
          `}</style>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
            <div style={{ fontSize: 14, fontWeight: 500, color: "var(--muted)" }}>{title} · {view.side === "defense" ? "Defense" : "Offense"}</div>
            <div className="gs-no-print" style={{ display: "flex", gap: 8, alignItems: "center" }}>
              {gameCount > 1 && (
                <div role="group" aria-label="Totals or per game" style={{ display: "inline-flex", border: "1px solid var(--border)", borderRadius: 6, overflow: "hidden" }}>
                  {([false, true] as const).map((pg) => (
                    <button key={String(pg)} type="button" onClick={() => setPerGame(pg)}
                      style={{ padding: "5px 10px", fontSize: 12, border: "none", cursor: "pointer", fontFamily: "inherit",
                        background: perGame === pg ? "var(--royal)" : "var(--surface2)", color: perGame === pg ? "#fff" : "var(--text)" }}>
                      {pg ? `Per game (${gameCount})` : "Totals"}
                    </button>
                  ))}
                </div>
              )}
              <button type="button" onClick={() => window.print()}
                style={{ padding: "5px 10px", fontSize: 12, borderRadius: 6, border: "1px solid var(--border)", background: "var(--surface2)", color: "var(--text)", cursor: "pointer" }}>
                Print / Save as PDF
              </button>
            </div>
          </div>
          {section("transition", true)}
          {section("half_court", true)}
          {section("calls", true)}
          {section("specials", true)}
        </div>
      ) : (
        section(view.tab, false)
      )}
    </div>
  );
}
