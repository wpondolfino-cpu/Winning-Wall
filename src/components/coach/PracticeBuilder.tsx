// src/components/coach/PracticeBuilder.tsx
// The core practice schedule builder. Time ranges are never stored —
// always computed from practice.start_time + the running duration sum
// of blocks in order, so reordering/editing always stays in sync.
//
// A block defaults to one "combined" segment (applies to every roster
// in the practice at once). Coach can "split by team" to turn it into
// one segment per roster instead (e.g. Varsity runs shell, JV shoots).
// Any segment can hold multiple simultaneous drills (stations) — their
// durations auto-split evenly across the block's time when added.

import { useState, useEffect, useCallback, useRef } from "react";
import { useHelpTopic } from "../../lib/help";
import { supabase } from "../../lib/supabase";
import { Roster, PracticeWeek, Practice, PracticeBlock, BlockSegment, SegmentDrill, AttendanceOverride, SavedGrouping, getRosters, getPracticeWeeks, createPracticeWeek, suggestNextWeekName, getPractice, createPractice, updatePractice, setPracticeStatus, deletePractice, notifyPracticesDeleted, practiceTeamOf, clock12, type TeamTimes, duplicatePractice, getPracticeBlocks, getPracticeTemplates, PracticeTemplate, createBlock, updateBlock, deleteBlock, reorderBlocks, getSegments, createSegment, deleteSegment, getSegmentDrills, createSegmentDrill, updateSegmentDrill, deleteSegmentDrill, autoSplitSegmentDrillDurations, reorderSegmentDrills, getAttendanceOverrides, setAttendanceOverride, clearAttendanceOverride, setAbsenceExcused, computeEffectiveAttendees, computeBlockTimes, totalDurationMinutes, formatDuration, columnTotals, getSavedGroupings, getAssignableCoaches, CoachLite, getGroupCountsForDrills, TryoutPlayer, getTryoutPlayers, getTryoutAbsent, setTryoutAbsent, getCurrentSeason, setGroupsConfirmed, markAttendanceTaken, savePracticeAsTemplate, applyTemplateToPractice, deletePracticeTemplate, renamePracticeTemplate, updatePracticeDrill, createPracticeDrillCategory, getSegmentDrillGroups, updateGroupPlaceAndCoaches, getPracticeDrillCategories, PracticeDrillCategory, getPlaysForLinking, getPracticeDrillTags, isSequence, sequenceTimes, setSegmentRunMode, copyDrillGroups } from "../../lib/practicePlanner";
import VideoField from "../shared/VideoField";
import TagChipPicker from "./TagChipPicker";
import { gradeFromGradYear } from "../../lib/teamDesigner";
import GroupingEditor from "./GroupingEditor";
import { restorePractice, sameSnapshot, snapshotPractice, type PracticeSnapshot } from "../../lib/practiceUndo";
import StationsEditor from "./StationsEditor";
import CopyDrillPicker from "./CopyDrillPicker";
import SaveTemplateModal from "./SaveTemplateModal";
import TryoutPoolManager from "./TryoutPoolManager";
import PracticeDrillLibrary from "./PracticeDrillLibrary";
import DrillDetailCard from "./DrillDetailCard";
import { getDrillDiagrams, type Play } from "../../lib/plays";
import PracticeTodayPlan from "./PracticeTodayPlan";
import PracticePrintView from "./PracticePrintView";
import PracticeWinsTool from "./PracticeWinsTool";
import { findMissingGroups, practiceTeamFor, rosterBelow, type MissingGroup } from "../../lib/practicePlanner";
import PracticeCoverList from "../quizzes/PracticeCoverList";
import NotesBox from "./NotesBox";
import CoachNotesBox from "./CoachNotesBox";
import type { PracticeDrillLibraryDrill } from "../../lib/practicePlanner";

interface PlayerLite { id: string; name: string; home_roster_id: string | null; extra_roster_ids?: string[] | null; grade?: number | null; }

interface Props {
  practiceId?: string;   // omit to create a new practice
  onClose: () => void;
  onSaved: () => void;   // let the parent (weeks list) refresh
  /** New practice only: copy this template's blocks in when it's created. */
  startFromTemplate?: { id: string; name: string } | null;
  /** Template editor only: "Use for a new practice". */
  onUseTemplate?: (template: { id: string; name: string }) => void;
  /** Previous / next practice (coaches' practice list). A missing side means there's nothing that way. */
  nav?: {
    prev?: { id: string; label: string };
    next?: { id: string; label: string };
    position: string;
    onGo: (id: string) => void;
  };
}

/** Today as yyyy-mm-dd on this device (practice dates are local dates). */
function localToday(): string {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
}

export default function PracticeBuilder({ practiceId, onClose, onSaved, startFromTemplate, onUseTemplate, nav }: Props) {
  // While this screen is open, the header ? opens its help.
  useHelpTopic("practicebuilder");
  const [practice, setPractice]   = useState<Practice | null>(null);
  const [rosters, setRosters]     = useState<Roster[]>([]);
  const [weeks, setWeeks]         = useState<PracticeWeek[]>([]);
  const [players, setPlayers]     = useState<PlayerLite[]>([]);
  const [overrides, setOverrides] = useState<AttendanceOverride[]>([]);
  const [blocks, setBlocks]       = useState<PracticeBlock[]>([]);
  // Blocks whose station groups (rotation groups) have been made -- what
  // the tick on "Station Groups" means.
  const [blocksWithStationGroups, setBlocksWithStationGroups] = useState<Set<string>>(new Set());
  // Who's in each block's rotation groups, to flag one holding an absent player.
  const [rotMembersByBlock, setRotMembersByBlock] = useState<Record<string, string[][]>>({});
  async function loadStationGroupFlags(blockIds: string[]) {
    if (!blockIds.length) { setBlocksWithStationGroups(new Set()); setRotMembersByBlock({}); return; }
    const { data } = await supabase.from("block_rotation_groups").select("block_id, group_index, member_ids").in("block_id", blockIds).order("group_index");
    const rows = (data ?? []) as { block_id: string; member_ids: string[] | null }[];
    setBlocksWithStationGroups(new Set(rows.map(r => r.block_id)));
    const byBlock: Record<string, string[][]> = {};
    rows.forEach(r => { (byBlock[r.block_id] ??= []).push(r.member_ids ?? []); });
    setRotMembersByBlock(byBlock);
  }
  const [segByBlock, setSegByBlock]     = useState<Record<string, BlockSegment[]>>({});
  const [drillsBySeg, setDrillsBySeg]   = useState<Record<string, SegmentDrill[]>>({});
  const [loading, setLoading]     = useState(true);
  const [saving, setSaving]       = useState(false);
  const [showAttendance, setShowAttendance] = useState(false);
  // 🏆 Wins, opened from here like attendance.
  const [showWins, setShowWins] = useState(false);
  // Publish with groups still to make: the list, while the popup is open.
  const [publishAsk, setPublishAsk] = useState<MissingGroup[] | null>(null);
  const [completing, setCompleting] = useState(false);
  // Per-team start / end on a combined practice (SQL 231).
  const [teamTimes, setTeamTimes] = useState<TeamTimes>({});
  function setTeamTime(rosterId: string, which: "start" | "end", value: string) {
    const cur = { ...(teamTimes[rosterId] ?? {}) };
    if (value) cur[which] = value; else delete cur[which];
    const next: TeamTimes = { ...teamTimes };
    if (cur.start || cur.end) next[rosterId] = cur; else delete next[rosterId];
    setTeamTimes(next);
    autosaveMeta({ team_times: next });
  }
  const [showNewWeek, setShowNewWeek] = useState(false);
  const [newWeekName, setNewWeekName] = useState("");
  const [dragBlockId, setDragBlockId] = useState<string | null>(null);
  const [groupingTarget, setGroupingTarget] = useState<{ drill: SegmentDrill; segment: BlockSegment } | null>(null);
  const [stationsTarget, setStationsTarget] = useState<{ segment: BlockSegment; drills: SegmentDrill[]; block: PracticeBlock } | null>(null);
  const [copyTarget, setCopyTarget] = useState<{ segment: BlockSegment; block: PracticeBlock; orderIndex: number } | null>(null);
  const [showSaveTemplate, setShowSaveTemplate] = useState(false);
  // 📋 Template menu: fill this practice from a template, or save it as one.
  const [tplMenu, setTplMenu] = useState(false);
  const [tplList, setTplList] = useState<PracticeTemplate[] | null>(null);
  const [tplAsk, setTplAsk] = useState<PracticeTemplate | null>(null);   // asking "add after / replace"
  const [tplBusy, setTplBusy] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);
  // Templates all live under 📋 Templates on the Practices page now. A new
  // practice started from there carries the template it should copy in
  // when it's created; "Don't use it" clears it.
  const [pendingTemplate, setPendingTemplate] = useState(startFromTemplate ?? null);

  async function handleSaveAsTemplate(name: string, label: string, withDrills: boolean) {
    if (!practice) return;
    setSavingTemplate(true);
    const { error } = await savePracticeAsTemplate(practice.id, name, label, withDrills);
    setSavingTemplate(false);
    if (error) { alert("Couldn't save the template: " + error); return; }
    setShowSaveTemplate(false);
    alert(`Saved “${name.trim()}”. Find it under 📋 Templates on the Practices page.`);
  }

  // A template is a practice row with is_template set, so it opens here
  // like any practice. In that mode the date, teams, week, publishing and
  // attendance are hidden -- they belong to a practice, and applying a
  // template only ever copies its blocks.
  const isTemplate = Boolean((practice as any)?.is_template);
  const [tplName, setTplName] = useState("");
  const [tplLabel, setTplLabel] = useState("");
  async function saveTemplateMeta(name: string, label: string) {
    if (!practice) return;
    const { error } = await renamePracticeTemplate(practice.id, name.trim() || "Untitled template", label);
    if (error) alert("Couldn't save: " + error);
    else onSaved();
  }

  const [savedGroupingsCache, setSavedGroupingsCache] = useState<Record<string, SavedGrouping[]>>({});
  const [tryoutPool, setTryoutPool] = useState<TryoutPlayer[]>([]);
  const [showTryoutPool, setShowTryoutPool] = useState(false);
  // Tryout pool kids marked out of this practice (SQL 224). Everyone else in the pool is here.
  const [tryoutAbsent, setTryoutAbsentIds] = useState<Set<string>>(new Set());
  const [tryoutSeasonId, setTryoutSeasonId] = useState<string | null>(null);
  // Held locally because on the New Practice screen there's no practice row
  // to update yet -- the flag has to survive until "Create practice" runs.
  const [tryoutDraft, setTryoutDraft] = useState(false);
  const [drillPickerTarget, setDrillPickerTarget] = useState<{ segment: BlockSegment; block: PracticeBlock; replacing?: SegmentDrill } | null>(null);
  const [showPrint, setShowPrint] = useState(false);
  const [drillsById, setDrillsById] = useState<Record<string, PracticeDrillLibraryDrill>>({});
  const [editingDrillDetails, setEditingDrillDetails] = useState<{ drill: SegmentDrill; block: PracticeBlock } | null>(null);
  // Tapping a drill's name opens its card -- the same one as the Drill Library.
  const [cardFor, setCardFor] = useState<{ drill: SegmentDrill; block: PracticeBlock } | null>(null);
  const [cardDiagram, setCardDiagram] = useState<Play | null>(null);
  const [coachPickerTarget, setCoachPickerTarget] = useState<{ drill: SegmentDrill; block: PracticeBlock } | null>(null);
  const [coachSelection, setCoachSelection] = useState<Set<string>>(new Set());
  const [detailsLabel, setDetailsLabel] = useState("");
  // The drill's own details (the Drill Library fields), editable from here.
  // Saved to the drill itself, so they change it everywhere it's used.
  interface DrillDetailsForm { title: string; description: string; video_url: string; category_name: string; tags: string; linked_play_id: string; is_competitive: boolean }
  const [drillForm, setDrillForm] = useState<DrillDetailsForm | null>(null);
  const [drillFormOrig, setDrillFormOrig] = useState<DrillDetailsForm | null>(null);
  const [drillCategories, setDrillCategories] = useState<PracticeDrillCategory[]>([]);
  const [linkPlays, setLinkPlays] = useState<{ id: string; title: string }[]>([]);
  const [allDrillTags, setAllDrillTags] = useState<string[]>([]);
  const [coaches, setCoaches] = useState<CoachLite[]>([]);
  const [blockDurationDrafts, setBlockDurationDrafts] = useState<Record<string, string>>({});
  const [drillDurationDrafts, setDrillDurationDrafts] = useState<Record<string, string>>({});
  const [notesDrafts, setNotesDrafts] = useState<Record<string, string>>({});
  // "+ Outline": which segment is typing one, and the words so far.
  const [outlineTarget, setOutlineTarget] = useState<string | null>(null);
  const [outlineText, setOutlineText] = useState("");
  const [groupCounts, setGroupCounts] = useState<Record<string, number>>({});
  // Each drill's groups' coaches, for the Coach column ("Houle (A)").
  const [groupCoachesByDrill, setGroupCoachesByDrill] = useState<Record<string, { label: string; coach_ids: string[] }[]>>({});
  // Each drill's groups and who's in them, to flag groups holding someone absent.
  const [groupMembersByDrill, setGroupMembersByDrill] = useState<Record<string, string[][]>>({});
  async function loadGroupCoaches(drillIds: string[]) {
    if (!drillIds.length) return;
    const { data, error } = await supabase.from("segment_drill_groups")
      .select("id, segment_drill_id, group_label, order_index, coach_ids").in("segment_drill_id", drillIds).order("order_index");
    if (error) return;                                   // before 208 is run: nothing to show
    const next: Record<string, { label: string; coach_ids: string[] }[]> = Object.fromEntries(drillIds.map(id => [id, []]));
    ((data ?? []) as any[]).forEach(g => next[g.segment_drill_id]?.push({ label: g.group_label ?? "Group", coach_ids: g.coach_ids ?? [] }));
    setGroupCoachesByDrill(prev => ({ ...prev, ...next }));
    // Members, in a request or two however many groups there are.
    const groups = (data ?? []) as any[];
    const ids = groups.map(g => g.id);
    const members: any[] = [];
    for (let i = 0; i < ids.length; i += 150) {
      const { data: ms } = await supabase.from("segment_drill_group_members").select("group_id, player_id, tryout_player_id").in("group_id", ids.slice(i, i + 150));
      members.push(...((ms ?? []) as any[]));
    }
    const byGroup = new Map<string, string[]>();
    members.forEach(m => { const pid = m.player_id ?? m.tryout_player_id; if (pid) byGroup.set(m.group_id, [...(byGroup.get(m.group_id) ?? []), pid]); });
    const nextMembers: Record<string, string[][]> = Object.fromEntries(drillIds.map(id => [id, []]));
    groups.forEach(g => nextMembers[g.segment_drill_id]?.push(byGroup.get(g.id) ?? []));
    setGroupMembersByDrill(prev => ({ ...prev, ...nextMembers }));
  }
  // The Coach window's group rows, when the drill has groups.
  const [coachGroups, setCoachGroups] = useState<{ id: string; label: string; location: string; coach_ids: string[]; size: number; orig: string }[] | null>(null);

  function hexToRgba(hex: string, alpha: number): string {
    const clean = hex.replace("#", "");
    const bigint = parseInt(clean.length === 3 ? clean.split("").map(c => c + c).join("") : clean, 16);
    const r = (bigint >> 16) & 255, g = (bigint >> 8) & 255, b = bigint & 255;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  // Local, editable copies of date/time/roster before saving.
  const [date, setDate]         = useState("");
  const [startTime, setStartTime] = useState("14:00");
  const [expectedEnd, setExpectedEnd] = useState("");
  const [rosterIds, setRosterIds] = useState<string[]>([]);
  const [weekId, setWeekId]       = useState<string | null>(null);

  async function cacheDrillTitles(allDrills: SegmentDrill[]) {
    const ids = Array.from(new Set(allDrills.map(d => d.drill_id).filter((id): id is string => !!id)));
    const missing = ids.filter(id => !drillsById[id]);
    if (missing.length === 0) return;
    const { data } = await supabase.from("practice_drills_library").select("*").in("id", missing);
    if (data) setDrillsById(prev => ({ ...prev, ...Object.fromEntries(data.map((d: any) => [d.id, d])) }));
  }

  async function refreshGroupCounts(allDrills: SegmentDrill[]) {
    const counts = await getGroupCountsForDrills(allDrills.map(d => d.id));
    setGroupCounts(prev => ({ ...prev, ...counts }));
    void loadGroupCoaches(allDrills.map(d => d.id));
  }

  // Patches one drill's fields in local state directly — used after a
  // save we already know succeeded, so there's no need to re-fetch the
  // whole block from the server just to reflect a single field change.
  function patchLocalDrill(segmentId: string, drillId: string, patch: Partial<SegmentDrill>) {
    setDrillsBySeg(prev => ({
      ...prev,
      [segmentId]: (prev[segmentId] ?? []).map(d => d.id === drillId ? { ...d, ...patch } : d),
    }));
  }

  /**
   * Re-read a practice's blocks, segments and drills.
   *
   * Takes the id rather than reading the prop: a practice created in this
   * session lives in state with practiceId still null, and anything that
   * relied on the prop silently refreshed nothing — which is why applying
   * a template appeared to do nothing at all while the copy had in fact
   * happened.
   */
  const reloadStructure = useCallback(async (id: string) => {
    const bl = await getPracticeBlocks(id);
    setBlocks(bl);
    void loadStationGroupFlags(bl.map(b => b.id));
    const segEntries = await Promise.all(bl.map(async b => [b.id, await getSegments(b.id)] as const));
    const segMap = Object.fromEntries(segEntries);
    setSegByBlock(segMap);
    const allSegs = Object.values(segMap).flat() as BlockSegment[];
    const drillEntries = await Promise.all(allSegs.map(async s => [s.id, await getSegmentDrills(s.id)] as const));
    setDrillsBySeg(Object.fromEntries(drillEntries));
    const allDrills = drillEntries.flatMap(([, ds]) => ds);
    await cacheDrillTitles(allDrills);
    await refreshGroupCounts(allDrills);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    const [r, w, c] = await Promise.all([getRosters(), getPracticeWeeks(), getAssignableCoaches()]);
    setRosters(r); setWeeks(w); setCoaches(c);
    // Preselect the most recent week on a NEW practice. createPractice
    // already falls back to this server-side, but leaving the dropdown
    // showing "No week" made the safe default look like the risky one.
    if (!practiceId && w.length > 0) setWeekId(prev => prev ?? w[0].id);

    // Grade comes from the grad year, for splitting groups by grade.
    const { data: p } = await supabase.from("profiles").select("id,name,home_roster_id,extra_roster_ids,graduation_year").eq("role", "player");
    setPlayers(((p ?? []) as any[]).map(x => ({ id: x.id, name: x.name, home_roster_id: x.home_roster_id, extra_roster_ids: x.extra_roster_ids ?? [], grade: gradeFromGradYear(x.graduation_year ?? null) })));

    if (practiceId) {
      const pr = await getPractice(practiceId);
      if (pr) {
        setPractice(pr);
        setTryoutDraft(Boolean((pr as any)?.is_tryout));
        setTplName((pr as any).template_name ?? ""); setTplLabel((pr as any).roster_label ?? "");
        // Templates are saved with a 00:00 placeholder start; show a normal
        // afternoon start so the block clock times read sensibly.
        const st = pr.start_time.slice(0, 5);
        setTeamTimes(pr.team_times ?? {});
        setDate(pr.practice_date); setStartTime((pr as any).is_template && st === "00:00" ? "14:30" : st); setExpectedEnd(pr.expected_end_time?.slice(0, 5) ?? "");
        setRosterIds(pr.roster_ids); setWeekId(pr.week_id);
        const ov = await getAttendanceOverrides(pr.id);
        setOverrides(ov);
        await reloadStructure(pr.id);
      }
    } else {
      setDate(new Date().toISOString().slice(0, 10));
      const suggested = suggestNextWeekName(w);
      setNewWeekName(suggested);
    }
    setLoading(false);
  }, [practiceId]);

  useEffect(() => { load(); }, [load]);

  /** Stations or one after another, for a team section with 2+ drills (SQL 232). */
  async function setRunMode(seg: BlockSegment, mode: "stations" | "sequence") {
    if ((seg.run_mode ?? "stations") === mode) return;
    setSegByBlock(prev => ({ ...prev, [seg.block_id]: (prev[seg.block_id] ?? []).map(x => x.id === seg.id ? { ...x, run_mode: mode } : x) }));
    const { error } = await setSegmentRunMode(seg.id, mode);
    if (error) {
      alert(/run_mode/.test(error) ? "Run SQL 232 first, then try again." : "Couldn't switch: " + error);
      setSegByBlock(prev => ({ ...prev, [seg.block_id]: (prev[seg.block_id] ?? []).map(x => x.id === seg.id ? { ...x, run_mode: seg.run_mode } : x) }));
      return;
    }
    noteChange(mode === "sequence" ? "One after another" : "Stations");
  }

  /** "Same as Blob off" on a drill row: the drill before's groups and teams. */
  async function handleSameAs(from: SegmentDrill, to: SegmentDrill, blockId: string) {
    const { error } = await copyDrillGroups(from.id, to.id);
    if (error) { alert("Couldn't copy the groups: " + error); return; }
    const counts = await getGroupCountsForDrills([to.id]);
    setGroupCounts(prev => ({ ...prev, [to.id]: counts[to.id] ?? 0 }));
    await refreshBlock(blockId);
    void loadGroupCoaches([to.id]);
    noteChange("Groups");
  }

  async function refreshBlock(blockId: string) {
    const segs = await getSegments(blockId);
    setSegByBlock(prev => ({ ...prev, [blockId]: segs }));
    const drillEntries = await Promise.all(segs.map(async s => [s.id, await getSegmentDrills(s.id)] as const));
    setDrillsBySeg(prev => ({ ...prev, ...Object.fromEntries(drillEntries) }));
    const allDrills = drillEntries.flatMap(([, ds]) => ds);
    await cacheDrillTitles(allDrills);
    await refreshGroupCounts(allDrills);
  }

  // ── Save practice metadata (create or update) ───────────────

  async function ensurePracticeSaved(): Promise<string | null> {
    if (practice && (practice as any).is_template) return practice.id;
    if (practice) {
      await updatePractice(practice.id, { practice_date: date, start_time: startTime, roster_ids: rosterIds, week_id: weekId });
      return practice.id;
    }
    if (!date || rosterIds.length === 0) { alert("Pick a date and at least one roster first."); return null; }
    let finalWeekId = weekId;
    if (showNewWeek && newWeekName.trim()) {
      // Anchor the new week to the practice you're creating it for, so it
      // gets a real Sunday-Saturday range. Without one it's invisible to
      // week_for_date and a duplicate date-named week appears beside it.
      const { id } = await createPracticeWeek(newWeekName, date || undefined);
      finalWeekId = id;
    }
    const { id, error } = await createPractice({ practice_date: date, start_time: startTime, expected_end_time: expectedEnd || null, roster_ids: rosterIds, week_id: finalWeekId, is_tryout: tryoutDraft });
    if (error || !id) { alert("Couldn't create practice: " + error); return null; }
    if (pendingTemplate) {
      const { error: tplErr } = await applyTemplateToPractice(pendingTemplate.id, id);
      if (tplErr) alert("The practice was created, but copying the template failed: " + tplErr);
      setPendingTemplate(null);
    }
    const pr = await getPractice(id);
    setPractice(pr); setWeekId(finalWeekId);
    await reloadStructure(id);
    return id;
  }

  async function handleSaveMeta() {
    setSaving(true);
    const id = await ensurePracticeSaved();
    setSaving(false);
    if (id) onSaved();
  }

  // Autosaves a single metadata field the instant it changes, once the
  // practice already exists — matches how every other edit in this
  // builder behaves, so there's nothing left that only saves on a
  // manual button click.
  async function autosaveMeta(patch: Partial<Pick<Practice, "practice_date" | "start_time" | "expected_end_time" | "roster_ids" | "week_id" | "team_times">>) {
    if (!practice) return; // brand-new practice — needs "Create practice" first
    const { error } = await updatePractice(practice.id, patch);
    if (error) alert("Couldn't save: " + error);
  }

  async function handlePublish(force = false) {
    // Groups still to make: say so first. Publishing goes ahead either way --
    // groups often get made after the plan is out.
    if (!force && missingGroups.length > 0) { setPublishAsk(missingGroups); return; }
    setPublishAsk(null);
    const id = await ensurePracticeSaved();
    if (!id) return;
    await setPracticeStatus(id, "published");
    await load(); onSaved();
  }

  /** "Make groups": close the popup and take you to the first one. */
  function goToMissing(m: MissingGroup | undefined) {
    setPublishAsk(null);
    if (!m) return;
    requestAnimationFrame(() => document.getElementById(m.scrollId)?.scrollIntoView({ behavior: "smooth", block: "center" }));
  }

  async function handleUnpublish() {
    if (!practice) return;
    if (!window.confirm("Move this practice back to draft? It'll disappear from players' schedules until you publish again.")) return;
    await setPracticeStatus(practice.id, "draft");
    await load(); onSaved();
  }

  async function handleDelete() {
    if (!practice) { onClose(); return; }
    if (isTemplate) {
      if (!window.confirm(`Delete the template “${tplName || "Untitled template"}”? Practices built from it are untouched.`)) return;
      await deletePracticeTemplate(practice.id);
      onSaved(); onClose();
      return;
    }
    if (!window.confirm("Delete this practice? You can get it back from Recently deleted (on the Practices page) for 30 days.")) return;
    await deletePractice(practice.id);
    notifyPracticesDeleted([practice.id]);
    onSaved(); onClose();
  }

  async function handleDuplicate() {
    if (!practice) return;
    const nextDate = prompt("Date for the duplicated practice (YYYY-MM-DD):", practice.practice_date);
    if (!nextDate) return;
    const { error } = await duplicatePractice(practice.id, nextDate);
    if (error) { alert("Couldn't duplicate: " + error); return; }
    onSaved();
    alert("Duplicated. Open it from the week list to keep editing the copy.");
  }

  // ── Undo ─────────────────────────────────────────────────────
  // Every change saves at once, so undo works from snapshots of the whole
  // practice (lib/practiceUndo). After each change we take a new one; if
  // it differs from the last, the last goes on the stack. Undo writes it
  // back. The stack is for this visit to the practice only.
  const [undoStack, setUndoStack] = useState<{ label: string; snap: PracticeSnapshot }[]>([]);
  const [undoBusy, setUndoBusy] = useState(false);
  const lastSnap = useRef<PracticeSnapshot | null>(null);
  const snapChain = useRef<Promise<void>>(Promise.resolve());
  const snapFor = useRef<string | null>(null);

  function noteChange(label: string) {
    const id = practice?.id;
    if (!id) return;
    snapChain.current = snapChain.current.then(async () => {
      if (snapFor.current !== id) { snapFor.current = id; lastSnap.current = null; setUndoStack([]); }
      const now = await snapshotPractice(id);
      const before = lastSnap.current;
      if (before && !sameSnapshot(before, now)) setUndoStack(st => [...st.slice(-29), { label, snap: before }]);
      lastSnap.current = now;
    }).catch(() => { /* undo is best-effort */ });
  }
  async function tracked<T>(label: string, fn: () => Promise<T>): Promise<T> {
    try { return await fn(); } finally { noteChange(label); }
  }
  // First snapshot when a practice opens (or is first saved).
  useEffect(() => {
    if (practice?.id && snapFor.current !== practice.id) noteChange("open");
  }, [practice?.id]);

  async function undo() {
    const id = practice?.id;
    if (!id || undoBusy || !undoStack.length) return;
    setUndoBusy(true);
    try {
      await snapChain.current;
      const entry = undoStack[undoStack.length - 1];
      await restorePractice(id, entry.snap);
      lastSnap.current = entry.snap;
      setUndoStack(st => st.slice(0, -1));
    } catch (e: any) {
      alert("Couldn't undo all of that: " + (e?.message ?? e) + ". The practice was reloaded so you can see where it stands.");
      lastSnap.current = null; snapFor.current = id; noteChange("reload");
    } finally {
      await reloadStructure(id);
      setUndoBusy(false);
    }
  }
  // Ctrl+Z / Cmd+Z, unless you're typing in a box.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.key.toLowerCase() !== "z") return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      e.preventDefault();
      void undo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function handleAddBlock(...a: Parameters<typeof handleAddBlock__raw>) { return tracked("Add block", () => handleAddBlock__raw(...a)); }
  function handleBlockDuration(...a: Parameters<typeof handleBlockDuration__raw>) { return tracked("Block length", () => handleBlockDuration__raw(...a)); }
  function toggleWater(...a: Parameters<typeof toggleWater__raw>) { return tracked("Water break", () => toggleWater__raw(...a)); }
  function toggleFilm(...a: Parameters<typeof toggleFilm__raw>) { return tracked("Film marker", () => toggleFilm__raw(...a)); }
  function handleDeleteBlock(...a: Parameters<typeof handleDeleteBlock__raw>) { return tracked("Delete block", () => handleDeleteBlock__raw(...a)); }
  function handleBlockDragEnd(...a: Parameters<typeof handleBlockDragEnd__raw>) { return tracked("Move block", () => handleBlockDragEnd__raw(...a)); }
  function toggleSplitByTeam(...a: Parameters<typeof toggleSplitByTeam__raw>) { return tracked(a[1] ? "Combine" : "Split", () => toggleSplitByTeam__raw(...a)); }
  function handlePickDrill(...a: Parameters<typeof handlePickDrill__raw>) { return tracked("Add drill", () => handlePickDrill__raw(...a)); }
  function handleAddOutline(...a: Parameters<typeof handleAddOutline__raw>) { return tracked("Add outline", () => handleAddOutline__raw(...a)); }
  function handleEditDrillDuration(...a: Parameters<typeof handleEditDrillDuration__raw>) { return tracked("Drill length", () => handleEditDrillDuration__raw(...a)); }
  function handleEditNotes(...a: Parameters<typeof handleEditNotes__raw>) { return tracked("Drill notes", () => handleEditNotes__raw(...a)); }
  function handleDeleteDrill(...a: Parameters<typeof handleDeleteDrill__raw>) { return tracked("Delete drill", () => handleDeleteDrill__raw(...a)); }
  function handleMoveDrill(...a: Parameters<typeof handleMoveDrill__raw>) { return tracked("Move drill", () => handleMoveDrill__raw(...a)); }
  function saveDrillDetails(...a: Parameters<typeof saveDrillDetails__raw>) { return tracked("Drill details", () => saveDrillDetails__raw(...a)); }
  function saveCoachPicker(...a: Parameters<typeof saveCoachPicker__raw>) { return tracked("Coaches", () => saveCoachPicker__raw(...a)); }

  // ── Blocks ───────────────────────────────────────────────────

  /** at: where the new block goes (0 = first); left out, it goes at the end. */
  async function handleAddBlock__raw(at?: number) {
    const id = await ensurePracticeSaved();
    if (!id) return;
    const { id: blockId, error: blockErr } = await createBlock(id, 10);
    if (!blockId) {
      alert("Couldn't add the block: " + (blockErr ?? "unknown error"));
      return;
    }
    // New blocks default to one combined segment spanning every roster.
    const { id: segId, error: segErr } = await createSegment(blockId, "combined", null);
    if (segErr || !segId) { alert("Block was created but the segment failed: " + (segErr ?? "unknown error")); return; }
    // station_mode defaults to fixed in the database; the local copy has to
    // say so too or it isn't a PracticeBlock.
    const added = { id: blockId, practice_id: id, order_index: blocks.length, duration_minutes: 10, station_mode: "fixed" as const };
    if (at == null || at >= blocks.length) {
      setBlocks(prev => [...prev, { ...added, order_index: prev.length }]);
    } else {
      // "+ Block below": slot it in, and save the new order the same way dragging does.
      const next = [...blocks.slice(0, at), added, ...blocks.slice(at)].map((b, i) => ({ ...b, order_index: i }));
      setBlocks(next);
      await reorderBlocks(next.map(b => b.id));
    }
    setSegByBlock(prev => ({ ...prev, [blockId]: [{ id: segId, block_id: blockId, scope_type: "combined", roster_id: null }] }));
    setDrillsBySeg(prev => ({ ...prev, [segId]: [] }));
  }

  async function handleBlockDuration__raw(block: PracticeBlock, minutes: number) {
    const { error } = await updateBlock(block.id, { duration_minutes: minutes });
    if (error) { alert("Couldn't save duration: " + error); return; }
    setBlocks(prev => prev.map(b => b.id === block.id ? { ...b, duration_minutes: minutes } : b));
    // Fit every segment's drills to the new duration -- split evenly across
    // stations, or the whole block for a single drill -- computing it
    // locally instead of re-fetching from the server.
    const segs = segByBlock[block.id] ?? [];
    for (const s of segs) {
      const drills = drillsBySeg[s.id] ?? [];
      if (drills.length >= 1) {
        await autoSplitSegmentDrillDurations(s.id, minutes);
        const each = Math.max(1, Math.floor(minutes / drills.length));
        setDrillsBySeg(prev => ({ ...prev, [s.id]: (prev[s.id] ?? []).map(d => ({ ...d, duration_minutes: each })) }));
      }
    }
  }

  // 💧 A water break after this block. A marker only: no minutes.
  async function toggleWater__raw(block: PracticeBlock) {
    const next = !block.water_break;
    setBlocks(prev => prev.map(b => b.id === block.id ? { ...b, water_break: next } : b));
    const { error } = await updateBlock(block.id, { water_break: next });
    if (error) { alert("Couldn't save the water break: " + error); setBlocks(prev => prev.map(b => b.id === block.id ? { ...b, water_break: !next } : b)); }
  }

  // 🎥 Film this drill. A marker only.
  async function toggleFilm__raw(drill: SegmentDrill) {
    const next = !drill.film;
    patchLocalDrill(drill.segment_id, drill.id, { film: next });
    const { error } = await updateSegmentDrill(drill.id, { film: next });
    if (error) { alert("Couldn't save: " + error); patchLocalDrill(drill.segment_id, drill.id, { film: !next }); }
  }

  async function handleDeleteBlock__raw(blockId: string) {
    if (!window.confirm("Delete this block and everything scheduled inside it?")) return;
    await deleteBlock(blockId);
    setBlocks(prev => prev.filter(b => b.id !== blockId).map((b, i) => ({ ...b, order_index: i })));
    await reorderBlocks(blocks.filter(b => b.id !== blockId).map(b => b.id));
  }

  // Phones and tablets can't drag: they get ▲ ▼ and a "Move…" list
  // instead. Decided by the kind of screen, not its width, so a narrow
  // window on a computer still drags.
  const [touchScreen] = useState(() => {
    try { return window.matchMedia("(pointer: coarse)").matches && !window.matchMedia("(any-pointer: fine)").matches; } catch { return false; }
  });
  async function moveBlockTo__raw(blockId: string, to: number) {
    const from = blocks.findIndex(b => b.id === blockId);
    if (from < 0 || to < 0 || to >= blocks.length || to === from) return;
    const next = [...blocks];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setBlocks(next);
    await reorderBlocks(next.map(b => b.id));
  }
  function moveBlockTo(blockId: string, to: number) { return tracked("Move block", () => moveBlockTo__raw(blockId, to)); }
  /** "3:50 Shell defense", for the Move… list. */
  function blockName(b: { id: string; start: string }) {
    const firstDrill = (segByBlock[b.id] ?? []).flatMap(sg => drillsBySeg[sg.id] ?? [])[0];
    const title = firstDrill ? (firstDrill.drill_id ? drillsById[firstDrill.drill_id]?.title : firstDrill.label) : null;
    return `${b.start.replace(/\s*(AM|PM)$/i, "")} ${title || "Empty block"}`;
  }

  function handleBlockDragStart(id: string) { setDragBlockId(id); }
  function handleBlockDragOver(overId: string, e: React.DragEvent) {
    e.preventDefault();
    if (dragBlockId === null || dragBlockId === overId) return;
    setBlocks(prev => {
      const next = [...prev];
      const from = next.findIndex(b => b.id === dragBlockId);
      const to = next.findIndex(b => b.id === overId);
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }
  async function handleBlockDragEnd__raw() {
    setDragBlockId(null);
    await reorderBlocks(blocks.map(b => b.id));
  }

  // ── Segments (team split vs combined) ───────────────────────

  // Split and Combine never delete drills.
  //  * Split: same block, one section per team. Drills already there go
  //    to the first team (Varsity); the other teams start empty.
  //  * Combine: every team's drills move into one list (team order), and
  //    their times are re-spread across the block.
  async function toggleSplitByTeam__raw(block: PracticeBlock, currentlySplit: boolean) {
    const segs = segByBlock[block.id] ?? [];
    const drillCount = segs.reduce((n, s) => n + (drillsBySeg[s.id] ?? []).length, 0);

    if (!currentlySplit) {
      if (!rosterIds.length) return;
      // The section holding the drills becomes the first team's.
      const keep = segs.find(s => (drillsBySeg[s.id] ?? []).length > 0) ?? segs[0];
      if (keep) {
        const { error } = await supabase.from("block_segments").update({ scope_type: "roster", roster_id: rosterIds[0] }).eq("id", keep.id);
        if (error) { alert("Couldn't split: " + error.message); return; }
        for (const s of segs) if (s.id !== keep.id && !(drillsBySeg[s.id] ?? []).length) await deleteSegment(s.id);
      }
      for (const rid of (keep ? rosterIds.slice(1) : rosterIds)) await createSegment(block.id, "roster", rid);
      await refreshBlock(block.id);
      return;
    }

    // Combine
    if (drillCount > 0 && !window.confirm("Combine the teams? Every team's drills move into one list, and their times get spread across the block. (You can Undo.)")) return;
    const { id: combinedId, error } = await createSegment(block.id, "combined", null);
    if (!combinedId) { alert("Couldn't combine: " + (error ?? "unknown error")); return; }
    const ordered = [...segs].sort((a, b) => rosterIds.indexOf(a.roster_id ?? "") - rosterIds.indexOf(b.roster_id ?? ""));
    const moving = ordered.flatMap(s => (drillsBySeg[s.id] ?? []).slice().sort((a, b) => a.order_index - b.order_index));
    for (let i = 0; i < moving.length; i++) {
      const { error: mErr } = await supabase.from("segment_drills").update({ segment_id: combinedId, order_index: i }).eq("id", moving[i].id);
      if (mErr) { alert("Couldn't move a drill: " + mErr.message + ". Nothing was deleted."); await refreshBlock(block.id); return; }
    }
    for (const s of segs) await deleteSegment(s.id);
    if (moving.length) await autoSplitSegmentDrillDurations(combinedId, block.duration_minutes);
    await refreshBlock(block.id);
  }

  // ── Segment drills ───────────────────────────────────────────

  function handleAddDrill(segment: BlockSegment, block: PracticeBlock) {
    setDrillPickerTarget({ segment, block });
  }

  async function handlePickDrill__raw(drill: PracticeDrillLibraryDrill) {
    if (!drillPickerTarget) return;
    const { segment, block, replacing } = drillPickerTarget;
    setDrillsById(prev => ({ ...prev, [drill.id]: drill }));

    if (replacing) {
      // Swapping which drill this slot points to — keep its own duration/goal/coach as-is.
      // An outline's words were only standing in for the drill, so they go.
      const patch = replacing.drill_id ? { drill_id: drill.id } : { drill_id: drill.id, label: null };
      const { error } = await updateSegmentDrill(replacing.id, patch);
      if (error) { alert("Couldn't change drill: " + error); return; }
      patchLocalDrill(segment.id, replacing.id, patch);
      setDrillPickerTarget(null);
      return;
    }

    const existing = drillsBySeg[segment.id] ?? [];
    const label = existing.length > 0 ? `Station ${existing.length + 1}` : null;
    // The only drill in the block fills it, like stations share it.
    const duration = existing.length === 0 ? block.duration_minutes : (drill.default_duration_minutes ?? block.duration_minutes);
    const { id: newId, error } = await createSegmentDrill(segment.id, {
      drill_id: drill.id,
      order_index: existing.length,
      // A 2nd+ drill in the same segment is a station split — auto-label it;
      // the first/only drill just takes the drill's own title, no label needed.
      label,
      duration_minutes: duration,
      group_size: drill.default_group_size ?? null,
      num_groups: drill.default_num_groups ?? null,
    });
    if (error || !newId) { alert("Couldn't add drill: " + (error ?? "unknown error")); return; }

    const newDrill: SegmentDrill = {
      id: newId, segment_id: segment.id, drill_id: drill.id, order_index: existing.length,
      label, duration_minutes: duration, goal_text: null, coach_name: null, coach_ids: [],
      group_size: drill.default_group_size ?? null, num_groups: drill.default_num_groups ?? null,
      // A brand-new drill has no station split — its groups pool from
      // everyone until the block's stations are dealt.
      station_member_ids: [], station_tryout_member_ids: [],
      split_rule: "none", split_n: null,
      // Null means "follow the library drill", which is what a fresh
      // placement should do.
      is_competitive: null,
      split_overrides: {},
    };
    let updatedList = [...existing, newDrill];

    if (updatedList.length > 1) {
      await autoSplitSegmentDrillDurations(segment.id, block.duration_minutes);
      const each = Math.max(1, Math.floor(block.duration_minutes / updatedList.length));
      updatedList = updatedList.map(d => ({ ...d, duration_minutes: each }));
    }
    setDrillsBySeg(prev => ({ ...prev, [segment.id]: updatedList }));
    setDrillPickerTarget(null);
  }

  /**
   * An outline: a spot in the block that's just words ("TRANSITION") until
   * a drill is picked for it. Takes time like a drill -- all of the block
   * on its own, an even share alongside stations. Tapping the words picks
   * the drill, which replaces them.
   */
  async function handleAddOutline__raw(segment: BlockSegment, block: PracticeBlock, fromPlan?: string): Promise<boolean> {
    const words = (fromPlan ?? outlineText).trim().replace(/\s+/g, " ").slice(0, 60);
    if (!words) { setOutlineTarget(null); return false; }
    const existing = drillsBySeg[segment.id] ?? [];
    const { id: newId, error } = await createSegmentDrill(segment.id, {
      drill_id: null, order_index: existing.length, label: words,
      duration_minutes: existing.length === 0 ? block.duration_minutes : Math.max(1, Math.floor(block.duration_minutes / (existing.length + 1))),
      group_size: null, num_groups: null,
    });
    if (error || !newId) { alert("Couldn't add outline: " + (error ?? "unknown error")); return false; }
    const outline: SegmentDrill = {
      id: newId, segment_id: segment.id, drill_id: null, order_index: existing.length,
      label: words, duration_minutes: block.duration_minutes, goal_text: null, coach_name: null, coach_ids: [],
      group_size: null, num_groups: null, station_member_ids: [], station_tryout_member_ids: [],
      split_rule: "none", split_n: null, is_competitive: null, split_overrides: {},
    };
    let updated = [...existing, outline];
    if (updated.length > 1) {
      await autoSplitSegmentDrillDurations(segment.id, block.duration_minutes);
      const each = Math.max(1, Math.floor(block.duration_minutes / updated.length));
      updated = updated.map(d => ({ ...d, duration_minutes: each }));
    }
    setDrillsBySeg(prev => ({ ...prev, [segment.id]: updated }));
    if (fromPlan === undefined) { setOutlineTarget(null); setOutlineText(""); }
    return true;
  }

  async function handleEditDrillDuration__raw(drill: SegmentDrill, blockId: string, minutes: number) {
    const { error } = await updateSegmentDrill(drill.id, { duration_minutes: minutes });
    if (error) { alert("Couldn't save duration: " + error); return; }
    patchLocalDrill(drill.segment_id, drill.id, { duration_minutes: minutes });
  }

  async function handleEditNotes__raw(drill: SegmentDrill, blockId: string, text: string) {
    // One point per line. A left-over empty "4) " or "-" at the end isn't a point.
    const lines = text.split("\n").map(l => l.replace(/\s+$/, ""));
    while (lines.length && /^\s*(\d+[.)]|[-•*])?\s*$/.test(lines[lines.length - 1])) lines.pop();
    const clean = lines.join("\n").trim() || null;
    if (clean === (drill.goal_text ?? null)) return;
    const { error } = await updateSegmentDrill(drill.id, { goal_text: clean });
    if (error) { alert("Couldn't save note: " + error); return; }
    patchLocalDrill(drill.segment_id, drill.id, { goal_text: clean });
  }

  async function handleDeleteDrill__raw(drill: SegmentDrill, blockId: string) {
    const { error } = await deleteSegmentDrill(drill.id);
    if (error) { alert("Couldn't delete: " + error); return; }
    const remaining = (drillsBySeg[drill.segment_id] ?? []).filter(d => d.id !== drill.id);
    const block = blocks.find(b => b.id === blockId);
    // The drills left fill the block again: shared evenly, or all of it for one.
    if (block && remaining.length) {
      await autoSplitSegmentDrillDurations(drill.segment_id, block.duration_minutes);
      const each = Math.max(1, Math.floor(block.duration_minutes / remaining.length));
      setDrillsBySeg(prev => ({ ...prev, [drill.segment_id]: remaining.map(d => ({ ...d, duration_minutes: each })) }));
    } else {
      setDrillsBySeg(prev => ({ ...prev, [drill.segment_id]: remaining }));
    }
  }

  // Swaps a drill with its neighbor above/below within the same segment
  // (multi-drill "stations" only — order otherwise has no effect on how
  // the practice actually runs, just how it reads on the plan/printout).
  async function handleMoveDrill__raw(segmentId: string, drillId: string, direction: "up" | "down") {
    const current = drillsBySeg[segmentId] ?? [];
    const idx = current.findIndex(d => d.id === drillId);
    const swapWith = direction === "up" ? idx - 1 : idx + 1;
    if (idx < 0 || swapWith < 0 || swapWith >= current.length) return;
    const reordered = [...current];
    [reordered[idx], reordered[swapWith]] = [reordered[swapWith], reordered[idx]];
    setDrillsBySeg(prev => ({ ...prev, [segmentId]: reordered.map((d, i) => ({ ...d, order_index: i })) }));
    try {
      await reorderSegmentDrills(reordered.map(d => d.id));
    } catch (e: any) {
      alert("Couldn't save the new order: " + e.message);
      setDrillsBySeg(prev => ({ ...prev, [segmentId]: current }));
    }
  }

  function openDrillCard(drill: SegmentDrill, block: PracticeBlock) {
    const lib = drill.drill_id ? drillsById[drill.drill_id] : null;
    if (!lib) return;
    setCardDiagram(null);
    setCardFor({ drill, block });
    if (lib.diagram_play_id) {
      const id = lib.diagram_play_id;
      getDrillDiagrams([id]).then(got => setCardDiagram(got[id] ?? null)).catch(console.error);
    }
  }

  function openDrillDetails(drill: SegmentDrill, block: PracticeBlock) {
    setDetailsLabel(drill.label ?? "");
    setEditingDrillDetails({ drill, block });
    setDrillForm(null); setDrillFormOrig(null);
    const lib = drill.drill_id ? drillsById[drill.drill_id] : null;
    if (lib) {
      // Fill the drill's fields, then its tags, categories and plays to link.
      const base: DrillDetailsForm = {
        title: lib.title ?? "", description: lib.description ?? "", video_url: lib.video_url ?? "",
        category_name: lib.category_name ?? "", tags: "", linked_play_id: lib.linked_play_id ?? "", is_competitive: !!lib.is_competitive,
      };
      setDrillForm(base); setDrillFormOrig(base);
      supabase.from("practice_drill_tag_links").select("tag_name").eq("drill_id", lib.id).then(({ data }) => {
        const tags = ((data ?? []) as { tag_name: string }[]).map(t => t.tag_name).join(", ");
        setDrillForm(f => (f ? { ...f, tags } : f));
        setDrillFormOrig(f => (f ? { ...f, tags } : f));
      });
      if (!drillCategories.length) getPracticeDrillCategories().then(setDrillCategories).catch(console.error);
      if (!linkPlays.length) getPlaysForLinking().then(setLinkPlays).catch(console.error);
      getPracticeDrillTags().then(setAllDrillTags).catch(console.error);
    }
  }

  async function saveDrillDetails__raw() {
    if (!editingDrillDetails) return;
    const { drill } = editingDrillDetails;
    // The drill itself, only if something in its box changed.
    if (drill.drill_id && drillForm && drillFormOrig && JSON.stringify(drillForm) !== JSON.stringify(drillFormOrig)) {
      if (!drillForm.title.trim()) { alert("The drill needs a title."); return; }
      const tags = drillForm.tags.split(",").map(t => t.trim()).filter(Boolean);
      const patch = {
        title: drillForm.title.trim(), description: drillForm.description.trim() || null,
        video_url: drillForm.video_url.trim() || null, category_name: drillForm.category_name || null,
        linked_play_id: drillForm.linked_play_id || null, is_competitive: drillForm.is_competitive,
      };
      const res = await updatePracticeDrill(drill.drill_id, { ...patch, tags });
      if (res.error) { alert("Couldn't save the drill: " + res.error); return; }
      const id = drill.drill_id;
      setDrillsById(prev => (prev[id] ? { ...prev, [id]: { ...prev[id], ...patch } } : prev));
    }
    const { error } = await updateSegmentDrill(drill.id, {
      label: detailsLabel.trim() || null,
    });
    if (error) { alert("Couldn't save: " + error); return; }
    patchLocalDrill(drill.segment_id, drill.id, { label: detailsLabel.trim() || null });
    setEditingDrillDetails(null);
  }

  function openCoachPicker(drill: SegmentDrill, block: PracticeBlock) {
    setCoachSelection(new Set(drill.coach_ids ?? []));
    setCoachPickerTarget({ drill, block });
    // A drill split into groups gets a row per group: where it goes and
    // who runs it (e.g. three hoops, a coach at each).
    setCoachGroups(null);
    getSegmentDrillGroups(drill.id).then(gs => setCoachGroups(gs.map(g => {
      const row = { id: g.id, label: g.group_label ?? "Group", location: g.location ?? "", coach_ids: g.coach_ids ?? [], size: g.member_ids.length };
      return { ...row, orig: JSON.stringify([row.location, row.coach_ids]) };
    }))).catch(() => setCoachGroups([]));
  }

  async function saveCoachPicker__raw() {
    if (!coachPickerTarget) return;
    const { drill } = coachPickerTarget;
    for (const g of coachGroups ?? []) {
      if (JSON.stringify([g.location, g.coach_ids]) === g.orig) continue;
      const res = await updateGroupPlaceAndCoaches(g.id, { location: g.location.trim() || null, coach_ids: g.coach_ids });
      if (res.error) {
        alert(/column/i.test(res.error) ? "Run 208_group_place_and_coaches.sql in Supabase first, then try again." : "Couldn't save a group: " + res.error);
        return;
      }
    }
    const { error } = await updateSegmentDrill(drill.id, { coach_ids: Array.from(coachSelection) });
    if (error) { alert("Couldn't save coaches: " + error); return; }
    patchLocalDrill(drill.segment_id, drill.id, { coach_ids: Array.from(coachSelection) });
    void loadGroupCoaches([drill.id]);
    setCoachPickerTarget(null);
  }

  async function openGroupingEditor(drill: SegmentDrill, segment: BlockSegment) {
    const relevantRosterIds = segment.scope_type === "roster" && segment.roster_id ? [segment.roster_id] : rosterIds;
    await refreshSavedGroupings(relevantRosterIds);
    setGroupingTarget({ drill, segment });
  }

  /**
   * Always refetches rather than filling gaps.
   *
   * This used to skip any roster already in the cache -- including one
   * cached as an empty array before anything was saved. So saving a
   * grouping from inside the editor never made it appear in the picker,
   * and if you'd opened the editor once before saving anything, the picker
   * stayed hidden entirely. Saving something you then can't find is worse
   * than one extra query.
   */
  async function refreshTryoutPool() {
    if (!practice?.is_tryout) { setTryoutPool([]); return; }
    const season = await getCurrentSeason();
    setTryoutSeasonId(season?.id ?? null);
    // Only the names in contention for this practice's teams. A freshman
    // tryout shouldn't hand you the varsity hopefuls.
    setTryoutPool(await getTryoutPlayers(season?.id ?? null, false, rosterIds));
    setTryoutAbsentIds(await getTryoutAbsent(practice.id));
  }

  useEffect(() => { refreshTryoutPool(); }, [practice?.id, practice?.is_tryout, rosterIds.join(",")]);

  async function refreshSavedGroupings(ids: string[]) {
    if (!ids.length) return;
    const fetched = await Promise.all(ids.map(async id => [id, await getSavedGroupings(id)] as const));
    setSavedGroupingsCache(prev => ({ ...prev, ...Object.fromEntries(fetched) }));
  }

  // ── Attendance ───────────────────────────────────────────────

  // Home team or a team they swing to (SQL 230).
  const relevantPlayers = players.filter(p => practiceTeamOf(p, rosterIds) !== null);
  const rosterAttendees = practice ? computeEffectiveAttendees(players, rosterIds, overrides) : relevantPlayers;
  const isTryout = Boolean(practice?.is_tryout);
  const tryoutIds = new Set<string>(tryoutPool.map(t => t.id));
  /** The team a player is with today: a call-up's new team, else their own. */
  const teamToday = (p: { id: string; home_roster_id: string | null; extra_roster_ids?: string[] | null }) => practiceTeamFor(p, rosterIds, overrides);
  /** The team one level down from this one, if it's at this practice too. */
  const belowAtPractice = (rosterId: string) => { const b = rosterBelow(rosters, rosterId); return b && rosterIds.includes(b.id) ? b : null; };
  // A tryout practice shows the pool ALONGSIDE the roster, not instead of
  // it. Returning players attend tryouts too -- swapping the roster out
  // meant the kids already on the team had no way to appear, which would
  // have forced typing their names into the pool and creating exactly the
  // duplicate that linking exists to avoid.
  // Pool names are shaped as PlayerLite so every grouping path downstream
  // is unchanged.
  // An account in the pool appears once: through its roster when it's on
  // one of this practice's rosters (or called up), otherwise as its pool
  // entry under the account's name. Each way keeps a stable id, so groups
  // made earlier still resolve.
  const onTickedRoster = new Set<string>([
    ...relevantPlayers.map(p => p.id),
    ...overrides.filter(o => o.override_type === "call_up").map(o => o.player_id),
  ]);
  const accountName = new Map<string, string>(players.map(p => [p.id, p.name]));
  const accountGrade = new Map<string, number | null>(players.map(p => [p.id, p.grade ?? null]));
  // Pool kids who aren't already here through a team (see above).
  const poolHere = tryoutPool.filter(t => !(t.linked_profile_id && onTickedRoster.has(t.linked_profile_id)));
  const poolName = (t: TryoutPlayer) => (t.linked_profile_id && accountName.get(t.linked_profile_id)) || t.name;
  const effectiveAttendees = isTryout
    ? [
        ...rosterAttendees,
        ...poolHere
          .filter(t => !tryoutAbsent.has(t.id))
          .map(t => ({ id: t.id, name: (t.linked_profile_id && accountName.get(t.linked_profile_id)) || t.name, home_roster_id: null,
            grade: t.grade ?? (t.linked_profile_id ? accountGrade.get(t.linked_profile_id) ?? null : null) } as any)),
      ]
    : rosterAttendees;
  // Out of this practice: rostered players marked absent, and (tryouts) pool
  // kids marked out. Drives the ⚠ on groups either way.
  const absentIds = new Set([...overrides.filter(o => o.override_type === "absent").map(o => o.player_id), ...(isTryout ? tryoutAbsent : [])]);
  // "Groups are set": out, but the coach is happy with the groups as they
  // are. Still crossed out (and off the printout); no longer flagged.
  const groupsOk = new Set(practice?.groups_ok_ids ?? []);
  const needsFix = new Set([...absentIds].filter(id => !groupsOk.has(id)));
  const confirmedOut = [...absentIds].filter(id => groupsOk.has(id));
  async function completeAttendance() {
    if (!practice) return;
    setCompleting(true);
    const { error } = await markAttendanceTaken(practice.id);
    setCompleting(false);
    if (error) { alert("Couldn't save: " + error); return; }
    setPractice({ ...practice, attendance_taken_at: new Date().toISOString() });
  }
  async function confirmGroups(ids: string[]) {
    if (!practice) return;
    const prev = practice;
    setPractice({ ...practice, groups_ok_ids: ids });
    const { error } = await setGroupsConfirmed(practice.id, ids);
    if (error) {
      setPractice(prev);
      alert(/groups_ok_ids/.test(error) ? "Run SQL 227 first to turn on \"Groups are set\"." : "Couldn't save: " + error);
    }
  }

  async function toggleTryoutAbsent(id: string) {
    if (!practice) return;
    const out = !tryoutAbsent.has(id);
    setTryoutAbsentIds(prev => { const n = new Set(prev); out ? n.add(id) : n.delete(id); return n; });
    const { error } = await setTryoutAbsent(practice.id, id, out);
    if (error) { alert("Couldn't save: " + error); setTryoutAbsentIds(await getTryoutAbsent(practice.id)); }
  }
  // ── Groups that need changing ───────────────────────────────
  // A drill is flagged when one of its groups (or, with no groups, its
  // station) holds someone who's out. A rotating block's Station Groups are
  // flagged the same way. Clears itself once they're swapped out or back in.
  const poolNameById = new Map(tryoutPool.map(t => [t.id, poolName(t)]));
  const outName = (id: string) => accountName.get(id) ?? poolNameById.get(id) ?? "Someone";
  const drillFlags: Record<string, { groupsOut: number; groupsTotal: number; out: string[] }> = {};
  const rotFlags: Record<string, { groupsOut: number; out: string[] }> = {};
  const flaggedOrder: string[] = [];                      // drill ids, top to bottom, for "Show me"
  if (practice && !isTemplate && needsFix.size > 0) {
    for (const b of [...blocks].sort((x, y) => x.order_index - y.order_index)) {
      const rot = rotMembersByBlock[b.id] ?? [];
      const rotOut = rot.filter(g => g.some(id => needsFix.has(id)));
      if (rotOut.length) rotFlags[b.id] = { groupsOut: rotOut.length, out: [...new Set(rotOut.flat().filter(id => needsFix.has(id)))].map(outName) };
      for (const sg of segByBlock[b.id] ?? []) {
        for (const d of [...(drillsBySeg[sg.id] ?? [])].sort((x, y) => x.order_index - y.order_index)) {
          const gs = groupMembersByDrill[d.id] ?? [];
          const station = isSequence(sg) ? [] : [...(d.station_member_ids ?? []), ...(d.station_tryout_member_ids ?? [])];
          const inIt = gs.length ? gs.flat() : station;
          const outIds = [...new Set(inIt.filter(id => needsFix.has(id)))];
          if (!outIds.length) continue;
          drillFlags[d.id] = { groupsOut: gs.length ? gs.filter(g => g.some(id => needsFix.has(id))).length : 1, groupsTotal: gs.length, out: outIds.map(outName) };
          flaggedOrder.push(d.id);
        }
      }
    }
  }
  const flaggedCount = flaggedOrder.length + Object.keys(rotFlags).length;
  function showFirstFlag() {
    // Whichever comes first on the page: a flagged drill or a flagged station block.
    const ids = [...flaggedOrder.map(id => `pb-drill-${id}`), ...Object.keys(rotFlags).map(b => `pb-stations-${b}`)];
    const els = ids.map(id => document.getElementById(id)).filter((e): e is HTMLElement => !!e);
    const first = els.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0]?.id ?? null;
    if (first) document.getElementById(first)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  const warnBg = "rgba(232,163,61,0.13)";
  const warnLine = "rgba(232,163,61,0.75)";

  const excusedFlag = new Map(overrides.filter(o => o.override_type === "absent").map(o => [o.player_id, o.excused]));
  const calledUpIds = new Set(overrides.filter(o => o.override_type === "call_up").map(o => o.player_id));

  async function toggleAbsent(playerId: string) {
    if (!practice) { alert("Save the practice first."); return; }
    if (absentIds.has(playerId)) await clearAttendanceOverride(practice.id, playerId);
    else await setAttendanceOverride(practice.id, playerId, "absent");
    setOverrides(await getAttendanceOverrides(practice.id));
  }

  /** Tapping the one already chosen clears it back to unanswered. */
  async function setExcused(playerId: string, value: boolean) {
    if (!practice) return;
    const current = excusedFlag.get(playerId);
    await setAbsenceExcused(practice.id, playerId, current === value ? null : value);
    setOverrides(await getAttendanceOverrides(practice.id));
  }

  async function addCallUp(playerId: string, targetRosterId: string) {
    if (!practice) { alert("Save the practice first."); return; }
    await setAttendanceOverride(practice.id, playerId, "call_up", undefined, targetRosterId);
    setOverrides(await getAttendanceOverrides(practice.id));
  }

  async function removeCallUp(playerId: string) {
    if (!practice) return;
    await clearAttendanceOverride(practice.id, playerId);
    setOverrides(await getAttendanceOverrides(practice.id));
  }

  // ── Derived display data ────────────────────────────────────

  /**
   * Who a team's section in a split block can use, for its Groups and
   * Station Groups:
   *   base: the team's players here today (call-ups counted on the team
   *     they were called up to), minus anyone another section of this
   *     block is already using -- a JV kid borrowed into a varsity drill
   *     isn't also in JV's drill at the same time.
   *   borrowable: the team one level down's players, same rule, for
   *     "+ Borrow from JV".
   * A combined section uses everyone, as before.
   */
  function sectionPool(seg: BlockSegment): { base: typeof effectiveAttendees; borrowable: typeof effectiveAttendees; borrowFrom: string } {
    if (seg.scope_type !== "roster" || !seg.roster_id) return { base: effectiveAttendees, borrowable: [], borrowFrom: "" };
    const used = new Set<string>();
    const blockSegs = segByBlock[seg.block_id] ?? [];
    const stationsSeg = blockSegs.find(x => (drillsBySeg[x.id] ?? []).length > 1 && !isSequence(x));
    for (const other of blockSegs) {
      if (other.id === seg.id) continue;
      for (const d of drillsBySeg[other.id] ?? []) {
        (groupMembersByDrill[d.id] ?? []).flat().forEach(id => used.add(id));
        (d.station_member_ids ?? []).forEach(id => used.add(id));
      }
    }
    if (stationsSeg && stationsSeg.id !== seg.id) (rotMembersByBlock[seg.block_id] ?? []).flat().forEach(id => used.add(id));
    const below = belowAtPractice(seg.roster_id);
    return {
      base: effectiveAttendees.filter(p => teamToday(p) === seg.roster_id && !used.has(p.id)),
      borrowable: below ? effectiveAttendees.filter(p => teamToday(p) === below.id && !used.has(p.id)) : [],
      borrowFrom: below?.name ?? "",
    };
  }

  const timedBlocks = practice ? computeBlockTimes(startTime + ":00", blocks) : [];
  // Groups still to make (the popup at Publish; the print preview runs the same check).
  const missingGroups = findMissingGroups({
    blocks, segByBlock, drillsBySeg, groupCounts, blocksWithStationGroups,
    titleOf: d => (d.drill_id ? drillsById[d.drill_id]?.title : null) ?? d.label ?? "Untitled drill",
    startTime: startTime + ":00",
  });
  // "JV arrives 3:30" / "JV leaves 5:00" on the block where it happens (SQL 231).
  const teamMarks: Record<number, { team: string; kind: "arrives" | "leaves"; at: string }[]> = {};
  if (practice && rosterIds.length > 1 && startTime) {
    const mins = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
    let cursor = mins(startTime);
    const spans = blocks.map(b => { const a = cursor; cursor += b.duration_minutes || 0; return [a, cursor] as const; });
    const place = (at: string, team: string, kind: "arrives" | "leaves") => {
      const m = mins(at);
      let i = spans.findIndex(([a, z]) => m >= a && m < z);
      if (i < 0 && kind === "leaves") i = spans.findIndex(([, z]) => m === z);
      if (i < 0) return;
      (teamMarks[i] = teamMarks[i] ?? []).push({ team, kind, at: clock12(at) });
    };
    // A team's own times, else the practice's (blank = start time and
    // expected end). Marked wherever that's not the plan's own start or end,
    // so "JV leaves 10:30" shows even when 10:30 is the expected end and
    // varsity stays later.
    const planEnd = cursor;
    for (const r of rosters.filter(x => rosterIds.includes(x.id))) {
      const t = teamTimes[r.id];
      const s0 = t?.start || startTime;
      const e0 = t?.end || expectedEnd || null;
      if (s0 && mins(s0) > mins(startTime)) place(s0, r.name, "arrives");
      if (e0 && mins(e0) < planEnd) place(e0, r.name, "leaves");
    }
  }
  const total = totalDurationMinutes(blocks);
  // Each team's total counts only the time it's there: JV arriving at 3:30
  // doesn't get credit for the 3:00 block. The "columns don't match" check
  // still compares the plan itself, before arrival times.
  const toMin = (t?: string | null) => { if (!t) return null; const [h, m] = t.split(":").map(Number); return h * 60 + m; };
  const colTotals = startTime
    ? columnTotals(blocks, segByBlock, rosterIds, {
        startMin: toMin(startTime) ?? 0,
        windows: Object.fromEntries(rosterIds.map(id => [id, {
          start: toMin(teamTimes[id]?.start || startTime),
          end: toMin(teamTimes[id]?.end || expectedEnd || null),
        }])),
      })
    : columnTotals(blocks, segByBlock, rosterIds);
  const colValues = Object.values(columnTotals(blocks, segByBlock, rosterIds));
  const columnsUnbalanced = rosterIds.length > 1 && colValues.length > 0 && Math.max(...colValues) - Math.min(...colValues) > 0;

  const lastUndo = undoStack[undoStack.length - 1];
  const undoButton = (
    <button onClick={() => void undo()} disabled={undoBusy || !lastUndo}
      title={lastUndo ? `Undo: ${lastUndo.label} (Ctrl+Z / ⌘Z)` : "Nothing to undo yet"}
      aria-label={lastUndo ? `Undo: ${lastUndo.label}` : "Undo (nothing to undo)"}
      style={{ ...smallBtn, display: "inline-flex", alignItems: "center", gap: 6, opacity: lastUndo || undoBusy ? 1 : 0.5, cursor: lastUndo && !undoBusy ? "pointer" : "default" }}>
      <span aria-hidden>↶</span>
      {undoBusy ? "Undoing…" : "Undo"}
    </button>
  );

  if (loading) return <div style={{ padding: 20, color: "var(--muted)", fontSize: 13 }}>Loading…</div>;

  if (showPrint && practice) {
    return <PracticePrintView practiceIds={[practice.id]} onClose={() => setShowPrint(false)} />;
  }
  if (showWins && practice) {
    return <PracticeWinsTool practiceId={practice.id} onClose={() => setShowWins(false)} />;
  }

  return (
    <div style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 14, padding: "18px 20px" }}>
      {publishAsk && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 300, padding: 16 }}
          onClick={() => setPublishAsk(null)}>
          <div role="dialog" aria-label="Groups still to make" onClick={e => e.stopPropagation()}
            style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: 18, width: "100%", maxWidth: 380 }}>
            <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>{publishAsk.length} still need{publishAsk.length === 1 ? "s" : ""} groups</div>
            <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 10, lineHeight: 1.45 }}>Players see the plan either way. You can make groups after publishing.</div>
            <div style={{ border: "1px solid rgba(186,117,23,0.5)", background: "rgba(240,192,64,0.10)", borderRadius: 8, padding: "8px 10px", marginBottom: 14, fontSize: 13, lineHeight: 1.6 }}>
              {publishAsk.map(m => (
                <div key={m.scrollId}>{m.title}{m.time ? ` · ${m.time}` : ""} <span style={{ color: "var(--muted)" }}>{m.what}</span></div>
              ))}
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={() => goToMissing(publishAsk[0])} style={{ ...secondaryBtn, flex: 1 }}>Make groups</button>
              <button onClick={() => void handlePublish(true)} style={{ ...primaryBtn, flex: 1 }}>Publish anyway</button>
            </div>
          </div>
        </div>
      )}
      {/* ── Previous / next practice ── */}
      {nav && practice && !isTemplate && (nav.prev || nav.next) && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, paddingBottom: 12, marginBottom: 14, borderBottom: "1px solid var(--border)" }}>
          <span style={{ flex: 1, display: "flex" }}>
            {nav.prev && <button onClick={() => nav.onGo(nav.prev!.id)} style={{ ...secondaryBtn, whiteSpace: "nowrap" }} aria-label={`Previous practice, ${nav.prev.label}`}>‹ {nav.prev.label}</button>}
          </span>
          <span style={{ fontSize: 12, color: "var(--muted)", textAlign: "center", whiteSpace: "nowrap" }}>{nav.position}</span>
          <span style={{ flex: 1, display: "flex", justifyContent: "flex-end" }}>
            {nav.next && <button onClick={() => nav.onGo(nav.next!.id)} style={{ ...secondaryBtn, whiteSpace: "nowrap" }} aria-label={`Next practice, ${nav.next.label}`}>{nav.next.label} ›</button>}
          </span>
        </div>
      )}
      {/* ── Header / metadata ── */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 14, flexWrap: "wrap", gap: 10 }}>
        <div>
          <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 20, color: "var(--title)", letterSpacing: 1 }}>
            {isTemplate ? "Edit template" : practice ? "Edit practice" : "New practice"}
          </div>
          {isTemplate && (
            <span style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 6, background: "rgba(147,180,255,0.15)", color: "var(--info-text)" }}>
              📋 Template
            </span>
          )}
          {practice && !isTemplate && (
            <span style={{
              fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 6,
              background: practice.status === "published" ? "rgba(40,180,80,0.15)" : "rgba(240,192,64,0.12)",
              color: practice.status === "published" ? "var(--success-text)" : "var(--gold-text)",
            }}>
              {practice.status === "published" ? "🌐 Published" : "📝 Draft"}
            </span>
          )}
        </div>
        {isTemplate ? (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {onUseTemplate && practice && (
              <button onClick={() => onUseTemplate({ id: practice.id, name: tplName.trim() || "Untitled template" })} style={primaryBtn}>
                Use for a new practice
              </button>
            )}
            <button onClick={handleDelete} style={dangerBtn}>Delete template</button>
            <button onClick={onClose} style={secondaryBtn}>Done</button>
          </div>
        ) : (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {practice?.status === "published" && <button onClick={handleUnpublish} style={secondaryBtn}>Revert to draft</button>}
          {practice?.status === "draft" && <button onClick={() => void handlePublish()} style={primaryBtn}>Publish</button>}
          {practice && <button onClick={() => setShowPrint(true)} style={secondaryBtn}>🖨️ Print</button>}
          {practice && <button onClick={handleDuplicate} style={secondaryBtn}>Duplicate</button>}
          {practice && (
            <span style={{ position: "relative" }}>
              <button onClick={() => {
                  const open = !tplMenu;
                  setTplMenu(open); setTplAsk(null);
                  if (open) { setTplList(null); getPracticeTemplates().then(setTplList).catch(() => setTplList([])); }
                }}
                style={{ ...primaryBtn, background: "var(--gold)", color: "#1a1a1a" }}>📋 Template ▾</button>
              {tplMenu && (
                <>
                  <div onClick={() => !tplBusy && setTplMenu(false)} style={{ position: "fixed", inset: 0, zIndex: 40 }} />
                  <div style={{ position: "absolute", right: 0, top: "calc(100% + 6px)", zIndex: 41, width: 320, maxHeight: "70vh", overflowY: "auto",
                    background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 12, padding: 8, boxShadow: "0 10px 28px rgba(0,0,0,0.25)" }}>
                    <div style={{ fontSize: 11.5, color: "var(--muted)", padding: "4px 8px 6px" }}>Fill this practice from a template</div>
                    {tplList === null && <div style={{ fontSize: 12, color: "var(--muted)", padding: "6px 8px" }}>Loading…</div>}
                    {tplList?.length === 0 && <div style={{ fontSize: 12, color: "var(--muted)", padding: "6px 8px" }}>No templates yet.</div>}
                    {tplList?.map(t => (
                      <button key={t.id} disabled={tplBusy || t.blockCount === 0}
                        onClick={async () => {
                          if (blocks.length > 0) { setTplAsk(t); return; }
                          setTplBusy(true);
                          const { error } = await applyTemplateToPractice(t.id, practice.id, "add");
                          setTplBusy(false);
                          if (error) { alert(error); return; }
                          setTplMenu(false); await reloadStructure(practice.id); noteChange("Template");
                        }}
                        style={{ display: "flex", justifyContent: "space-between", gap: 8, width: "100%", textAlign: "left", fontSize: 13, padding: "8px 9px", borderRadius: 8,
                          border: "none", background: tplAsk?.id === t.id ? "var(--surface2)" : "transparent", color: "var(--text)", cursor: t.blockCount ? "pointer" : "default",
                          opacity: t.blockCount ? 1 : 0.45, fontFamily: "inherit" }}>
                        <span>{t.template_name}</span>
                        <span style={{ fontSize: 11.5, color: "var(--muted)", whiteSpace: "nowrap" }}>{t.blockCount ? `${t.blockCount} block${t.blockCount === 1 ? "" : "s"}` : "empty"}</span>
                      </button>
                    ))}
                    {tplAsk && (
                      <div style={{ margin: "6px 8px 4px", fontSize: 12.5 }}>
                        This practice already has blocks. <b>{tplAsk.template_name}</b>:
                        <div style={{ display: "flex", gap: 6, marginTop: 7, flexWrap: "wrap" }}>
                          {(["add", "replace"] as const).map(mode => (
                            <button key={mode} disabled={tplBusy}
                              onClick={async () => {
                                if (mode === "replace" && !confirm(`Delete this practice's ${blocks.length} block${blocks.length === 1 ? "" : "s"} and use "${tplAsk.template_name}" instead?`)) return;
                                setTplBusy(true);
                                const { error } = await applyTemplateToPractice(tplAsk.id, practice.id, mode);
                                setTplBusy(false);
                                if (error) { alert(error); return; }
                                setTplAsk(null); setTplMenu(false); await reloadStructure(practice.id); noteChange("Template");
                              }}
                              style={{ ...secondaryBtn, fontSize: 12, padding: "5px 10px", ...(mode === "replace" ? { color: "var(--danger-text)" } : {}) }}>
                              {tplBusy ? "Working…" : mode === "add" ? "Add after mine" : "Replace mine"}
                            </button>
                          ))}
                          <button disabled={tplBusy} onClick={() => setTplAsk(null)} style={{ ...secondaryBtn, fontSize: 12, padding: "5px 10px" }}>Cancel</button>
                        </div>
                      </div>
                    )}
                    <div style={{ borderTop: "1px solid var(--border)", margin: "6px 0" }} />
                    <button disabled={tplBusy} onClick={() => { setTplMenu(false); setShowSaveTemplate(true); }}
                      style={{ width: "100%", textAlign: "left", fontSize: 13, padding: "8px 9px", borderRadius: 8, border: "none", background: "transparent", color: "var(--text)", cursor: "pointer", fontFamily: "inherit" }}>
                      💾 Save this practice as a template…
                    </button>
                  </div>
                </>
              )}
            </span>
          )}
          {practice && <button onClick={handleDelete} style={dangerBtn}>Delete</button>}
          {!practice && (
            <button onClick={handleSaveMeta} disabled={saving} style={primaryBtn}>
              {saving ? "Creating…" : "Create practice"}
            </button>
          )}
          <button onClick={onClose} style={secondaryBtn}>Close</button>
        </div>
        )}
      </div>

      {/* Re-teach items sent from a quiz's results. Renders nothing when empty. */}
      {practice && !isTemplate && <PracticeCoverList practiceId={practice.id} />}

      {isTemplate ? (
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
          <div>
            <div style={fieldLabel}>Template name</div>
            <input value={tplName} onChange={e => setTplName(e.target.value)}
              onBlur={() => saveTemplateMeta(tplName, tplLabel)} style={{ ...inputStyle, minWidth: 220 }} />
          </div>
          <div>
            <div style={fieldLabel}>Team label</div>
            <input value={tplLabel} onChange={e => setTplLabel(e.target.value)} placeholder="Optional, e.g. Varsity"
              onBlur={() => saveTemplateMeta(tplName, tplLabel)} style={inputStyle} />
          </div>
          <div>
            <div style={fieldLabel}>Start time</div>
            <input type="time" value={startTime} onChange={e => setStartTime(e.target.value)} style={inputStyle} />
            <div style={{ fontSize: 10.5, color: "var(--muted)", marginTop: 3 }}>Only for the clock times below</div>
          </div>
        </div>
      ) : (
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
        <div>
          <div style={fieldLabel}>Date</div>
          <input type="date" value={date} onChange={e => {
            const v = e.target.value;
            setDate(v);
            // Typing a year goes 0002, 0020, 0202, 2026: only save a real one.
            if (/^(19|20)\d\d-\d\d-\d\d$/.test(v)) autosaveMeta({ practice_date: v });
          }} style={inputStyle} />
        </div>
        <div>
          <div style={fieldLabel}>Start time</div>
          <input type="time" value={startTime} onChange={e => { setStartTime(e.target.value); autosaveMeta({ start_time: e.target.value }); }} style={inputStyle} />
        </div>
        <div>
          {/* Expected, not fixed: it's what parents are told for pickup on
              Sunday, and a follow-up email covers it if things move. When
              set, it wins over the end worked out from the blocks — a plan
              rarely counts the warm-up before it or the talk after it. */}
          <div style={fieldLabel}>Expected end</div>
          <input type="time" value={expectedEnd}
            onChange={e => { setExpectedEnd(e.target.value); autosaveMeta({ expected_end_time: e.target.value || null }); }}
            style={inputStyle} />
          {(() => {
            const planned = blocks.reduce((n, b) => n + (b.duration_minutes || 0), 0);
            if (!planned || !startTime) return null;
            const [h, m] = startTime.split(":").map(Number);
            const end = h * 60 + m + planned;
            const planEnd = `${String(Math.floor(end / 60) % 24).padStart(2, "0")}:${String(end % 60).padStart(2, "0")}`;
            if (expectedEnd && expectedEnd === planEnd) return null;
            const t = (x: string) => { const [a, b] = x.split(":").map(Number); return `${a % 12 || 12}:${String(b).padStart(2, "0")} ${a < 12 ? "AM" : "PM"}`; };
            return (
              <div style={{ fontSize: 10.5, color: "var(--muted)", marginTop: 3 }}>
                {expectedEnd ? `Plan ends ${t(planEnd)}` : `Plan ends ${t(planEnd)} — used if left blank`}
              </div>
            );
          })()}
        </div>
        <div style={{ minWidth: 220 }}>
          <div style={fieldLabel}>Team(s)</div>
          {/* Matches the height of the inputs either side, so the row sits
              on one line instead of the checkboxes riding high. */}
          <div style={{ display: "flex", gap: 14, flexWrap: "wrap", alignItems: "center", minHeight: 38 }}>
            {rosters.map(r => (
              <label key={r.id} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, color: "var(--text)", cursor: "pointer" }}>
                <input type="checkbox" checked={rosterIds.includes(r.id)}
                  onChange={e => {
                    const next = e.target.checked ? [...rosterIds, r.id] : rosterIds.filter(id => id !== r.id);
                    setRosterIds(next);
                    autosaveMeta({ roster_ids: next });
                  }} />
                <span style={{ width: 8, height: 8, borderRadius: "50%", background: r.color, display: "inline-block" }} />
                {r.name}
              </label>
            ))}
          </div>
        </div>
        {rosterIds.length > 1 && (
          <div style={{ flexBasis: "100%", order: 10, border: "1px solid var(--border)", borderRadius: 9, padding: "8px 10px" }}>
            <div style={{ ...fieldLabel, marginBottom: 2 }}>Team times <span style={{ fontWeight: 400 }}>(optional)</span></div>
            <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 6 }}>
              For teams that arrive or leave at different times. Blank uses the start time and expected end above. Block times run from the start time.
            </div>
            {/* One line per team: name, start, end (headed once, so it fits a phone). */}
            <div style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 120px) minmax(0, 120px)", columnGap: 8, rowGap: 6, alignItems: "center" }}>
              <span />
              <span style={{ fontSize: 11, color: "var(--muted)" }}>Starts</span>
              <span style={{ fontSize: 11, color: "var(--muted)" }}>Ends</span>
              {rosters.filter(r => rosterIds.includes(r.id)).map(r => (
                <div key={r.id} style={{ display: "contents" }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600, display: "flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" }}>
                    <span style={{ width: 8, height: 8, borderRadius: "50%", background: r.color, display: "inline-block", flexShrink: 0 }} />{r.name}
                  </span>
                  <input type="time" aria-label={`${r.name} starts`} value={teamTimes[r.id]?.start ?? ""} onChange={e => setTeamTime(r.id, "start", e.target.value)}
                    className="tt-time" style={{ ...inputStyle }} />
                  <input type="time" aria-label={`${r.name} ends`} value={teamTimes[r.id]?.end ?? ""} onChange={e => setTeamTime(r.id, "end", e.target.value)}
                    className="tt-time" style={{ ...inputStyle }} />
                </div>
              ))}
            </div>
          </div>
        )}
        <div style={{ minWidth: 200 }}>
          <div style={fieldLabel}>Week</div>
          {!showNewWeek ? (
            <div style={{ display: "flex", gap: 6 }}>
              {/* Every listing path filters by week, so a practice without
                  one is unreachable — there's no "no week" option, because
                  choosing it could only ever lose the practice. If you pick
                  the wrong week you can change it here at any time, which is
                  the case that option was really serving. */}
              <select value={weekId ?? ""} onChange={e => { const v = e.target.value || null; setWeekId(v); autosaveMeta({ week_id: v }); }} style={inputStyle}>
                {!weekId && <option value="">Choose a week…</option>}
                {weeks.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
              <button onClick={() => setShowNewWeek(true)} style={smallBtn}>+ New</button>
            </div>
          ) : (
            <div style={{ display: "flex", gap: 6 }}>
              <input value={newWeekName} onChange={e => setNewWeekName(e.target.value)} placeholder="Week 4 - Opponent" style={inputStyle} />
              <button onClick={() => setShowNewWeek(false)} style={smallBtn}>Use existing</button>
            </div>
          )}
        </div>
        <div>
          <div style={fieldLabel}>&nbsp;</div>
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, color: "var(--muted)", cursor: "pointer", minHeight: 38 }}>
            <input
              type="checkbox"
              checked={practice ? isTryout : tryoutDraft}
              onChange={async e => {
                const v = e.target.checked;
                // Before the practice exists this just sets the draft flag,
                // which createPractice picks up. Afterwards it saves straight
                // away, like every other field in this builder.
                setTryoutDraft(v);
                if (!practice) return;
                await updatePractice(practice.id, { is_tryout: v } as any);
                setPractice({ ...practice, is_tryout: v });
              }}
            />
            Tryout practice
          </label>
          {isTryout && (
            <button onClick={() => setShowTryoutPool(true)} style={{ ...smallBtn, marginTop: 4 }}>
              Tryout pool ({tryoutPool.length})
            </button>
          )}

        </div>
      </div>

      )}

      {practice && (
        <div style={{ fontSize: 10.5, color: "var(--muted)", marginTop: -8, marginBottom: 12 }}>
          {isTemplate
            ? "Everything here saves as you change it. Practices already built from this template don't change."
            : "Everything here saves as you change it."}
        </div>
      )}

      {practice && (isTemplate || rosterIds.length === 0) && <div style={{ marginBottom: 14 }}>{undoButton}</div>}
      {practice && !isTemplate && rosterIds.length > 0 && (
        <div style={{ marginBottom: 14 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <button onClick={() => setShowAttendance(s => !s)} style={smallBtn}>
              {showAttendance ? "Hide" : "Show"} attendance ({effectiveAttendees.length} attending)
            </button>
            <button onClick={() => setShowWins(true)} style={smallBtn}>🏆 Wins</button>
            {undoButton}
          </div>
          {showAttendance && (
            <div style={{ marginTop: 8, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10, padding: 12 }}>
              <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 8 }}>Uncheck a player to mark them out for this practice only, then say whether you knew about it. Use "Call up" to pull in a player from another roster.</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: 10 }}>
                {relevantPlayers.map(p => {
                  const absent = absentIds.has(p.id);
                  const flag = excusedFlag.get(p.id);
                  const pill = (label: string, value: boolean) => (
                    <button type="button" onClick={() => setExcused(p.id, value)}
                      style={{
                        fontSize: 10.5, fontWeight: 600, padding: "2px 8px", borderRadius: 5, cursor: "pointer", fontFamily: "inherit",
                        border: flag === value ? "1px solid transparent" : "1px solid var(--border)",
                        background: flag === value ? (value ? "rgba(40,180,80,0.18)" : "rgba(255,107,107,0.15)") : "transparent",
                        color: flag === value ? (value ? "var(--success-text)" : "var(--danger-text)") : "var(--muted)",
                      }}>{label}</button>
                  );
                  return (
                    <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
                      <label style={{ display: "flex", alignItems: "center", gap: 8, flex: 1 }}>
                        <input type="checkbox" checked={!absent} onChange={() => toggleAbsent(p.id)} />
                        <span style={{ color: absent ? "var(--muted)" : "var(--text)", textDecoration: absent ? "line-through" : "none" }}>{p.name}</span>
                      </label>
                      {absent && <span style={{ display: "flex", gap: 5, flexShrink: 0 }}>{pill("Excused", true)}{pill("Unexcused", false)}</span>}
                    </div>
                  );
                })}
              </div>
              {isTryout && poolHere.length > 0 && (
                <div style={{ marginBottom: 10 }}>
                  <div style={{ fontSize: 11, color: "var(--info-text)", fontWeight: 700, marginBottom: 4 }}>
                    Tryout pool · {poolHere.filter(t => !tryoutAbsent.has(t.id)).length} of {poolHere.length} here
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    {poolHere.slice().sort((a, b) => poolName(a).localeCompare(poolName(b))).map(t => {
                      const out = tryoutAbsent.has(t.id);
                      return (
                        <label key={t.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
                          <input type="checkbox" checked={!out} onChange={() => toggleTryoutAbsent(t.id)} />
                          <span style={{ color: out ? "var(--muted)" : "var(--text)", textDecoration: out ? "line-through" : "none" }}>{poolName(t)}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
              {calledUpIds.size > 0 && (
                <div style={{ marginBottom: 8 }}>
                  <div style={{ fontSize: 11, color: "var(--gold-text)", marginBottom: 4 }}>Called up:</div>
                  {players.filter(p => calledUpIds.has(p.id)).map(p => {
                    const ov = overrides.find(o => o.player_id === p.id && o.override_type === "call_up");
                    const targetRoster = rosters.find(r => r.id === ov?.called_up_to_roster_id);
                    return (
                      <div key={p.id} style={{ display: "flex", justifyContent: "space-between", fontSize: 12, padding: "2px 0" }}>
                        <span>{p.name}{targetRoster && rosterIds.length > 1 && <span style={{ color: "var(--muted)" }}> — to {targetRoster.name}</span>}</span>
                        <button onClick={() => removeCallUp(p.id)} style={{ ...smallBtn, padding: "2px 8px" }}>Remove</button>
                      </div>
                    );
                  })}
                </div>
              )}
              {/* Bottom row: Complete attendance (same as Practice Day's button;
                  clears "needs attendance" on the Practices list, once it's
                  published and the day has come), then the call-ups. */}
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
              {practice.status === "published" && practice.practice_date <= localToday() && (
                <button onClick={completeAttendance} disabled={completing}
                  title={practice.attendance_taken_at ? "Attendance is done. Tap to mark it done again after changes." : "Marks attendance done for this practice"}
                  style={{ ...smallBtn, padding: "9px 14px", alignSelf: "stretch", ...(practice.attendance_taken_at
                    ? { color: "var(--success-text)", borderColor: "rgba(40,180,80,0.4)" }
                    : { color: "#fff", background: "var(--royal)", borderColor: "var(--royal)" }) }}>
                  {completing ? "Saving…" : practice.attendance_taken_at
                    ? `✔ Attendance done ${new Date(practice.attendance_taken_at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`
                    : "✔ Complete attendance"}
                </button>
              )}
              {/* Call-ups come from the team one level down: Varsity calls up
                  JV, JV calls up Freshman, the bottom team has none. A JV kid
                  already at this practice moves to varsity for the day. */}
              {rosters.filter(r => rosterIds.includes(r.id)).map(r => {
                const below = rosterBelow(rosters, r.id);
                if (!below) return null;
                const pool = players.filter(p => [p.home_roster_id, ...(p.extra_roster_ids ?? [])].includes(below.id)
                  && !calledUpIds.has(p.id) && teamToday(p) !== r.id)
                  .sort((a, b) => a.name.localeCompare(b.name));
                if (!pool.length) return null;
                return (
                  <select key={r.id} onChange={e => { if (e.target.value) addCallUp(e.target.value, r.id); e.target.value = ""; }} style={{ ...inputStyle, flex: "1 1 180px", width: "auto", minWidth: 0 }} defaultValue="">
                    <option value="">+ Call up {below.name} to {r.name}…</option>
                    {pool.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                );
              })}
              </div>
            </div>
          )}
        </div>
      )}

      {!practice && pendingTemplate && (
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", background: "rgba(44,76,155,0.12)", border: "1px solid rgba(44,76,155,0.4)", borderRadius: 9, padding: "10px 12px", marginBottom: 14, fontSize: 12.5, color: "var(--text)" }}>
          <span style={{ flex: 1 }}>📋 Starting from <strong>{pendingTemplate.name}</strong>. Its blocks and drills are copied in when you create the practice.</span>
          <button onClick={() => setPendingTemplate(null)} style={smallBtn}>Don't use it</button>
        </div>
      )}
      {!practice && <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 14 }}>Create the practice first, then add blocks below.</div>}

      {practice && (
        <>
          {flaggedCount > 0 && (
            <div role="status" style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", background: warnBg, border: `1px solid ${warnLine}`, borderRadius: 9, padding: "9px 12px", marginBottom: 10, fontSize: 12.5, color: "var(--amber-text, #f0c96a)" }}>
              <span style={{ flex: 1, minWidth: 200 }}>
                ⚠ {flaggedCount === 1 ? "1 drill or station set has" : `${flaggedCount} drills or station sets have`} someone absent in {flaggedCount === 1 ? "its" : "their"} groups. Swap them out, or mark them present if they made it.
              </span>
              <button onClick={showFirstFlag} style={{ ...smallBtn, borderColor: warnLine, color: "var(--amber-text, #f0c96a)" }}>Show me</button>
              <button onClick={() => confirmGroups([...absentIds])}
                title="The groups are fine as they are. Clears these warnings; anyone marked out later brings them back."
                style={{ ...smallBtn, borderColor: warnLine, color: "var(--amber-text, #f0c96a)", fontWeight: 700 }}>✓ Groups are set</button>
            </div>
          )}
          {flaggedCount === 0 && confirmedOut.length > 0 && !isTemplate && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 11.5, color: "var(--muted)", marginBottom: 10 }}>
              <span>✓ Groups set with {confirmedOut.map(outName).join(", ")} out.</span>
              <button onClick={() => confirmGroups([])}
                style={{ background: "none", border: "none", padding: 0, fontSize: 11.5, color: "var(--royal)", cursor: "pointer", fontFamily: "inherit" }}>
                Show the warnings again
              </button>
            </div>
          )}

          {/* ── Today's plan, from the week plan (SQL 228) ── */}
          {practice && !isTemplate && (
            <PracticeTodayPlan
              practice={practice}
              spots={timedBlocks.flatMap(b => (segByBlock[b.id] ?? []).map(seg => {
                const first = (drillsBySeg[seg.id] ?? [])[0];
                const what = first ? (first.drill_id ? drillsById[first.drill_id]?.title : first.label) ?? "Drill" : "empty";
                const team = seg.roster_id ? rosters.find(r => r.id === seg.roster_id)?.name : null;
                return { key: `${b.id}|${seg.id}`, label: `${b.start}${team ? ` · ${team}` : ""} · ${what}` };
              }))}
              onAddOutline={async (key, words) => {
                const [blockId, segId] = key.split("|");
                const block = blocks.find(b => b.id === blockId);
                const seg = (segByBlock[blockId] ?? []).find(x => x.id === segId);
                if (!block || !seg) return false;
                return (await handleAddOutline(seg, block, words)) ?? false;
              }}
            />
          )}

          {/* ── Schedule table ── */}
          {/* On a phone (global.css, .pb-table) each drill becomes a card:
              the block's time on top, then the drill, notes, and Group and
              Coach side by side. No sideways scrolling. */}
          <div style={{ border: "1px solid var(--border)", borderRadius: 10, overflowX: "auto", marginBottom: 12 }}>
            <table className="pb-table" style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr style={{ background: "var(--surface)", textAlign: "left" }}>
                  <th style={{ padding: "8px 10px", fontSize: 11, color: "var(--muted)", width: 120 }}>Time</th>
                  <th style={{ padding: "8px 10px", fontSize: 11, color: "var(--muted)", width: "24%" }}>Drill</th>
                  <th style={{ padding: "8px 10px", fontSize: 11, color: "var(--muted)" }}>Notes</th>
                  <th style={{ padding: "8px 10px", fontSize: 11, color: "var(--muted)", width: 130 }}>Group</th>
                  <th style={{ padding: "8px 10px", fontSize: 11, color: "var(--muted)", width: 140 }}>Coach</th>
                </tr>
              </thead>
              <tbody>
                {timedBlocks.flatMap((block, blockIndex) => {
                  // Team sections in the practice's team order (Varsity, then JV).
                  const teamPos = (x: BlockSegment) => x.scope_type === "combined" ? -1 : rosterIds.indexOf(x.roster_id ?? "");
                  const segs = [...(segByBlock[block.id] ?? [])].sort((a, b) => teamPos(a) - teamPos(b));
                  const isSplit = segs.length > 1 || (segs.length === 1 && segs[0].scope_type === "roster");
                  const dataRowCount = segs.reduce((sum, s) => sum + (drillsBySeg[s.id] ?? []).length, 0);
                  const totalRows = Math.max(1, dataRowCount + segs.length);
                  let rowsRenderedSoFar = 0;

                  const timeCell = (
                    <td className="pb-time" rowSpan={totalRows} style={{ padding: "10px", paddingBottom: 46, position: "relative", verticalAlign: "top", borderRight: "1px solid var(--border)", borderTop: blockIndex > 0 ? "2px solid var(--border)" : undefined }}>
                      <div className="pb-time-inner" draggable={!touchScreen} onDragStart={() => handleBlockDragStart(block.id)} onDragOver={e => handleBlockDragOver(block.id, e)} onDragEnd={handleBlockDragEnd} style={{ cursor: touchScreen ? "default" : "grab" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 12, fontWeight: 700, color: "var(--gold-text)", whiteSpace: "nowrap" }}>
                          {!touchScreen && <span style={{ color: "var(--muted)" }}>⠿</span>} {block.start}–{block.end}{block.water_break ? " 💧" : ""}
                        </div>
                        {/* Phones: tap to move the block, no dragging. */}
                        {touchScreen && timedBlocks.length > 1 && (
                          <div className="pb-move">
                            <button aria-label="Move block up" disabled={blockIndex === 0} onClick={() => void moveBlockTo(block.id, blockIndex - 1)}>▲</button>
                            <button aria-label="Move block down" disabled={blockIndex === timedBlocks.length - 1} onClick={() => void moveBlockTo(block.id, blockIndex + 1)}>▼</button>
                            <select aria-label="Move this block to" value="" onChange={e => { const to = Number(e.target.value); e.target.value = ""; if (!Number.isNaN(to)) void moveBlockTo(block.id, to); }}>
                              <option value="" disabled>Move…</option>
                              {blockIndex !== 0 && <option value={0}>To the start</option>}
                              {timedBlocks.map((other, oi) => {
                                // "After X": lands right after that block once this one is lifted out.
                                if (other.id === block.id || oi === blockIndex - 1 || oi === timedBlocks.length - 1) return null;
                                const to = oi < blockIndex ? oi + 1 : oi;
                                return <option key={other.id} value={to}>After {blockName(other)}</option>;
                              })}
                              {blockIndex !== timedBlocks.length - 1 && <option value={timedBlocks.length - 1}>To the end</option>}
                            </select>
                          </div>
                        )}
                        {teamMarks[blockIndex]?.map((m, i) => (
                          <div key={i} style={{ fontSize: 10.5, fontWeight: 700, color: m.kind === "arrives" ? "var(--success-text)" : "var(--amber-text)", marginTop: 2, whiteSpace: "nowrap" }}>
                            {m.kind === "arrives" ? "→" : "←"} {m.team} {m.kind} {m.at}
                          </div>
                        ))}
                        <div style={{ display: "flex", gap: 4, alignItems: "center", marginTop: 4 }}>
                          <input type="number" min={1}
                            value={blockDurationDrafts[block.id] ?? String(block.duration_minutes)}
                            onChange={e => setBlockDurationDrafts(prev => ({ ...prev, [block.id]: e.target.value }))}
                            onBlur={e => {
                              const n = Math.max(1, parseInt(e.target.value) || block.duration_minutes);
                              setBlockDurationDrafts(prev => { const next = { ...prev }; delete next[block.id]; return next; });
                              handleBlockDuration(block, n);
                            }}
                            style={{ ...inputStyle, width: 40, padding: "2px 4px", fontSize: 11 }} />
                          <span style={{ fontSize: 9, color: "var(--muted)" }}>min</span>
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 6 }}>
                          {rosterIds.length > 1 && (
                            <button onClick={() => toggleSplitByTeam(block, isSplit)} style={{ ...smallBtn, fontSize: 9, padding: "3px 6px" }}>
                              {isSplit ? "Combine" : "Split"}
                            </button>
                          )}
                          <button onClick={() => handleDeleteBlock(block.id)} style={{ ...dangerSmallBtn, fontSize: 9, padding: "3px 6px" }}>Delete</button>
                          <button onClick={() => toggleWater(block)} title={block.water_break ? "Water break after this block (tap to remove)" : "Add a water break after this block"}
                            style={{ ...smallBtn, fontSize: 11, padding: "1px 6px", opacity: block.water_break ? 1 : 0.45, filter: block.water_break ? "none" : "grayscale(1)",
                              ...(block.water_break ? { borderColor: "#1f6fb2", background: "rgba(31,111,178,0.10)" } : {}) }}>💧</button>
                        </div>
                        {/* A new empty block right under this one, no scrolling or dragging. */}
                        <div className="pb-add-below">
                          <button onClick={() => void handleAddBlock(blockIndex + 1)} title="Add a new time block right after this one"
                            style={{ ...smallBtn, fontSize: 10.5, padding: "4px 8px", borderStyle: "dashed", whiteSpace: "nowrap" }}>+ New block</button>
                        </div>
                      </div>
                    </td>
                  );

                  const blockRows: JSX.Element[] = [];

                  segs.forEach(seg => {
                    const roster = seg.roster_id ? rosters.find(r => r.id === seg.roster_id) : null;
                    const drills = drillsBySeg[seg.id] ?? [];
                    const rowBg = roster ? hexToRgba(roster.color, 0.12) : "transparent";
                    const rowBorder = roster ? hexToRgba(roster.color, 0.35) : "var(--border)";

                    // A rotating block whose Station Groups hold someone out
                    // lights up every station in it, not just the button.
                    // One after another (SQL 232): numbered, each with its own
                    // times and its own groups, and no station rotation.
                    const seq = drills.length > 1 && isSequence(seg);
                    const seqT = seq ? sequenceTimes(block.start, drills.map(x => x.duration_minutes)) : [];
                    const seqTotal = drills.reduce((sum, x) => sum + x.duration_minutes, 0);
                    const blockOut = drills.length > 1 && !seq ? rotFlags[block.id] : undefined;
                    drills.forEach((d, di) => {
                      const prevD = seq && di > 0 ? drills[di - 1] : null;
                      const prevTitle = prevD ? (prevD.drill_id ? drillsById[prevD.drill_id]?.title ?? "the drill before" : prevD.label ?? "the drill before") : "";
                      const lit = !!(drillFlags[d.id] || blockOut);
                      const isVeryFirstRow = rowsRenderedSoFar === 0;
                      rowsRenderedSoFar++;
                      const gCount = groupCounts[d.id] ?? 0;
                      blockRows.push(
                        <tr key={d.id} id={`pb-drill-${d.id}`} className="pb-row" style={{
                          background: rowBg,
                          borderTop: isVeryFirstRow && blockIndex > 0 ? "2px solid var(--border)" : `1px solid ${rowBorder}` }}>
                          {isVeryFirstRow && timeCell}
                          <td className="pb-drill" style={{ padding: "10px", ...(lit ? { background: warnBg, boxShadow: `inset 4px 0 0 ${warnLine}` } : {}) }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                              {drills.length > 1 && (
                                <span className={touchScreen ? "pb-drill-arrows touch" : "pb-drill-arrows"} style={{ display: "flex", flexDirection: "column", gap: 1 }}>
                                  <span onClick={() => handleMoveDrill(seg.id, d.id, "up")} title="Move up"
                                    style={{ cursor: d.id === drills[0].id ? "default" : "pointer", opacity: d.id === drills[0].id ? 0.25 : 1, color: "var(--muted)", fontSize: 9, lineHeight: 1 }}>▲</span>
                                  <span onClick={() => handleMoveDrill(seg.id, d.id, "down")} title="Move down"
                                    style={{ cursor: d.id === drills[drills.length - 1].id ? "default" : "pointer", opacity: d.id === drills[drills.length - 1].id ? 0.25 : 1, color: "var(--muted)", fontSize: 9, lineHeight: 1 }}>▼</span>
                                </span>
                              )}
                              {seq && (
                                <span title={`Drill ${di + 1} of ${drills.length}, one after another`}
                                  style={{ flex: "0 0 auto", width: 18, height: 18, borderRadius: 9, background: "var(--royal)", color: "#fff", fontSize: 10.5, fontWeight: 800, display: "inline-flex", alignItems: "center", justifyContent: "center" }}>{di + 1}</span>
                              )}
                              {d.drill_id ? (
                                <span role="button" tabIndex={0} title="Open this drill"
                                  onClick={() => openDrillCard(d, block)}
                                  onKeyDown={e => { if (e.key === "Enter") openDrillCard(d, block); }}
                                  style={{ fontSize: 13, fontWeight: 600, cursor: "pointer" }}>{drillsById[d.drill_id]?.title ?? "Loading…"}</span>
                              ) : (
                                // An outline: just its words, made to stand out. Tap to pick the drill.
                                <span role="button" tabIndex={0} title="Outline: tap to pick the drill for it"
                                  onClick={() => setDrillPickerTarget({ segment: seg, block, replacing: d })}
                                  onKeyDown={e => { if (e.key === "Enter") setDrillPickerTarget({ segment: seg, block, replacing: d }); }}
                                  style={{ fontSize: 13, fontWeight: 800, textTransform: "uppercase", letterSpacing: 0.6, color: "var(--gold-text)", cursor: "pointer" }}>
                                  {d.label ?? "Outline"}
                                </span>
                              )}
                              <span onClick={() => openDrillDetails(d, block)} title="Edit" style={{ cursor: "pointer", color: "var(--muted)", fontSize: 12 }}>✎</span>
                              <span role="button" tabIndex={0} onClick={() => toggleFilm(d)} onKeyDown={e => { if (e.key === "Enter") toggleFilm(d); }}
                                title={d.film ? "Filming this drill (tap to stop)" : "Film this drill"}
                                style={{ cursor: "pointer", fontSize: 12, opacity: d.film ? 1 : 0.3, filter: d.film ? "none" : "grayscale(1)" }}>🎥</span>
                              <span onClick={() => handleDeleteDrill(d, block.id)} title="Remove" style={{ cursor: "pointer", color: "var(--danger-text)", fontSize: 12, marginLeft: "auto" }}>✕</span>
                            </div>
                            {blockOut && d.id === drills[0].id && (
                              <div style={{ fontSize: 11, fontWeight: 600, color: "var(--amber-text, #f0c96a)", marginTop: 3 }}>
                                ⚠ Station groups · out: {blockOut.out.join(", ")}
                              </div>
                            )}
                            {drillFlags[d.id] && (
                              <div style={{ fontSize: 11, fontWeight: 600, color: "var(--amber-text, #f0c96a)", marginTop: 3 }}>
                                ⚠ Out: {drillFlags[d.id].out.join(", ")}
                              </div>
                            )}
                            {(roster || (d.drill_id && d.label)) && (
                              <div style={{ fontSize: 10, color: roster ? roster.color : "var(--muted)", marginTop: 2, fontWeight: roster ? 700 : 400 }}>
                                {roster ? roster.name : d.label}
                              </div>
                            )}
                            <div style={{ display: "flex", alignItems: "center", gap: 4, marginTop: 4 }}>
                              <input type="number" min={1}
                                value={drillDurationDrafts[d.id] ?? String(d.duration_minutes)}
                                onChange={e => setDrillDurationDrafts(prev => ({ ...prev, [d.id]: e.target.value }))}
                                onBlur={e => {
                                  const n = Math.max(1, parseInt(e.target.value) || d.duration_minutes);
                                  setDrillDurationDrafts(prev => { const next = { ...prev }; delete next[d.id]; return next; });
                                  handleEditDrillDuration(d, block.id, n);
                                }}
                                style={{ ...inputStyle, width: 40, padding: "2px 4px", fontSize: 10 }} />
                              <span style={{ fontSize: 9, color: "var(--muted)" }}>min</span>
                              {seq && seqT[di] && (
                                <span style={{ fontSize: 10.5, fontWeight: 700, color: "var(--gold-text)", marginLeft: 4, whiteSpace: "nowrap" }}>{seqT[di].start}–{seqT[di].end}</span>
                              )}
                            </div>
                          </td>
                          <td className="pb-notes" style={{ padding: "10px", minWidth: 220, ...(lit ? { background: warnBg } : {}) }}>
                            <NotesBox
                              value={notesDrafts[d.id] ?? (d.goal_text ?? "")}
                              onChange={v => setNotesDrafts(prev => ({ ...prev, [d.id]: v }))}
                              onBlur={v => {
                                setNotesDrafts(prev => { const next = { ...prev }; delete next[d.id]; return next; });
                                handleEditNotes(d, block.id, v);
                              }}
                            />
                          </td>
                          <td className="pb-group" data-label="Group" style={{ padding: "10px", ...(lit ? { background: warnBg } : {}) }}>
                            {/* On a rotating block the station's rule IS the
                                grouping — whoever arrives gets split by it.
                                Offering a Groups button as well would be two
                                controls doing the same job, and the one that
                                pooled from the whole practice would be
                                wrong. */}
                            {/* Once a station carries a split rule, that rule
                                IS the grouping — and a Groups button beside
                                it would be a second way to do the same job,
                                with no way to tell which one the sheet was
                                going to use. The rule is shown instead;
                                the Stations dialog is where it's changed.
                                A drill with no rule keeps the button,
                                because then there's nothing else doing the
                                work. */}
                            {/* Rotating only means something with more than one
                                drill (stations) in the block. Every block is
                                rotating by default, which used to hide the
                                Groups button on single drills too. */}
                            {/* A drill with its own groups keeps the Groups
                                button even with a team rule: the rule then
                                means "teams in each group", set in that box. */}
                            {/* One after another: every drill has its own groups. */}
                            {/* Stations with Station Groups made: those ARE the groups,
                                so each station shows who's there instead of its own
                                "+ Groups" (a second way to do the same job). Splitting
                                a station ("2 teams") is in Station Groups; tapping the
                                label opens it. Groups a drill already had stay saved. */}
                            {(() => {
                              if (seq || drills.length < 2) return null;
                              const rotating = block.station_mode === "rotating";
                              const rot = rotMembersByBlock[block.id] ?? [];
                              const set = blocksWithStationGroups.has(block.id) || drills.some(x => (x.station_member_ids ?? []).length > 0);
                              if (!set) return null;
                              const letter = String.fromCharCode(65 + di);
                              const here = (d.station_member_ids ?? []).length + (d.station_tryout_member_ids ?? []).length;
                              const ruled = d.split_rule && d.split_rule !== "none";
                              const label = rotating
                                ? (di < rot.length ? `Group ${letter} starts here` : "No group starts here")
                                : here > 0 ? `Group ${letter} · ${here} player${here === 1 ? "" : "s"}` : "Nobody placed here";
                              const split = ruled ? (d.split_rule === "teams" ? `${d.split_n ?? 2} teams`
                                : d.split_rule === "size" ? `groups of ${d.split_n ?? 2}`
                                : `groups of exactly ${d.split_n ?? 2}`) : null;
                              return (
                                <button type="button" onClick={() => setStationsTarget({ segment: seg, drills, block })}
                                  title="Change in Station Groups"
                                  style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: "inherit", textAlign: "left",
                                    fontSize: 11, fontWeight: 600, color: "var(--royal-light)" }}>
                                  {label}{split ? ` · ${split}` : ""}
                                </button>
                              );
                            })() ?? (
                            !seq && ((block.station_mode === "rotating" && (drillsBySeg[seg.id] ?? []).length > 1)
                              || (d.split_rule && d.split_rule !== "none" && gCount === 0 && (d.station_member_ids ?? []).length + (d.station_tryout_member_ids ?? []).length > 0)) ? (
                              <span style={{ fontSize: 11, color: "var(--muted)" }}>
                                {d.split_rule === "teams" ? `${d.split_n ?? 2} teams`
                                  : d.split_rule === "size" ? `groups of ${d.split_n ?? 2}`
                                  : d.split_rule === "size_exact" ? `groups of exactly ${d.split_n ?? 2}`
                                  : "whole group"}
                              </span>
                            ) : (
                            <button onClick={() => openGroupingEditor(d, seg)}
                              style={drillFlags[d.id] ? { ...smallBtn, borderColor: warnLine, color: "var(--amber-text, #f0c96a)", background: warnBg }
                                // Grey until the groups are made, then blue.
                                : (gCount > 0 || (!seq && (d.station_member_ids ?? []).length + (d.station_tryout_member_ids ?? []).length > 0)) ? { ...smallBtn, ...doneBtn }
                                : smallBtn}>
                              {drillFlags[d.id] && drillFlags[d.id].groupsTotal > 0 ? `⚠ ${drillFlags[d.id].groupsOut} of ${drillFlags[d.id].groupsTotal} group${drillFlags[d.id].groupsTotal === 1 ? "" : "s"}` : drillFlags[d.id] ? "⚠ " : null}
                              {drillFlags[d.id] && drillFlags[d.id].groupsTotal > 0 ? null : <>
                              {/* With a station set but no groups yet, the
                                  station's headcount is the useful thing to
                                  show — otherwise the row gives no hint that
                                  anyone is assigned here at all. */}
                              {gCount > 0
                                ? `${gCount} group${gCount === 1 ? "" : "s"}${d.split_rule === "size" ? ` · teams of ${d.split_n ?? 2}`
                                    : d.split_rule === "size_exact" ? ` · teams of exactly ${d.split_n ?? 2}`
                                    : d.split_rule === "teams" ? ` · ${d.split_n ?? 2} teams each` : ""}`
                                : !seq && (d.station_member_ids ?? []).length + (d.station_tryout_member_ids ?? []).length > 0
                                  ? `${(d.station_member_ids ?? []).length + (d.station_tryout_member_ids ?? []).length} at station`
                                  : "+ Groups"}
                              </>}
                            </button>
                            ))}
                            {/* "Same as Blob off": the drill before's groups, one tap. */}
                            {seq && prevD && gCount === 0 && (groupCounts[prevD.id] ?? 0) > 0 && (
                              <button onClick={() => void handleSameAs(prevD, d, block.id)} title={`Copy the groups and teams from ${prevTitle}`}
                                style={{ ...smallBtn, display: "block", marginTop: 4, fontSize: 10.5, color: "var(--royal-light)", borderColor: "var(--royal)" }}>
                                ⧉ Same as {prevTitle}
                              </button>
                            )}
                          </td>
                          <td className="pb-coach" data-label="Coach" style={{ padding: "10px", ...(lit ? { background: warnBg } : {}) }}>
                            <button onClick={() => openCoachPicker(d, block)} style={smallBtn}>
                              {(() => {
                                const nameOf = (id: string) => coaches.find(c => c.id === id)?.name;
                                // Groups with their own coaches: "Houle (A) · Oliver (B)".
                                const byGroup = (groupCoachesByDrill[d.id] ?? []).filter(g => g.coach_ids.length);
                                if (byGroup.length) return byGroup.map(g => `${g.coach_ids.map(nameOf).filter(Boolean).join(" & ")} (${g.label.replace(/^Group /, "")})`).join(" · ");
                                return (d.coach_ids ?? []).length > 0
                                  ? d.coach_ids.map(nameOf).filter(Boolean).join(", ")
                                  : "+ Coach";
                              })()}
                            </button>
                          </td>
                        </tr>
                      );
                    });

                    const isVeryFirstRow = rowsRenderedSoFar === 0;
                    rowsRenderedSoFar++;
                    blockRows.push(
                      <tr key={`${seg.id}-add`} className="pb-row pb-addrow" style={{ borderTop: isVeryFirstRow && blockIndex > 0 ? "2px solid var(--border)" : "1px dashed var(--border)" }}>
                        {isVeryFirstRow && timeCell}
                        <td className="pb-add" colSpan={2} style={{ padding: "6px 10px", ...(blockOut ? { background: warnBg, boxShadow: `inset 4px 0 0 ${warnLine}` } : {}) }}>
                          <button onClick={() => handleAddDrill(seg, block)} style={{ ...smallBtn, fontSize: 11 }}>
                            + {roster ? `Add drill for ${roster.name}` : drills.length > 0 ? "Add station/drill" : "Add drill"}
                          </button>
                          {/* Adds a drill WITH its setup — note, coaches,
                              groups, station — instead of a fresh placement
                              you'd have to build again. */}
                          {outlineTarget === seg.id ? (
                            <span style={{ display: "inline-flex", gap: 6, marginLeft: 6, alignItems: "center" }}>
                              <input autoFocus value={outlineText} onChange={e => setOutlineText(e.target.value)} maxLength={60}
                                placeholder="e.g. Transition"
                                onKeyDown={e => { if (e.key === "Enter") handleAddOutline(seg, block); if (e.key === "Escape") { setOutlineTarget(null); setOutlineText(""); } }}
                                style={{ ...inputStyle, width: 170, padding: "4px 8px", fontSize: 12 }} />
                              <button onClick={() => handleAddOutline(seg, block)} style={{ ...smallBtn, fontSize: 11 }}>Add</button>
                              <button onClick={() => { setOutlineTarget(null); setOutlineText(""); }} style={{ ...smallBtn, fontSize: 11 }}>Cancel</button>
                            </span>
                          ) : (
                            <button onClick={() => { setOutlineTarget(seg.id); setOutlineText(""); }} title="Save a spot with just a label, and pick the drill later"
                              style={{ ...smallBtn, fontSize: 11, marginLeft: 6 }}>
                              + Outline
                            </button>
                          )}
                          <button onClick={() => setCopyTarget({ segment: seg, block, orderIndex: drills.length })}
                            style={{ ...smallBtn, fontSize: 11, marginLeft: 6 }}>
                            ⧉ From a past practice
                          </button>
                        </td>
                        {/* Sits in the Group column, under the drills' own
                            + Groups buttons — it's the tier above them, not
                            another way to add a drill. Only appears when the
                            segment has more than one drill, because that's
                            what makes them stations. */}
                        <td className="pb-stations" style={{ padding: "6px 10px", ...(blockOut ? { background: warnBg } : {}) }}>
                          {/* Two or more drills: stations (at the same time,
                              groups rotate) or one after another (same group). */}
                          {drills.length > 1 && (
                            <div className="pb-runmode" role="radiogroup" aria-label="How these drills run">
                              <button role="radio" aria-checked={!seq} className={!seq ? "on" : ""} onClick={() => void setRunMode(seg, "stations")}>Stations</button>
                              <button role="radio" aria-checked={seq} className={seq ? "on" : ""} onClick={() => void setRunMode(seg, "sequence")}>One after another</button>
                            </div>
                          )}
                          {seq && seqTotal !== block.duration_minutes && (
                            <div style={{ fontSize: 10.5, fontWeight: 600, color: "var(--amber-text, #f0c96a)", marginTop: 4 }}>
                              ⚠ Drills add up to {seqTotal} of {block.duration_minutes} min
                            </div>
                          )}
                          {drills.length > 1 && !seq && (
                            <button id={`pb-stations-${block.id}`} onClick={() => setStationsTarget({ segment: seg, drills, block })}
                              title={rotFlags[block.id] ? `Out: ${rotFlags[block.id].out.join(", ")}` : undefined}
                              style={{ ...((blocksWithStationGroups.has(block.id) || drills.some(d => (d.station_member_ids ?? []).length > 0))
                                         // Grey until the station groups are made, then blue.
                                         ? { background: "var(--royal)", color: "#fff", border: "1px solid var(--royal-light)" }
                                         : { background: "var(--surface2)", color: "var(--muted)", border: "1px solid var(--border)" }),
                                       borderRadius: 7, padding: "6px 10px", fontSize: 11, fontWeight: 700, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap",
                                       ...(rotFlags[block.id] ? { boxShadow: `0 0 0 2px ${warnLine}` } : {}) }}>
                              {rotFlags[block.id] && <>⚠ {rotFlags[block.id].groupsOut} group{rotFlags[block.id].groupsOut === 1 ? "" : "s"} · </>}
                              {/* Like a drill's "+ Groups": a + until it's set
                                  up, then a tick. */}
                              {(blocksWithStationGroups.has(block.id) || drills.some(d => (d.station_member_ids ?? []).length > 0))
                                ? <>Station Groups<span style={{ marginLeft: 5 }}>✓</span></>
                                : "+ Station Groups"}
                            </button>
                          )}
                        </td>
                        <td className="pb-empty" style={blockOut ? { background: warnBg } : undefined} />
                      </tr>
                    );
                  });

                  // 💧 after the block. A marker only: the next block's time doesn't move.
                  if (block.water_break) {
                    blockRows.push(
                      <tr key={`${block.id}-water`} className="pb-row">
                        <td colSpan={5} style={{ padding: "5px 12px", fontSize: 12, fontWeight: 700, color: "#1f6fb2", background: "rgba(31,111,178,0.08)", borderTop: "1px dashed rgba(31,111,178,0.4)" }}>
                          💧 Water break
                        </td>
                      </tr>
                    );
                  }
                  return blockRows;
                })}
              </tbody>
            </table>
          </div>

          <button onClick={() => void handleAddBlock()} style={{ ...secondaryBtn, width: "100%", padding: "10px", border: "1px dashed var(--border)" }}>
            + Add time block
          </button>

          {/* ── Totals ── */}
          <div style={{ marginTop: 14, display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
            <div style={{ fontSize: 13, color: "var(--text)" }}>Total: <strong style={{ color: "var(--gold-text)" }}>{formatDuration(total)}</strong></div>
            {rosterIds.length > 1 && (
              <div style={{ display: "flex", gap: 10, fontSize: 11, color: "var(--muted)" }}>
                {rosterIds.map(rid => {
                  const r = rosters.find(x => x.id === rid);
                  return <span key={rid}>{r?.name}: {formatDuration(colTotals[rid] ?? 0)}</span>;
                })}
                {columnsUnbalanced && <span style={{ color: "var(--gold-text)" }}>⚠ columns don't match</span>}
              </div>
            )}
          </div>

          {/* ── Coach notes: Film / Stats / General (SQL 233), coaches only ── */}
          {practice && !isTemplate && <CoachNotesBox practiceId={practice.id} />}
        </>
      )}

      {cardFor && cardFor.drill.drill_id && drillsById[cardFor.drill.drill_id] && (
        <DrillDetailCard
          drill={drillsById[cardFor.drill.drill_id]}
          diagram={cardDiagram}
          canManage
          canSend
          onClose={() => setCardFor(null)}
          onDiagramChanged={(drillId, play) => {
            setCardDiagram(play);
            setDrillsById(prev => prev[drillId] ? { ...prev, [drillId]: { ...prev[drillId], diagram_play_id: play.id } } : prev);
          }}
          actions={<button onClick={() => { const { drill, block } = cardFor; setCardFor(null); openDrillDetails(drill, block); }} style={smallBtn}>Edit</button>}
        />
      )}

      {editingDrillDetails && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", zIndex: 1200, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={() => setEditingDrillDetails(null)}>
          <div style={{ background: "var(--surface)", borderRadius: 16, width: "min(480px, 96vw)", maxHeight: "92vh", overflowY: "auto", padding: 20 }} onClick={e => e.stopPropagation()}>
            <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 18, color: "var(--title)", marginBottom: 10 }}>
              Edit — {editingDrillDetails.drill.drill_id ? (drillsById[editingDrillDetails.drill.drill_id]?.title ?? "Drill") : "Drill"}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {/* The drill itself: the Drill Library fields, right here. */}
              {drillForm && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: 12, borderRadius: 10, border: "1px solid var(--gold)", background: "rgba(240,192,64,0.08)", marginBottom: 4 }}>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 700, color: "var(--gold-text)" }}>The drill</div>
                    <div style={{ fontSize: 11.5, color: "var(--gold-text)" }}>Changes here update this drill everywhere it's used.</div>
                  </div>
                  <input value={drillForm.title} onChange={e => setDrillForm({ ...drillForm, title: e.target.value })} placeholder="Title" style={inputStyle} />
                  <textarea value={drillForm.description} onChange={e => setDrillForm({ ...drillForm, description: e.target.value })} placeholder="Description" rows={3} style={{ ...inputStyle, resize: "vertical" as const }} />
                  <div><VideoField value={drillForm.video_url} onChange={url => setDrillForm(f => f ? { ...f, video_url: url } : f)} style={{ ...inputStyle, width: "100%" }} /></div>
                  <select value={drillForm.category_name} style={inputStyle}
                    onChange={async e => {
                      if (e.target.value !== "__new__") { setDrillForm({ ...drillForm, category_name: e.target.value }); return; }
                      // "+ New category…": make it, then pick it for this drill.
                      const name = (window.prompt("New category name") ?? "").trim();
                      if (!name) return;
                      const { error } = await createPracticeDrillCategory(name);
                      if (error && !/already exists/i.test(error)) { alert(error); return; }
                      setDrillCategories(await getPracticeDrillCategories());
                      const match = drillCategories.find(c => c.name.toLowerCase() === name.toLowerCase())?.name ?? name;
                      setDrillForm(f => (f ? { ...f, category_name: match } : f));
                    }}>
                    <option value="">No category</option>
                    {drillForm.category_name && !drillCategories.some(c => c.name === drillForm.category_name) && <option value={drillForm.category_name}>{drillForm.category_name}</option>}
                    {drillCategories.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
                    <option value="__new__">+ New category…</option>
                  </select>
                  <TagChipPicker all={allDrillTags}
                    value={drillForm.tags.split(",").map(t => t.trim()).filter(Boolean)}
                    onChange={tags => setDrillForm({ ...drillForm, tags: tags.join(", ") })} />
                  <select value={drillForm.linked_play_id} onChange={e => setDrillForm({ ...drillForm, linked_play_id: e.target.value })} style={inputStyle}>
                    <option value="">No linked play</option>
                    {drillForm.linked_play_id && !linkPlays.some(p => p.id === drillForm.linked_play_id) && <option value={drillForm.linked_play_id}>Linked play</option>}
                    {linkPlays.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
                  </select>
                  <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "var(--text)" }}>
                    <input type="checkbox" checked={drillForm.is_competitive} onChange={e => setDrillForm({ ...drillForm, is_competitive: e.target.checked })} />
                    Somebody wins this drill
                    <span style={{ color: "var(--muted)", fontSize: 11 }}>— shows it in Practice Wins</span>
                  </label>
                </div>
              )}
              <div>
                <div style={fieldLabel}>Station/sub-label (optional)</div>
                <input value={detailsLabel} onChange={e => setDetailsLabel(e.target.value)} placeholder="e.g. Station 1, Guards" style={inputStyle} />
              </div>
              <button
                onClick={() => {
                  const seg = Object.entries(segByBlock).flatMap(([, segs]) => segs).find(s => (drillsBySeg[s.id] ?? []).some(d => d.id === editingDrillDetails.drill.id));
                  if (seg) { setDrillPickerTarget({ segment: seg, block: editingDrillDetails.block, replacing: editingDrillDetails.drill }); setEditingDrillDetails(null); }
                }}
                style={smallBtn}>
                Change which drill this is
              </button>
              <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                <button onClick={saveDrillDetails} style={primaryBtn}>Save</button>
                <button onClick={() => setEditingDrillDetails(null)} style={smallBtn}>Cancel</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {coachPickerTarget && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", zIndex: 1200, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={() => setCoachPickerTarget(null)}>
          <div style={{ background: "var(--surface)", borderRadius: 16, width: coachGroups?.length ? "min(480px, 96vw)" : "min(360px, 96vw)", maxHeight: "92vh", overflowY: "auto", padding: 20 }} onClick={e => e.stopPropagation()}>
            <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 18, color: "var(--title)", marginBottom: 10 }}>
              Coaches{coachPickerTarget.drill.drill_id && drillsById[coachPickerTarget.drill.drill_id] ? ` — ${drillsById[coachPickerTarget.drill.drill_id].title}` : ""}
            </div>
            {coachGroups && coachGroups.length > 0 && (
              <div style={{ marginBottom: 14 }}>
                <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 8 }}>
                  This drill has {coachGroups.length} group{coachGroups.length === 1 ? "" : "s"}. Give each a place and a coach.
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {coachGroups.map((g, gi) => (
                    <div key={g.id} style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 10, background: "var(--surface2)" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                        <span style={{ fontWeight: 700, fontSize: 13, minWidth: 64 }}>{g.label}</span>
                        <input value={g.location} placeholder="Where? e.g. Hoop 1"
                          onChange={e => setCoachGroups(prev => prev!.map((x, i) => i === gi ? { ...x, location: e.target.value } : x))}
                          style={{ ...inputStyle, flex: 1, padding: "6px 9px" }} />
                        <span style={{ fontSize: 11, color: "var(--muted)", whiteSpace: "nowrap" }}>{g.size} player{g.size === 1 ? "" : "s"}</span>
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                        {coaches.map(c => {
                          const on = g.coach_ids.includes(c.id);
                          return (
                            <button key={c.id} type="button"
                              onClick={() => setCoachGroups(prev => prev!.map((x, i) => i !== gi ? x
                                : { ...x, coach_ids: on ? x.coach_ids.filter(id => id !== c.id) : [...x.coach_ids, c.id] }))}
                              style={{ fontSize: 12, padding: "4px 10px", borderRadius: 999, cursor: "pointer", fontFamily: "inherit",
                                background: on ? "var(--royal)" : "var(--surface)", color: on ? "#fff" : "var(--text)",
                                border: on ? "1px solid var(--royal)" : "1px solid var(--border)" }}>
                              {on ? "✓ " : ""}{c.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
                <div style={{ fontSize: 11.5, color: "var(--muted)", margin: "12px 0 6px" }}>Whole drill (shown when no group has a coach):</div>
              </div>
            )}
            <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 220, overflowY: "auto", background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: 8, marginBottom: 12 }}>
              {coaches.map(c => (
                <label key={c.id} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, cursor: "pointer" }}>
                  <input type="checkbox" checked={coachSelection.has(c.id)}
                    onChange={() => setCoachSelection(prev => {
                      const next = new Set(prev);
                      if (next.has(c.id)) next.delete(c.id); else next.add(c.id);
                      return next;
                    })} />
                  {c.name}
                </label>
              ))}
              {coaches.length === 0 && <div style={{ fontSize: 11, color: "var(--muted)" }}>No coach accounts found.</div>}
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button onClick={saveCoachPicker} style={primaryBtn}>Save</button>
              <button onClick={() => setCoachPickerTarget(null)} style={smallBtn}>Cancel</button>
              {coachGroups && coachGroups.length === 0 && (() => {
                // No groups yet: split the drill first, then come back for coaches.
                const seg = (segByBlock[coachPickerTarget.block.id] ?? []).find(sg => sg.id === coachPickerTarget.drill.segment_id);
                return seg ? (
                  <button onClick={() => { const d = coachPickerTarget.drill; setCoachPickerTarget(null); void openGroupingEditor(d, seg); }}
                    style={{ ...smallBtn, marginLeft: "auto" }}>Make groups →</button>
                ) : null;
              })()}
            </div>
          </div>
        </div>
      )}

      {drillPickerTarget && (
        <PracticeDrillLibrary canManage={true} onPick={handlePickDrill} onClose={() => setDrillPickerTarget(null)} />
      )}

      {showTryoutPool && (
        <TryoutPoolManager
          seasonId={tryoutSeasonId}
          defaultRosterIds={rosterIds}
          rosters={rosters}
          onClose={() => setShowTryoutPool(false)}
          onChanged={refreshTryoutPool}
        />
      )}

      {showSaveTemplate && practice && (
        <SaveTemplateModal
          busy={savingTemplate}
          onClose={() => setShowSaveTemplate(false)}
          onSave={handleSaveAsTemplate}
        />
      )}

      {copyTarget && practice && (
        <CopyDrillPicker
          practiceId={practice.id}
          targetSegmentId={copyTarget.segment.id}
          orderIndex={copyTarget.orderIndex}
          attendeeIds={effectiveAttendees.map(p => p.id)}
          onClose={() => setCopyTarget(null)}
          onCopied={(msg: string) => { alert(msg); void refreshBlock(copyTarget.block.id); noteChange("Copy drill"); }}
        />
      )}

      {stationsTarget && (
        <StationsEditor
          block={stationsTarget.block}
          drills={stationsTarget.drills}
          attendees={sectionPool(stationsTarget.segment).base}
          borrowable={sectionPool(stationsTarget.segment).borrowable}
          borrowFrom={sectionPool(stationsTarget.segment).borrowFrom}
          tryoutIds={isTryout ? tryoutIds : undefined}
          outNames={Object.fromEntries([...absentIds].map(id => [id, outName(id)]))}
          rosters={rosters.map(r => ({ id: r.id, name: r.name }))}
          tryoutTeams={Object.fromEntries(tryoutPool.map(t => [t.id, t.roster_ids ?? []]))}
          tryoutProfile={Object.fromEntries(tryoutPool.filter(t => t.linked_profile_id).map(t => [t.id, t.linked_profile_id!]))}
          savedRosterIds={stationsTarget.segment.scope_type === "roster" && stationsTarget.segment.roster_id ? [stationsTarget.segment.roster_id] : rosterIds}
          onClose={() => { setStationsTarget(null); void loadStationGroupFlags(blocks.map(b => b.id)); noteChange("Stations"); }}
          onChanged={() => { void refreshBlock(stationsTarget.segment.block_id); void loadStationGroupFlags(blocks.map(b => b.id)); }}
        />
      )}

      {groupingTarget && (
        <GroupingEditor
          drill={groupingTarget.drill}
          teams={groupingTarget.segment.scope_type === "roster" || isTryout ? [] : rosters.filter(r => rosterIds.includes(r.id)).map(r => ({ id: r.id, name: r.name }))}
          attendees={(() => {
            const sec = sectionPool(groupingTarget.segment);
            // With a station split saved, this drill's groups come out of
            // that station's people (borrowed ones included, tagged) —
            // otherwise the whole section.
            // One after another: the whole section, every drill.
            const station = isSequence(groupingTarget.segment) ? [] : [
              ...(groupingTarget.drill.station_member_ids ?? []),
              ...(groupingTarget.drill.station_tryout_member_ids ?? []),
            ];
            if (!station.length) return sec.base;
            const tagged = sec.borrowable.map(p => ({ ...p, name: `${p.name} (${sec.borrowFrom})` }));
            return [...sec.base, ...tagged].filter(p => station.includes(p.id));
          })()}
          borrowable={(isSequence(groupingTarget.segment) || !(groupingTarget.drill.station_member_ids ?? []).length) ? sectionPool(groupingTarget.segment).borrowable : []}
          borrowFrom={sectionPool(groupingTarget.segment).borrowFrom}
          excusedIds={absentIds}
          outNames={Object.fromEntries([...absentIds].map(id => [id, outName(id)]))}
          rosterId={
            groupingTarget.segment.scope_type === "roster" && groupingTarget.segment.roster_id
              ? groupingTarget.segment.roster_id
              : rosterIds[0] ?? null
          }
          tryoutIds={isTryout ? tryoutIds : undefined}
          onGroupingsChanged={() => refreshSavedGroupings(
            groupingTarget.segment.scope_type === "roster" && groupingTarget.segment.roster_id
              ? [groupingTarget.segment.roster_id]
              : rosterIds
          )}
          savedGroupings={
            groupingTarget.segment.scope_type === "roster" && groupingTarget.segment.roster_id
              ? savedGroupingsCache[groupingTarget.segment.roster_id] ?? []
              : rosterIds.flatMap(id => savedGroupingsCache[id] ?? [])
          }
          sameAs={(() => {
            // The drill before this one, when they run one after another and it has groups.
            const seg = (segByBlock[groupingTarget.segment.block_id] ?? []).find(x => x.id === groupingTarget.segment.id) ?? groupingTarget.segment;
            const list = drillsBySeg[seg.id] ?? [];
            if (!isSequence(seg) || list.length < 2) return null;
            const i = list.findIndex(x => x.id === groupingTarget.drill.id);
            const prev = i > 0 ? list[i - 1] : null;
            if (!prev || !(groupCounts[prev.id] ?? 0)) return null;
            return { id: prev.id, title: prev.drill_id ? drillsById[prev.drill_id]?.title ?? "the drill before" : prev.label ?? "the drill before" };
          })()}
          onClose={() => { setGroupingTarget(null); noteChange("Groups"); }}
          onChanged={() => {
            getGroupCountsForDrills([groupingTarget.drill.id]).then(counts => {
              setGroupCounts(prev => ({ ...prev, [groupingTarget.drill.id]: counts[groupingTarget.drill.id] ?? 0 }));
            });
            void loadGroupCoaches([groupingTarget.drill.id]);
          }}
        />
      )}
    </div>
  );
}

const fieldLabel: React.CSSProperties = { fontSize: 11, color: "var(--muted)", marginBottom: 4 };
const inputStyle: React.CSSProperties = {
  background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8,
  padding: "7px 10px", color: "var(--text)", fontSize: 12, fontFamily: "inherit", outline: "none",
};
const primaryBtn: React.CSSProperties = {
  background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "8px 16px",
  fontSize: 12, fontWeight: 600, fontFamily: "inherit", cursor: "pointer",
};
const secondaryBtn: React.CSSProperties = {
  background: "var(--surface2)", color: "var(--muted)", border: "1px solid var(--border)", borderRadius: 8,
  padding: "8px 16px", fontSize: 12, fontFamily: "inherit", cursor: "pointer",
};
const dangerBtn: React.CSSProperties = {
  background: "rgba(226,75,74,0.1)", color: "var(--danger-text)", border: "1px solid rgba(226,75,74,0.3)", borderRadius: 8,
  padding: "8px 16px", fontSize: 12, fontWeight: 600, fontFamily: "inherit", cursor: "pointer",
};
/** A Groups button whose groups are made. */
const doneBtn: React.CSSProperties = { background: "var(--royal)", color: "#fff", borderColor: "var(--royal-light)" };
const smallBtn: React.CSSProperties = {
  background: "var(--surface2)", border: "1px solid var(--border)", color: "var(--muted)", borderRadius: 6,
  padding: "5px 10px", fontSize: 11, fontFamily: "inherit", cursor: "pointer",
};
const dangerSmallBtn: React.CSSProperties = {
  background: "rgba(226,75,74,0.08)", border: "1px solid rgba(226,75,74,0.2)", color: "var(--danger-text)", borderRadius: 6,
  padding: "3px 8px", fontSize: 11, fontFamily: "inherit", cursor: "pointer",
};
