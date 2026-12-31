// src/components/game-stats/PracticeFocusTab.tsx
// The report's Practice focus tab. Per side (offense, defense):
//   - up to 3 stats to work on and 3 doing well, each judged on its own
//     part of the game (season numbers on every trip against season goals;
//     transition / half-court numbers on those trips against that part's
//     goals) -- see computeFocus.
//   - up to 3 calls to work on and 3 doing well: each call against the
//     average of its own kind (half-court calls, inbounds plays, our
//     half-court defenses, our presses), once it's been run CALL_MIN_RUNS
//     times.

import { useEffect, useState } from "react";
import {
  computeTeamStats,
  computePlayCallEffectiveness,
  computeDefenseCallEffectiveness,
  type Possession,
  type PlayCall,
  type StatGoal,
} from "../../lib/gameStats";
import { computeFocus, FOCUS_PER_LIST, type PracticeSuggestions, type FocusPool } from "../../lib/practiceSuggestions";
import { REPORT_TABS, partGoals } from "../../lib/reportTabs";
import { SuggestionCard } from "./PracticeSuggestionsPanel";

export const CALL_MIN_RUNS = 5;

interface CallItem {
  id: string;
  name: string;
  kind: string;
  value: number;
  runs: number;
  avg: number;
  avgLabel: string;
  /** How far from the group's average, signed so that positive is good for us. */
  edge: number;
  defense: boolean;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

function groupCalls(rows: { id: string; name: string; kind: string; ppp: number; runs: number }[], avgLabel: string, defense: boolean): CallItem[] {
  const ran = rows.filter((r) => r.runs > 0);
  const runs = ran.reduce((s, r) => s + r.runs, 0);
  if (!runs) return [];
  const avg = ran.reduce((s, r) => s + r.ppp * r.runs, 0) / runs;
  const qualified = ran.filter((r) => r.runs >= CALL_MIN_RUNS);
  // Comparing needs at least two to compare.
  if (qualified.length < 2) return [];
  return qualified.map((r) => ({
    id: r.id, name: r.name, kind: r.kind, value: r.ppp, runs: r.runs, avg: r2(avg), avgLabel, defense,
    edge: defense ? avg - r.ppp : r.ppp - avg,
  }));
}

function pick(items: CallItem[]) {
  return {
    work: items.filter((c) => c.edge < 0).sort((a, b) => a.edge - b.edge).slice(0, FOCUS_PER_LIST),
    well: items.filter((c) => c.edge > 0).sort((a, b) => b.edge - a.edge).slice(0, FOCUS_PER_LIST),
  };
}

const KIND: Record<string, string> = { set: "Set", motion: "Motion", zone: "Zone set", blob: "BLOB", slob: "SLOB", def_man: "Man", def_zone: "Zone", def_press: "Press" };

export function computeCallFocus(possessions: Possession[], playCalls: PlayCall[]) {
  const off = (cats: string[]) =>
    computePlayCallEffectiveness(possessions, playCalls.filter((c) => cats.includes(c.category)))
      .map((r) => ({ id: r.playCallId, name: r.name, kind: KIND[r.category] ?? r.category, ppp: r.ppp, runs: r.calls }));
  const def = computeDefenseCallEffectiveness(possessions, playCalls)
    .map((r) => ({ id: r.playCallId, name: r.name, kind: KIND[r.category] ?? r.category, ppp: r.ppp, runs: r.looks, cat: r.category }));
  const offense = [
    ...groupCalls(off(["set", "motion", "zone"]), "half-court calls avg", false),
    ...groupCalls(off(["blob", "slob"]), "inbounds plays avg", false),
  ];
  const defense = [
    ...groupCalls(def.filter((d) => d.cat !== "def_press"), "our half-court defenses avg", true),
    ...groupCalls(def.filter((d) => d.cat === "def_press"), "our presses avg", true),
  ];
  return { offense: pick(offense), defense: pick(defense) };
}

function CallCard({ c }: { c: CallItem }) {
  return (
    <div style={{ background: "var(--surface2)", borderRadius: 10, padding: "10px 12px", marginBottom: 8 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <span style={{ fontSize: 13, fontWeight: 700 }}>{c.name} <span style={{ fontSize: 11, fontWeight: 400, color: "var(--muted)" }}>{c.kind}</span></span>
      </div>
      <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>
        {c.value.toFixed(2)} {c.defense ? "ppp allowed" : "pts/look"} on {c.runs} {c.defense ? "looks" : "runs"} · {c.avgLabel} {c.avg.toFixed(2)}
      </div>
    </div>
  );
}

export default function PracticeFocusTab({ possessions, playCalls, goals, canManage, title }: {
  possessions: Possession[];
  playCalls: PlayCall[];
  goals: StatGoal[];
  canManage?: boolean;
  title: string;
}) {
  const [stats, setStats] = useState<PracticeSuggestions | null>(null);

  useEffect(() => {
    let live = true;
    const parts = (["transition", "half_court"] as const).map((part): FocusPool => {
      const trips = possessions.filter((p) => p.possession_type === part);
      const g = partGoals(goals, part);
      const t = REPORT_TABS.offense[part];
      return {
        scope: part === "transition" ? "Transition" : "Half court",
        us: computeTeamStats(trips, "us", g),
        opponent: computeTeamStats(trips, "opponent", g),
        goals: g,
        // The numbers that need every trip are judged in the season pool.
        keys: t.stats.filter((k) => !t.fromAll.includes(k)),
        trip: part,
      };
    });
    const season: FocusPool = {
      scope: "Season",
      us: computeTeamStats(possessions, "us", goals),
      opponent: computeTeamStats(possessions, "opponent", goals),
      goals,
      keys: null,
    };
    computeFocus([season, ...parts], possessions).then((r) => { if (live) setStats(r); }).catch(console.error);
    return () => { live = false; };
  }, [possessions, goals]);

  const calls = computeCallFocus(possessions, playCalls);

  const side = (team: "us" | "opponent", label: string, c: ReturnType<typeof pick>) => {
    const work = stats?.weaknesses.filter((w) => w.team === team) ?? [];
    const well = stats?.strengths.filter((w) => w.team === team) ?? [];
    const sub = (text: string) => <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)", margin: "4px 0 8px" }}>{text}</div>;
    const lists = (workEls: React.ReactNode[], wellEls: React.ReactNode[], empty: string) => (
      <div style={{ marginBottom: 16 }}>
        {!workEls.length && !wellEls.length && <div style={{ fontSize: 13, color: "var(--muted)" }}>{empty}</div>}
        {wellEls.length > 0 && (
          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 11, color: "var(--tx-a3d060)", textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 6 }}>Doing well</div>
            {wellEls}
          </div>
        )}
        {workEls.length > 0 && (
          <div>
            <div style={{ fontSize: 11, color: "var(--tx-ff9b9b)", textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 6 }}>Work on</div>
            {workEls}
          </div>
        )}
      </div>
    );
    return (
      <div style={{ marginBottom: 18 }}>
        <div style={{ fontSize: 15, fontWeight: 700, margin: "6px 0 10px", paddingBottom: 4, borderBottom: "2px solid var(--royal)" }}>{label}</div>
        {sub("Stats")}
        {lists(
          work.map((w) => <SuggestionCard key={`${w.scope}:${w.stat_key}`} item={w} showNote={!!canManage} />),
          well.map((w) => <SuggestionCard key={`${w.scope}:${w.stat_key}`} item={w} showNote={false} />),
          "Nothing to flag yet — set goals in the Goals tab, or add games.",
        )}
        {sub("Calls")}
        {lists(
          c.work.map((x) => <CallCard key={x.id} c={x} />),
          c.well.map((x) => <CallCard key={x.id} c={x} />),
          `No calls run ${CALL_MIN_RUNS}+ times yet to compare.`,
        )}
      </div>
    );
  };

  return (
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
        <div style={{ fontSize: 14, fontWeight: 500, color: "var(--muted)" }}>{title} · Practice focus</div>
        <button type="button" className="gs-no-print" onClick={() => window.print()}
          style={{ padding: "5px 10px", fontSize: 12, borderRadius: 6, border: "1px solid var(--border)", background: "var(--surface2)", color: "var(--text)", cursor: "pointer" }}>
          Print / Save as PDF
        </button>
      </div>
      {!possessions.length ? (
        <div style={{ fontSize: 13, color: "var(--muted)" }}>No trips in these games.</div>
      ) : (
        <>
          {side("us", "Offense", calls.offense)}
          {side("opponent", "Defense", calls.defense)}
          <div style={{ fontSize: 11, color: "var(--muted)", lineHeight: 1.5 }}>
            Each stat is judged on its own part of the game: season numbers against your season goals, transition and half-court numbers against the goals by part of the game. A call shows once it's been run {CALL_MIN_RUNS} times, compared with the average of its kind.
          </div>
        </>
      )}
    </div>
  );
}
