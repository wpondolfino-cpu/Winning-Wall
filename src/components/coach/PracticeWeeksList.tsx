// src/components/coach/PracticeWeeksList.tsx
// The home screen for practices: a stack of collapsible week groups,
// newest on top / oldest on bottom (same accordion pattern as
// LiftingPrograms.tsx's ProgramWeekGroup), each showing its practices
// with a live "needs attention" badge and a click-through into
// PracticeBuilder.

import { time12 } from "../../lib/scheduleImport";
import { useState, useEffect, useCallback, useRef } from "react";
import PracticePlanView from "./PracticePlanView";
import PracticeTrash from "./PracticeTrash";
import { uncoveredCounts } from "../../lib/practicePlan";
import { PracticeWeek, Practice, RosterWithCount, Season, getPracticeWeeks, getPracticesInWeeks, weekSpanFor, getPracticeAttentionCounts, renamePracticeWeek, deletePracticeWeek, deletePractice, notifyPracticesDeleted, teamTimesLines, movePracticesToWeek, getRosters, getSeasons, getCurrentSeason, getTryoutPlayers, clearTryoutPool, getPracticeTemplates, deletePracticeTemplate, createEmptyTemplate, PracticeTemplate, practiceToExportPayload, importPracticeFromExportPayload, PRACTICE_EXPORT_SCHEMA_VERSION } from "../../lib/practicePlanner";
import { embedJsonInPdf, extractJsonFromPdf, drawTextDocument } from "../../lib/pdfDataExport";
import { inputStyle } from "../../lib/inputStyle";
import PracticeBuilder from "./PracticeBuilder";
import PracticeImportModal from "./PracticeImportModal";
import PracticePrintView from "./PracticePrintView";
import PracticeTimePanel from "./PracticeTimePanel";
import TryoutPoolManager from "./TryoutPoolManager";
import PracticeDayAttendance from "./PracticeDayAttendance";
import PracticeWinsTool from "./PracticeWinsTool";
import AddToSharedLibrary from "../library/AddToSharedLibrary";
import NewInSharedLibrary from "../library/NewInSharedLibrary";
import TemplateInbox, { templateCodeFromUrl } from "./TemplateInbox";
import TemplateSharePanel from "./TemplateSharePanel";
import { getTemplateInbox } from "../../lib/templateSharing";

interface WeekRowState {
  week: PracticeWeek;
  practices: Practice[];
  attention: Record<string, number>; // practice_id -> flagged group count
}

interface Props {
  /** Opens straight into this practice — what tapping a Schedule row means. */
  initialPracticeId?: string | null;
}

/**
 * The order weeks are listed in, by their practices' dates (weeks have no
 * dates of their own): this week first, then the weeks coming up in date
 * order, then weeks with no practices yet, then finished weeks in date
 * order (Week 1, Week 2...). "This week" is Sunday to Saturday, today's.
 */
function orderWeeks<T extends { week: { created_at: string }; practices: { practice_date: string }[] }>(rows: T[]): T[] {
  const d = new Date();
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const span = weekSpanFor(today);
  const info = rows.map(r => {
    const dates = r.practices.map(p => p.practice_date).filter(Boolean).sort();
    const first = dates[0] ?? null;
    const last = dates[dates.length - 1] ?? null;
    const group =
      !first ? 2 :                                                  // no practices yet
      dates.some(x => x >= span.start && x <= span.end) ? 0 :       // this week
      first > span.end ? 1 :                                        // coming up
      3;                                                            // finished
    return { r, group, first, last };
  });
  return info
    .sort((a, b) => a.group - b.group
      || (a.first && b.first ? a.first.localeCompare(b.first) : 0)
      || a.r.week.created_at.localeCompare(b.r.week.created_at))
    .map(x => x.r);
}

export default function PracticeWeeksList(props: Props) {
  const initialPracticeId = props.initialPracticeId ?? null;
  const [rows, setRows]         = useState<WeekRowState[]>([]);
  const [loading, setLoading]   = useState(true);
  const [openWeekId, setOpenWeekId] = useState<string | null>(null);
  const [openPracticeId, setOpenPracticeId] = useState<string | null>(initialPracticeId);
  const [creatingNew, setCreatingNew] = useState(false);
  // Templates: the list on this page, and the one open for editing.
  // A share link (…&templatecode=TPL-7K4Q) opens Templates with the code filled in.
  const [showTemplateList, setShowTemplateList] = useState(() => !!templateCodeFromUrl());
  // Share panel open under this template (SQL 237).
  const [sharingTemplateId, setSharingTemplateId] = useState<string | null>(null);
  // Templates other teams sent, waiting -- shown on the Templates button.
  const [templateInboxCount, setTemplateInboxCount] = useState(0);
  useEffect(() => { getTemplateInbox().then(l => setTemplateInboxCount(l.length)).catch(() => undefined); }, [showTemplateList]);
  const [templateList, setTemplateList] = useState<PracticeTemplate[] | null>(null);
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  // "Use": a new practice that copies this template in when it's created.
  const [startTemplate, setStartTemplate] = useState<{ id: string; name: string } | null>(null);
  const [newTemplate, setNewTemplate] = useState<{ name: string; label: string } | null>(null);
  const [creatingTemplate, setCreatingTemplate] = useState(false);
  const [templateSearch, setTemplateSearch] = useState("");
  const reloadTemplates = useCallback(() => {
    getPracticeTemplates().then(setTemplateList).catch(() => setTemplateList([]));
  }, []);
  useEffect(() => { reloadTemplates(); }, [editingTemplateId, reloadTemplates]);

  function beginFromTemplate(t: { id: string; name: string }) {
    setEditingTemplateId(null);
    setOpenPracticeId(null);
    setStartTemplate(t);
    setCreatingNew(true);
  }

  async function createTemplate() {
    if (!newTemplate || !newTemplate.name.trim()) return;
    setCreatingTemplate(true);
    const { id, error } = await createEmptyTemplate(newTemplate.name, newTemplate.label);
    setCreatingTemplate(false);
    if (error || !id) { alert("Couldn't create the template: " + (error ?? "unknown error")); return; }
    setNewTemplate(null);
    setEditingTemplateId(id);
  }
  const [selectedForPrint, setSelectedForPrint] = useState<Set<string>>(new Set());
  const [printIds, setPrintIds] = useState<string[] | null>(null);
  const [editingWeekId, setEditingWeekId] = useState<string | null>(null);
  const [editingWeekName, setEditingWeekName] = useState("");
  const [attendanceForId, setAttendanceForId] = useState<string | null>(null);
  const [winsForId, setWinsForId] = useState<string | null>(null);
  const [activeRosters, setActiveRosters] = useState<RosterWithCount[]>([]);
  const [archivedRosters, setArchivedRosters] = useState<RosterWithCount[]>([]);
  const [activeTeamId, setActiveTeamId] = useState<string | null>(null);
  const [showArchiveRow, setShowArchiveRow] = useState(false);
  // Practices or the week / month plan (SQL 228), and the week it opens on.
  const [view, setView] = useState<"practices" | "plan">("practices");
  const [planStart, setPlanStart] = useState<string | null>(null);
  const [toPlan, setToPlan] = useState<Record<string, number>>({});
  // Opened straight from a "Practice deleted" notification (?trash=1).
  const [showTrash, setShowTrash] = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("trash") === "1");
  const [seasons, setSeasons] = useState<Season[]>([]);
  const [selectedSeasonId, setSelectedSeasonId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showImport, setShowImport] = useState(false);
  const [weekToDelete, setWeekToDelete] = useState<{ week: PracticeWeek; count: number; others: PracticeWeek[] } | null>(null);
  const [deleteStage, setDeleteStage] = useState<"choose" | "move" | "confirm">("choose");
  const [moveTargetId, setMoveTargetId] = useState("");
  // The pool is a season-level thing, but until now the only way in was a
  // practice ticked as a tryout — so once tryouts were over you had to
  // fake one to reach it.
  const [poolCounts, setPoolCounts] = useState<{ active: number; cut: number }>({ active: 0, cut: 0 });
  const [showPool, setShowPool] = useState(false);

  const refreshPoolCounts = useCallback(async () => {
    const all = await getTryoutPlayers(selectedSeasonId, true);
    setPoolCounts({
      active: all.filter(p => p.status !== "cut").length,
      cut: all.filter(p => p.status === "cut").length,
    });
  }, [selectedSeasonId]);

  useEffect(() => { void refreshPoolCounts(); }, [refreshPoolCounts]);

  async function handleClearPool() {
    if (!window.confirm("Clear the whole tryout pool? Every name, note, group placement and attendance record for tryouts is deleted. This can't be undone.")) return;
    if (!window.confirm("Really clear it? There's no undo.")) return;
    const { error } = await clearTryoutPool(selectedSeasonId);
    if (error) { alert("Couldn't clear the pool: " + error); return; }
    await refreshPoolCounts();
  }
  const [busyDelete, setBusyDelete] = useState(false);
  const importFileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [weeks, allActiveRosters, allRosters, seasonList, currentSeason] = await Promise.all([
      getPracticeWeeks(), // newest first, per the lib helper
      getRosters(),
      getRosters(true),
      getSeasons(),
      getCurrentSeason(),
    ]);
    // Every week's practices in one request; the "needs attention" badges
    // are filled in just after, so they never hold up the page.
    const byWeek = await getPracticesInWeeks(weeks.map(w => w.id));
    const rowData = orderWeeks(weeks.map(w => ({ week: w, practices: byWeek[w.id] ?? [], attention: {} as Record<string, number> })));
    setRows(rowData);
    const allPracticeIds = rowData.flatMap(r => r.practices.map(p => p.id));
    void getPracticeAttentionCounts(allPracticeIds).then(counts => {
      setRows(current => current.map(r => ({
        ...r,
        attention: Object.fromEntries(r.practices.map(p => [p.id, counts[p.id] ?? r.attention[p.id] ?? 0])),
      })));
    });
    void uncoveredCounts(rowData.flatMap(r => r.practices)).then(setToPlan);
    setActiveRosters(allActiveRosters);
    setArchivedRosters(allRosters.filter(r => r.status === "archived"));
    setSeasons(seasonList);
    if (activeTeamId === null && allActiveRosters.length > 0) setActiveTeamId(allActiveRosters[0].id);
    if (selectedSeasonId === null) setSelectedSeasonId(currentSeason?.id ?? null);
    if (rowData.length > 0 && openWeekId === null) setOpenWeekId(rowData[0].week.id);
    setLoading(false);
  }, [openWeekId, activeTeamId, selectedSeasonId]);

  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleExportPractice(practiceId: string) {
    setError(null);
    try {
      const payload = await practiceToExportPayload(practiceId);
      const sections = payload.blocks.map((b, i) => ({
        heading: `Block ${i + 1} (${b.duration_minutes} min)`,
        lines: b.segments.flatMap(s => [
          s.rosterName ? `— ${s.rosterName} —` : "— Combined —",
          ...s.drills.map(d => `${d.title}${d.label ? ` — ${d.label}` : ""} · ${d.duration_minutes} min${d.goal_text ? ` — ${d.goal_text.replace(/\n+/g, " · ")}` : ""}`),
        ]),
      }));
      const dateLabel = new Date(payload.practice_date + "T00:00:00").toLocaleDateString();
      const doc = await drawTextDocument(`Practice — ${dateLabel}`, "Winning Wall — re-importable practice plan export", sections);
      const withData = await embedJsonInPdf(doc, { dataType: "practice_plan", schemaVersion: PRACTICE_EXPORT_SCHEMA_VERSION, data: payload });
      const blob = new Blob([withData as BlobPart], { type: "application/pdf" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `practice-${payload.practice_date}.pdf`;
      a.click();
    } catch (e: any) {
      setError("Export failed: " + e.message);
    }
  }

  async function handleImportFileChosen(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError(null);
    try {
      const payload = await extractJsonFromPdf(file);
      if (!payload) { setError("This PDF wasn't exported from Winning Wall, so there's no plan data in it to import. For a plan from Google Docs or Word, use Import / paste → Paste a plan."); return; }
      if (payload.dataType !== "practice_plan") { setError(`This file contains a ${payload.dataType.replace("_", " ")}, not a practice plan.`); return; }
      await importPracticeFromExportPayload(payload.data);
      await load();
    } catch (e: any) {
      setError("Import failed: " + e.message);
    }
  }

  // "Monday Nov 30"
  function formatDate(d: string) {
    const dt = new Date(d + "T00:00:00");
    return `${dt.toLocaleDateString(undefined, { weekday: "long" })} ${dt.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
  }

  function toggleSelectForPrint(id: string) {
    setSelectedForPrint(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function startEditWeek(week: PracticeWeek, e: React.MouseEvent) {
    e.stopPropagation();
    setEditingWeekId(week.id);
    setEditingWeekName(week.name);
  }

  async function saveWeekRename() {
    if (!editingWeekId || !editingWeekName.trim()) return;
    await renamePracticeWeek(editingWeekId, editingWeekName);
    setEditingWeekId(null);
    await load();
  }

  /**
   * Deleting a week used to leave its practices alive with no week —
   * invisible, since every listing path filters by week. An empty week
   * still goes with one confirm; a week with practices in it opens a
   * dialog, because "move them" and "delete them too" are different
   * enough that they shouldn't share an OK button.
   */
  async function handleDeleteWeek(week: PracticeWeek, practiceCount: number, e: React.MouseEvent) {
    e.stopPropagation();
    if (practiceCount === 0) {
      if (!window.confirm(`Delete "${week.name}"?`)) return;
      await deletePracticeWeek(week.id);
      await load();
      return;
    }
    const others = rows.map(r => r.week).filter(w => w.id !== week.id);
    setWeekToDelete({ week, count: practiceCount, others });
    setMoveTargetId(others[0]?.id ?? "");
    setDeleteStage("choose");
  }

  async function confirmMove() {
    if (!weekToDelete || !moveTargetId) return;
    setBusyDelete(true);
    const { error } = await movePracticesToWeek(weekToDelete.week.id, moveTargetId);
    if (error) { setBusyDelete(false); alert("Couldn't move the practices: " + error); return; }
    await deletePracticeWeek(weekToDelete.week.id);
    setBusyDelete(false);
    setWeekToDelete(null);
    await load();
  }

  async function confirmDeleteAll() {
    if (!weekToDelete) return;
    setBusyDelete(true);
    const inWeek = rows.find(r => r.week.id === weekToDelete.week.id)?.practices ?? [];
    for (const p of inWeek) await deletePractice(p.id);
    notifyPracticesDeleted(inWeek.map(p => p.id));
    await deletePracticeWeek(weekToDelete.week.id);
    setBusyDelete(false);
    setWeekToDelete(null);
    await load();
  }

  /**
   * A practice that's waiting on you.
   *
   * Published, already happened, and attendance never completed. A draft
   * or a practice still in the future is deliberately excluded — every
   * practice you schedule a fortnight ahead would otherwise look like an
   * outstanding task, and a prompt that's always on is a prompt nobody
   * reads.
   */
  function needsAttendance(p: Practice): boolean {
    const today = new Date().toISOString().slice(0, 10);
    return p.status === "published" && !p.attendance_taken_at && p.practice_date <= today;
  }

  async function handleDeletePractice(practiceId: string, dateLabel: string, e: React.MouseEvent) {
    e.stopPropagation();
    if (!window.confirm(`Delete the ${dateLabel} practice? You can get it back from Recently deleted for 30 days.`)) return;
    await deletePractice(practiceId);
    notifyPracticesDeleted([practiceId]);
    await load();
  }


  if (printIds) {
    return <PracticePrintView practiceIds={printIds} onClose={() => setPrintIds(null)} />;
  }

  if (attendanceForId) {
    return (
      <PracticeDayAttendance
        practiceId={attendanceForId}
        onClose={() => setAttendanceForId(null)}
        onSaved={() => load()}
      />
    );
  }

  if (winsForId) {
    return <PracticeWinsTool practiceId={winsForId} onClose={() => setWinsForId(null)} />;
  }

  // Templates open from the 📋 Templates list; Done comes back to it.
  if (editingTemplateId) {
    return (
      <PracticeBuilder
        key={editingTemplateId}
        practiceId={editingTemplateId}
        onClose={() => setEditingTemplateId(null)}
        onSaved={() => {}}
        onUseTemplate={beginFromTemplate}
      />
    );
  }

  // Previous / next practice in the designer: the practices this list is
  // showing (same season, same team tab), in date then start-time order.
  const practiceSequence = rows
    .filter(({ week }) => week.season_id === selectedSeasonId)
    .flatMap(({ practices }) => practices.filter(p => activeTeamId !== null && p.roster_ids.includes(activeTeamId)))
    .sort((a, b) => (a.practice_date + a.start_time).localeCompare(b.practice_date + b.start_time));
  const seqIndex = openPracticeId ? practiceSequence.findIndex(p => p.id === openPracticeId) : -1;
  const navLabel = (p: Practice) => new Date(p.practice_date + "T00:00:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const practiceNav = seqIndex >= 0 && !creatingNew ? {
    prev: seqIndex > 0 ? { id: practiceSequence[seqIndex - 1].id, label: navLabel(practiceSequence[seqIndex - 1]) } : undefined,
    next: seqIndex < practiceSequence.length - 1 ? { id: practiceSequence[seqIndex + 1].id, label: navLabel(practiceSequence[seqIndex + 1]) } : undefined,
    position: `Practice ${seqIndex + 1} of ${practiceSequence.length}`,
    // Changes save as you make them, so moving on is like Close then open.
    onGo: (id: string) => { setOpenPracticeId(id); load(); window.scrollTo({ top: 0 }); },
  } : undefined;

  if (openPracticeId || creatingNew) {
    return (
      <PracticeBuilder
        key={startTemplate?.id ?? openPracticeId ?? "new"}
        practiceId={openPracticeId ?? undefined}
        nav={practiceNav}
        startFromTemplate={creatingNew ? startTemplate : null}
        // Changes save as you make them (date, time, teams, week...), so the
        // list is reloaded on the way out to show them.
        onClose={() => { setOpenPracticeId(null); setCreatingNew(false); setStartTemplate(null); load(); }}
        onSaved={() => { load(); }}
      />
    );
  }

  // A week shows up under a team's tab only if it has at least one
  // practice that team is part of, in the currently selected season —
  // and only that team's practices render inside it, so a mixed
  // Varsity + JV practice appears (in full) under both tabs.
  const visibleRows = rows
    .filter(({ week }) => week.season_id === selectedSeasonId)
    .map(({ week, practices, attention }) => ({
      week, attention,
      practices: practices.filter(p => activeTeamId !== null && p.roster_ids.includes(activeTeamId)),
    }))
    .filter(({ practices }) => practices.length > 0);

  const btn = (kind: "primary" | "danger" | "ghost"): React.CSSProperties => ({
    padding: "8px 14px", borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: "pointer",
    fontFamily: "inherit", opacity: busyDelete ? 0.6 : 1,
    border: kind === "ghost" ? "1px solid var(--border)" : "1px solid transparent",
    background: kind === "primary" ? "var(--gold)" : kind === "danger" ? "rgba(255,107,107,0.14)" : "transparent",
    color: kind === "primary" ? "#1a1a1a" : kind === "danger" ? "var(--danger-text)" : "var(--muted)",
  });

  return (
    <div>
      {weekToDelete && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}
             onClick={() => !busyDelete && setWeekToDelete(null)}>
          <div onClick={e => e.stopPropagation()}
               style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 12, padding: 20, width: "100%", maxWidth: 420 }}>
            <div style={{ fontSize: 16, fontWeight: 700, color: "var(--text)", marginBottom: 6 }}>
              Delete “{weekToDelete.week.name}”
            </div>
            <div style={{ fontSize: 13, color: "var(--muted)", marginBottom: 16, lineHeight: 1.5 }}>
              {weekToDelete.count} practice{weekToDelete.count === 1 ? " is" : "s are"} in this week.
              {weekToDelete.others.length === 0 && " It's your only week, so there's nowhere to move them — you'd have to delete them too."}
            </div>

            {deleteStage === "choose" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {weekToDelete.others.length > 0 && (
                  <button style={btn("primary")} onClick={() => setDeleteStage("move")}>
                    Move {weekToDelete.count === 1 ? "it" : "them"} to another week
                  </button>
                )}
                <button style={btn("danger")} onClick={() => setDeleteStage("confirm")}>
                  Delete the week and {weekToDelete.count === 1 ? "its practice" : "its practices"}
                </button>
                <button style={btn("ghost")} onClick={() => setWeekToDelete(null)}>Cancel</button>
              </div>
            )}

            {deleteStage === "move" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <label style={{ fontSize: 12, color: "var(--muted)" }}>Move to</label>
                <select value={moveTargetId} onChange={e => setMoveTargetId(e.target.value)} style={inputStyle}>
                  {weekToDelete.others.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
                </select>
                <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
                  <button style={{ ...btn("primary"), flex: 1 }} disabled={busyDelete} onClick={confirmMove}>
                    {busyDelete ? "Moving…" : "Move and delete week"}
                  </button>
                  <button style={btn("ghost")} disabled={busyDelete} onClick={() => setDeleteStage("choose")}>Back</button>
                </div>
              </div>
            )}

            {deleteStage === "confirm" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ fontSize: 13, color: "var(--danger-text)", lineHeight: 1.5 }}>
                  This deletes the week and {weekToDelete.count === 1 ? "the practice" : `all ${weekToDelete.count} practices`} in it, including their plans and attendance. The practices can be brought back from Recently deleted for 30 days.
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <button style={{ ...btn("danger"), flex: 1 }} disabled={busyDelete} onClick={confirmDeleteAll}>
                    {busyDelete ? "Deleting…" : "Yes, delete everything"}
                  </button>
                  <button style={btn("ghost")} disabled={busyDelete} onClick={() => setDeleteStage("choose")}>Back</button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 14 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 20, color: "var(--title)", letterSpacing: 1 }}>Practices</div>
          <div style={{ display: "inline-flex", border: "1px solid var(--border)", borderRadius: 8, overflow: "hidden" }}>
            {(["practices", "plan"] as const).map(v => (
              <button key={v} onClick={() => { setView(v); if (v === "plan") setPlanStart(null); }}
                style={{ padding: "5px 12px", border: "none", fontFamily: "inherit", fontSize: 12, fontWeight: 700, cursor: "pointer",
                  background: view === v ? "var(--royal)" : "transparent", color: view === v ? "#fff" : "var(--muted)" }}>
                {v === "practices" ? "Practices" : "Plan"}
              </button>
            ))}
          </div>
        </div>
        <div className="pw-actions" style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
          {showTrash && <PracticeTrash rosters={[...activeRosters, ...archivedRosters]} onClose={() => setShowTrash(false)} onRestored={() => load()} />}
          {selectedForPrint.size > 0 && (
            <button onClick={() => setPrintIds(Array.from(selectedForPrint))} style={secondaryBtn}>
              🖨️ Print Selected ({selectedForPrint.size})
            </button>
          )}
          <button onClick={() => setShowTemplateList(v => !v)} style={secondaryBtn}>
            📋 Templates{templateList ? ` (${templateList.length})` : ""}
            {templateInboxCount > 0 && (
              <span title={`${templateInboxCount} sent to your team`}
                style={{ marginLeft: 6, background: "var(--royal)", color: "#fff", borderRadius: 9, padding: "0 6px", fontSize: 10.5, fontWeight: 700 }}>
                📨 {templateInboxCount}
              </span>
            )}
          </button>
          <button onClick={() => setShowTrash(true)} style={secondaryBtn} title="Practices deleted in the last 30 days">🗑 Recently deleted</button>
          <button onClick={() => setCreatingNew(true)} style={primaryBtn}>+ New practice</button>
        </div>
      </div>

      {newTemplate && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}
             onClick={() => !creatingTemplate && setNewTemplate(null)}>
          <div onClick={e => e.stopPropagation()}
               style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 12, padding: 20, width: "100%", maxWidth: 400 }}>
            <div style={{ fontSize: 16, fontWeight: 700, color: "var(--text)", marginBottom: 12 }}>New template</div>
            <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 4 }}>Template name</div>
            <input autoFocus value={newTemplate.name} placeholder="e.g. Tuesday standard"
              onChange={e => setNewTemplate({ ...newTemplate, name: e.target.value })}
              onKeyDown={e => { if (e.key === "Enter") createTemplate(); }}
              style={{ ...inputStyle, width: "100%", boxSizing: "border-box", marginBottom: 10 }} />
            <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 4 }}>Team label (optional)</div>
            <input value={newTemplate.label} placeholder="e.g. Varsity"
              onChange={e => setNewTemplate({ ...newTemplate, label: e.target.value })}
              onKeyDown={e => { if (e.key === "Enter") createTemplate(); }}
              style={{ ...inputStyle, width: "100%", boxSizing: "border-box", marginBottom: 4 }} />
            <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 14 }}>
              Just a label to help you find it. Any team's practice can use it.
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={createTemplate} disabled={creatingTemplate || !newTemplate.name.trim()}
                style={{ ...primaryBtn, flex: 1, opacity: newTemplate.name.trim() ? 1 : 0.5 }}>
                {creatingTemplate ? "Creating…" : "Create and start building"}
              </button>
              <button onClick={() => setNewTemplate(null)} disabled={creatingTemplate} style={secondaryBtn}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {showTemplateList && templateList && (
        <div style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 10, padding: 12, marginBottom: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>Practice templates</div>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <button onClick={() => setNewTemplate({ name: "", label: "" })} style={primaryBtn}>+ New template</button>
              <button onClick={() => setShowTemplateList(false)}
                style={{ background: "none", border: "none", color: "var(--muted)", fontSize: 11, cursor: "pointer", padding: 0 }}>hide</button>
            </div>
          </div>
          <div style={{ fontSize: 11.5, color: "var(--muted)", margin: "3px 0 8px" }}>
            Use one to start a practice already filled in. To save a practice you've built, open it and tap 📋 Save as template.
            Editing a template doesn't change practices already built from it.
          </div>
          <NewInSharedLibrary kinds={["template"]} onAdded={reloadTemplates} />
          <TemplateInbox onAdded={() => { reloadTemplates(); getTemplateInbox().then(l => setTemplateInboxCount(l.length)).catch(() => undefined); }} />
          {templateList.length === 0 && (
            <div style={{ fontSize: 12, color: "var(--muted)", padding: "8px 0" }}>No templates yet.</div>
          )}
          {templateList.length > 5 && (
            <input value={templateSearch} onChange={e => setTemplateSearch(e.target.value)} placeholder="Search templates…"
              style={{ ...inputStyle, width: "100%", boxSizing: "border-box", marginTop: 4, fontSize: 12, padding: "6px 9px" }} />
          )}
          {templateList
            .filter(t => !templateSearch.trim() ||
              `${t.template_name} ${t.roster_label ?? ""}`.toLowerCase().includes(templateSearch.trim().toLowerCase()))
            .map(t => (
            <div key={t.id} style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", padding: "8px 10px", border: "1px solid var(--border)", borderRadius: 8, marginTop: 6 }}>
              <div style={{ flex: 1, minWidth: 160, fontSize: 12.5, color: "var(--text)" }}>
                <strong>{t.template_name}</strong>
                <span style={{ color: "var(--muted)", fontSize: 11.5 }}>
                  {t.roster_label ? ` · ${t.roster_label}` : ""}
                  {` · ${t.blockCount} block${t.blockCount === 1 ? "" : "s"}`}
                  {t.blockCount > 0 ? `, ${t.drillCount > 0 ? `${t.drillCount} drill${t.drillCount === 1 ? "" : "s"}` : "timings only"}` : ""}
                </span>
              </div>
              <button onClick={() => beginFromTemplate({ id: t.id, name: t.template_name })} disabled={t.blockCount === 0}
                title={t.blockCount === 0 ? "Add some blocks to this template first" : "Start a new practice from this template"}
                style={{ ...primaryBtn, opacity: t.blockCount === 0 ? 0.4 : 1 }}>Use</button>
              <button onClick={() => setEditingTemplateId(t.id)} style={secondaryBtn}>✎ Edit</button>
              <button onClick={() => setSharingTemplateId(id => (id === t.id ? null : t.id))} style={secondaryBtn}
                title="Send to another team at your school, or get a code for a coach at another school">📨 Share</button>
              <AddToSharedLibrary kind="template" id={t.id} compact />
              <button title="Delete this template"
                onClick={async () => {
                  if (!window.confirm(`Delete the template “${t.template_name}”? Practices built from it are untouched.`)) return;
                  await deletePracticeTemplate(t.id);
                  reloadTemplates();
                }}
                style={{ ...secondaryBtn, color: "var(--danger-text)" }}>✕</button>
              {sharingTemplateId === t.id && (
                <TemplateSharePanel templateId={t.id} title={t.template_name} onClose={() => setSharingTemplateId(null)} />
              )}
            </div>
          ))}
        </div>
      )}

      {error && <div className="error-msg">{error}</div>}
      <input ref={importFileRef} type="file" accept="application/pdf" style={{ display: "none" }} onChange={handleImportFileChosen} />
      <button onClick={() => { setError(null); setShowImport(true); }} style={{ ...secondaryBtn, marginBottom: 14 }}>📥 Import / paste</button>
      {showImport && (
        <PracticeImportModal
          rosters={activeRosters}
          defaultRosterId={activeTeamId}
          onClose={() => setShowImport(false)}
          onChoosePdf={() => { setShowImport(false); importFileRef.current?.click(); }}
          onCreated={id => { setShowImport(false); load(); setOpenPracticeId(id); }}
        />
      )}

      {view === "practices" && activeRosters.length > 0 && (
        <div style={{ display: "flex", gap: 4, alignItems: "center", background: "var(--surface2)", borderRadius: 10, padding: 4, marginBottom: 10, border: "1px solid var(--border)" }}>
          {activeRosters.map(r => (
            <button key={r.id} onClick={() => setActiveTeamId(r.id)}
              style={{ flex: 1, padding: "8px 6px", borderRadius: 7, border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 13, fontWeight: 600, background: activeTeamId === r.id ? "var(--royal)" : "transparent", color: activeTeamId === r.id ? "#fff" : "var(--muted)", transition: "all .2s" }}>
              {r.name}
            </button>
          ))}
          {archivedRosters.length > 0 && (
            <button onClick={() => setShowArchiveRow(s => !s)} title="Archived teams"
              style={{ flexShrink: 0, padding: "8px 8px", borderRadius: 7, border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 12, background: "transparent", color: "var(--muted)", display: "flex", alignItems: "center", gap: 3 }}>
              🗄️ {archivedRosters.length}
            </button>
          )}
        </div>
      )}

      {showArchiveRow && archivedRosters.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: 10 }}>
          {archivedRosters.map(r => (
            <button key={r.id} onClick={() => { setActiveTeamId(r.id); setShowArchiveRow(false); }}
              style={{ textAlign: "left", padding: "7px 10px", border: "1px dashed var(--border)", borderRadius: 8, background: "transparent", color: "var(--muted)", fontFamily: "inherit", fontSize: 12, cursor: "pointer" }}>
              🗄️ {r.name} (archived) — view past practices
            </button>
          ))}
        </div>
      )}

      {seasons.length > 0 && (
        <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 14 }}>
          <select value={selectedSeasonId ?? ""} onChange={e => setSelectedSeasonId(e.target.value)}
            style={{ flex: 1, background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px", color: "var(--text)", fontSize: 13, fontFamily: "inherit", outline: "none" }}>
            {seasons.map(s => <option key={s.id} value={s.id}>{s.name} season{s.is_current ? " (current)" : ""}</option>)}
          </select>
          {/* Starting a season now happens in Settings, or by flipping to
              offseason — this picker is for looking at one. */}
        </div>
      )}

      {/* Under the season picker: it's a season-level question and this is
          the only season-level surface. Collapsed by default — you look at
          it monthly, not every time you open the page. */}
      {/* Hidden when the pool is empty, which is most of the year — a
          permanent row reading "0 names" teaches you to stop looking at
          this part of the page. */}
      {!loading && poolCounts.active + poolCounts.cut > 0 && (
        <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 12, padding: "11px 13px", marginBottom: 10, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <span style={{ flex: 1, minWidth: 200 }}>
            <span style={{ fontSize: 12.5, color: "var(--text)" }}>Tryout pool</span>
            <span style={{ fontSize: 11, color: "var(--muted)" }}>
              {" · "}{poolCounts.active} name{poolCounts.active === 1 ? "" : "s"}
              {poolCounts.cut > 0 && `, ${poolCounts.cut} cut`}
            </span>
          </span>
          <button onClick={() => setShowPool(true)}
            style={{ fontSize: 11, color: "var(--muted)", border: "1px solid var(--border)", borderRadius: 6, padding: "5px 11px", background: "transparent", cursor: "pointer", fontFamily: "inherit" }}>
            Open pool
          </button>
          <button onClick={handleClearPool}
            style={{ fontSize: 11, color: "var(--danger-text)", border: "1px solid rgba(255,107,107,0.3)", borderRadius: 6, padding: "5px 11px", background: "transparent", cursor: "pointer", fontFamily: "inherit" }}>
            Clear pool
          </button>
        </div>
      )}

      {showPool && (
        <TryoutPoolManager
          seasonId={selectedSeasonId}
          rosters={activeRosters}
          onClose={() => setShowPool(false)}
          onChanged={refreshPoolCounts}
        />
      )}

      {view === "plan" ? (
        <PracticePlanView
          rosters={activeRosters}
          teamId={activeTeamId}
          seasonId={selectedSeasonId}
          practices={rows.flatMap(r => r.practices)}
          startDate={planStart}
          onOpenPractice={id => {
            const p = rows.flatMap(r => r.practices).find(x => x.id === id);
            if (p) setPlanStart(p.practice_date);
            setOpenPracticeId(id);
          }}
        />
      ) : (<>
      {!loading && <PracticeTimePanel seasons={seasons} selectedSeasonId={selectedSeasonId} rosters={activeRosters} />}

      {loading ? (
        <div style={{ color: "var(--muted)", fontSize: 13, padding: "20px 0" }}>Loading…</div>
      ) : visibleRows.length === 0 ? (
        <div style={{ color: "var(--muted)", fontSize: 13, padding: "20px 0" }}>No practices for this team in this season yet.</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {visibleRows.map(({ week, practices, attention }) => {
            const open = openWeekId === week.id;
            const totalFlags = Object.values(attention).reduce((a, b) => a + b, 0);
            return (
              <div key={week.id} style={{ border: "1px solid var(--border)", borderRadius: 12, overflow: "hidden" }}>
                <div onClick={() => setOpenWeekId(open ? null : week.id)}
                  style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "12px 16px", cursor: "pointer", background: open ? "rgba(26,63,168,0.06)" : "var(--surface2)", userSelect: "none" }}>
                  {/* Name, then its badges; on a phone the badges drop under the name. */}
                  <div style={{ display: "flex", alignItems: "center", gap: "4px 10px", flex: 1, minWidth: 0, flexWrap: "wrap" }}>
                    {editingWeekId === week.id ? (
                      <input
                        autoFocus
                        value={editingWeekName}
                        onClick={e => e.stopPropagation()}
                        onChange={e => setEditingWeekName(e.target.value)}
                        onKeyDown={e => { if (e.key === "Enter") saveWeekRename(); if (e.key === "Escape") setEditingWeekId(null); }}
                        style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 6, padding: "4px 8px", color: "var(--text)", fontSize: 14, fontWeight: 700, fontFamily: "inherit" }}
                      />
                    ) : (
                      <div style={{ fontWeight: 700, fontSize: 14, color: "var(--text)" }}>{week.name}</div>
                    )}
                    {(() => {
                      // Amber rather than gold, so it reads as a different
                      // thing from the group warning sitting beside it.
                      const waiting = practices.filter(needsAttendance).length;
                      return waiting > 0 ? (
                        <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 7px", borderRadius: 5, background: "rgba(232,163,61,0.14)", color: "var(--amber-text)", whiteSpace: "nowrap" }}>
                          {waiting} need attendance
                        </span>
                      ) : null;
                    })()}
                    {totalFlags > 0 && (
                      <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 7px", borderRadius: 5, background: "rgba(240,192,64,0.15)", color: "var(--gold-text)" }}>
                        ⚠ {totalFlags} group{totalFlags === 1 ? "" : "s"} need attention
                      </span>
                    )}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
                    <span style={{ fontSize: 11, color: "var(--muted)", whiteSpace: "nowrap" }}>{practices.length} practice{practices.length === 1 ? "" : "s"}</span>
                    {editingWeekId === week.id ? (
                      <>
                        <button onClick={e => { e.stopPropagation(); saveWeekRename(); }} style={iconBtn} title="Save">✔️</button>
                        <button onClick={e => { e.stopPropagation(); setEditingWeekId(null); }} style={iconBtn} title="Cancel">✕</button>
                      </>
                    ) : (
                      <>
                        {practices.length > 0 && (
                          <button onClick={e => { e.stopPropagation(); setPlanStart(practices.map(p => p.practice_date).sort()[0]); setView("plan"); }}
                            title="Plan this week" style={{ ...iconBtn, fontSize: 11, fontWeight: 700, padding: "4px 8px", whiteSpace: "nowrap", color: "var(--text)" }}>📝 Plan</button>
                        )}
                        <button onClick={e => startEditWeek(week, e)} style={iconBtn} title="Rename week">✎</button>
                        <button onClick={e => handleDeleteWeek(week, rows.find(r => r.week.id === week.id)?.practices.length ?? practices.length, e)} style={iconBtn} title="Delete week">🗑️</button>
                      </>
                    )}
                    <span style={{ fontSize: 14, color: "var(--muted)" }}>{open ? "▲" : "▼"}</span>
                  </div>
                </div>
                {open && (
                  <div style={{ borderTop: "1px solid var(--border)", padding: "10px 12px", display: "flex", flexDirection: "column", gap: 6 }}>
                    {practices.map(p => {
                      const flags = attention[p.id] ?? 0;
                      return (
                        // Date and status on top; the buttons sit beside them on
                        // a wide screen and wrap to their own line on a phone.
                        <div key={p.id} onClick={() => setOpenPracticeId(p.id)}
                          style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "8px 10px", padding: "10px 12px", background: "var(--surface2)", borderRadius: 8, cursor: "pointer", border: "1px solid var(--border)" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 10, flex: "1 1 220px", minWidth: 0 }}>
                            <input type="checkbox" checked={selectedForPrint.has(p.id)}
                              onClick={e => e.stopPropagation()}
                              onChange={() => toggleSelectForPrint(p.id)} />
                            {/* Team times go under the date, not beside it, so a phone row doesn't squeeze. */}
                            <div style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                              <div style={{ fontSize: 13, fontWeight: 600, whiteSpace: "nowrap" }}>{formatDate(p.practice_date)} @ {time12(p.start_time)}</div>
                              {/* One line per team, Varsity on top, then JV, then Freshman. */}
                              {teamTimesLines(p, activeRosters).map(line => (
                                <span key={line} style={{ fontSize: 11, color: "var(--muted)", marginTop: 1, whiteSpace: "nowrap" }}>{line}</span>
                              ))}
                            </div>
                            <span style={{
                              fontSize: 10, fontWeight: 700, padding: "2px 7px", borderRadius: 5, whiteSpace: "nowrap",
                              background: p.status === "published" ? "rgba(40,180,80,0.15)" : "rgba(240,192,64,0.12)",
                              color: p.status === "published" ? "var(--success-text)" : "var(--gold-text)",
                            }}>{p.status === "published" ? "Published" : "Draft"}</span>
                            {flags > 0 && (
                              <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 6px", borderRadius: 5, background: "rgba(240,192,64,0.15)", color: "var(--gold-text)", whiteSpace: "nowrap" }}>⚠ {flags}</span>
                            )}
                            {(toPlan[p.id] ?? 0) > 0 && (
                              <span title="Plan items for this day not covered yet" style={{ fontSize: 10, fontWeight: 700, padding: "2px 6px", borderRadius: 5, background: "rgba(232,163,61,0.12)", color: "var(--amber-text)", whiteSpace: "nowrap" }}>📝 {toPlan[p.id]} to plan</span>
                            )}
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <button
                              onClick={e => { e.stopPropagation(); if (p.status === "published") setAttendanceForId(p.id); }}
                              disabled={p.status !== "published"}
                              title={p.status !== "published" ? "Publish this practice to take attendance" : p.attendance_taken_at ? "View or edit attendance" : "Take attendance"}
                              style={{
                                fontSize: 11, fontWeight: 700, padding: "5px 10px", borderRadius: 6, border: "none", fontFamily: "inherit", whiteSpace: "nowrap",
                                cursor: p.status === "published" ? "pointer" : "not-allowed",
                                opacity: p.status === "published" ? 1 : 0.35,
                                background: needsAttendance(p) ? "rgba(232,163,61,0.14)" : p.status === "published" ? "var(--royal)" : "var(--surface)",
                                color: needsAttendance(p) ? "var(--amber-text)" : p.status === "published" ? "#fff" : "var(--muted)",
                                boxShadow: needsAttendance(p) ? "inset 0 0 0 1px rgba(232,163,61,0.45)" : undefined,
                              }}>
                              {p.attendance_taken_at
                                ? `✔ ${new Date(p.attendance_taken_at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`
                                : needsAttendance(p) ? "Take attendance" : "Attendance"}
                            </button>
                            <button
                              onClick={e => { e.stopPropagation(); if (p.status === "published") setWinsForId(p.id); }}
                              disabled={p.status !== "published"}
                              title={p.status !== "published" ? "Publish this practice to log wins" : "Log practice wins"}
                              style={{
                                fontSize: 11, fontWeight: 700, padding: "5px 10px", borderRadius: 6, border: "1px solid var(--border)", fontFamily: "inherit", whiteSpace: "nowrap",
                                cursor: p.status === "published" ? "pointer" : "not-allowed",
                                opacity: p.status === "published" ? 1 : 0.35,
                                background: "var(--surface2)",
                                color: "var(--text)",
                              }}>
                              🏆 Wins
                            </button>
                            <button onClick={e => { e.stopPropagation(); setPrintIds([p.id]); }} style={iconBtn} title="Print this practice" aria-label="Print this practice">🖨️</button>
                            <button
                              onClick={e => { e.stopPropagation(); handleExportPractice(p.id); }}
                              title="Export (re-importable)" aria-label="Export this practice"
                              style={iconBtn}>
                              💾
                            </button>
                            <button onClick={e => handleDeletePractice(p.id, formatDate(p.practice_date), e)} style={iconBtn} title="Delete this practice" aria-label="Delete this practice">🗑️</button>
                          </div>
                        </div>
                      );
                    })}
                    {practices.length === 0 && <div style={{ fontSize: 12, color: "var(--muted)", padding: "8px 0" }}>No practices in this week yet.</div>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      </>)}
    </div>
  );
}

const primaryBtn: React.CSSProperties = {
  background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "8px 16px",
  fontSize: 12, fontWeight: 600, fontFamily: "inherit", cursor: "pointer",
};
const secondaryBtn: React.CSSProperties = {
  background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 8,
  padding: "8px 16px", fontSize: 12, fontWeight: 600, fontFamily: "inherit", cursor: "pointer",
};
const iconBtn: React.CSSProperties = {
  background: "none", border: "none", fontSize: 14, cursor: "pointer", padding: "2px 4px",
};
