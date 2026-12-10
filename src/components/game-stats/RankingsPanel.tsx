// src/components/game-stats/RankingsPanel.tsx
// Top 3, bottom 3, and what's nearly ready — per combination level.
//
// Three rules do most of the work here, and all three exist to stop the
// panel confidently ranking noise:
//
//   1. Individual ranks on ON/OFF, everything else on adjusted net. Raw
//      on-court net at individual level mostly measures who a player plays
//      alongside. If top and bottom used different metrics a player could
//      appear in both lists, which would look like a bug.
//
//   2. Only rows past their sample gate are ranked at all. Everything else
//      goes to "nearly there", sorted by how close it is -- never by
//      result, or the list would surface the luckiest small samples and
//      present them as promising.
//
//   3. The lists collapse rather than pad. Under seven qualifiers, top and
//      bottom would overlap, so it shows one ranked list instead. Under
//      three, it shows none.

import { useMemo, useState } from "react";
import { DEFAULT_STAT_ORDER, LINEUP_GOAL_STATS } from "../../lib/gameStats";
import {
  computeComboRows, computeOnOff, computeScorecard,
  COMBO_LEVELS, SAMPLE_GATES,
  type ComboLevel, type ComboRow, type Scorecard,
} from "../../lib/lineupStats";
import { useLineupData, playerLabeller } from "../../lib/useLineupData";
import { Reliability } from "./RotationPanel";

type Side = "overall" | "offense" | "defense";

const SIDE_LABEL: Record<Side, string> = { overall: "Overall", offense: "Offense", defense: "Defense" };

/**
 * How many to show at each end. Five-man gets five because the spread
 * between fives is far wider than between individuals -- with ten players
 * there are only ten individuals but dozens of possible fives, so three
 * would be a thin slice of a long tail.
 */
const SHOW_PER_END: Record<ComboLevel, number> = { 1: 3, 2: 3, 3: 3, 5: 5 };

export default function RankingsPanel({ gameIds }: { gameIds: string[] }) {
  const { slices, goals, players, loading, error } = useLineupData(gameIds);
  const [level, setLevel] = useState<ComboLevel>(1);
  const [side, setSide] = useState<Side>("overall");
  const [open, setOpen] = useState<string | null>(null);

  const name = useMemo(() => playerLabeller(players, level === 1 ? "full" : "last"), [players, level]);
  const statLabels = useMemo(() => {
    const m: Record<string, string> = {};
    [...DEFAULT_STAT_ORDER, ...LINEUP_GOAL_STATS].forEach((d) => { m[d.key] = d.label; });
    return m;
  }, []);

  const { rows } = useMemo(
    () => (slices.length ? computeComboRows(slices, level, goals, { excludeGarbage: true }) : { rows: [] as ComboRow[] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [slices, level, goals],
  );

  // On/off drives the individual ranking and one of the goals, so it's
  // computed once here rather than per row per list.
  const onOffFull = useMemo(() => {
    const m = new Map<string, ReturnType<typeof computeOnOff>>();
    if (!slices.length) return m;
    rows.forEach((r) => m.set(r.key, computeOnOff(slices, r.playerIds, goals, { excludeGarbage: true })));
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, slices, goals]);

  const onOff = useMemo(() => {
    const m = new Map<string, number | null>();
    onOffFull.forEach((v, k) => m.set(k, v.diff));
    return m;
  }, [onOffFull]);

  /** What this level and side ranks on. Individual uses on/off; the rest use adjusted net. */
  function rankValue(r: ComboRow): number | null {
    if (side === "offense") return r.offPPP;
    if (side === "defense") return r.defPPP == null ? null : -r.defPPP; // fewer points allowed ranks higher
    return level === 1 ? onOff.get(r.key) ?? null : r.adjNet;
  }

  const rankLabel =
    side === "offense" ? "offensive PPP"
    : side === "defense" ? "defensive PPP"
    : level === 1 ? "on/off differential"
    : "adjusted net rating";

  const scorecards = useMemo(() => {
    const m = new Map<string, Scorecard>();
    rows.forEach((r) => m.set(r.key, computeScorecard(r, level, goals, statLabels, onOff.get(r.key) ?? null)));
    return m;
  }, [rows, level, goals, statLabels, onOff]);

  const qualified = rows.filter((r) => r.qualified && rankValue(r) != null);
  const rankable = qualified.length >= 3 ? qualified : rows.filter((r) => rankValue(r) != null);
  const ranked = [...rankable].sort((a, b) => {
    // Qualified always above unqualified, whatever the numbers say.
    if (a.qualified !== b.qualified) return a.qualified ? -1 : 1;
    return (rankValue(b) ?? -1e9) - (rankValue(a) ?? -1e9);
  });
  // Closest to the threshold first -- sorting these by result would surface
  // the luckiest small samples and dress them up as promising.
  const nearly = (qualified.length >= 3 ? rows : [])
    .filter((r) => !r.qualified)
    .sort((a, b) => b.offPossessions - a.offPossessions)
    .slice(0, 3);

  const gate = SAMPLE_GATES[level];
  const perEnd = SHOW_PER_END[level];
  const levelName = COMBO_LEVELS.find((c) => c.value === level)?.label ?? "";

  if (loading) return <div className="card">Loading rankings…</div>;
  if (error) return <div className="card" style={{ color: "var(--tx-c66)", fontSize: 13 }}>{error}</div>;

  return (
    <div className="card" style={{ width: "100%", maxWidth: 1400 }}>
      <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginBottom: 8 }}>
        {COMBO_LEVELS.map((c) => (
          <button key={c.value} onClick={() => { setLevel(c.value); setOpen(null); }} style={pill(level === c.value)}>{c.label}</button>
        ))}
      </div>
      <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginBottom: 12 }}>
        {(["overall", "offense", "defense"] as Side[]).map((s) => (
          <button key={s} onClick={() => setSide(s)} style={pill(side === s)}>{SIDE_LABEL[s]}</button>
        ))}
      </div>

      <Reliability
        state={qualified.length >= perEnd * 2 ? "reliable" : qualified.length >= 3 ? "building" : "early"}
        detail={`${qualified.length} of ${rows.length} ${levelName.toLowerCase()} groups have reached ${gate.possessions} possessions across ${gate.games} games.`}
      />

      {/* Always top 3 and bottom 3 -- that's what makes this a ranking
          rather than a list. Removing the "not enough data" wall was right,
          but showing every row instead turned 2-man into 45 rows of nothing.
          The confidence changes with sample; the format doesn't.

          Only when there are literally too few groups to have a distinct top
          and bottom does it collapse to one list -- the floor is twice the
          per-end count, since that's the point at which the two ends stop
          overlapping. */}
      {ranked.length < perEnd * 2 ? (
        <Section
          title={`All ${levelName.toLowerCase()} groups by ${rankLabel}`}
          rows={ranked}
          {...{ name, rankValue, side, level, scorecards, open, setOpen, onOff, onOffFull }}
        />
      ) : (
        <>
          <Section
            title={`Top ${perEnd} by ${rankLabel}`}
            rows={ranked.slice(0, perEnd)}
            {...{ name, rankValue, side, level, scorecards, open, setOpen, onOff, onOffFull }}
          />
          <Section
            title={`Bottom ${perEnd} by ${rankLabel}`}
            rows={ranked.slice(-perEnd).reverse()}
            {...{ name, rankValue, side, level, scorecards, open, setOpen, onOff, onOffFull }}
          />
        </>
      )}

      {nearly.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <div style={{ fontSize: 13, marginBottom: 6 }}>Nearly there</div>
          {nearly.map((r) => (
            <div key={r.key} style={{ display: "flex", gap: 8, alignItems: "center", padding: "8px 10px", fontSize: 13, borderTop: "1px solid var(--border)", color: "var(--muted)" }}>
              <span style={{ display: "inline-block", width: 7, height: 7, borderRadius: "50%", background: "#c9a227" }} />
              <span style={{ flex: 1, minWidth: 0 }}>{r.playerIds.map(name).join(" · ")}</span>
              <span style={{ fontSize: 12 }}>
                {r.offPossessions} poss · {r.games} game{r.games === 1 ? "" : "s"} ·{" "}
                {Math.max(0, gate.possessions - r.offPossessions)} more to qualify
              </span>
            </div>
          ))}
          <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 6 }}>
            Sorted by how close they are, not by how they've done — ranking these by result would surface whichever small sample got luckiest.
          </div>
        </div>
      )}

      <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 14, lineHeight: 1.7 }}>
        {level === 1
          ? "Individuals rank on on/off differential — team net rating with them on the floor minus with them off. Raw on-court numbers at this level mostly reflect who someone plays alongside."
          : `Ranked on ${rankLabel}, which is pulled toward the team average based on how little each group has played.`}
        {" "}Scorecard totals aren't comparable across levels — a 4-of-4 individual and a 7-of-10 five are counted against different goal sets.
      </div>
    </div>
  );
}

function Section({ title, rows, name, rankValue, side, level, scorecards, open, setOpen, onOff, onOffFull }: {
  title: string;
  rows: ComboRow[];
  name: (id: string) => string;
  rankValue: (r: ComboRow) => number | null;
  side: Side;
  level: ComboLevel;
  scorecards: Map<string, Scorecard>;
  open: string | null;
  setOpen: (k: string | null) => void;
  onOff: Map<string, number | null>;
  onOffFull: Map<string, ReturnType<typeof computeOnOff>>;
}) {
  if (!rows.length) return null;
  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ fontSize: 13, marginBottom: 6 }}>{title}</div>
      {rows.map((r, i) => {
        const v = rankValue(r);
        const shown = side === "defense" && v != null ? -v : v;
        const card = scorecards.get(r.key);
        const isOpen = open === r.key;
        return (
          <div key={r.key} style={{ borderTop: "1px solid var(--border)" }}>
            <div onClick={() => setOpen(isOpen ? null : r.key)} style={{ display: "flex", gap: 8, alignItems: "center", padding: "9px 10px", fontSize: 13, cursor: "pointer" }}>
              <span style={{ width: 16, color: "var(--muted)", fontSize: 12 }}>{i + 1}</span>
              <span style={{ flex: 1, minWidth: 0 }}>{r.playerIds.map(name).join(" · ")}</span>
              {card && card.total > 0 && (
                <span style={{ fontSize: 12, color: card.met === card.total ? "var(--tx-5cb98b)" : "var(--muted)" }}>
                  {card.met} of {card.total} goals
                </span>
              )}
              <span style={{ width: 78, textAlign: "right", fontWeight: 500 }}>
                {shown == null ? "—" : side === "overall" ? `${shown > 0 ? "+" : ""}${shown}` : shown.toFixed(2)}
              </span>
            </div>
            {/* What actually changes with them on the floor. A sorted column
                gives the same order; it can't give the reason. */}
            {level !== 5 && side === "overall" && (
              <DiffStrip factors={onOffFull.get(r.key)?.factors ?? []} />
            )}
            {isOpen && (
              <div style={{ padding: "6px 10px 12px", background: "var(--surface2)", fontSize: 12, color: "var(--muted)", lineHeight: 1.7 }}>
                <div>
                  {r.games} game{r.games === 1 ? "" : "s"} · {r.offPossessions} offensive possessions ·
                  {" "}off {r.offPPP?.toFixed(2) ?? "—"} · def {r.defPPP?.toFixed(2) ?? "—"} ·
                  {" "}net {r.adjNet == null ? "—" : `${r.adjNet > 0 ? "+" : ""}${r.adjNet}`}
                  {level !== 5 && onOff.get(r.key) != null && <> · on/off {onOff.get(r.key)! > 0 ? "+" : ""}{onOff.get(r.key)}</>}
                </div>
                {card && card.items.length > 0 && (
                  <div style={{ marginTop: 6 }}>
                    {card.items.map((it) => (
                      <div key={it.key} style={{ display: "flex", gap: 8 }}>
                        <span style={{ width: 14, color: it.met ? "var(--tx-5cb98b)" : "var(--tx-d98b8b)" }}>{it.met ? "✓" : "✗"}</span>
                        <span style={{ flex: 1 }}>{it.label}</span>
                        <span style={{ width: 120, textAlign: "right" }}>
                          {it.value == null ? "—" : it.value} vs {it.lowerBetter ? "under " : ""}{it.target}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** The biggest on/off swings, worded so they read as sentences. */
function DiffStrip({ factors }: { factors: { label: string; diff: number | null; lowerBetter?: boolean }[] }) {
  const top = factors
    .filter((f) => f.diff != null && Math.abs(f.diff) >= 1)
    .sort((a, b) => Math.abs(b.diff!) - Math.abs(a.diff!))
    .slice(0, 3);
  if (!top.length) return null;
  return (
    <div style={{ display: "flex", gap: 10, flexWrap: "wrap", padding: "0 10px 8px 26px", fontSize: 11, color: "var(--muted)" }}>
      {top.map((f) => {
        const good = f.lowerBetter ? f.diff! < 0 : f.diff! > 0;
        return (
          <span key={f.label}>
            {f.label}{" "}
            <span style={{ color: good ? "var(--tx-5cb98b)" : "var(--tx-d98b8b)" }}>
              {f.diff! > 0 ? "+" : ""}{f.diff}
            </span>
          </span>
        );
      })}
    </div>
  );
}

function pill(active: boolean): React.CSSProperties {
  return {
    padding: "5px 11px", fontSize: 12, borderRadius: 999, cursor: "pointer",
    border: `1px solid ${active ? "var(--accent, #3a5fd0)" : "var(--border)"}`,
    background: active ? "var(--accent, #3a5fd0)" : "var(--surface2)",
    color: active ? "#fff" : "var(--muted)",
  };
}
