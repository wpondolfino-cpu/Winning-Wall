// src/components/coach/PracticePlanView.tsx
// The Plan view on the Practices page: a week grid (days across, rows such
// as Offense / Defense / Specials down the side) or a month calendar.
// Type a few words in a box; on the day, the practice shows them at the top
// as "Today's plan" until they're checked off. Staff only (SQL 228).
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  PlanRow, PlanItem, PlanDay, PracticeLite,
  getPlanRows, addPlanRow, renamePlanRow, deletePlanRow, reorderPlanRows, countItemsInRow,
  getPlanRange, addPlanItem, updatePlanItem, deletePlanItem, setItemCovered, setDayLabel,
  copyPlanWeek, moveToNextPractice, itemForTeam,
  addDays, weekStart, weekDates, monthGrid, todayStr,
} from "../../lib/practicePlan";
import { getSchedule, ScheduleItem } from "../../lib/schedule";
import { PlayRef, getPlayNames, playMentioned } from "../../lib/practicePlan";
import { PastePlanModal, StalePanel, PlayLink, PlayPopup } from "./PracticePlanExtras";

interface Props {
  rosters: { id: string; name: string }[];
  /** The page's team tab. The plan starts on it; "All teams" is null. */
  teamId: string | null;
  seasonId: string | null;
  /** Practices the page has loaded, to show on their days. */
  practices: PracticeLite[];
  /** A date in the week to open on (from a week's "Plan this week"). */
  startDate?: string | null;
  onOpenPractice: (id: string) => void;
}

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
function time12(t: string | null | undefined): string {
  if (!t) return "";
  const [h, m] = t.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
function usePhone(): boolean {
  const q = "(max-width: 700px)";
  const [phone, setPhone] = useState(() => typeof window !== "undefined" && window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setPhone(mq.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return phone;
}

const btn: React.CSSProperties = { padding: "6px 10px", borderRadius: 7, border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontFamily: "inherit", fontSize: 12, fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap" };
const tiny: React.CSSProperties = { ...btn, padding: "3px 7px", fontSize: 11 };
const field: React.CSSProperties = { width: "100%", boxSizing: "border-box", background: "var(--surface)", border: "1px solid var(--royal)", borderRadius: 6, padding: "5px 7px", color: "var(--text)", fontFamily: "inherit", fontSize: 12.5 };

type Editing =
  | { kind: "item"; id: string }
  | { kind: "new"; date: string; rowId: string }
  | { kind: "label"; date: string }
  | null;

export default function PracticePlanView({ rosters, teamId, seasonId, practices, startDate, onOpenPractice }: Props) {
  const phone = usePhone();
  const today = todayStr();
  const [mode, setMode] = useState<"week" | "month">("week");
  const [anchor, setAnchor] = useState(() => weekStart(startDate ?? today));
  const [team, setTeam] = useState<string | null>(teamId);
  const [rows, setRows] = useState<PlanRow[]>([]);
  const [items, setItems] = useState<PlanItem[]>([]);
  const [days, setDays] = useState<PlanDay[]>([]);
  const [events, setEvents] = useState<ScheduleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [editing, setEditing] = useState<Editing>(null);
  const [draft, setDraft] = useState("");
  const [editRows, setEditRows] = useState(false);
  const [newRow, setNewRow] = useState("");
  const [copyOpen, setCopyOpen] = useState(false);
  const [copyFrom, setCopyFrom] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  // Phase 2: pasting a week, the not-touched-lately panel, links to plays.
  const [pasteOpen, setPasteOpen] = useState(false);
  const [version, setVersion] = useState(0);
  const [plays, setPlays] = useState<PlayRef[]>([]);
  const [openPlay, setOpenPlay] = useState<PlayRef | null>(null);
  useEffect(() => { getPlayNames().then(setPlays).catch(() => setPlays([])); }, []);

  useEffect(() => { if (startDate) { setAnchor(weekStart(startDate)); setMode("week"); } }, [startDate]);
  useEffect(() => { setTeam(teamId); }, [teamId]);

  const dates = useMemo(() => mode === "week" ? weekDates(anchor) : monthGrid(anchor), [mode, anchor]);
  const from = dates[0], to = dates[dates.length - 1];

  const load = useCallback(async () => {
    const r = await getPlanRows();
    if (r.error) { setMissing(/practice_plan_rows|relation|schema cache/i.test(r.error)); setMsg(r.error); setLoading(false); return; }
    setMissing(false);
    setRows(r.rows);
    const range = await getPlanRange(from, to);
    setItems(range.items);
    setDays(range.days);
    setVersion(v => v + 1);
    setLoading(false);
  }, [from, to]);
  useEffect(() => { setLoading(true); load().catch(e => { setMsg(String(e?.message ?? e)); setLoading(false); }); }, [load]);

  // Games and events from the schedule, on their days.
  useEffect(() => {
    getSchedule(seasonId).then(weeks => setEvents(weeks.flatMap(w => w.items).filter(i => i.kind !== "practice"))).catch(() => setEvents([]));
  }, [seasonId]);

  const forTeam = <T extends { roster_id: string | null }>(x: T) => itemForTeam(x, team);
  const teamName = (id: string | null) => rosters.find(r => r.id === id)?.name ?? "";
  const itemsAt = (date: string, rowId?: string) =>
    items.filter(i => i.plan_date === date && (!rowId || i.row_id === rowId) && forTeam(i))
      .sort((a, b) => rowPos(a.row_id) - rowPos(b.row_id) || a.order_index - b.order_index);
  const rowPos = (id: string) => rows.findIndex(r => r.id === id);
  const dayLabel = (date: string) =>
    days.find(d => d.plan_date === date && d.roster_id === team) ?? days.find(d => d.plan_date === date && d.roster_id === null && team !== null);
  const eventsAt = (date: string) => events.filter(e => e.date === date && (team === null || !e.rosterIds?.length || e.rosterIds.includes(team)));
  const practicesAt = (date: string) => practices.filter(p => p.practice_date === date && (team === null || p.roster_ids.includes(team)))
    .sort((a, b) => a.start_time.localeCompare(b.start_time));

  async function run(fn: () => Promise<{ error: string | null } | any>) {
    setBusy(true);
    try {
      const res = await fn();
      if (res?.error) setMsg("Couldn't save: " + res.error);
    } finally {
      setBusy(false);
      await load();
    }
  }

  // ── Items ────────────────────────────────────────────────
  function startNew(date: string, rowId: string) { setEditing({ kind: "new", date, rowId }); setDraft(""); }
  function startEdit(i: PlanItem) { setEditing({ kind: "item", id: i.id }); setDraft(i.body); }
  async function commit(keepAdding = false) {
    const e = editing;
    const words = draft.trim();
    if (!e) return;
    if (e.kind === "new") {
      if (words) {
        const at = itemsAt(e.date, e.rowId).reduce((m, i) => Math.max(m, i.order_index + 1), 0);
        const { item, error } = await addPlanItem({ plan_date: e.date, row_id: e.rowId, roster_id: team, body: words, order_index: at });
        if (error) setMsg("Couldn't save: " + error);
        else if (item) setItems(prev => [...prev, item]);
      }
      if (keepAdding && words) { setDraft(""); return; }
    } else if (e.kind === "item") {
      const it = items.find(i => i.id === e.id);
      if (it && words && words !== it.body) {
        setItems(prev => prev.map(i => i.id === it.id ? { ...i, body: words } : i));
        const { error } = await updatePlanItem(it.id, { body: words });
        if (error) { setMsg("Couldn't save: " + error); load(); }
      } else if (it && !words) {
        setItems(prev => prev.filter(i => i.id !== it.id));
        const { error } = await deletePlanItem(it.id);
        if (error) { setMsg("Couldn't delete: " + error); load(); }
      }
    } else if (e.kind === "label") {
      await setDayLabel(e.date, team, draft, days.find(d => d.plan_date === e.date && d.roster_id === team));
      load();
    }
    setEditing(null);
    setDraft("");
  }
  async function toggleCovered(i: PlanItem) {
    const on = !i.covered_at;
    setItems(prev => prev.map(x => x.id === i.id ? { ...x, covered_at: on ? new Date().toISOString() : null, covered_practice_id: null } : x));
    setEditing(null);
    const { error } = await setItemCovered(i.id, on, null);
    if (error) { setMsg("Couldn't save: " + error); load(); }
  }
  async function removeItem(i: PlanItem) {
    setItems(prev => prev.filter(x => x.id !== i.id));
    setEditing(null);
    const { error } = await deletePlanItem(i.id);
    if (error) { setMsg("Couldn't delete: " + error); load(); }
  }
  async function moveLeftovers(date: string) {
    const left = itemsAt(date).filter(i => !i.covered_at);
    if (!left.length) return;
    setBusy(true);
    const { to: dest, error } = await moveToNextPractice(left, date, team ? [team] : null);
    setBusy(false);
    setMsg(error ? "Couldn't move: " + error : `Moved ${left.length} to ${DOW[new Date(dest + "T00:00:00Z").getUTCDay()]} ${md(dest)}.`);
    load();
  }

  // ── Rows ─────────────────────────────────────────────────
  async function moveRow(idx: number, dir: -1 | 1) {
    const j = idx + dir;
    if (j < 0 || j >= rows.length) return;
    const next = [...rows];
    [next[idx], next[j]] = [next[j], next[idx]];
    setRows(next);
    run(() => reorderPlanRows(next.map(r => r.id)));
  }
  async function removeRow(r: PlanRow) {
    const n = await countItemsInRow(r.id);
    if (!window.confirm(n
      ? `Delete the ${r.label} row? The ${n} item${n === 1 ? "" : "s"} planned in it (on every day) will be deleted too.`
      : `Delete the ${r.label} row?`)) return;
    run(() => deletePlanRow(r.id));
  }
  async function addRow() {
    const words = newRow.trim();
    if (!words) return;
    setNewRow("");
    run(() => addPlanRow(words, rows.length));
  }

  async function doCopy(fromStart: string) {
    if (!fromStart) return;
    const src = weekStart(fromStart);
    if (src === anchor) { setMsg("Pick a different week to copy from."); return; }
    setBusy(true);
    const { copied, error } = await copyPlanWeek(src, anchor, team);
    setBusy(false);
    setCopyOpen(false);
    setMsg(error ? "Couldn't copy: " + error : copied ? `Copied ${copied} item${copied === 1 ? "" : "s"} from the week of ${md(src)}.` : `Nothing planned in the week of ${md(src)}.`);
    load();
  }

  // ── Pieces ───────────────────────────────────────────────
  const itemView = (i: PlanItem) => {
    if (editing?.kind === "item" && editing.id === i.id) {
      return (
        <div key={i.id} style={{ marginBottom: 4 }}>
          <input autoFocus value={draft} onChange={e => setDraft(e.target.value)} maxLength={200} style={field}
            onKeyDown={e => { if (e.key === "Enter") commit(); if (e.key === "Escape") { setEditing(null); setDraft(""); } }}
            onBlur={() => commit()} />
          <div style={{ display: "flex", gap: 4, marginTop: 4, flexWrap: "wrap" }}>
            <button style={tiny} onMouseDown={e => e.preventDefault()} onClick={() => toggleCovered(i)}>{i.covered_at ? "↺ Not covered" : "✓ Covered"}</button>
            <button style={{ ...tiny, color: "var(--tx-ff9b9b)" }} onMouseDown={e => e.preventDefault()} onClick={() => removeItem(i)}>Delete</button>
          </div>
        </div>
      );
    }
    const tag = team === null && i.roster_id ? teamName(i.roster_id) : team !== null && i.roster_id === null ? "All" : "";
    return (
      <div key={i.id} role="button" tabIndex={0} onClick={() => startEdit(i)} onKeyDown={e => { if (e.key === "Enter") startEdit(i); }}
        title={i.covered_at ? "Covered. Tap to change." : "Tap to change"}
        style={{ fontSize: 12.5, lineHeight: 1.35, padding: "3px 5px", marginBottom: 3, borderRadius: 5, cursor: "pointer",
          background: "var(--surface2)", color: i.covered_at ? "var(--muted)" : "var(--text)",
          textDecoration: i.covered_at ? "line-through" : "none", wordBreak: "break-word" }}>
        {i.covered_at && <span style={{ textDecoration: "none", display: "inline-block", marginRight: 3, color: "var(--success-text)" }}>✓</span>}
        {i.body}
        {(() => { const pl = playMentioned(i.body, plays); return pl ? <PlayLink play={pl} onOpen={setOpenPlay} /> : null; })()}
        {tag && <span style={{ marginLeft: 5, fontSize: 9.5, fontWeight: 700, color: "var(--muted)", textDecoration: "none", display: "inline-block" }}>{tag}</span>}
      </div>
    );
  };

  const cell = (date: string, row: PlanRow) => (
    <>
      {itemsAt(date, row.id).map(itemView)}
      {editing?.kind === "new" && editing.date === date && editing.rowId === row.id ? (
        <input autoFocus value={draft} onChange={e => setDraft(e.target.value)} maxLength={200} placeholder="Type, then Enter" style={field}
          onKeyDown={e => { if (e.key === "Enter") commit(true); if (e.key === "Escape") { setEditing(null); setDraft(""); } }}
          onBlur={() => commit()} />
      ) : (
        <button onClick={() => startNew(date, row.id)} aria-label={`Add to ${row.label} on ${md(date)}`}
          style={{ background: "none", border: "none", padding: "2px 4px", color: "var(--muted)", fontSize: 11.5, cursor: "pointer", fontFamily: "inherit" }}>
          + add
        </button>
      )}
    </>
  );

  const dayHead = (date: string) => {
    const dow = new Date(date + "T00:00:00Z").getUTCDay();
    const lab = dayLabel(date);
    const left = date < today ? itemsAt(date).filter(i => !i.covered_at).length : 0;
    return (
      <div>
        <div style={{ fontSize: 12.5, fontWeight: 700, color: date === today ? "var(--royal)" : "var(--text)" }}>
          {DOW[dow]} {md(date)}{date === today ? " · Today" : ""}
        </div>
        {editing?.kind === "label" && editing.date === date ? (
          <input autoFocus value={draft} onChange={e => setDraft(e.target.value)} maxLength={30} placeholder="Cuts, Zone day…" style={{ ...field, marginTop: 3 }}
            onKeyDown={e => { if (e.key === "Enter") commit(); if (e.key === "Escape") { setEditing(null); setDraft(""); } }}
            onBlur={() => commit()} />
        ) : (
          <button onClick={() => { setEditing({ kind: "label", date }); setDraft(lab && lab.roster_id === team ? lab.label : ""); }}
            title="A short label for the day"
            style={{ display: "block", background: "none", border: "none", padding: 0, marginTop: 2, cursor: "pointer", fontFamily: "inherit", textAlign: "left",
              fontSize: lab ? 12 : 11, fontWeight: lab ? 700 : 400, color: lab ? "var(--gold-text)" : "var(--muted)" }}>
            {lab ? lab.label : "+ label"}
          </button>
        )}
        {eventsAt(date).map(e => (
          <div key={e.id} style={{ fontSize: 11, color: "var(--muted)", marginTop: 2 }}>
            {e.kind === "game" ? "🏀" : "📅"} {e.title}{e.time ? ` ${time12(e.time)}` : ""}
          </div>
        ))}
        {practicesAt(date).map(p => (
          <button key={p.id} onClick={() => onOpenPractice(p.id)}
            style={{ display: "block", marginTop: 3, padding: "2px 7px", borderRadius: 5, border: "none", background: "rgba(40,180,80,0.15)", color: "var(--success-text)", fontSize: 10.5, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>
            Practice {time12(p.start_time)} ›
          </button>
        ))}
        {left > 0 && (
          <button disabled={busy} onClick={() => moveLeftovers(date)} title="Move what wasn't covered to the next practice"
            style={{ ...tiny, marginTop: 4, borderColor: "rgba(232,163,61,0.5)", color: "var(--amber-text)", background: "rgba(232,163,61,0.1)" }}>
            Move {left} left →
          </button>
        )}
      </div>
    );
  };

  const rowHead = (r: PlanRow, idx: number) => editRows ? (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <input defaultValue={r.label} maxLength={40} style={{ ...field, border: "1px solid var(--border)" }}
        onBlur={e => { const v = e.target.value.trim(); if (v && v !== r.label) run(() => renamePlanRow(r.id, v)); }}
        onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
      <div style={{ display: "flex", gap: 3 }}>
        <button style={tiny} disabled={idx === 0} onClick={() => moveRow(idx, -1)} aria-label="Move up">↑</button>
        <button style={tiny} disabled={idx === rows.length - 1} onClick={() => moveRow(idx, 1)} aria-label="Move down">↓</button>
        <button style={{ ...tiny, color: "var(--tx-ff9b9b)" }} onClick={() => removeRow(r)} aria-label={`Delete ${r.label}`}>✕</button>
      </div>
    </div>
  ) : <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--muted)" }}>{r.label}</div>;

  const addRowBox = editRows && (
    <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
      <input value={newRow} onChange={e => setNewRow(e.target.value)} maxLength={40} placeholder="New row, like Conditioning"
        onKeyDown={e => { if (e.key === "Enter") addRow(); }} style={{ ...field, border: "1px solid var(--border)", maxWidth: 260 }} />
      <button style={btn} onClick={addRow} disabled={!newRow.trim()}>+ Add row</button>
    </div>
  );

  // ── Header ───────────────────────────────────────────────
  const monthOf = mode === "month" ? anchor : addDays(anchor, 3);
  const title = mode === "week"
    ? `${md(anchor)} – ${md(addDays(anchor, 6))}, ${addDays(anchor, 6).slice(0, 4)}`
    : `${MONTHS[Number(monthOf.slice(5, 7)) - 1]} ${monthOf.slice(0, 4)}`;
  function step(dir: -1 | 1) {
    setEditing(null);
    if (mode === "week") setAnchor(addDays(anchor, 7 * dir));
    else {
      const d = new Date(monthOf.slice(0, 8) + "15T00:00:00Z");
      d.setUTCMonth(d.getUTCMonth() + dir);
      setAnchor(d.toISOString().slice(0, 8) + "01");
    }
  }

  if (missing) {
    return <div style={{ padding: 16, border: "1px dashed var(--border)", borderRadius: 10, fontSize: 13, color: "var(--muted)" }}>Run SQL 228 to turn on the practice plan.</div>;
  }

  const header = (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <button style={btn} onClick={() => step(-1)} aria-label="Back">◀</button>
        <div style={{ fontSize: 15, fontWeight: 700, minWidth: 130, textAlign: "center" }}>{title}</div>
        <button style={btn} onClick={() => step(1)} aria-label="Forward">▶</button>
        <button style={btn} onClick={() => { setEditing(null); setAnchor(mode === "week" ? weekStart(today) : today.slice(0, 8) + "01"); }}>Today</button>
        <div style={{ display: "inline-flex", border: "1px solid var(--border)", borderRadius: 7, overflow: "hidden", marginLeft: "auto" }}>
          {(["week", "month"] as const).map(m => (
            <button key={m} onClick={() => { setEditing(null); setMode(m); setAnchor(m === "week" ? weekStart(monthOf) : monthOf.slice(0, 8) + "01"); }}
              style={{ padding: "6px 12px", border: "none", fontFamily: "inherit", fontSize: 12, fontWeight: 700, cursor: "pointer",
                background: mode === m ? "var(--royal)" : "transparent", color: mode === m ? "#fff" : "var(--muted)" }}>
              {m === "week" ? "Week" : "Month"}
            </button>
          ))}
        </div>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <span style={{ fontSize: 11, color: "var(--muted)" }}>Plan for</span>
        {[...rosters.map(r => ({ id: r.id as string | null, name: r.name })), { id: null, name: "All teams" }].map(t => (
          <button key={t.id ?? "all"} onClick={() => { setEditing(null); setTeam(t.id); }}
            style={{ ...tiny, background: team === t.id ? "var(--royal)" : "var(--surface)", color: team === t.id ? "#fff" : "var(--text)", borderColor: team === t.id ? "var(--royal)" : "var(--border)" }}>
            {t.name}
          </button>
        ))}
        {mode === "week" && (
          <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
            <button style={btn} onClick={() => setEditRows(v => !v)}>{editRows ? "Done with rows" : "Edit rows"}</button>
            <button style={btn} onClick={() => { setCopyOpen(v => !v); setCopyFrom(addDays(anchor, -7)); }}>Copy a week…</button>
            <button style={btn} onClick={() => setPasteOpen(true)}>Paste a week…</button>
          </span>
        )}
      </div>
      {copyOpen && mode === "week" && (
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", padding: 10, border: "1px solid var(--border)", borderRadius: 8, background: "var(--surface2)", fontSize: 12 }}>
          <span>Copy into this week from</span>
          <button style={btn} disabled={busy} onClick={() => doCopy(addDays(anchor, -7))}>Last week</button>
          <span style={{ color: "var(--muted)" }}>or the week of</span>
          <input type="date" value={copyFrom} onChange={e => setCopyFrom(e.target.value)} style={{ ...field, width: "auto", border: "1px solid var(--border)" }} />
          <button style={btn} disabled={busy || !copyFrom} onClick={() => doCopy(copyFrom)}>Copy</button>
          <span style={{ color: "var(--muted)", flexBasis: "100%" }}>Adds to what's already here. Copied items start unchecked.</span>
        </div>
      )}
      {msg && (
        <div style={{ fontSize: 12, color: "var(--muted)", display: "flex", gap: 8, alignItems: "center" }}>
          <span>{msg}</span>
          <button onClick={() => setMsg(null)} style={{ background: "none", border: "none", color: "var(--muted)", cursor: "pointer" }} aria-label="Dismiss">✕</button>
        </div>
      )}
    </div>
  );

  const overlays = (
    <>
      {pasteOpen && (
        <PastePlanModal start={anchor} team={team} teamName={team ? teamName(team) : "all teams"} rows={rows}
          onClose={() => setPasteOpen(false)}
          onSaved={m => { setPasteOpen(false); setMsg(m); load(); }} />
      )}
      {openPlay && <PlayPopup play={openPlay} onClose={() => setOpenPlay(null)} />}
    </>
  );
  const stale = (
    <StalePanel team={team} today={today} weekDays={dates} rows={rows} version={version}
      onPlanned={m => { setMsg(m); load(); }} />
  );

  if (loading && !rows.length) return <div>{header}<div style={{ color: "var(--muted)", fontSize: 13 }}>Loading…</div></div>;

  // ── Month ────────────────────────────────────────────────
  if (mode === "month") {
    const thisMonth = monthOf.slice(0, 7);
    const rowName = new Map(rows.map(r => [r.id, r.label]));
    return (
      <div>
        {header}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden" }}>
          {DOW.map(d => <div key={d} style={{ padding: "6px 4px", fontSize: 11, fontWeight: 700, color: "var(--muted)", textAlign: "center", background: "var(--surface2)", borderBottom: "1px solid var(--border)" }}>{phone ? d[0] : d}</div>)}
          {dates.map(date => {
            const its = itemsAt(date);
            const lab = dayLabel(date);
            const ev = eventsAt(date);
            const pr = practicesAt(date);
            const inMonth = date.slice(0, 7) === thisMonth;
            const open = its.filter(i => !i.covered_at).length;
            return (
              <div key={date} role="button" tabIndex={0}
                onClick={() => { setMode("week"); setAnchor(weekStart(date)); }}
                onKeyDown={e => { if (e.key === "Enter") { setMode("week"); setAnchor(weekStart(date)); } }}
                style={{ minHeight: phone ? 58 : 104, padding: phone ? 3 : 5, borderRight: "1px solid var(--border)", borderBottom: "1px solid var(--border)", cursor: "pointer",
                  background: date === today ? "rgba(26,63,168,0.08)" : "var(--surface)", opacity: inMonth ? 1 : 0.45, overflow: "hidden" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 3, fontSize: 11.5, fontWeight: 700, color: date === today ? "var(--royal)" : "var(--text)" }}>
                  {Number(date.slice(8, 10))}
                  {pr.length > 0 && <span title="Practice made" style={{ width: 6, height: 6, borderRadius: 3, background: "var(--success-text)", display: "inline-block" }} />}
                  {ev.some(e => e.kind === "game") && <span title="Game" style={{ fontSize: 10 }}>🏀</span>}
                </div>
                {lab && <div style={{ fontSize: phone ? 9.5 : 10.5, fontWeight: 700, color: "var(--gold-text)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{lab.label}</div>}
                {phone ? (
                  its.length > 0 && <div style={{ fontSize: 9.5, color: open ? "var(--text)" : "var(--muted)", marginTop: 2 }}>{open ? `${open} to do` : "✓ done"}</div>
                ) : (
                  <>
                    {its.slice(0, 4).map(i => (
                      <div key={i.id} title={`${rowName.get(i.row_id) ?? ""}: ${i.body}`}
                        style={{ fontSize: 10.5, lineHeight: 1.3, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
                          color: i.covered_at ? "var(--muted)" : "var(--text)", textDecoration: i.covered_at ? "line-through" : "none" }}>
                        • {i.body}
                      </div>
                    ))}
                    {its.length > 4 && <div style={{ fontSize: 10, color: "var(--muted)" }}>+{its.length - 4} more</div>}
                  </>
                )}
              </div>
            );
          })}
        </div>
        <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 6 }}>Tap a day to plan that week.</div>
        {overlays}
      </div>
    );
  }

  // ── Week: a phone gets one card per day ──────────────────
  if (phone) {
    return (
      <div>
        {header}
        {editRows && (
          <div style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 10, marginBottom: 10, display: "flex", flexDirection: "column", gap: 10 }}>
            {rows.map((r, idx) => <div key={r.id}>{rowHead(r, idx)}</div>)}
            {addRowBox}
          </div>
        )}
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {dates.map(date => (
            <div key={date} style={{ border: `1px solid ${date === today ? "var(--royal)" : "var(--border)"}`, borderRadius: 10, padding: 10, background: "var(--surface)" }}>
              {dayHead(date)}
              {rows.map(r => (
                <div key={r.id} style={{ display: "grid", gridTemplateColumns: "78px minmax(0, 1fr)", gap: 6, marginTop: 8, alignItems: "start" }}>
                  <div style={{ fontSize: 11.5, fontWeight: 700, color: "var(--muted)", paddingTop: 3 }}>{r.label}</div>
                  <div>{cell(date, r)}</div>
                </div>
              ))}
            </div>
          ))}
        </div>
        {stale}
        {overlays}
      </div>
    );
  }

  // ── Week grid ────────────────────────────────────────────
  const line = "1px solid var(--border)";
  return (
    <div>
      {header}
      <div style={{ display: "grid", gridTemplateColumns: `${editRows ? 130 : 92}px repeat(7, minmax(0, 1fr))`, border: line, borderRadius: 10, overflow: "hidden", background: "var(--surface)" }}>
        <div style={{ background: "var(--surface2)", borderBottom: line, borderRight: line }} />
        {dates.map(date => (
          <div key={date} style={{ padding: 7, background: date === today ? "rgba(26,63,168,0.08)" : "var(--surface2)", borderBottom: line, borderRight: line }}>
            {dayHead(date)}
          </div>
        ))}
        {rows.map((r, idx) => (
          <div key={r.id} style={{ display: "contents" }}>
            <div style={{ padding: 7, background: "var(--surface2)", borderBottom: line, borderRight: line }}>{rowHead(r, idx)}</div>
            {dates.map(date => (
              <div key={date} style={{ padding: 6, minHeight: 64, borderBottom: line, borderRight: line, background: date === today ? "rgba(26,63,168,0.04)" : undefined }}>
                {cell(date, r)}
              </div>
            ))}
          </div>
        ))}
      </div>
      {addRowBox}
      <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 6 }}>
        Tap an item to change it, check it off or delete it. On the day, the practice shows its items at the top.
      </div>
      {stale}
      {overlays}
    </div>
  );
}
