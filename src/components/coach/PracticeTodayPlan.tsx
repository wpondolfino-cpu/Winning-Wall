// src/components/coach/PracticeTodayPlan.tsx
// "Today's plan" at the top of the practice designer: what the week plan
// (SQL 228) has for this day and these teams. Each item can go into a
// block as an outline (pick the drill later), be checked off, or move to
// the next practice. Folded to one line; checked-off items drop out.
import { useCallback, useEffect, useState } from "react";
import { PlanItem, PlanRow, PracticeLite, PlayRef, getPlanForPractice, setItemCovered, moveToNextPractice, getPlayNames, playMentioned } from "../../lib/practicePlan";
import { PlayLink, PlayPopup } from "./PracticePlanExtras";

export interface OutlineSpot { key: string; label: string; }

interface Props {
  practice: PracticeLite;
  /** Where an item can go as an outline: each block (and team section). */
  spots: OutlineSpot[];
  /** Adds the words as an outline in that spot. True when it worked. */
  onAddOutline: (spotKey: string, words: string) => Promise<boolean>;
}

const small: React.CSSProperties = { padding: "4px 9px", borderRadius: 6, border: "1px solid rgba(232,163,61,0.55)", background: "transparent", color: "var(--amber-text, #f0c96a)", fontFamily: "inherit", fontSize: 11, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap" };

export default function PracticeTodayPlan({ practice, spots, onAddOutline }: Props) {
  const [items, setItems] = useState<PlanItem[]>([]);
  const [rows, setRows] = useState<PlanRow[]>([]);
  const [open, setOpen] = useState(false);
  const [showCovered, setShowCovered] = useState(false);
  const [placing, setPlacing] = useState<string | null>(null);     // item id choosing a block
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [plays, setPlays] = useState<PlayRef[]>([]);
  const [openPlay, setOpenPlay] = useState<PlayRef | null>(null);

  const load = useCallback(async () => {
    const r = await getPlanForPractice(practice);
    if (!r.error) { setItems(r.items); setRows(r.rows); }
  }, [practice.id, practice.practice_date, practice.roster_ids.join(",")]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (items.length && !plays.length) getPlayNames().then(setPlays).catch(() => {}); }, [items.length]);   // eslint-disable-line react-hooks/exhaustive-deps

  if (!items.length) return null;

  const rowOrder = new Map(rows.map(r => [r.id, r.order_index]));
  const rowName = new Map(rows.map(r => [r.id, r.label]));
  const sorted = [...items].sort((a, b) => (rowOrder.get(a.row_id) ?? 0) - (rowOrder.get(b.row_id) ?? 0) || a.order_index - b.order_index);
  const left = sorted.filter(i => !i.covered_at);
  const done = sorted.filter(i => i.covered_at);

  async function cover(i: PlanItem, on: boolean) {
    setItems(prev => prev.map(x => x.id === i.id ? { ...x, covered_at: on ? new Date().toISOString() : null, covered_practice_id: on ? practice.id : null } : x));
    const { error } = await setItemCovered(i.id, on, on ? practice.id : null);
    if (error) { setNote("Couldn't save: " + error); load(); }
  }
  async function place(i: PlanItem, spotKey: string) {
    setBusy(true);
    const ok = await onAddOutline(spotKey, i.body);
    setBusy(false);
    setPlacing(null);
    if (ok) cover(i, true);
  }
  async function moveOn(list: PlanItem[]) {
    setBusy(true);
    const { to, error } = await moveToNextPractice(list, practice.practice_date, practice.roster_ids);
    setBusy(false);
    if (error) { setNote("Couldn't move: " + error); return; }
    setItems(prev => prev.filter(x => !list.some(m => m.id === x.id)));
    setNote(`Moved to ${new Date(to + "T00:00:00Z").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })}.`);
  }

  const amber = "var(--amber-text, #f0c96a)";
  const allDone = left.length === 0;

  return (
    <div style={{ background: allDone ? "transparent" : "rgba(232,163,61,0.10)", border: `1px solid ${allDone ? "var(--border)" : "rgba(232,163,61,0.55)"}`, borderRadius: 9, padding: "8px 12px", marginBottom: 10, fontSize: 12.5 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ flex: 1, minWidth: 180, color: allDone ? "var(--success-text)" : amber, fontWeight: 700 }}>
          {allDone ? `✓ Today's plan covered (${done.length})` : <>📝 Today's plan · {left.length} left{!open && <span style={{ fontWeight: 400 }}>: {left.map(i => i.body).join(", ")}</span>}</>}
        </span>
        <button style={{ ...small, ...(allDone ? { borderColor: "var(--border)", color: "var(--muted)" } : {}) }} onClick={() => setOpen(o => !o)}>{open ? "Close ▴" : "Open ▾"}</button>
      </div>

      {open && (
        <div style={{ marginTop: 8 }}>
          {left.map(i => (
            <div key={i.id} style={{ borderTop: "1px solid rgba(232,163,61,0.3)", padding: "7px 0" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span style={{ width: 70, fontSize: 11, color: "var(--muted)", flexShrink: 0 }}>{rowName.get(i.row_id) ?? ""}</span>
                <span style={{ flex: 1, minWidth: 140, color: "var(--text)" }}>
                  {i.body}
                  {(() => { const pl = playMentioned(i.body, plays); return pl ? <PlayLink play={pl} onOpen={setOpenPlay} /> : null; })()}
                </span>
                <span style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                  <button style={small} disabled={busy} onClick={() => setPlacing(placing === i.id ? null : i.id)}
                    title="Put it in a block as an outline, then pick the drill later">+ Outline</button>
                  <button style={small} disabled={busy} onClick={() => cover(i, true)}>✓ Covered</button>
                </span>
              </div>
              {placing === i.id && (
                <div style={{ marginTop: 6, marginLeft: 78, display: "flex", flexDirection: "column", gap: 4 }}>
                  {spots.length === 0 ? (
                    <span style={{ fontSize: 11.5, color: "var(--muted)" }}>Add a time block first, then put it there.</span>
                  ) : (
                    <>
                      <span style={{ fontSize: 11, color: "var(--muted)" }}>Which block?</span>
                      {spots.map(s => (
                        <button key={s.key} disabled={busy} onClick={() => place(i, s.key)}
                          style={{ textAlign: "left", padding: "6px 9px", borderRadius: 6, border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontFamily: "inherit", fontSize: 12, cursor: "pointer" }}>
                          {s.label}
                        </button>
                      ))}
                    </>
                  )}
                </div>
              )}
            </div>
          ))}
          {left.length > 0 && (
            <div style={{ borderTop: "1px solid rgba(232,163,61,0.3)", paddingTop: 7, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <button style={small} disabled={busy} onClick={() => moveOn(left)}>Move {left.length === 1 ? "it" : `all ${left.length}`} to the next practice →</button>
              {done.length > 0 && (
                <button onClick={() => setShowCovered(v => !v)} style={{ background: "none", border: "none", padding: 0, color: "var(--muted)", fontSize: 11.5, cursor: "pointer", fontFamily: "inherit" }}>
                  {showCovered ? "Hide" : "Show"} covered ({done.length})
                </button>
              )}
            </div>
          )}
          {(showCovered || allDone) && done.map(i => (
            <div key={i.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 0", color: "var(--muted)" }}>
              <span style={{ width: 70, fontSize: 11, flexShrink: 0 }}>{rowName.get(i.row_id) ?? ""}</span>
              <span style={{ flex: 1, textDecoration: "line-through" }}>{i.body}</span>
              <button onClick={() => cover(i, false)} style={{ background: "none", border: "none", padding: 0, color: "var(--royal)", fontSize: 11.5, cursor: "pointer", fontFamily: "inherit" }}>Undo</button>
            </div>
          ))}
          {note && <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 6 }}>{note}</div>}
        </div>
      )}
      {openPlay && <PlayPopup play={openPlay} onClose={() => setOpenPlay(null)} />}
    </div>
  );
}
