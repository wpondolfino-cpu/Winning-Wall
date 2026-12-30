// src/components/scouting/ScoutSheetBuilder.tsx
import { useState, useEffect, useCallback, useRef } from "react";
import { useHelpTopic } from "../../lib/help";
import {
  ScoutSheet, ScoutPlayer, ScoutMarker, SCOUT_MARKERS,
  ScoutOffenseSet, ScoutSpecial, DefenseSlot,
  getScoutSheet, updateScoutSheet,
  getScoutPlayers, createScoutPlayer, updateScoutPlayer, deleteScoutPlayer, rosterGroup, ROSTER_GROUP_LABEL, sortRoster,
  getOffenseSets, createOffenseSet, updateOffenseSet, deleteOffenseSet,
  getSpecials, createSpecial, updateSpecial, deleteSpecial,
  getDefenseSections, upsertDefenseSection,
  getScoutSheetPrintContext,
} from "../../lib/scoutSheets";
import { getRoster, RosterPlayer, getMyPlays, Play } from "../../lib/plays";
import { inputStyle } from "../../lib/inputStyle";
import ChipSection from "../shared/ChipSection";
import DefenseSection, { DefenseSectionData, emptyDefenseData } from "./DefenseSection";
import CallEntryCard from "./CallEntryCard";
import ScoutSheetPrintView from "./ScoutSheetPrintView";
import QuizManager from "../quizzes/QuizManager";
import PlayerQuizList from "../quizzes/PlayerQuizList";
import { getMyQuizzes, MyQuiz } from "../../lib/quizzes";
import { isScoutSheetEmpty, getPreviousSheetForOpponent, copyScoutSheetInto, getTeamTags, TeamTag } from "../../lib/scoutSheets";
import { formatDateOnly } from "../../lib/schedule";
import { cleanNote } from "../../lib/plays";
import RosterPasteModal from "./RosterPasteModal";
import { SheetFilmButtons, SheetFilmPanelView, type SheetFilmPanel } from "../film/SheetFilm";
import { OFF_STRENGTH_STARTERS, PLAN_TO_GUARD_STARTERS, DEF_STRENGTH_STARTERS, PLAN_TO_ATTACK_STARTERS, TEAM_OFF_STRENGTH_STARTERS, PRESS_OPTS, PRESS_PLAN_OPTS, BLOB_SLOB_D_OPTS, BLOB_SLOB_D_PLAN_OPTS } from "../../lib/scoutOptions";

interface Props {
  scoutSheetId: string;
  canManage: boolean; // false = read-only player view
  onClose: () => void;
  /** Coaches: opens Watch & scout (film beside this sheet). */
  onWatchAndScout?: (opponentName: string, filmUrl?: string | null) => void;
  /**
   * Inside Watch & scout's side panel: no popup frame, and one section at a
   * time from a menu (with Prev / Next) instead of the row of tabs.
   */
  embedded?: boolean;
  /** Bump it to reload the sheet (Watch & scout: a set was made from the clip bar). */
  reloadSignal?: number;
}

const MARKER_ICON: Record<ScoutMarker, string> = { star: "⭐", dart: "🎯", turtle: "🐢" };

export default function ScoutSheetBuilder({ scoutSheetId, canManage, onClose, onWatchAndScout, embedded = false, reloadSignal = 0 }: Props) {
  // While this screen is open, the header ? opens its help.
  useHelpTopic("scoutsheet");
  const [sheet, setSheet] = useState<ScoutSheet | null>(null);
  const [tab, setTab] = useState<"roster" | "offense" | "defense" | "specials" | "keys" | "print" | "quiz">("roster");
  // 🎬 Games / ▶ Clips under the header.
  const [filmPanel, setFilmPanel] = useState<SheetFilmPanel>(null);
  const [players, setPlayers] = useState<ScoutPlayer[]>([]);
  const [roster, setRoster] = useState<RosterPlayer[]>([]);
  const [offenseSets, setOffenseSets] = useState<ScoutOffenseSet[]>([]);
  const [specials, setSpecials] = useState<ScoutSpecial[]>([]);
  // Offense set / Special changes waiting to save (saveSoon, below).
  const setTimers = useRef<Record<string, number>>({});
  const setPending = useRef<Record<string, Record<string, unknown>>>({});
  const setInFlight = useRef<Record<string, Record<string, unknown>>>({});
  const [myPlays, setMyPlays] = useState<Play[]>([]);
  const [primaryData, setPrimaryData] = useState<DefenseSectionData>(emptyDefenseData);
  const [secondaryData, setSecondaryData] = useState<DefenseSectionData>(emptyDefenseData);
  const [pressChips, setPressChips] = useState<string[]>([]);
  const [pressPlan, setPressPlan] = useState<string[]>([]);
  const [blobSlobDChips, setBlobSlobDChips] = useState<string[]>([]);
  const [blobSlobDPlan, setBlobSlobDPlan] = useState<string[]>([]);
  const [opponentName, setOpponentName] = useState("Opponent");
  const [gameDate, setGameDate] = useState<string | null>(null);
  // The game's team. undefined = not loaded yet; null = a game with no team.
  const [sheetRosterId, setSheetRosterId] = useState<string | null | undefined>(undefined);
  const [team, setTeam] = useState<TeamTag | null>(null);
  const [newName, setNewName] = useState("");
  const [pasting, setPasting] = useState(false);   // 📋 Paste roster
  const [detailPlayerId, setDetailPlayerId] = useState<string | null>(null);
  // Players: this sheet's quiz, for the button at the top of the sheet.
  const [myQuiz, setMyQuiz] = useState<MyQuiz | null>(null);
  // Coaches: on an empty sheet, offer to copy the last sheet against this
  // opponent (sheets are now created the moment a game's Scout sheet is
  // opened, so this replaces the old "duplicate from previous" choice).
  const [copySource, setCopySource] = useState<{ id: string; game_date: string | null } | null>(null);
  const [copying, setCopying] = useState(false);

  const load = useCallback(async () => {
    const [s, p, r, sets, specialsData, plays, defense] = await Promise.all([
      getScoutSheet(scoutSheetId), getScoutPlayers(scoutSheetId), getRoster(),
      getOffenseSets(scoutSheetId), getSpecials(scoutSheetId), canManage ? getMyPlays() : Promise.resolve([]),
      getDefenseSections(scoutSheetId),
    ]);
    setSheet(s);
    setPlayers(p);
    setRoster(r);
    // Keep anything typed but not saved yet (see saveSoon) when the sheet reloads.
    setOffenseSets(sets.map(x => ({ ...x, ...(setInFlight.current[`set:${x.id}`] ?? {}), ...(setPending.current[`set:${x.id}`] ?? {}) })));
    setSpecials(specialsData.map(x => ({ ...x, ...(setInFlight.current[`special:${x.id}`] ?? {}), ...(setPending.current[`special:${x.id}`] ?? {}) })));
    setMyPlays(plays);
    const bySlot: Record<string, any> = {};
    defense.forEach(d => { bySlot[d.slot] = d.data; });
    setPrimaryData({ ...emptyDefenseData, ...bySlot.primary });
    setSecondaryData({ ...emptyDefenseData, ...bySlot.secondary });
    setPressChips(bySlot.press?.chips ?? []);
    setPressPlan(bySlot.press?.plan ?? []);
    setBlobSlobDChips(bySlot.blob_slob_d?.chips ?? []);
    setBlobSlobDPlan(bySlot.blob_slob_d?.plan ?? []);
    if (s) {
      const ctx = await getScoutSheetPrintContext(s.game_id, s.opponent_id);
      setOpponentName(ctx.opponentName);
      setGameDate(ctx.gameDate);
      setSheetRosterId(ctx.rosterId);
      setTeam(ctx.rosterId ? (await getTeamTags()).find(t => t.id === ctx.rosterId) ?? null : null);
    }
  }, [scoutSheetId, canManage]);

  useEffect(() => { load().catch(console.error); }, [load]);
  useEffect(() => { if (reloadSignal) load().catch(console.error); }, [reloadSignal]);

  // Reloaded whenever the player leaves the Quiz tab, so the button shows
  // their score straight after they finish.
  useEffect(() => {
    if (canManage || tab === "quiz") return;
    getMyQuizzes()
      .then(list => setMyQuiz(list.find(q => q.scout_sheet_id === scoutSheetId) ?? null))
      .catch(() => setMyQuiz(null));
  }, [canManage, scoutSheetId, tab]);

  async function addPlayer() {
    if (!newName.trim()) return;
    await createScoutPlayer(scoutSheetId, newName.trim());
    setNewName("");
    load();
  }

  /**
   * A change that isn't typed — a dropdown, a chip, a toggle.
   *
   * Reloading after the write is fine here because the value can't be
   * mid-edit. It is NOT fine for a text field: every keystroke would
   * write, reload, and hand the input a value from the server while you
   * were still typing into it, which drops and reorders characters. Typed
   * fields go through patchPlayerTyped instead.
   */
/** Positions, as a scout sheet uses them. */
const POSITIONS = ["PG", "SG", "SF", "PF", "C", "G", "F", "G/F", "F/C"];
const GRADES = ["9", "10", "11", "12"];

/** Height is stored as one string — "6'2" — but typed as two numbers. */
function splitHeight(h: string | null | undefined): { ft: string; inch: string } {
  // "6'1", and also "'1" -- inches typed before the feet (the feet box
  // still empty) used to be dropped the moment you typed them.
  const m = (h ?? "").match(/^\s*(\d*)\D+(\d+)\D*$/);
  if (m) return { ft: m[1], inch: m[2] };
  // Also matches "6'" and "6 ft" — the half-typed state you pass through
  // after filling the feet box but before the inches box. Without it,
  // typing the feet and then the inches loses the feet.
  const single = (h ?? "").match(/^\s*(\d+)\D*$/);
  return single ? { ft: single[1], inch: "" } : { ft: "", inch: "" };
}
function joinHeight(ft: string, inch: string): string {
  if (!ft && !inch) return "";
  if (!inch) return `${ft}'`;
  return `${ft}'${inch}`;
}

  // "Saving… / ✓ Saved": everything on the sheet saves by itself as you go;
  // this shows it did (and says so if a save fails).
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const pendingSaves = useRef(0);
  function track<T>(p: Promise<T>): Promise<T> {
    pendingSaves.current++;
    setSaveState("saving");
    return p.then(
      v => { pendingSaves.current = Math.max(0, pendingSaves.current - 1); if (!pendingSaves.current) setSaveState("saved"); return v; },
      e => { pendingSaves.current = Math.max(0, pendingSaves.current - 1); setSaveState("error"); throw e; },
    );
  }
  const saveNote = (
    <span aria-live="polite" style={{ fontSize: 12, fontWeight: 600, whiteSpace: "nowrap",
      color: saveState === "error" ? "var(--danger-text, #c0392b)" : saveState === "saved" ? "var(--success-text, #2f9e5a)" : "var(--muted)" }}>
      {saveState === "saving" ? "Saving…" : saveState === "saved" ? "✓ Saved" : saveState === "error" ? "⚠ Couldn't save. Check your connection" : "Changes save automatically"}
    </span>
  );

  async function patchPlayer(id: string, patch: Partial<ScoutPlayer>) {
    await track(updateScoutPlayer(id, patch as any));
    load();
  }

  /**
   * A typed change: shown immediately, saved shortly after, never
   * reloaded underneath you.
   *
   * The local copy is what the input reads from while it has focus, so
   * the cursor stays where you put it and nothing round-trips mid-word.
   */
  const [playerDraft, setPlayerDraft] = useState<Record<string, Partial<ScoutPlayer>>>({});
  const typingTimers = useRef<Record<string, number>>({});

  function patchPlayerTyped(id: string, patch: Partial<ScoutPlayer>) {
    setSaveState("saving");
    setPlayerDraft(d => ({ ...d, [id]: { ...(d[id] ?? {}), ...patch } }));
    if (typingTimers.current[id]) window.clearTimeout(typingTimers.current[id]);
    typingTimers.current[id] = window.setTimeout(async () => {
      const pending = { ...(playerDraftRef.current[id] ?? {}) } as Record<string, unknown>;
      try { await track(updateScoutPlayer(id, pending as any)); } catch { return; /* "Couldn't save" shows; the draft stays */ }
      // The saved values become the player's own...
      // (re-sorted, so a new jersey number moves the player into place)
      setPlayers(ps => sortRoster(ps.map(p => p.id === id ? { ...p, ...pending } as ScoutPlayer : p)));
      // ...and only the parts of the draft that were saved are dropped. Anything
      // typed while the save was on its way stays (it used to be thrown away,
      // and the box jumped back -- words disappeared). No reload: that could
      // bring back the older text too.
      setPlayerDraft(d => {
        const cur = d[id] as Record<string, unknown> | undefined;
        if (!cur) return d;
        const rest: Record<string, unknown> = { ...cur };
        for (const k of Object.keys(pending)) if (rest[k] === pending[k]) delete rest[k];
        const next = { ...d };
        if (Object.keys(rest).length) next[id] = rest as Partial<ScoutPlayer>; else delete next[id];
        return next;
      });
    }, 600);
  }

  // The timer closes over its own copy, so the latest draft has to be
  // reachable from outside React's render cycle.
  const playerDraftRef = useRef<Record<string, Partial<ScoutPlayer>>>({});
  useEffect(() => { playerDraftRef.current = playerDraft; }, [playerDraft]);

  /** What a field should show: the draft if one is pending, else saved. */
  function shownValue<K extends keyof ScoutPlayer>(p: ScoutPlayer, key: K): ScoutPlayer[K] {
    const draft = playerDraft[p.id];
    return (draft && key in draft ? (draft as any)[key] : p[key]);
  }

  async function toggleMarker(p: ScoutPlayer, marker: ScoutMarker) {
    const has = p.markers.includes(marker);
    let next = has ? p.markers.filter(m => m !== marker) : [...p.markers, marker];
    if (next.length > 2) next = next.slice(-2); // cap at 2
    await patchPlayer(p.id, { markers: next });
  }

  function toggleChip(p: ScoutPlayer, field: "offensive_strengths" | "plan_to_guard" | "defensive_strengths" | "plan_to_attack", value: string) {
    const current = p[field];
    const next = current.includes(value) ? current.filter(v => v !== value) : [...current, value];
    patchPlayer(p.id, { [field]: next } as any);
  }

  const detailPlayer = players.find(p => p.id === detailPlayerId) ?? null;

  async function toggleTeamStrength(value: string) {
    if (!sheet) return;
    const current = sheet.team_offensive_strengths ?? [];
    const next = current.includes(value) ? current.filter(v => v !== value) : [...current, value];
    await track(updateScoutSheet(sheet.id, { team_offensive_strengths: next }));
    load();
  }

  async function addSet() {
    await createOffenseSet(scoutSheetId, "New set");
    load();
  }
  // Offense sets and Specials: show the change at once and save it a moment
  // after you stop typing. (Saving + reloading the sheet on every key kept
  // only the first letter of a set name or description.)
  function saveSoon(key: string, id: string, patch: Record<string, unknown>, write: (id: string, p: any) => Promise<unknown>) {
    setSaveState("saving");
    setPending.current[key] = { ...(setPending.current[key] ?? {}), ...patch };
    if (setTimers.current[key]) window.clearTimeout(setTimers.current[key]);
    setTimers.current[key] = window.setTimeout(() => {
      const pending = setPending.current[key];
      delete setPending.current[key]; delete setTimers.current[key];
      if (!pending) return;
      // While it's on its way, a reload still shows it (see load()).
      setInFlight.current[key] = { ...(setInFlight.current[key] ?? {}), ...pending };
      track(write(id, pending))
        .then(() => { if (setInFlight.current[key] && Object.keys(pending).every(k => setInFlight.current[key][k] === pending[k])) delete setInFlight.current[key]; })
        .catch(() => { /* shown as "Couldn't save" */ });
    }, 600);
  }
  function patchSet(id: string, patch: Partial<ScoutOffenseSet>) {
    setOffenseSets(list => list.map(x => x.id === id ? { ...x, ...patch } : x));
    saveSoon(`set:${id}`, id, patch as Record<string, unknown>, updateOffenseSet);
  }
  async function removeSet(id: string) {
    await deleteOffenseSet(id);
    load();
  }

  async function addSpecialEntry(kind: "blob" | "slob") {
    await createSpecial(scoutSheetId, kind, kind === "blob" ? "New BLOB" : "New SLOB");
    load();
  }
  function patchSpecialEntry(id: string, patch: Partial<ScoutSpecial>) {
    setSpecials(list => list.map(x => x.id === id ? { ...x, ...patch } : x));
    saveSoon(`special:${id}`, id, patch as Record<string, unknown>, updateSpecial);
  }
  async function removeSpecialEntry(id: string) {
    await deleteSpecial(id);
    load();
  }

  const keyInputRefs = useRef<Record<number, HTMLInputElement | null>>({});
  async function saveKeys(next: string[]) {
    if (!sheet) return;
    setSheet({ ...sheet, keys_to_game: next });
    await track(updateScoutSheet(sheet.id, { keys_to_game: next }));
  }
  function addKey() {
    if (!sheet || sheet.keys_to_game.length >= 5) return;
    saveKeys([...sheet.keys_to_game, ""]);
  }
  function updateKey(i: number, value: string) {
    if (!sheet) return;
    const next = [...sheet.keys_to_game];
    next[i] = value;
    saveKeys(next);
  }
  function removeKey(i: number) {
    if (!sheet) return;
    saveKeys(sheet.keys_to_game.filter((_, idx) => idx !== i));
  }
  /**
   * Bold something, without making you select it first.
   *
   * The old version only handled a selection: type a word, click B with
   * the caret sitting after it, and you'd get "pressure **word**" — then
   * you'd delete the placeholder and retype what you meant. Which is
   * exactly the work the button was supposed to save.
   *
   * So: a selection wins, then the word the caret is in or next to, then
   * the last word in the field. The placeholder is only for an empty box,
   * and even then it's selected afterwards so typing replaces it.
   */
  function wrapKeyBold(i: number) {
    if (!sheet) return;
    const el = keyInputRefs.current[i];
    const val = sheet.keys_to_game[i] ?? "";

    let start = el?.selectionStart ?? null;
    let end = el?.selectionEnd ?? null;

    if (start == null || end == null || start === end) {
      const caret = start ?? val.length;
      // The word the caret is inside, or touching on either side.
      let a = caret, b = caret;
      while (a > 0 && !/\s/.test(val[a - 1])) a--;
      while (b < val.length && !/\s/.test(val[b])) b++;
      if (a === b) {
        // Between words or at the end — take the last word instead.
        const trimmed = val.replace(/\s+$/, "");
        const lastSpace = trimmed.lastIndexOf(" ");
        if (trimmed.length > 0) { a = lastSpace + 1; b = trimmed.length; }
      }
      start = a; end = b;
    }

    if (start === end) {
      // Nothing to bold — leave a placeholder and select it so the next
      // keystroke replaces it rather than landing beside it.
      const next = val + (val && !val.endsWith(" ") ? " " : "") + "**word**";
      updateKey(i, next);
      const from = next.length - 8, to = next.length;
      requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(from + 2, to - 2); });
      return;
    }

    const chosen = val.slice(start, end);
    // Clicking B on something already bold takes the asterisks off again.
    const already = chosen.startsWith("**") && chosen.endsWith("**") && chosen.length > 4;
    const wider = val.slice(Math.max(0, start - 2), end + 2);
    const wrappedOutside = wider.startsWith("**") && wider.endsWith("**") && start >= 2;

    if (already) {
      updateKey(i, val.slice(0, start) + chosen.slice(2, -2) + val.slice(end));
      return;
    }
    if (wrappedOutside) {
      updateKey(i, val.slice(0, start - 2) + chosen + val.slice(end + 2));
      return;
    }
    updateKey(i, val.slice(0, start) + "**" + chosen + "**" + val.slice(end));
  }

  async function saveDefenseSlot(slot: DefenseSlot, data: any) {
    await track(upsertDefenseSection(scoutSheetId, slot, data));
  }
  function savePrimary(next: DefenseSectionData) { setPrimaryData(next); saveDefenseSlot("primary", next); }
  function saveSecondary(next: DefenseSectionData) { setSecondaryData(next); saveDefenseSlot("secondary", next); }
  function toggleArr(arr: string[], v: string) { return arr.includes(v) ? arr.filter(x => x !== v) : [...arr, v]; }
  function togglePressChip(v: string) { const next = toggleArr(pressChips, v); setPressChips(next); saveDefenseSlot("press", { chips: next, plan: pressPlan }); }
  function togglePressPlan(v: string) { const next = toggleArr(pressPlan, v); setPressPlan(next); saveDefenseSlot("press", { chips: pressChips, plan: next }); }
  function toggleBlobSlobDChip(v: string) { const next = toggleArr(blobSlobDChips, v); setBlobSlobDChips(next); saveDefenseSlot("blob_slob_d", { chips: next, plan: blobSlobDPlan }); }
  function toggleBlobSlobDPlan(v: string) { const next = toggleArr(blobSlobDPlan, v); setBlobSlobDPlan(next); saveDefenseSlot("blob_slob_d", { chips: blobSlobDChips, plan: next }); }

  async function togglePublished() {
    if (!sheet) return;
    const next = sheet.status === "published" ? "draft" : "published";
    if (next === "draft" && !window.confirm("Unpublish this scout sheet? Players won't be able to open it until you publish it again. Its quiz is separate and stays as it is.")) return;
    await track(updateScoutSheet(sheet.id, { status: next }));
    setSheet({ ...sheet, status: next });
  }

  // Checked once per sheet. Empty = nothing on any tab yet.
  const sheetOpponentId = sheet?.opponent_id ?? null;
  useEffect(() => {
    setCopySource(null);
    if (!canManage || !sheetOpponentId || sheetRosterId === undefined) return;
    let cancelled = false;
    (async () => {
      try {
        if (!(await isScoutSheetEmpty(scoutSheetId))) return;
        const prev = await getPreviousSheetForOpponent(sheetOpponentId, scoutSheetId, sheetRosterId);
        if (!cancelled) setCopySource(prev);
      } catch { /* the banner is a convenience; never block the sheet */ }
    })();
    return () => { cancelled = true; };
  }, [canManage, scoutSheetId, sheetOpponentId, sheetRosterId]);

  async function copyFromPrevious() {
    if (!copySource) return;
    setCopying(true);
    try {
      await copyScoutSheetInto(copySource.id, scoutSheetId);
      setCopySource(null);
      await load();
    } catch (e: any) {
      window.alert(e?.message ?? "Couldn't copy that sheet — try again.");
    } finally {
      setCopying(false);
    }
  }

  // Narrow screens (phones) get the roster's three-line rows too.
  const [narrowScreen, setNarrowScreen] = useState(() => typeof window !== "undefined" && window.innerWidth < 760);
  useEffect(() => {
    const onResize = () => setNarrowScreen(window.innerWidth < 760);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const compactRows = embedded || narrowScreen;

  if (!sheet) return <div style={{ padding: 24 }}>Loading…</div>;

  // Sections, in order. The side panel leaves out Print and Quiz (they need the whole screen).

  const SECTIONS = (embedded
    ? ["roster", "offense", "defense", "specials", "keys"]
    : ["roster", "offense", "defense", "specials", "keys", "print", "quiz"]) as (typeof tab)[];
  const sectionName = (t: typeof tab) => t === "keys" ? "Keys to the Game" : t === "roster" ? "Roster" : t.charAt(0).toUpperCase() + t.slice(1);
  const at = Math.max(0, SECTIONS.indexOf(tab));

  // Watch & scout: the page frame comes from the panel, not a popup.
  // (A plain function, not a component: a component made here would be a
  // new type every render and remount the sheet -- losing your cursor.)
  // Roster rows beside the film or on a phone: each part has a named spot in
  // a three-line grid instead of one long row.
  const area = (a: string): React.CSSProperties => (compactRows ? { gridArea: a } : {});
  const wrap = (children: React.ReactNode) => embedded
    ? <div style={{ padding: "10px 12px 14px" }}>{children}</div>
    : (
      <div className="modal-overlay open" onClick={onClose}>
        <div className="log-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 720, width: "95%" }}>
          <button className="modal-close" onClick={onClose}>✕</button>
          {children}
        </div>
      </div>
    );

  return wrap(
    <>

        {/* Which game this is: varsity and JV often play the same team on
            the same night, so the team is shown in its colour. */}
        {!embedded && <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", margin: "0 28px 12px 0" }}>
          <span style={{ fontWeight: 700, fontSize: 16 }}>{opponentName}</span>
          {gameDate && <span style={{ fontSize: 12, color: "var(--muted)" }}>{formatDateOnly(gameDate)}</span>}
          {team && (
            <span style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 999,
              background: team.color, color: "#fff" }}>{team.name}</span>
          )}
          <SheetFilmButtons canManage={canManage && !!onWatchAndScout} open={filmPanel} onOpen={setFilmPanel} />
        </div>}
        {!embedded && (
          <SheetFilmPanelView team={opponentName} panel={filmPanel} canManage={canManage} onClose={() => setFilmPanel(null)}
            onOpenGame={url => { setFilmPanel(null); onWatchAndScout?.(opponentName, url); }} />
        )}

        {/* Players: a clear way into this scout's quiz, so it isn't hidden
            behind the last tab. Only shown when they have one. */}
        {!canManage && myQuiz && tab !== "quiz" && (() => {
          const done = myQuiz.attempts.filter(a => a.submitted_at);
          const latest = done[done.length - 1];
          const open = myQuiz.attempts.some(a => !a.submitted_at);
          const action = open ? "Resume quiz" : latest ? "Quiz" : "Take the quiz";
          return (
            <div style={{ display: "flex", alignItems: "center", gap: 10, margin: "0 28px 12px 0",
              background: "rgba(37,80,212,0.12)", border: "1px solid var(--royal-light)", borderRadius: 10, padding: "10px 12px" }}>
              <span style={{ fontSize: 20 }}>📝</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 600 }}>Scout quiz</div>
                <div style={{ fontSize: 12, color: "var(--muted)" }}>
                  {latest
                    ? `You got ${latest.correct_count ?? 0} of ${latest.total_count}`
                    : open ? "You're partway through"
                    : `${myQuiz.question_count} question${myQuiz.question_count === 1 ? "" : "s"} on this scout`}
                </div>
              </div>
              <button type="button" onClick={() => setTab("quiz")}
                style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "8px 14px",
                  fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap" }}>
                {action}
              </button>
            </div>
          );
        })()}

        {/* Publishing. Sheets were created as drafts and nothing in the app
            ever published one, so players (who can only read published
            sheets) never saw any scout sheet, and the Schedule's Scout sheet
            button stayed faded. */}
        {canManage && (
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12, paddingRight: embedded ? 0 : 28, flexWrap: "wrap" }}>
            <span style={{
              fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 6,
              background: sheet.status === "published" ? "rgba(40,180,80,0.15)" : "rgba(240,192,64,0.12)",
              color: sheet.status === "published" ? "var(--success-text)" : "var(--gold-text)",
            }}>
              {sheet.status === "published" ? "🌐 Published — players can see it" : "📝 Draft — players can't see it"}
            </span>
            <button type="button" onClick={togglePublished}
              style={{ background: sheet.status === "published" ? "var(--surface2)" : "var(--royal)", color: sheet.status === "published" ? "var(--muted)" : "#fff",
                border: sheet.status === "published" ? "1px solid var(--border)" : "none", borderRadius: 8, padding: "5px 12px", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" }}>
              {sheet.status === "published" ? "Unpublish" : "Publish"}
            </button>
            <span style={{ marginLeft: "auto" }}>{saveNote}</span>
          </div>
        )}

        {canManage && copySource && (
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12, flexWrap: "wrap",
            background: "rgba(37,80,212,0.12)", border: "1px solid var(--royal-light)", borderRadius: 10, padding: "10px 12px" }}>
            <span style={{ fontSize: 18 }}>📋</span>
            <div style={{ flex: 1, minWidth: 180, fontSize: 13 }}>
              You've scouted {opponentName} before
              {copySource.game_date ? ` (${formatDateOnly(copySource.game_date, { month: "short", day: "numeric", year: "numeric" })})` : ""}.
              <div style={{ fontSize: 12, color: "var(--muted)" }}>Copy in their players, sets, specials and defense? Keys to the game stay blank.</div>
            </div>
            <button type="button" onClick={copyFromPrevious} disabled={copying}
              style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "7px 12px", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" }}>
              {copying ? "Copying…" : "Copy last sheet"}
            </button>
            <button type="button" onClick={() => setCopySource(null)}
              style={{ background: "none", border: "1px solid var(--border)", color: "var(--muted)", borderRadius: 8, padding: "7px 12px", fontSize: 12, cursor: "pointer", fontFamily: "inherit" }}>
              Start blank
            </button>
          </div>
        )}

        {embedded ? (
          <select value={tab} onChange={e => setTab(e.target.value as typeof tab)} aria-label="Scout sheet section"
            style={{ ...inputStyle, width: "100%", fontSize: 14, fontWeight: 700, marginBottom: 12 }}>
            {SECTIONS.map(t => <option key={t} value={t}>{sectionName(t)}</option>)}
          </select>
        ) : (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 16, borderBottom: "1px solid var(--border)", paddingBottom: 10 }}>
          {SECTIONS.map(t => (
            <button key={t} type="button" onClick={() => setTab(t)}
              style={{ fontSize: 13, fontWeight: 600, padding: "6px 12px", borderRadius: 8, textTransform: "capitalize",
                background: tab === t ? "var(--royal)" : "var(--surface2)", color: tab === t ? "#fff" : "var(--muted)", border: "none", cursor: "pointer" }}>
              {t === "keys" ? "Keys to the Game" : t}
            </button>
          ))}
        </div>
        )}

        {tab === "roster" && (
          <div>
            {canManage && (
              <div style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap" }}>
                <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="Player name"
                  onKeyDown={e => { if (e.key === "Enter") addPlayer(); }} style={{ ...inputStyle, flex: "1 1 140px", minWidth: 0 }} />
                <button type="button" onClick={addPlayer} style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "0 16px", fontWeight: 600, cursor: "pointer" }}>Add</button>
                <button type="button" onClick={() => setPasting(true)} title="Paste a whole roster from a doc, website, spreadsheet or photo"
                  style={{ background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 8, padding: "0 14px", fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap", fontFamily: "inherit" }}>📋 Paste roster</button>
              </div>
            )}
            {pasting && <RosterPasteModal scoutSheetId={scoutSheetId} existing={players} onClose={() => setPasting(false)} onAdded={() => load()} />}

            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {/* Three sections (lib/scoutSheets sortRoster): starters by position,
                  key bench by number, then everyone else -- a heading and a line between. */}
              {players.map((p, i) => {
                const g = rosterGroup(p);
                const newGroup = i === 0 || rosterGroup(players[i - 1]) !== g;
                const showHeads = players.some(x => x.is_starter || x.is_key_bench);
                return (
                <div key={p.id} style={{ display: "contents" }}>
                {newGroup && showHeads && (
                  <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.5, textTransform: "uppercase", color: g === "starters" ? "var(--royal-light)" : "var(--muted)",
                    padding: i === 0 ? "0 4px 2px" : "10px 4px 2px", borderTop: i === 0 ? "none" : "1.5px solid var(--border)", marginTop: i === 0 ? 0 : 6 }}>
                    {ROSTER_GROUP_LABEL[g]}
                  </div>
                )}
                <div style={{ display: "grid", alignItems: "center", gap: 8, padding: "8px 10px", background: "var(--surface2)", borderRadius: 8, fontSize: 12,
                  // Beside the film or on a phone it's narrow: three short lines
                  // instead of one long one.
                  ...(compactRows
                    ? { gridTemplateColumns: "0.7fr 1fr 1.3fr 0.9fr 0.9fr", gridTemplateAreas: '"name name name start start" "num pos height grade hand" "assign assign assign marks marks"', rowGap: 6 }
                    : { gridTemplateColumns: "1.4fr 0.5fr 0.7fr 0.8fr 0.55fr 0.5fr 1.1fr 0.6fr 0.6fr" }) }}>
                  <span onClick={() => setDetailPlayerId(p.id)} style={{ cursor: "pointer", fontWeight: 600, color: "var(--text)", ...area("name") }}>{p.name}</span>
                  {canManage ? (
                    <input value={(shownValue(p, "number") as string) ?? ""} inputMode="numeric"
                      onChange={e => patchPlayerTyped(p.id, { number: e.target.value.replace(/[^0-9]/g, "") })}
                      placeholder="#" style={{ ...inputStyle, width: "100%", fontSize: 12, padding: "4px 6px", ...area("num") }} />
                  ) : <span style={area("num")}>{p.number ?? "—"}</span>}
                  {canManage ? (
                    <select value={p.position ?? ""} onChange={e => patchPlayer(p.id, { position: e.target.value })}
                      style={{ ...inputStyle, width: "100%", fontSize: 12, padding: "4px 6px", ...area("pos") }}>
                      <option value="">Pos</option>
                      {POSITIONS.map(x => <option key={x} value={x}>{x}</option>)}
                      {/* Anything typed before this was a dropdown still shows. */}
                      {p.position && !POSITIONS.includes(p.position) && <option value={p.position}>{p.position}</option>}
                    </select>
                  ) : <span style={area("pos")}>{p.position ?? "—"}</span>}
                  {canManage ? (
                    <span style={{ display: "flex", gap: 3, alignItems: "center", ...area("height") }}>
                      <input value={splitHeight(shownValue(p, "height") as string).ft} inputMode="numeric"
                        onChange={e => {
                          const ft = e.target.value.replace(/[^0-9]/g, "").slice(0, 1);
                          patchPlayerTyped(p.id, { height: joinHeight(ft, splitHeight(shownValue(p, "height") as string).inch) });
                        }}
                        placeholder="ft" style={{ ...inputStyle, width: "100%", fontSize: 12, padding: "4px 4px", textAlign: "center" }} />
                      <span style={{ color: "var(--muted)", fontSize: 11 }}>&rsquo;</span>
                      <input value={splitHeight(shownValue(p, "height") as string).inch} inputMode="numeric"
                        onChange={e => {
                          const raw = e.target.value.replace(/[^0-9]/g, "").slice(0, 2);
                          patchPlayerTyped(p.id, { height: joinHeight(splitHeight(shownValue(p, "height") as string).ft, raw) });
                        }}
                        placeholder="in" style={{ ...inputStyle, width: "100%", fontSize: 12, padding: "4px 4px", textAlign: "center" }} />
                    </span>
                  ) : <span style={area("height")}>{p.height ?? "—"}</span>}
                  {canManage ? (
                    <select value={p.grade ?? ""} onChange={e => patchPlayer(p.id, { grade: e.target.value })}
                      style={{ ...inputStyle, width: "100%", fontSize: 12, padding: "4px 6px", ...area("grade") }}>
                      <option value="">Gr</option>
                      {GRADES.map(x => <option key={x} value={x}>{x}</option>)}
                      {p.grade && !GRADES.includes(p.grade) && <option value={p.grade}>{p.grade}</option>}
                    </select>
                  ) : <span style={area("grade")}>{p.grade ?? "—"}</span>}
                  <div style={{ display: "flex", gap: 3, ...area("hand") }}>
                    {(["R", "L"] as const).map(h => (
                      <span key={h} onClick={() => canManage && patchPlayer(p.id, { dominant_hand: h })}
                        style={{ cursor: canManage ? "pointer" : "default", fontSize: 11, padding: "3px 6px", borderRadius: 6,
                          background: p.dominant_hand === h ? "var(--royal)" : "var(--surface1)", color: p.dominant_hand === h ? "#fff" : "var(--muted)" }}>{h}</span>
                    ))}
                  </div>
                  {canManage ? (
                    <select value={p.assigned_to_profile_id ?? ""} onChange={e => patchPlayer(p.id, { assigned_to_profile_id: e.target.value || null })} style={{ ...inputStyle, fontSize: 11, width: "100%", padding: "4px 6px", ...area("assign") }}>
                      <option value="">— Assign —</option>
                      {roster.map(r => <option key={r.id} value={r.id}>{r.jersey ? `#${r.jersey} ` : ""}{r.name}</option>)}
                    </select>
                  ) : <span style={area("assign")}>{roster.find(r => r.id === p.assigned_to_profile_id)?.name ?? "—"}</span>}
                  <span style={{ display: "flex", flexDirection: compactRows ? "row" : "column", gap: compactRows ? 10 : 2, justifyContent: compactRows ? "flex-end" : undefined, ...area("start") }}>
                    <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, cursor: canManage ? "pointer" : "default" }}>
                      <input type="checkbox" checked={p.is_starter} disabled={!canManage}
                        onChange={e => patchPlayer(p.id, e.target.checked ? { is_starter: true, is_key_bench: false } : { is_starter: false })} />
                      Start
                    </label>
                    <label title="An important bench player (listed right after the starters)" style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, cursor: canManage ? "pointer" : "default", whiteSpace: "nowrap" }}>
                      <input type="checkbox" checked={!!p.is_key_bench} disabled={!canManage}
                        onChange={e => patchPlayer(p.id, e.target.checked ? { is_key_bench: true, is_starter: false } : { is_key_bench: false })} />
                      Key bench
                    </label>
                  </span>
                  <div style={{ display: "flex", gap: 2, justifyContent: compactRows ? "flex-end" : undefined, ...area("marks") }}>
                    {SCOUT_MARKERS.map(m => {
                      const on = p.markers.includes(m);
                      return (
                        <span key={m} onClick={() => canManage && toggleMarker(p, m)}
                          style={{ cursor: canManage ? "pointer" : "default", fontSize: 14, opacity: on ? 1 : 0.25 }}>{MARKER_ICON[m]}</span>
                      );
                    })}
                  </div>
                </div>
                </div>
                );
              })}
              {players.length === 0 && <div style={{ color: "var(--muted)", fontSize: 13, padding: 12 }}>No players added yet.</div>}
            </div>
          </div>
        )}

        {tab === "offense" && (
          <div>
            <ChipSection label="Team Offensive Strengths" options={TEAM_OFF_STRENGTH_STARTERS} listKey="TEAM_OFF_STRENGTH_STARTERS" canEdit={canManage} selected={sheet.team_offensive_strengths ?? []}
              onToggle={v => canManage && toggleTeamStrength(v)} onAddCustom={v => canManage && toggleTeamStrength(v)} />

            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", margin: "18px 0 10px" }}>
              <div style={{ fontSize: 11, color: "var(--muted)", textTransform: "uppercase", letterSpacing: 0.5 }}>Favorite Sets / Calls</div>
              {canManage && <button type="button" onClick={addSet} style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "6px 12px", fontSize: 12, fontWeight: 600, cursor: "pointer" }}>+ Add set</button>}
            </div>

            {offenseSets.map(set => (
              <CallEntryCard key={set.id} entry={set} myPlays={myPlays} canManage={canManage} team={opponentName} opponentId={sheet.opponent_id}
                onPatch={(id, patch) => patchSet(id, patch as any)} onRemove={removeSet} />
            ))}
            {offenseSets.length === 0 && <div style={{ color: "var(--muted)", fontSize: 13, padding: 12 }}>No sets added yet.</div>}
          </div>
        )}

        {tab === "defense" && (
          <div>
            <DefenseSection label="Primary defense" data={primaryData} onChange={savePrimary} canManage={canManage} />
            <DefenseSection label="Secondary defense" data={secondaryData} onChange={saveSecondary} canManage={canManage} />

            <div style={{ background: "var(--surface2)", borderRadius: 10, padding: 12, marginBottom: 20 }}>
              <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 10 }}>Press</div>
              <ChipSection label="Press" options={PRESS_OPTS} listKey="PRESS_OPTS" canEdit={canManage} selected={pressChips} onToggle={v => canManage && togglePressChip(v)} onAddCustom={v => canManage && togglePressChip(v)} />
              <ChipSection label="Plan to attack" options={PRESS_PLAN_OPTS} listKey="PRESS_PLAN_OPTS" canEdit={canManage} selected={pressPlan} onToggle={v => canManage && togglePressPlan(v)} onAddCustom={v => canManage && togglePressPlan(v)} />
            </div>

            <div style={{ background: "var(--surface2)", borderRadius: 10, padding: 12 }}>
              <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 10 }}>BLOB/SLOB D</div>
              <ChipSection label="Their look" options={BLOB_SLOB_D_OPTS} listKey="BLOB_SLOB_D_OPTS" canEdit={canManage} selected={blobSlobDChips} onToggle={v => canManage && toggleBlobSlobDChip(v)} onAddCustom={v => canManage && toggleBlobSlobDChip(v)} />
              <ChipSection label="Plan to attack" options={BLOB_SLOB_D_PLAN_OPTS} listKey="BLOB_SLOB_D_PLAN_OPTS" canEdit={canManage} selected={blobSlobDPlan} onToggle={v => canManage && toggleBlobSlobDPlan(v)} onAddCustom={v => canManage && toggleBlobSlobDPlan(v)} />
            </div>
          </div>
        )}

        {tab === "specials" && (
          <div>
            {(["blob", "slob"] as const).map(kind => (
              <div key={kind} style={{ marginBottom: 20 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                  <div style={{ fontSize: 11, color: "var(--muted)", textTransform: "uppercase", letterSpacing: 0.5 }}>{kind === "blob" ? "BLOB" : "SLOB"}</div>
                  {canManage && <button type="button" onClick={() => addSpecialEntry(kind)} style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "6px 12px", fontSize: 12, fontWeight: 600, cursor: "pointer" }}>+ Add {kind === "blob" ? "BLOB" : "SLOB"}</button>}
                </div>
                {specials.filter(s => s.kind === kind).map(entry => (
                  <CallEntryCard key={entry.id} entry={entry} myPlays={myPlays} canManage={canManage} team={opponentName} opponentId={sheet.opponent_id}
                    onPatch={(id, patch) => patchSpecialEntry(id, patch as any)} onRemove={removeSpecialEntry} />
                ))}
                {specials.filter(s => s.kind === kind).length === 0 && <div style={{ color: "var(--muted)", fontSize: 13, padding: 12 }}>No {kind === "blob" ? "BLOBs" : "SLOBs"} added yet.</div>}
              </div>
            ))}
          </div>
        )}

        {tab === "keys" && (
          <div>
            <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 10 }}>Up to 5 short bullets — wrap one key word in ** to bold it (e.g. **box out** #5). Put [brackets] around a word to quiz it; players never see the brackets.</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 16px" }}>
              {(() => {
                const keys = sheet.keys_to_game ?? [];
                const mid = Math.ceil(keys.length / 2);
                const cols = [keys.slice(0, mid), keys.slice(mid)];
                return cols.map((col, colIdx) => (
                  <div key={colIdx}>
                    {col.map((k, i) => {
                      const idx = colIdx === 0 ? i : mid + i;
                      return (
                        <div key={idx} style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 8 }}>
                          <span style={{ fontSize: 12, color: "var(--muted)", width: 16 }}>{idx + 1}.</span>
                          <input ref={el => { keyInputRefs.current[idx] = el; }} value={canManage ? k : cleanNote(k)} disabled={!canManage}
                            onChange={e => updateKey(idx, e.target.value)} placeholder="Key point…" style={{ ...inputStyle, flex: 1, fontSize: 13 }} />
                          {canManage && <button type="button" onMouseDown={e => e.preventDefault()} title="Bold the selected text, or the word by the cursor" onClick={() => wrapKeyBold(idx)} style={{ background: "var(--surface2)", border: "1px solid var(--border)", color: "var(--text)", borderRadius: 6, padding: "4px 8px", fontSize: 11, fontWeight: 700, cursor: "pointer" }}>B</button>}
                          {canManage && <button type="button" onClick={() => removeKey(idx)} style={{ background: "none", border: "none", color: "var(--danger-text)", cursor: "pointer", fontSize: 14 }}>×</button>}
                        </div>
                      );
                    })}
                  </div>
                ));
              })()}
            </div>
            {canManage && sheet.keys_to_game.length < 5 && (
              <button type="button" onClick={addKey} style={{ marginTop: 6, background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "6px 12px", fontSize: 12, fontWeight: 600, cursor: "pointer" }}>+ Add key point</button>
            )}
          </div>
        )}

        {tab === "quiz" && (
          canManage ? <QuizManager scoutSheetId={sheet.id} /> : <PlayerQuizList scoutSheetId={sheet.id} />
        )}

        {tab === "print" && (
          <ScoutSheetPrintView
            sheet={sheet}
            opponentName={opponentName}
            gameDate={gameDate}
            players={players}
            offenseSets={offenseSets}
            specials={specials}
            primaryData={primaryData}
            secondaryData={secondaryData}
            pressChips={pressChips} pressPlan={pressPlan}
            blobSlobDChips={blobSlobDChips} blobSlobDPlan={blobSlobDPlan}
            onSheetUpdated={load}
          />
        )}

        {embedded && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 16, paddingTop: 10, borderTop: "1px solid var(--border)", fontSize: 12.5 }}>
            <button type="button" disabled={at === 0} onClick={() => setTab(SECTIONS[at - 1])}
              style={{ background: "none", border: "1px solid var(--border)", borderRadius: 8, padding: "5px 10px", color: at === 0 ? "var(--muted)" : "var(--text)", cursor: at === 0 ? "default" : "pointer", fontFamily: "inherit", opacity: at === 0 ? 0.5 : 1 }}>
              ‹ {at > 0 ? sectionName(SECTIONS[at - 1]) : "Prev"}
            </button>
            <span style={{ color: "var(--muted)" }}>{at + 1} of {SECTIONS.length}</span>
            <button type="button" disabled={at >= SECTIONS.length - 1} onClick={() => setTab(SECTIONS[at + 1])}
              style={{ background: "none", border: "1px solid var(--border)", borderRadius: 8, padding: "5px 10px", color: at >= SECTIONS.length - 1 ? "var(--muted)" : "var(--text)", cursor: at >= SECTIONS.length - 1 ? "default" : "pointer", fontFamily: "inherit", opacity: at >= SECTIONS.length - 1 ? 0.5 : 1 }}>
              {at < SECTIONS.length - 1 ? sectionName(SECTIONS[at + 1]) : "Next"} ›
            </button>
          </div>
        )}

        {detailPlayer && (
          <div className="modal-overlay open" onClick={() => setDetailPlayerId(null)}>
            <div className="log-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 480, width: "92%" }}>
              <button className="modal-close" onClick={() => setDetailPlayerId(null)}>✕</button>
              <h3 style={{ marginTop: 0 }}>{detailPlayer.name}</h3>

              <ChipSection label="Offensive Strengths" options={OFF_STRENGTH_STARTERS} listKey="OFF_STRENGTH_STARTERS" canEdit={canManage} selected={detailPlayer.offensive_strengths}
                onToggle={v => canManage && toggleChip(detailPlayer, "offensive_strengths", v)}
                onAddCustom={v => canManage && toggleChip(detailPlayer, "offensive_strengths", v)} />
              <ChipSection label="Plan to Guard" options={PLAN_TO_GUARD_STARTERS} listKey="PLAN_TO_GUARD_STARTERS" canEdit={canManage} selected={detailPlayer.plan_to_guard}
                onToggle={v => canManage && toggleChip(detailPlayer, "plan_to_guard", v)}
                onAddCustom={v => canManage && toggleChip(detailPlayer, "plan_to_guard", v)} />
              <ChipSection label="Defensive Strengths" options={DEF_STRENGTH_STARTERS} listKey="DEF_STRENGTH_STARTERS" canEdit={canManage} selected={detailPlayer.defensive_strengths}
                onToggle={v => canManage && toggleChip(detailPlayer, "defensive_strengths", v)}
                onAddCustom={v => canManage && toggleChip(detailPlayer, "defensive_strengths", v)} />
              <ChipSection label="Plan to Attack" options={PLAN_TO_ATTACK_STARTERS} listKey="PLAN_TO_ATTACK_STARTERS" canEdit={canManage} selected={detailPlayer.plan_to_attack}
                onToggle={v => canManage && toggleChip(detailPlayer, "plan_to_attack", v)}
                onAddCustom={v => canManage && toggleChip(detailPlayer, "plan_to_attack", v)} />

              <div style={{ fontSize: 11, color: "var(--muted)", textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 6 }}>Notes</div>
              {/* Saved shortly after you stop typing (like the other boxes), not on every key --
                  saving on every key reloaded the sheet and kept only the first letter. */}
              <textarea value={(shownValue(detailPlayer, "notes") as string | null) ?? ""} disabled={!canManage} onChange={e => patchPlayerTyped(detailPlayer.id, { notes: e.target.value })}
                placeholder="Anything else worth flagging…" style={{ ...inputStyle, width: "100%", minHeight: 60, resize: "vertical" }} />

              {canManage && (
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 14, flexWrap: "wrap" }}>
                  <button type="button" onClick={async () => { if (!confirm(`Remove ${detailPlayer.name} from this scout sheet?`)) return; await deleteScoutPlayer(detailPlayer.id); setDetailPlayerId(null); load(); }}
                    style={{ background: "none", border: "1px solid var(--border)", color: "var(--danger-text)", borderRadius: 8, padding: "8px 14px", fontSize: 12, cursor: "pointer" }}>
                    Remove player
                  </button>
                  <span style={{ flex: 1 }} />
                  {saveNote}
                  {/* Everything here has already saved; Done just closes. */}
                  <button type="button" onClick={() => setDetailPlayerId(null)}
                    style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "8px 18px", fontSize: 13, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>
                    Done
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
    </>
  );
}
