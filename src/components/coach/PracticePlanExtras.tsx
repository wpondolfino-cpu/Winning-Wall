// src/components/coach/PracticePlanExtras.tsx
// Phase 2 of the practice plan:
//   PastePlanModal   paste a week from a Google Doc or Sheet into the grid
//   StalePanel       "Not touched lately": things covered a while ago and
//                    not planned again
//   PlayLink         a ▶ link on an item that names a play; opens it
import { useEffect, useMemo, useState } from "react";
import {
  PlanRow, PlanItem, PlayRef, PastedWeek,
  tableFromHtml, tableFromText, readPastedWeek, savePastedWeek,
  getPlanRange, staleTopics, addPlanItem, itemForTeam, addDays,
} from "../../lib/practicePlan";
import { supabase } from "../../lib/supabase";
import { Play, RosterPlayer } from "../../lib/plays";
import PlaylistPlayer from "../plays/PlaylistPlayer";

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const btn: React.CSSProperties = { padding: "6px 11px", borderRadius: 7, border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontFamily: "inherit", fontSize: 12, fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap" };
const primary: React.CSSProperties = { ...btn, background: "var(--royal)", borderColor: "var(--royal)", color: "#fff" };

// ── Paste a week ────────────────────────────────────────────────
export function PastePlanModal({ start, team, teamName, rows, onClose, onSaved }: {
  start: string; team: string | null; teamName: string; rows: PlanRow[]; onClose: () => void; onSaved: (msg: string) => void;
}) {
  const [text, setText] = useState("");
  const [week, setWeek] = useState<PastedWeek | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function read(html: string | null, plain: string) {
    const table = (html && tableFromHtml(html)) || tableFromText(plain);
    const w = readPastedWeek(table);
    setWeek(w);
    setProblem(!w ? "Couldn't find the day names (Sunday, Monday…) in the first row. Copy the whole table, header row included."
      : !w.rows.length ? "Found the days, but nothing planned under them." : null);
  }

  const total = week ? week.rows.reduce((n, r) => n + Object.values(r.cells).reduce((m, c) => m + c.length, 0), 0) : 0;
  const newRows = week ? week.rows.filter(r => !rows.some(x => x.label.toLowerCase() === r.label.toLowerCase())).map(r => r.label) : [];

  async function save() {
    if (!week) return;
    setSaving(true);
    const { items, error } = await savePastedWeek(week, start, team, rows);
    setSaving(false);
    if (error) { setProblem("Couldn't save: " + error); return; }
    onSaved(`Added ${items} item${items === 1 ? "" : "s"} from your paste.`);
  }

  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.65)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 12, padding: 18, width: "100%", maxWidth: 620, maxHeight: "90vh", overflow: "auto" }}>
        <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>Paste a week</div>
        <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 10 }}>
          In your Google Doc or Sheet, select the whole table (the row of days and the rows under it), copy, and paste here.
          It goes into the week of {md(start)} for {teamName}. Words after a day's name, like "Wed (Cuts)", become that day's label.
        </div>
        <textarea value={text} placeholder="Paste here"
          onChange={e => { setText(e.target.value); read(null, e.target.value); }}
          onPaste={e => {
            const html = e.clipboardData.getData("text/html");
            const plain = e.clipboardData.getData("text/plain");
            if (html && /<table/i.test(html)) { e.preventDefault(); setText(plain); read(html, plain); }
          }}
          style={{ width: "100%", boxSizing: "border-box", minHeight: 90, background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: 8, color: "var(--text)", fontFamily: "inherit", fontSize: 12 }} />
        {problem && <div style={{ fontSize: 12, color: "var(--amber-text)", marginTop: 8 }}>{problem}</div>}
        {week && week.rows.length > 0 && (
          <div style={{ marginTop: 10 }}>
            <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>
              {total} item{total === 1 ? "" : "s"} found{newRows.length > 0 && <span style={{ fontWeight: 400, color: "var(--muted)" }}> · new rows: {newRows.join(", ")}</span>}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {[...week.days].sort((a, b) => a.dow - b.dow).map(d => {
                const lines = week.rows.flatMap(r => (r.cells[d.dow] ?? []).map(l => ({ row: r.label, l })));
                if (!lines.length && !d.label) return null;
                return (
                  <div key={d.dow} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "6px 9px", fontSize: 12 }}>
                    <b>{DOW[d.dow]} {md(addDays(start, d.dow))}</b>{d.label && <span style={{ color: "var(--gold-text)", fontWeight: 700 }}> · {d.label}</span>}
                    {lines.map((x, i) => <div key={i} style={{ color: "var(--text)" }}><span style={{ color: "var(--muted)" }}>{x.row}:</span> {x.l}</div>)}
                  </div>
                );
              })}
            </div>
          </div>
        )}
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 12 }}>
          <button style={btn} onClick={onClose}>Cancel</button>
          <button style={primary} disabled={!week || !week.rows.length || saving} onClick={save}>{saving ? "Adding…" : `Add to the week of ${md(start)}`}</button>
        </div>
      </div>
    </div>
  );
}

// ── Not touched lately ──────────────────────────────────────────
export function StalePanel({ team, today, weekDays, rows, version, onPlanned }: {
  team: string | null; today: string; weekDays: string[]; rows: PlanRow[]; version: number; onPlanned: (msg: string) => void;
}) {
  const [history, setHistory] = useState<PlanItem[]>([]);
  const [days, setDays] = useState(7);
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<Record<string, string>>({});

  useEffect(() => {
    getPlanRange(addDays(today, -90), addDays(today, 90)).then(r => setHistory(r.items)).catch(() => setHistory([]));
  }, [today, version]);

  const list = useMemo(() => staleTopics(history.filter(i => itemForTeam(i, team)), today, days), [history, team, today, days]);
  const rowName = new Map(rows.map(r => [r.id, r.label]));
  const choices = weekDays.filter(d => d >= today);

  async function plan(t: typeof list[number]) {
    const date = pick[t.topic] ?? choices[0];
    if (!date) return;
    const { error } = await addPlanItem({ plan_date: date, row_id: t.row_id, roster_id: team, body: t.body, order_index: 999 });
    onPlanned(error ? "Couldn't add: " + error : `Added "${t.body}" to ${DOW[new Date(date + "T00:00:00Z").getUTCDay()]} ${md(date)}.`);
  }

  return (
    <div style={{ border: "1px solid var(--border)", borderRadius: 10, marginTop: 12, background: "var(--surface)" }}>
      <button onClick={() => setOpen(o => !o)}
        style={{ width: "100%", display: "flex", alignItems: "center", gap: 8, padding: "9px 12px", background: "none", border: "none", color: "var(--text)", fontFamily: "inherit", cursor: "pointer", textAlign: "left" }}>
        <span style={{ fontSize: 13, fontWeight: 700, flex: 1 }}>🕒 Not touched lately{list.length ? ` (${list.length})` : ""}</span>
        <span style={{ fontSize: 12, color: "var(--muted)" }}>{open ? "▴" : "▾"}</span>
      </button>
      {open && (
        <div style={{ padding: "0 12px 10px" }}>
          <div style={{ fontSize: 11.5, color: "var(--muted)", marginBottom: 8, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            Covered before, not in the last
            <select value={days} onChange={e => setDays(Number(e.target.value))}
              style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 6, color: "var(--text)", fontFamily: "inherit", fontSize: 11.5, padding: "2px 4px" }}>
              {[5, 7, 10, 14, 21].map(n => <option key={n} value={n}>{n} days</option>)}
            </select>
            and not planned again. "Intro BLOB 2" and "BLOB 2" count as the same thing.
          </div>
          {list.length === 0 ? (
            <div style={{ fontSize: 12, color: "var(--muted)" }}>Nothing's slipping. Everything you've covered has come back around, or is planned again.</div>
          ) : list.map(t => (
            <div key={t.topic} style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", padding: "6px 0", borderTop: "1px solid var(--border)", fontSize: 12.5 }}>
              <span style={{ flex: 1, minWidth: 160 }}>
                <b>{t.body}</b>
                <span style={{ color: "var(--muted)" }}> · {rowName.get(t.row_id) ?? ""} · last {DOW[new Date(t.lastCovered + "T00:00:00Z").getUTCDay()]} {md(t.lastCovered)} ({t.daysAgo} days ago){t.timesCovered > 1 ? ` · ${t.timesCovered}×` : ""}</span>
              </span>
              {choices.length > 0 ? (
                <span style={{ display: "flex", gap: 5 }}>
                  <select value={pick[t.topic] ?? choices[0]} onChange={e => setPick(p => ({ ...p, [t.topic]: e.target.value }))}
                    style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 6, color: "var(--text)", fontFamily: "inherit", fontSize: 11.5, padding: "3px 4px" }}>
                    {choices.map(d => <option key={d} value={d}>{DOW[new Date(d + "T00:00:00Z").getUTCDay()]} {md(d)}</option>)}
                  </select>
                  <button style={{ ...btn, padding: "3px 9px", fontSize: 11 }} onClick={() => plan(t)}>+ Plan</button>
                </span>
              ) : <span style={{ fontSize: 11, color: "var(--muted)" }}>Go to this week or later to plan it</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Links to plays ──────────────────────────────────────────────
export function PlayLink({ play, onOpen }: { play: PlayRef; onOpen: (p: PlayRef) => void }) {
  return (
    <button onClick={e => { e.stopPropagation(); onOpen(play); }} title={`Open ${play.title}`}
      style={{ display: "inline-flex", alignItems: "center", gap: 3, marginLeft: 5, padding: "0 6px", borderRadius: 5, border: "1px solid rgba(26,63,168,0.45)", background: "rgba(26,63,168,0.12)", color: "var(--royal-light, #8fa8ff)", fontSize: 10.5, fontWeight: 700, cursor: "pointer", fontFamily: "inherit", verticalAlign: "1px", textDecoration: "none" }}>
      ▶ {play.title}
    </button>
  );
}

/** The play, full screen over the page, with the usual player. */
export function PlayPopup({ play, onClose }: { play: PlayRef; onClose: () => void }) {
  const [full, setFull] = useState<Play | null>(null);
  const [roster, setRoster] = useState<Record<string, RosterPlayer>>({});
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    supabase.from("plays").select("*").eq("id", play.id).maybeSingle().then(({ data }: any) => { if (data) setFull(data as Play); else setFailed(true); });
    supabase.from("profiles").select("id, name, jersey, avatar_url").eq("role", "player")
      .then(({ data }: any) => setRoster(Object.fromEntries(((data ?? []) as RosterPlayer[]).map(r => [r.id, r]))));
  }, [play.id]);
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 1100, background: "var(--bg, #0b1020)", overflow: "auto", padding: 16 }}>
      <div style={{ maxWidth: 960, margin: "0 auto" }}>
        {full ? <PlaylistPlayer title="Practice plan" plays={[full]} roster={roster} onClose={onClose} />
          : (
            <div>
              <button style={btn} onClick={onClose}>← Back</button>
              <div style={{ marginTop: 16, fontSize: 13, color: "var(--muted)" }}>{failed ? "Couldn't open that play." : "Loading…"}</div>
            </div>
          )}
      </div>
    </div>
  );
}
