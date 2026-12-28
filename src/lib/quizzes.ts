// src/lib/quizzes.ts
// Player quizzes built from a scout sheet.
//
// Coaches read and write quiz content directly (RLS: is_staff). Players
// never touch the tables: every player action is a database function
// (supabase/migrations/161_quizzes.sql) that grades on the server, so
// nothing the phone sends can change a score, and the answer key only
// reaches the phone after the answer it belongs to is locked.

import { supabase } from "./supabase";
import { getClipsByIds } from "./filmClips";
import { Play, PlayFrame, PlayAction, getPlaybookPlays, stepName, deriveNextFrame, cleanNote } from "./plays";
import {
  getScoutSheet, getScoutPlayers, getDefenseSections, getScoutSheetPrintContext, getOffenseSets, getSpecials,
  ensureScoutSheetForGame, ScoutPlayer,
} from "./scoutSheets";
import {
  OFF_STRENGTH_STARTERS, PLAN_TO_GUARD_STARTERS, PLAN_TO_ATTACK_STARTERS, TEAM_OFF_STRENGTH_STARTERS,
  PRESS_OPTS, PRESS_PLAN_OPTS, BLOB_SLOB_D_OPTS, BLOB_SLOB_D_PLAN_OPTS,
  STRUCTURE_OPTS, STRUCTURE_PLAN_OPTS, OFF_BALL_OPTS, OFF_BALL_PLAN_OPTS,
  BALL_SCREEN_OPTS, BALL_SCREEN_PLAN_OPTS, ZONE_TYPE_OPTS, ZONE_STRUCTURE_OPTS, ZONE_PLAN_OPTS,
} from "./scoutOptions";

// ── Types ─────────────────────────────────────────────────────

export type QuizStatus = "draft" | "published" | "archived";
export type FeedbackMode = "end" | "immediate";
export type QuestionSource = "sheet" | "ai" | "coach";

export interface Quiz {
  id: string;
  scout_sheet_id: string | null;
  game_id: string | null;
  title: string;
  version: number;
  status: QuizStatus;
  feedback_mode: FeedbackMode;
  allow_retakes: boolean;
  /** Every attempt, the first too, gets its own question order (SQL 235). */
  shuffle_questions?: boolean;
  time_limit_seconds: number | null;
  show_time_to_coaches: boolean;
  roster_ids: string[];            // the teams "everyone" means (162)
  due_at: string | null;           // standalone quizzes; scout quizzes use tip-off
  playbook_id: string | null;      // play quizzes (163)
  source_play_ids: string[];
  play_settings: PlayQuizSettings | Record<string, never>;
  replaces_quiz_id: string | null;
  tap_tolerance: TapTolerance;         // 166
  review_game_id: string | null;       // 169: game-review quizzes
  published_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export type QuizSettings = Pick<Quiz, "feedback_mode" | "allow_retakes" | "shuffle_questions" | "time_limit_seconds" | "show_time_to_coaches"
  | "title" | "roster_ids" | "due_at" | "play_settings" | "tap_tolerance">;

export type QuizKind = "scout" | "plays" | "review" | "standalone";
export const quizKind = (q: Pick<Quiz, "scout_sheet_id"> & Partial<Pick<Quiz, "playbook_id" | "source_play_ids" | "review_game_id">>): QuizKind =>
  q.scout_sheet_id ? "scout"
  : q.review_game_id ? "review"
  : (q.playbook_id || (q.source_play_ids?.length ?? 0) > 0) ? "plays"
  : "standalone";

// ── Play quiz types (163) ─────────────────────────────────────

/**
 * Kinds of play question. two_part is a builder choice only: it makes a
 * linked pair -- a what_next, then a tap_place (or who_ball for a pass).
 */
export type PlayQType = "what_next" | "who_ball" | "name_play" | "tap_place" | "fill_read" | "two_part";
/**
 * Every question type: the play types, plus "multi" -- check all that
 * apply (SQL 250), a plain question with more than one right answer.
 */
export type QType = PlayQType | "multi" | "name_clip";
export const MULTI_LABEL = "Check all that apply";
/** A question type's name, for badges. */
export const qtypeLabel = (t: QType): string =>
  t === "multi" ? MULTI_LABEL : t === "name_clip" ? "Name that set 🎬" : PLAY_QTYPE_LABEL[t];

/** A film clip shown with a question: plays once, then the answers appear. */
export interface QuizClip { youtube_id: string; start: number; end: number; }

/**
 * The visual for a clip question. hide_after makes every screen wait for
 * the clip before showing answers; the frames are blank placeholders,
 * one per 3 seconds of film, so the server's time allowance for playing
 * (10s + 3s per frame -- SQL 165/251) covers the whole clip. The clip's
 * title is never sent: it would often give the set away.
 */
export function clipVisual(clip: QuizClip): QuizVisual {
  const secs = Math.max(1, clip.end - clip.start);
  const blank = { players: [], defenders: [], ball: null, actions: [] } as unknown as PlayFrame;
  return {
    court_template: "", hide_after: true,
    frames: Array.from({ length: Math.ceil(secs / 3) }, () => blank),
    clip: { youtube_id: clip.youtube_id, start: Math.floor(clip.start), end: Math.ceil(clip.end) },
  };
}
export const PLAY_QTYPE_LABEL: Record<PlayQType, string> = {
  what_next: "What happens next",
  who_ball: "Who gets the ball",
  name_play: "Name that play",
  tap_place: "Where do you go",
  fill_read: "Fill in the read",
  two_part: "What, then where",
};

/** How close a tap must land, in court units (the court is 600 wide). Mirrors quiz_tap_radius in SQL. */
export type TapTolerance = "strict" | "normal" | "loose";
export const TAP_RADIUS: Record<TapTolerance, number> = { strict: 30, normal: 50, loose: 75 };
export interface TapPoint { x: number; y: number; }

/** What a play quiz was built with, so Regenerate repeats it. */
export interface PlayQuizSettings {
  types: Partial<Record<PlayQType, number>>;   // type -> questions per play (0/absent = off)
  maxQuestions: number;
  /**
   * Only questions about these positions (the numbers as drawn), by play id.
   * Missing or empty = every position. Set by a player's Quiz myself; coach
   * quizzes never set it. "Fill in the read" isn't about one position, so a
   * play with positions picked skips it.
   */
  positionsByPlay?: Record<string, number[]>;
}

/**
 * The court shown WITH a question. Never contains the step that answers
 * it: "what happens next" shows positions only; "name that play" shows
 * the opening steps with no title.
 */
export interface QuizVisual {
  court_template: string;
  frames: PlayFrame[];
  /** Animate these frames, then hide the court before answers appear. */
  hide_after?: boolean;
  /**
   * The steps BEFORE the one asked about, in order, with their arrows --
   * played as a lead-up so the player knows where they are in the play.
   * Never includes the step being asked about.
   */
  lead_frames?: PlayFrame[];
  caption?: string | null;
  /** Shown as a header above the court: which play and which step. */
  heading?: QuizHeading | null;
  /** Two-part questions: which part this is. */
  part?: { n: number; of: number } | null;
  /** "Where do you go" questions: how the tap draws (a cut, a screen, a dribble). */
  tap_action?: "move" | "screen" | "dribble" | null;
  /** A film clip instead of a court (Name that set 🎬, or a clip a coach attached). */
  clip?: QuizClip | null;
}

/** The play and step a question is about, shown big above the court. */
export interface QuizHeading {
  play: string;
  stepNumber: number;          // 1-based
  stepName: string | null;     // the coach's name for the step, if any
  ballHolder: number | null;   // jersey number of whoever has the ball
}

/** The answering step, sent only once the answer is locked. */
export interface QuizReveal {
  court_template: string;
  frame: PlayFrame;
  caption?: string | null;
  heading?: QuizHeading | null;
}

export interface QuizOption { id: string; label: string; sort_order: number; }

/** A question as the coach sees it: with its key and who it goes to. */
export interface QuizQuestion {
  id: string;
  quiz_id: string;
  sort_order: number;
  prompt: string;
  source: QuestionSource;
  family: string | null;
  options: QuizOption[];
  correct_option_id: string | null;
  /** Check all that apply: every right answer (SQL 250). Empty otherwise. */
  correct_option_ids: string[];
  explanation: string | null;
  assignee_ids: string[];          // empty = everyone on the game's roster
  qtype: QType | null;
  visual: QuizVisual | null;
  reveal: QuizReveal | null;
  correct_point: TapPoint | null;   // tap_place only
  group_id: string | null;          // the parts of a two-part question share one
  group_part: number | null;
  /** The whole drawing the question came from (SQL 234) -- coaches only, on the answer key. */
  diagram: QuizDiagram | null;
}

/**
 * The whole drawing a play question was made from: every step (SQL 234).
 * Kept on the answer key, which only coaches can read -- the later steps
 * would give away "where do you go" answers. Lets a diagram drawn in one
 * quiz be reused for a different question, here or in another quiz.
 */
export interface QuizDiagram { title: string; court_template: string; frames: PlayFrame[]; }

/** A question before it's saved: options by text, correct one by index. */
export interface QuestionDraft {
  prompt: string;
  options: string[];
  correctIndex: number;
  explanation: string | null;
  source: QuestionSource;
  family: string | null;
  assigneeIds: string[];
  qtype?: QType | null;
  /** Check all that apply: the positions of every right answer. correctIndex is the first. */
  correctIndexes?: number[] | null;
  visual?: QuizVisual | null;
  reveal?: QuizReveal | null;
  /** tap_place: the spot the play sends the player. No options. */
  correctPoint?: TapPoint | null;
  /** Two-part questions: shared id and which part. */
  groupId?: string | null;
  groupPart?: number | null;
  /** The whole drawing it came from (SQL 234). */
  diagram?: QuizDiagram | null;
}

export interface QuizBundle { quiz: Quiz; questions: QuizQuestion[]; }

// ── Small helpers ─────────────────────────────────────────────

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function uniq(arr: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of arr) {
    const k = x.trim().toLowerCase();
    if (!x.trim() || seen.has(k)) continue;
    seen.add(k);
    out.push(x.trim());
  }
  return out;
}

/** "#23 Carter", "#23", or the name -- how a scout player is referred to. */
export function scoutPlayerLabel(p: Pick<ScoutPlayer, "number" | "name">): string {
  const last = (p.name ?? "").trim().split(/\s+/).slice(-1)[0] ?? "";
  if (p.number) return last ? `#${p.number} ${last}` : `#${p.number}`;
  return p.name || "their player";
}

/**
 * A multiple-choice question from a chip list: one chip that IS on the
 * sheet is the right answer; the wrong answers come from the same starter
 * list, minus anything that's also on the sheet (so a wrong answer is
 * never secretly right). Returns null if there aren't enough wrong
 * answers to make it a real question.
 */
function chipQuestion(args: {
  prompt: string;
  onSheet: string[];
  pool: string[];
  family: string;
  assigneeIds?: string[];
  explanationPrefix?: string;
}): QuestionDraft | null {
  const onSheet = uniq(args.onSheet);
  if (!onSheet.length) return null;
  const onSheetKeys = new Set(onSheet.map(s => s.toLowerCase()));
  const wrong = shuffle(uniq(args.pool).filter(x => !onSheetKeys.has(x.toLowerCase()))).slice(0, 3);
  if (wrong.length < 1) return null;
  const correct = shuffle(onSheet)[0];
  const prefix = args.explanationPrefix ?? "On the scout sheet";
  return {
    prompt: args.prompt,
    options: [correct, ...wrong],
    correctIndex: 0,
    explanation: `${prefix}: ${onSheet.join(" · ")}.`,
    source: "sheet",
    family: args.family,
    assigneeIds: args.assigneeIds ?? [],
  };
}

// ── Scout sections ───────────────────────────────────────────
// Scout quiz questions follow the sheet's own order: Personnel (matchups
// and their players), Offense (team offense, their sets), Defense (their
// defenses, press, inbounds D), Specials (their BLOB/SLOB sets), Keys.

export type ScoutSection = "personnel" | "offense" | "defense" | "specials" | "keys";
export const SCOUT_SECTIONS: ScoutSection[] = ["personnel", "offense", "defense", "specials", "keys"];
export const SCOUT_SECTION_LABEL: Record<ScoutSection, string> = {
  personnel: "Personnel", offense: "Offense", defense: "Defense", specials: "Specials", keys: "Keys to the game",
};

/** Which part of the scout a question comes from; null for coach/AI questions. */
export function scoutSectionOf(family: string | null | undefined): ScoutSection | null {
  const f = family ?? "";
  if (!f) return null;
  // A section the coach picked for their own question.
  if (f.startsWith("section:")) { const s = f.slice(8) as ScoutSection; return SCOUT_SECTIONS.includes(s) ? s : null; }
  if (f.startsWith("matchup_") || f.startsWith("personnel_")) return "personnel";
  if (f === "team_offense" || f === "scout_play" || f === "scout_clip_set") return "offense";
  if (f === "scout_special" || f === "scout_clip_special") return "specials";
  if (f.startsWith("defense_") || f.startsWith("press") || f.startsWith("oob_defense")) return "defense";
  if (f.startsWith("scout_key")) return "keys";
  return null;
}

/**
 * Each question's section, with a coach- or AI-written question (no
 * section of its own) counting as part of the section above it -- so a
 * question the coach moved under Offense is an Offense question.
 */
export function effectiveSections<T extends { family: string | null }>(list: T[]): (ScoutSection | null)[] {
  let last: ScoutSection | null = null;
  return list.map(q => { const s = scoutSectionOf(q.family); if (s) last = s; return s ?? last; });
}

/** Stable sort into scout-section order; questions with no section keep their place at the end. */
export function groupBySection<T extends { family: string | null }>(list: T[]): T[] {
  const rank = (q: T) => { const s = scoutSectionOf(q.family); return s ? SCOUT_SECTIONS.indexOf(s) : SCOUT_SECTIONS.length; };
  return list.map((q, i) => ({ q, i })).sort((a, b) => rank(a.q) - rank(b.q) || a.i - b.i).map(x => x.q);
}

// ── Generating from the scout sheet ──────────────────────────

/**
 * Every question the sheet's structured fields can produce on their own.
 * Free-text fields (set descriptions, plans to defend, notes, keys to the
 * game) aren't used here -- that's what the AI draft is for.
 */
export async function buildQuestionsFromSheet(scoutSheetId: string): Promise<QuestionDraft[]> {
  const [sheet, players, defense] = await Promise.all([
    getScoutSheet(scoutSheetId), getScoutPlayers(scoutSheetId), getDefenseSections(scoutSheetId),
  ]);
  if (!sheet) throw new Error("Scout sheet not found");
  const out: QuestionDraft[] = [];
  const push = (...qs: (QuestionDraft | null)[]) => { for (const q of qs) if (q) out.push(q); };

  // ── Matchups: each goes to the player assigned to guard him ──
  for (const p of players) {
    const who = scoutPlayerLabel(p);
    const assignees = p.assigned_to_profile_id ? [p.assigned_to_profile_id] : [];
    const yours = assignees.length > 0;

    if (p.dominant_hand && (yours || p.is_starter)) {
      const right = p.dominant_hand === "R";
      out.push({
        prompt: yours ? `You're guarding ${who}. What's his strong hand?` : `What's ${who}'s strong hand?`,
        options: right ? ["Right", "Left"] : ["Left", "Right"],
        correctIndex: 0,
        explanation: `${who} is ${right ? "right" : "left"}-handed.${p.plan_to_guard.length ? ` Plan: ${p.plan_to_guard.join(" · ")}.` : ""}`,
        source: "sheet",
        family: yours ? "matchup_hand" : "personnel_hand",
        assigneeIds: assignees,
      });
    }
    if (!yours) continue;   // the rest only make sense for his defender
    push(chipQuestion({
      prompt: `What's our plan to guard ${who}?`,
      onSheet: p.plan_to_guard, pool: PLAN_TO_GUARD_STARTERS,
      family: "matchup_plan", assigneeIds: assignees, explanationPrefix: `Plan to guard ${who}`,
    }));
    push(chipQuestion({
      prompt: `What does ${who} do best?`,
      onSheet: p.offensive_strengths, pool: OFF_STRENGTH_STARTERS,
      family: "matchup_strength", assigneeIds: assignees, explanationPrefix: `${who}'s strengths`,
    }));
    push(chipQuestion({
      prompt: `How do we attack ${who} when he's guarding us?`,
      onSheet: p.plan_to_attack, pool: PLAN_TO_ATTACK_STARTERS,
      family: "matchup_attack", assigneeIds: assignees, explanationPrefix: `Plan to attack ${who}`,
    }));
  }

  // ── Personnel, for everyone: "which of these is a shooter?" ──
  // One question per strength that 1-2 players have and at least two
  // don't, capped at three so the quiz isn't all personnel.
  const labelled = players.filter(p => p.number || p.name);
  let personnelCount = 0;
  for (const chip of ["Shooter", "Driver", "Post up", "Rebounder", "Playmaker"]) {
    if (personnelCount >= 3) break;
    const has = labelled.filter(p => p.offensive_strengths.some(s => s.toLowerCase() === chip.toLowerCase()));
    const lacks = labelled.filter(p => !has.includes(p));
    if (has.length < 1 || lacks.length < 2) continue;
    // Two or more have it: check all that apply (SQL 250), up to 3 right
    // answers and enough wrong ones to make 5.
    if (has.length >= 2) {
      const rights = shuffle(has).slice(0, 3);
      const wrongs = shuffle(lacks).slice(0, Math.max(2, 5 - rights.length));
      out.push({
        prompt: `Which of their players are ${chip.toLowerCase() === "post up" ? "post-up threats" : `${chip.toLowerCase()}s`}? Check all that apply.`,
        options: [...rights, ...wrongs].map(scoutPlayerLabel),
        correctIndex: 0,
        correctIndexes: rights.map((_, j) => j),
        explanation: `${has.map(scoutPlayerLabel).join(", ")} — ${chip.toLowerCase()}.`,
        source: "sheet",
        family: `personnel_${chip.toLowerCase().replace(/\s+/g, "_")}`,
        assigneeIds: [],
        qtype: "multi",
      });
      personnelCount++;
      continue;
    }
    const right = shuffle(has)[0];
    const wrong = shuffle(lacks).slice(0, 3);
    out.push({
      prompt: `Which of their players is a ${chip.toLowerCase()}?`,
      options: [scoutPlayerLabel(right), ...wrong.map(scoutPlayerLabel)],
      correctIndex: 0,
      explanation: `${has.map(scoutPlayerLabel).join(" and ")} — ${chip.toLowerCase()}.`,
      source: "sheet",
      family: `personnel_${chip.toLowerCase().replace(/\s+/g, "_")}`,
      assigneeIds: [],
    });
    personnelCount++;
  }

  // ── Keys to the game ──
  push(...await keyQuestions(scoutSheetId, sheet.keys_to_game ?? [], sheet.opponent_id));

  // ── Team offense ──
  push(chipQuestion({
    prompt: "Which of these is a strength of their offense?",
    onSheet: sheet.team_offensive_strengths ?? [], pool: TEAM_OFF_STRENGTH_STARTERS,
    family: "team_offense", explanationPrefix: "Their offense",
  }));

  // ── Defense ──
  const bySlot: Record<string, any> = {};
  defense.forEach(d => { bySlot[d.slot] = d.data; });

  const defenseQuestions = (data: any, label: "main" | "secondary") => {
    if (!data?.base) return;
    const their = label === "main" ? "their" : "their secondary";
    out.push({
      prompt: label === "main" ? "What's their main defense?" : "What's their secondary defense?",
      options: data.base === "man" ? ["Man", "Zone"] : ["Zone", "Man"],
      correctIndex: 0,
      explanation: `${label === "main" ? "Main" : "Secondary"} defense: ${data.base}.`,
      source: "sheet", family: `defense_${label}_base`, assigneeIds: [],
    });
    if (data.base === "man" && data.man) {
      const m = data.man;
      if (label === "main" && m.court) {
        out.push({
          prompt: "Do they pick up full court or half court?",
          options: m.court === "full" ? ["Full court", "Half court"] : ["Half court", "Full court"],
          correctIndex: 0, explanation: `They pick up ${m.court} court.`,
          source: "sheet", family: "defense_court", assigneeIds: [],
        });
      }
      push(chipQuestion({ prompt: `How does ${their} man defense guard ball screens?`, onSheet: m.ballScreen ?? [], pool: BALL_SCREEN_OPTS, family: `defense_${label}_ball_screen`, explanationPrefix: "Ball screens" }));
      push(chipQuestion({ prompt: "What's our plan against their ball-screen coverage?", onSheet: m.ballScreenPlan ?? [], pool: BALL_SCREEN_PLAN_OPTS, family: `defense_${label}_ball_screen_plan`, explanationPrefix: "Our plan" }));
      push(chipQuestion({ prompt: `How does ${their} man defense guard off-ball screens?`, onSheet: m.offBall ?? [], pool: OFF_BALL_OPTS, family: `defense_${label}_off_ball`, explanationPrefix: "Off-ball screens" }));
      push(chipQuestion({ prompt: "What's our plan against their off-ball screen defense?", onSheet: m.offBallPlan ?? [], pool: OFF_BALL_PLAN_OPTS, family: `defense_${label}_off_ball_plan`, explanationPrefix: "Our plan" }));
      push(chipQuestion({ prompt: `Which describes ${their} man defense?`, onSheet: m.structure ?? [], pool: STRUCTURE_OPTS, family: `defense_${label}_structure`, explanationPrefix: "Their man defense" }));
      push(chipQuestion({ prompt: "What's our plan against their man defense?", onSheet: m.structurePlan ?? [], pool: STRUCTURE_PLAN_OPTS, family: `defense_${label}_structure_plan`, explanationPrefix: "Our plan" }));
    }
    if (data.base === "zone" && data.zone) {
      const z = data.zone;
      push(chipQuestion({ prompt: `What zone ${label === "main" ? "do they play" : "do they switch to"}?`, onSheet: z.type ?? [], pool: ZONE_TYPE_OPTS, family: `defense_${label}_zone_type`, explanationPrefix: "Their zone" }));
      push(chipQuestion({ prompt: "Which describes their zone?", onSheet: z.structure ?? [], pool: ZONE_STRUCTURE_OPTS, family: `defense_${label}_zone_structure`, explanationPrefix: "Their zone" }));
      push(chipQuestion({ prompt: "What's our plan against their zone?", onSheet: z.plan ?? [], pool: ZONE_PLAN_OPTS, family: `defense_${label}_zone_plan`, explanationPrefix: "Our plan" }));
    }
  };
  defenseQuestions(bySlot.primary, "main");
  defenseQuestions(bySlot.secondary, "secondary");

  push(chipQuestion({ prompt: "What press do they run?", onSheet: bySlot.press?.chips ?? [], pool: PRESS_OPTS, family: "press", explanationPrefix: "Their press" }));
  push(chipQuestion({ prompt: "What's our press break against them?", onSheet: bySlot.press?.plan ?? [], pool: PRESS_PLAN_OPTS, family: "press_plan", explanationPrefix: "Our press break" }));
  push(chipQuestion({ prompt: "How do they defend our out-of-bounds plays?", onSheet: bySlot.blob_slob_d?.chips ?? [], pool: BLOB_SLOB_D_OPTS, family: "oob_defense", explanationPrefix: "Their inbounds defense" }));
  push(chipQuestion({ prompt: "What's our plan against their inbounds defense?", onSheet: bySlot.blob_slob_d?.plan ?? [], pool: BLOB_SLOB_D_PLAN_OPTS, family: "oob_defense_plan", explanationPrefix: "Our plan" }));

  return out;
}

/** What a scout quiz asks about the opponent's linked plays, by default. */
export const DEFAULT_SCOUT_PLAY_SETTINGS: PlayQuizSettings = {
  types: { name_play: 1, what_next: 1, who_ball: 1 },
  maxQuestions: 15,
};

/**
 * Questions from the plays linked to the sheet's offense sets and
 * BLOB/SLOB specials: Name that set (the whole set plays, the court hides,
 * pick its call name from their other linked sets), What happens next and
 * Who gets the ball. Numbers are positions as drawn, so prompts say "their
 * 4". The set's "plan to defend" joins the explanation when written.
 * Only plays this coach can open are used.
 */
export async function buildScoutPlayQuestions(scoutSheetId: string, settings: PlayQuizSettings): Promise<QuestionDraft[]> {
  if (!Object.values(settings.types ?? {}).some(n => (n ?? 0) > 0)) return [];
  const [sets, specials] = await Promise.all([getOffenseSets(scoutSheetId), getSpecials(scoutSheetId)]);
  const linked = [
    ...sets.filter(x => x.play_id).map(x => ({ playId: x.play_id!, name: x.call_name?.trim() || "Set", plan: x.plan_to_defend, special: false })),
    ...specials.filter(x => x.play_id).map(x => ({ playId: x.play_id!, name: `${x.kind.toUpperCase()} · ${x.call_name?.trim() || "Special"}`, plan: x.plan_to_defend, special: true })),
  ];
  if (!linked.length) return [];
  const { data, error } = await supabase.from("plays").select("*").in("id", [...new Set(linked.map(l => l.playId))]);
  if (error) throw error;
  const byId = new Map<string, Play>(((data ?? []) as Play[]).map(p => [p.id, p]));
  // One entry per set; the question shows the SET's name, not the play's.
  const plays: Play[] = [];
  const planOf = new Map<string, string>();
  const specialIds = new Set<string>();
  linked.forEach((l, i) => {
    const play = byId.get(l.playId);
    if (!play) return;
    const id = `${play.id}#${i}`;
    if (l.special) specialIds.add(id);
    plays.push({ ...play, id, title: l.name });
    const plan = (l.plan ?? "").replace(/\*\*/g, "").trim();
    if (plan) planOf.set(id, plan);
  });
  const drafts = buildPlayQuestions(plays, settings);
  return drafts.map(d => {
    const pid = d.family?.startsWith("play:") ? d.family.slice(5) : "";
    const plan = planOf.get(pid);
    return {
      ...d,
      // Their BLOB/SLOB sets are the Specials section; the rest are Offense.
      family: specialIds.has(pid) ? "scout_special" : "scout_play",
      prompt: d.qtype === "name_play" ? "Which of their sets was that?"
        : d.prompt.replace(/^What does the (\d+)/, "What does their $1").replace(/^Who does the (\d+)/, "Who does their $1"),
      explanation: plan ? `${d.explanation ?? ""} Our plan: ${plan}`.trim() : d.explanation,
    };
  });
}

/**
 * Name that set 🎬: one question per offense set / BLOB / SLOB on the sheet
 * with film clips linked to it (SQL 249). A random linked clip plays, then
 * the player picks the set's name from the sheet's other sets. Needs at
 * least two named sets. The set's plan to defend goes in the explanation.
 */
export async function buildScoutClipQuestions(scoutSheetId: string, max = 8): Promise<QuestionDraft[]> {
  const [sets, specials] = await Promise.all([getOffenseSets(scoutSheetId), getSpecials(scoutSheetId)]);
  const named = [
    ...sets.map(x => ({ name: x.call_name?.trim() ?? "", clips: x.linked_clip_ids ?? [], plan: x.plan_to_defend, special: false })),
    ...specials.map(x => ({ name: x.call_name?.trim() ? `${x.kind.toUpperCase()} · ${x.call_name.trim()}` : "", clips: x.linked_clip_ids ?? [], plan: x.plan_to_defend, special: true })),
  ].filter(x => x.name);
  const names = uniq(named.map(x => x.name));
  const withClips = named.filter(x => x.clips.length);
  if (names.length < 2 || !withClips.length) return [];
  const clips = await getClipsByIds([...new Set(withClips.flatMap(x => x.clips))]);
  const byId = new Map(clips.map(c => [c.id, c]));
  // Part 2, "How are we defending this set?": the plan from the sheet,
  // against the plans for their other sets. Needs two different plans.
  const planOf = (p: string | null) => (p ?? "").replace(/\*\*/g, "").split("\n").map(x => x.trim()).filter(Boolean).join(" · ").slice(0, 140);
  const plans = uniq(named.map(x => planOf(x.plan)).filter(Boolean));
  const out: QuestionDraft[] = [];
  let made = 0;
  for (const set of shuffle(withClips)) {
    if (made >= max) break;
    const clip = shuffle(set.clips.map(id => byId.get(id)).filter(Boolean))[0];
    if (!clip) continue;
    // Wrong answers: the same kind first (a BLOB against other BLOBs), then the rest.
    const others = names.filter(n => n.toLowerCase() !== set.name.toLowerCase());
    const sameKind = shuffle(others.filter(n => /^(BLOB|SLOB) · /.test(n) === set.special));
    const rest = shuffle(others.filter(n => !sameKind.includes(n)));
    const wrong = [...sameKind, ...rest].slice(0, 3);
    if (!wrong.length) continue;
    const plan = planOf(set.plan);
    const otherPlans = shuffle(plans.filter(p => p.toLowerCase() !== plan.toLowerCase())).slice(0, 3);
    const groupId = plan && otherPlans.length ? crypto.randomUUID() : null;
    const family = set.special ? "scout_clip_special" : "scout_clip_set";
    const pic = clipVisual({ youtube_id: clip!.youtube_id, start: clip!.start_seconds, end: clip!.end_seconds });
    out.push({
      prompt: "🎬 Name that set: which of their sets is this?",
      options: [set.name, ...wrong],
      correctIndex: 0,
      explanation: `That's ${set.name}.${plan && !groupId ? ` Our plan: ${plan}` : ""}`,
      source: "sheet", family, assigneeIds: [], qtype: "name_clip",
      visual: groupId ? withPart(pic, 1) : pic,
      ...(groupId ? { groupId, groupPart: 1 } : {}),
    });
    if (groupId) {
      out.push({
        prompt: "How are we defending this set?",
        options: [plan, ...otherPlans],
        correctIndex: 0,
        explanation: `${set.name}: ${plan}`,
        source: "sheet", family, assigneeIds: [], qtype: null,
        visual: withPart(null, 2), groupId, groupPart: 2,
      });
    }
    made++;
  }
  return out;
}

// ── Keys to the game (no AI) ──

/** A key as players read it: no [quiz brackets], no **bold** markup. */
const plainKey = (k: string) => cleanNote(k).replace(/\*\*/g, "").trim();

/** Words in a key, for spotting near-duplicates across sheets. */
function keyWords(k: string): Set<string> {
  const stop = new Set(["the", "a", "an", "to", "and", "of", "on", "in", "our", "we", "every", "all", "be", "for", "with", "no"]);
  return new Set(plainKey(k).toLowerCase().replace(/[^a-z0-9#\s-]/g, " ").split(/\s+/).filter(w => w && !stop.has(w)));
}

/** True when two keys say essentially the same thing ("Win the boards" / "Win the rebounding battle" aside). */
function sameKey(a: string, b: string): boolean {
  if (plainKey(a).toLowerCase() === plainKey(b).toLowerCase()) return true;
  const A = keyWords(a), B = keyWords(b);
  if (!A.size || !B.size) return false;
  let both = 0;
  A.forEach(w => { if (B.has(w)) both++; });
  return both / Math.min(A.size, B.size) >= 0.6;
}

/**
 * Two kinds of question from the sheet's keys to the game:
 *   * "Which of these is one of our keys against X?" -- wrong answers are
 *     real keys from your OTHER scout sheets, minus anything that says the
 *     same as a key on this sheet, so exactly one answer is right.
 *   * A blank in a key -- the [bracketed] word, or a basketball term the
 *     app recognises -- the same rules as "Fill in the read".
 */
async function keyQuestions(scoutSheetId: string, rawKeys: string[], opponentId: string): Promise<QuestionDraft[]> {
  const keys = rawKeys.map(k => k ?? "").filter(k => plainKey(k));
  if (!keys.length) return [];
  const out: QuestionDraft[] = [];
  const { data: opp } = await supabase.from("opponents").select("name").eq("id", opponentId).maybeSingle();
  const against = (opp as any)?.name ? ` against ${(opp as any).name}` : "";
  const allKeys = keys.map(plainKey).join(" · ");

  // Pick the key
  const { data: others } = await supabase.from("scout_sheets").select("keys_to_game").neq("id", scoutSheetId).limit(60);
  const pool = [...new Set(((others ?? []) as any[]).flatMap(r => (r.keys_to_game ?? []) as string[])
    .filter(k => plainKey(k))
    .filter(k => !keys.some(mine => sameKey(mine, k)))
    .map(plainKey))];
  for (const k of shuffle(keys).slice(0, 2)) {
    const wrong: string[] = [];
    for (const w of shuffle(pool)) {
      if (wrong.length >= 3) break;
      if (!wrong.some(x => sameKey(x, w))) wrong.push(w);
    }
    if (wrong.length < 2) break;   // not enough other sheets yet
    out.push({
      prompt: `Which of these is one of our keys to the game${against}?`,
      options: [plainKey(k), ...wrong], correctIndex: 0,
      explanation: `Our keys: ${allKeys}.`,
      source: "sheet", family: "scout_key", assigneeIds: [],
    });
  }

  // Fill in the key
  const bracketedAll = [...new Set(keys.flatMap(k => [...k.matchAll(/\[([^\]]+)\]/g)].map(m => m[1].trim())).filter(Boolean))];
  let blanks = 0;
  for (const k of shuffle(keys)) {
    if (blanks >= 3) break;
    const b = noteBlanks(k.replace(/\*\*/g, ""))[0];
    if (!b) continue;
    const term = b.term.toLowerCase();
    const group = TERM_GROUP.get(term);
    const words = plainKey(k).toLowerCase();
    const candidates = group ? READ_TERMS[group] : bracketedAll.filter(t => t.toLowerCase() !== term);
    const wrong = shuffle([...new Set(candidates.filter(t => t.toLowerCase() !== term && !words.includes(t.toLowerCase())))]).slice(0, 3);
    if (wrong.length < 2) continue;
    out.push({
      prompt: `Key to the game: "${b.sentence}"`,
      options: [titleCase(term), ...wrong.map(w => titleCase(w.toLowerCase()))], correctIndex: 0,
      explanation: `The key: ${plainKey(k)}`,
      source: "sheet", family: "scout_key_blank", assigneeIds: [],
    });
    blanks++;
  }
  return out;
}

/** AI drafts from the sheet's free-text fields (edge function quiz-draft). */
export async function draftQuestionsWithAi(scoutSheetId: string, count = 6): Promise<QuestionDraft[]> {
  const { data, error } = await supabase.functions.invoke("quiz-draft", { body: { scoutSheetId, count } });
  if (error) {
    // functions.invoke hides the body on a non-2xx; dig the message out.
    let msg = error.message;
    try { const body = await (error as any).context?.json?.(); if (body?.error) msg = body.error; } catch { /* keep msg */ }
    throw new Error(msg || "Couldn't draft questions.");
  }
  if ((data as any)?.error) throw new Error((data as any).error);
  const list = ((data as any)?.questions ?? []) as any[];
  return list
    .filter(q => typeof q?.prompt === "string" && Array.isArray(q.options) && q.options.length >= 2)
    .map(q => ({
      prompt: String(q.prompt),
      options: q.options.map((o: any) => String(o)).slice(0, 5),
      correctIndex: Math.max(0, Math.min(Number(q.correct) || 0, q.options.length - 1)),
      explanation: q.explanation ? String(q.explanation) : null,
      source: "ai" as const,
      family: null,
      assigneeIds: [],
    }));
}

// ── Reading (coach) ──────────────────────────────────────────

export async function getQuizzesForSheet(scoutSheetId: string): Promise<Quiz[]> {
  const { data, error } = await supabase.from("quizzes").select("*")
    .eq("scout_sheet_id", scoutSheetId).order("version", { ascending: false });
  if (error) throw error;
  return (data ?? []) as Quiz[];
}

export async function getQuizBundle(quizId: string): Promise<QuizBundle> {
  const { data: quiz, error } = await supabase.from("quizzes").select("*").eq("id", quizId).single();
  if (error) throw error;
  const { data: qs, error: qErr } = await supabase.from("quiz_questions").select("*")
    .eq("quiz_id", quizId).order("sort_order").order("created_at");
  if (qErr) throw qErr;
  const ids = (qs ?? []).map((q: any) => q.id);
  const [opts, keys, assignees] = ids.length
    ? await Promise.all([
        supabase.from("quiz_question_options").select("*").in("question_id", ids).order("sort_order"),
        supabase.from("quiz_answer_keys").select("*").in("question_id", ids),
        supabase.from("quiz_question_assignees").select("*").in("question_id", ids),
      ])
    : [{ data: [] }, { data: [] }, { data: [] }] as any[];
  const optsBy = new Map<string, QuizOption[]>();
  for (const o of (opts.data ?? []) as any[]) {
    const list = optsBy.get(o.question_id) ?? [];
    list.push({ id: o.id, label: o.label, sort_order: o.sort_order });
    optsBy.set(o.question_id, list);
  }
  const keyBy = new Map<string, any>(((keys.data ?? []) as any[]).map(k => [k.question_id, k]));
  const assignBy = new Map<string, string[]>();
  for (const a of (assignees.data ?? []) as any[]) {
    const list = assignBy.get(a.question_id) ?? [];
    list.push(a.player_id);
    assignBy.set(a.question_id, list);
  }
  return {
    quiz: quiz as Quiz,
    questions: ((qs ?? []) as any[]).map(q => ({
      id: q.id, quiz_id: q.quiz_id, sort_order: q.sort_order, prompt: q.prompt,
      source: q.source, family: q.family,
      options: optsBy.get(q.id) ?? [],
      correct_option_id: keyBy.get(q.id)?.correct_option_id ?? null,
      correct_option_ids: (keyBy.get(q.id)?.correct_option_ids ?? []) as string[],
      explanation: keyBy.get(q.id)?.explanation ?? null,
      assignee_ids: assignBy.get(q.id) ?? [],
      qtype: q.qtype ?? null,
      visual: q.visual ?? null,
      reveal: q.reveal ?? null,
      correct_point: keyBy.get(q.id)?.correct_point ?? null,
      group_id: q.group_id ?? null,
      group_part: q.group_part ?? null,
      diagram: keyBy.get(q.id)?.diagram ?? null,
    })),
  };
}

// ── Writing (coach, drafts) ──────────────────────────────────

/**
 * Saves several new questions to a draft in a handful of round trips
 * (one insert per table) rather than four per question.
 */
export async function addQuestions(quizId: string, drafts: QuestionDraft[], startOrder: number): Promise<string[]> {
  const clean = drafts
    .map(d => ({ ...d, prompt: d.prompt.trim(), options: d.options.map(o => o.trim()) }))
    .filter(d => d.prompt && (d.qtype === "tap_place" ? !!d.correctPoint : d.options.filter(Boolean).length >= 2));
  if (!clean.length) return [];

  const { data: qRows, error: qErr } = await supabase.from("quiz_questions")
    .insert(clean.map((d, i) => ({
      quiz_id: quizId, sort_order: startOrder + i, prompt: d.prompt, source: d.source, family: d.family,
      qtype: d.qtype ?? null, visual: d.visual ?? null, reveal: d.reveal ?? null,
      group_id: d.groupId ?? null, group_part: d.groupPart ?? null,
    })))
    .select("id, sort_order");
  if (qErr) throw qErr;
  const qIdByOrder = new Map<number, string>(((qRows ?? []) as any[]).map(r => [r.sort_order, r.id]));

  const optionRows: { question_id: string; label: string; sort_order: number }[] = [];
  clean.forEach((d, i) => {
    const qid = qIdByOrder.get(startOrder + i)!;
    d.options.forEach((label, j) => { if (label) optionRows.push({ question_id: qid, label, sort_order: j }); });
  });
  const { data: oRows, error: oErr } = optionRows.length
    ? await supabase.from("quiz_question_options").insert(optionRows).select("id, question_id, sort_order")
    : { data: [] as any[], error: null };
  if (oErr) throw oErr;
  const optId = (qid: string, order: number) =>
    ((oRows ?? []) as any[]).find(o => o.question_id === qid && o.sort_order === order)?.id as string | undefined;

  const keyRows = clean.map((d, i) => {
    const qid = qIdByOrder.get(startOrder + i)!;
    // correctIndex counts every option the coach typed; blanks were
    // skipped above, so find the option at that original position.
    // The drawing only goes in when there is one, so this keeps working
    // before SQL 234 adds the column.
    const diagram = d.diagram ? { diagram: d.diagram } : {};
    if (d.qtype === "tap_place") {
      return { question_id: qid, correct_option_id: null as string | null | undefined, correct_point: d.correctPoint ?? null, explanation: d.explanation?.trim() || null, ...diagram };
    }
    if (d.qtype === "multi") {
      const ids = (d.correctIndexes ?? [d.correctIndex]).map(j => optId(qid, j)).filter(Boolean) as string[];
      return { question_id: qid, correct_option_id: ids[0], correct_option_ids: ids, correct_point: null, explanation: d.explanation?.trim() || null, ...diagram };
    }
    return { question_id: qid, correct_option_id: optId(qid, d.correctIndex), correct_point: null, explanation: d.explanation?.trim() || null, ...diagram };
  }).filter(k => k.correct_option_id || k.correct_point);
  if (keyRows.length) {
    const { error: kErr } = await supabase.from("quiz_answer_keys").insert(keyRows);
    if (kErr) throw kErr;
  }
  const newIds = clean.map((_, i) => qIdByOrder.get(startOrder + i)!).filter(Boolean);

  const assignRows = clean.flatMap((d, i) =>
    d.assigneeIds.map(pid => ({ question_id: qIdByOrder.get(startOrder + i)!, player_id: pid })));
  if (assignRows.length) {
    const { error: aErr } = await supabase.from("quiz_question_assignees").insert(assignRows);
    if (aErr) throw aErr;
  }
  return newIds;
}

/**
 * The draft for this sheet: generates one if there isn't one.
 *
 * Regenerating (a published version exists) builds the sheet questions
 * fresh from the sheet as it is NOW, and carries over every question the
 * coach wrote or kept from the AI -- regenerating to pick up a matchup
 * change shouldn't throw away hand-written work. The live version stays
 * live until this draft is published.
 */
export async function createDraftForSheet(scoutSheetId: string): Promise<string> {
  const existing = await getQuizzesForSheet(scoutSheetId);
  const draft = existing.find(q => q.status === "draft");
  if (draft) return draft.id;

  const sheet = await getScoutSheet(scoutSheetId);
  if (!sheet) throw new Error("Scout sheet not found");
  const ctx = await getScoutSheetPrintContext(sheet.game_id, sheet.opponent_id);
  const previous = existing.find(q => q.status === "published") ?? existing[0] ?? null;
  const { data: { user } } = await supabase.auth.getUser();
  // A scout quiz goes to the game's team.
  const { data: game } = await supabase.from("games").select("roster_id").eq("id", sheet.game_id).maybeSingle();
  const gameRoster = (game as any)?.roster_id as string | null | undefined;

  const { data: created, error } = await supabase.from("quizzes").insert({
    scout_sheet_id: scoutSheetId,
    game_id: sheet.game_id,
    title: `${ctx.opponentName} scout`,
    version: (existing[0]?.version ?? 0) + 1,
    feedback_mode: previous?.feedback_mode ?? "end",
    allow_retakes: previous?.allow_retakes ?? false,
    ...(previous?.shuffle_questions ? { shuffle_questions: true } : {}),
    time_limit_seconds: previous?.time_limit_seconds ?? null,
    show_time_to_coaches: previous?.show_time_to_coaches ?? false,
    roster_ids: gameRoster ? [gameRoster] : (previous?.roster_ids ?? []),
    play_settings: (previous?.play_settings as PlayQuizSettings)?.types ? previous!.play_settings : DEFAULT_SCOUT_PLAY_SETTINGS,
    created_by: user?.id ?? null,
  }).select().single();
  if (error) throw error;
  const quizId = (created as any).id as string;

  try {
    const settings = ((created as any).play_settings as PlayQuizSettings)?.types ? (created as any).play_settings as PlayQuizSettings : DEFAULT_SCOUT_PLAY_SETTINGS;
    const fromSheet = groupBySection([
      ...await buildQuestionsFromSheet(scoutSheetId),
      ...await buildScoutPlayQuestions(scoutSheetId, settings),
      ...await buildScoutClipQuestions(scoutSheetId).catch(() => [] as QuestionDraft[]),
    ]);
    let carried: QuestionDraft[] = [];
    if (previous) {
      const prev = await getQuizBundle(previous.id);
      carried = prev.questions.filter(q => q.source !== "sheet").map(questionToDraft);
    }
    await addQuestions(quizId, [...fromSheet, ...carried], 0);
  } catch (e) {
    // Don't leave a half-built draft behind.
    await supabase.from("quizzes").delete().eq("id", quizId);
    throw e;
  }
  return quizId;
}

/**
 * A saved question back as a draft, everything kept -- court, answer
 * reveal, tap spot, two-part link, assignments -- so carrying questions
 * into a rebuilt or regenerated quiz never loses a coach-made play
 * question's court.
 */
export function questionToDraft(q: QuizQuestion): QuestionDraft {
  return {
    prompt: q.prompt,
    options: q.options.map(o => o.label),
    correctIndex: Math.max(0, q.options.findIndex(o => o.id === q.correct_option_id)),
    correctIndexes: q.qtype === "multi" ? q.options.map((o, j) => (q.correct_option_ids.includes(o.id) ? j : -1)).filter(j => j >= 0) : null,
    explanation: q.explanation, source: q.source, family: q.family, assigneeIds: q.assignee_ids,
    qtype: q.qtype, visual: q.visual, reveal: q.reveal, correctPoint: q.correct_point,
    groupId: q.group_id, groupPart: q.group_part, diagram: q.diagram,
  };
}

// ── Play quizzes (163) ───────────────────────────────────────

const ACTION_WORD: Record<string, string> = {
  move: "Cut", screen: "Set a screen", pass: "Pass", dribble: "Dribble", shot: "Shoot", lob: "Throw a lob", dho: "Hand off",
};
const ACTION_SENTENCE: Record<string, string> = {
  move: "cuts", screen: "sets a screen", pass: "passes", dribble: "dribbles", shot: "shoots", lob: "throws a lob", dho: "hands it off",
};
/** Passes and handoffs both put the ball in a teammate's hands. */
const givesBall = (t: string) => t === "pass" || t === "lob" || t === "dho";
const toVerb = (t: string) => (t === "dho" ? "hand it off to" : "pass to");
const toPast = (t: string) => (t === "dho" ? "hands it off to" : "passes to");

/** A frame stripped to what a question may show: positions only. The
 *  player the question is about is marked so the court draws them gold. */
function positionsOnly(f: PlayFrame, focusId?: string): PlayFrame {
  return {
    players: f.players.map(p => ({ ...p, profile_id: null, handoff: false, quizFocus: !!focusId && p.id === focusId })),
    defenders: f.defenders.map(d => ({ ...d })),
    ball: f.ball ? { ...f.ball } : null,
    ballHolderId: f.ballHolderId ?? null,
    actions: [],
    // Court text and drawings can describe the very move being asked
    // about, so they stay out of the question.
  };
}

/** A full step for the reveal, without links to real players. */
function cleanStep(f: PlayFrame, focusId?: string): PlayFrame {
  return { ...f, players: f.players.map(p => ({ ...p, profile_id: null, quizFocus: !!focusId && p.id === focusId })), note: undefined };
}

function playCaption(play: Play, i: number): string {
  const f = play.data.frames[i];
  // The ball is drawn over whoever has it, which can hide their number.
  const holder = f?.ballHolderId ? f.players.find(p => p.id === f.ballHolderId) : undefined;
  return `${play.title} · ${stepName(f, i)}${i === 0 ? " · Start of the play" : ""}${holder ? ` · the ${holder.num} has the ball` : ""}`;
}

function playHeading(play: Play, i: number): QuizHeading {
  const f = play.data.frames[i];
  const holder = f?.ballHolderId ? f.players.find(p => p.id === f.ballHolderId) : undefined;
  return {
    play: play.title,
    stepNumber: i + 1,
    stepName: f?.label?.trim() || null,
    ballHolder: holder ? holder.num : null,
  };
}

/**
 * A play's drawing as text -- court, then every step's positions and
 * actions, rounded so a nudge of a few pixels doesn't count as different.
 * Two plays with the same signature look identical start to finish.
 */
function playSignature(play: Play): string {
  const r = (n: number | undefined) => Math.round((n ?? 0) / 12);
  const pt = (p?: { x: number; y: number } | null) => (p ? `${r(p.x)},${r(p.y)}` : "-");
  const frames = play.data?.frames ?? [];
  return play.court_template + "|" + frames.map(f => {
    const numOf = (id?: string | null) => f.players.find(p => p.id === id)?.num ?? "?";
    const players = f.players.map(p => `${p.num}@${pt(p)}`).sort().join(";");
    const defenders = f.defenders.map(d => pt(d)).sort().join(";");
    const actions = f.actions.map(a =>
      `${a.type}:${numOf(a.sourcePlayerId)}>${a.targetPlayerId ? numOf(a.targetPlayerId) : `${r(a.x2)},${r(a.y2)}`}`).sort().join(";");
    return `${players}/${defenders}/${actions}`;
  }).join("||");
}

/** "Tap where the 2 sets the screen" -- the action is part of the question. */
function tapPrompt(num: number, type: string, you: boolean): string {
  if (type === "screen") return you ? `You're the ${num} — tap where you set the screen.` : `Tap where the ${num} sets the screen.`;
  if (type === "dribble") return you ? `You're the ${num} — tap where you dribble to.` : `Tap where the ${num} dribbles to.`;
  return you ? `You're the ${num} — tap where you cut to.` : `Tap where the ${num} cuts to.`;
}

/** The steps before step i, for the lead-up. */
function leadUp(play: Play, i: number, focusId?: string): PlayFrame[] {
  return play.data.frames.slice(0, i).map(f => cleanStep(f, focusId));
}

/**
 * The asked step with everyone else's part played: the screen set for the
 * player, the swing pass, the other cutters -- everything on the step
 * except what the player the question is about does. Null when nobody
 * else does anything. A pass TO that player is left out too, since its
 * arrow would point at the very spot a "where do you go" asks for.
 */
function othersPart(f: PlayFrame, focusId: string): PlayFrame | null {
  const rest = f.actions.filter(a => a.sourcePlayerId !== focusId && !(givesBall(a.type) && a.targetPlayerId === focusId));
  if (!rest.length) return null;
  return { ...cleanStep(f, focusId), actions: rest, texts: [], drawings: [] };
}

/**
 * The court a question about one player shows: the lead-up (every step
 * before), then this step with everyone else's actions played, pausing
 * with the player still where they start -- so the question is asked at
 * the moment they'd make their read.
 */
function askedCourt(play: Play, i: number, focusId: string | undefined): { frames: PlayFrame[]; lead_frames: PlayFrame[] } {
  const f = play.data.frames[i];
  const others = focusId ? othersPart(f, focusId) : null;
  if (!others) return { frames: [positionsOnly(f, focusId)], lead_frames: leadUp(play, i, focusId) };
  return { frames: [positionsOnly(deriveNextFrame(others), focusId)], lead_frames: [...leadUp(play, i, focusId), others] };
}

function pickN<T>(arr: T[], n: number): T[] {
  return shuffle(arr).slice(0, Math.max(0, n));
}

// ── Fill in the read: terms the app recognises in coaching notes ──
// Grouped so a blank's wrong answers are the same kind of thing (a read
// for a read, a spot for a spot).
const READ_TERMS: Record<string, string[]> = {
  read: ["curl", "flare", "fade", "backdoor", "slip", "pop", "roll", "dive", "flash", "drift", "lift", "sink", "seal",
         "re-screen", "reject", "ghost", "short roll", "straight cut", "basket cut", "v-cut", "l-cut"],
  spot: ["short corner", "corner", "wing", "elbow", "block", "top", "slot", "dunker spot", "high post", "low post", "nail"],
  coverage: ["ice", "hedge", "switch", "blitz", "trap", "show", "drop", "under", "over", "top-lock", "deny", "help"],
  action: ["down screen", "back screen", "cross screen", "flare screen", "stagger", "handoff", "pin down", "post up",
           "drive", "kick", "skip", "lob", "rip", "shuffle"],
};
const TERM_GROUP = new Map<string, string>(Object.entries(READ_TERMS).flatMap(([g, ts]) => ts.map(t => [t, g] as [string, string])));
// Everyday words that are only sometimes basketball terms ("go over the
// top"). They still serve as wrong answers, and a coach can [bracket] them,
// but they're never picked out automatically.
const AUTO_SKIP = new Set(["under", "over", "help", "top", "show", "drop", "kick", "lift", "sink", "rip", "deny", "drive", "roll"]);
const ALL_TERMS = [...TERM_GROUP.keys()].filter(t => !AUTO_SKIP.has(t)).sort((a, b) => b.length - a.length);   // longest first: "short corner" before "corner"

const titleCase = (t: string) => t.replace(/(^|[\s-])([a-z])/g, (_m, a, b) => a + b.toUpperCase());
const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The sentence of a note that contains a given character position. */
function sentenceAround(text: string, at: number): { start: number; end: number } {
  let start = 0, end = text.length;
  for (let i = at - 1; i >= 0; i--) if (/[.!?\n]/.test(text[i])) { start = i + 1; break; }
  for (let i = at; i < text.length; i++) if (/[.!?\n]/.test(text[i])) { end = i + 1; break; }
  return { start, end };
}

/**
 * The blanks a note offers. Bracketed words win: "[curl] if trailed" means
 * "quiz this". With no brackets, recognised basketball terms are used.
 */
function noteBlanks(raw: string): { term: string; sentence: string }[] {
  const text = cleanNote(raw);
  if (!text) return [];
  const out: { term: string; sentence: string }[] = [];
  const bracketed = [...raw.matchAll(/\[([^\]]+)\]/g)].map(m => m[1].trim()).filter(Boolean);
  const terms = bracketed.length ? bracketed : (() => {
    const found: string[] = [];
    let rest = text.toLowerCase();
    for (const t of ALL_TERMS) {
      const re = new RegExp(`(^|[^a-z])${escapeRe(t)}(?![a-z])`, "i");
      if (re.test(rest)) { found.push(t); rest = rest.replace(new RegExp(escapeRe(t), "gi"), " "); }
    }
    return found;
  })();
  for (const term of terms) {
    const m = new RegExp(`(^|[^A-Za-z])(${escapeRe(term)})(?![A-Za-z])`, "i").exec(text);
    if (!m) continue;
    const at = m.index + m[1].length;
    const { start, end } = sentenceAround(text, at);
    const sentence = (text.slice(start, at) + "_____" + text.slice(at + m[2].length, end)).trim();
    out.push({ term: m[2], sentence });
  }
  return out;
}

/**
 * Builds play questions from plays as drawn. Every answer comes from the
 * drawing itself, so it's right by construction. Steps' coaching notes,
 * when written, become the explanation.
 */
export function buildPlayQuestions(plays: Play[], settings: PlayQuizSettings): QuestionDraft[] {
  const per = settings.types;
  const out: QuestionDraft[] = [];
  const titled = plays.filter(p => p.title?.trim());
  // Every bracketed word across these plays' notes: wrong answers for a
  // bracketed word the app doesn't recognise (a play call, say).
  const otherBrackets = [...new Set(plays.flatMap(p => (p.data?.frames ?? []).flatMap(f =>
    [...(f.note ?? "").matchAll(/\[([^\]]+)\]/g)].map(m => m[1].trim()))).filter(Boolean))];

  for (const play of plays) {
    const frames = play.data?.frames ?? [];
    const template = play.court_template;
    const onlyPos = settings.positionsByPlay?.[play.id];
    const posOk = (num: number) => !onlyPos || !onlyPos.length || onlyPos.includes(num);

    // ── What happens next: one player's first action on a step ──
    if (per.what_next) {
      const pool: { i: number; num: number; id: string; action: PlayAction; many: boolean }[] = [];
      frames.forEach((f, i) => {
        for (const p of f.players) {
          if (!p.id) continue;
          const mine = f.actions
            .filter(a => a.sourcePlayerId === p.id)
            .sort((a, b) => (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0));
          if (mine.length && ACTION_WORD[mine[0].type] && posOk(p.num)) pool.push({ i, num: p.num, id: p.id, action: mine[0], many: mine.length > 1 });
        }
      });
      for (const c of pickN(pool, per.what_next)) {
        const right = ACTION_WORD[c.action.type];
        const wrong = pickN(Object.values(ACTION_WORD).filter(w => w !== right), 3);
        const note = cleanNote(frames[c.i].note);
        out.push({
          prompt: `What does the ${c.num} do${c.many ? " first" : ""} on this step?`,
          options: [right, ...wrong], correctIndex: 0,
          explanation: `The ${c.num} ${ACTION_SENTENCE[c.action.type]}.${note ? ` Coach's note: ${note}` : ""}`,
          source: "sheet", family: `play:${play.id}`, assigneeIds: [], qtype: "what_next",
          visual: { court_template: template, ...askedCourt(play, c.i, c.id), caption: playCaption(play, c.i), heading: playHeading(play, c.i) },
          reveal: { court_template: template, frame: cleanStep(frames[c.i], c.id), caption: playCaption(play, c.i), heading: playHeading(play, c.i) },
        });
      }
    }

    // ── Where do you go: a player who moves on this step taps their spot ──
    if (per.tap_place) {
      const pool: { i: number; num: number; id: string; profileId: string | null; end: TapPoint; type: string }[] = [];
      frames.forEach((f, i) => {
        const after = deriveNextFrame(f);
        for (const p of f.players) {
          if (!p.id || !posOk(p.num)) continue;
          const mine = f.actions.filter(a => a.sourcePlayerId === p.id && ["move", "dribble", "screen"].includes(a.type));
          if (!mine.length) continue;
          const end = after.players.find(q => q.id === p.id);
          if (!end) continue;
          // Only real moves: standing still isn't a tap question.
          if (Math.hypot(end.x - p.x, end.y - p.y) < 30) continue;
          // A ghost screen ends somewhere else entirely (the slip), so it's
          // asked as a move: "where does the 4 go", not "where's the screen".
          const firstMove = [...mine].sort((a, b) => (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0))[0];
          pool.push({ i, num: p.num, id: p.id, profileId: p.profile_id ?? null, end: { x: end.x, y: end.y },
            type: firstMove.type === "screen" && firstMove.ghost ? "move" : firstMove.type });
        }
      });
      for (const c of pickN(pool, per.tap_place)) {
        const note = cleanNote(frames[c.i].note);
        out.push({
          prompt: tapPrompt(c.num, c.type, !!c.profileId),
          options: [], correctIndex: 0,
          explanation: `The ${c.num} ${ACTION_SENTENCE[c.type] ?? "moves"} to that spot.${note ? ` Coach's note: ${note}` : ""}`,
          source: "sheet", family: `play:${play.id}`,
          // A play linked to a real player sends "you're the 2" to that kid.
          assigneeIds: c.profileId ? [c.profileId] : [],
          qtype: "tap_place",
          correctPoint: c.end,
          visual: { court_template: template, ...askedCourt(play, c.i, c.id), caption: playCaption(play, c.i), heading: playHeading(play, c.i),
                    tap_action: c.type === "screen" ? "screen" : c.type === "dribble" ? "dribble" : "move" },
          reveal: { court_template: template, frame: cleanStep(frames[c.i], c.id), caption: playCaption(play, c.i), heading: playHeading(play, c.i) },
        });
      }
    }

    // ── Fill in the read: a blank from the step's coaching note ──
    if (per.fill_read && !(onlyPos && onlyPos.length)) {
      const pool: { i: number; term: string; sentence: string; bracketed: boolean }[] = [];
      frames.forEach((f, i) => {
        if (!f.note?.trim()) return;
        const bracketed = /\[[^\]]+\]/.test(f.note);
        for (const b of noteBlanks(f.note)) pool.push({ i, term: b.term, sentence: b.sentence, bracketed });
      });
      for (const c of pickN(pool, per.fill_read)) {
        const key = c.term.toLowerCase();
        const group = TERM_GROUP.get(key);
        // Wrong answers: same kind of term, never a word from this note.
        const noteWords = cleanNote(frames[c.i].note).toLowerCase();
        let pool2 = group ? READ_TERMS[group] : [];
        if (!group) pool2 = otherBrackets.filter(t => t.toLowerCase() !== key);
        const wrong = pickN([...new Set(pool2.filter(t => t.toLowerCase() !== key && !noteWords.includes(t.toLowerCase())))], 3);
        if (wrong.length < 2) continue;
        out.push({
          prompt: c.sentence,
          options: [titleCase(c.term.toLowerCase()), ...wrong.map(w => titleCase(w.toLowerCase()))], correctIndex: 0,
          explanation: `Coach's note: ${cleanNote(frames[c.i].note)}`,
          source: "sheet", family: `play:${play.id}`, assigneeIds: [], qtype: "fill_read",
          visual: { court_template: template, frames: [positionsOnly(frames[c.i])], lead_frames: leadUp(play, c.i), caption: playCaption(play, c.i), heading: playHeading(play, c.i) },
          reveal: { court_template: template, frame: cleanStep(frames[c.i]), caption: playCaption(play, c.i), heading: playHeading(play, c.i) },
        });
      }
    }

    // ── Two-part: what does the player do, then where (or who to) ──
    if (per.two_part) {
      const pool: { i: number; p: PlayFrame["players"][number]; action: PlayAction; end: TapPoint | null; to: number | null; others: number[] }[] = [];
      frames.forEach((f, i) => {
        const after = deriveNextFrame(f);
        for (const p of f.players) {
          if (!p.id || !posOk(p.num)) continue;
          const mine = f.actions.filter(a => a.sourcePlayerId === p.id).sort((a, b) => (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0));
          const first = mine[0];
          if (!first || !ACTION_WORD[first.type]) continue;
          if (first.type === "screen" && first.ghost) continue;   // "Screen" would be the wrong answer to teach
          if (first.type === "move" && first.seal) continue;       // nor would "Cut" for a seal
          if (first.type === "dho" && first.keep) continue;        // nor "Hand off" for a keep
          if (givesBall(first.type)) {
            const to = f.players.find(q => q.id === first.targetPlayerId);
            const others = f.players.filter(q => q.id !== p.id && q.id !== to?.id).map(q => q.num);
            if (to && others.length) pool.push({ i, p, action: first, end: null, to: to.num, others });
          } else if (["move", "dribble", "screen"].includes(first.type)) {
            const end = after.players.find(q => q.id === p.id);
            if (end && Math.hypot(end.x - p.x, end.y - p.y) >= 30) pool.push({ i, p, action: first, end: { x: end.x, y: end.y }, to: null, others: [] });
          }
        }
      });
      for (const c of pickN(pool, per.two_part)) {
        const groupId = crypto.randomUUID();
        const note = cleanNote(frames[c.i].note);
        const right = ACTION_WORD[c.action.type];
        const wrong = pickN(Object.values(ACTION_WORD).filter(w => w !== right), 3);
        const assignees = c.p.profile_id ? [c.p.profile_id] : [];
        const you = !!c.p.profile_id;
        const heading = playHeading(play, c.i);
        const reveal = { court_template: template, frame: cleanStep(frames[c.i], c.p.id), caption: playCaption(play, c.i), heading };
        out.push({
          prompt: you ? `You're the ${c.p.num}. What do you do on this step?` : `What does the ${c.p.num} do on this step?`,
          options: [right, ...wrong], correctIndex: 0,
          explanation: `The ${c.p.num} ${ACTION_SENTENCE[c.action.type]}.${note ? ` Coach's note: ${note}` : ""}`,
          source: "sheet", family: `play:${play.id}`, assigneeIds: assignees, qtype: "what_next",
          groupId, groupPart: 1,
          visual: { court_template: template, ...askedCourt(play, c.i, c.p.id), caption: playCaption(play, c.i), heading, part: { n: 1, of: 2 } },
          reveal,
        });
        // Part 2 on the same paused court -- no second lead-up. Its prompt
        // never names the action, so it gives nothing away about part 1.
        if (c.end) {
          out.push({
            prompt: you ? "Now tap where you go." : `Now tap where the ${c.p.num} goes.`,
            options: [], correctIndex: 0,
            explanation: `The ${c.p.num} ${ACTION_SENTENCE[c.action.type] ?? "moves"} to that spot.${note ? ` Coach's note: ${note}` : ""}`,
            source: "sheet", family: `play:${play.id}`, assigneeIds: assignees, qtype: "tap_place", correctPoint: c.end,
            groupId, groupPart: 2,
            visual: { court_template: template, frames: askedCourt(play, c.i, c.p.id).frames, caption: playCaption(play, c.i), heading, part: { n: 2, of: 2 } },
            reveal,
          });
        } else {
          out.push({
            prompt: you ? `Who do you ${toVerb(c.action.type)}?` : `Who does the ${c.p.num} ${toVerb(c.action.type)}?`,
            options: [`The ${c.to}`, ...pickN(c.others, 3).map(n => `The ${n}`)], correctIndex: 0,
            explanation: `The ${c.p.num} ${toPast(c.action.type)} the ${c.to}.${note ? ` Coach's note: ${note}` : ""}`,
            source: "sheet", family: `play:${play.id}`, assigneeIds: assignees, qtype: "who_ball",
            groupId, groupPart: 2,
            visual: { court_template: template, frames: askedCourt(play, c.i, c.p.id).frames, caption: playCaption(play, c.i), heading, part: { n: 2, of: 2 } },
            reveal,
          });
        }
      }
    }

    // ── Who gets the ball: a pass with a known receiver ──
    if (per.who_ball) {
      const pool: { i: number; from: number; fromId: string; to: number; others: number[]; type: string }[] = [];
      frames.forEach((f, i) => {
        for (const a of f.actions) {
          if (!givesBall(a.type) || a.keep || !a.sourcePlayerId || !a.targetPlayerId) continue;
          const from = f.players.find(p => p.id === a.sourcePlayerId);
          const to = f.players.find(p => p.id === a.targetPlayerId);
          if (!from || !to || !posOk(from.num)) continue;
          const others = f.players.filter(p => p.id !== from.id && p.id !== to.id).map(p => p.num);
          if (others.length >= 1) pool.push({ i, from: from.num, fromId: from.id!, to: to.num, others, type: a.type });
        }
      });
      for (const c of pickN(pool, per.who_ball)) {
        const note = cleanNote(frames[c.i].note);
        out.push({
          prompt: `Who does the ${c.from} ${toVerb(c.type)} on this step?`,
          options: [`The ${c.to}`, ...pickN(c.others, 3).map(n => `The ${n}`)], correctIndex: 0,
          explanation: `The ${c.from} ${toPast(c.type)} the ${c.to}.${note ? ` Coach's note: ${note}` : ""}`,
          source: "sheet", family: `play:${play.id}`, assigneeIds: [], qtype: "who_ball",
          visual: { court_template: template, ...askedCourt(play, c.i, c.fromId), caption: playCaption(play, c.i), heading: playHeading(play, c.i) },
          reveal: { court_template: template, frame: cleanStep(frames[c.i], c.fromId), caption: playCaption(play, c.i), heading: playHeading(play, c.i) },
        });
      }
    }

    // ── Name that play: watch the WHOLE play, court hides, pick the title ──
    // Whole play, not just the opening: sets like BLOBs often start the
    // same, so two steps can look identical. Plays drawn identically all
    // the way through are never used as wrong answers for each other, so
    // there's always exactly one right answer.
    if (per.name_play && frames.some(f => f.actions.length) && titled.length >= 3) {
      const mine = playSignature(play);
      const others = titled.filter(p =>
        p.id !== play.id &&
        p.title.trim().toLowerCase() !== play.title.trim().toLowerCase() &&
        playSignature(p) !== mine);
      const wrong = pickN([...new Set(others.map(p => p.title.trim()))], 3);
      if (wrong.length >= 2) {
        const opening = frames.map(f => ({
          ...cleanStep(f), label: undefined, texts: [], drawings: [],
        }));
        for (let k = 0; k < Math.min(per.name_play, 1); k++) {
          out.push({
            prompt: "Which play was that?",
            options: [play.title.trim(), ...wrong], correctIndex: 0,
            explanation: `That's ${play.title.trim()}.`,
            source: "sheet", family: `play:${play.id}`, assigneeIds: [], qtype: "name_play",
            visual: { court_template: template, frames: opening, hide_after: true, caption: null },
            reveal: null,
          });
        }
      }
    }
  }

  // Cap the total, keeping a mix of types rather than cutting one off. The
  // parts of a two-part question count separately but stay together.
  const max = Math.max(1, settings.maxQuestions || out.length);
  if (out.length <= max) return out;
  const units: QuestionDraft[][] = [];
  const byGroup = new Map<string, QuestionDraft[]>();
  for (const q of out) {
    if (q.groupId) {
      const g = byGroup.get(q.groupId);
      if (g) g.push(q); else { const ng = [q]; byGroup.set(q.groupId, ng); units.push(ng); }
    } else units.push([q]);
  }
  const byType = new Map<string, QuestionDraft[][]>();
  shuffle(units).forEach(u => { const k = u.length > 1 ? "two_part" : (u[0].qtype ?? ""); byType.set(k, [...(byType.get(k) ?? []), u]); });
  const kept: QuestionDraft[] = [];
  let progress = true;
  while (kept.length < max && progress) {
    progress = false;
    for (const list of byType.values()) {
      const u = list[0];
      if (!u || kept.length + u.length > max) continue;
      list.shift();
      kept.push(...u);
      progress = true;
    }
  }
  return kept;
}

// ── One play question, chosen by the coach ──────────────────

export type PickType = "what_next" | "two_part" | "tap_place" | "who_ball" | "fill_read" | "name_play" | "own";

/** What a step offers each type: who acts, who moves, who passes, and blanks. */
export function stepOptions(play: Play, i: number): { acts: string[]; moves: string[]; passes: string[]; blanks: number } {
  const f = play.data?.frames?.[i];
  if (!f) return { acts: [], moves: [], passes: [], blanks: 0 };
  const after = deriveNextFrame(f);
  const acts: string[] = [], moves: string[] = [], passes: string[] = [];
  for (const p of f.players) {
    if (!p.id) continue;
    const mine = f.actions.filter(a => a.sourcePlayerId === p.id).sort((a, b) => (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0));
    if (mine.length && ACTION_WORD[mine[0].type]) acts.push(p.id);
    const end = after.players.find(q => q.id === p.id);
    if (mine.some(a => ["move", "dribble", "screen"].includes(a.type)) && end && Math.hypot(end.x - p.x, end.y - p.y) >= 30) moves.push(p.id);
    if (mine.some(a => givesBall(a.type) && !a.keep && a.targetPlayerId && f.players.some(q => q.id === a.targetPlayerId))) passes.push(p.id);
  }
  return { acts, moves, passes, blanks: f.note ? noteBlanks(f.note).length : 0 };
}

/** Which players a type can use on a step (empty = the type takes no player). */
export function eligiblePlayers(type: PickType, play: Play, i: number): string[] {
  const o = stepOptions(play, i);
  if (type === "tap_place") return o.moves;
  if (type === "who_ball") return o.passes;
  if (type === "what_next") return o.acts;
  if (type === "two_part") return o.acts.filter(id => o.moves.includes(id) || o.passes.includes(id));
  if (type === "own") return (play.data?.frames?.[i]?.players ?? []).map(p => p.id).filter(Boolean) as string[];
  return [];
}

/** Whether a step has anything for a type -- the step picker greys out the rest. */
export function stepFits(type: PickType, play: Play, i: number): boolean {
  if (type === "own") return true;
  if (type === "fill_read") return stepOptions(play, i).blanks > 0;
  return eligiblePlayers(type, play, i).length > 0;
}

/**
 * Builds exactly the question the coach picked: this type, on this play,
 * at this step, about this player -- with the right answer from the
 * drawing. "own" returns just the court; the coach writes the rest.
 * otherPlays are the wrong answers for Name that play.
 */
export function buildChosenQuestion(type: PickType, play: Play, stepIdx: number | null, playerId: string | null, otherPlays: Play[]): QuestionDraft[] {
  // Every question keeps the whole drawing it came from (SQL 234), so it
  // can be reused for another kind of question later.
  const diagram: QuizDiagram = { title: play.title, court_template: play.court_template, frames: play.data?.frames ?? [] };
  return buildChosenQuestionFrom(type, play, stepIdx, playerId, otherPlays).map(d => ({ ...d, diagram }));
}

function buildChosenQuestionFrom(type: PickType, play: Play, stepIdx: number | null, playerId: string | null, otherPlays: Play[]): QuestionDraft[] {
  const frames = play.data?.frames ?? [];
  const template = play.court_template;
  const i = stepIdx ?? 0;
  const f = frames[i];
  const p = f?.players.find(x => x.id === playerId);
  const note = f ? cleanNote(f.note) : "";
  const heading = f ? playHeading(play, i) : null;
  const caption = f ? playCaption(play, i) : null;
  const visual = (focus?: string, withLead = true): QuizVisual => ({
    court_template: template,
    ...(focus
      ? (withLead ? askedCourt(play, i, focus) : { frames: askedCourt(play, i, focus).frames, lead_frames: [] })
      : { frames: [positionsOnly(f)], lead_frames: withLead ? leadUp(play, i) : [] }),
    caption, heading,
  });
  const reveal = (focus?: string): QuizReveal => ({ court_template: template, frame: cleanStep(f, focus), caption, heading });
  const base = { source: "coach" as QuestionSource, family: `play:${play.id}`, assigneeIds: p?.profile_id ? [p.profile_id] : [] };
  const firstAction = () => f.actions.filter(a => a.sourcePlayerId === playerId).sort((a, b) => (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0))[0];
  const noteText = note ? ` Coach's note: ${note}` : "";

  if (type === "name_play") {
    const mine = playSignature(play);
    // Unnamed drafts make poor wrong answers ("Untitled draft 10/20").
    const unnamed = (t: string) => /^untitled draft\b/i.test(t.trim()) || /^diagram$/i.test(t.trim());
    const wrong = pickN([...new Set(otherPlays.filter(o => o.id !== play.id && o.title?.trim() && !unnamed(o.title) && playSignature(o) !== mine
      && o.title.trim().toLowerCase() !== play.title.trim().toLowerCase()).map(o => o.title.trim()))], 3);
    if (wrong.length < 2) throw new Error("Name that play needs at least 2 other plays (that look different) for wrong answers.");
    // A diagram drawn in the quiz with no name: the coach types the right
    // answer in Review. No canned "That's ..." explanation either.
    return [{ ...base, assigneeIds: [], prompt: "Which play was that?", options: [unnamed(play.title) ? "" : play.title.trim(), ...wrong], correctIndex: 0,
      explanation: null, qtype: "name_play",
      visual: { court_template: template, frames: frames.map(fr => ({ ...cleanStep(fr), label: undefined, texts: [], drawings: [] })), hide_after: true, caption: null },
      reveal: null }];
  }
  if (!f) throw new Error("Pick a step.");

  if (type === "fill_read") {
    const blank = noteBlanks(f.note ?? "")[0];
    if (!blank) throw new Error("This step's note has no [bracketed] word or recognised term to blank out.");
    const term = blank.term.toLowerCase(), group = TERM_GROUP.get(term), words = note.toLowerCase();
    const brackets = [...(f.note ?? "").matchAll(/\[([^\]]+)\]/g)].map(m => m[1].trim());
    const pool = group ? READ_TERMS[group] : brackets.filter(t => t.toLowerCase() !== term);
    const wrong = pickN([...new Set(pool.filter(t => t.toLowerCase() !== term && !words.includes(t.toLowerCase())))], 3);
    if (wrong.length < 2) throw new Error("Not enough wrong answers for that word — bracket a basketball term like curl, flare or slip.");
    return [{ ...base, assigneeIds: [], prompt: blank.sentence, options: [titleCase(term), ...wrong.map(w => titleCase(w.toLowerCase()))], correctIndex: 0,
      explanation: `Coach's note: ${note}`, qtype: "fill_read", visual: visual(), reveal: reveal() }];
  }

  if (type === "own") {
    return [{ ...base, assigneeIds: [], prompt: "", options: ["", "", ""], correctIndex: 0, explanation: null, qtype: null,
      visual: visual(playerId ?? undefined), reveal: reveal(playerId ?? undefined) }];
  }

  if (!p || !playerId) throw new Error("Pick a player.");
  const you = !!p.profile_id;
  const a = firstAction();
  const after = deriveNextFrame(f).players.find(q => q.id === playerId);

  const whatNext = (groupId?: string): QuestionDraft => {
    if (!a || !ACTION_WORD[a.type]) throw new Error("That player doesn't do anything on this step.");
    const right = ACTION_WORD[a.type];
    return { ...base, prompt: you ? `You're the ${p.num}. What do you do on this step?` : `What does the ${p.num} do on this step?`,
      options: [right, ...pickN(Object.values(ACTION_WORD).filter(w => w !== right), 3)], correctIndex: 0,
      explanation: `The ${p.num} ${ACTION_SENTENCE[a.type]}.${noteText}`, qtype: "what_next",
      visual: { ...visual(playerId), ...(groupId ? { part: { n: 1, of: 2 } } : {}) }, reveal: reveal(playerId),
      ...(groupId ? { groupId, groupPart: 1 } : {}) };
  };
  const tapQ = (groupId?: string): QuestionDraft => {
    const mv = f.actions.filter(x => x.sourcePlayerId === playerId && ["move", "dribble", "screen"].includes(x.type))
      .sort((x, y) => (x.sequenceIndex ?? 0) - (y.sequenceIndex ?? 0))[0];
    if (!mv || !after) throw new Error("That player doesn't move on this step.");
    const kind = mv.type === "screen" ? "screen" : mv.type === "dribble" ? "dribble" : "move";
    return { ...base, prompt: groupId ? (you ? "Now tap where you go." : `Now tap where the ${p.num} goes.`) : tapPrompt(p.num, mv.type, you),
      options: [], correctIndex: 0, explanation: `The ${p.num} ${ACTION_SENTENCE[mv.type] ?? "moves"} to that spot.${noteText}`,
      qtype: "tap_place", correctPoint: { x: after.x, y: after.y },
      visual: groupId ? { ...visual(playerId, false), part: { n: 2, of: 2 } } : { ...visual(playerId), tap_action: kind },
      reveal: reveal(playerId), ...(groupId ? { groupId, groupPart: 2 } : {}) };
  };
  const whoQ = (groupId?: string): QuestionDraft => {
    const pass = f.actions.find(x => x.sourcePlayerId === playerId && givesBall(x.type) && !x.keep && x.targetPlayerId);
    const to = f.players.find(x => x.id === pass?.targetPlayerId);
    if (!pass || !to) throw new Error("That player doesn't pass on this step.");
    const others = f.players.filter(x => x.id !== playerId && x.id !== to.id).map(x => x.num);
    return { ...base, prompt: groupId ? (you ? `Who do you ${toVerb(pass.type)}?` : `Who does the ${p.num} ${toVerb(pass.type)}?`) : `Who does the ${p.num} ${toVerb(pass.type)} on this step?`,
      options: [`The ${to.num}`, ...pickN(others, 3).map(n => `The ${n}`)], correctIndex: 0,
      explanation: `The ${p.num} ${toPast(pass.type)} the ${to.num}.${noteText}`, qtype: "who_ball",
      visual: groupId ? { ...visual(playerId, false), part: { n: 2, of: 2 } } : visual(playerId), reveal: reveal(playerId),
      ...(groupId ? { groupId, groupPart: 2 } : {}) };
  };

  if (type === "what_next") return [whatNext()];
  if (type === "tap_place") return [tapQ()];
  if (type === "who_ball") return [whoQ()];
  // two_part: part 2 is a tap for a cut/screen/dribble, "who to" for a pass
  const gid = crypto.randomUUID();
  const isPass = a && givesBall(a.type) && !a.keep;
  return [whatNext(gid), isPass ? whoQ(gid) : tapQ(gid)];
}

/** Plays a coach can make questions from: the quiz's own first, then theirs. */
export async function getPlaysForPicker(quiz: Quiz): Promise<Play[]> {
  const out = new Map<string, Play>();
  if (quiz.playbook_id || quiz.source_play_ids?.length) {
    const { plays } = await loadSourcePlays(quiz.playbook_id, quiz.source_play_ids ?? []);
    plays.forEach(p => out.set(p.id, p));
  }
  if (quiz.scout_sheet_id) {
    const [sets, specials] = await Promise.all([getOffenseSets(quiz.scout_sheet_id), getSpecials(quiz.scout_sheet_id)]);
    const ids = [...sets, ...specials].map(x => x.play_id).filter(Boolean) as string[];
    if (ids.length) {
      const { data } = await supabase.from("plays").select("*").in("id", ids);
      ((data ?? []) as Play[]).forEach(p => out.set(p.id, p));
    }
  }
  const { data: mine } = await supabase.from("plays").select("*").order("updated_at", { ascending: false });
  ((mine ?? []) as Play[]).forEach(p => { if (!out.has(p.id) && p.kind !== "drill") out.set(p.id, p); });
  return [...out.values()].filter(p => (p.data?.frames?.length ?? 0) > 0);
}

/** The plays a play quiz builds from: its playbook's, or the hand-picked ones. */
async function loadSourcePlays(playbookId: string | null, playIds: string[]): Promise<{ plays: Play[]; skipped: number }> {
  if (playbookId) {
    const rows = await getPlaybookPlays(playbookId);
    // A coach can only read plays they own or that were shared with them;
    // the rest come back empty and are skipped.
    // Hidden plays haven't been installed yet, so they stay out of quizzes.
    const plays = rows.filter(r => r && !r.hidden && (r as any).id && (r as any).data) as Play[];
    return { plays, skipped: rows.filter(r => !r.hidden).length - plays.length };
  }
  if (!playIds.length) return { plays: [], skipped: 0 };
  const { data, error } = await supabase.from("plays").select("*").in("id", playIds);
  if (error) throw error;
  const plays = (data ?? []) as Play[];
  return { plays, skipped: playIds.length - plays.length };
}

export interface PlayQuizInput {
  title: string;
  playbookId: string | null;
  playIds: string[];
  rosterIds: string[];
  dueAt: string | null;
  settings: PlayQuizSettings;
}

/** Creates a play quiz draft and fills it. Returns its id and how many questions it got. */
export async function createPlayQuiz(input: PlayQuizInput): Promise<{ id: string; count: number; skipped: number }> {
  if (!input.title.trim()) throw new Error("Give the quiz a title.");
  if (!input.rosterIds.length) throw new Error("Pick at least one team.");
  if (!input.playbookId && !input.playIds.length) throw new Error("Pick a playbook or some plays.");
  if (!Object.values(input.settings.types).some(n => (n ?? 0) > 0)) throw new Error("Pick at least one question type.");

  const { plays, skipped } = await loadSourcePlays(input.playbookId, input.playIds);
  const drafts = buildPlayQuestions(plays, input.settings);
  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase.from("quizzes").insert({
    title: input.title.trim(),
    roster_ids: input.rosterIds,
    due_at: input.dueAt,
    playbook_id: input.playbookId,
    source_play_ids: input.playbookId ? plays.map(p => p.id) : input.playIds,
    play_settings: input.settings,
    created_by: user?.id ?? null,
  }).select("id").single();
  if (error) throw error;
  const id = (data as any).id as string;
  try {
    await addQuestions(id, drafts, 0);
  } catch (e) {
    await supabase.from("quizzes").delete().eq("id", id);
    throw e;
  }
  return { id, count: drafts.length, skipped };
}

/**
 * Rebuilds a play quiz from its plays as they are now, with the same
 * types and counts. A draft is rebuilt in place; a published quiz gets a
 * new draft version that replaces it when published (it stays live until
 * then). Questions the coach wrote by hand carry over either way.
 * Returns the id of the draft to open.
 */
export async function regeneratePlayQuiz(quizId: string): Promise<string> {
  const quiz = await getQuiz(quizId);
  if (!quiz) throw new Error("Quiz not found.");
  const settings = quiz.play_settings as PlayQuizSettings;
  if (!settings?.types) throw new Error("This quiz wasn't built from plays.");
  const bundle = await getQuizBundle(quizId);
  // Everything the coach made by hand -- text questions and hand-made
  // play questions alike -- carries over.
  const handWritten: QuestionDraft[] = bundle.questions.filter(q => q.source !== "sheet").map(questionToDraft);
  const { plays } = await loadSourcePlays(quiz.playbook_id, quiz.source_play_ids);
  const drafts = [...buildPlayQuestions(plays, settings), ...handWritten];

  if (quiz.status === "draft") {
    // Only the built questions are replaced; hand-made ones stay put.
    const { error } = await supabase.from("quiz_questions").delete().eq("quiz_id", quizId).eq("source", "sheet");
    if (error) throw error;
    const built = buildPlayQuestions(plays, settings);
    const { data: kept } = await supabase.from("quiz_questions").select("id").eq("quiz_id", quizId).order("sort_order");
    await Promise.all(((kept ?? []) as any[]).map((r, i) => supabase.from("quiz_questions").update({ sort_order: built.length + i }).eq("id", r.id)));
    await addQuestions(quizId, built, 0);
    // So "plays added since this quiz was built" knows it's up to date.
    if (quiz.playbook_id) await supabase.from("quizzes").update({ source_play_ids: plays.map(p => p.id) }).eq("id", quizId);
    return quizId;
  }

  // An existing draft of the next version is reused rather than doubled.
  const { data: existing } = await supabase.from("quizzes").select("id").eq("replaces_quiz_id", quizId).eq("status", "draft").maybeSingle();
  if ((existing as any)?.id) return (existing as any).id as string;

  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase.from("quizzes").insert({
    title: quiz.title, roster_ids: quiz.roster_ids, due_at: quiz.due_at,
    playbook_id: quiz.playbook_id, source_play_ids: quiz.playbook_id ? plays.map(p => p.id) : quiz.source_play_ids,
    play_settings: settings, version: quiz.version + 1, replaces_quiz_id: quiz.id,
    feedback_mode: quiz.feedback_mode, allow_retakes: quiz.allow_retakes,
    ...(quiz.shuffle_questions ? { shuffle_questions: true } : {}),
    time_limit_seconds: quiz.time_limit_seconds, show_time_to_coaches: quiz.show_time_to_coaches,
    created_by: user?.id ?? null,
  }).select("id").single();
  if (error) throw error;
  const id = (data as any).id as string;
  try { await addQuestions(id, drafts, 0); }
  catch (e) { await supabase.from("quizzes").delete().eq("id", id); throw e; }
  return id;
}

/** A game a scout quiz can be made for (the Quizzes page's game picker). */
export interface QuizGameOption {
  id: string;
  game_date: string;
  tip_time: string | null;
  opponent: string | null;
  roster_id: string | null;
}

/** Games from two weeks ago onward, soonest first. */
export async function getGamesForScoutQuiz(): Promise<QuizGameOption[]> {
  const d = new Date();
  d.setDate(d.getDate() - 14);
  const from = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const { data, error } = await supabase.from("games")
    .select("id, game_date, tip_time, opponent, roster_id")
    .gte("game_date", from)
    .order("game_date").order("tip_time");
  if (error) throw error;
  return (data ?? []) as QuizGameOption[];
}

/**
 * A game's scout quiz, from the Quizzes page. Makes the game's scout
 * sheet if it doesn't have one (same as the Schedule's Scout sheet
 * button), then builds the quiz from it -- unless the sheet already has a
 * quiz, in which case that one is returned rather than a second version.
 * Returns the scout sheet id; the editor opens on the sheet's quiz.
 */
export async function createScoutQuizForGame(gameId: string): Promise<string> {
  const { sheet } = await ensureScoutSheetForGame(gameId);
  const existing = await getQuizzesForSheet(sheet.id);
  if (!existing.length) await createDraftForSheet(sheet.id);
  return sheet.id;
}

/** A quiz that isn't tied to a scout sheet (terms, rules, later plays). */
export async function createStandaloneQuiz(title: string, rosterIds: string[], dueAt: string | null): Promise<string> {
  if (!title.trim()) throw new Error("Give the quiz a title.");
  if (!rosterIds.length) throw new Error("Pick at least one team.");
  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase.from("quizzes").insert({
    title: title.trim(), roster_ids: rosterIds, due_at: dueAt, created_by: user?.id ?? null,
  }).select("id").single();
  if (error) throw error;
  return (data as any).id as string;
}

export async function getQuiz(quizId: string): Promise<Quiz | null> {
  const { data, error } = await supabase.from("quizzes").select("*").eq("id", quizId).maybeSingle();
  if (error) throw error;
  return (data as Quiz) ?? null;
}

/** A row on the coach's Quizzes page. */
export interface QuizListItem {
  quiz: Quiz;
  kind: QuizKind;
  gameDate: string | null;
  tipTime: string | null;
  submitted: number;   // players with a finished attempt
  questionCount: number;
  lastEdited: string;  // newest of the quiz's own update and its questions' creation
}

/**
 * Every quiz version a coach can see, newest first, with its game and how
 * many players have finished it. Archived versions are left out except
 * when they're the only version of a scout quiz.
 */
export async function getAllQuizzes(): Promise<QuizListItem[]> {
  // quizzes points at games twice (game_id, and review_game_id from 169),
  // so the embed has to name which link: the quiz's own game.
  const { data, error } = await supabase.from("quizzes").select("*, games!game_id(game_date, tip_time)")
    .order("created_at", { ascending: false });
  if (error) throw error;
  const rows = (data ?? []) as any[];
  // An archived version is hidden when a newer one exists (same scout
  // sheet, or a play quiz version that replaced it). Drafts that replace a
  // live play quiz are opened from that quiz rather than listed twice.
  const visible = rows.filter(r => {
    if (r.replaces_quiz_id && r.status === "draft" && rows.some(o => o.id === r.replaces_quiz_id && o.status === "published")) return false;
    if (r.status !== "archived") return true;
    const newerSheet = rows.some(o => o.id !== r.id && o.scout_sheet_id && o.scout_sheet_id === r.scout_sheet_id && o.status !== "archived");
    const replacedBy = rows.some(o => o.replaces_quiz_id === r.id);
    return !newerSheet && !replacedBy;
  });
  const ids = visible.map(r => r.id);
  const { data: attempts } = ids.length
    ? await supabase.from("quiz_attempts").select("quiz_id, player_id").in("quiz_id", ids).not("submitted_at", "is", null)
    : { data: [] as any[] };
  const { data: qrows } = ids.length
    ? await supabase.from("quiz_questions").select("quiz_id, created_at").in("quiz_id", ids)
    : { data: [] as any[] };
  const qCount = new Map<string, number>();
  const qNewest = new Map<string, string>();
  for (const q of (qrows ?? []) as any[]) {
    qCount.set(q.quiz_id, (qCount.get(q.quiz_id) ?? 0) + 1);
    if (!qNewest.has(q.quiz_id) || q.created_at > qNewest.get(q.quiz_id)!) qNewest.set(q.quiz_id, q.created_at);
  }
  const doneBy = new Map<string, Set<string>>();
  for (const a of (attempts ?? []) as any[]) {
    const set = doneBy.get(a.quiz_id) ?? new Set<string>();
    set.add(a.player_id);
    doneBy.set(a.quiz_id, set);
  }
  return visible.map(r => {
    const g = Array.isArray(r.games) ? r.games[0] : r.games;
    const { games: _g, ...quiz } = r;
    return {
      quiz: quiz as Quiz,
      kind: quizKind(quiz),
      gameDate: g?.game_date ?? null,
      tipTime: g?.tip_time ?? null,
      submitted: doneBy.get(r.id)?.size ?? 0,
      questionCount: qCount.get(r.id) ?? 0,
      lastEdited: [r.updated_at, qNewest.get(r.id)].filter(Boolean).sort().slice(-1)[0] ?? r.updated_at,
    };
  });
}

/** How many re-teach flags a published quiz has right now. */
export async function getReteachCount(quizId: string): Promise<number> {
  const bundle = await getQuizBundle(quizId);
  const results = await getQuizResults(bundle);
  return results.flags.length;
}

/**
 * Rebuilds a scout quiz DRAFT from the sheet as it is now (structured
 * fields and linked plays, using the quiz's play settings). Questions the
 * coach wrote or kept from the AI stay.
 */
export async function rebuildScoutDraft(quizId: string): Promise<number> {
  const quiz = await getQuiz(quizId);
  if (!quiz || quiz.status !== "draft" || !quiz.scout_sheet_id) throw new Error("Only a scout quiz draft can be rebuilt.");
  const { error } = await supabase.from("quiz_questions").delete().eq("quiz_id", quizId).eq("source", "sheet");
  if (error) throw error;
  const settings = (quiz.play_settings as PlayQuizSettings)?.types ? quiz.play_settings as PlayQuizSettings : DEFAULT_SCOUT_PLAY_SETTINGS;
  const fresh = groupBySection([
    ...await buildQuestionsFromSheet(quiz.scout_sheet_id),
    ...await buildScoutPlayQuestions(quiz.scout_sheet_id, settings),
    ...await buildScoutClipQuestions(quiz.scout_sheet_id).catch(() => [] as QuestionDraft[]),
  ]);
  const { data: rest } = await supabase.from("quiz_questions").select("sort_order").eq("quiz_id", quizId);
  // Fresh sheet questions go first; the kept ones move after them.
  const kept = ((rest ?? []) as any[]).length;
  if (kept) {
    const { data: keptRows } = await supabase.from("quiz_questions").select("id, sort_order").eq("quiz_id", quizId).order("sort_order");
    await Promise.all(((keptRows ?? []) as any[]).map((r, i) =>
      supabase.from("quiz_questions").update({ sort_order: fresh.length + i }).eq("id", r.id)));
  }
  await addQuestions(quizId, fresh, 0);
  return fresh.length;
}

/** Replaces a draft question in full (prompt, answers, key, assignees). */
export async function saveDraftQuestion(question: QuizQuestion, d: QuestionDraft): Promise<void> {
  const options = d.options.map(o => o.trim());
  if (!d.prompt.trim()) throw new Error("The question can't be blank.");
  if (options.filter(Boolean).length < 2) throw new Error("Give it at least two answers.");
  const multi = d.qtype === "multi";
  const rightIdx = multi ? (d.correctIndexes ?? []).filter(j => options[j]) : [d.correctIndex];
  if (multi && rightIdx.length < 1) throw new Error("Tick every right answer — at least one.");
  if (!multi && !options[d.correctIndex]) throw new Error("Mark which answer is correct.");

  // A plain question can switch between one answer and check all that apply.
  const plain = !question.qtype || question.qtype === "multi";
  const typeChange = plain ? { qtype: multi ? "multi" : null } : {};
  // A clip the coach attached (or took off) a plain question.
  // Keeps the "Part n of 2" label on a two-part question's picture.
  const part = question.visual?.part?.n ?? null;
  // A court picture on a plain question (not a clip) is left alone.
  const hasCourt = !!question.visual?.frames?.length && !question.visual?.clip;
  const visualChange = plain && d.visual !== undefined && !(hasCourt && !d.visual?.clip)
    ? { visual: withPart(d.visual?.clip ? d.visual : (part ? { court_template: "", frames: [] } : null), part) } : {};
  // A section the coach picked (their own questions only).
  const familyChange = question.source !== "sheet" && d.family !== undefined && d.family !== question.family
    ? { family: d.family } : {};
  const { error: qErr } = await supabase.from("quiz_questions").update({ prompt: d.prompt.trim(), ...typeChange, ...visualChange, ...familyChange }).eq("id", question.id);
  if (qErr) throw qErr;
  // Options are replaced outright; the key goes with them (cascade).
  const { error: dErr } = await supabase.from("quiz_question_options").delete().eq("question_id", question.id);
  if (dErr) throw dErr;
  const rows = options.map((label, j) => ({ question_id: question.id, label, sort_order: j })).filter(r => r.label);
  const { data: oRows, error: oErr } = await supabase.from("quiz_question_options").insert(rows).select("id, sort_order");
  if (oErr) throw oErr;
  const idAt = (j: number) => ((oRows ?? []) as any[]).find(o => o.sort_order === j)?.id as string | undefined;
  const rightIds = rightIdx.map(idAt).filter(Boolean) as string[];
  const { error: kErr } = await supabase.from("quiz_answer_keys")
    .upsert({ question_id: question.id, correct_option_id: rightIds[0], ...(multi ? { correct_option_ids: rightIds } : {}),
      explanation: d.explanation?.trim() || null,
      // The options were replaced, and the old key with them: keep the drawing.
      ...(question.diagram ? { diagram: question.diagram } : {}) });
  if (kErr) throw kErr;

  await supabase.from("quiz_question_assignees").delete().eq("question_id", question.id);
  if (d.assigneeIds.length) {
    const { error: aErr } = await supabase.from("quiz_question_assignees")
      .insert(d.assigneeIds.map(pid => ({ question_id: question.id, player_id: pid })));
    if (aErr) throw aErr;
  }
}

/**
 * Wording fixes on a PUBLISHED quiz: the question text, the answer labels,
 * and the explanation. The database refuses anything else.
 */
export async function saveWording(question: QuizQuestion, prompt: string, labels: Record<string, string>, explanation: string | null): Promise<void> {
  if (!prompt.trim()) throw new Error("The question can't be blank.");
  if (prompt.trim() !== question.prompt) {
    const { error } = await supabase.from("quiz_questions").update({ prompt: prompt.trim() }).eq("id", question.id);
    if (error) throw error;
  }
  for (const o of question.options) {
    const next = (labels[o.id] ?? o.label).trim();
    if (next && next !== o.label) {
      const { error } = await supabase.from("quiz_question_options").update({ label: next }).eq("id", o.id);
      if (error) throw error;
    }
  }
  if ((explanation ?? "").trim() !== (question.explanation ?? "")) {
    const { error } = await supabase.from("quiz_answer_keys")
      .update({ explanation: explanation?.trim() || null }).eq("question_id", question.id);
    if (error) throw error;
  }
}

export async function deleteQuestion(questionId: string) {
  const { error } = await supabase.from("quiz_questions").delete().eq("id", questionId);
  if (error) throw error;
}

/** Swaps a draft question with its neighbour. */
export async function moveQuestion(questions: QuizQuestion[], index: number, dir: -1 | 1) {
  const j = index + dir;
  if (j < 0 || j >= questions.length) return;
  // Renumber everything so equal sort_orders can't make a swap a no-op.
  const order = questions.map(q => q.id);
  [order[index], order[j]] = [order[j], order[index]];
  await Promise.all(order.map((id, i) => supabase.from("quiz_questions").update({ sort_order: i }).eq("id", id)));
}

/**
 * Puts a scout quiz draft's questions in scout-section order (Personnel,
 * Offense, Defense, Specials, Keys). A coach or AI question moves with the
 * section it sits under; anything above the first section goes first.
 * Two-part questions stay together. Returns true if anything moved.
 */
export async function sortQuestionsBySection(questions: QuizQuestion[]): Promise<boolean> {
  const secs = effectiveSections(questions);
  const rank = (i: number) => { const s = secs[i]; return s ? SCOUT_SECTIONS.indexOf(s) : -1; };
  const order = questions.map((q, i) => ({ q, i })).sort((a, b) => rank(a.i) - rank(b.i) || a.i - b.i).map(x => x.q);
  // Keep the parts of a two-part question next to each other, part 1 first.
  const out: QuizQuestion[] = [];
  const placed = new Set<string>();
  for (const q of order) {
    if (placed.has(q.id)) continue;
    const unit = q.group_id ? questions.filter(x => x.group_id === q.group_id).sort((a, b) => (a.group_part ?? 0) - (b.group_part ?? 0)) : [q];
    unit.forEach(x => { placed.add(x.id); out.push(x); });
  }
  if (out.every((q, i) => q.id === questions[i].id)) return false;
  await Promise.all(out.map((q, i) => supabase.from("quiz_questions").update({ sort_order: i }).eq("id", q.id)));
  return true;
}

/** Rewrites a draft's order: ids in the order given. */
async function writeOrder(ids: string[]) {
  await Promise.all(ids.map((id, i) => supabase.from("quiz_questions").update({ sort_order: i }).eq("id", id)));
}

/**
 * Moves questions (a new one, or one whose section changed) to the end of
 * a scout section -- or, if that section has nothing yet, to where it
 * belongs between the others. Two-part questions move together.
 */
export async function placeInSection(questions: QuizQuestion[], ids: string[], section: ScoutSection) {
  const moving = new Set(ids);
  questions.forEach(q => { if (moving.has(q.id) && q.group_id) questions.filter(x => x.group_id === q.group_id).forEach(x => moving.add(x.id)); });
  const unit = questions.filter(q => moving.has(q.id));
  const rest = questions.filter(q => !moving.has(q.id));
  const secs = effectiveSections(rest);
  const rank = SCOUT_SECTIONS.indexOf(section);
  let at = -1;
  secs.forEach((s, i) => { if (s && SCOUT_SECTIONS.indexOf(s) <= rank) at = i; });
  // Don't split a two-part question that ends the spot.
  while (at >= 0 && at + 1 < rest.length && rest[at].group_id && rest[at + 1].group_id === rest[at].group_id) at++;
  const order = [...rest.slice(0, at + 1), ...unit, ...rest.slice(at + 1)];
  if (order.every((q, i) => q.id === questions[i]?.id)) return;
  await writeOrder(order.map(q => q.id));
}

/**
 * Drag and drop on a draft: moves a question (both parts of a two-part
 * one) to just above row `overAt` (questions.length = the very end).
 * A question the coach or AI wrote takes the section it was dropped in,
 * so its heading follows it; questions from the sheet keep theirs.
 */
export async function dropQuestion(questions: QuizQuestion[], dragId: string, overAt: number) {
  const dragged = questions.find(q => q.id === dragId);
  if (!dragged) return;
  const unitIds = new Set(dragged.group_id ? questions.filter(q => q.group_id === dragged.group_id).map(q => q.id) : [dragged.id]);
  const unit = questions.filter(q => unitIds.has(q.id));
  // Where it lands, counted among the questions that aren't moving.
  let at = questions.slice(0, overAt).filter(q => !unitIds.has(q.id)).length;
  const rest = questions.filter(q => !unitIds.has(q.id));
  // Never between the two parts of another question.
  while (at > 0 && at < rest.length && rest[at].group_id && rest[at].group_id === rest[at - 1].group_id) at++;
  const order = [...rest.slice(0, at), ...unit, ...rest.slice(at)];
  if (order.every((q, i) => q.id === questions[i].id)) return;
  await writeOrder(order.map(q => q.id));
  if (dragged.source !== "sheet") {
    const secs = effectiveSections(rest);
    const landed = (at > 0 ? secs[at - 1] : secs.find(Boolean)) ?? null;
    const now = scoutSectionOf(dragged.family);
    if (landed && landed !== now && (!dragged.family || dragged.family.startsWith("section:"))) {
      await Promise.all(unit.map(q => supabase.from("quiz_questions").update({ family: sectionFamily(landed) }).eq("id", q.id)));
    }
  }
}

/**
 * Fix the right answer on a published quiz (SQL 253): the key changes and
 * everyone who already answered is regraded -- right/wrong, points, scores
 * and review decks. Places already given out stay as they were.
 */
export const fixRightAnswer = (questionId: string, optionIds: string[]) =>
  rpc<{ regraded: number; changed: number; places_already_given: boolean }>("quiz_fix_answer", { p_question: questionId, p_options: optionIds });

/** A question's picture with its "Part n of 2" label set (or taken off). */
export function withPart(visual: QuizVisual | null, n: number | null): QuizVisual | null {
  if (n == null) {
    if (!visual) return null;
    const { part: _drop, ...rest } = visual;
    return rest.frames?.length || rest.clip ? rest : null;
  }
  return { ...(visual ?? { court_template: "", frames: [] }), part: { n, of: 2 } };
}

/** The family that keeps a coach-written question in a scout section. */
export const sectionFamily = (s: ScoutSection | null) => (s ? `section:${s}` : null);

/**
 * + Add a part 2: links a question the coach writes to the one above it.
 * Part 2 is served right after part 1, to the same players, in the same
 * section, and counts as its own question (own points, own review).
 */
export async function addPartTwo(questions: QuizQuestion[], part1: QuizQuestion, draft: QuestionDraft) {
  if (part1.group_id) throw new Error("That question already has a part 2.");
  const groupId = crypto.randomUUID();
  const sec = effectiveSections(questions)[questions.findIndex(q => q.id === part1.id)] ?? null;
  const { error } = await supabase.from("quiz_questions")
    .update({ group_id: groupId, group_part: 1, visual: withPart(part1.visual, 1) }).eq("id", part1.id);
  if (error) throw error;
  const [newId] = await addQuestions(part1.quiz_id, [{
    ...draft, groupId, groupPart: 2,
    visual: withPart(draft.visual ?? null, 2),
    family: draft.family ?? sectionFamily(sec),
    assigneeIds: draft.assigneeIds.length ? draft.assigneeIds : part1.assignee_ids,
  }], questions.reduce((m, x) => Math.max(m, x.sort_order), -1) + 1);
  if (!newId) return;
  // Right after part 1.
  const ids = questions.map(q => q.id);
  ids.splice(ids.indexOf(part1.id) + 1, 0, newId);
  await writeOrder(ids);
}

/**
 * Deletes one question. Deleting part 1 takes part 2 with it; deleting
 * part 2 turns part 1 back into a regular question.
 */
export async function deleteQuestionOrPart(questions: QuizQuestion[], q: QuizQuestion) {
  if (!q.group_id) { await deleteQuestion(q.id); return; }
  const parts = questions.filter(x => x.group_id === q.group_id);
  if ((q.group_part ?? 1) === 1) { for (const x of parts) await deleteQuestion(x.id); return; }
  await deleteQuestion(q.id);
  const left = parts.filter(x => x.id !== q.id);
  if (left.length === 1) {
    await supabase.from("quiz_questions")
      .update({ group_id: null, group_part: null, visual: withPart(left[0].visual, null) }).eq("id", left[0].id);
  }
}

/**
 * ⧉ Duplicate: copies a question (both parts of a two-part one) right
 * under itself, with its answers, picture, drawing and assigned players.
 * Drafts only.
 */
export async function duplicateQuestion(questions: QuizQuestion[], q: QuizQuestion): Promise<void> {
  const parts = q.group_id ? questions.filter(x => x.group_id === q.group_id) : [q];
  const lastIdx = Math.max(...parts.map(x => questions.findIndex(y => y.id === x.id)));
  // Make room: everything after the original moves down by the copy's size.
  await Promise.all(questions.map((x, i) =>
    supabase.from("quiz_questions").update({ sort_order: i <= lastIdx ? i : i + parts.length }).eq("id", x.id)));
  await addQuestions(q.quiz_id, copyDrafts(parts), lastIdx + 1);
}

/**
 * Questions as drafts to add somewhere else: a two-part question's copy
 * gets its own group, so it isn't tied to the original pair. Copies from
 * another quiz go to everyone, since that quiz's players may not be this one's.
 */
/** A fresh id; crypto.randomUUID needs a secure page, so fall back. */
export function newId(): string {
  try { return crypto.randomUUID(); }
  catch { return "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () => Math.floor(Math.random() * 16).toString(16)); }
}

export function copyDrafts(questions: QuizQuestion[], opts: { keepAssignees?: boolean } = {}): QuestionDraft[] {
  const regroup = new Map<string, string>();
  return questions.map(q => {
    const d = questionToDraft(q);
    if (q.group_id) {
      if (!regroup.has(q.group_id)) regroup.set(q.group_id, newId());
      d.groupId = regroup.get(q.group_id)!;
    }
    if (opts.keepAssignees === false) d.assigneeIds = [];
    return d;
  });
}

/** ⧉ Copy from another quiz: adds the picked questions at the bottom. */
export async function copyQuestionsInto(quizId: string, existing: QuizQuestion[], picked: QuizQuestion[], keepAssignees: boolean): Promise<number> {
  // A two-part question only travels whole.
  const all = new Map<string, QuizQuestion>();
  for (const q of picked) all.set(q.id, q);
  const start = existing.reduce((m, x) => Math.max(m, x.sort_order), -1) + 1;
  const list = [...all.values()];
  await addQuestions(quizId, copyDrafts(list, { keepAssignees }), start);
  return list.length;
}

/** Other quizzes a coach can copy from (newest first), without this one. */
export async function getQuizzesToCopyFrom(exceptId: string): Promise<QuizListItem[]> {
  return (await getAllQuizzes()).filter(q => q.quiz.id !== exceptId);
}

/**
 * A question's drawing as a play, to build a new question from it. The
 * saved drawing when there is one (SQL 234); for older play questions,
 * the play itself if it can still be opened; failing that, the steps the
 * question shows.
 */
export async function diagramAsPlay(q: QuizQuestion): Promise<Play | null> {
  const asPlay = (d: QuizDiagram): Play => ({
    id: `quiz-diagram:${q.id}`, title: d.title || "Diagram", court_template: d.court_template as any,
    data: { frames: d.frames }, tags: [], video_url: null, category: null,
  } as unknown as Play);
  if (q.diagram?.frames?.length) return asPlay(q.diagram);
  const playId = q.family?.startsWith("play:") ? q.family.slice(5) : null;
  if (playId) {
    const { data } = await supabase.from("plays").select("*").eq("id", playId).maybeSingle();
    if (data && (data as any).data?.frames?.length) return data as Play;
  }
  const v = q.visual;
  if (!v?.frames?.length) return null;
  return asPlay({ title: v.heading?.play ?? "Diagram", court_template: v.court_template, frames: [...(v.lead_frames ?? []), ...v.frames] });
}

export async function updateQuizSettings(quizId: string, patch: Partial<QuizSettings>) {
  const { error } = await supabase.from("quizzes").update(patch).eq("id", quizId);
  if (error) throw /shuffle_questions/.test(error.message) ? new Error("Run SQL 235 first, then try again.") : error;
}

export async function publishQuiz(quizId: string) {
  const { error } = await supabase.rpc("publish_quiz", { p_quiz: quizId });
  if (error) throw new Error(error.message);
}

export async function deleteQuiz(quizId: string) {
  const { error } = await supabase.from("quizzes").delete().eq("id", quizId);
  if (error) throw error;
}

// ── Results (coach) ──────────────────────────────────────────

export interface PlayerResult {
  playerId: string;
  name: string;
  status: "submitted" | "in_progress" | "not_started";
  questionCount: number;
  attempts: { id: string; attemptNo: number; correct: number | null; total: number; seconds: number | null; submittedAt: string | null; points: number | null }[];
  /** Top 3 once the quiz closed (SQL 251): place and in-season leaderboard points. */
  place: { place: number; wwPoints: number } | null;
}

export interface QuestionResult {
  questionId: string;
  prompt: string;
  family: string | null;
  sentTo: number;        // players this question went to
  answered: number;      // ...who've finished a first attempt including it
  correct: number;
  assigned: boolean;
}

/** A re-teach flag: one question, or a whole matchup family. */
export interface ReteachFlag {
  key: string;
  label: string;
  missed: number;
  answered: number;
  questionId: string | null;   // null for a family
}

export interface QuizResults {
  players: PlayerResult[];
  /** Each player's FIRST finished attempt, question by question: true = right, false = missed. */
  firstAnswers: Record<string, Record<string, boolean>>;
  questions: QuestionResult[];
  flags: ReteachFlag[];
  submittedCount: number;
  rosterCount: number;
  averagePct: number | null;
  averageSeconds: number | null;
}

const FAMILY_LABELS: Record<string, string> = {
  matchup_hand: "Your matchup's strong hand",
  matchup_plan: "Plan to guard your matchup",
  matchup_strength: "What your matchup does best",
  matchup_attack: "How to attack your matchup",
};

/**
 * Whether a miss rate is worth an alert. Needs enough answers to mean
 * something: 5 for a big group, half the group for a small one, and never
 * for a question that went to fewer than 3 players.
 */
export function shouldFlag(sentTo: number, answered: number, missed: number): boolean {
  if (sentTo < 3 || answered === 0) return false;
  const needed = sentTo >= 10 ? 5 : Math.ceil(sentTo / 2);
  return answered >= needed && missed / answered >= 0.5;
}

/**
 * Everything the results screen shows. Team numbers use each player's
 * FIRST finished attempt -- a retake after seeing the key would make a
 * question look learned when it wasn't the first time.
 */
export async function getQuizResults(bundle: QuizBundle): Promise<QuizResults> {
  const quizId = bundle.quiz.id;
  const [rosterRes, attemptsRes, placesRes] = await Promise.all([
    supabase.rpc("quiz_roster", { p_quiz: quizId }),
    supabase.from("quiz_attempts").select("*").eq("quiz_id", quizId).order("attempt_no"),
    // Top 3 (SQL 251). Before that SQL runs there's no table: no places.
    supabase.from("quiz_places").select("player_id, place, ww_points").eq("quiz_id", quizId),
  ]);
  const placeBy = new Map<string, { place: number; wwPoints: number }>(
    (placesRes.error ? [] : (placesRes.data ?? []) as any[]).map(r => [r.player_id, { place: r.place, wwPoints: r.ww_points }]));
  if (rosterRes.error) throw rosterRes.error;
  if (attemptsRes.error) throw attemptsRes.error;
  const rosterIds = new Set<string>(((rosterRes.data ?? []) as any[]).map(r => (typeof r === "string" ? r : r.quiz_roster ?? r.id)));
  const attempts = (attemptsRes.data ?? []) as any[];

  // Who each question went to.
  const sentToBy = new Map<string, Set<string>>();
  const everyoneIds = new Set<string>(rosterIds);
  for (const q of bundle.questions) {
    sentToBy.set(q.id, q.assignee_ids.length ? new Set(q.assignee_ids) : new Set(everyoneIds));
  }
  const involved = new Set<string>(everyoneIds);
  bundle.questions.forEach(q => q.assignee_ids.forEach(id => involved.add(id)));
  attempts.forEach(a => involved.add(a.player_id));

  const ids = [...involved];
  const { data: profiles } = ids.length
    ? await supabase.from("profiles").select("id, name").in("id", ids)
    : { data: [] as any[] };
  const nameBy = new Map<string, string>(((profiles ?? []) as any[]).map(p => [p.id, p.name]));

  const attemptIds = attempts.map(a => a.id);
  const { data: answers } = attemptIds.length
    ? await supabase.from("quiz_answers").select("*").in("attempt_id", attemptIds)
    : { data: [] as any[] };
  const answersBy = new Map<string, any[]>();
  for (const x of (answers ?? []) as any[]) {
    const list = answersBy.get(x.attempt_id) ?? [];
    list.push(x);
    answersBy.set(x.attempt_id, list);
  }

  const secondsOf = (a: any): number | null => {
    const list = answersBy.get(a.id) ?? [];
    if (!a.submitted_at || !list.length) return null;
    const first = Math.min(...list.map(x => new Date(x.served_at).getTime()));
    return Math.max(0, Math.round((new Date(a.submitted_at).getTime() - first) / 1000));
  };

  // Players
  const players: PlayerResult[] = ids
    .filter(pid => bundle.questions.some(q => sentToBy.get(q.id)!.has(pid)) || attempts.some(a => a.player_id === pid))
    .map(pid => {
      const mine = attempts.filter(a => a.player_id === pid);
      const anyDone = mine.some(a => a.submitted_at);
      const open = mine.some(a => !a.submitted_at);
      return {
        playerId: pid,
        name: nameBy.get(pid) ?? "Player",
        status: anyDone ? "submitted" : open ? "in_progress" : "not_started",
        questionCount: bundle.questions.filter(q => sentToBy.get(q.id)!.has(pid)).length,
        attempts: mine.map(a => ({
          id: a.id, attemptNo: a.attempt_no, correct: a.correct_count, total: a.total_count,
          seconds: secondsOf(a), submittedAt: a.submitted_at, points: a.points ?? null,
        })),
        place: placeBy.get(pid) ?? null,
      } as PlayerResult;
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  // First finished attempt per player
  const firstDone = new Map<string, any>();
  for (const a of attempts) {
    if (!a.submitted_at) continue;
    const cur = firstDone.get(a.player_id);
    if (!cur || a.attempt_no < cur.attempt_no) firstDone.set(a.player_id, a);
  }

  const questions: QuestionResult[] = bundle.questions.map(q => {
    let answered = 0, correct = 0;
    for (const a of firstDone.values()) {
      const x = (answersBy.get(a.id) ?? []).find(r => r.question_id === q.id && r.answered_at);
      if (!x) continue;
      answered++;
      if (x.is_correct) correct++;
    }
    return {
      questionId: q.id, prompt: q.prompt, family: q.family,
      sentTo: sentToBy.get(q.id)!.size, answered, correct,
      assigned: q.assignee_ids.length > 0,
    };
  });

  // Re-teach flags: matchup families judged together, everything else
  // on its own.
  const flags: ReteachFlag[] = [];
  const families = new Map<string, QuestionResult[]>();
  for (const r of questions) {
    if (r.family && r.family.startsWith("matchup_") && r.assigned) {
      const list = families.get(r.family) ?? [];
      list.push(r);
      families.set(r.family, list);
      continue;
    }
    if (shouldFlag(r.sentTo, r.answered, r.answered - r.correct)) {
      flags.push({ key: r.questionId, label: r.prompt, missed: r.answered - r.correct, answered: r.answered, questionId: r.questionId });
    }
  }
  for (const [family, list] of families) {
    const sentTo = list.reduce((n, r) => n + r.sentTo, 0);
    const answered = list.reduce((n, r) => n + r.answered, 0);
    const missed = list.reduce((n, r) => n + (r.answered - r.correct), 0);
    if (shouldFlag(sentTo, answered, missed)) {
      flags.push({ key: family, label: FAMILY_LABELS[family] ?? family, missed, answered, questionId: null });
    }
  }

  const firstAnswers: Record<string, Record<string, boolean>> = {};
  for (const [pid, a] of firstDone) {
    firstAnswers[pid] = {};
    for (const x of answersBy.get(a.id) ?? []) if (x.answered_at) firstAnswers[pid][x.question_id] = !!x.is_correct;
  }

  const done = [...firstDone.values()];
  const pcts = done.filter(a => a.total_count > 0).map(a => (a.correct_count ?? 0) / a.total_count);
  const secs = done.map(secondsOf).filter((s): s is number => s != null);
  return {
    players, questions, flags, firstAnswers,
    submittedCount: done.length,
    rosterCount: players.length,
    averagePct: pcts.length ? Math.round((pcts.reduce((s, x) => s + x, 0) / pcts.length) * 100) : null,
    averageSeconds: secs.length ? Math.round(secs.reduce((s, x) => s + x, 0) / secs.length) : null,
  };
}

/**
 * Results as CSV: one row per player -- status, attempts, first and latest
 * score, time (only when the quiz shows time to coaches), then one column
 * per question from their first finished attempt (Right / Missed / blank
 * if they didn't get that question).
 */
export function resultsToCsv(bundle: QuizBundle, results: QuizResults): string {
  const esc = (v: unknown) => {
    const t = v == null ? "" : String(v);
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const showTime = bundle.quiz.show_time_to_coaches;
  const head = ["Player", "Status", "Attempts", "First score", "Latest score", "Latest %"];
  if (showTime) head.push("Latest time");
  bundle.questions.forEach((q, i) => head.push(`Q${i + 1}: ${q.prompt}`));
  const lines = [head.map(esc).join(",")];
  for (const p of results.players) {
    const done = p.attempts.filter(a => a.submittedAt);
    const first = done[0], latest = done[done.length - 1];
    const row: unknown[] = [
      p.name,
      p.status === "submitted" ? "Finished" : p.status === "in_progress" ? "In progress" : "Not started",
      done.length,
      first ? `${first.correct ?? 0}/${first.total}` : "",
      latest ? `${latest.correct ?? 0}/${latest.total}` : "",
      latest && latest.total ? Math.round(((latest.correct ?? 0) / latest.total) * 100) : "",
    ];
    if (showTime) row.push(latest ? formatSeconds(latest.seconds) : "");
    const mine = results.firstAnswers[p.playerId] ?? {};
    bundle.questions.forEach(q => row.push(q.id in mine ? (mine[q.id] ? "Right" : "Missed") : ""));
    lines.push(row.map(esc).join(","));
  }
  return lines.join("\n");
}

export function formatSeconds(s: number | null | undefined): string {
  if (s == null) return "—";
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

// ── Re-teach → next practice ─────────────────────────────────

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Adds a "to cover" item to the next practice for this quiz's team(s):
 * the game's roster for a scout quiz, the quiz's own teams otherwise.
 * Prefers a practice BEFORE tip-off; if there isn't one, the next one
 * after. Returns that practice's date.
 */
export async function addToNextPractice(gameId: string | null, text: string, questionId: string | null, quizRosterIds: string[] = []): Promise<string> {
  let rosterId: string | null = null, gameDate: string | null = null, tipTime: string | null = null;
  if (gameId) {
    const { data: g } = await supabase.from("games").select("roster_id, game_date, tip_time").eq("id", gameId).maybeSingle();
    rosterId = (g as any)?.roster_id ?? null;
    gameDate = (g as any)?.game_date ?? null;
    tipTime = (g as any)?.tip_time ?? null;
  }
  const { data: practices, error } = await supabase.from("practices")
    .select("id, practice_date, start_time, roster_ids")
    .eq("is_template", false).eq("is_tryout", false)
    .gte("practice_date", localToday())
    .order("practice_date").order("start_time");
  if (error) throw error;
  const teamIds = rosterId ? [rosterId] : quizRosterIds;
  const forTeam = ((practices ?? []) as any[]).filter(p =>
    !teamIds.length || !(p.roster_ids ?? []).length || (p.roster_ids ?? []).some((r: string) => teamIds.includes(r)));
  if (!forTeam.length) throw new Error("No upcoming practice for this team. Create one first, then add it.");

  const beforeTip = (p: any) => {
    if (!gameDate) return true;
    if (p.practice_date < gameDate) return true;
    if (p.practice_date > gameDate) return false;
    return !!tipTime && !!p.start_time && p.start_time < tipTime;
  };
  const target = forTeam.find(beforeTip) ?? forTeam[0];

  const { data: { user } } = await supabase.auth.getUser();
  const { error: insErr } = await supabase.from("practice_cover_items").insert({
    practice_id: target.id, quiz_question_id: questionId, text, added_by: user?.id ?? null,
  });
  if (insErr) throw insErr;
  return target.practice_date as string;
}

export interface CoverItem { id: string; practice_id: string; text: string; done: boolean; created_at: string; }

export async function getCoverItems(practiceId: string): Promise<CoverItem[]> {
  const { data, error } = await supabase.from("practice_cover_items").select("id, practice_id, text, done, created_at")
    .eq("practice_id", practiceId).order("created_at");
  if (error) throw error;
  return (data ?? []) as CoverItem[];
}

export async function setCoverItemDone(id: string, done: boolean) {
  const { error } = await supabase.from("practice_cover_items").update({ done }).eq("id", id);
  if (error) throw error;
}

export async function deleteCoverItem(id: string) {
  const { error } = await supabase.from("practice_cover_items").delete().eq("id", id);
  if (error) throw error;
}

// ── Player side (all server functions) ───────────────────────

export interface MyQuiz {
  quiz_id: string;
  title: string;
  kind: QuizKind;
  due_at: string | null;
  playbook_id: string | null;
  scout_sheet_id: string | null;
  game_id: string | null;
  game_date: string | null;
  tip_time: string | null;
  opponent: string | null;
  feedback_mode: FeedbackMode;
  allow_retakes: boolean;
  time_limit_seconds: number | null;
  question_count: number;
  attempts: { id: string; attempt_no: number; submitted_at: string | null; correct_count: number | null; total_count: number }[];
}

export interface ServedOption { id: string; label: string; }

export interface ServedQuestion {
  done: boolean;
  question_id: string;
  prompt: string;
  qtype: QType | null;
  visual: QuizVisual | null;
  options: ServedOption[];
  index: number;
  total: number;
  feedback_mode: FeedbackMode;
  time_limit: number | null;
  remaining: number | null;
}

export interface AnswerResult {
  recorded: boolean;
  finished: boolean;
  timed_out: boolean;
  correct?: boolean;
  correct_option_id?: string;
  /** Check all that apply: every right answer, and the share they got (0..1). */
  correct_option_ids?: string[];
  credit?: number;
  explanation?: string | null;
  reveal?: QuizReveal | null;
  correct_point?: TapPoint | null;   // tap questions
  radius?: number;
}

export interface ReviewQuestion {
  question_id: string;
  prompt: string;
  qtype: QType | null;
  visual: QuizVisual | null;
  reveal: QuizReveal | null;
  chosen_point: TapPoint | null;
  correct_point: TapPoint | null;
  radius: number | null;
  options: ServedOption[];
  chosen_option_id: string | null;
  correct_option_id: string | null;
  /** Check all that apply (SQL 250). */
  chosen_option_ids?: string[];
  correct_option_ids?: string[];
  credit?: number;
  explanation: string | null;
  is_correct: boolean;
  timed_out: boolean;
}

export interface AttemptReview {
  quiz_id: string;
  title: string;
  attempt_no: number;
  correct_count: number;
  total_count: number;
  questions: ReviewQuestion[];
}

async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args ?? {});
  if (error) throw new Error(error.message);
  return data as T;
}

export const getMyQuizzes = () => rpc<MyQuiz[]>("my_quizzes").then(r => r ?? []);
export const startQuizAttempt = (quizId: string) => rpc<string>("start_quiz_attempt", { p_quiz: quizId });
export const getNextQuestion = (attemptId: string) => rpc<ServedQuestion>("quiz_next_question", { p_attempt: attemptId });
export const submitQuizAnswer = (attemptId: string, questionId: string, optionId: string | null) =>
  rpc<AnswerResult>("quiz_submit_answer", { p_attempt: attemptId, p_question: questionId, p_option: optionId });
/** A tap, graded and locked on the server. x/y null = time ran out with no tap. */
export const submitQuizTap = (attemptId: string, questionId: string, point: TapPoint | null) =>
  rpc<AnswerResult>("quiz_submit_tap", { p_attempt: attemptId, p_question: questionId, p_x: point?.x ?? null, p_y: point?.y ?? null });
export const answerReviewDeckTap = (questionId: string, point: TapPoint) =>
  rpc<DeckAnswer>("review_deck_tap", { p_question: questionId, p_x: point.x, p_y: point.y });
/** Check all that apply: ticks graded and locked on the server (SQL 250). */
export const submitQuizMulti = (attemptId: string, questionId: string, optionIds: string[]) =>
  rpc<AnswerResult>("quiz_submit_multi", { p_attempt: attemptId, p_question: questionId, p_options: optionIds });
export const answerReviewDeckMulti = (questionId: string, optionIds: string[]) =>
  rpc<DeckAnswer>("review_deck_multi", { p_question: questionId, p_options: optionIds });
/** The answers screen, with check-all questions' ticks merged in. */
export async function getAttemptReview(attemptId: string): Promise<AttemptReview> {
  const review = await rpc<AttemptReview>("quiz_attempt_review", { p_attempt: attemptId });
  if (!review?.questions?.some(q => q.qtype === "multi")) return review;
  const multi = await rpc<Record<string, { chosen_option_ids: string[]; correct_option_ids: string[]; credit: number }>>(
    "quiz_attempt_multi", { p_attempt: attemptId }).catch(() => ({} as Record<string, any>));
  return { ...review, questions: review.questions.map(q => multi[q.question_id] ? { ...q, ...multi[q.question_id] } : q) };
}

/**
 * Check all that apply, graded like the server (SQL 250): right ticks
 * minus wrong ticks over how many are right, never below 0. Only exactly
 * the right set counts as right.
 */
export function gradeMulti(picked: string[], correct: string[]): { credit: number; exact: boolean; rightTicks: number } {
  const set = new Set(picked);
  const right = correct.filter(id => set.has(id)).length;
  const wrong = [...set].filter(id => !correct.includes(id)).length;
  const credit = correct.length ? Math.max(0, right - wrong) / correct.length : 0;
  return { credit, exact: correct.length > 0 && right === correct.length && wrong === 0, rightTicks: right };
}

export interface DeckQuestion {
  done: boolean;
  question_id: string;
  prompt: string;
  qtype: QType | null;
  visual: QuizVisual | null;
  options: ServedOption[];
  quiz_title: string;
  remaining: number;
}
export interface DeckAnswer {
  correct: boolean; correct_option_id?: string; correct_option_ids?: string[]; credit?: number;
  explanation: string | null; reveal?: QuizReveal | null; remaining: number;
  correct_point?: TapPoint | null; radius?: number;
}

export const getReviewDeckCount = () => rpc<number>("review_deck_count").then(n => n ?? 0);
export const getReviewDeckNext = (excludeId?: string | null) => rpc<DeckQuestion>("review_deck_next", { p_exclude: excludeId ?? null });
export const answerReviewDeck = (questionId: string, optionId: string) =>
  rpc<DeckAnswer>("review_deck_answer", { p_question: questionId, p_option: optionId });


// ── Points (SQL 251) ───────────────────────────────────────────
// Right in 5 seconds or less 1,000; in 10, 500; slower, 250; wrong, 0.
// Questions that take longer to read (check all that apply, or any answer
// longer than 40 characters) get 10 and 20 seconds (SQL 251). Each part
// of a two-part question is timed on its own. Check all that apply: times
// the share right. The server does the real grading; this copy is for
// Quiz myself and the coach's preview.

export function isLongQuestion(q: { qtype: QType | null; options: { label: string }[] }): boolean {
  return q.qtype === "multi" || q.options.some(o => o.label.length > 40);
}
export function speedPoints(seconds: number, long = false): number {
  const [fast, ok] = long ? [10, 20] : [5, 10];
  return seconds <= fast ? 1000 : seconds <= ok ? 500 : 250;
}
export const formatPoints = (n: number) => n.toLocaleString("en-US");

/** The answers are showing (after a play or lead-up): the clock starts now. */
export const markQuizReady = (attemptId: string, questionId: string) =>
  rpc<void>("quiz_mark_ready", { p_attempt: attemptId, p_question: questionId });
/** What a locked-in answer earned, and the running total. */
export const getAnswerPoints = (attemptId: string, questionId: string) =>
  rpc<{ points: number; total: number }>("quiz_answer_points", { p_attempt: attemptId, p_question: questionId });
/** Gives out the top-3 in-season leaderboard points for every quiz that has closed. */
export const awardDueQuizPlaces = () => rpc<number>("quiz_award_due").catch(() => 0);
/** The coach's button, for a quiz with no due date or game. Returns how many placed. */
export const awardQuizPlaces = (quizId: string) => rpc<number>("quiz_award_places", { p_quiz: quizId });
/** When a quiz closes (due date or tip-off); null = no close, the coach awards. */
export const getQuizClosesAt = (quizId: string) => rpc<string | null>("quiz_closes_at", { p_quiz: quizId });
export interface MyQuizPlace { quiz_id: string; place: number; ww_points: number; title: string; awarded_at: string; }
export const getMyQuizPoints = () =>
  rpc<{ attempts: Record<string, number>; places: MyQuizPlace[] }>("my_quiz_points")
    .then(r => r ?? { attempts: {}, places: [] })
    .catch(() => ({ attempts: {} as Record<string, number>, places: [] as MyQuizPlace[] }));
export const placeLabel = (n: number) => n === 1 ? "1st" : n === 2 ? "2nd" : n === 3 ? "3rd" : `${n}th`;

// ── Quiz myself: a player's own practice quiz ──────────────────
//
// Built and graded on the player's device from plays they can already
// open in their assigned playbooks. Nothing is saved anywhere: no quiz,
// no attempt, no score, no points, no review deck. Only the time spent
// taking it is recorded, as film study (SQL 240).

/** Question types a self quiz uses, per play. Name that play is its own switch. */
const SELF_QUIZ_TYPES: Partial<Record<PlayQType, number>> = { what_next: 2, tap_place: 2, who_ball: 2, two_part: 1, fill_read: 1 };

export interface SelfQuizResult {
  drafts: QuestionDraft[];
  /** Picked plays that had nothing to ask for the positions picked. */
  emptyPlays: string[];
}

/**
 * A player's own quiz from the plays and positions they picked.
 * `count` null = every question the picks allow.
 */
export function buildSelfQuiz(
  plays: Play[],
  positionsByPlay: Record<string, number[]>,
  opts: { count: number | null; namePlay: boolean; /** Other plays they can see: wrong answers for Name that play only. */ otherPlays?: Play[] },
): SelfQuizResult {
  const pickedIds = new Set(plays.map(p => p.id));
  const extra = (opts.otherPlays ?? []).filter(p => !pickedIds.has(p.id));
  // No "You're the 2": in a self quiz the player picked the positions,
  // whoever the play was drawn for. Clearing the links keeps it "the 2".
  const unlinked = [...plays, ...(opts.namePlay ? extra : [])].map(p => ({
    ...p,
    data: { ...p.data, frames: (p.data?.frames ?? []).map(f => ({ ...f, players: f.players.map(pl => ({ ...pl, profile_id: null })) })) },
  })) as Play[];
  const types = { ...SELF_QUIZ_TYPES, ...(opts.namePlay ? { name_play: 1 } : {}) };
  const all = buildPlayQuestions(unlinked, { types, maxQuestions: 0, positionsByPlay })
    .filter(d => pickedIds.has((d.family ?? "").replace(/^play:/, "")));
  const has = new Set(all.map(d => d.family));
  const emptyPlays = plays.filter(p => !has.has(`play:${p.id}`)).map(p => p.title?.trim() || "Untitled play");
  const capped = opts.count ? buildCap(all, opts.count) : shuffleUnits(all);
  return { drafts: capped.map(d => ({ ...d, assigneeIds: [] })), emptyPlays };
}

/**
 * A player's own quiz on a published scout sheet: the same questions a
 * coach's scout quiz starts from, for the sections they pick, in the
 * sheet's order (mixed up within each section). Matchup questions are
 * only theirs -- the opponent they're assigned to guard. Like the playbook
 * self quiz, nothing is saved but the time spent.
 */
export async function buildScoutSelfQuiz(
  scoutSheetId: string,
  myId: string | null,
  opts: { sections: ScoutSection[]; count: number | null },
): Promise<{ drafts: QuestionDraft[]; hasMatchup: boolean }> {
  const [fromSheet, plays, clipQs] = await Promise.all([
    buildQuestionsFromSheet(scoutSheetId),
    // Plays a player can't open just don't come back.
    buildScoutPlayQuestions(scoutSheetId, { ...DEFAULT_SCOUT_PLAY_SETTINGS, maxQuestions: 0 }).catch(() => [] as QuestionDraft[]),
    // Name that set 🎬 from the clips linked on the sheet.
    buildScoutClipQuestions(scoutSheetId).catch(() => [] as QuestionDraft[]),
  ]);
  const mine = (d: QuestionDraft) => !d.assigneeIds.length || (!!myId && d.assigneeIds.includes(myId));
  const all = [...fromSheet, ...plays, ...clipQs].filter(mine);
  const hasMatchup = all.some(d => d.assigneeIds.length > 0);
  const want = new Set(opts.sections);
  const picked = all.filter(d => { const s = scoutSectionOf(d.family); return !!s && want.has(s); });
  // Random within each section, sections in scout order.
  const bySection = SCOUT_SECTIONS.map(sec => shuffleUnits(picked.filter(d => scoutSectionOf(d.family) === sec)));
  let chosen: QuestionDraft[];
  if (opts.count && picked.length > opts.count) {
    // Take a fair share from each section, then fill up from what's left.
    const keep = new Set<QuestionDraft>();
    const nonEmpty = bySection.filter(l => l.length);
    const share = Math.max(1, Math.floor(opts.count / nonEmpty.length));
    nonEmpty.forEach(l => buildCap(l, share).forEach(d => keep.add(d)));
    const rest = shuffleUnits(picked.filter(d => !keep.has(d)));
    for (const d of rest) {
      if (keep.size >= opts.count) break;
      if (d.groupId) {
        const unit = picked.filter(x => x.groupId === d.groupId);
        if (keep.size + unit.length <= opts.count) unit.forEach(x => keep.add(x));
      } else keep.add(d);
    }
    chosen = bySection.flat().filter(d => keep.has(d));
  } else chosen = bySection.flat();
  return { drafts: chosen.map(d => ({ ...d, assigneeIds: [] })), hasMatchup };
}

/** Random order, two-part questions kept together, part 1 first. */
function shuffleUnits(drafts: QuestionDraft[]): QuestionDraft[] {
  const units: QuestionDraft[][] = [];
  const byGroup = new Map<string, QuestionDraft[]>();
  for (const d of drafts) {
    if (d.groupId) {
      const g = byGroup.get(d.groupId);
      if (g) g.push(d); else { const ng = [d]; byGroup.set(d.groupId, ng); units.push(ng); }
    } else units.push([d]);
  }
  return shuffle(units).flatMap(u => [...u].sort((a, b) => (a.groupPart ?? 0) - (b.groupPart ?? 0)));
}

/** Up to `max` questions in random order, never splitting a two-part question. */
function buildCap(drafts: QuestionDraft[], max: number): QuestionDraft[] {
  const out: QuestionDraft[] = [];
  const order = shuffleUnits(drafts);
  for (let i = 0; i < order.length && out.length < max; ) {
    const unit = order[i].groupId ? order.filter((d, j) => j >= i && d.groupId === order[i].groupId) : [order[i]];
    if (out.length + unit.length <= max) out.push(...unit);
    i += unit.length;
  }
  return out;
}

/**
 * Drafts as an in-memory quiz the preview player can run: the answers are
 * right there, which is fine -- they come from plays this player can open.
 */
export function draftsToBundle(drafts: QuestionDraft[], title: string): QuizBundle {
  const quizId = `self-${crypto.randomUUID()}`;
  const questions: QuizQuestion[] = drafts.map((d, i) => {
    const options: QuizOption[] = d.qtype === "tap_place" ? [] : d.options.map((label, j) => ({ id: `${i}-${j}`, label, sort_order: j }));
    return {
      id: `${quizId}-${i}`, quiz_id: quizId, sort_order: i, prompt: d.prompt, source: d.source, family: d.family,
      options, correct_option_id: d.qtype === "tap_place" ? null : options[d.correctIndex]?.id ?? null,
      correct_option_ids: d.qtype === "multi" ? (d.correctIndexes ?? [d.correctIndex]).map(j => options[j]?.id).filter(Boolean) as string[] : [],
      explanation: d.explanation, assignee_ids: [], qtype: d.qtype ?? null, visual: d.visual ?? null, reveal: d.reveal ?? null,
      correct_point: d.correctPoint ?? null, group_id: d.groupId ?? null, group_part: d.groupPart ?? null, diagram: null,
    };
  });
  const quiz = {
    id: quizId, title, status: "published", feedback_mode: "immediate", time_limit_seconds: null,
    tap_tolerance: "normal", allow_retakes: true, shuffle_questions: false, version: 1,
  } as unknown as Quiz;
  return { quiz, questions };
}
