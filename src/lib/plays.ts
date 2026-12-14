// src/lib/plays.ts
// Types + CRUD for the play-drawing feature: plays, play_shares,
// saved_actions, playbooks, playbook_plays, playbook_shares.
// Mirrors the style of workouts.ts / teams.ts — thin wrappers around
// supabase-js, no business logic beyond what the DB/RLS already enforces.

import { supabase } from "./supabase";

// ── Court templates ─────────────────────────────────────────
export const COURT_TEMPLATES = ["half", "full", "baseline_oob", "sideline_oob"] as const;
export type CourtTemplate = typeof COURT_TEMPLATES[number];

export const COURT_TEMPLATE_LABELS: Record<CourtTemplate, string> = {
  half: "Half court",
  full: "Full court",
  baseline_oob: "Baseline out-of-bounds",
  sideline_oob: "Sideline out-of-bounds",
};

// ── Play data shape (stored as jsonb in plays.data / saved_actions.data) ─
// Coordinates are in a 600x420 court-space grid regardless of template,
// same as the prototype — the SVG background swaps per court_template,
// the coordinate system stays constant so saved actions/forks stay valid
// across templates.

/** "dho" is a dribble handoff: drawn from the player handing it off to the receiver. */
/** "rotate" is drills only: where a player goes after their rep (the back of a line, usually). It plays after everything else in the step. */
export type ActionType = "move" | "pass" | "dribble" | "screen" | "shot" | "lob" | "dho" | "rotate";

export interface PlayPoint { x: number; y: number; }

export interface PlayAction {
  type: ActionType;
  x1: number; y1: number;
  x2: number; y2: number;
  /** Optional curve control point — drag the line's midpoint handle (Move tool) to bow it into a curl. Straight when absent. */
  curve?: { x: number; y: number };
  /** A second bend point, only ever set by the Loop tool — turns the single bow into a cubic curve (two independently draggable handles) for a looser, easier-to-draw loop shape. Absent for every normal action; presence of this field (not a separate action type) is what triggers cubic-curve rendering/animation instead of the standard single-point bow. */
  curve2?: { x: number; y: number };
  /** Who's performing this action — auto-detected by proximity to (x1,y1) when drawn. Almost always a player, but a Cut or Loop can also attach to a defender's id (defenders only ever get these two action types, never anything ball-related). Drives "add step" carry-forward. */
  sourcePlayerId?: string;
  /** For passes — the player this action ends at, auto-detected by proximity to (x2,y2). Drives ball-possession carry-forward. */
  targetPlayerId?: string;
  /**
   * This action's position (0-based) in its source player's ordered
   * sequence within this step — e.g. a screen (0) then a roll (1) for the
   * same player in one beat. Undefined/0 for a player's only action.
   * Carry-forward and animation always use the highest-indexed action for
   * a given player as their true final destination for the step.
   */
  sequenceIndex?: number;
  /**
   * Screens only: a ghost screen -- the player runs in as if to screen,
   * slows and half-dips, then slips out (the Cut drawn after it) without
   * ever setting it. Drawn with a broken bar. Anyone using it still waits
   * for it to "arrive", the same as a real screen, but the slip goes at
   * that moment instead of waiting for them to clear the spot.
   */
  ghost?: boolean;
  /**
   * Cuts only: a seal -- the post player gets to the spot and sinks into a
   * low, wide stance, holding the defender on that side, and keeps it until
   * they next move. Drawn with a cupped arc at the spot.
   */
  seal?: boolean;
  /** A seal made where the player stands (no run): the side they seal toward, for the arc. */
  sealToward?: PlayPoint;
  /**
   * Hold: how much of the step this player waits before starting this line
   * (0.25, 0.5 or 0.75). Set from "Wait before going" with the Move tool.
   * The step is lengthened to make room, so the run itself keeps its speed;
   * the player's later lines, a pass to them, and anyone using their screen
   * wait with them.
   */
  hold?: number;
  /**
   * Handoffs only: a keep (fake handoff). Drawn from the giver to the
   * receiver like a handoff, but the line hooks back to the giver, the ball
   * never changes hands, and the giver's next line (the dribble he keeps it
   * on) starts at the hook's arrowhead.
   */
  keep?: boolean;
  /** Keeps only: which side the hook curls to (1 or -1, default 1). "Flip hook" swaps it. */
  keepSide?: number;
}

/** Where a keep's hook ends: just in front of the giver, off to one side. The giver's next line starts here. */
export function keepHookTip(a: PlayAction): PlayPoint {
  const dx = a.x2 - a.x1, dy = a.y2 - a.y1, len = Math.hypot(dx, dy) || 1;
  const side = a.keepSide === -1 ? -1 : 1;
  const ux = dx / len, uy = dy / len, nx = -uy * side, ny = ux * side;
  const along = Math.min(26, len * 0.35);
  return { x: a.x1 + ux * along + nx * 20, y: a.y1 + uy * along + ny * 20 };
}

/**
 * Curls a keep's hook to the other side. The dribble drawn from its
 * arrowhead moves with it, so it still starts at the tip.
 */
export function flipKeepHook(frame: PlayFrame, index: number): PlayFrame {
  const a = frame.actions[index];
  if (!a || a.type !== "dho" || !a.keep) return frame;
  const oldTip = keepHookTip(a);
  const flipped: PlayAction = { ...a, keepSide: a.keepSide === -1 ? 1 : -1 };
  const newTip = keepHookTip(flipped);
  const seq = a.sourcePlayerId ? playerActionSequence(frame, a.sourcePlayerId) : [];
  const next = seq[seq.indexOf(a) + 1];
  const nextAttached = next && Math.hypot(next.x1 - oldTip.x, next.y1 - oldTip.y) < 4;
  return {
    ...frame,
    actions: frame.actions.map((o, i) =>
      i === index ? flipped : nextAttached && o === next ? { ...o, x1: newTip.x, y1: newTip.y } : o),
  };
}

/**
 * The line as the player actually runs it. The dribble after a keep is
 * drawn from the hook's arrowhead, but the giver is standing at the start
 * of the keep, so that's where his drive really begins.
 */
export function motionAction(a: PlayAction, frame: PlayFrame): PlayAction {
  if (!a.sourcePlayerId || (a.type !== "dribble" && a.type !== "move")) return a;
  const seq = playerActionSequence(frame, a.sourcePlayerId);
  const prev = seq[seq.indexOf(a) - 1];
  return prev && prev.type === "dho" && prev.keep ? { ...a, x1: prev.x1, y1: prev.y1 } : a;
}

/** All of a given entity's actions in a frame, in sequence order (lowest sequenceIndex first). Works for a player OR a defender's id — sourcePlayerId just holds whichever one is actually moving, this doesn't care which. */
export function playerActionSequence(frame: PlayFrame, playerId: string): PlayAction[] {
  return frame.actions
    .filter((a) => a.sourcePlayerId === playerId)
    .sort((a, b) => (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0));
}

/**
 * All pass/lob actions in a frame that form one continuous ball-possession
 * chain with the given action — found by following receiver->passer links
 * (this pass's receiver is the next pass's passer), not by array order or
 * any single player's own sequenceIndex, since each hop in a chain belongs
 * to a DIFFERENT player. A pass with no chain partner returns a length-1
 * array (itself only) -- this is what corner->wing->top-of-key needs to
 * animate as two sequential hops instead of two simultaneous ones.
 */
export function ballChainSequence(frame: PlayFrame, action: PlayAction): PlayAction[] {
  const passLikes = frame.actions.filter((a) => a.type === "pass" || a.type === "lob");
  const predecessorOf = (a: PlayAction) => passLikes.find((o) => o !== a && o.targetPlayerId && o.targetPlayerId === a.sourcePlayerId);
  const successorOf = (a: PlayAction) => passLikes.find((o) => o !== a && a.targetPlayerId && o.sourcePlayerId === a.targetPlayerId);

  let start = action;
  const seenBack = new Set<PlayAction>();
  while (true) {
    const pred = predecessorOf(start);
    if (!pred || seenBack.has(pred)) break;
    seenBack.add(pred);
    start = pred;
  }
  const chain: PlayAction[] = [start];
  let cur = start;
  const seenFwd = new Set<PlayAction>([start]);
  while (true) {
    const next = successorOf(cur);
    if (!next || seenFwd.has(next)) break;
    chain.push(next);
    seenFwd.add(next);
    cur = next;
  }
  return chain;
}

/**
 * Builds the frame that follows `prev` — the carry-forward rules, in one
 * place.
 *
 * This used to live inline in PlayEditor's addFrame(). It's out here
 * because "+ Add step" is no longer the only thing that needs to know
 * what carries forward: re-stepping a play after an earlier step is
 * edited has to apply exactly the same rules, and two copies of this
 * would drift the moment either changed.
 *
 * Returns a frame with no actions on it — positions and possession only.
 */
/** The player a loose ball is sitting right next to (drills), if any — close enough that a coach clearly meant "they have it". */
function nearestPlayerId(f: PlayFrame, at: { x: number; y: number }, within = 26): string | null {
  let best: string | null = null, bestD = within;
  for (const p of f.players) {
    const d = Math.hypot(p.x - at.x, p.y - at.y);
    if (p.id && d < bestD) { best = p.id; bestD = d; }
  }
  return best;
}

/** A player's letter when the coach hasn't typed one: player 1 is A, 2 is B, and so on. */
export function defaultLetter(num: number): string {
  return num >= 1 && num <= 26 ? String.fromCharCode(64 + num) : "";
}

/** Does a rotation end at a line (its front player or the back of it)? Then the player joins it. */
function joinsLine(f: PlayFrame, moverId: string, a: PlayAction): boolean {
  return f.players.some((p) => {
    if (!p.line || p.line < 2 || p.id === moverId) return false;
    const deg = p.lineDir ?? (p.y > 420 - 45 ? 270 : 90), r = (deg * Math.PI) / 180;
    const tail = { x: p.x + Math.cos(r) * 22, y: p.y + Math.sin(r) * 22 };
    return Math.hypot(p.x - a.x2, p.y - a.y2) < 28 || Math.hypot(tail.x - a.x2, tail.y - a.y2) < 28;
  });
}

/**
 * Drills: what each player is called — 1, 2, 3… or A, B, C… — by the order
 * they first appear across the steps. Worked out from the players
 * themselves, not their stored numbers, so nobody shares a mark and none is
 * skipped (delete a player and the rest close up). A line left behind when
 * its front player moves off keeps that player's mark: "the C line".
 */
export function coachesAsPlayers(frames: PlayFrame[]): PlayFrame[] {
  // Drills drawn before coaches could do what players do kept them as
  // markers on the side. Bring them in as coach players: each one is in the
  // same place in the list on every step, so its place makes its id.
  if (!frames.some((f) => f.coachMarkers?.length)) return frames;
  return frames.map((f) => ({
    ...f,
    players: [...f.players, ...(f.coachMarkers ?? []).map((c, i) => ({ id: `coach-${i}`, num: 0, x: c.x, y: c.y, coach: true }))],
    coachMarkers: [],
  }));
}

export function drillMarks(frames: PlayFrame[]): Record<string, number> {
  const order: string[] = [];
  const seen = new Set<string>();
  for (const f of frames) for (const p of f.players) {
    if (p.coach) continue;
    const base = p.id ? p.id.split(LINE_STAY)[0] : "";
    if (base && !seen.has(base)) { seen.add(base); order.push(base); }
  }
  const rank = new Map(order.map((id, i) => [id, i + 1]));
  const out: Record<string, number> = {};
  for (const f of frames) for (const p of f.players) if (p.id) out[p.id] = rank.get(p.id.split(LINE_STAY)[0]) ?? p.num;
  return out;
}

/** The id of the line left behind when its front player moves off (drills). Fixed, so every re-step finds the same one. */
const LINE_STAY = "~line";
function lineStayId(id: string | undefined): string | undefined {
  return id ? id + LINE_STAY : undefined;
}

export function deriveNextFrame(prev: PlayFrame): PlayFrame {
  // Cuts/dribbles/screens carry their player forward to the action's
  // endpoint; everyone else keeps their prior spot. Handoff markers clear
  // each step since they mark a one-time moment, not a persistent state.
  // Drills: when the front of a line moves, only that player goes. The line
  // stays where it was (same count, same direction, same letter) with the
  // next player stepping up; the one who left is on their own from here.
  // The mover keeps their id, so a ball they hold or a pass to them follows
  // them; the line that stays gets a fixed id built from theirs, so
  // re-stepping finds the same line again.
  const stayingLines: PlayPlayer[] = [];
  const joiners = new Set<string>();
  const players: PlayPlayer[] = prev.players.map((p) => {
    const seq = p.id ? playerActionSequence(prev, p.id).filter((a) => a.type === "move" || a.type === "dribble" || a.type === "screen" || a.type === "rotate") : [];
    const sourced = seq[seq.length - 1];
    if (sourced?.type === "rotate" && p.id && joinsLine(prev, p.id, sourced)) joiners.add(p.id);
    if (sourced && p.line && p.line > 1) {
      stayingLines.push({ ...p, id: lineStayId(p.id), handoff: false });
      const { line: _l, lineDir: _d, ...solo } = p;
      return { ...solo, x: sourced.x2, y: sourced.y2, handoff: false };
    }
    const base = sourced ? { ...p, x: sourced.x2, y: sourced.y2 } : { ...p };
    return { ...base, handoff: false };
  });
  players.push(...stayingLines);

  // Ball possession carries forward: a shot ends possession outright
  // (nobody's holding a ball that just went up), otherwise an explicit
  // handoff marker wins, then whoever a pass targeted, then a continuing
  // dribbler, then whoever already held it.
  let ballHolderId: string | null = prev.ballHolderId ?? null;
  // With extra balls (drills), each ball belongs to the player holding it —
  // or, if it was dropped loose, the player it sits right next to — and what
  // that player does moves THAT ball, not the main one. The main ball only
  // follows its own holder's actions (or, if it has none, anyone not holding
  // another ball). Without extra balls, every action counts, as always.
  const extraOwner = (b: ExtraBall) => b.holderId ?? nearestPlayerId(prev, b);
  const mainHolder = prev.extraBalls?.length ? (prev.ballHolderId ?? (prev.ball ? nearestPlayerId(prev, prev.ball) : null)) : prev.ballHolderId ?? null;
  const extraHolders = new Set((prev.extraBalls ?? []).map(extraOwner).filter(Boolean) as string[]);
  const mainActions = extraHolders.size
    ? prev.actions.filter((a) => !a.sourcePlayerId || !extraHolders.has(a.sourcePlayerId) || a.sourcePlayerId === mainHolder)
    : prev.actions;
  if (extraHolders.size && mainHolder) ballHolderId = mainHolder;

  // Drills with more than one ball: a player holding several gives them out
  // in the order their passes / handoffs / shots were drawn — the first one
  // takes the first ball they hold (the main ball, if they have it), the
  // next takes the next. So one line with two balls can feed two people in
  // the same step. A ball nobody's action takes stays with its holder.
  const hasExtras = !!prev.extraBalls?.length;
  const givenBy = new Map<string, PlayAction>(); // "main" or an extra ball's id -> the action that sends it
  if (hasExtras) {
    const held = new Map<string, string[]>();
    if (mainHolder) held.set(mainHolder, ["main"]);
    for (const b of prev.extraBalls ?? []) {
      const o = extraOwner(b);
      if (o) held.set(o, [...(held.get(o) ?? []), b.id]);
    }
    for (const [pid, balls] of held) {
      const gives = playerActionSequence(prev, pid).filter((a) =>
        a.type === "shot" || a.type === "lob" || ((a.type === "pass" || (a.type === "dho" && !a.keep)) && !!a.targetPlayerId));
      balls.forEach((k, i) => { if (gives[i]) givenBy.set(k, gives[i]); });
    }
  }
  const mainGive = hasExtras && mainHolder ? givenBy.get("main") : undefined;
  const tookShot = hasExtras && mainHolder
    ? mainGive?.type === "shot" || mainGive?.type === "lob"
    : mainActions.some((a) => a.type === "shot" || a.type === "lob");
  if (hasExtras && mainHolder && !tookShot) {
    // The main ball goes where its own pass sends it, or stays put.
    ballHolderId = mainGive?.targetPlayerId ?? mainHolder;
  } else if (tookShot) {
    ballHolderId = null;
  } else {
    const handoffPlayer = prev.players.find((p) => p.handoff);
    if (handoffPlayer?.id) {
      ballHolderId = handoffPlayer.id;
    } else {
      // A handoff action gives the ball to its receiver, the same as a pass.
      // (A keep never gives it up: the giver still has it.)
      const passTarget = [...mainActions].reverse().find((a) => (a.type === "pass" || (a.type === "dho" && !a.keep)) && a.targetPlayerId);
      if (passTarget?.targetPlayerId) {
        ballHolderId = passTarget.targetPlayerId;
      } else {
        const dribbler = [...mainActions].reverse().find((a) => a.type === "dribble" && a.sourcePlayerId);
        if (dribbler?.sourcePlayerId) ballHolderId = dribbler.sourcePlayerId;
      }
    }
  }

  let ball = prev.ball ? { ...prev.ball } : null;
  if (tookShot) {
    const shotAction = mainGive ?? [...mainActions].reverse().find((a) => a.type === "shot" || a.type === "lob");
    if (shotAction) ball = { x: shotAction.x2, y: shotAction.y2 };
  } else if (ballHolderId) {
    const holder = players.find((p) => p.id === ballHolderId);
    if (holder) ball = { x: holder.x, y: holder.y };
  }

  // A defender only ever gets Cut or Loop (both stored as "move" — there's
  // no separate action type for it), so carrying their position forward is
  // the same idea as a player's, just without any of the ball/handoff
  // bookkeeping that never applies to them.
  const defenders = prev.defenders.map((d) => {
    const seq = d.id ? playerActionSequence(prev, d.id).filter((a) => a.type === "move") : [];
    const sourced = seq[seq.length - 1];
    return sourced ? { ...d, x: sourced.x2, y: sourced.y2 } : { ...d };
  });

  const next: PlayFrame = { players, defenders, ball, ballHolderId, actions: [] };

  // Drill extras carry forward: cones and coach spots stay put, and each
  // extra ball follows its holder (or their pass / handoff / shot).
  if (prev.cones?.length) next.cones = prev.cones.map((c) => ({ ...c }));
  if (prev.coachMarkers?.length) next.coachMarkers = prev.coachMarkers.map((c) => ({ ...c }));
  if (prev.extraBalls?.length) {
    next.extraBalls = prev.extraBalls.map((b) => {
      let holder = extraOwner(b);
      let at = { x: b.x, y: b.y };
      if (holder) {
        const give = givenBy.get(b.id);
        if (give && (give.type === "shot" || give.type === "lob")) { holder = null; at = { x: give.x2, y: give.y2 }; }
        else if (give?.targetPlayerId) holder = give.targetPlayerId;
      }
      const h = holder ? players.find((p) => p.id === holder) : undefined;
      if (holder && !h) holder = null;
      return { id: b.id, x: h ? h.x : at.x, y: h ? h.y : at.y, holderId: holder };
    });
  }
  // A player who rotated into a line is part of that line now — unless
  // they're still holding a ball, in which case they just stand there.
  if (joiners.size) {
    const holding = new Set([next.ballHolderId, ...(next.extraBalls ?? []).map((b) => b.holderId)].filter(Boolean) as string[]);
    next.players = next.players.filter((p) => !p.id || !joiners.has(p.id) || holding.has(p.id));
  }
  return next;
}

/**
 * Positions and possession only, as a comparable string. Used to decide
 * whether an edit to a step actually changed anything the NEXT step is
 * built from — moving a text label or recolouring a zone shouldn't
 * suggest re-stepping the rest of the play.
 */
export function carryForwardSignature(frame: PlayFrame): string {
  const derived = deriveNextFrame(frame);
  return JSON.stringify({
    p: derived.players.map((p) => [p.id ?? "", Math.round(p.x * 100), Math.round(p.y * 100)]),
    d: derived.defenders.map((d) => [d.id ?? "", Math.round(d.x * 100), Math.round(d.y * 100)]),
    b: derived.ball ? [Math.round(derived.ball.x * 100), Math.round(derived.ball.y * 100)] : null,
    h: derived.ballHolderId ?? null,
    ...(derived.extraBalls?.length ? { e: derived.extraBalls.map((b) => [b.id, b.holderId ?? "", Math.round(b.x * 100), Math.round(b.y * 100)]) } : {}),
    // Drills: cones and typed letters carry into later steps too.
    ...(frame.cones?.length ? { c: frame.cones.map((c) => [Math.round(c.x * 100), Math.round(c.y * 100)]) } : {}),
    ...(frame.players.some((p) => p.letter) ? { l: frame.players.map((p) => [p.id ?? "", p.letter ?? ""]) } : {}),
  });
}

/**
 * Re-anchors one already-drawn step against the positions its previous
 * step now implies.
 *
 * Positions come from `derived`; everything the user drew on `frame`
 * stays. Where a player moved, the START of their first action moves with
 * them and its END does not — a cut drawn to the rim still goes to the
 * rim, just from a slightly different spot. Only the first action in a
 * chain re-anchors: a roll drawn after a screen starts where that screen
 * ended, which hasn't moved.
 *
 * Entities are matched by id, so anyone added or removed on this step is
 * left exactly as they are.
 */
function reanchorFrame(frame: PlayFrame, derived: PlayFrame, gone: Set<string> = new Set()): PlayFrame {
  const deltas = new Map<string, { dx: number; dy: number }>();

  const derivedPlayers = new Map(derived.players.filter((p) => p.id).map((p) => [p.id as string, p]));
  // A line left behind by an earlier step's cut that no longer happens goes away.
  const kept = frame.players.filter((p) => !(p.id?.endsWith(LINE_STAY) && !derivedPlayers.has(p.id)) && !(p.id && gone.has(p.id)));
  const players = kept.map((p) => {
    const to = p.id ? derivedPlayers.get(p.id) : undefined;
    if (!to) return p; // added on this step — leave it alone
    const dx = to.x - p.x, dy = to.y - p.y;
    if (dx || dy) deltas.set(p.id as string, { dx, dy });
    // Keep this step's own handoff marker: it belongs to this beat, not
    // to the carry-forward. Whether they're the front of a line follows the
    // earlier step (a cut from a line leaves them on their own).
    const lineFields = (p.line ?? 0) > 1 || (to.line ?? 0) > 1 ? { line: to.line, lineDir: to.lineDir } : {};
    return { ...p, x: to.x, y: to.y, ...lineFields };
  });
  // A line an earlier step's cut now leaves behind joins this step too.
  const have = new Set(players.map((p) => p.id));
  for (const d of derived.players) if (d.id?.endsWith(LINE_STAY) && !have.has(d.id)) players.push({ ...d });

  const derivedDefenders = new Map(derived.defenders.filter((d) => d.id).map((d) => [d.id as string, d]));
  const defenders = frame.defenders.map((d) => {
    const to = d.id ? derivedDefenders.get(d.id) : undefined;
    if (!to) return d;
    const dx = to.x - d.x, dy = to.y - d.y;
    if (dx || dy) deltas.set(d.id as string, { dx, dy });
    return { ...d, x: to.x, y: to.y };
  });

  // Which action is first for each mover — only that one re-anchors.
  const firstActionOf = new Map<string, PlayAction>();
  for (const id of deltas.keys()) {
    const seq = playerActionSequence(frame, id);
    if (seq.length) firstActionOf.set(id, seq[0]);
  }

  const actions = frame.actions.map((a) => {
    const id = a.sourcePlayerId;
    if (!id) return a;
    const delta = deltas.get(id);
    if (!delta || firstActionOf.get(id) !== a) return a;
    const { dx, dy } = delta;
    const moved: PlayAction = { ...a, x1: a.x1 + dx, y1: a.y1 + dy };
    // Bend points sit along the line, so they follow the moving end
    // proportionally — otherwise a curve that kept its old bow would
    // read as a different shape.
    if (a.curve2 && a.curve) {
      moved.curve = { x: a.curve.x + dx * (2 / 3), y: a.curve.y + dy * (2 / 3) };
      moved.curve2 = { x: a.curve2.x + dx * (1 / 3), y: a.curve2.y + dy * (1 / 3) };
    } else if (a.curve) {
      moved.curve = { x: a.curve.x + dx / 2, y: a.curve.y + dy / 2 };
    }
    return moved;
  });

  // Extra balls the earlier step carries in take their new holder and spot;
  // any added on this step stay as they are.
  const derivedExtras = new Map((derived.extraBalls ?? []).map((b) => [b.id, b]));
  const extraBalls = frame.extraBalls?.map((b) => derivedExtras.get(b.id) ?? b);

  return { ...frame, players, defenders, actions, ball: derived.ball, ballHolderId: derived.ballHolderId, ...(extraBalls ? { extraBalls } : {}) };
}

/**
 * Re-applies the carry-forward rules from `index` onwards, so an edit to
 * an earlier step flows through the ones built from it instead of leaving
 * them stranded at positions that no longer follow.
 *
 * Each later step keeps everything drawn on it — the frames array comes
 * back the same length, with the same actions, labels and zones. Only
 * positions and possession are recomputed, and action starts follow the
 * players they belong to.
 */
export function restepFrom(frames: PlayFrame[], index: number, before?: PlayFrame): PlayFrame[] {
  if (index < 0 || index >= frames.length - 1) return frames;
  const out = frames.slice();
  // What the edit to step `index` added, deleted or changed (when we know
  // what it looked like before): those follow into every later step too.
  const edits = before ? stepEdits(before, frames[index]) : null;
  for (let i = index; i < out.length - 1; i++) {
    const derived = deriveNextFrame(out[i]);
    // Players the earlier step no longer carries forward (they rotated into a line) leave the later one too.
    const ids = new Set(derived.players.map((p) => p.id));
    const gone = new Set(out[i].players.map((p) => p.id).filter((id): id is string => !!id && !ids.has(id)));
    let next = reanchorFrame(out[i + 1], derived, gone);
    if (edits) next = applyStepEdits(next, derived, edits);
    out[i + 1] = next;
  }
  return out;
}

/**
 * The difference one edit made to a step that later steps should share:
 * players / coaches / lines and extra balls added or deleted, typed letters
 * changed, cones added, deleted or moved. Anything added or deleted only on
 * a later step isn't in here, so it stays as the coach left it there.
 */
interface StepEdits {
  addedPlayers: Set<string>;
  removedPlayers: Set<string>;
  letters: Map<string, string | undefined>;
  addedBalls: Set<string>;
  removedBalls: Set<string>;
  conesAdded: PlayPoint[];
  conesRemoved: PlayPoint[];
  conesMoved: { from: PlayPoint; to: PlayPoint }[];
}
const samePoint = (a: PlayPoint, b: PlayPoint) => Math.round(a.x) === Math.round(b.x) && Math.round(a.y) === Math.round(b.y);
function stepEdits(before: PlayFrame, after: PlayFrame): StepEdits {
  const was = deriveNextFrame(before), now = deriveNextFrame(after);
  const wasIds = new Set(was.players.map((p) => p.id).filter(Boolean) as string[]);
  const nowIds = new Set(now.players.map((p) => p.id).filter(Boolean) as string[]);
  const letters = new Map<string, string | undefined>();
  const beforeById = new Map(before.players.filter((p) => p.id).map((p) => [p.id as string, p]));
  for (const p of after.players) {
    const b = p.id ? beforeById.get(p.id) : undefined;
    if (b && (b.letter ?? "") !== (p.letter ?? "")) letters.set(p.id as string, p.letter);
  }
  const wasBalls = new Set((before.extraBalls ?? []).map((b) => b.id));
  const nowBalls = new Set((after.extraBalls ?? []).map((b) => b.id));
  // Cones have no ids: same count and one spot changed is a move; otherwise
  // whatever's new was added and whatever's gone was deleted.
  const bc = before.cones ?? [], ac = after.cones ?? [];
  const conesMoved: { from: PlayPoint; to: PlayPoint }[] = [];
  let conesAdded: PlayPoint[] = [], conesRemoved: PlayPoint[] = [];
  if (bc.length === ac.length) {
    bc.forEach((c, i) => { if (!samePoint(c, ac[i])) conesMoved.push({ from: c, to: ac[i] }); });
  } else {
    conesAdded = ac.filter((c) => !bc.some((b) => samePoint(b, c)));
    conesRemoved = bc.filter((b) => !ac.some((c) => samePoint(b, c)));
  }
  return {
    addedPlayers: new Set([...nowIds].filter((id) => !wasIds.has(id))),
    removedPlayers: new Set([...wasIds].filter((id) => !nowIds.has(id))),
    letters,
    addedBalls: new Set([...nowBalls].filter((id) => !wasBalls.has(id))),
    removedBalls: new Set([...wasBalls].filter((id) => !nowBalls.has(id))),
    conesAdded, conesRemoved, conesMoved,
  };
}
function applyStepEdits(frame: PlayFrame, derived: PlayFrame, e: StepEdits): PlayFrame {
  const base = (id: string | undefined) => (id ? id.split(LINE_STAY)[0] : "");
  let players = frame.players.filter((p) => !(p.id && e.removedPlayers.has(p.id)));
  const have = new Set(players.map((p) => p.id));
  for (const d of derived.players) if (d.id && e.addedPlayers.has(d.id) && !have.has(d.id)) players.push({ ...d });
  if (e.letters.size) players = players.map((p) => e.letters.has(base(p.id)) ? { ...p, letter: e.letters.get(base(p.id)) } : p);

  let extraBalls = frame.extraBalls?.filter((b) => !e.removedBalls.has(b.id));
  const haveBalls = new Set((extraBalls ?? []).map((b) => b.id));
  for (const b of derived.extraBalls ?? []) if (e.addedBalls.has(b.id) && !haveBalls.has(b.id)) extraBalls = [...(extraBalls ?? []), { ...b }];

  let cones = frame.cones;
  if (e.conesMoved.length || e.conesAdded.length || e.conesRemoved.length) {
    cones = (cones ?? []).filter((c) => !e.conesRemoved.some((r) => samePoint(r, c)))
      .map((c) => e.conesMoved.find((m) => samePoint(m.from, c))?.to ?? c);
    for (const a of e.conesAdded) if (!cones.some((c) => samePoint(c, a))) cones = [...cones, { ...a }];
  }
  return { ...frame, players, ...(extraBalls ? { extraBalls } : {}), ...(cones ? { cones } : {}) };
}

/** How many steps after `index` restepFrom would actually change. Drives the prompt's wording, and hides it entirely when the answer is none. */
export function restepAffectedCount(frames: PlayFrame[], index: number, before?: PlayFrame): number {
  const after = restepFrom(frames, index, before);
  let n = 0;
  for (let i = index + 1; i < frames.length; i++) {
    if (JSON.stringify(frames[i]) !== JSON.stringify(after[i])) n++;
  }
  return n;
}

/**
 * Splits a sequence of chained actions (either one player's own moves, or
 * a cross-player ball chain) into time slices proportional to how far
 * each action actually travels, not an equal share per action. Two cuts
 * chained together where one covers twice the distance of the other get
 * a slice twice as wide, so both appear to move at roughly the same
 * speed instead of the longer one looking sped up to fit the same slot
 * a short one gets. Each slice reserves its last 30% as a hold (see
 * localActionProgress) — that split stays a fixed fraction of whatever
 * width the slice actually ends up with.
 */
/** How far an action actually travels, for time-slice proportioning. A plain action's straight-line distance works fine, but a Loop (curve2 set) often starts and ends at nearly the same spot -- its real straight-line distance is close to zero, which would starve it of time in a chained sequence even though it's a big loop. Approximating the path through both bend points instead gives it a fair share. */
function actionTravelDistance(a: PlayAction): number {
  if (a.curve2 && a.curve) {
    const d1 = Math.hypot(a.curve.x - a.x1, a.curve.y - a.y1);
    const d2 = Math.hypot(a.curve2.x - a.curve.x, a.curve2.y - a.curve.y);
    const d3 = Math.hypot(a.x2 - a.curve2.x, a.y2 - a.curve2.y);
    return d1 + d2 + d3 || 0.001;
  }
  return Math.hypot(a.x2 - a.x1, a.y2 - a.y1) || 0.001;
}

function actionSliceBounds(seq: PlayAction[]): { moveStart: number; moveEnd: number }[] {
  const MOVE_FRACTION = 0.7;
  const distances = seq.map(actionTravelDistance); // never truly 0, so a no-op action still gets a sliver of time rather than breaking the split
  const total = distances.reduce((s, d) => s + d, 0);
  let cursor = 0;
  return distances.map((d, i) => {
    const sliceSize = d / total;
    const sliceStart = cursor;
    cursor += sliceSize;
    // A ghost runs straight on into its slip: no pause between them.
    const flowsOn = seq[i].type === "screen" && seq[i].ghost && i < seq.length - 1;
    return { moveStart: sliceStart, moveEnd: sliceStart + sliceSize * (flowsOn ? 1 : MOVE_FRACTION) };
  });
}

/** Which action in a chain is "active" at a given moment, using the same
 * distance-proportional boundaries as localActionProgress — needed by the
 * 3D viewer to pick a single position for a player mesh, since (unlike 2D,
 * which renders every action independently) there's only one mesh to move.
 */
export function activeSequenceIndex(t: number, seq: PlayAction[], frame?: PlayFrame): number {
  if (seq.length === 0) return -1;
  // Pass the frame so screen-wait timing (see stepTiming) is honoured;
  // without it this falls back to the plain whole-step split.
  const bounds = frame
    ? (holdPlan(frame) ? seq.map((a) => actionBounds(a, frame)) : boundsForSequence(frame, seq))
    : actionSliceBounds(seq);
  for (let i = seq.length - 1; i >= 0; i--) {
    if (t >= bounds[i].moveStart) return i;
  }
  return 0;
}

/**
 * Given the whole beat's overall progress (0-1), returns this action's own
 * local progress (0-1) within its slice of that timeline — e.g. a screen
 * (index 0 of 2) plays across the first part of the beat, a roll (index 1
 * of 2) across the second part. Before its slice starts, local progress is
 * 0 (sits at its own start); after its slice's movement portion ends, it's
 * 1 (sits at its own end) and stays there — so a player visibly finishes
 * each action and holds there for a moment before the next one in their
 * sequence begins, rather than the whole sequence blending into one
 * continuous motion (a screener should visibly set the pick and hold,
 * not blur straight into rolling). Slice widths are proportional to each
 * action's own travel distance (see actionSliceBounds), not an equal split
 * by count, so a short hop and a long hop chained together both move at
 * roughly the same speed instead of the longer one looking sped up.
 *
 * Passes and lobs are the one case that isn't about a single player's own
 * sequence -- a pass chain hops across DIFFERENT players (whoever receives
 * one pass is whoever throws the next), so those are timed against
 * ballChainSequence instead, which finds that chain regardless of which
 * player owns which hop.
 */
export function localActionProgress(globalT: number, action: PlayAction, frame: PlayFrame): number {
  const b = actionBounds(action, frame);
  return progressIn(globalT, b.moveStart, b.moveEnd);
}

/** When an action moves within the step (0-1), before any Hold. */
function baseActionBounds(action: PlayAction, frame: PlayFrame): SliceBounds {
  if (action.type === "pass" || action.type === "lob") {
    const chain = ballChainSequence(frame, action);
    if (chain.length > 1) return boundsForSequence(frame, chain)[chain.indexOf(action)];
  }
  const timed = stepTiming(frame)?.bounds.get(action);
  if (timed) return timed;
  if (!action.sourcePlayerId) return { moveStart: 0, moveEnd: 1 };
  const seq = playerActionSequence(frame, action.sourcePlayerId);
  if (seq.length <= 1) return { moveStart: 0, moveEnd: 1 };
  return actionSliceBounds(seq)[seq.indexOf(action)];
}

/** When an action moves within the step (0-1), Holds included. */
function actionBounds(action: PlayAction, frame: PlayFrame): SliceBounds {
  // Drills: rotations happen after the rep. Everything else plays in the
  // first part of the step exactly as it would on its own, then the
  // rotations all go together at the end.
  if (frame.actions.some((a) => a.type === "rotate")) {
    if (action.type === "rotate") return { moveStart: ROTATE_START, moveEnd: 1 };
    const rest: PlayFrame = { ...frame, actions: frame.actions.filter((a) => a.type !== "rotate") };
    const b = actionBoundsCore(action, rest);
    return { moveStart: b.moveStart * ROTATE_START, moveEnd: b.moveEnd * ROTATE_START };
  }
  return actionBoundsCore(action, frame);
}
const ROTATE_START = 0.6;
function actionBoundsCore(action: PlayAction, frame: PlayFrame): SliceBounds {
  return holdPlan(frame)?.bounds.get(action) ?? baseActionBounds(action, frame);
}

// ── Hold ("wait before going") ───────────────────────────────────
// A held line starts later by its hold (a fraction of the step as it was).
// The wait carries to the rest of that player's lines, to a pass thrown to
// them, and to anyone running off their screen. The step is stretched by
// whatever it takes for the last of those to finish, so nothing has to
// move faster to fit.
interface HoldPlan { bounds: Map<PlayAction, SliceBounds>; stretch: number }
const holdCache = new WeakMap<PlayFrame, HoldPlan | null>();

function holdPlan(frame: PlayFrame): HoldPlan | null {
  if (holdCache.has(frame)) return holdCache.get(frame)!;
  const result = computeHoldPlan(frame);
  holdCache.set(frame, result);
  return result;
}

function computeHoldPlan(frame: PlayFrame): HoldPlan | null {
  if (!frame.actions.some((a) => (a.hold ?? 0) > 0)) return null;
  const base = new Map<PlayAction, SliceBounds>(frame.actions.map((a) => [a, baseActionBounds(a, frame)]));
  const delay = new Map<PlayAction, number>(frame.actions.map((a) => [a, 0]));
  const bump = (a: PlayAction, d: number) => delay.set(a, Math.max(delay.get(a) ?? 0, d));
  const bumpChainFrom = (a: PlayAction, d: number) => {
    if (!a.sourcePlayerId) { bump(a, d); return; }
    const seq = playerActionSequence(frame, a.sourcePlayerId);
    seq.slice(Math.max(0, seq.indexOf(a))).forEach((x) => bump(x, d));
  };
  // Each player's own lines: holds add up along the chain.
  const sources = Array.from(new Set(frame.actions.map((a) => a.sourcePlayerId).filter((id): id is string => !!id)));
  const heldAt = new Map<PlayAction, number>();
  for (const id of sources) {
    let run = 0;
    for (const a of playerActionSequence(frame, id)) {
      run += a.hold ?? 0;
      bump(a, run);
      if (a.hold) heldAt.set(a, run);
    }
  }
  for (const a of frame.actions) if (!a.sourcePlayerId && a.hold) { bump(a, a.hold); heldAt.set(a, a.hold); }
  // Who waits with them.
  for (const [h, d] of heldAt) {
    const hb = base.get(h)!;
    for (const o of frame.actions) {
      if (o === h || (o.sourcePlayerId && o.sourcePlayerId === h.sourcePlayerId)) continue;
      const ob = base.get(o)!;
      if (ob.moveStart < hb.moveStart - 0.01) continue;           // already going before the held line
      const passToThem = (o.type === "pass" || o.type === "lob") && !!h.sourcePlayerId && o.targetPlayerId === h.sourcePlayerId;
      const offTheirScreen = h.type === "screen" && !h.ghost && (o.type === "move" || o.type === "dribble")
        && closestApproach(o, { x: h.x2, y: h.y2 }).dist <= SCREEN_USE_RADIUS;
      if (passToThem || offTheirScreen) bumpChainFrom(o, d);
    }
  }
  let stretch = 1;
  for (const a of frame.actions) stretch = Math.max(stretch, base.get(a)!.moveEnd + (delay.get(a) ?? 0));
  const bounds = new Map<PlayAction, SliceBounds>();
  for (const a of frame.actions) {
    const b = base.get(a)!, d = delay.get(a) ?? 0;
    bounds.set(a, { moveStart: (b.moveStart + d) / stretch, moveEnd: (b.moveEnd + d) / stretch });
  }
  return { bounds, stretch };
}

/**
 * How far along its path a moving player is, given the action's time
 * progress (localActionProgress). Every move is steady-speed except:
 *   - a ghost screen eases off as it arrives (selling the screen);
 *   - the move straight after a ghost bursts out: accelerates, then
 *     covers the rest quicker than a normal cut, finishing early.
 */
const GHOST_SLOW = 0.35;

export function pathProgress(localT: number, action: PlayAction, frame: PlayFrame): number {
  const u = Math.max(0, Math.min(1, localT));
  // Ghost: fast, slow, fast. The run in eases off to about a third of its
  // speed at the mark (never stopping), and the slip picks up from that
  // speed and accelerates away, finishing early.
  if (action.type === "screen" && action.ghost) return (2 - GHOST_SLOW) * u + (GHOST_SLOW - 1) * u * u;
  // A seal gets there by three-quarters of the way through and sits, so
  // they're sealed before an entry pass lands.
  if (action.type === "move" && action.seal) { const v = Math.min(1, u / 0.75); return 1 - (1 - v) * (1 - v); }
  // Keep: into the spot fast-then-slow, out of it slow-then-fast; from
  // standing the drive waits a beat for the rip, then accelerates.
  const kr = keepRoles(frame);
  if (kr) {
    const lastOf = (xs: PlayAction[]) => xs[xs.length - 1];
    if ((kr.live && action === lastOf(kr.giverPre)) || action === lastOf(kr.recvPre)) return (2 - GHOST_SLOW) * u + (GHOST_SLOW - 1) * u * u;
    if (action === kr.recvPost[0] || (kr.live && action === kr.giverPost[0])) return GHOST_SLOW * u + (1 - GHOST_SLOW) * u * u;
    if (!kr.live && action === kr.giverPost[0]) { const v = Math.max(0, (u - 0.15) / 0.85); return v * v; }
    if (kr.recvPass && action === kr.recvPass.a) {
      // Fast to slow as he reaches the giver, slow to fast after.
      const meet = kr.live ? KEEP_MEET_LIVE : KEEP_MEET_STAND, at = kr.recvPass.at;
      if (u <= meet) { const v = u / meet; return at * ((2 - GHOST_SLOW) * v + (GHOST_SLOW - 1) * v * v); }
      const v = (u - meet) / (1 - meet);
      return at + (1 - at) * (GHOST_SLOW * v + (1 - GHOST_SLOW) * v * v);
    }
  }
  if (action.sourcePlayerId && (action.type === "move" || action.type === "dribble")) {
    const seq = playerActionSequence(frame, action.sourcePlayerId);
    const i = seq.indexOf(action);
    const prev = i > 0 ? seq[i - 1] : null;
    if (prev && prev.type === "screen" && prev.ghost) {
      const v = Math.min(1, u / 0.8);            // done in 80% of its time: a burst
      return GHOST_SLOW * v + (1 - GHOST_SLOW) * v * v;
    }
  }
  return u;
}

function progressIn(t: number, start: number, end: number): number {
  if (t <= start) return 0;
  if (t >= end || end <= start) return 1;
  return (t - start) / (end - start);
}

// ── Screen-wait timing ───────────────────────────────────────────
// Every player's moves used to run on their own clock across the whole
// step, so a cutter drawn in the same step as the screen they use ran past
// the spot long before the screener got there. Now, in any step where
// someone's path runs close to a screen spot, the step plays in "waves":
// screens set first, then whoever uses them goes. Anyone not involved
// keeps the old whole-step timing. Steps with no screen users are
// untouched -- stepTiming returns null and every caller falls back to
// the original code path.
//
// Waves chain: a player who uses a screen and then sets one is in wave 1,
// so whoever uses THAT screen goes in wave 2 (screen-the-screener).
//
//   - A move/dribble uses a screen if its path passes within
//     SCREEN_USE_RADIUS of the screen's end spot. A screen action only
//     counts as using another screen if it doesn't also END beside it
//     (two screeners setting side by side are a double screen, not a
//     sequence).
//   - A pass or lob waits for its receiver's wave, so the ball doesn't
//     arrive before a delayed cutter does.
//   - A screener's moves after the screen (roll, pop) start once the first
//     player using it has gone past the spot, not before.

const SCREEN_USE_RADIUS = 50;
const MAX_WAVE = 3;

interface SliceBounds { moveStart: number; moveEnd: number }
interface StepTiming {
  /** Per-action bounds for every action in an involved player's chain. Players not involved are absent (old timing applies). */
  bounds: Map<PlayAction, SliceBounds>;
  wave: Map<PlayAction, number>;
  waves: number;
  maxPerWave: number;
  /** Where each wave starts in the step (0-1), length waves + 1. Waves with longer runs get more of the step. */
  waveStarts: number[];
  /** How long the step needs, in single-action units. */
  units: number;
}

/**
 * How far a player covers in one unit of playback time (canvas units; the
 * court is 600 wide). Anything longer gets proportionally more time, so a
 * wing-to-wing cut no longer has to cover the floor in the time a screener
 * takes to step up.
 */
const RUN_PER_UNIT = 260;
const isRun = (a: PlayAction) => a.type === "move" || a.type === "dribble" || a.type === "screen";
const runUnits = (actions: PlayAction[]) => actions.filter(isRun).reduce((s, a) => s + actionTravelDistance(a), 0) / RUN_PER_UNIT;

const timingCache = new WeakMap<PlayFrame, StepTiming | null>();

function pointOnAction(a: PlayAction, u: number): PlayPoint {
  const mt = 1 - u;
  if (a.curve2 && a.curve) {
    return {
      x: mt * mt * mt * a.x1 + 3 * mt * mt * u * a.curve.x + 3 * mt * u * u * a.curve2.x + u * u * u * a.x2,
      y: mt * mt * mt * a.y1 + 3 * mt * mt * u * a.curve.y + 3 * mt * u * u * a.curve2.y + u * u * u * a.y2,
    };
  }
  if (a.curve) {
    return {
      x: mt * mt * a.x1 + 2 * mt * u * a.curve.x + u * u * a.x2,
      y: mt * mt * a.y1 + 2 * mt * u * a.curve.y + u * u * a.y2,
    };
  }
  return { x: a.x1 + (a.x2 - a.x1) * u, y: a.y1 + (a.y2 - a.y1) * u };
}

/** Closest approach of an action's path to a point: distance, and how far along the path (0-1) it happens. */
function closestApproach(a: PlayAction, pt: PlayPoint): { dist: number; at: number } {
  const SAMPLES = 32;
  let best = { dist: Infinity, at: 0 };
  for (let i = 0; i <= SAMPLES; i++) {
    const u = i / SAMPLES;
    const p = pointOnAction(a, u);
    const d = Math.hypot(p.x - pt.x, p.y - pt.y);
    if (d < best.dist) best = { dist: d, at: u };
  }
  return best;
}

function sliceWindow(group: PlayAction[], start: number, end: number, out: Map<PlayAction, SliceBounds>) {
  if (group.length === 0) return;
  if (group.length === 1) {
    // A lone action travels its whole window, same as a lone action
    // travels the whole step today.
    out.set(group[0], { moveStart: start, moveEnd: end });
    return;
  }
  const rel = actionSliceBounds(group);
  const len = end - start;
  group.forEach((a, i) => out.set(a, { moveStart: start + rel[i].moveStart * len, moveEnd: start + rel[i].moveEnd * len }));
}

/** Splits a sequence into runs of the same wave (waves never decrease along a sequence). */
function groupByWave(seq: PlayAction[], wave: Map<PlayAction, number>): { w: number; actions: PlayAction[] }[] {
  const groups: { w: number; actions: PlayAction[] }[] = [];
  for (const a of seq) {
    const w = wave.get(a) ?? 0;
    const last = groups[groups.length - 1];
    if (last && last.w === w) last.actions.push(a); else groups.push({ w, actions: [a] });
  }
  return groups;
}

function stepTiming(frame: PlayFrame): StepTiming | null {
  if (timingCache.has(frame)) return timingCache.get(frame)!;
  const result = computeStepTiming(frame);
  timingCache.set(frame, result);
  return result;
}

// ── Handoff timing ───────────────────────────────────────────
// A dribble handoff plays the way it does on the floor:
//   1. the giver dribbles to the spot and STOPS (the receiver waits);
//   2. then the receiver starts their cut toward the giver;
//   3. the exchange happens as the receiver arrives -- they take it on the
//      move, the ball going hand to hand over the last moment of the cut;
//   4. the receiver carries straight on into whatever's drawn next (a
//      drive), with no pause; the giver's own next move (a roll) follows
//      the exchange.
// Everyone else keeps the normal whole-step timing. (A step that also
// has screens keeps the screen timing; the handoff then isn't synced.)
const HANDOFF_SPOT_RADIUS = 60;

function computeHandoffTiming(frame: PlayFrame): StepTiming | null {
  const dho = frame.actions.find((a) => a.type === "dho" && !a.keep && a.sourcePlayerId && a.targetPlayerId);
  if (!dho) return computeKeepTiming(frame);
  const giverSeq = playerActionSequence(frame, dho.sourcePlayerId!);
  const recvSeq = playerActionSequence(frame, dho.targetPlayerId!);
  const at = giverSeq.indexOf(dho);
  const giverPre = giverSeq.slice(0, at), giverPost = giverSeq.slice(at + 1);
  // The receiver "arrives" with the last move that ends near the handoff spot.
  let k = -1;
  recvSeq.forEach((a, i) => {
    if ((a.type === "move" || a.type === "dribble" || a.type === "screen") && Math.hypot(a.x2 - dho.x1, a.y2 - dho.y1) <= HANDOFF_SPOT_RADIUS) k = i;
  });
  const recvPre = recvSeq.slice(0, k + 1), recvPost = recvSeq.slice(k + 1);

  // Where each part sits in the step.
  const giverDone = giverPre.length ? 0.4 : 0;           // giver reaches the spot and stops
  const arrive = recvPre.length ? giverDone + 0.3 : giverDone + 0.08;   // receiver gets there
  const exchangeStart = Math.max(giverDone, arrive - 0.08); // the ball moves over the last bit of the cut
  const exchangeEnd = arrive + 0.02;

  const bounds = new Map<PlayAction, SliceBounds>();
  const wave = new Map<PlayAction, number>();
  sliceWindow(giverPre, 0, giverDone, bounds);
  sliceWindow(recvPre, giverDone, arrive, bounds);
  bounds.set(dho, { moveStart: exchangeStart, moveEnd: exchangeEnd });
  // The receiver keeps moving: their next move starts the instant they arrive.
  sliceWindow(recvPost, arrive, 1, bounds);
  sliceWindow(giverPost, exchangeEnd, 1, bounds);
  [...giverPre].forEach((a) => wave.set(a, 0));
  [...recvPre].forEach((a) => wave.set(a, 0));
  wave.set(dho, 1);
  [...giverPost, ...recvPost].forEach((a) => wave.set(a, 2));
  // Long enough that each part plays at a normal pace: the dribble, then
  // the cut, then whatever follows.
  const units = (giverPre.length ? Math.max(1, giverPre.length) : 0)
    + (recvPre.length ? Math.max(1, recvPre.length) * 0.75 : 0.25)
    + Math.max(0.75, giverPost.length, recvPost.length);
  return { bounds, wave, waves: 1, maxPerWave: Math.max(1, units), waveStarts: [0, 1], units: Math.max(1, units) };
}

// ── Keep (fake handoff) timing ───────────────────────────────────
// Out of a live dribble the giver never stops: he slows into the spot as
// the receiver arrives, crosses it over away from him (the keep itself)
// and speeds off. From standing he holds it, shows it as the receiver
// slows by, then rips it and drives. Either way the receiver slows but
// keeps moving, and carries on into whatever's drawn next.
interface KeepRoles {
  keep: PlayAction; live: boolean; giverPre: PlayAction[]; giverPost: PlayAction[]; recvPre: PlayAction[]; recvPost: PlayAction[];
  /** A receiver whose one cut runs PAST the giver (not ending at him): that cut, and how far along it he's closest. */
  recvPass: { a: PlayAction; at: number } | null;
}
/** When the receiver reaches the giver: live keeps a touch later than standing ones. */
const KEEP_MEET_LIVE = 0.47, KEEP_MEET_STAND = 0.5;
const keepCache = new WeakMap<PlayFrame, KeepRoles | null>();

export function keepRoles(frame: PlayFrame): KeepRoles | null {
  if (keepCache.has(frame)) return keepCache.get(frame)!;
  let result: KeepRoles | null = null;
  const keep = frame.actions.find((a) => a.type === "dho" && a.keep && a.sourcePlayerId);
  if (keep) {
    const gSeq = playerActionSequence(frame, keep.sourcePlayerId!);
    const at = gSeq.indexOf(keep);
    const giverPre = gSeq.slice(0, at), giverPost = gSeq.slice(at + 1);
    const rSeq = keep.targetPlayerId ? playerActionSequence(frame, keep.targetPlayerId) : [];
    let k = -1;
    rSeq.forEach((a, i) => {
      if ((a.type === "move" || a.type === "dribble" || a.type === "screen") && Math.hypot(a.x2 - keep.x1, a.y2 - keep.y1) <= HANDOFF_SPOT_RADIUS) k = i;
    });
    // No cut ends at the giver? Then look for one running past him -- the
    // receiver slows as he goes by and speeds up to finish it.
    let recvPass: KeepRoles["recvPass"] = null;
    if (k < 0 && rSeq.length === 1) {
      let best = { d: HANDOFF_SPOT_RADIUS * 1.5, a: null as PlayAction | null, at: 0 };
      for (const a of rSeq) {
        if (a.type !== "move" && a.type !== "dribble") continue;
        const c = closestApproach(a, { x: keep.x1, y: keep.y1 });
        if (c.dist < best.d && c.at > 0.05 && c.at < 0.95) best = { d: c.dist, a, at: c.at };
      }
      if (best.a) recvPass = { a: best.a, at: best.at };
    }
    result = {
      keep, live: giverPre.some((a) => a.type === "dribble"),
      giverPre, giverPost, recvPre: rSeq.slice(0, k + 1), recvPost: recvPass ? [] : rSeq.slice(k + 1), recvPass,
    };
  }
  keepCache.set(frame, result);
  return result;
}

function computeKeepTiming(frame: PlayFrame): StepTiming | null {
  const r = keepRoles(frame);
  if (!r) return null;
  const bounds = new Map<PlayAction, SliceBounds>();
  const wave = new Map<PlayAction, number>();
  // Everything hangs off the moment the receiver gets to the giver.
  const meet = r.live ? KEEP_MEET_LIVE : KEEP_MEET_STAND;
  if (r.live) {
    sliceWindow(r.giverPre, 0, meet - 0.01, bounds);
    bounds.set(r.keep, { moveStart: meet - 0.07, moveEnd: meet + 0.05 });   // the crossover, as he goes by
    sliceWindow(r.giverPost, meet - 0.01, 1, bounds);
  } else {
    sliceWindow(r.giverPre, 0, 0.3, bounds);
    // Show it as he comes in and slows, pull it back as he's level...
    bounds.set(r.keep, { moveStart: meet - 0.16, moveEnd: meet + 0.03 });
    // ...then rip and drive while he speeds away.
    sliceWindow(r.giverPost, meet + 0.03, 1, bounds);
  }
  if (r.recvPass) {
    // One cut past him: its whole step, with the slow-down placed at the
    // giver (see pathProgress).
    bounds.set(r.recvPass.a, { moveStart: 0, moveEnd: 1 });
    wave.set(r.recvPass.a, 0);
  } else {
    sliceWindow(r.recvPre, 0, meet, bounds);
    sliceWindow(r.recvPost, meet, 1, bounds);
  }
  [r.keep, ...r.giverPre, ...r.giverPost, ...r.recvPre, ...r.recvPost].forEach((a) => wave.set(a, 0));
  const units = 1.1 * Math.max(1.5, runUnits(r.giverPre) + runUnits(r.giverPost), runUnits(r.recvPre) + runUnits(r.recvPost));
  return { bounds, wave, waves: 1, maxPerWave: 1, waveStarts: [0, 1], units };
}

function computeStepTiming(frame: PlayFrame): StepTiming | null {
  const screens = frame.actions.filter((a) => a.type === "screen" && a.sourcePlayerId);
  if (screens.length === 0) return computeHandoffTiming(frame);

  // Who uses which screen.
  const usesScreens = new Map<PlayAction, PlayAction[]>();
  const usersOf = new Map<PlayAction, { user: PlayAction; at: number }[]>();
  // First, which cutters/dribblers come off each screen. Two screens set
  // for the same player (a double ball screen, a stagger) go together:
  // a screener running past the other screener's spot isn't "using" it.
  const runnersOf = new Map<PlayAction, Set<string>>();
  for (const screen of screens) {
    const set = new Set<string>();
    for (const m of frame.actions) {
      if ((m.type !== "move" && m.type !== "dribble") || !m.sourcePlayerId || m.sourcePlayerId === screen.sourcePlayerId) continue;
      if (closestApproach(m, { x: screen.x2, y: screen.y2 }).dist <= SCREEN_USE_RADIUS) set.add(m.sourcePlayerId);
    }
    runnersOf.set(screen, set);
  }
  const shareARunner = (s1: PlayAction, s2: PlayAction) => {
    const a = runnersOf.get(s1), b = runnersOf.get(s2);
    if (!a || !b) return false;
    for (const id of a) if (b.has(id)) return true;
    return false;
  };
  for (const screen of screens) {
    const spot = { x: screen.x2, y: screen.y2 };
    for (const m of frame.actions) {
      if (m === screen || !m.sourcePlayerId || m.sourcePlayerId === screen.sourcePlayerId) continue;
      if (m.type !== "move" && m.type !== "dribble" && m.type !== "screen") continue;
      const near = closestApproach(m, spot);
      if (near.dist > SCREEN_USE_RADIUS) continue;
      if (m.type === "screen" && Math.hypot(m.x2 - spot.x, m.y2 - spot.y) <= SCREEN_USE_RADIUS) continue;
      // A ghost is part of the action, never waiting on it; and two
      // screens for the same player are set together.
      if (m.type === "screen" && (m.ghost || shareARunner(m, screen))) continue;
      usesScreens.set(m, [...(usesScreens.get(m) ?? []), screen]);
      usersOf.set(screen, [...(usersOf.get(screen) ?? []), { user: m, at: near.at }]);
    }
  }
  if (usesScreens.size === 0) return null;

  // Chains by player, in order.
  const sources = Array.from(new Set(frame.actions.map((a) => a.sourcePlayerId).filter((id): id is string => !!id)));
  const chains = new Map<string, PlayAction[]>(sources.map((id) => [id, playerActionSequence(frame, id)]));

  // Assign waves, iterating until stable (bounded, so a circular drawing
  // -- two players "using" each other's screens -- can't loop forever).
  const wave = new Map<PlayAction, number>();
  const afterScreen = new Map<PlayAction, PlayAction>();
  frame.actions.forEach((a) => wave.set(a, 0));
  for (let pass = 0; pass < 8; pass++) {
    let changed = false;
    for (const seq of chains.values()) {
      let running = 0;
      let pendingScreen: PlayAction | null = null;
      for (const a of seq) {
        let w = running;
        for (const s of usesScreens.get(a) ?? []) w = Math.max(w, (wave.get(s) ?? 0) + 1);
        if ((a.type === "pass" || a.type === "lob") && a.targetPlayerId) {
          for (const r of chains.get(a.targetPlayerId) ?? []) {
            if (r.type === "move" || r.type === "dribble" || r.type === "screen") w = Math.max(w, wave.get(r) ?? 0);
          }
        }
        w = Math.min(w, MAX_WAVE);
        if (wave.get(a) !== w) { wave.set(a, w); changed = true; }
        if (pendingScreen) { afterScreen.set(a, pendingScreen); pendingScreen = null; }
        running = w;
        if (a.type === "screen" && usersOf.has(a)) {
          running = Math.min(w + 1, MAX_WAVE);
          pendingScreen = a;
        }
      }
    }
    if (!changed) break;
  }

  // Keep every ball chain in order: a later hop never goes before an earlier one.
  for (const a of frame.actions) {
    if (a.type !== "pass" && a.type !== "lob") continue;
    const chain = ballChainSequence(frame, a);
    let run = 0;
    for (const c of chain) { run = Math.max(run, wave.get(c) ?? 0); wave.set(c, run); }
  }
  // ...and re-level each player's own chain after that, so their waves
  // still never go backwards.
  for (const seq of chains.values()) {
    let run = 0;
    for (const c of seq) { run = Math.max(run, wave.get(c) ?? 0); wave.set(c, run); }
  }

  const waves = Math.max(...Array.from(wave.values())) + 1;
  if (waves <= 1) return null;

  const involved = (seq: PlayAction[]) =>
    seq.some((a) => (wave.get(a) ?? 0) > 0 || (a.type === "screen" && usersOf.has(a)));

  // Each wave gets time for its longest run: a long cut gets a long wave.
  const weights = new Array(waves).fill(1);
  for (const seq of chains.values()) {
    if (!involved(seq)) continue;
    for (const g of groupByWave(seq, wave)) {
      if (g.w < waves) weights[g.w] = Math.max(weights[g.w], g.actions.length, runUnits(g.actions));
    }
  }
  const units = weights.reduce((a, b) => a + b, 0);
  const waveStarts = [0];
  for (const wgt of weights) waveStarts.push(waveStarts[waveStarts.length - 1] + wgt / units);
  waveStarts[waves] = 1;

  const bounds = new Map<PlayAction, SliceBounds>();
  let maxPerWave = 1;
  const layout = (release: Map<PlayAction, number>) => {
    for (const seq of chains.values()) {
      if (!involved(seq)) continue;
      for (const g of groupByWave(seq, wave)) {
        let start = waveStarts[g.w];
        const end = waveStarts[g.w + 1];
        const releaseAt = release.get(g.actions[0]);
        if (releaseAt !== undefined) start = Math.min(Math.max(start, releaseAt), end - 0.02);
        sliceWindow(g.actions, start, end, bounds);
        maxPerWave = Math.max(maxPerWave, g.actions.length);
      }
    }
  };

  // First pass: everyone at the start of their wave. Then work out when
  // each used screen's first user actually goes past the spot, and lay
  // out again so the screener's roll/pop waits for that moment.
  layout(new Map());
  const release = new Map<PlayAction, number>();
  for (const [a, screen] of afterScreen) {
    let first = Infinity;
    for (const { user, at } of usersOf.get(screen) ?? []) {
      const b = bounds.get(user);
      if (b) first = Math.min(first, b.moveStart + at * (b.moveEnd - b.moveStart));
    }
    // A ghost never sets, so the slip goes as the screen's user goes
    // rather than once they're past it.
    if (screen.ghost) continue;
    if (first !== Infinity) release.set(a, first + 0.03);
  }
  if (release.size > 0) layout(release);

  return { bounds, wave, waves, maxPerWave, waveStarts, units };
}

/**
 * Time slices for a sequence -- a player's own chain or a cross-player
 * ball chain -- honouring screen-wait timing when the step has any.
 */
function boundsForSequence(frame: PlayFrame, seq: PlayAction[]): SliceBounds[] {
  const timing = stepTiming(frame);
  if (!timing) return actionSliceBounds(seq);
  const isBallChain = seq.length > 1 && new Set(seq.map((a) => a.sourcePlayerId)).size > 1;
  if (isBallChain) {
    if (!seq.some((a) => (timing.wave.get(a) ?? 0) > 0)) return actionSliceBounds(seq);
    // Handoff timing isn't wave-sized; a multi-pass chain in a handoff step
    // keeps the plain split rather than landing outside the step.
    if (seq.some((a) => (timing.wave.get(a) ?? 0) >= timing.waves)) return actionSliceBounds(seq);
    const out = new Map<PlayAction, SliceBounds>();
    for (const g of groupByWave(seq, timing.wave)) sliceWindow(g.actions, timing.waveStarts[g.w], timing.waveStarts[g.w + 1], out);
    return seq.map((a) => out.get(a)!);
  }
  if (seq.every((a) => timing.bounds.has(a))) return seq.map((a) => timing.bounds.get(a)!);
  return actionSliceBounds(seq);
}

/**
 * How long a step should play, in single-action units (the 2D and 3D
 * players multiply this by their per-action time). A chained sequence
 * needs proportionally more time; a step split into screen waves needs
 * enough for each wave to play at normal speed.
 */
export function stepTimingUnits(frame: PlayFrame): number {
  const maxChainLen = Math.max(
    1,
    ...frame.players.map((p) => (p.id ? playerActionSequence(frame, p.id).length : 1)),
    ...frame.defenders.map((d) => (d.id ? playerActionSequence(frame, d.id).length : 1)),
    ...frame.actions.filter((a) => a.type === "pass" || a.type === "lob").map((a) => ballChainSequence(frame, a).length)
  );
  // A step with a long run plays long enough for it to look like a run.
  const longestRun = Math.max(
    0,
    ...frame.players.map((p) => (p.id ? runUnits(playerActionSequence(frame, p.id)) : 0)),
    ...frame.defenders.map((d) => (d.id ? runUnits(playerActionSequence(frame, d.id)) : 0)),
  );
  const timing = stepTiming(frame);
  const stretch = holdPlan(frame)?.stretch ?? 1;   // room for any waits
  if (!timing) return Math.max(maxChainLen, longestRun) * stretch;
  return Math.max(maxChainLen, timing.units) * stretch;
}

/** Splits a curve/line at u into two pieces (de Casteljau), keeping its shape. */
function splitPath(a: PlayAction, u: number): [Partial<PlayAction>, Partial<PlayAction>] {
  const L = (p: PlayPoint, q: PlayPoint, t: number) => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
  const P0 = { x: a.x1, y: a.y1 }, P3 = { x: a.x2, y: a.y2 };
  if (a.curve && a.curve2) {
    const P1 = a.curve, P2 = a.curve2;
    const A = L(P0, P1, u), B = L(P1, P2, u), C = L(P2, P3, u), D = L(A, B, u), E = L(B, C, u), R = L(D, E, u);
    return [{ x1: P0.x, y1: P0.y, curve: A, curve2: D, x2: R.x, y2: R.y }, { x1: R.x, y1: R.y, curve: E, curve2: C, x2: P3.x, y2: P3.y }];
  }
  if (a.curve) {
    const Q0 = L(P0, a.curve, u), Q1 = L(a.curve, P3, u), R = L(Q0, Q1, u);
    return [{ x1: P0.x, y1: P0.y, curve: Q0, x2: R.x, y2: R.y }, { x1: R.x, y1: R.y, curve: Q1, x2: P3.x, y2: P3.y }];
  }
  const R = L(P0, P3, u);
  return [{ x1: P0.x, y1: P0.y, x2: R.x, y2: R.y }, { x1: R.x, y1: R.y, x2: P3.x, y2: P3.y }];
}

/**
 * Ghost tool on an existing line. Clicking a Cut puts a ghost mark there:
 * the cut becomes a ghost run to the mark plus the slip on from it (same
 * path, same shape). Clicking an existing ghost mark takes it back off,
 * joining the two into one cut again. Returns the frame unchanged if the
 * click wasn't something it can mark.
 */
export function toggleGhostMark(frame: PlayFrame, index: number, x: number, y: number): PlayFrame {
  const a = frame.actions[index];
  if (!a) return frame;
  const si = a.sequenceIndex ?? 0;
  const shiftLater = (acts: PlayAction[], by: number) => acts.map((o) =>
    o.sourcePlayerId && o.sourcePlayerId === a.sourcePlayerId && (o.sequenceIndex ?? 0) > si ? { ...o, sequenceIndex: (o.sequenceIndex ?? 0) + by } : o);

  if (a.type === "screen" && a.ghost) {
    // Join back up with the slip, if it carries straight on from the mark.
    const seq = a.sourcePlayerId ? playerActionSequence(frame, a.sourcePlayerId) : [a];
    const next = seq[seq.indexOf(a) + 1];
    const joins = next && next.type === "move" && !next.seal && Math.hypot(next.x1 - a.x2, next.y1 - a.y2) < 3;
    if (!joins) {
      const { ghost: _g, ...rest } = a;
      return { ...frame, actions: frame.actions.map((o, i) => (i === index ? { ...rest, type: "move" } : o)) };
    }
    const straight = !a.curve && !next.curve &&
      Math.abs((a.x2 - a.x1) * (next.y2 - a.y1) - (a.y2 - a.y1) * (next.x2 - a.x1)) < 1e-6 * (1 + Math.hypot(next.x2 - a.x1, next.y2 - a.y1) ** 2);
    const merged: PlayAction = {
      type: "move", x1: a.x1, y1: a.y1, x2: next.x2, y2: next.y2,
      sourcePlayerId: a.sourcePlayerId, sequenceIndex: a.sequenceIndex,
      ...(a.hold ? { hold: a.hold } : {}),
      // One bend through the old mark keeps roughly the same route.
      ...(straight ? {} : { curve: { x: 2 * a.x2 - (a.x1 + next.x2) / 2, y: 2 * a.y2 - (a.y1 + next.y2) / 2 } }),
    };
    const kept = frame.actions.filter((o) => o !== next).map((o) => (o === a ? merged : o));
    return { ...frame, actions: shiftLater(kept, -1) };
  }

  if (a.type !== "move" || a.seal) return frame;
  // Where on the line the click was.
  let best = { d: Infinity, u: 0.5 };
  for (let k = 1; k < 64; k++) {
    const u = k / 64, pt = pointOnAction(a, u);
    const d = Math.hypot(pt.x - x, pt.y - y);
    if (d < best.d) best = { d, u };
  }
  const u = Math.min(0.9, Math.max(0.1, best.u));
  const [p1, p2] = splitPath(a, u);
  const ghostPart: PlayAction = {
    type: "screen", ghost: true, sourcePlayerId: a.sourcePlayerId, sequenceIndex: si,
    ...(a.hold ? { hold: a.hold } : {}), ...(p1 as any),
  };
  const slip: PlayAction = { type: "move", sourcePlayerId: a.sourcePlayerId, sequenceIndex: si + 1, ...(p2 as any) };
  const out: PlayAction[] = [];
  shiftLater(frame.actions, 1).forEach((o, i) => { if (i === index) out.push(ghostPart, slip); else out.push(o); });
  return { ...frame, actions: out };
}

/** Generates a stable id for a newly-placed player. Not cryptographically meaningful — just needs to be unique within a play. */
export function genPlayerId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return "p_" + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

/** A freehand-drawn stroke — a raw list of points, for annotations that don't fit the straight-line action types. */
export interface PlayDrawing {
  points: PlayPoint[];
  /** "rotate": a drill's "go to the back of this line" arrow -- gray, dashed, with an arrowhead. It's an instruction, never animated. Missing = a plain freehand stroke. */
  kind?: "rotate";
}

/**
 * A drill's extra ball (drill diagrams only -- plays have the one ball).
 * On a player (holderId), it moves with them and goes where their pass,
 * handoff or shot sends it, step to step. Otherwise it sits where it is
 * (a ball on the floor, a rack at the elbow).
 */
export interface ExtraBall { id: string; x: number; y: number; holderId?: string | null; }

/** How players are marked: numbers (plays), plain dots, or a letter per player (drills: S, P, R). */
export type PlayerLabels = "numbers" | "none" | "letters";

export interface PlayPlayer {
  /** Stable identity across every step of this play — set once when first placed, never regenerated. This is what lets a step's cut/pass endpoint carry a player's position (and ball possession) forward automatically. Optional for backward compatibility with plays saved before this existed. */
  id?: string;
  /** Jersey number shown on the icon. */
  num: number;
  x: number; y: number;
  /** Links to a real roster profile so the viewer can resolve their avatar. An avatar shows automatically whenever this is set and that profile has one — no separate on/off toggle. */
  profile_id?: string | null;
  /** Marks this player as receiving a handoff at this point in the beat — stamp it on top of wherever a dribble/cut ends. */
  handoff?: boolean;
  /** Only ever set in a quiz question's snapshot, never by the designer: the player the question is about, drawn in gold. */
  quizFocus?: boolean;
  /** Drill diagrams with letters on: this player's letter (1-2 characters, e.g. "S"). */
  letter?: string;
  /** Drills: a coach on the floor, drawn as a "C". A coach is a player in every other way — passes, catches, cuts, dribbles, screens, shoots, rotates, holds a ball, even stands at the front of a line — but isn't counted in the 1, 2, 3… / A, B, C… marks. */
  coach?: boolean;
  /** Drill diagrams: this player is the front of a line this many long (drawn as a short stack with "x4"). */
  line?: number;
  /** Drills: which way the line trails behind the front player, in degrees (0 = right, 90 = down/behind, 180 = left, 270 = up). Unset = straight down, or up on the baseline. */
  lineDir?: number;
}

export interface PlayDefender {
  x: number; y: number;
  /** Stable identity across steps, same purpose as a player's id — lets a Cut or Loop action attach to this specific defender and carry their position forward. Optional for backward compatibility with defenders placed before this existed (those just keep copying their position forward as-is, same as always). */
  id?: string;
}

/** A short text annotation placed on the court, e.g. "wait for screen". */
export interface PlayText {
  x: number; y: number;
  text: string;
}

/** A shaded rectangular zone, e.g. a spacing or help-defense area. */
export interface PlayZone {
  x: number; y: number;
  w: number; h: number;
}

export interface PlayFrame {
  /** Optional name for this step, e.g. "Screen sets" / "Cut and pass". Set in the designer; blank shows as "Step N". */
  label?: string;
  /** Coaching notes for this step -- the reads and the why, e.g. "2 reads his man: curl if trailed, flare if he goes under." Shown under the court in the viewers and on prints, and what play-quiz AI drafts will read. Optional for backward compatibility. */
  note?: string;
  players: PlayPlayer[];
  defenders: PlayDefender[];
  ball: PlayPoint | null;
  /** If set, the ball's displayed position tracks this player (by id) instead of the stored ball.x/y — dragging that player brings the ball with them. Cleared automatically if the ball itself is dragged or re-placed. */
  ballHolderId?: string | null;
  actions: PlayAction[];
  /** Freehand strokes. Optional for backward compatibility with plays saved before this existed. */
  drawings?: PlayDrawing[];
  /** Text annotations. Optional for backward compatibility. */
  texts?: PlayText[];
  /** Shaded zones. Optional for backward compatibility. */
  zones?: PlayZone[];
  /** Practice-drill cone markers. Optional for backward compatibility. */
  cones?: PlayPoint[];
  /** Coach position markers ("C" in a circle) — shows where the coach stands for a drill, distinct from cones. Optional for backward compatibility. */
  coachMarkers?: PlayPoint[];
  /** Drill diagrams: balls besides the main one. */
  extraBalls?: ExtraBall[];
}

/**
 * Where a pass actually ends, for animation purposes — not necessarily the
 * fixed (x2,y2) recorded when it was drawn. If the receiver is also
 * cutting/dribbling/screening to a new spot in this same step (e.g. an
 * alley-oop, or any pass to someone who's also moving), the pass should
 * arrive wherever THEY end up, not a stale fixed point. Otherwise it lands
 * on the receiver's current position, in case they were moved after the
 * pass was drawn. Falls back to the action's own x2/y2 if there's no
 * resolvable target (legacy passes, or ones without a detected receiver).
 */
export function resolvePassEndpoint(frame: PlayFrame, action: PlayAction): { x: number; y: number } {
  if (action.type === "pass" && action.targetPlayerId) {
    const receiverMove = frame.actions.find(
      (a) => a.sourcePlayerId === action.targetPlayerId && (a.type === "move" || a.type === "dribble" || a.type === "screen")
    );
    if (receiverMove) return { x: receiverMove.x2, y: receiverMove.y2 };
    const receiver = frame.players.find((p) => p.id === action.targetPlayerId);
    if (receiver) return { x: receiver.x, y: receiver.y };
  }
  return { x: action.x2, y: action.y2 };
}

/**
 * "Zoom to the action": the part of the court a set of steps actually uses
 * -- every player, defender, the ball and every action's path -- plus a
 * margin, as an SVG viewBox [x, y, w, h] in court units (600 x 420).
 * Keeps the court's shape (no stretching), never zooms past 2x so there's
 * always court around the action, and stays inside the court.
 */
export function playCrop(frames: PlayFrame[], margin = 40): [number, number, number, number] {
  const W = 600, H = 420, MIN_W = W / 2, ASPECT = H / W;
  const xs: number[] = [], ys: number[] = [];
  const add = (x?: number, y?: number) => { if (typeof x === "number" && typeof y === "number") { xs.push(x); ys.push(y); } };
  for (const f of frames) {
    f.players.forEach(p => add(p.x, p.y));
    f.defenders.forEach(d => add(d.x, d.y));
    if (f.ball) add(f.ball.x, f.ball.y);
    for (const a of f.actions) {
      add(a.x1, a.y1); add(a.x2, a.y2);
      if (a.curve) add(a.curve.x, a.curve.y);
      if (a.curve2) add(a.curve2.x, a.curve2.y);
    }
  }
  if (!xs.length) return [0, 0, W, H];
  let x0 = Math.min(...xs) - margin, x1 = Math.max(...xs) + margin;
  let y0 = Math.min(...ys) - margin, y1 = Math.max(...ys) + margin;
  let w = Math.max(x1 - x0, MIN_W, (y1 - y0) / ASPECT);
  w = Math.min(w, W);
  const h = w * ASPECT;
  // Centre on the action, then nudge back inside the court.
  let cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  let x = Math.max(0, Math.min(W - w, cx - w / 2));
  let y = Math.max(0, Math.min(H - h, cy - h / 2));
  return [Math.round(x), Math.round(y), Math.round(w), Math.round(h)];
}

/** Longest step name and note the designer accepts. */
export const STEP_LABEL_MAX = 40;
export const STEP_NOTE_MAX = 600;

/**
 * A coaching note as players read it. Coaches can put [brackets] around a
 * key word to have quizzes test it ("2 reads his man: [curl] if trailed");
 * the brackets are for the quiz builder, never shown.
 */
export function cleanNote(note: string | null | undefined): string {
  return (note ?? "").replace(/\[([^\]]*)\]/g, "$1").trim();
}

/** A step's display name: its own name if it has one, otherwise "Step N". */
export function stepName(frame: PlayFrame | undefined, index: number): string {
  const label = frame?.label?.trim();
  return label ? label : `Step ${index + 1}`;
}

/** Short text for a step button: "3 · Screen sets", or "Step 3" when unnamed. */
export function stepButtonText(frame: PlayFrame | undefined, index: number): string {
  const label = frame?.label?.trim();
  return label ? `${index + 1} · ${label}` : `Step ${index + 1}`;
}

export interface PlayData {
  frames: PlayFrame[];
  /** How players are marked (drill diagrams). Missing = numbers, as plays always are. */
  labels?: PlayerLabels;
}

export function emptyPlayData(): PlayData {
  return {
    frames: [{ players: [], defenders: [], ball: null, actions: [], drawings: [] }],
  };
}

// ── Plays ────────────────────────────────────────────────────
export interface Play {
  id: string;
  created_by: string;
  title: string;
  tags: string[];
  court_template: CourtTemplate;
  data: PlayData;
  forked_from: string | null;
  /** Optional YouTube URL — e.g. game film of the team actually running this play. */
  video_url: string | null;
  /** Coach/admin-organizational category (e.g. "BLOBs") — see lib/playCategories.ts. Null for plays created before this existed, or any player-authored play. */
  category: string | null;
  /** "drill" = a drill's diagram, attached to a Drill Library drill (SQL 214). Missing/"play" = a play. */
  kind?: "play" | "drill";
  created_at: string;
  updated_at: string;
}

/** A drill's diagram, not a play: kept out of the Plays list, playbooks and pickers. */
export const isDrillDiagram = (p: { kind?: string | null }) => p.kind === "drill";

/** Drill diagrams by id (the ones attached to Drill Library drills). */
/**
 * The plays linked to drills, by drill id — read-only, for anyone in the
 * drill's program (SQL 217), so a linked play can be watched on the drill
 * card, in a published practice and on the printout. Until 217 is run this
 * comes back empty and the drill just shows its own diagram.
 */
export async function getDrillLinkedPlays(drillIds: string[]): Promise<Record<string, Play>> {
  const ids = [...new Set(drillIds.filter(Boolean))];
  if (!ids.length) return {};
  const { data, error } = await supabase.rpc("drill_linked_plays", { p_drills: ids });
  if (error) { console.warn("drill_linked_plays:", error.message); return {}; }
  return (data ?? {}) as Record<string, Play>;
}

export async function getDrillDiagrams(ids: string[]): Promise<Record<string, Play>> {
  const clean = [...new Set(ids.filter(Boolean))];
  if (!clean.length) return {};
  const { data } = await supabase.from("plays").select("*").in("id", clean);
  return Object.fromEntries(((data ?? []) as Play[]).map(p => [p.id, p]));
}

export async function getMyPlays(): Promise<Play[]> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return [];
  const { data, error } = await supabase
    .from("plays")
    .select("*")
    .eq("created_by", user.id)
    .order("updated_at", { ascending: false });
  if (error) throw error;
  // Drill diagrams live in the Drill Library, not with the plays.
  return ((data ?? []) as Play[]).filter(p => !isDrillDiagram(p));
}

/** Every distinct tag across whatever plays the current user can see (their own plus anything shared with them, same as everywhere else — this just relies on the existing RLS, no special scoping of its own). Used to power tag-autocomplete suggestions in the editor. */
export async function getAllTags(): Promise<string[]> {
  const { data, error } = await supabase.from("plays").select("tags");
  if (error) { console.error("Failed to load tags:", error); return []; }
  const set = new Set<string>();
  (data ?? []).forEach((row: { tags: string[] | null }) => (row.tags ?? []).forEach((t) => t && set.add(t)));
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

/** Plays someone else has shared with the current user (active shares only). */
export async function getPlaysSharedWithMe(): Promise<(Play & { share_id: string; shared_by: string; shared_by_name: string | null; shared_by_role: string | null; dismissed_at: string | null })[]> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return [];
  const { data, error } = await supabase
    .from("play_shares")
    .select("id, shared_by, viewed_at, dismissed_at, plays(*)")
    .eq("shared_with", user.id)
    .is("revoked_at", null)
    .order("created_at", { ascending: false });
  if (error) throw error;
  const rows = data ?? [];
  // Who sent it matters more than when, especially once plays can come
  // from another program rather than another coach in yours.
  const sharers = await sharersForIds(rows.map((r: any) => r.shared_by));
  return rows.map((row: any) => ({
    ...row.plays, share_id: row.id, shared_by: row.shared_by,
    shared_by_name: sharers.get(row.shared_by)?.name ?? null,
    shared_by_role: sharers.get(row.shared_by)?.role ?? null,
    dismissed_at: row.dismissed_at ?? null,
  }));
}

/**
 * Name and role for a set of profile ids.
 *
 * The role matters as much as the name: a play from a coach is something
 * you've been given, a play from a teammate is something you've been
 * offered, and a player's tabs separate the two.
 */
async function sharersForIds(ids: string[]): Promise<Map<string, { name: string; role: string }>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map();
  const { data } = await supabase.from("profiles").select("id,name,role").in("id", unique);
  return new Map((data ?? []).map((r: any) => [r.id, { name: r.name, role: r.role }]));
}

/**
 * What I've already taken a copy of.
 *
 * Keyed by the ORIGINAL play's id, so a shared list can tell at a glance
 * which rows are already in My plays — and, by comparing the original's
 * updated_at against when I copied it, which ones the sharer has changed
 * since. It can't say WHAT changed, only that something did.
 */
export interface ForkRecord { copyId: string; copiedAt: string; }

export async function getMyForkOrigins(): Promise<Map<string, ForkRecord>> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return new Map();
  const { data, error } = await supabase
    .from("plays")
    .select("id, forked_from, created_at")
    .eq("created_by", user.id)
    .not("forked_from", "is", null);
  if (error) throw error;
  const out = new Map<string, ForkRecord>();
  // Keep the most recent copy if somehow there are several.
  for (const row of (data ?? []) as any[]) {
    const prev = out.get(row.forked_from);
    if (!prev || row.created_at > prev.copiedAt) out.set(row.forked_from, { copyId: row.id, copiedAt: row.created_at });
  }
  return out;
}

// ── Re-importable export (hidden data embedded in a PDF) ────────
// Schema version 1: title, tags, court_template, data, video_url,
// category. Deliberately excludes id/created_by/created_at/updated_at/
// forked_from — those are instance-specific and get assigned fresh
// on import, same as creating any new play.
export const PLAY_EXPORT_SCHEMA_VERSION = 1;

export function playToExportPayload(play: Play) {
  return {
    title: play.title,
    tags: play.tags,
    court_template: play.court_template,
    data: play.data,
    video_url: play.video_url,
    category: play.category,
  };
}

export async function importPlayFromExportPayload(payload: ReturnType<typeof playToExportPayload>): Promise<Play> {
  return createPlay({
    title: `${payload.title} (imported)`,
    tags: payload.tags,
    court_template: payload.court_template,
    data: payload.data,
    video_url: payload.video_url,
    category: payload.category,
  });
}

export async function createPlay(play: {
  title: string;
  tags?: string[];
  court_template?: CourtTemplate;
  data?: PlayData;
  forked_from?: string | null;
  video_url?: string | null;
  category?: string | null;
  /** "drill" for a Drill Library drill's diagram. */
  kind?: "play" | "drill";
}): Promise<Play> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");
  const { data, error } = await supabase
    .from("plays")
    .insert({
      created_by: user.id,
      title: play.title,
      tags: play.tags ?? [],
      court_template: play.court_template ?? "half",
      data: play.data ?? emptyPlayData(),
      forked_from: play.forked_from ?? null,
      video_url: play.video_url ?? null,
      category: play.category ?? null,
      // Only sent for drill diagrams, so saving a play works before SQL 214.
      ...(play.kind === "drill" ? { kind: "drill" } : {}),
    } as any)
    .select()
    .single();
  if (error) throw error;
  return data as Play;
}

export async function updatePlay(id: string, patch: Partial<Pick<Play, "title" | "tags" | "court_template" | "data" | "video_url" | "category">>) {
  const { error } = await supabase.from("plays").update(patch).eq("id", id);
  if (error) throw error;
}

export async function deletePlay(id: string) {
  const { error } = await supabase.from("plays").delete().eq("id", id);
  if (error) throw error;
}

/** Duplicate a play as a new one owned by the current user — used for forking. Carries the video and category over as a starting point, same as every other field; the copy owner can clear it. */
/** `title`, or `title (copy)`, `title (copy 2)`… if I already have that name. */
async function uniqueTitle(title: string): Promise<string> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return title;
  const { data } = await supabase.from("plays").select("title").eq("created_by", user.id);
  const taken = new Set((data ?? []).map((r: any) => r.title));
  if (!taken.has(title)) return title;
  if (!taken.has(`${title} (copy)`)) return `${title} (copy)`;
  for (let n = 2; n < 100; n++) {
    const candidate = `${title} (copy ${n})`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${title} (copy)`;
}

/**
 * Copy a play into my own. Keeps the original's title, because "(copy)"
 * on every single one is noise — it's only added when I already have a
 * play by that name and the two would otherwise be indistinguishable.
 */
export async function forkPlay(source: Play, newTitle?: string): Promise<Play> {
  return createPlay({
    title: newTitle ?? await uniqueTitle(source.title),
    tags: source.tags,
    court_template: source.court_template,
    data: source.data,
    forked_from: source.id,
    video_url: source.video_url,
    category: source.category,
  });
}

// ── Play shares ──────────────────────────────────────────────
export interface PlayShareTarget {
  id: string;
  name: string;
}

/** Share a play directly with another profile (e.g. a player sharing with their coach). */
export async function sharePlay(playId: string, sharedWithId: string) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");
  const { error } = await supabase
    .from("play_shares")
    .upsert(
      { play_id: playId, shared_by: user.id, shared_with: sharedWithId, revoked_at: null },
      { onConflict: "play_id,shared_with" }
    );
  if (error) throw error;

  try {
    await supabase.functions.invoke("send-push", {
      body: {
        title: "🏀 A play was shared with you",
        message: "Someone shared a play with you on Winning Wall.",
        playerIds: [sharedWithId],
      },
    });
  } catch (e) { console.error("Push notification failed to send:", e); }
}

/** Player revoking a coach's (or anyone's) access to one of their plays. */
export async function revokePlayShare(shareId: string) {
  const { error } = await supabase.from("play_shares").update({ revoked_at: new Date().toISOString() }).eq("id", shareId);
  if (error) throw error;
}

/**
 * Set aside something shared with me.
 *
 * Private to the recipient — the sharer is never told, and their own
 * record of having sent it is untouched. A dismissed row drops out of the
 * main list, and comes back if the sharer changes the original: "you
 * passed on this, but it's different now" is worth surfacing.
 */
export async function dismissPlayShare(shareId: string, dismissed = true) {
  const { error } = await supabase
    .from("play_shares")
    .update({ dismissed_at: dismissed ? new Date().toISOString() : null })
    .eq("id", shareId);
  if (error) throw error;
}

export async function dismissPlaybookShare(shareId: string, dismissed = true) {
  const { error } = await supabase
    .from("playbook_shares")
    .update({ dismissed_at: dismissed ? new Date().toISOString() : null })
    .eq("id", shareId);
  if (error) throw error;
}

export async function markPlayViewed(shareId: string) {
  const { error } = await supabase
    .from("play_shares")
    .update({ viewed_at: new Date().toISOString() })
    .eq("id", shareId)
    .is("viewed_at", null);
  if (error) console.error("Failed to mark play viewed:", error);
}

export async function getPlayShares(playId: string) {
  const { data, error } = await supabase
    .from("play_shares")
    .select("id, shared_with, viewed_at, created_at, revoked_at, profiles!play_shares_shared_with_fkey(name)")
    .eq("play_id", playId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

// ── Saved actions (reusable stamps like "Flare screen") ─────
// Player-created ones are private to that player. Coach/admin-created
// ones are shared across the whole coaching staff — any staff member
// can see and stamp them in, but only an admin can edit or delete one
// (see migration 081). This function returns whatever the RLS read
// policy allows for the current user, which already handles that split.
export interface SavedAction {
  id: string;
  created_by: string;
  name: string;
  category: string | null;
  data: PlayFrame;
  created_at: string;
}

export async function getSavedActions(): Promise<SavedAction[]> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return [];
  const { data, error } = await supabase
    .from("saved_actions")
    .select("*")
    .order("name", { ascending: true });
  if (error) throw error;
  return data ?? [];
}

export async function createSavedAction(name: string, frame: PlayFrame, category?: string): Promise<SavedAction> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");
  const { data, error } = await supabase
    .from("saved_actions")
    .insert({ created_by: user.id, name, category: category ?? null, data: frame })
    .select()
    .single();
  if (error) throw error;
  return data as SavedAction;
}

export async function deleteSavedAction(id: string) {
  const { error } = await supabase.from("saved_actions").delete().eq("id", id);
  if (error) throw error;
}

// ── Formations (shared offense/defense starting positions, e.g.
//    "Horns" or "2-3 zone") — coach/admin only, positions only (no
//    motion), applied when starting a brand-new play. Every formation
//    is staff-shared by definition; any coach/admin can add one, only
//    an admin can delete one (see migration 081). ──────────────────
export interface Formation {
  id: string;
  created_by: string;
  name: string;
  /** "drill": a drill setup, used only by the drill designer (SQL 215). */
  side: "offense" | "defense" | "blob" | "slob" | "drill";
  /** Positions only, same shape regardless of side -- offense/blob/slob store players, defense stores defenders. A drill setup stores the whole court layout (players, balls, cones, coaches, zones, labels). */
  data: {
    players?: PlayPlayer[]; defenders?: PlayDefender[];
    ball?: PlayPoint | null; ballHolderId?: string | null; extraBalls?: ExtraBall[];
    cones?: PlayPoint[]; coachMarkers?: PlayPoint[]; zones?: PlayZone[]; texts?: PlayText[];
  };
  /**
   * The court the positions are laid out on (migration 202). Blank on
   * templates made before it: those were laid out on a half court.
   */
  court_template?: CourtTemplate | null;
  created_at: string;
}

/** The court a template opens on: its own, or for older ones the natural court for its side. */
export function templateCourt(f: Pick<Formation, "side" | "court_template">): CourtTemplate {
  if (f.court_template) return f.court_template;
  return f.side === "blob" ? "baseline_oob" : f.side === "slob" ? "sideline_oob" : "half";
}

/**
 * Moves a point between court drawings of the same half court.
 *
 * "half", "baseline_oob" and "sideline_oob" are one physical half court,
 * drawn slightly squeezed and shifted to leave out-of-bounds room (see
 * PlayCanvas). Converting keeps a player on the same spot of the floor --
 * the block stays the block. Full court is a different picture, so points
 * going to or from it are left where they are.
 */
export function convertCourtPoint<T extends { x: number; y: number }>(p: T, from: CourtTemplate, to: CourtTemplate): T {
  if (from === to || from === "full" || to === "full") return p;
  // to half-court space
  let x = p.x, y = p.y;
  if (from === "baseline_oob") y = (y - 35.34) / 0.91505;
  if (from === "sideline_oob") x = (x - 35.24) / 0.94088;
  // into the target drawing
  if (to === "baseline_oob") y = 35.34 + 0.91505 * y;
  if (to === "sideline_oob") x = 35.24 + 0.94088 * x;
  return { ...p, x, y };
}

/** A template's positions as they sit on another court drawing. */
export function convertFormationData(data: Formation["data"], from: CourtTemplate, to: CourtTemplate): Formation["data"] {
  return {
    ...data,
    players: data.players?.map((p) => convertCourtPoint(p, from, to)),
    defenders: data.defenders?.map((d) => convertCourtPoint(d, from, to)),
  };
}

export async function getFormations(): Promise<Formation[]> {
  const { data, error } = await supabase.from("formations").select("*").order("created_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

export async function createFormation(name: string, side: Formation["side"], data: Formation["data"], court?: CourtTemplate): Promise<Formation> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");
  const { data: row, error } = await supabase
    .from("formations")
    .insert({ created_by: user.id, name, side, data, ...(court ? { court_template: court } : {}) })
    .select()
    .single();
  if (error) throw error;
  return row as Formation;
}

/** Rename and/or reposition an existing template in place -- keeps the same id, so anything already referencing it is untouched. */
export async function updateFormation(id: string, patch: Partial<Pick<Formation, "name" | "data" | "court_template">>) {
  const { error } = await supabase.from("formations").update(patch).eq("id", id);
  if (error) throw error;
}

export async function deleteFormation(id: string) {
  const { error } = await supabase.from("formations").delete().eq("id", id);
  if (error) throw error;
}

// ── Playbooks ────────────────────────────────────────────────
export type PlaybookStatus = "draft" | "active" | "archived";

export interface Playbook {
  id: string;
  name: string;
  description: string | null;
  status: PlaybookStatus;
  created_by: string;
  /** Optional YouTube URL — a higher-level walkthrough covering the whole playbook. */
  video_url: string | null;
  created_at: string;
}

export async function getPlaybooks(): Promise<Playbook[]> {
  const { data, error } = await supabase.from("playbooks").select("*").order("created_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

/** Playbooks assigned to the current player (RLS already limits to active + shared). */
export async function getMyAssignedPlaybooks(): Promise<(Playbook & { share_id: string; viewed_at: string | null; dismissed_at: string | null })[]> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return [];
  const { data, error } = await supabase
    .from("playbook_shares")
    .select("id, viewed_at, dismissed_at, playbooks(*)")
    .eq("shared_with", user.id)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? [])
    .map((row: any) => ({ ...row.playbooks, share_id: row.id, viewed_at: row.viewed_at, dismissed_at: row.dismissed_at ?? null }))
    .filter((p: any) => p.id);
}

export async function createPlaybook(name: string, description?: string, video_url?: string): Promise<Playbook> {
  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase
    .from("playbooks")
    .insert({ name, description: description ?? null, status: "draft", created_by: user?.id, video_url: video_url ?? null })
    .select()
    .single();
  if (error) throw error;
  return data as Playbook;
}

export async function updatePlaybook(id: string, patch: Partial<Pick<Playbook, "name" | "description" | "video_url">>) {
  const { error } = await supabase.from("playbooks").update(patch).eq("id", id);
  if (error) throw error;
}

export async function setPlaybookStatus(id: string, status: PlaybookStatus) {
  const { error } = await supabase.from("playbooks").update({ status }).eq("id", id);
  if (error) throw error;
}

export async function deletePlaybook(id: string) {
  const { error } = await supabase.from("playbooks").delete().eq("id", id);
  if (error) throw error;
}

// ── Playbook contents ────────────────────────────────────────
/** A play as it sits in one playbook: its place, its heading, and whether
 *  it's hidden from players (176). Players never receive hidden rows --
 *  the database leaves them out -- so `hidden` is only ever true for staff. */
export type PlaybookPlay = Play & { sort_order: number; section: string | null; hidden: boolean };

export async function getPlaybookPlays(playbookId: string): Promise<PlaybookPlay[]> {
  const { data, error } = await supabase
    .from("playbook_plays")
    .select("sort_order, section, hidden, plays(*)")
    .eq("playbook_id", playbookId)
    .order("sort_order", { ascending: true });
  if (error) throw error;
  return (data ?? []).map((row: any) => ({ ...row.plays, sort_order: row.sort_order, section: row.section ?? null, hidden: !!row.hidden }));
}

/** Show or hide one play from the players a playbook is assigned to. */
export async function setPlaybookPlayHidden(playbookId: string, playId: string, hidden: boolean) {
  const { error } = await supabase.from("playbook_plays")
    .update({ hidden }).eq("playbook_id", playbookId).eq("play_id", playId);
  if (error) throw error;
}

/** Save a playbook's order and headings in one go: the rows in the order
 *  given, each with its section. */
export async function savePlaybookLayout(playbookId: string, rows: { playId: string; section: string | null }[]) {
  const { error } = await supabase.from("playbook_plays").upsert(
    rows.map((r, i) => ({ playbook_id: playbookId, play_id: r.playId, sort_order: i, section: r.section?.trim() || null })),
    { onConflict: "playbook_id,play_id" },
  );
  if (error) throw error;
}

/** Plays grouped under their headings, in playbook order. A heading shows
 *  wherever its first play sits; plays with no heading form their own
 *  (unnamed) groups between the others. */
export function groupBySection<T extends { section: string | null }>(plays: T[]): { section: string | null; plays: T[] }[] {
  const out: { section: string | null; plays: T[] }[] = [];
  for (const p of plays) {
    const last = out[out.length - 1];
    if (last && last.section === (p.section ?? null)) last.plays.push(p);
    else out.push({ section: p.section ?? null, plays: [p] });
  }
  return out;
}

/**
 * Take a whole shared playbook: a playbook of my own, holding copies of
 * its plays.
 *
 * Plays I've already copied are reused rather than copied again — without
 * that, taking a playbook after taking three of its plays individually
 * would leave me with two of each. Returns how many were newly copied and
 * how many were already mine, so the caller can say what happened.
 */
export async function adoptSharedPlaybook(
  name: string,
  plays: Play[],
  description?: string,
  video_url?: string,
): Promise<{ playbook: Playbook; copied: number; reused: number }> {
  const existing = await getMyForkOrigins();
  const playbook = await createPlaybook(name, description, video_url);
  let copied = 0, reused = 0;
  for (let i = 0; i < plays.length; i++) {
    const source = plays[i];
    const already = existing.get(source.id);
    let playId: string;
    if (already) { playId = already.copyId; reused++; }
    else { playId = (await forkPlay(source)).id; copied++; }
    await addPlayToPlaybook(playbook.id, playId, i);
  }
  return { playbook, copied, reused };
}

export async function addPlayToPlaybook(playbookId: string, playId: string, sortOrder = 0) {
  const { error } = await supabase.from("playbook_plays").upsert({ playbook_id: playbookId, play_id: playId, sort_order: sortOrder });
  if (error) throw error;
}

/** The playbooks a play is in (staff see every row; players never call this). */
export async function getPlaybookIdsForPlay(playId: string): Promise<string[]> {
  const { data, error } = await supabase.from("playbook_plays").select("playbook_id").eq("play_id", playId);
  if (error) throw error;
  return (data ?? []).map((r: any) => r.playbook_id as string);
}

/** Adds a play to the END of a playbook (after whatever's already in it), from the play designer. */
export async function appendPlayToPlaybook(playbookId: string, playId: string) {
  const { data } = await supabase.from("playbook_plays").select("sort_order")
    .eq("playbook_id", playbookId).order("sort_order", { ascending: false }).limit(1);
  const next = ((data?.[0] as any)?.sort_order ?? -1) + 1;
  await addPlayToPlaybook(playbookId, playId, next);
}

export async function removePlayFromPlaybook(playbookId: string, playId: string) {
  const { error } = await supabase.from("playbook_plays").delete().eq("playbook_id", playbookId).eq("play_id", playId);
  if (error) throw error;
}

// ── Playbook shares (publish targets) ────────────────────────
export async function getPlaybookShares(playbookId: string) {
  const { data, error } = await supabase
    .from("playbook_shares")
    .select("id, shared_with, viewed_at, created_at, profiles!playbook_shares_shared_with_fkey(name)")
    .eq("playbook_id", playbookId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

/** Publish a playbook to a set of players, notifying each one once. */
export async function publishPlaybookTo(playbookId: string, playerIds: string[]) {
  if (playerIds.length === 0) return;
  const rows = playerIds.map((id) => ({ playbook_id: playbookId, shared_with: id }));
  const { error } = await supabase.from("playbook_shares").upsert(rows, { onConflict: "playbook_id,shared_with" });
  if (error) throw error;
  try {
    await supabase.functions.invoke("send-push", {
      body: {
        title: "📋 New playbook assigned",
        message: "A new playbook is ready for you to watch.",
        playerIds,
      },
    });
  } catch (e) { console.error("Push notification failed to send:", e); }
}

export async function unassignPlaybookFrom(playbookId: string, playerId: string) {
  const { error } = await supabase.from("playbook_shares").delete().eq("playbook_id", playbookId).eq("shared_with", playerId);
  if (error) throw error;
}

export async function markPlaybookViewed(shareId: string) {
  const { error } = await supabase
    .from("playbook_shares")
    .update({ viewed_at: new Date().toISOString() })
    .eq("id", shareId)
    .is("viewed_at", null);
  if (error) console.error("Failed to mark playbook viewed:", error);
}

// ── Roster lookup (for the jersey-number picker) ─────────────
export interface RosterPlayer {
  id: string;
  name: string;
  jersey: number | null;
  avatar_url: string | null;
  /** Their team, and any team they swing to -- none means not on a roster. */
  home_roster_id?: string | null;
  extra_roster_ids?: string[] | null;
}

export async function getRoster(): Promise<RosterPlayer[]> {
  const { data, error } = await supabase
    .from("profiles")
    .select("id,name,jersey,avatar_url,home_roster_id,extra_roster_ids")
    .eq("role", "player")
    .order("jersey", { ascending: true, nullsFirst: false });
  if (error) throw error;
  return data ?? [];
}

/** All staff (coach/admin) — used to populate "share with coach" pickers. */
/**
 * Share targets grouped by team, so a coach can hand something to a whole
 * roster instead of tapping fourteen names.
 *
 * Note this resolves membership NOW. Sharing with a roster writes one row
 * per player, so it's a snapshot: someone called up later doesn't
 * inherit it. That's why the pickers show "12 of 14" rather than a plain
 * shared/not-shared — the gap is the thing you'd want to see.
 */
export interface RosterGroup {
  id: string;
  name: string;
  color: string;
  memberIds: string[];
}

export async function getRosterShareGroups(): Promise<RosterGroup[]> {
  const [{ data: rosters }, { data: players }] = await Promise.all([
    supabase.from("rosters").select("id,name,color").eq("status", "active").order("sort_order", { ascending: true }),
    supabase.from("profiles").select("id,home_roster_id,extra_roster_ids").eq("role", "player"),
  ]);
  // Swing players (SQL 230) are in each team they play for.
  const byRoster = new Map<string, string[]>();
  for (const p of (players ?? []) as any[]) {
    for (const rid of [p.home_roster_id, ...(p.extra_roster_ids ?? [])]) {
      if (!rid) continue;
      const list = byRoster.get(rid) ?? [];
      if (!list.includes(p.id)) list.push(p.id);
      byRoster.set(rid, list);
    }
  }
  return ((rosters ?? []) as any[])
    .map((r) => ({ id: r.id, name: r.name, color: r.color, memberIds: byRoster.get(r.id) ?? [] }))
    .filter((r) => r.memberIds.length > 0);
}

export async function getStaff(): Promise<PlayShareTarget[]> {
  const { data, error } = await supabase
    .from("profiles")
    .select("id,name")
    .in("role", ["coach", "admin"])
    .order("name", { ascending: true });
  if (error) throw error;
  return data ?? [];
}
