// src/components/plays/PlayEditor.tsx
// Desktop-optimized play editor (coach/admin primary use, but also used by
// players drawing up their own plays — same component, access is governed
// by RLS on the plays table, not by role checks here).

import { useState, useEffect, useCallback, useRef, lazy, Suspense, type ComponentType, type CSSProperties } from "react";
import { useHelpTopic } from "../../lib/help";
import PlayCanvas, { CANVAS_W, CANVAS_H, defaultLetter, hitsText } from "./PlayCanvas";
import { hoopPositions } from "./courtGeometry";
import VideoField from "../shared/VideoField";
import {
  Play, PlayData, PlayFrame, PlayPlayer, PlayAction, ActionType, type PlayerLabels,
  CourtTemplate, COURT_TEMPLATES, COURT_TEMPLATE_LABELS,
  SavedAction, Formation, RosterPlayer, PlayShareTarget, templateCourt, convertFormationData,
  emptyPlayData, createPlay, updatePlay, deletePlay, genPlayerId, deriveNextFrame, drillMarks, coachesAsPlayers,
  restepFrom, restepAffectedCount, carryForwardSignature,
  stepButtonText, STEP_LABEL_MAX, STEP_NOTE_MAX,
  getSavedActions, createSavedAction, deleteSavedAction,
  getFormations, createFormation, deleteFormation,
  getRoster, getStaff, sharePlay, getAllTags,
  toggleGhostMark, flipKeepHook,
  getPlaybooks, createPlaybook, Playbook, getPlaybookIdsForPlay, appendPlayToPlaybook, removePlayFromPlaybook,
} from "../../lib/plays";
import { getPlayCategories, PlayCategory } from "../../lib/playCategories";
import TemplatePickerModal from "./TemplatePickerModal";
import TemplateEditorModal from "./TemplateEditorModal";

// Lazy-loaded for the same reason as the viewer — three.js is a large
// dependency most editing sessions never touch. Typed explicitly, same
// workaround as PlayViewer.tsx, since lazy()'s own inference through the
// dynamic import doesn't resolve Play3DViewer's actual props correctly.
const Play3DViewer = lazy(() => import("./Play3DViewer")) as unknown as ComponentType<{
  play: Play;
  roster: Record<string, RosterPlayer>;
  onBack: () => void;
}>;

interface Props {
  /** Pass an existing play to edit it; omit to start a new blank play. */
  existingPlay?: Play;
  /** "player" sees a "share with coach" option; "coach"/"admin" don't need it here (they use Playbooks instead). */
  currentUserRole: "player" | "coach" | "admin";
  onSaved?: (play: Play) => void;
  onClose?: () => void;
  /**
   * Drawing a Drill Library drill's diagram: starts with the drill's name,
   * saves as a drill diagram (kept out of the Plays list), skips the
   * category and playbook pickers, and reports the new diagram the moment
   * it's first saved so the drill can be linked to it.
   */
  drill?: { title: string; onCreated: (play: Play) => void };
  /**
   * Drawing a diagram that lives somewhere else (a quiz question, SQL 234):
   * nothing is saved to Plays or a playbook. The save button hands the
   * drawing back instead, and there's no autosave, category or playbook.
   */
  local?: { saveLabel?: string; onDone: (d: { title: string; court_template: CourtTemplate; frames: PlayFrame[] }) => void };
}

type Tool = "player" | "defender" | "ball" | ActionType | "erase" | "select" | "draw" | "handoff" | "text" | "zone" | "cone" | "coach" | "shot" | "loop" | "ghost" | "seal" | "keep" | "line" | "extraball" | "rotate" | null;

const PRIMARY_TOOLS: { tool: Tool; label: string; icon: string }[] = [
  { tool: "select", label: "Move", icon: "✥" },
  { tool: "player", label: "Player", icon: "⬤" },
  { tool: "ball", label: "Ball", icon: "🏀" },
  { tool: "move", label: "Cut", icon: "→" },
  { tool: "pass", label: "Pass", icon: "┄" },
  { tool: "dribble", label: "Dribble", icon: "〜" },
  { tool: "screen", label: "Screen", icon: "⊥" },
  // Click a Cut where they fake the screen (click the mark again to remove it).
  { tool: "ghost", label: "Ghost", icon: "👻" },
  // Post seal: drag to the spot (or a short drag to seal in place) toward the defender.
  { tool: "seal", label: "Seal", icon: "◖" },
  { tool: "dho", label: "Handoff", icon: "⇄" },
  // Fake handoff: drag to the receiver like a Handoff, then draw his Dribble from the hook's arrowhead.
  { tool: "keep", label: "Keep", icon: "↩" },
  { tool: "shot", label: "Shot", icon: "🥅" },
  { tool: "lob", label: "Lob", icon: "🙌" },
  { tool: "loop", label: "Loop", icon: "↻" },
  { tool: "text", label: "Text", icon: "T" },
  // Cone and Coach are drill tools; plays drawn with them still show them.
  { tool: "defender", label: "Defender", icon: "✕" },
  { tool: "erase", label: "Erase", icon: "⌫" },
];

// ── The drill designer's tools ─────────────────────────────────
// What drills use all the time up front; the play-specific moves
// (ghost, seal, handoff, keep, lob, loop) behind "More tools".
const DRILL_PRIMARY_TOOLS: { tool: Tool; label: string; icon: string }[] = [
  { tool: "select", label: "Move", icon: "✥" },
  { tool: "player", label: "Player", icon: "⬤" },
  // A player at the front of a line, drawn as a short stack with "x4".
  { tool: "line", label: "Line", icon: "⋮" },
  { tool: "defender", label: "Defender", icon: "✕" },
  { tool: "ball", label: "Ball", icon: "🏀" },
  // More balls: on a player they're theirs, on the floor they sit there.
  { tool: "extraball", label: "+ Ball", icon: "" },
  { tool: "move", label: "Cut", icon: "→" },
  { tool: "pass", label: "Pass", icon: "┄" },
  { tool: "dribble", label: "Dribble", icon: "〜" },
  { tool: "screen", label: "Screen", icon: "⊥" },
  { tool: "shot", label: "Shot", icon: "🥅" },
  // Where players go after their rep -- an instruction, never animated.
  { tool: "rotate", label: "Rotate to", icon: "↺" },
  { tool: "cone", label: "Cone", icon: "▲" },
  { tool: "coach", label: "Coach", icon: "C" },
  { tool: "text", label: "Text", icon: "T" },
  { tool: "erase", label: "Erase", icon: "⌫" },
];
const DRILL_MORE_TOOLS: { tool: Tool; label: string; icon: string }[] = [
  { tool: "ghost", label: "Ghost", icon: "👻" },
  { tool: "seal", label: "Seal", icon: "◖" },
  { tool: "dho", label: "Handoff", icon: "⇄" },
  { tool: "keep", label: "Keep", icon: "↩" },
  { tool: "lob", label: "Lob", icon: "🙌" },
  { tool: "loop", label: "Loop", icon: "↻" },
  { tool: "draw", label: "Draw", icon: "✎" },
  { tool: "zone", label: "Zone shading", icon: "▦" },
];
// Used less often — tucked behind "More tools" instead of permanently
// taking up space in the main row.
const MORE_TOOLS: { tool: Tool; label: string; icon: string }[] = [
  { tool: "draw", label: "Draw", icon: "✎" },
  { tool: "zone", label: "Zone shading", icon: "▦" },
];

function cloneFrames(frames: PlayFrame[]): PlayFrame[] { return JSON.parse(JSON.stringify(frames)); }

export default function PlayEditor({ existingPlay, currentUserRole, onSaved, onClose, drill, local }: Props) {
  // While this screen is open, the header ? opens its help.
  useHelpTopic("playdesigner");
  const [title, setTitle] = useState(existingPlay?.title ?? drill?.title ?? "");
  // A drill's diagram: drill tools, no numbers by default, extra balls,
  // drill setups instead of play sets, no 3D.
  const isDrill = !!drill || existingPlay?.kind === "drill";
  // New drills start with no marks; a diagram saved before marks were a choice showed numbers, so it keeps them.
  const [labelMode, setLabelMode] = useState<PlayerLabels>(existingPlay ? (existingPlay.data?.labels ?? "numbers") : (isDrill ? "none" : "numbers"));
  const [lineSize, setLineSize] = useState(4);
  const [tagsInput, setTagsInput] = useState((existingPlay?.tags ?? []).join(", "));
  const [allTags, setAllTags] = useState<string[]>([]);
  const [videoUrl, setVideoUrl] = useState(existingPlay?.video_url ?? "");
  const [category, setCategory] = useState(existingPlay?.category ?? "");
  const [playCategories, setPlayCategories] = useState<PlayCategory[]>([]);
  // Playbooks this play is in -- picked here like the category. Saved the
  // moment it's ticked once the play exists; a brand-new play's picks are
  // applied when it's first saved.
  const [playbooks, setPlaybooks] = useState<Playbook[]>([]);
  const [inBooks, setInBooks] = useState<Set<string>>(new Set());
  // "+ New playbook" in the picker: null = closed, "" or a name = typing.
  const [newBookName, setNewBookName] = useState<string | null>(null);
  const [creatingBook, setCreatingBook] = useState(false);
  const inBooksRef = useRef<Set<string>>(new Set());
  inBooksRef.current = inBooks;
  const [showBooks, setShowBooks] = useState(false);
  const [courtTemplate, setCourtTemplate] = useState<CourtTemplate>(existingPlay?.court_template ?? "half");
  const [frames, setFrames] = useState<PlayFrame[]>(() => {
    const initial = existingPlay?.data?.frames ?? emptyPlayData().frames;
    // Plays saved before player identity existed have no `id` on their
    // players — assign one based on array position (the same assumption
    // the app already made implicitly elsewhere) so the new carry-forward
    // logic has something to work with going forward.
    // Same for defenders: a Cut or Loop only moves a defender when it's
    // linked to their id, so one without an id could never move. Keyed by
    // position so the same defender gets the same id in every step.
    // Drills: coaches placed before they could act like players come in as coach players.
    return (isDrill ? coachesAsPlayers(initial) : initial).map((f) => ({
      ...f,
      players: f.players.map((p, i) => (p.id ? p : { ...p, id: `legacy-${i}` })),
      defenders: (f.defenders ?? []).map((d, i) => (d.id ? d : { ...d, id: `legacy-def-${i}` })),
    }));
  });
  const [frameIdx, setFrameIdx] = useState(0);
  // Drills: players are marked 1, 2, 3… / A, B, C… by the order they first appear, so marks never repeat or skip.
  const marks = isDrill ? drillMarks(frames) : undefined;
  const [tool, setTool] = useState<Tool>("player");
  const [isMobile] = useState(() => window.innerWidth < 768);
  const [showPreview3D, setShowPreview3D] = useState(false);
  const [mobileStage, setMobileStage] = useState<"draw" | "confirm" | "naming">("draw");
  const [showMoreTools, setShowMoreTools] = useState(false);
  const [selected, setSelected] = useState<{ kind: "player" | "defender" | "ball" | "action" | "text" | "zone" | "cone" | "coach" | "extraball"; index: number } | null>(null);
  const [history, setHistory] = useState<PlayFrame[][]>([]);
  const [future, setFuture] = useState<PlayFrame[][]>([]);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState("");
  const [playSignal, setPlaySignal] = useState(0);

  const [roster, setRoster] = useState<RosterPlayer[]>([]);
  const [savedActions, setSavedActions] = useState<SavedAction[]>([]);
  const [formations, setFormations] = useState<Formation[]>([]);
  const [showTemplatePicker, setShowTemplatePicker] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<Formation | null>(null);
  const [stampAction, setStampAction] = useState<SavedAction | null>(null);
  // Mirrors the stamp left-to-right, so one saved action works on either
  // side of the floor (a right-wing flare becomes a left-wing flare).
  const [stampFlip, setStampFlip] = useState(false);
  const [stampPreviewPos, setStampPreviewPos] = useState<{ x: number; y: number } | null>(null);
  const [staff, setStaff] = useState<PlayShareTarget[]>([]);
  const [showShare, setShowShare] = useState(false);

  useEffect(() => {
    getRoster().then(setRoster).catch(console.error);
    getSavedActions().then(setSavedActions).catch(console.error);
    getAllTags().then(setAllTags).catch(console.error);
    if (currentUserRole === "player") getStaff().then(setStaff).catch(console.error);
    else {
      getPlayCategories().then(setPlayCategories).catch(console.error);
      getPlaybooks().then(setPlaybooks).catch(console.error);
      if (existingPlay && !local) getPlaybookIdsForPlay(existingPlay.id).then((ids) => setInBooks(new Set(ids))).catch(console.error);
      if (!existingPlay || isDrill) getFormations().then(setFormations).catch(console.error);
    }
  }, [currentUserRole]);

  // Keyboard shortcuts. Skipped while typing in a text field so native
  // undo/redo in the title/tags inputs still works normally.
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement;
      const typing = target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
      if (typing) return;
      const cmdOrCtrl = e.metaKey || e.ctrlKey;
      if (cmdOrCtrl && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo(); else undo();
      } else if (cmdOrCtrl && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
      } else if ((e.key === "Delete" || e.key === "Backspace") && selected) {
        e.preventDefault();
        deleteSelected();
      } else if (e.key === "Escape") {
        setTool(null);
        setStampAction(null);
        setSelected(null);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [history, future, frames, selected]);

  function showToast(msg: string) { setToast(msg); setTimeout(() => setToast(""), 3000); }

  const frame = frames[frameIdx];

  // Set when an edit to this step changed what the NEXT step is built
  // from. Holds the index of the edited step, or null when there's
  // nothing to offer. Cleared on step change so it never follows you
  // around the play.
  const [restepIdx, setRestepIdx] = useState<number | null>(null);
  // What the step looked like before the edits the "Update later steps?"
  // prompt is offering to carry through — so additions, deletions, cone
  // moves and letter changes follow too, not just positions.
  const restepBase = useRef<{ idx: number; frame: PlayFrame } | null>(null);

  useEffect(() => { setSelected(null); setRestepIdx(null); restepBase.current = null; }, [frameIdx]);

  function pushHistory() {
    setHistory((h) => [...h.slice(-49), cloneFrames(frames)]);
    setFuture([]);
  }

  function updateFrame(mutator: (f: PlayFrame) => PlayFrame) {
    const before = frames[frameIdx];
    const after = mutator(before);
    // Only offer to re-step when this edit changed something a later step
    // is actually built from — a text label or a zone never should.
    if (frameIdx < frames.length - 1 && carryForwardSignature(before) !== carryForwardSignature(after)) {
      if (restepBase.current?.idx !== frameIdx) restepBase.current = { idx: frameIdx, frame: before };
      setRestepIdx(frameIdx);
    }
    setFrames((fr) => fr.map((f, i) => (i === frameIdx ? after : f)));
  }

  function applyRestep() {
    if (restepIdx === null) return;
    pushHistory();
    const base = restepBase.current?.idx === restepIdx ? restepBase.current.frame : undefined;
    setFrames((fr) => restepFrom(fr, restepIdx, base));
    setRestepIdx(null);
    restepBase.current = null;
  }

  function undo() {
    if (!history.length) return;
    setFuture((f) => [...f, cloneFrames(frames)]);
    const prev = history[history.length - 1];
    setHistory((h) => h.slice(0, -1));
    setFrames(prev);
  }
  function redo() {
    if (!future.length) return;
    setHistory((h) => [...h, cloneFrames(frames)]);
    const next = future[future.length - 1];
    setFuture((f) => f.slice(0, -1));
    setFrames(next);
  }

  const addPlayer = useCallback((p: PlayPlayer) => {
    pushHistory();
    // The Line tool places the front of a line.
    const placed = tool === "line" ? { ...p, line: lineSize } : p;
    updateFrame((f) => ({ ...f, players: [...f.players, placed] }));
  }, [frames, frameIdx, tool, lineSize]);

  // ── Extra balls (drills) ──
  /** The player a ball dropped here belongs to, if it's on one. */
  function playerAt(f: PlayFrame, x: number, y: number): string | null {
    let best: string | null = null, bestD = 26;
    for (const p of f.players) {
      const d = Math.hypot(p.x - x, p.y - y);
      if (p.id && d < bestD) { best = p.id; bestD = d; }
    }
    return best;
  }
  const addExtraBall = useCallback((x: number, y: number) => {
    pushHistory();
    updateFrame((f) => ({ ...f, extraBalls: [...(f.extraBalls ?? []), { id: genPlayerId(), x, y, holderId: playerAt(f, x, y) }] }));
  }, [frames, frameIdx]);
  const moveExtraBall = useCallback((idx: number, x: number, y: number) => {
    pushHistory();
    updateFrame((f) => ({ ...f, extraBalls: (f.extraBalls ?? []).map((b, i) => i === idx ? { ...b, x, y, holderId: playerAt(f, x, y) } : b) }));
  }, [frames, frameIdx]);
  /** Drills: point a line of players a new way (degrees, one of 8). */
  function setLineDir(idx: number, deg: number) {
    pushHistory();
    setPlayerField(idx, { lineDir: deg });
  }
  /** Drills: set a player's letter or line length. */
  function setPlayerField(idx: number, patch: Partial<PlayPlayer>) {
    updateFrame((f) => ({ ...f, players: f.players.map((p, i) => i === idx ? { ...p, ...patch } : p) }));
  }
  const addDefender = useCallback((x: number, y: number) => { pushHistory(); updateFrame((f) => ({ ...f, defenders: [...f.defenders, { x, y, id: genPlayerId() }] })); }, [frames, frameIdx]);
  // In a drill, dropping the ball on a player puts it in their hands (like + Ball); plays keep placing it loose, as always.
  const setBall = useCallback((x: number, y: number) => { pushHistory(); updateFrame((f) => ({ ...f, ball: { x, y }, ballHolderId: isDrill ? playerAt(f, x, y) : null })); }, [frames, frameIdx, isDrill]);
  const addAction = useCallback((a: PlayAction) => {
    pushHistory();
    if (a.type === "lob") {
      // The ball's actual destination is the hoop, not wherever the lob
      // was dragged to — the drag endpoint was only used to detect who's
      // catching it (already resolved into targetPlayerId by this point).
      const hoops = hoopPositions(courtTemplate);
      let target = hoops[0];
      let bestDist = Infinity;
      for (const h of hoops) {
        const d = Math.hypot(h.x - a.x2, h.y - a.y2);
        if (d < bestDist) { bestDist = d; target = h; }
      }
      // A gentle bow, same approach as Shot — this also drives the 3D
      // arc, so it shouldn't depend on the user manually bending the line.
      const mx = (a.x1 + target.x) / 2, my = (a.y1 + target.y) / 2;
      const dx = target.x - a.x1, dy = target.y - a.y1;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len, ny = dx / len;
      const bow = Math.min(40, len * 0.25);
      const curve = { x: mx + nx * bow, y: my + ny * bow };
      a = { ...a, x2: target.x, y2: target.y, curve };
    }
    updateFrame((f) => ({ ...f, actions: [...f.actions, a] }));
  }, [frames, frameIdx, courtTemplate]);
  const addDrawing = useCallback((points: { x: number; y: number }[]) => {
    pushHistory();
    // The Rotate to tool draws the same stroke, marked as a rotation arrow.
    const d = tool === "rotate" ? { points, kind: "rotate" as const } : { points };
    updateFrame((f) => ({ ...f, drawings: [...(f.drawings ?? []), d] }));
  }, [frames, frameIdx, tool]);
  const toggleHandoff = useCallback((idx: number) => {
    pushHistory();
    updateFrame((f) => ({ ...f, players: f.players.map((p, i) => i === idx ? { ...p, handoff: !p.handoff } : p) }));
  }, [frames, frameIdx]);

  const movePlayer = useCallback((idx: number, x: number, y: number) => {
    pushHistory();
    updateFrame((f) => {
      const players = f.players.map((p, i) => i === idx ? { ...p, x, y } : p);
      // If this player is the current ball-holder, keep the ball's stored
      // position in sync too — this matters for the beat-to-beat animation,
      // which reads ball.x/y directly rather than re-deriving from the holder.
      const movedId = f.players[idx]?.id;
      const ball = (movedId && f.ballHolderId === movedId) ? { x, y } : f.ball;
      return { ...f, players, ball };
    });
  }, [frames, frameIdx]);
  const moveDefender = useCallback((idx: number, x: number, y: number) => {
    pushHistory();
    // Keep the defender's id. Dropping it (as this used to) unlinked any Cut
    // or Loop drawn afterwards, so a defender nudged into place never moved.
    updateFrame((f) => ({ ...f, defenders: f.defenders.map((d, i) => i === idx ? { ...d, x, y } : d) }));
  }, [frames, frameIdx]);
  const moveBall = useCallback((x: number, y: number) => {
    pushHistory();
    // Manually dragging the ball is an explicit override — it's no longer
    // "held" by whoever it was tracking, it's just sitting at this spot.
    updateFrame((f) => ({ ...f, ball: { x, y }, ballHolderId: null }));
  }, [frames, frameIdx]);
  const moveActionPoint = useCallback((idx: number, which: "start" | "end", x: number, y: number) => {
    pushHistory();
    updateFrame((f) => ({
      ...f,
      actions: f.actions.map((a, i) => i === idx ? (which === "start" ? { ...a, x1: x, y1: y } : { ...a, x2: x, y2: y }) : a),
    }));
  }, [frames, frameIdx]);
  const moveActionWhole = useCallback((idx: number, x1: number, y1: number, x2: number, y2: number, curve?: { x: number; y: number }) => {
    pushHistory();
    updateFrame((f) => ({ ...f, actions: f.actions.map((a, i) => i === idx ? { ...a, x1, y1, x2, y2, curve } : a) }));
  }, [frames, frameIdx]);
  const setActionCurve = useCallback((idx: number, x: number, y: number) => {
    pushHistory();
    updateFrame((f) => ({ ...f, actions: f.actions.map((a, i) => i === idx ? { ...a, curve: { x, y } } : a) }));
  }, [frames, frameIdx]);

  const setActionCurve2 = useCallback((idx: number, x: number, y: number) => {
    pushHistory();
    updateFrame((f) => ({ ...f, actions: f.actions.map((a, i) => i === idx ? { ...a, curve2: { x, y } } : a) }));
  }, [frames, frameIdx]);

  function addText(x: number, y: number) {
    const text = window.prompt("Text for this label (e.g. \"wait for screen\")");
    if (!text || !text.trim()) return;
    pushHistory();
    updateFrame((f) => ({ ...f, texts: [...(f.texts ?? []), { x, y, text: text.trim() }] }));
  }
  const moveText = useCallback((idx: number, x: number, y: number) => {
    pushHistory();
    updateFrame((f) => ({ ...f, texts: (f.texts ?? []).map((t, i) => i === idx ? { ...t, x, y } : t) }));
  }, [frames, frameIdx]);
  function editText(idx: number) {
    const current = frame.texts?.[idx]?.text ?? "";
    const next = window.prompt("Edit label text (leave blank to keep unchanged):", current);
    if (next === null || !next.trim()) return;
    pushHistory();
    updateFrame((f) => ({ ...f, texts: (f.texts ?? []).map((t, i) => i === idx ? { ...t, text: next.trim() } : t) }));
  }

  function addZone(x: number, y: number, w: number, h: number) {
    pushHistory();
    updateFrame((f) => ({ ...f, zones: [...(f.zones ?? []), { x, y, w, h }] }));
  }
  const moveZone = useCallback((idx: number, x: number, y: number) => {
    pushHistory();
    updateFrame((f) => ({ ...f, zones: (f.zones ?? []).map((z, i) => i === idx ? { ...z, x, y } : z) }));
  }, [frames, frameIdx]);

  function addCone(x: number, y: number) {
    pushHistory();
    updateFrame((f) => ({ ...f, cones: [...(f.cones ?? []), { x, y }] }));
  }
  const moveCone = useCallback((idx: number, x: number, y: number) => {
    pushHistory();
    updateFrame((f) => ({ ...f, cones: (f.cones ?? []).map((c, i) => i === idx ? { x, y } : c) }));
  }, [frames, frameIdx]);

  function addCoach(x: number, y: number) {
    pushHistory();
    // Drills: a coach is a player who shows a "C", so they can pass, catch, cut… like anyone.
    if (isDrill) { updateFrame((f) => ({ ...f, players: [...f.players, { id: genPlayerId(), num: 0, x, y, coach: true }] })); return; }
    updateFrame((f) => ({ ...f, coachMarkers: [...(f.coachMarkers ?? []), { x, y }] }));
  }
  const moveCoach = useCallback((idx: number, x: number, y: number) => {
    pushHistory();
    updateFrame((f) => ({ ...f, coachMarkers: (f.coachMarkers ?? []).map((c, i) => i === idx ? { x, y } : c) }));
  }, [frames, frameIdx]);

  function addShot(playerIdx: number) {
    const player = frame.players[playerIdx];
    if (!player) return;
    const hoops = hoopPositions(courtTemplate);
    let target = hoops[0];
    let bestDist = Infinity;
    for (const h of hoops) {
      const d = Math.hypot(h.x - player.x, h.y - player.y);
      if (d < bestDist) { bestDist = d; target = h; }
    }
    // A gentle bow away from the straight line, for a shot-arc look rather
    // than a flat line to the rim.
    const mx = (player.x + target.x) / 2, my = (player.y + target.y) / 2;
    const dx = target.x - player.x, dy = target.y - player.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len;
    const bow = Math.min(40, len * 0.25);
    const curve = { x: mx + nx * bow, y: my + ny * bow };
    pushHistory();
    updateFrame((f) => ({
      ...f,
      actions: [...f.actions, { type: "shot" as const, x1: player.x, y1: player.y, x2: target.x, y2: target.y, curve, sourcePlayerId: player.id }],
    }));
  }

  function deleteSelected() {
    if (!selected) return;
    pushHistory();
    if (selected.kind === "player") updateFrame((f) => ({ ...f, players: f.players.filter((_, i) => i !== selected.index) }));
    else if (selected.kind === "defender") updateFrame((f) => ({ ...f, defenders: f.defenders.filter((_, i) => i !== selected.index) }));
    else if (selected.kind === "ball") updateFrame((f) => ({ ...f, ball: null }));
    else if (selected.kind === "action") updateFrame((f) => ({ ...f, actions: f.actions.filter((_, i) => i !== selected.index) }));
    else if (selected.kind === "text") updateFrame((f) => ({ ...f, texts: (f.texts ?? []).filter((_, i) => i !== selected.index) }));
    else if (selected.kind === "zone") updateFrame((f) => ({ ...f, zones: (f.zones ?? []).filter((_, i) => i !== selected.index) }));
    else if (selected.kind === "cone") updateFrame((f) => ({ ...f, cones: (f.cones ?? []).filter((_, i) => i !== selected.index) }));
    else if (selected.kind === "coach") updateFrame((f) => ({ ...f, coachMarkers: (f.coachMarkers ?? []).filter((_, i) => i !== selected.index) }));
    else if (selected.kind === "extraball") updateFrame((f) => ({ ...f, extraBalls: (f.extraBalls ?? []).filter((_, i) => i !== selected.index) }));
    setSelected(null);
  }

  function previewAllBeats() {
    setFrameIdx(0);
    setTimeout(() => setPlaySignal((s) => s + 1), 50);
  }
  function handlePreviewBeatDone() {
    if (frameIdx < frames.length - 1) {
      setFrameIdx((i) => i + 1);
      setTimeout(() => setPlaySignal((s) => s + 1), 150);
    } else if (isMobile) {
      setMobileStage("confirm");
    }
  }

  function eraseNear(x: number, y: number) {
    pushHistory();
    const near = (a: { x: number; y: number }, r: number) => Math.hypot(a.x - x, a.y - y) < r;
    // Distance from the click to the closest point ANYWHERE along the
    // action's line — using only the midpoint meant you had to click one
    // exact tiny spot in the middle of a pass/screen line to erase it.
    const distToSegment = (x1: number, y1: number, x2: number, y2: number) => {
      const dx = x2 - x1, dy = y2 - y1;
      const lenSq = dx * dx + dy * dy;
      const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / lenSq));
      const cx = x1 + t * dx, cy = y1 + t * dy;
      return Math.hypot(x - cx, y - cy);
    };
    updateFrame((f) => ({
      players: f.players.filter((p) => !near(p, 16)),
      defenders: f.defenders.filter((d) => !near(d, 16)),
      ball: f.ball && near(f.ball, 12) ? null : f.ball,
      actions: f.actions.filter((a) => {
        if (!a.curve) return distToSegment(a.x1, a.y1, a.x2, a.y2) >= 14;
        // Curved line — sample points along the quadratic curve and check
        // each segment, so clicking anywhere on the visible curve erases it.
        const steps = 12;
        for (let i = 0; i < steps; i++) {
          const t1 = i / steps, t2 = (i + 1) / steps;
          const mt1 = 1 - t1, mt2 = 1 - t2;
          const p1x = mt1 * mt1 * a.x1 + 2 * mt1 * t1 * a.curve.x + t1 * t1 * a.x2;
          const p1y = mt1 * mt1 * a.y1 + 2 * mt1 * t1 * a.curve.y + t1 * t1 * a.y2;
          const p2x = mt2 * mt2 * a.x1 + 2 * mt2 * t2 * a.curve.x + t2 * t2 * a.x2;
          const p2y = mt2 * mt2 * a.y1 + 2 * mt2 * t2 * a.curve.y + t2 * t2 * a.y2;
          if (distToSegment(p1x, p1y, p2x, p2y) < 14) return false;
        }
        return true;
      }),
      drawings: (f.drawings ?? []).filter((d) => {
        for (let i = 0; i < d.points.length - 1; i++) {
          const a = d.points[i], b = d.points[i + 1];
          if (distToSegment(a.x, a.y, b.x, b.y) < 14) return false;
        }
        return true;
      }),
      // Anywhere on a label erases it, not just its middle.
      texts: (f.texts ?? []).filter((t) => !hitsText(t, x, y)),
      zones: (f.zones ?? []).filter((z) => !(x >= z.x && x <= z.x + z.w && y >= z.y && y <= z.y + z.h)),
      cones: (f.cones ?? []).filter((c) => !near(c, 16)),
      coachMarkers: (f.coachMarkers ?? []).filter((c) => !near(c, 16)),
      // An extra ball is erased where it's drawn (on its holder, a little off-centre).
      extraBalls: (f.extraBalls ?? []).filter((b) => {
        const h = b.holderId ? f.players.find((p) => p.id === b.holderId) : undefined;
        return !near(h ? { x: h.x + 10, y: h.y + 10 } : b, 11);
      }),
    }));
  }

  // Step name and notes. Typing doesn't push an undo entry per keystroke:
  // one entry is taken when a field gets focus, so Undo reverts the whole
  // edit. Neither changes positions, so they never prompt a re-step.
  function setStepText(field: "label" | "note", value: string) {
    const max = field === "label" ? STEP_LABEL_MAX : STEP_NOTE_MAX;
    const v = value.slice(0, max);
    setFrames((fr) => fr.map((f, i) => (i === frameIdx ? { ...f, [field]: v.trim() ? v : undefined } : f)));
  }

  function renderStepDetails() {
    const f = frames[frameIdx];
    return (
      <div style={{ marginBottom: 12 }}>
        <input
          value={f?.label ?? ""}
          onFocus={pushHistory}
          onChange={(e) => setStepText("label", e.target.value)}
          placeholder={`Name step ${frameIdx + 1} (optional), e.g. "Screen sets"`}
          maxLength={STEP_LABEL_MAX}
          style={{ width: "100%", boxSizing: "border-box", padding: "7px 10px", fontSize: 13, marginBottom: 6,
            background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, color: "var(--text)", fontFamily: "inherit" }}
        />
        <textarea
          value={f?.note ?? ""}
          onFocus={pushHistory}
          onChange={(e) => setStepText("note", e.target.value)}
          placeholder={`Coaching notes for step ${frameIdx + 1} — the reads and the why. Players see these under the court. Put [brackets] around a key word to quiz it.`}
          maxLength={STEP_NOTE_MAX}
          rows={3}
          style={{ width: "100%", boxSizing: "border-box", padding: "8px 10px", fontSize: 13, lineHeight: 1.45, resize: "vertical",
            background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, color: "var(--text)", fontFamily: "inherit" }}
        />
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, minHeight: 14 }}>
          {autoBadge}
          {(f?.note?.length ?? 0) > STEP_NOTE_MAX - 80 && (
            <span style={{ fontSize: 11, color: "var(--muted)" }}>{f?.note?.length ?? 0}/{STEP_NOTE_MAX}</span>
          )}
        </div>
      </div>
    );
  }

  function addFrame() {
    pushHistory();
    // Carry-forward rules live in lib/plays.ts so the re-step path can't
    // drift from this one.
    const copy = deriveNextFrame(frames[frames.length - 1]);
    setFrames((fr) => [...fr, copy]);
    setFrameIdx(frames.length);
  }
  function deleteFrame(i: number) {
    if (frames.length <= 1) return;
    pushHistory();
    setFrames((fr) => fr.filter((_, idx) => idx !== i));
    setFrameIdx((idx) => Math.max(0, idx >= i ? idx - 1 : idx));
  }

  function duplicateFrame() {
    pushHistory();
    const copy: PlayFrame = JSON.parse(JSON.stringify(frames[frameIdx]));
    setFrames((fr) => [...fr.slice(0, frameIdx + 1), copy, ...fr.slice(frameIdx + 1)]);
    setFrameIdx(frameIdx + 1);
    setSelected(null);
  }

  function flipFrameData(f: PlayFrame): PlayFrame {
    return {
      ...f,
      players: f.players.map((p) => ({ ...p, x: CANVAS_W - p.x })),
      defenders: f.defenders.map((d) => ({ ...d, x: CANVAS_W - d.x })),
      ball: f.ball ? { ...f.ball, x: CANVAS_W - f.ball.x } : null,
      actions: f.actions.map((a) => ({
        ...a, x1: CANVAS_W - a.x1, x2: CANVAS_W - a.x2,
        curve: a.curve ? { ...a.curve, x: CANVAS_W - a.curve.x } : undefined,
        // A loop's second bend point flips too (it used to stay put, kinking flipped loops).
        curve2: a.curve2 ? { ...a.curve2, x: CANVAS_W - a.curve2.x } : undefined,
      })),
      drawings: (f.drawings ?? []).map((d) => ({ points: d.points.map((pt) => ({ ...pt, x: CANVAS_W - pt.x })) })),
      texts: (f.texts ?? []).map((t) => ({ ...t, x: CANVAS_W - t.x })),
      zones: (f.zones ?? []).map((z) => ({ ...z, x: CANVAS_W - z.x - z.w })),
      // Cones and coach markers flip with everything else.
      ...(f.cones ? { cones: f.cones.map((c) => ({ ...c, x: CANVAS_W - c.x })) } : {}),
      ...(f.coachMarkers ? { coachMarkers: f.coachMarkers.map((c) => ({ ...c, x: CANVAS_W - c.x })) } : {}),
    };
  }
  function flipCurrentStep() {
    pushHistory();
    setFrames((fr) => fr.map((f, i) => (i === frameIdx ? flipFrameData(f) : f)));
    setSelected(null);
  }
  function flipEntirePlay() {
    if (!window.confirm("Flip every step in this play left-to-right?")) return;
    pushHistory();
    setFrames((fr) => fr.map((f) => flipFrameData(f)));
    setSelected(null);
  }

  function duplicateSelectedPlayer() {
    if (!selected || selected.kind !== "player") return;
    pushHistory();
    updateFrame((f) => {
      const orig = f.players[selected.index];
      if (!orig) return f;
      const nextNumVal = (f.players.length % 5) + 1;
      return { ...f, players: [...f.players, { ...orig, id: genPlayerId(), x: orig.x + 20, y: orig.y + 20, num: nextNumVal, handoff: false }] };
    });
  }

  function assignRoster(playerIdx: number, profileId: string) {
    const playerId = frame.players[playerIdx]?.id;
    pushHistory();
    if (!playerId) {
      // No stable id (shouldn't normally happen) — fall back to updating just this step.
      updateFrame((f) => ({ ...f, players: f.players.map((p, i) => i === playerIdx ? { ...p, profile_id: profileId || null } : p) }));
      return;
    }
    setFrames((fr) => fr.map((f) => ({
      ...f,
      players: f.players.map((p) => p.id === playerId ? { ...p, profile_id: profileId || null } : p),
    })));
  }

  async function saveCurrentFrameAsAction() {
    const name = window.prompt("Name this action (e.g. \"Flare screen\")");
    if (!name) return;
    try {
      const saved = await createSavedAction(name, frame);
      setSavedActions((a) => [...a, saved].sort((x, y) => x.name.localeCompare(y.name)));
      showToast(`Saved "${name}"`);
    } catch (e: any) { showToast("Error: " + e.message); }
  }

  // Formations are positions-only starting points (offense OR defense,
  // never both) — applying one replaces just that side of the current
  // frame, leaving the ball/other side/everything else untouched. That
  // lets a coach apply an offense formation and a defense formation
  // independently to build the full starting picture.
  //
  // A template also brings its court: a BLOB template switches the play to
  // the baseline out-of-bounds court, a SLOB to the sideline one, a press
  // template set to full court to full court. Done quietly on a play that's
  // only just started; once there's drawing to disrupt, it asks first.
  function applyFormation(f: Formation) {
    const from: CourtTemplate = f.court_template ?? "half";
    let target: CourtTemplate = courtTemplate;
    const wanted = templateCourt(f);
    if (wanted !== courtTemplate) {
      const fresh = frames.length === 1 && frame.actions.length === 0;
      if (fresh || window.confirm(`"${f.name}" is a ${COURT_TEMPLATE_LABELS[wanted].toLowerCase()} template. Switch this play to that court?\n\nOK switches the court for every step. Cancel keeps this court and places the template on it.`)) {
        target = wanted;
        setCourtTemplate(wanted);
      }
    }
    const data = convertFormationData(f.data, from, target);
    pushHistory();
    if (f.side === "defense") {
      // Fresh ids, like players get: template defenders may have none, and
      // Cut/Loop needs one to move them.
      updateFrame((fr) => ({ ...fr, defenders: (data.defenders ?? []).map((d) => ({ ...d, id: genPlayerId() })) }));
    } else {
      // offense, blob, and slob templates all store player positions the same way.
      updateFrame((fr) => ({ ...fr, players: (data.players ?? []).map((p) => ({ ...p, id: genPlayerId() })) }));
    }
    setShowTemplatePicker(false);
  }

  async function saveCurrentFrameAsFormation(side: Formation["side"]) {
    const examples: Record<Formation["side"], string> = { offense: "Horns", defense: "2-3 zone", blob: "Box", slob: "Stack", drill: "3-line layups" };
    const name = window.prompt(`Name this ${side} template (e.g. "${examples[side]}")`);
    if (!name) return;
    const data = side === "defense" ? { defenders: frame.defenders } : { players: frame.players };
    try {
      // Saved with the play's court, so it opens on the same one.
      const saved = await createFormation(name, side, data, courtTemplate);
      setFormations((f) => [saved, ...f]);
      showToast(`Saved "${name}"`);
    } catch (e: any) { showToast("Error: " + e.message); }
  }

  async function handleDeleteFormation(id: string) {
    await deleteFormation(id);
    setFormations((s) => s.filter((x) => x.id !== id));
  }

  /** The saved action mirrored left-to-right around its own anchor point. */
  function mirrorAction(action: SavedAction): SavedAction {
    const d = action.data;
    const anchor = d.players[0] ?? d.ball ?? d.defenders[0] ?? (d.actions[0] ? { x: d.actions[0].x1, y: d.actions[0].y1 } : { x: 0, y: 0 });
    const fx = (x: number) => 2 * anchor.x - x;
    const pt = <T extends { x: number; y: number }>(p: T): T => ({ ...p, x: fx(p.x) });
    return {
      ...action,
      data: {
        ...d,
        players: d.players.map(pt),
        defenders: d.defenders.map(pt),
        ball: d.ball ? pt(d.ball) : d.ball,
        actions: d.actions.map((a) => ({
          ...a, x1: fx(a.x1), x2: fx(a.x2),
          curve: a.curve ? pt(a.curve) : undefined,
          curve2: a.curve2 ? pt(a.curve2) : undefined,
        })),
        drawings: d.drawings?.map((dr) => ({ ...dr, points: dr.points.map(pt) })),
        texts: d.texts?.map(pt),
        zones: d.zones?.map((z) => ({ ...z, x: fx(z.x + z.w) })),
        cones: d.cones?.map(pt),
        coachMarkers: d.coachMarkers?.map(pt),
      },
    };
  }
  const activeStamp = stampAction ? (stampFlip ? mirrorAction(stampAction) : stampAction) : null;

  function computeStampGhost(action: SavedAction, x: number, y: number) {
    const d = action.data;
    const anchor = d.players[0] ?? d.ball ?? d.defenders[0] ?? (d.actions[0] ? { x: d.actions[0].x1, y: d.actions[0].y1 } : { x: 0, y: 0 });
    const dx = x - anchor.x, dy = y - anchor.y;
    return {
      players: d.players.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })),
      ball: d.ball ? { x: d.ball.x + dx, y: d.ball.y + dy } : null,
      actions: d.actions.map((a) => ({
        ...a, x1: a.x1 + dx, y1: a.y1 + dy, x2: a.x2 + dx, y2: a.y2 + dy,
        curve: a.curve ? { x: a.curve.x + dx, y: a.curve.y + dy } : undefined,
      })),
    };
  }

  function stampActionAt(action: SavedAction, x: number, y: number) {
    pushHistory();
    const d = action.data;
    // Anchor to the first available point in the saved action so the stamp
    // lands with that point under the click — this is the fallback used
    // for anything that isn't tied to an identified real player below.
    const anchor = d.players[0] ?? d.ball ?? d.defenders[0] ?? (d.actions[0] ? { x: d.actions[0].x1, y: d.actions[0].y1 } : { x: 0, y: 0 });
    const dx = x - anchor.x, dy = y - anchor.y;

    // A player circle's own radius is ~13; the court itself is 600
    // units wide. 100 gives generous forgiveness for an imprecise
    // stamp — it always links to whichever real player is CLOSEST, so
    // this doesn't risk picking the wrong one over the right one when
    // both are nearby. The real tradeoff is a sloppy stamp reaching
    // past its intended player and catching an unrelated one standing
    // elsewhere, in a spot that would've correctly come up empty at a
    // tighter radius. Widened from 40 on request; dial back down if
    // that ever actually happens.
    function withinLinkRadius(px: number, py: number, players: PlayPlayer[]): string | undefined {
      let best: string | undefined; let bestDist = 100;
      players.forEach((p) => {
        if (!p.id) return;
        const dd = Math.hypot(p.x - px, p.y - py);
        if (dd < bestDist) { bestDist = dd; best = p.id; }
      });
      return best;
    }

    const baseCount = frame.players.length;
    // Stamped players are new, distinct players — give each a fresh id
    // rather than reusing whatever the saved template's players had (which
    // could collide with existing players, or with another copy of this
    // same stamp used elsewhere). Assign the new ids now (positions come
    // later, once the transform below is finalized) so the id-remapping
    // table is already complete by the time anything needs to check it.
    const idMap = new Map<string, string>();
    d.players.forEach((p) => { if (p.id) idMap.set(p.id, genPlayerId()); });

    // One representative saved point per original source-player NOT already
    // covered by idMap (i.e. a saved action with no players of its own,
    // arrows only) — its first action in sequence order.
    const groups = new Map<string, PlayAction[]>();
    d.actions.forEach((a) => {
      if (!a.sourcePlayerId || idMap.has(a.sourcePlayerId)) return;
      const g = groups.get(a.sourcePlayerId) ?? [];
      g.push(a);
      groups.set(a.sourcePlayerId, g);
    });

    function detectMatches(tf: (p: { x: number; y: number }) => { x: number; y: number }) {
      const out: { originalId: string; saved: { x: number; y: number }; realId: string }[] = [];
      groups.forEach((actionsInGroup, originalId) => {
        const first = [...actionsInGroup].sort((a, b) => (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0))[0];
        const saved = { x: first.x1, y: first.y1 };
        const guess = tf(saved);
        const realId = withinLinkRadius(guess.x, guess.y, frame.players);
        if (realId) out.push({ originalId, saved, realId });
      });
      return out;
    }

    // Start with a flat translate, see what it finds nearby, and if two
    // different roles land on two different real players, upgrade to a
    // proper rotate + scale + translate using those two as a frame of
    // reference — then re-check with that better placement, since a more
    // accurate guess can reveal additional real players a flat offset
    // would have missed entirely.
    let transform = (p: { x: number; y: number }) => ({ x: p.x + dx, y: p.y + dy });
    let matches = detectMatches(transform);
    if (matches.length >= 2 && matches[0].realId !== matches[1].realId) {
      const [m0, m1] = matches;
      const real0 = frame.players.find((p) => p.id === m0.realId)!;
      const real1 = frame.players.find((p) => p.id === m1.realId)!;
      const savedVec = { x: m1.saved.x - m0.saved.x, y: m1.saved.y - m0.saved.y };
      const realVec = { x: real1.x - real0.x, y: real1.y - real0.y };
      const savedLen = Math.hypot(savedVec.x, savedVec.y) || 1;
      const realLen = Math.hypot(realVec.x, realVec.y) || 1;
      const scale = realLen / savedLen;
      const angle = Math.atan2(realVec.y, realVec.x) - Math.atan2(savedVec.y, savedVec.x);
      const cos = Math.cos(angle), sin = Math.sin(angle);
      transform = (p) => {
        const relX = p.x - m0.saved.x, relY = p.y - m0.saved.y;
        return { x: real0.x + (relX * cos - relY * sin) * scale, y: real0.y + (relX * sin + relY * cos) * scale };
      };
      matches = detectMatches(transform);
    }

    // The key fix: every role that matched a real player gets its OWN
    // exact correction — not just the two used to build the transform
    // above. That transform gets everything roughly in the right place
    // (and is all that's used for anything with no real player nearby,
    // like a decorative curve), but for a role we've actually identified,
    // "roughly right" isn't good enough — nudge that role's whole chain
    // (start, end, and any later chained action) by whatever's needed to
    // land it exactly on the real player, same amount for every point in
    // that role's own actions so the shape/length of their motion is
    // preserved, just correctly positioned.
    const roleOffset = new Map<string, { dx: number; dy: number }>();
    matches.forEach((m) => {
      const real = frame.players.find((p) => p.id === m.realId)!;
      const guess = transform(m.saved);
      roleOffset.set(m.originalId, { dx: real.x - guess.x, dy: real.y - guess.y });
    });
    function placePoint(pt: { x: number; y: number }, roleId?: string) {
      const g = transform(pt);
      const off = roleId ? roleOffset.get(roleId) : undefined;
      return off ? { x: g.x + off.dx, y: g.y + off.dy } : g;
    }

    const newPlayers = d.players.map((p, i) => {
      const newId = (p.id && idMap.get(p.id)) ?? genPlayerId();
      const t = transform({ x: p.x, y: p.y });
      return { ...p, id: newId, x: t.x, y: t.y, num: ((baseCount + i) % 5) + 1 };
    });

    const allPlayersAfterStamp = [...frame.players, ...newPlayers];
    function nearestRealPlayer(px: number, py: number): string | undefined {
      return withinLinkRadius(px, py, allPlayersAfterStamp);
    }
    const groupResolved = new Map<string, string | undefined>();
    groups.forEach((actionsInGroup, originalId) => {
      const already = matches.find((m) => m.originalId === originalId)?.realId;
      if (already) { groupResolved.set(originalId, already); return; }
      const first = [...actionsInGroup].sort((a, b) => (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0))[0];
      const t = placePoint({ x: first.x1, y: first.y1 });
      groupResolved.set(originalId, nearestRealPlayer(t.x, t.y));
    });

    const newActions = d.actions.map((a) => {
      const roleId = a.sourcePlayerId && !idMap.has(a.sourcePlayerId) ? a.sourcePlayerId : undefined;
      const p1 = placePoint({ x: a.x1, y: a.y1 }, roleId);
      const p2 = placePoint({ x: a.x2, y: a.y2 }, roleId);
      const curve = a.curve ? placePoint(a.curve, roleId) : undefined;
      const sourcePlayerId = (a.sourcePlayerId && idMap.get(a.sourcePlayerId))
        ?? (roleId ? groupResolved.get(roleId) : undefined);
      const targetPlayerId = (a.targetPlayerId && idMap.get(a.targetPlayerId))
        ?? ((a.type === "pass" || a.type === "lob" || a.type === "dho") ? nearestRealPlayer(p2.x, p2.y) : undefined);
      return { ...a, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, curve, sourcePlayerId, targetPlayerId };
    });
    updateFrame((f) => {
      const transformedDefenders = d.defenders.map((def) => ({ ...transform({ x: def.x, y: def.y }), id: genPlayerId() }));
      const transformedBall = d.ball ? transform({ x: d.ball.x, y: d.ball.y }) : null;
      return {
        players: [...f.players, ...newPlayers],
        defenders: [...f.defenders, ...transformedDefenders],
        ball: f.ball ?? transformedBall,
        actions: [...f.actions, ...newActions],
      };
    });
    setStampAction(null);
  }

  async function handleSave() {
    // A quiz's own diagram: hand the drawing back, save nothing here.
    if (local) {
      const hasContent = frames.some((f) => f.players.length > 0 || f.actions.length > 0);
      if (!hasContent) { showToast("Draw something first"); return; }
      local.onDone({ title: title.trim() || "Diagram", court_template: courtTemplate, frames });
      return;
    }
    if (!title.trim()) { showToast("Give the play a title first"); return; }
    setSaving(true);
    const data: PlayData = isDrill ? { frames, labels: labelMode } : { frames };
    const tags = tagsInput.split(",").map((t) => t.trim()).filter(Boolean);
    const video_url = videoUrl.trim() || null;
    const categoryValue = currentUserRole === "player" ? (existingPlay?.category ?? null) : (category || null);
    try {
      // Wait out a background save so the two can't race.
      if (inFlightRef.current) await inFlightRef.current;
      // And hold background saves off until this one is done: an autosave
      // that fired while a brand-new play was still being created would
      // otherwise create it a second time.
      const work = (async () => {
        const base = existingPlay ?? createdPlayRef.current;
        if (base) {
          await updatePlay(base.id, { title: title.trim(), tags, court_template: courtTemplate, data, video_url, category: categoryValue });
          showToast("Saved");
          onSaved?.({ ...base, title: title.trim(), tags, court_template: courtTemplate, data, video_url, category: categoryValue });
        } else {
          const created = await createPlay({ title: title.trim(), tags, court_template: courtTemplate, data, video_url, category: isDrill ? null : categoryValue, kind: drill ? "drill" : undefined });
          createdPlayRef.current = created;
          if (drill) drill.onCreated(created); else await applyPickedPlaybooks(created.id);
          showToast(drill ? "Diagram saved" : "Play saved");
          onSaved?.(created);
        }
        lastSavedSigRef.current = signatureOf(latestRef.current);
        setAutoStatus("saved");
      })();
      inFlightRef.current = work.then(() => undefined, () => undefined).finally(() => {
        inFlightRef.current = null;
        if (pendingRef.current) { pendingRef.current = false; void saveNow(); }
      });
      await work;
    } catch (e: any) { showToast("Error: " + e.message); }
    finally { setSaving(false); }
  }

  // The latest values, readable from saves that run after a render or
  // as the editor unmounts.
  const latestRef = useRef({ frames, title, tagsInput, courtTemplate, videoUrl, category, existingPlay, currentUserRole, labelMode });
  useEffect(() => {
    latestRef.current = { frames, title, tagsInput, courtTemplate, videoUrl, category, existingPlay, currentUserRole, labelMode };
  }); // no dependency array -- refreshes after every render, so whichever values were on screen right before the component unmounts are what the cleanup below actually sees.

  // ── Save as you go ──────────────────────────────────────────
  // A few seconds after any change -- a step name, a note, a moved player
  // -- the play saves in the background, and again the moment the page is
  // hidden (switching apps, locking the phone, closing the tab) and when
  // the editor closes. A brand-new play is created on its first save
  // ("Untitled draft" until it's named) and every later save updates that
  // same play, so there are never duplicates. Saves the same fields the
  // Save button does.
  const createdPlayRef = useRef<Play | null>(null);
  const untitledRef = useRef(`Untitled draft ${new Date().toLocaleDateString()}`);
  const lastSavedSigRef = useRef<string | null>(null);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const pendingRef = useRef(false);
  const [autoStatus, setAutoStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");

  function signatureOf(vals: typeof latestRef.current): string {
    return JSON.stringify([vals.frames, vals.title.trim(), vals.tagsInput, vals.courtTemplate, vals.videoUrl.trim(), vals.category, vals.labelMode]);
  }

  async function saveNow(): Promise<void> {
    if (local) return;                            // a quiz's own diagram never saves to Plays
    if (inFlightRef.current) { pendingRef.current = true; return inFlightRef.current; }
    const run = async () => {
      const vals = latestRef.current;
      const sig = signatureOf(vals);
      if (sig === lastSavedSigRef.current) return;
      const base = vals.existingPlay ?? createdPlayRef.current;
      const hasContent = vals.frames.length > 1 || vals.frames.some((f) => f.players.length > 0 || f.actions.length > 0);
      if (!base && !hasContent) return;          // nothing worth creating yet
      const tags = vals.tagsInput.split(",").map((t) => t.trim()).filter(Boolean);
      const video_url = vals.videoUrl.trim() || null;
      const categoryValue = vals.currentUserRole === "player" ? (base?.category ?? null) : (vals.category || null);
      setAutoStatus("saving");
      try {
        if (base) {
          await updatePlay(base.id, { title: vals.title.trim() || base.title, tags, court_template: vals.courtTemplate, data: isDrill ? { frames: vals.frames, labels: vals.labelMode } : { frames: vals.frames }, video_url, category: categoryValue });
        } else {
          createdPlayRef.current = await createPlay({
            title: vals.title.trim() || untitledRef.current, tags, court_template: vals.courtTemplate,
            data: isDrill ? { frames: vals.frames, labels: vals.labelMode } : { frames: vals.frames }, video_url, category: isDrill ? null : categoryValue, kind: drill ? "drill" : undefined,
          });
          if (drill) drill.onCreated(createdPlayRef.current); else await applyPickedPlaybooks(createdPlayRef.current.id);
        }
        lastSavedSigRef.current = sig;
        setAutoStatus("saved");
      } catch {
        setAutoStatus("error");                   // tries again on the next change
      }
    };
    inFlightRef.current = run().finally(() => {
      inFlightRef.current = null;
      if (pendingRef.current) { pendingRef.current = false; void saveNow(); }
    });
    return inFlightRef.current;
  }

  // Opening a play isn't a change: remember how it started.
  const firstSigRef = useRef(true);
  useEffect(() => {
    if (firstSigRef.current) {
      firstSigRef.current = false;
      lastSavedSigRef.current = signatureOf({ frames, title, tagsInput, courtTemplate, videoUrl, category, existingPlay, currentUserRole, labelMode });
      return;
    }
    const t = window.setTimeout(() => { void saveNow(); }, 2500);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frames, title, tagsInput, courtTemplate, videoUrl, category, labelMode]);

  // The page being hidden is the last reliable moment on a phone.
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === "hidden") void saveNow(); };
    const onPageHide = () => { void saveNow(); };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function maybeAutosaveDraft() {
    try { await saveNow(); } catch { /* leaving shouldn't be blocked by a failed save */ }
  }

  useEffect(() => {
    return () => { void maybeAutosaveDraft(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Set up once at mount -- this is what makes it fire on ANY unmount reason, not just an explicit Close click.

  // "Wait before going": a Hold on the selected line.
  const selectedAction = selected?.kind === "action" ? frames[frameIdx]?.actions[selected.index] : undefined;
  function setHold(h: number) {
    if (!selected || selected.kind !== "action") return;
    const i = selected.index;
    updateFrame((f) => ({ ...f, actions: f.actions.map((a, k) => {
      if (k !== i) return a;
      const { hold: _old, ...rest } = a;
      return h > 0 ? { ...rest, hold: h } : rest;
    }) }));
  }
  const holdControl = !selectedAction || selectedAction.type === "shot" ? null : (
    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 8, padding: "6px 10px", borderRadius: 8, background: "var(--surface2)", border: "1px solid var(--border)" }}>
      <span style={{ fontSize: 12, color: "var(--muted)", marginRight: 2 }}>⏸ Wait before going</span>
      {([[0, "No wait"], [0.25, "A beat ¼"], [0.5, "Half ½"], [0.75, "Most ¾"]] as [number, string][]).map(([h, label]) => {
        const on = (selectedAction.hold ?? 0) === h;
        return (
          <button key={h} onClick={() => setHold(h)}
            style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, cursor: "pointer", fontFamily: "inherit",
              background: on ? "rgba(240,192,64,0.18)" : "var(--surface)", color: on ? "var(--gold-text)" : "var(--text)",
              border: on ? "1.5px solid var(--gold)" : "1px solid var(--border)", fontWeight: on ? 600 : 400 }}>{label}</button>
        );
      })}
      {selectedAction.type === "dho" && selectedAction.keep && (
        <button onClick={() => selected && updateFrame((f) => flipKeepHook(f, selected.index))}
          style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, cursor: "pointer", fontFamily: "inherit", marginLeft: "auto",
            background: "var(--surface)", color: "var(--text)", border: "1px solid var(--border)" }}>↩ Flip hook</button>
      )}
    </div>
  );

  /** A new play's playbook picks, written once it has an id. */
  async function applyPickedPlaybooks(playId: string) {
    for (const id of inBooksRef.current) {
      try { await appendPlayToPlaybook(id, playId); } catch (e) { console.error(e); }
    }
  }

  async function togglePlaybook(id: string) {
    const on = !inBooks.has(id);
    const next = new Set(inBooks);
    if (on) next.add(id); else next.delete(id);
    setInBooks(next);
    const playId = (existingPlay ?? createdPlayRef.current)?.id;
    if (!playId) return;                       // applied on first save
    try {
      if (on) await appendPlayToPlaybook(id, playId); else await removePlayFromPlaybook(id, playId);
      const name = playbooks.find((b) => b.id === id)?.name ?? "playbook";
      showToast(on ? `Added to ${name}` : `Removed from ${name}`);
    } catch (e: any) {
      setInBooks(new Set(inBooks));            // put the tick back how it was
      showToast("Couldn't update the playbook: " + (e?.message ?? "try again"));
    }
  }

  /** "+ New playbook" right in the picker: made as a draft, with this play already in it. */
  async function createBookHere() {
    const name = (newBookName ?? "").trim();
    if (!name || creatingBook) return;
    setCreatingBook(true);
    try {
      const book = await createPlaybook(name);
      setPlaybooks((list) => [...list, book]);
      setNewBookName(null);
      const next = new Set(inBooks); next.add(book.id); setInBooks(next);
      const playId = (existingPlay ?? createdPlayRef.current)?.id;
      if (playId) await appendPlayToPlaybook(book.id, playId);
      showToast(playId ? `Made ${name} and added this play` : `Made ${name} — this play goes in when you save`);
    } catch (e: any) {
      showToast("Couldn't make the playbook: " + (e?.message ?? "try again"));
    } finally {
      setCreatingBook(false);
    }
  }

  // Archived playbooks only show if this play is already in one.
  const pickableBooks = playbooks.filter((b) => b.status !== "archived" || inBooks.has(b.id));
  const playbookPicker = currentUserRole === "player" ? null : (
    <div style={{ marginBottom: 10 }}>
      <button type="button" onClick={() => setShowBooks((v) => !v)}
        style={{ width: "100%", textAlign: "left", display: "flex", alignItems: "center", gap: 8, background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 12px", color: "var(--text)", fontSize: 13, fontFamily: "inherit", cursor: "pointer" }}>
        <span>📚</span>
        <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: inBooks.size ? "var(--text)" : "var(--muted)" }}>
          {inBooks.size === 0 ? "Not in a playbook" : pickableBooks.filter((b) => inBooks.has(b.id)).map((b) => b.name).join(", ")}
        </span>
        <span style={{ color: "var(--muted)" }}>{showBooks ? "▴" : "▾"}</span>
      </button>
      {showBooks && (
        <div style={{ marginTop: 4, padding: "6px 8px", background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, maxHeight: 220, overflowY: "auto" }}>
          {pickableBooks.map((b) => (
            <label key={b.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "5px 2px", fontSize: 13, cursor: "pointer", color: "var(--text)" }}>
              <input type="checkbox" checked={inBooks.has(b.id)} onChange={() => togglePlaybook(b.id)} />
              <span style={{ flex: 1 }}>{b.name}</span>
              {b.status !== "active" && <span style={{ fontSize: 11, color: "var(--muted)" }}>{b.status}</span>}
            </label>
          ))}
          {newBookName == null ? (
            <button type="button" onClick={() => setNewBookName("")}
              style={{ display: "block", margin: "4px 0 2px", padding: "5px 10px", fontSize: 12.5, borderRadius: 6, border: "1px dashed var(--border)", background: "transparent", color: "var(--text)", cursor: "pointer", fontFamily: "inherit" }}>
              + New playbook
            </button>
          ) : (
            <div style={{ display: "flex", gap: 6, alignItems: "center", margin: "4px 0 2px", flexWrap: "wrap" }}>
              <input autoFocus value={newBookName} onChange={(e) => setNewBookName(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); createBookHere(); } if (e.key === "Escape") setNewBookName(null); }}
                placeholder="Playbook name, e.g. Press breaks"
                style={{ flex: 1, minWidth: 160, padding: "6px 8px", fontSize: 13, borderRadius: 6, border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontFamily: "inherit" }} />
              <button type="button" onClick={createBookHere} disabled={!newBookName.trim() || creatingBook}
                style={{ padding: "6px 12px", fontSize: 12.5, borderRadius: 6, border: "none", background: "var(--royal, #2340a0)", color: "#fff", cursor: newBookName.trim() ? "pointer" : "default", opacity: newBookName.trim() ? 1 : 0.5, fontFamily: "inherit" }}>
                {creatingBook ? "Making…" : "Make"}
              </button>
              <button type="button" onClick={() => setNewBookName(null)}
                style={{ padding: "6px 10px", fontSize: 12.5, borderRadius: 6, border: "1px solid var(--border)", background: "transparent", color: "var(--muted)", cursor: "pointer", fontFamily: "inherit" }}>
                Cancel
              </button>
            </div>
          )}
          <div style={{ fontSize: 11, color: "var(--muted)", padding: "4px 2px 2px" }}>
            Added at the end of the playbook. Reorder it from the playbook. A new playbook starts as a draft, so players don't see it until you make it active.
          </div>
        </div>
      )}
    </div>
  );

  const autoBadge = autoStatus === "idle" ? null : (
    <span aria-live="polite" style={{ fontSize: 11, whiteSpace: "nowrap",
      color: autoStatus === "error" ? "#ff7b7b" : autoStatus === "saving" ? "var(--muted)" : "#5de098" }}>
      {autoStatus === "saving" ? "Saving…" : autoStatus === "saved" ? "Saved ✓" : "Not saved — will retry"}
    </span>
  );

  async function handleClose() {
    await maybeAutosaveDraft();
    onClose?.();
  }

  async function handleShare(staffId: string) {
    if (!existingPlay) { showToast("Save the play first, then share it"); return; }
    try {
      await sharePlay(existingPlay.id, staffId);
      showToast("Shared");
      setShowShare(false);
    } catch (e: any) { showToast("Error: " + e.message); }
  }

  async function handleDelete() {
    if (!existingPlay) return;
    if (!window.confirm(`Delete "${existingPlay.title}"? This can't be undone.`)) return;
    try {
      await deletePlay(existingPlay.id);
      onClose?.();
    } catch (e: any) { showToast("Error: " + e.message); }
  }

  const rosterMap: Record<string, RosterPlayer> = Object.fromEntries(roster.map((r) => [r.id, r]));

  if (showPreview3D) {
    // A draft Play built straight from the editor's current in-memory
    // state — no save needed to preview in 3D while still constructing it.
    const draftPlay: Play = {
      id: existingPlay?.id ?? "draft",
      created_by: existingPlay?.created_by ?? "",
      title: title || "Untitled play",
      tags: [],
      court_template: courtTemplate,
      data: { frames },
      forked_from: existingPlay?.forked_from ?? null,
      video_url: videoUrl.trim() || null,
      category: existingPlay?.category ?? null,
      created_at: existingPlay?.created_at ?? "",
      updated_at: existingPlay?.updated_at ?? "",
    };
    return (
      <Suspense fallback={<div style={{ padding: 40, textAlign: "center", color: "var(--muted)" }}>Loading 3D view…</div>}>
        <Play3DViewer play={draftPlay} roster={rosterMap} onBack={() => setShowPreview3D(false)} />
      </Suspense>
    );
  }

  // Tag autocomplete: suggests from every tag already used across plays
  // this person can see, matching whatever's typed after the last comma
  // (the tag currently being typed) — e.g. typing "end" surfaces "End of
  // game" if that's already been used before. Clicking a suggestion fills
  // in that segment and leaves a trailing ", " so the next tag can be
  // typed right away, without disturbing tags already finished earlier
  // in the same input.
  const typedSegments = tagsInput.split(",");
  const inProgressTag = (typedSegments[typedSegments.length - 1] ?? "").trim().toLowerCase();
  const alreadyTyped = new Set(typedSegments.slice(0, -1).map((t) => t.trim().toLowerCase()));
  const tagSuggestions = inProgressTag
    ? allTags.filter((t) => t.toLowerCase().includes(inProgressTag) && !alreadyTyped.has(t.toLowerCase()) && t.toLowerCase() !== inProgressTag).slice(0, 6)
    : [];
  function applyTagSuggestion(tag: string) {
    const finished = typedSegments.slice(0, -1).map((t) => t.trim()).filter(Boolean);
    setTagsInput([...finished, tag].join(", ") + ", ");
  }

  // ── Drill designer extras ───────────────────────────────────
  const selPlayer = selected?.kind === "player" ? frame.players[selected.index] : undefined;
  const segBtn = (on: boolean): CSSProperties => ({
    padding: "4px 10px", fontSize: 12, border: "none", cursor: "pointer", fontFamily: "inherit",
    background: on ? "var(--royal)" : "var(--surface2)", color: on ? "#fff" : "var(--text)",
  });
  const drillControls = !isDrill ? null : (
    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 8, fontSize: 12, color: "var(--muted)" }}>
      Players show
      <span style={{ display: "inline-flex", border: "1px solid var(--border)", borderRadius: 7, overflow: "hidden" }}>
        {(["none", "numbers", "letters"] as const).map((m) => (
          <button key={m} onClick={() => setLabelMode(m)} style={segBtn(labelMode === m)}>{m === "none" ? "None" : m === "numbers" ? "Numbers" : "Letters"}</button>
        ))}
      </span>
      {tool === "line" && (
        <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          Line size
          <select value={lineSize} onChange={(e) => setLineSize(Number(e.target.value))}
            style={{ fontSize: 12, padding: "3px 6px", borderRadius: 6, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)" }}>
            {[2, 3, 4, 5, 6, 7, 8, 10, 12].map((n) => <option key={n} value={n}>×{n}</option>)}
          </select>
        </label>
      )}
      {/* The selected player's letter and line length. */}
      {selPlayer && selected && labelMode === "letters" && !selPlayer.coach && (
        <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          Letter
          <input key={`letter-${selected.index}`} defaultValue={selPlayer.letter ?? ""} maxLength={2} placeholder={defaultLetter((selPlayer.id && marks?.[selPlayer.id]) || selPlayer.num) || "S"}
            onFocus={pushHistory}
            onChange={(e) => setPlayerField(selected.index, { letter: e.target.value.toUpperCase().slice(0, 2) || undefined })}
            style={{ width: 40, fontSize: 13, padding: "3px 6px", borderRadius: 6, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", textAlign: "center", textTransform: "uppercase" }} />
        </label>
      )}
      {selPlayer && selected && (
        <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          Line
          <select value={selPlayer.line ?? 1} onChange={(e) => { pushHistory(); const n = Number(e.target.value); setPlayerField(selected.index, { line: n > 1 ? n : undefined }); }}
            style={{ fontSize: 12, padding: "3px 6px", borderRadius: 6, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)" }}>
            <option value={1}>Just them</option>
            {[2, 3, 4, 5, 6, 7, 8, 10, 12].map((n) => <option key={n} value={n}>×{n}</option>)}
          </select>
        </label>
      )}
      {selPlayer && selected && (selPlayer.line ?? 1) > 1 && (
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          Faces
          <span style={{ display: "inline-grid", gridTemplateColumns: "repeat(3, 22px)", gap: 2 }}>
            {/* Which way the line trails behind the front player. The middle square is the player. */}
            {[225, 270, 315, 180, -1, 0, 135, 90, 45].map((deg) => deg < 0
              ? <span key="mid" style={{ width: 22, height: 22, display: "grid", placeItems: "center", fontSize: 10, color: "var(--muted)" }}>●</span>
              : <button key={deg} type="button" onClick={() => setLineDir(selected.index, deg)} title="Line trails this way"
                  style={{ width: 22, height: 22, padding: 0, fontSize: 12, lineHeight: 1, borderRadius: 4, border: "1px solid var(--border)",
                    background: (selPlayer.lineDir ?? (selPlayer.y > CANVAS_H - 45 ? 270 : 90)) === deg ? "var(--royal)" : "var(--surface2)", color: "var(--text)", cursor: "pointer" }}>
                  {({ 0: "→", 45: "↘", 90: "↓", 135: "↙", 180: "←", 225: "↖", 270: "↑", 315: "↗" } as Record<number, string>)[deg]}
                </button>)}
          </span>
        </span>
      )}
    </div>
  );

  /** A saved drill layout ("3-line layups"): players, balls, cones, coaches, zones, labels. */
  async function saveDrillSetup() {
    const name = window.prompt('Name this drill setup (e.g. "3-line layups")');
    if (!name?.trim()) return;
    const data: Formation["data"] = {
      players: frame.players, defenders: frame.defenders, ball: frame.ball, ballHolderId: frame.ballHolderId ?? null,
      extraBalls: frame.extraBalls ?? [], cones: frame.cones ?? [], coachMarkers: frame.coachMarkers ?? [],
      zones: frame.zones ?? [], texts: frame.texts ?? [],
    };
    try {
      const saved = await createFormation(name.trim(), "drill", data, courtTemplate);
      setFormations((f) => [saved, ...f]);
      showToast(`Saved "${name.trim()}"`);
    } catch (e: any) {
      showToast(/side_check|check constraint/i.test(e.message ?? "") ? "Run SQL 215 in Supabase so drill setups can be saved." : "Error: " + e.message);
    }
  }
  function applyDrillSetup(f: Formation) {
    const busy = frame.players.length || frame.actions.length || (frame.cones ?? []).length || frame.defenders.length;
    if (busy && !window.confirm(`Replace what's on this step with "${f.name}"?`)) return;
    pushHistory();
    const d = f.data;
    if (f.court_template && f.court_template !== courtTemplate) setCourtTemplate(f.court_template);
    updateFrame((fr) => ({
      ...fr,
      players: (d.players ?? []).map((p) => ({ ...p })), defenders: (d.defenders ?? []).map((x) => ({ ...x })),
      ball: d.ball ?? null, ballHolderId: d.ballHolderId ?? null, extraBalls: d.extraBalls ?? [],
      cones: d.cones ?? [], coachMarkers: d.coachMarkers ?? [], zones: d.zones ?? [], texts: d.texts ?? [],
      actions: [],
    }));
  }
  const drillSetups = formations.filter((f) => f.side === "drill");
  const drillSetupsPanel = !isDrill || currentUserRole === "player" ? null : (
    <div style={{ marginBottom: 16 }}>
      <h3 style={{ fontSize: 14, marginBottom: 8 }}>Drill setups</h3>
      {drillSetups.map((f) => (
        <div key={f.id} style={{ display: "flex", gap: 4, marginBottom: 4 }}>
          <button onClick={() => applyDrillSetup(f)} style={{ flex: 1, textAlign: "left", padding: "6px 8px", fontSize: 13 }}>▦ {f.name}</button>
          <button onClick={() => { if (window.confirm(`Delete the setup "${f.name}"?`)) handleDeleteFormation(f.id); }} style={{ padding: "6px 8px", fontSize: 12 }}>✕</button>
        </div>
      ))}
      {drillSetups.length === 0 && <p style={{ fontSize: 13, color: "var(--muted)" }}>None yet. Lay out a drill, then save it to start the next one from it.</p>}
      <button onClick={saveDrillSetup} style={{ width: "100%", padding: "6px 8px", fontSize: 13, marginTop: 4 }}>+ Save this setup</button>
    </div>
  );

  // --- Mobile layout: reorganized toolbar, court moved up front, and a
  // combined preview -> confirm -> name/tags -> save flow instead of an
  // always-visible title field. Desktop below is untouched. ---
  if (isMobile) {
    if (mobileStage === "confirm") {
      return (
        <div>
          <div style={{ background: "var(--surface2)", borderRadius: 12, padding: 12, marginBottom: 12 }}>
            <PlayCanvas frame={frames[frames.length - 1]} courtTemplate={courtTemplate} roster={rosterMap} edit={false} labels={labelMode} marks={marks} />
          </div>
          <p style={{ textAlign: "center", fontSize: 14, color: "var(--text)", marginBottom: 10 }}>Look good?</p>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={() => setMobileStage("draw")} style={{ flex: 1, padding: 10 }}>← Go back</button>
            <button onClick={() => setMobileStage("naming")} className="coach-add-btn" style={{ flex: 1, justifyContent: "center" }}>Confirm</button>
          </div>
        </div>
      );
    }

    if (mobileStage === "naming") {
      return (
        <div>
          <div style={{ background: "var(--surface2)", borderRadius: 12, padding: 16 }}>
            <h3 style={{ fontSize: 15, margin: "0 0 12px", color: "var(--text)" }}>Name this play</h3>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Play title (required)"
              style={{ width: "100%", marginBottom: 8, background: "var(--surface)", border: title.trim() ? "1px solid var(--border)" : "2px solid var(--gold)", borderRadius: 8, padding: "10px 12px", color: "var(--text)", fontSize: 13, fontFamily: "inherit", outline: "none", boxSizing: "border-box" }} />
            <input value={tagsInput} onChange={(e) => setTagsInput(e.target.value)} placeholder="Tags (optional)"
              style={{ width: "100%", marginBottom: tagSuggestions.length ? 4 : 8, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "10px 12px", color: "var(--text)", fontSize: 13, fontFamily: "inherit", outline: "none", boxSizing: "border-box" }} />
            {tagSuggestions.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginBottom: 8 }}>
                {tagSuggestions.map((t) => (
                  <button key={t} onClick={() => applyTagSuggestion(t)} style={{ padding: "4px 9px", fontSize: 11, borderRadius: 12, border: "1px solid var(--border)", background: "var(--surface2)", color: "var(--text)", cursor: "pointer" }}>
                    {t}
                  </button>
                ))}
              </div>
            )}
            <div style={{ marginBottom: currentUserRole !== "player" ? 8 : 14 }}><VideoField value={videoUrl} onChange={setVideoUrl} placeholder="🎬 Game film — YouTube link"
              style={{ width: "100%", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "10px 12px", color: "var(--text)", fontSize: 13, fontFamily: "inherit", outline: "none", boxSizing: "border-box" }} /></div>
            {currentUserRole !== "player" && !isDrill && !local && (
              <select value={category} onChange={(e) => setCategory(e.target.value)}
                style={{ width: "100%", marginBottom: 14, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "10px 12px", color: "var(--text)", fontSize: 13, fontFamily: "inherit", outline: "none" }}>
                <option value="">No category</option>
                {playCategories.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
              </select>
            )}
            {!isDrill && !local && playbookPicker}
            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={() => setMobileStage("draw")} style={{ flex: 1, padding: 10 }}>Cancel</button>
              <button onClick={handleSave} disabled={saving} className="coach-add-btn" style={{ flex: 1, justifyContent: "center" }}>
                {saving ? "Saving…" : local ? (local.saveLabel ?? "Use this diagram") : "Confirm save"}
              </button>
            </div>
            {toast && <p style={{ fontSize: 13, color: "var(--gold)", marginTop: 10, textAlign: "center" }}>{toast}</p>}
            {showTemplatePicker && (
              <TemplatePickerModal
                formations={formations.filter((f) => f.side !== "drill")}
                canDelete={currentUserRole === "admin"}
                onPick={applyFormation}
                onDelete={handleDeleteFormation}
                onEdit={(f) => { setEditingTemplate(f); setShowTemplatePicker(false); }}
                onClose={() => setShowTemplatePicker(false)}
              />
            )}
            {editingTemplate && (
              <TemplateEditorModal
                formation={editingTemplate}
                onClose={() => setEditingTemplate(null)}
                onSaved={(updated) => {
                  setFormations((list) => list.map((f) => (f.id === updated.id ? updated : f)));
                  setEditingTemplate(null);
                }}
              />
            )}
          </div>
        </div>
      );
    }

    // mobileStage === "draw"
    return (
      <div>
        <select value={courtTemplate} onChange={(e) => setCourtTemplate(e.target.value as CourtTemplate)}
          style={{ width: "100%", marginBottom: 8, background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 12px", color: "var(--text)", fontSize: 13, fontFamily: "inherit", outline: "none" }}>
          {COURT_TEMPLATES.map((c) => <option key={c} value={c}>{COURT_TEMPLATE_LABELS[c]}</option>)}
        </select>
        {holdControl}
        {drillControls}

        <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 4, marginBottom: 6 }}>
          {(isDrill ? [
            // Drills on a phone: the everyday drill tools up front.
            { tool: "select" as Tool, label: "Move", icon: "✥" },
            { tool: "player" as Tool, label: "Player", icon: "⬤" },
            { tool: "line" as Tool, label: "Line", icon: "⋮" },
            { tool: "ball" as Tool, label: "Ball", icon: "🏀" },
            { tool: "extraball" as Tool, label: "+ Ball", icon: "" },
            { tool: "move" as Tool, label: "Cut", icon: "→" },
            { tool: "pass" as Tool, label: "Pass", icon: "┄" },
            { tool: "dribble" as Tool, label: "Dribble", icon: "〜" },
            { tool: "rotate" as Tool, label: "Rotate", icon: "↺" },
          ] : [
            { tool: "select" as Tool, label: "Move", icon: "✥" },
            { tool: "player" as Tool, label: "Player", icon: "⬤" },
            { tool: "ball" as Tool, label: "Ball", icon: "🏀" },
            { tool: "move" as Tool, label: "Cut", icon: "→" },
            { tool: "pass" as Tool, label: "Pass", icon: "┄" },
            { tool: "dribble" as Tool, label: "Dribble", icon: "〜" },
            { tool: "screen" as Tool, label: "Screen", icon: "⊥" },
            { tool: "ghost" as Tool, label: "Ghost", icon: "👻" },
            { tool: "seal" as Tool, label: "Seal", icon: "◖" },
          ]).map(({ tool: t, label, icon }) => (
            <button key={label} onClick={() => { setTool(t); setStampAction(null); }}
              style={{ padding: "6px 2px", fontSize: 10, border: tool === t ? "1.5px solid var(--gold)" : "1px solid var(--border)", borderRadius: 6, background: tool === t ? "rgba(240,192,64,0.12)" : "var(--surface2)", color: "var(--text)" }}>
              {icon} {label}
            </button>
          ))}
          <button onClick={undo} disabled={!history.length}
            style={{ padding: "6px 2px", fontSize: 10, border: "1px solid var(--border)", borderRadius: 6, background: "var(--surface2)", color: "var(--text)" }}>
            ↩ Undo
          </button>
          <button onClick={() => { setTool("erase"); setStampAction(null); }}
            style={{ padding: "6px 2px", fontSize: 10, border: tool === "erase" ? "1.5px solid var(--gold)" : "1px solid var(--border)", borderRadius: 6, background: tool === "erase" ? "rgba(240,192,64,0.12)" : "var(--surface2)", color: "var(--text)" }}>
            ⌫ Erase
          </button>
        </div>

        <button onClick={() => setShowMoreTools((v) => !v)}
          style={{ width: "100%", padding: "6px", fontSize: 11, border: "1px solid var(--border)", borderRadius: 8, background: showMoreTools ? "var(--surface2)" : "transparent", color: "var(--muted)", marginBottom: 8 }}>
          {showMoreTools ? "▴" : "▾"} More tools
        </button>
        {showMoreTools && (
          <div style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: 8, padding: 8, background: "var(--surface2)", borderRadius: 8 }}>
            {/* Drill-only on a phone: cones, coaches, screens and labels. */}
            {isDrill && ([
              ["cone", "▲ Cone"], ["coach", "Ⓒ Coach"], ["screen", "⊥ Screen"], ["text", "T Text"],
              ["ghost", "👻 Ghost"], ["seal", "◖ Seal"], ["keep", "↩ Keep"],
            ] as [Tool, string][]).map(([t, label]) => (
              <button key={String(t)} onClick={() => { setTool(t); setStampAction(null); setShowMoreTools(false); }}
                style={{ textAlign: "left", padding: "6px 8px", fontSize: 12, border: tool === t ? "1.5px solid var(--gold)" : "1px solid var(--border)", borderRadius: 6, background: "var(--surface)", color: "var(--text)" }}>{label}</button>
            ))}
            <button onClick={() => { setTool("loop"); setStampAction(null); setShowMoreTools(false); }}
              style={{ textAlign: "left", padding: "6px 8px", fontSize: 12, border: tool === "loop" ? "1.5px solid var(--gold)" : "1px solid var(--border)", borderRadius: 6, background: "var(--surface)", color: "var(--text)" }}>↻ Loop</button>
            <button onClick={() => { setTool("defender"); setStampAction(null); setShowMoreTools(false); }}
              style={{ textAlign: "left", padding: "6px 8px", fontSize: 12, border: tool === "defender" ? "1.5px solid var(--gold)" : "1px solid var(--border)", borderRadius: 6, background: "var(--surface)", color: "var(--text)" }}>✕ Defender</button>
            <button onClick={() => { setTool("draw"); setStampAction(null); setShowMoreTools(false); }}
              style={{ textAlign: "left", padding: "6px 8px", fontSize: 12, border: tool === "draw" ? "1.5px solid var(--gold)" : "1px solid var(--border)", borderRadius: 6, background: "var(--surface)", color: "var(--text)" }}>✎ Draw</button>
            <button onClick={() => { flipEntirePlay(); setShowMoreTools(false); }}
              style={{ textAlign: "left", padding: "6px 8px", fontSize: 12, border: "1px solid var(--border)", borderRadius: 6, background: "var(--surface)", color: "var(--text)" }}>↔ Flip entire play</button>
            <button onClick={() => { flipCurrentStep(); setShowMoreTools(false); }}
              style={{ textAlign: "left", padding: "6px 8px", fontSize: 12, border: "1px solid var(--border)", borderRadius: 6, background: "var(--surface)", color: "var(--text)" }}>↔ Flip step</button>
            <button onClick={() => { setTool("dho"); setStampAction(null); setShowMoreTools(false); }}
              style={{ textAlign: "left", padding: "6px 8px", fontSize: 12, border: tool === "dho" ? "1.5px solid var(--gold)" : "1px solid var(--border)", borderRadius: 6, background: "var(--surface)", color: "var(--text)" }}>⇄ Handoff</button>
            <button onClick={() => { redo(); setShowMoreTools(false); }} disabled={!future.length}
              style={{ textAlign: "left", padding: "6px 8px", fontSize: 12, border: "1px solid var(--border)", borderRadius: 6, background: "var(--surface)", color: "var(--text)" }}>↪ Redo</button>
            <button onClick={() => { setTool("shot"); setStampAction(null); setShowMoreTools(false); }}
              style={{ textAlign: "left", padding: "6px 8px", fontSize: 12, border: tool === "shot" ? "1.5px solid var(--gold)" : "1px solid var(--border)", borderRadius: 6, background: "var(--surface)", color: "var(--text)" }}><img className="shot-icon" src="/shot-icon.png" alt="" style={{ width: 13, height: 13, verticalAlign: -2, marginRight: 4 }} /> Shot</button>
            <button onClick={() => { setTool("lob"); setStampAction(null); setShowMoreTools(false); }}
              style={{ textAlign: "left", padding: "6px 8px", fontSize: 12, border: tool === "lob" ? "1.5px solid var(--gold)" : "1px solid var(--border)", borderRadius: 6, background: "var(--surface)", color: "var(--text)" }}>🙌 Lob</button>
            <button onClick={() => { setTool("zone"); setStampAction(null); setShowMoreTools(false); }}
              style={{ textAlign: "left", padding: "6px 8px", fontSize: 12, border: tool === "zone" ? "1.5px solid var(--gold)" : "1px solid var(--border)", borderRadius: 6, background: "var(--surface)", color: "var(--text)" }}>▦ Zone shading</button>
          </div>
        )}

        {stampAction && (
          <p style={{ fontSize: 12, color: "var(--gold)", marginBottom: 6 }}>
            Tap the court to stamp in "{stampAction.name}" — <button onClick={() => setStampFlip((f) => !f)} title="Mirror it left-to-right"
              style={{ fontSize: 11, fontWeight: 600, marginRight: 6, ...(stampFlip ? { background: "var(--gold)", color: "#1a1a1a", border: "1px solid var(--gold)" } : {}) }}>⇋ Flip{stampFlip ? "ped" : ""}</button><button onClick={() => { setStampAction(null); setStampFlip(false); }} style={{ fontSize: 11 }}>cancel</button>
          </p>
        )}

        <div
          onClickCapture={(e) => {
            if (!stampAction) return;
            const svg = (e.currentTarget as HTMLDivElement).querySelector("svg")!;
            const rect = svg.getBoundingClientRect();
            const x = ((e.clientX - rect.left) / rect.width) * CANVAS_W;
            const y = ((e.clientY - rect.top) / rect.height) * CANVAS_H;
            stampActionAt(activeStamp!, x, y);
            setStampPreviewPos(null);
          }}
          onMouseMove={(e) => {
            if (!stampAction) return;
            const svg = (e.currentTarget as HTMLDivElement).querySelector("svg")!;
            const rect = svg.getBoundingClientRect();
            const x = ((e.clientX - rect.left) / rect.width) * CANVAS_W;
            const y = ((e.clientY - rect.top) / rect.height) * CANVAS_H;
            setStampPreviewPos({ x, y });
          }}
          onMouseLeave={() => setStampPreviewPos(null)}
          style={{ background: "var(--surface2)", borderRadius: 12, padding: 10, marginBottom: 8 }}
        >
          <PlayCanvas
            frame={frame} courtTemplate={courtTemplate} roster={rosterMap}
            edit={!stampAction} tool={tool}
            onAddPlayer={addPlayer} onAddDefender={addDefender} onSetBall={setBall} onAddAction={addAction}
            onGhostMark={(i, x, y) => updateFrame((f) => toggleGhostMark(f, i, x, y))}
            onErase={eraseNear} onToggleHandoff={toggleHandoff}
            onMovePlayer={movePlayer} onMoveDefender={moveDefender} onMoveBall={moveBall}
            onMoveActionPoint={moveActionPoint} onMoveActionWhole={moveActionWhole} onSetActionCurve={setActionCurve} onSetActionCurve2={setActionCurve2}
            onAddText={addText} onMoveText={moveText} onEditText={editText} onAddZone={addZone} onMoveZone={moveZone}
            onAddCone={addCone} onMoveCone={moveCone} onAddCoach={addCoach} onMoveCoach={moveCoach} onAddShot={addShot}
            selected={selected} onSelect={setSelected} onAddDrawing={addDrawing}
            labels={labelMode} marks={marks} onAddExtraBall={addExtraBall} onMoveExtraBall={moveExtraBall} onSetLineDir={isDrill ? setLineDir : undefined}
            playSignal={playSignal} onPlayDone={handlePreviewBeatDone}
            stampPreview={activeStamp && stampPreviewPos ? computeStampGhost(activeStamp, stampPreviewPos.x, stampPreviewPos.y) : null}
          />
        </div>

        {restepIdx !== null && restepAffectedCount(frames, restepIdx, restepBase.current?.frame) > 0 && (() => {
          const n = restepAffectedCount(frames, restepIdx, restepBase.current?.frame);
          const which = n === 1 ? `Step ${restepIdx + 2}` : `Steps ${restepIdx + 2}–${restepIdx + 1 + n}`;
          return (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap",
              background: "rgba(240,192,64,0.09)", border: "1px solid rgba(240,192,64,0.35)", borderRadius: 8,
              padding: "8px 10px", marginBottom: 8 }}>
              <span style={{ fontSize: 12, color: "var(--text)", lineHeight: 1.4 }}>
                {which} {n === 1 ? "was" : "were"} built from this step. Update {n === 1 ? "it" : "them"}?
              </span>
              <span style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                <button onClick={applyRestep}
                  style={{ padding: "5px 11px", fontSize: 12, fontWeight: 600, border: "none", borderRadius: 6, background: "var(--gold)", color: "#12141a", cursor: "pointer", fontFamily: "inherit" }}>
                  Update
                </button>
                <button onClick={() => { setRestepIdx(null); restepBase.current = null; }}
                  style={{ padding: "5px 11px", fontSize: 12, border: "1px solid var(--border)", borderRadius: 6, background: "transparent", color: "var(--muted)", cursor: "pointer", fontFamily: "inherit" }}>
                  Dismiss
                </button>
              </span>
            </div>
          );
        })()}
        <div style={{ display: "flex", gap: 4, marginBottom: 10, alignItems: "center", flexWrap: "wrap" }}>
          {frames.map((f, i) => (
            <button key={i} onClick={() => setFrameIdx(i)} title={stepButtonText(f, i)}
              style={{ padding: "6px 9px", fontSize: 11, border: i === frameIdx ? "1.5px solid var(--gold)" : "1px solid var(--border)", borderRadius: 8, background: "var(--surface2)", color: "var(--text)",
                maxWidth: 150, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {stepButtonText(f, i)}
            </button>
          ))}
          <button onClick={addFrame} style={{ padding: "6px 8px", fontSize: 12, border: "1px solid var(--border)", borderRadius: 8, background: "var(--surface2)", color: "var(--muted)" }}>+</button>
        </div>
        {renderStepDetails()}

        {!isDrill && (
          <button onClick={() => setShowPreview3D(true)} style={{ width: "100%", padding: "8px", fontSize: 13, border: "1px solid var(--border)", borderRadius: 8, background: "var(--surface2)", color: "var(--text)", marginBottom: 8 }}>
            🧊 Watch live
          </button>
        )}
        <button onClick={previewAllBeats} className="coach-add-btn" style={{ width: "100%", justifyContent: "center", marginBottom: 16 }}>
          ▶ Preview & save
        </button>

        {isDrill && <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12 }}>{drillSetupsPanel}</div>}
        {!isDrill && !existingPlay && currentUserRole !== "player" && (
          <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12, marginBottom: 12 }}>
            <h3 style={{ fontSize: 13, margin: "0 0 8px", color: "var(--text)" }}>Templates</h3>
            <button onClick={() => setShowTemplatePicker(true)} className="coach-add-btn" style={{ width: "100%", justifyContent: "center", marginBottom: 6 }}>
              🖼️ Pick a template
            </button>
            <div style={{ display: "flex", gap: 4, marginBottom: 4 }}>
              <button onClick={() => saveCurrentFrameAsFormation("offense")} style={{ flex: 1, padding: "6px 8px", fontSize: 12 }}>+ Save offense</button>
              <button onClick={() => saveCurrentFrameAsFormation("defense")} style={{ flex: 1, padding: "6px 8px", fontSize: 12 }}>+ Save defense</button>
            </div>
            <div style={{ display: "flex", gap: 4 }}>
              <button onClick={() => saveCurrentFrameAsFormation("blob")} style={{ flex: 1, padding: "6px 8px", fontSize: 12 }}>+ Save blob</button>
              <button onClick={() => saveCurrentFrameAsFormation("slob")} style={{ flex: 1, padding: "6px 8px", fontSize: 12 }}>+ Save slob</button>
            </div>
          </div>
        )}

        <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12 }}>
          <h3 style={{ fontSize: 13, margin: "0 0 8px", color: "var(--text)" }}>Saved actions</h3>
          {savedActions.map((a) => (
            <div key={a.id} style={{ display: "flex", gap: 4, marginBottom: 4 }}>
              <button onClick={() => setStampAction(a)} style={{ flex: 1, textAlign: "left", padding: "6px 8px", fontSize: 12 }}>🔖 {a.name}</button>
              {(currentUserRole === "player" || currentUserRole === "admin") && (
                <button onClick={async () => { await deleteSavedAction(a.id); setSavedActions((s) => s.filter((x) => x.id !== a.id)); }} style={{ padding: "6px 8px", fontSize: 11 }}>✕</button>
              )}
            </div>
          ))}
          {savedActions.length === 0 && <p style={{ fontSize: 12, color: "var(--muted)" }}>None yet.</p>}
          <button onClick={saveCurrentFrameAsAction} style={{ width: "100%", padding: "6px 8px", fontSize: 12, marginTop: 4 }}>+ Save current step as action</button>

          {!isDrill && <>
          <h3 style={{ fontSize: 13, margin: "16px 0 8px", color: "var(--text)" }}>Link players to roster</h3>
          {frame.players.map((p, i) => (
            <div key={i} style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
              <span style={{ fontSize: 11, width: 20, color: "var(--text)" }}>#{p.num}</span>
              <select value={p.profile_id ?? ""} onChange={(e) => assignRoster(i, e.target.value)}
                style={{ flex: 1, fontSize: 11, background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "6px 8px", color: "var(--text)", fontFamily: "inherit", outline: "none" }}>
                <option value="">— unassigned —</option>
                {roster.map((r) => <option key={r.id} value={r.id}>{r.name}{r.jersey != null ? ` (#${r.jersey})` : ""}</option>)}
              </select>
            </div>
          ))}
          {frame.players.length === 0 && <p style={{ fontSize: 12, color: "var(--muted)" }}>Place players on the court to link them.</p>}
          </>}

          <div style={{ display: "flex", gap: 12, marginTop: 16, fontSize: 12, flexWrap: "wrap" }}>
            {currentUserRole === "player" && <button onClick={() => setShowShare((v) => !v)} style={{ padding: "6px 10px" }}>Share with coach</button>}
            {onClose && <button onClick={handleClose} style={{ padding: "6px 10px" }}>Close</button>}
            {existingPlay && !local && <button onClick={handleDelete} style={{ padding: "6px 10px", color: "#ff7b7b" }}>🗑 {isDrill ? "Delete diagram" : "Delete play"}</button>}
          </div>
          {showShare && (
            <div style={{ marginTop: 8, padding: 10, background: "var(--surface2)", borderRadius: 8 }}>
              {staff.map((s) => (
                <button key={s.id} onClick={() => handleShare(s.id)} style={{ display: "block", padding: "6px 10px", marginBottom: 4, fontSize: 12 }}>{s.name}</button>
              ))}
              {staff.length === 0 && <p style={{ fontSize: 12, color: "var(--muted)" }}>No coaches found.</p>}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 260px", gap: 16 }}>
      <div>
        <div style={{ display: "flex", gap: 8, marginBottom: 10, flexWrap: "wrap", alignItems: "center" }}>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Play title"
            style={{ flex: "1 1 200px", background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 12px", color: "var(--text)", fontSize: 13, fontFamily: "inherit", outline: "none", boxSizing: "border-box" }} />
          {autoBadge}
          <select value={courtTemplate} onChange={(e) => setCourtTemplate(e.target.value as CourtTemplate)}
            style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 12px", color: "var(--text)", fontSize: 13, fontFamily: "inherit", outline: "none" }}>
            {COURT_TEMPLATES.map((c) => <option key={c} value={c}>{COURT_TEMPLATE_LABELS[c]}</option>)}
          </select>
        </div>
        <input value={tagsInput} onChange={(e) => setTagsInput(e.target.value)} placeholder="Tags (comma separated: inbounds, press break, BLOB...)"
          style={{ width: "100%", marginBottom: tagSuggestions.length ? 4 : 10, background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 12px", color: "var(--text)", fontSize: 13, fontFamily: "inherit", outline: "none", boxSizing: "border-box" }} />
        {tagSuggestions.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginBottom: 10 }}>
            {tagSuggestions.map((t) => (
              <button key={t} onClick={() => applyTagSuggestion(t)} style={{ padding: "4px 9px", fontSize: 11, borderRadius: 12, border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", cursor: "pointer" }}>
                {t}
              </button>
            ))}
          </div>
        )}
        <div style={{ marginBottom: 10 }}><VideoField value={videoUrl} onChange={setVideoUrl} placeholder="🎬 Game film — YouTube link, e.g. your team running this play"
          style={{ width: "100%", background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 12px", color: "var(--text)", fontSize: 13, fontFamily: "inherit", outline: "none", boxSizing: "border-box" }} /></div>
        {currentUserRole !== "player" && !isDrill && !local && (
          <select value={category} onChange={(e) => setCategory(e.target.value)}
            style={{ width: "100%", marginBottom: 10, background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 12px", color: "var(--text)", fontSize: 13, fontFamily: "inherit", outline: "none" }}>
            <option value="">No category</option>
            {playCategories.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
          </select>
        )}
        {!isDrill && !local && playbookPicker}

        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: showMoreTools ? 6 : 8 }}>
          {(isDrill ? DRILL_PRIMARY_TOOLS : PRIMARY_TOOLS).map(({ tool: t, label, icon }) => (
            <button key={label} onClick={() => { setTool(t); setStampAction(null); }}
              style={{ padding: "6px 10px", fontSize: 13, border: tool === t ? "2px solid var(--gold)" : "1px solid var(--border)", borderRadius: "8px", background: tool === t ? "rgba(240,192,64,0.12)" : "transparent" }}>
              {t === "shot" ? <img className="shot-icon" src="/shot-icon.png" alt="" style={{ width: 14, height: 14, verticalAlign: -2, marginRight: 4 }} /> : icon + " "}
              {label}
            </button>
          ))}
          <span style={{ width: 1, alignSelf: "stretch", background: "var(--border)", margin: "0 2px" }} />
          <button onClick={() => setShowMoreTools((v) => !v)}
            style={{ padding: "6px 10px", fontSize: 13, border: "1px solid var(--border)", borderRadius: "8px", background: showMoreTools ? "var(--surface2)" : "transparent" }}>
            {showMoreTools ? "▴" : "▾"} More tools
          </button>
        </div>

        {showMoreTools && (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8, padding: "8px 8px", background: "var(--surface2)", borderRadius: 8 }}>
            {(isDrill ? DRILL_MORE_TOOLS : MORE_TOOLS).map(({ tool: t, label, icon }) => (
              <button key={label} onClick={() => { setTool(t); setStampAction(null); setShowMoreTools(false); }}
                style={{ padding: "6px 10px", fontSize: 13, border: tool === t ? "2px solid var(--gold)" : "1px solid var(--border)", borderRadius: "8px", background: tool === t ? "rgba(240,192,64,0.12)" : "var(--surface)" }}>
                {icon} {label}
              </button>
            ))}
            <button onClick={() => { flipCurrentStep(); setShowMoreTools(false); }} style={{ padding: "6px 10px", fontSize: 13, border: "1px solid var(--border)", borderRadius: "8px", background: "var(--surface)" }}>↔ Flip step</button>
            <button onClick={() => { flipEntirePlay(); setShowMoreTools(false); }} style={{ padding: "6px 10px", fontSize: 13, border: "1px solid var(--border)", borderRadius: "8px", background: "var(--surface)" }}>↔ Flip entire play</button>
          </div>
        )}

        {holdControl}
        {drillControls}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 8, paddingTop: 8, borderTop: "1px solid var(--border)" }}>
          <button onClick={undo} disabled={!history.length} style={{ padding: "6px 10px" }}>↩ Undo</button>
          <button onClick={redo} disabled={!future.length} style={{ padding: "6px 10px" }}>↪ Redo</button>
          {selected && <button onClick={deleteSelected} style={{ padding: "6px 10px" }}>🗑 Delete selected</button>}
          {selected && selected.kind === "player" && <button onClick={duplicateSelectedPlayer} style={{ padding: "6px 10px" }}>⧉ Duplicate player</button>}
          <button onClick={() => setPlaySignal((s) => s + 1)} className="coach-add-btn">▶ Play frame</button>
          {frames.length > 1 && <button onClick={previewAllBeats} style={{ padding: "6px 10px" }}>▶▶ Preview full play</button>}
          {!isDrill && <button onClick={() => setShowPreview3D(true)} style={{ padding: "6px 10px" }}>🧊 Watch live</button>}
        </div>

        {stampAction && (
          // A bar of its own, readable in light and dark mode, with buttons
          // that match the toolbar above.
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 13, marginBottom: 6,
            padding: "6px 10px", borderRadius: 8, background: "rgba(240,192,64,0.12)", border: "1px solid var(--gold)", color: "var(--gold-text)" }}>
            <span style={{ flex: 1, minWidth: 160 }}>Click the court to stamp in <b>"{stampAction.name}"</b></span>
            <button onClick={() => setStampFlip((f) => !f)} title="Mirror it left-to-right"
              style={{ fontSize: 12, fontWeight: 600, padding: "4px 10px", borderRadius: 6, cursor: "pointer", fontFamily: "inherit",
                ...(stampFlip
                  ? { background: "var(--gold)", color: "#1a1a1a", border: "1px solid var(--gold)" }
                  : { background: "var(--surface)", color: "var(--text)", border: "1px solid var(--border)" }) }}>⇋ {stampFlip ? "Flipped" : "Flip"}</button>
            <button onClick={() => { setStampAction(null); setStampFlip(false); }}
              style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, cursor: "pointer", fontFamily: "inherit", background: "transparent", color: "var(--muted)", border: "1px solid var(--border)" }}>Cancel</button>
          </div>
        )}

        <div
          onClickCapture={(e) => {
            if (!stampAction) return;
            const svg = (e.currentTarget as HTMLDivElement).querySelector("svg")!;
            const rect = svg.getBoundingClientRect();
            const x = ((e.clientX - rect.left) / rect.width) * CANVAS_W;
            const y = ((e.clientY - rect.top) / rect.height) * CANVAS_H;
            stampActionAt(activeStamp!, x, y);
            setStampPreviewPos(null);
          }}
          onMouseMove={(e) => {
            if (!stampAction) return;
            const svg = (e.currentTarget as HTMLDivElement).querySelector("svg")!;
            const rect = svg.getBoundingClientRect();
            const x = ((e.clientX - rect.left) / rect.width) * CANVAS_W;
            const y = ((e.clientY - rect.top) / rect.height) * CANVAS_H;
            setStampPreviewPos({ x, y });
          }}
          onMouseLeave={() => setStampPreviewPos(null)}
          // Fit the court to the window's height on a laptop: the court is
          // 10 wide for every 7 tall, so its width is capped at what keeps
          // it (plus the tools and step buttons) on screen without scrolling.
          style={{ background: "var(--surface2)", borderRadius: 12, padding: 12,
            maxWidth: "min(100%, max(420px, calc((100vh - 230px) * 600 / 420 + 24px)))", marginLeft: "auto", marginRight: "auto" }}
        >
          <PlayCanvas
            frame={frame}
            courtTemplate={courtTemplate}
            roster={rosterMap}
            edit={!stampAction}
            tool={tool}
            onAddPlayer={addPlayer}
            onAddDefender={addDefender}
            onSetBall={setBall}
            onAddAction={addAction}
            onGhostMark={(i, x, y) => updateFrame((f) => toggleGhostMark(f, i, x, y))}
            onErase={eraseNear}
            onToggleHandoff={toggleHandoff}
            onMovePlayer={movePlayer}
            onMoveDefender={moveDefender}
            onMoveBall={moveBall}
            onMoveActionPoint={moveActionPoint}
            onMoveActionWhole={moveActionWhole}
            onSetActionCurve={setActionCurve}
            onSetActionCurve2={setActionCurve2}
            onAddText={addText}
            onMoveText={moveText}
            onEditText={editText}
            onAddZone={addZone}
            onMoveZone={moveZone}
            onAddCone={addCone}
            onMoveCone={moveCone}
            onAddCoach={addCoach}
            onMoveCoach={moveCoach}
            onAddShot={addShot}
            selected={selected}
            onSelect={setSelected}
            onAddDrawing={addDrawing}
            labels={labelMode}
            marks={marks}
            onAddExtraBall={addExtraBall}
            onMoveExtraBall={moveExtraBall}
            onSetLineDir={isDrill ? setLineDir : undefined}
            playSignal={playSignal}
            onPlayDone={handlePreviewBeatDone}
            stampPreview={activeStamp && stampPreviewPos ? computeStampGhost(activeStamp, stampPreviewPos.x, stampPreviewPos.y) : null}
          />
        </div>

        {restepIdx !== null && restepAffectedCount(frames, restepIdx, restepBase.current?.frame) > 0 && (() => {
          const n = restepAffectedCount(frames, restepIdx, restepBase.current?.frame);
          const which = n === 1 ? `Step ${restepIdx + 2}` : `Steps ${restepIdx + 2}–${restepIdx + 1 + n}`;
          return (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap",
              background: "rgba(240,192,64,0.09)", border: "1px solid rgba(240,192,64,0.35)", borderRadius: 8,
              padding: "8px 10px", marginBottom: 8 }}>
              <span style={{ fontSize: 12, color: "var(--text)", lineHeight: 1.4 }}>
                {which} {n === 1 ? "was" : "were"} built from this step. Update {n === 1 ? "it" : "them"}?
              </span>
              <span style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                <button onClick={applyRestep}
                  style={{ padding: "5px 11px", fontSize: 12, fontWeight: 600, border: "none", borderRadius: 6, background: "var(--gold)", color: "#12141a", cursor: "pointer", fontFamily: "inherit" }}>
                  Update
                </button>
                <button onClick={() => { setRestepIdx(null); restepBase.current = null; }}
                  style={{ padding: "5px 11px", fontSize: 12, border: "1px solid var(--border)", borderRadius: 6, background: "transparent", color: "var(--muted)", cursor: "pointer", fontFamily: "inherit" }}>
                  Dismiss
                </button>
              </span>
            </div>
          );
        })()}
        <div style={{ display: "flex", gap: 6, marginTop: 10, flexWrap: "wrap", alignItems: "center" }}>
          {frames.map((f, i) => (
            <button key={i} onClick={() => setFrameIdx(i)} title={stepButtonText(f, i)}
              style={{ padding: "6px 10px", border: i === frameIdx ? "2px solid var(--gold)" : "1px solid var(--border)", borderRadius: "8px",
                maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {stepButtonText(f, i)}
            </button>
          ))}
          <button onClick={addFrame} style={{ padding: "6px 10px" }}>+ Add step</button>
          <button onClick={duplicateFrame} style={{ padding: "6px 10px" }}>⧉ Duplicate step</button>
          {frames.length > 1 && <button onClick={() => deleteFrame(frameIdx)} style={{ padding: "6px 10px" }}>Delete step</button>}
          <span style={{ fontSize: 12, color: "var(--muted)" }}>{isDrill ? "A drill can be several steps — e.g. \"pass and follow\" then \"rotate to the next line\"." : "A play can be several sequential steps — e.g. \"screen sets\" then \"cut\"."}</span>
        </div>
        <div style={{ marginTop: 10 }}>{renderStepDetails()}</div>

        <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
          <button onClick={handleSave} disabled={saving} className="coach-add-btn">
            {saving ? "Saving…" : local ? (local.saveLabel ?? "Use this diagram") : drill || existingPlay?.kind === "drill" ? "Save diagram" : "Save play"}
          </button>
          {currentUserRole === "player" && (
            <button onClick={() => setShowShare((v) => !v)} style={{ padding: "8px 14px" }}>Share with coach</button>
          )}
          {onClose && <button onClick={handleClose} style={{ padding: "8px 14px" }}>Close</button>}
          {existingPlay && !local && <button onClick={handleDelete} style={{ padding: "8px 14px", color: "#ff7b7b" }}>🗑 {isDrill ? "Delete diagram" : "Delete play"}</button>}
        </div>

        {showShare && (
          <div style={{ marginTop: 8, padding: 10, background: "var(--surface2)", borderRadius: "8px" }}>
            {staff.map((s) => (
              <button key={s.id} onClick={() => handleShare(s.id)} style={{ display: "block", padding: "6px 10px", marginBottom: 4 }}>{s.name}</button>
            ))}
            {staff.length === 0 && <p style={{ fontSize: 13, color: "var(--muted)" }}>No coaches found.</p>}
          </div>
        )}

        {toast && <p style={{ fontSize: 13, color: "var(--gold)", marginTop: 8 }}>{toast}</p>}
        {showTemplatePicker && (
          <TemplatePickerModal
            formations={formations.filter((f) => f.side !== "drill")}
            canDelete={currentUserRole === "admin"}
            onPick={applyFormation}
            onDelete={handleDeleteFormation}
            onEdit={(f) => { setEditingTemplate(f); setShowTemplatePicker(false); }}
            onClose={() => setShowTemplatePicker(false)}
          />
        )}
        {editingTemplate && (
          <TemplateEditorModal
            formation={editingTemplate}
            onClose={() => setEditingTemplate(null)}
            onSaved={(updated) => {
              setFormations((list) => list.map((f) => (f.id === updated.id ? updated : f)));
              setEditingTemplate(null);
            }}
          />
        )}
      </div>

      <div>
        {drillSetupsPanel}
        {!isDrill && !existingPlay && currentUserRole !== "player" && (
          <div style={{ marginBottom: 16 }}>
            <h3 style={{ fontSize: 14, marginBottom: 8 }}>Templates</h3>
            <button onClick={() => setShowTemplatePicker(true)} className="coach-add-btn" style={{ width: "100%", justifyContent: "center", marginBottom: 6 }}>
              🖼️ Pick a template
            </button>
            <div style={{ display: "flex", gap: 4, marginBottom: 4 }}>
              <button onClick={() => saveCurrentFrameAsFormation("offense")} style={{ flex: 1, padding: "6px 8px", fontSize: 12 }}>+ Save offense</button>
              <button onClick={() => saveCurrentFrameAsFormation("defense")} style={{ flex: 1, padding: "6px 8px", fontSize: 12 }}>+ Save defense</button>
            </div>
            <div style={{ display: "flex", gap: 4 }}>
              <button onClick={() => saveCurrentFrameAsFormation("blob")} style={{ flex: 1, padding: "6px 8px", fontSize: 12 }}>+ Save blob</button>
              <button onClick={() => saveCurrentFrameAsFormation("slob")} style={{ flex: 1, padding: "6px 8px", fontSize: 12 }}>+ Save slob</button>
            </div>
          </div>
        )}

        <h3 style={{ fontSize: 14, marginBottom: 8 }}>Saved actions</h3>
        {savedActions.map((a) => (
          <div key={a.id} style={{ display: "flex", gap: 4, marginBottom: 4 }}>
            <button onClick={() => setStampAction(a)} style={{ flex: 1, textAlign: "left", padding: "6px 8px", fontSize: 13 }}>
              🔖 {a.name}
            </button>
            {(currentUserRole === "player" || currentUserRole === "admin") && (
              <button onClick={async () => { await deleteSavedAction(a.id); setSavedActions((s) => s.filter((x) => x.id !== a.id)); }} style={{ padding: "6px 8px", fontSize: 12 }}>✕</button>
            )}
          </div>
        ))}
        {savedActions.length === 0 && <p style={{ fontSize: 13, color: "var(--muted)" }}>None yet.</p>}
        <button onClick={saveCurrentFrameAsAction} style={{ width: "100%", padding: "6px 8px", fontSize: 13, marginTop: 6 }}>
          + Save current step as action
        </button>

        {!isDrill && <>
        <h3 style={{ fontSize: 14, margin: "16px 0 8px" }}>Link players to roster</h3>
        {frame.players.map((p, i) => (
          <div key={i} style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
            <span style={{ fontSize: 12, width: 20 }}>#{p.num}</span>
            <select value={p.profile_id ?? ""} onChange={(e) => assignRoster(i, e.target.value)}
              style={{ flex: 1, fontSize: 12, background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "6px 8px", color: "var(--text)", fontFamily: "inherit", outline: "none" }}>
              <option value="">— unassigned —</option>
              {roster.map((r) => <option key={r.id} value={r.id}>{r.name}{r.jersey != null ? ` (#${r.jersey})` : ""}</option>)}
            </select>
          </div>
        ))}
        {frame.players.length === 0 && <p style={{ fontSize: 13, color: "var(--muted)" }}>Place players on the court to link them.</p>}
        </>}
      </div>
    </div>
  );
}
