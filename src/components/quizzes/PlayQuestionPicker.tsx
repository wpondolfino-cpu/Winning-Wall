// src/components/quizzes/PlayQuestionPicker.tsx
// "+ Play question": the coach picks exactly the play question they want.
//
//   Type → Play → Step → Player → Review
//
// Type comes first, and each later pick only asks for what that type needs
// and only offers what fits it: Name that play skips the step and player;
// Fill in the read skips the player; steps and players that don't fit the
// type are greyed out. The right answer comes from the drawing (except
// "Your own question", where the coach writes it).
//
// The play can also be drawn right here (✏️ Draw a new diagram) -- it lives
// in the quiz, not in Plays (SQL 234) -- or come from another quiz's
// question ("Use diagram"), in which case it's fixed and the Play step is
// skipped.

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import PlayEditor from "../plays/PlayEditor";
import PlayCanvas, { CANVAS_W, CANVAS_H } from "../plays/PlayCanvas";
import { Play, CourtTemplate, stepButtonText } from "../../lib/plays";
import {
  Quiz, QuestionDraft, PickType, getPlaysForPicker, stepFits, newId, eligiblePlayers, buildChosenQuestion,
} from "../../lib/quizzes";
import { inputStyle } from "../../lib/inputStyle";
import { QuizPlayVisual } from "./QuizPlayVisual";
import { card, label, primaryBtn, secondaryBtn, smallBtn, optionStyle } from "./quizStyles";

const TYPES: { k: PickType; t: string; d: string; needs: string }[] = [
  { k: "what_next", t: "What happens next", d: "Pick the action for a player on a step.", needs: "play · step · player" },
  { k: "two_part", t: "What, then where", d: "The action, then tap the spot (or who to). 2 points.", needs: "play · step · player" },
  { k: "tap_place", t: "Where do you go", d: "Tap where the player ends up.", needs: "play · step · player" },
  { k: "who_ball", t: "Who gets the ball", d: "Who the player passes to.", needs: "play · step · player" },
  { k: "fill_read", t: "Fill in the read", d: "Blank a word from the step's note.", needs: "play · step" },
  { k: "name_play", t: "Name that play", d: "The whole play runs, then the court hides.", needs: "play" },
  { k: "own", t: "Your own question", d: "You write it; the court shows with it.", needs: "play · step · player (optional)" },
];

interface Props {
  quiz: Quiz;
  onAdd: (drafts: QuestionDraft[]) => Promise<void>;
  onCancel: () => void;
  /** A drawing to ask about (from another question): the Play step is skipped. */
  fixedPlay?: Play | null;
  /** Open straight into the drawing tool. */
  startDrawing?: boolean;
}

export default function PlayQuestionPicker({ quiz, onAdd, onCancel, fixedPlay, startDrawing }: Props) {
  const [type, setType] = useState<PickType | null>(null);
  const [plays, setPlays] = useState<Play[] | null>(null);
  const [playId, setPlayId] = useState<string | null>(null);
  const [step, setStep] = useState<number | null>(null);
  const [playerId, setPlayerId] = useState<string | null>(null);
  const [skipPlayer, setSkipPlayer] = useState(false);
  const [drafts, setDrafts] = useState<QuestionDraft[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // ✏️ Draw a new diagram: the drawing tool, and what's been drawn here.
  const [drawing, setDrawing] = useState<{ edit: Play | null } | null>(startDrawing ? { edit: null } : null);
  const [drawn, setDrawn] = useState<Play | null>(fixedPlay ?? null);

  useEffect(() => { getPlaysForPicker(quiz).then(setPlays).catch(() => setPlays([])); }, [quiz]);
  useEffect(() => { if (fixedPlay) { setDrawn(fixedPlay); setPlayId(fixedPlay.id); } }, [fixedPlay]);

  const play = drawn && playId === drawn.id ? drawn : plays?.find(p => p.id === playId) ?? null;

  /** The drawing tool hands back a drawing; it becomes this question's play. */
  function applyDrawing(d: { title: string; court_template: CourtTemplate; frames: Play["data"]["frames"] }) {
    const id = drawing?.edit?.id ?? `drawn:${newId()}`;
    const p = { id, title: d.title, court_template: d.court_template, data: { frames: d.frames }, tags: [], video_url: null, category: null } as unknown as Play;
    setDrawn(p); setPlayId(p.id); setStep(null); setPlayerId(null); setSkipPlayer(false);
    setDrawing(null);
  }
  const needsStep = type !== null && type !== "name_play";
  const needsPlayer = type !== null && !["name_play", "fill_read"].includes(type);
  const ownType = type === "own";

  // Build the question as soon as everything it needs is picked.
  useEffect(() => {
    setDrafts(null); setError(null);
    if (!type || !play) return;
    if (needsStep && step === null) return;
    if (needsPlayer && !playerId && !(ownType && skipPlayer)) return;
    try { setDrafts(buildChosenQuestion(type, play, step, playerId, plays ?? [])); }
    catch (e: any) { setError(e?.message ?? "Couldn't build that question."); }
  }, [type, play, step, playerId, skipPlayer]);   // eslint-disable-line react-hooks/exhaustive-deps

  const stage = !type ? "type" : !play ? "play" : needsStep && step === null ? "step"
    : needsPlayer && !playerId && !(ownType && skipPlayer) ? "player" : "review";

  function restart() { restartKeepingDrawing(); }
  function restartKeepingDrawing() { setType(null); setStep(null); setPlayerId(null); setSkipPlayer(false); setDrafts(null); setError(null); if (!fixedPlay) setPlayId(null); }
  const back = () => {
    if (stage === "review") { if (needsPlayer) { setPlayerId(null); setSkipPlayer(false); } else if (needsStep) setStep(null); else if (fixedPlay) setType(null); else setPlayId(null); }
    else if (stage === "player") setStep(null);
    else if (stage === "step") { if (fixedPlay) setType(null); else setPlayId(null); }
    else if (stage === "play") setType(null);
  };

  const eligible = useMemo(() => (type && play && step !== null ? eligiblePlayers(type, play, step) : []), [type, play, step]);

  async function save() {
    if (!drafts) return;
    const d = drafts;
    // Every question with answer choices: written, two answers, one marked.
    for (const [i, q] of d.entries()) {
      const part = d.length > 1 ? ` (part ${i + 1})` : "";
      if (!q.prompt.trim()) { setError(`Write the question${part}.`); return; }
      if (q.qtype === "tap_place") continue;
      const opts = q.options.map(o => o.trim());
      if (opts.filter(Boolean).length < 2) { setError(`Give it at least two answers${part}.`); return; }
      if (!opts[q.correctIndex]) { setError(`Mark which answer is correct${part}.`); return; }
    }
    setSaving(true); setError(null);
    try { await onAdd(d.map(x => ({ ...x, prompt: x.prompt.trim() }))); }
    catch (e: any) { setError(e?.message ?? "Couldn't add the question."); setSaving(false); }
  }

  const crumbs = [
    type ? TYPES.find(t => t.k === type)!.t : "Type",
    ...(type ? [play?.title ?? "Play"] : []),
    ...(needsStep ? [step !== null && play ? stepButtonText(play.data.frames[step], step) : "Step"] : []),
    ...(needsPlayer ? [playerId && play && step !== null ? `the ${play.data.frames[step].players.find(p => p.id === playerId)?.num}` : skipPlayer ? "no player" : "Player"] : []),
    "Review",
  ];

  const editDraft = (i: number, patch: Partial<QuestionDraft>) =>
    setDrafts(ds => (ds ? ds.map((x, j) => (j === i ? { ...x, ...patch } : x)) : ds));

  return (
    <div style={{ ...card, border: "1px solid var(--royal-light)", marginTop: 8 }}>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
        {crumbs.map((c, i) => (
          <span key={i} style={{ fontSize: 11, padding: "3px 9px", borderRadius: 12, background: "var(--surface)", color: "var(--muted)" }}>{c}</span>
        ))}
      </div>
      {error && <div className="error-msg">{error}</div>}

      {stage === "type" && (
        <>
          <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 8 }}>What kind of play question?</div>
          {TYPES.map(t => (
            <button key={t.k} type="button" onClick={() => setType(t.k)}
              style={{ ...optionStyle("idle"), display: "flex", gap: 10, alignItems: "flex-start" }}>
              <span style={{ flex: 1 }}>
                <span style={{ display: "block", fontWeight: 600 }}>{t.t}</span>
                <span style={{ fontSize: 12, color: "var(--muted)" }}>{t.d}</span>
              </span>
              <span style={{ fontSize: 11, color: "var(--muted)", whiteSpace: "nowrap" }}>{t.needs}</span>
            </button>
          ))}
        </>
      )}

      {stage === "play" && (
        <>
          <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 4 }}>Which play?</div>
          <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 8 }}>Draw one just for this quiz, or pick a play. This quiz's plays first, then the others you can open.</div>
          <button type="button" onClick={() => setDrawing({ edit: null })}
            style={{ ...optionStyle("idle"), borderStyle: "dashed", borderColor: "var(--royal-light)", fontWeight: 600 }}>
            ✏️ Draw a new diagram <span style={{ fontSize: 11, color: "var(--muted)", fontWeight: 400 }}>· a spacing look, an action -- kept in this quiz, not in Plays</span>
          </button>
          {drawn && (
            <button type="button" onClick={() => setPlayId(drawn.id)} style={optionStyle("idle")}>
              {drawn.title} <span style={{ fontSize: 11, color: "var(--muted)" }}>· drawn here · {drawn.data.frames.length} step{drawn.data.frames.length === 1 ? "" : "s"}</span>
            </button>
          )}
          {plays === null ? <div style={{ fontSize: 13, color: "var(--muted)" }}>Loading plays…</div>
            : plays.length === 0 ? <div style={{ fontSize: 13, color: "var(--muted)" }}>No plays you can open yet.</div>
            : (
              <div style={{ maxHeight: 320, overflowY: "auto" }}>
                {plays.map(p => (
                  <button key={p.id} type="button" onClick={() => setPlayId(p.id)} style={optionStyle("idle")}>
                    {p.title} <span style={{ fontSize: 11, color: "var(--muted)" }}>· {p.data.frames.length} step{p.data.frames.length === 1 ? "" : "s"}</span>
                  </button>
                ))}
              </div>
            )}
        </>
      )}

      {stage === "step" && play && type && (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
            <div style={{ fontSize: 15, fontWeight: 700 }}>Which step?</div>
            {drawn && play.id === drawn.id && (
              <button type="button" onClick={() => setDrawing({ edit: drawn })} style={smallBtn}>✏️ Edit drawing</button>
            )}
          </div>
          <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 8 }}>Steps with nothing for this type are greyed out.</div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            {play.data.frames.map((f, i) => {
              const ok = stepFits(type, play, i);
              return (
                <button key={i} type="button" disabled={!ok} onClick={() => setStep(i)}
                  title={ok ? "" : "Nothing on this step fits this type"}
                  style={{ width: 170, padding: 6, borderRadius: 10, border: "1px solid var(--border)", background: "var(--surface)",
                    cursor: ok ? "pointer" : "not-allowed", opacity: ok ? 1 : 0.35, textAlign: "left", fontFamily: "inherit", color: "var(--text)" }}>
                  <PlayCanvas frame={f} courtTemplate={play.court_template as CourtTemplate} edit={false} />
                  <div style={{ fontSize: 12, marginTop: 4 }}>{stepButtonText(f, i)}</div>
                </button>
              );
            })}
          </div>
        </>
      )}

      {stage === "player" && play && step !== null && (
        <>
          <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 4 }}>Tap the player</div>
          <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 8 }}>
            {ownType ? "Optional — tap one to draw them in gold, or skip." : "Only players who fit are outlined; the rest are dimmed."}
          </div>
          <div style={{ position: "relative", maxWidth: 520 }}>
            <PlayCanvas frame={play.data.frames[step]} courtTemplate={play.court_template as CourtTemplate} edit={false} />
            <svg viewBox={`0 0 ${CANVAS_W} ${CANVAS_H}`} style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}>
              {play.data.frames[step].players.map(p => {
                const ok = !!p.id && eligible.includes(p.id);
                return ok ? (
                  <circle key={p.id ?? p.num} cx={p.x} cy={p.y} r={19} fill="rgba(240,192,64,0.15)" stroke="#F0C040" strokeWidth={3}
                    style={{ cursor: "pointer" }} onClick={() => setPlayerId(p.id ?? null)}>
                    <title>The {p.num}</title>
                  </circle>
                ) : (
                  <circle key={p.id ?? p.num} cx={p.x} cy={p.y} r={15} fill="rgba(17,24,38,0.6)" />
                );
              })}
            </svg>
          </div>
          {ownType && (
            <button type="button" onClick={() => setSkipPlayer(true)} style={{ ...smallBtn, marginTop: 8 }}>No player</button>
          )}
        </>
      )}

      {stage === "review" && drafts && (
        <>
          <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 8 }}>Review</div>
          {drafts.map((d, i) => (
            <div key={i} style={{ marginBottom: 14 }}>
              {drafts.length > 1 && <div style={{ ...label, color: "var(--gold-text)" }}>Part {i + 1} of {drafts.length}</div>}
              {i === 0 && d.visual && (
                <div style={{ maxWidth: 420 }}><QuizPlayVisual visual={d.visual} compact /></div>
              )}
              <div style={label}>Question</div>
              <input value={d.prompt} onChange={e => editDraft(i, { prompt: e.target.value })}
                placeholder={ownType ? "e.g. If his man goes under, what should the 2 do?" : ""}
                style={{ ...inputStyle, width: "100%", marginBottom: 8 }} />
              {d.qtype !== "tap_place" ? (
                <>
                  <div style={label}>Answers — tap the circle on the right one{!ownType ? " (filled in from the drawing; change any of them)" : ""}</div>
                  {d.options.map((o, j) => (
                    <div key={j} style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 6 }}>
                      <input type="radio" name={`correct-${i}`} checked={d.correctIndex === j} onChange={() => editDraft(i, { correctIndex: j })}
                        aria-label={`Answer ${j + 1} is correct`} style={{ width: 18, height: 18, accentColor: "#28b450" }} />
                      <input value={o} onChange={e => editDraft(i, { options: d.options.map((x, k) => (k === j ? e.target.value : x)) })}
                        placeholder={`Answer ${j + 1}`} style={{ ...inputStyle, flex: 1 }} />
                      {d.options.length > 2 && (
                        <button type="button" aria-label={`Remove answer ${j + 1}`} style={smallBtn}
                          onClick={() => editDraft(i, {
                            options: d.options.filter((_, k) => k !== j),
                            correctIndex: d.correctIndex === j ? 0 : d.correctIndex > j ? d.correctIndex - 1 : d.correctIndex,
                          })}>✕</button>
                      )}
                    </div>
                  ))}
                  {d.options.length < 5 && (
                    <button type="button" onClick={() => editDraft(i, { options: [...d.options, ""] })} style={{ ...smallBtn, marginBottom: 8 }}>+ Answer</button>
                  )}
                </>
              ) : d.qtype === "tap_place" ? (
                <div style={{ fontSize: 12, color: "var(--success-text)", marginBottom: 8 }}>✓ The right spot comes from the drawing.</div>
              ) : (
                <div style={{ fontSize: 13, marginBottom: 8 }}>
                  {d.options.map((o, j) => (
                    <span key={j} style={{ marginRight: 12, color: j === d.correctIndex ? "var(--success-text)" : "var(--muted)" }}>
                      {j === d.correctIndex ? "✓ " : ""}{o}
                    </span>
                  ))}
                </div>
              )}
              <div style={label}>Explanation (shown with the answer)</div>
              <input value={d.explanation ?? ""} onChange={e => editDraft(i, { explanation: e.target.value })}
                style={{ ...inputStyle, width: "100%" }} />
            </div>
          ))}
          {drafts.some(d => d.assigneeIds.length) && (
            <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 8 }}>
              This player is linked to a real player, so it goes only to them ("You're the …").
            </div>
          )}
          {drafts.some(d => d.qtype === "tap_place") && <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 8 }}>The right spot comes from the drawing: where the player ends up after this step.</div>}
        </>
      )}

      <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
        {stage === "review" && drafts && (
          <button type="button" onClick={save} disabled={saving} style={primaryBtn}>{saving ? "Adding…" : "Add to quiz"}</button>
        )}
        {stage !== "type" && <button type="button" onClick={back} style={secondaryBtn}>Back</button>}
        {stage !== "type" && <button type="button" onClick={restart} style={secondaryBtn}>Start over</button>}
        <button type="button" onClick={onCancel} style={secondaryBtn}>Cancel</button>
      </div>

      {drawing && createPortal(
        <div style={{ position: "fixed", inset: 0, zIndex: 1300, background: "var(--black, #0b1020)", overflowY: "auto", padding: 12 }}>
          <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 6 }}>
            Drawing for this quiz only -- it won't show up in Plays. Add steps for an action; one step is enough for a spacing look.
          </div>
          <PlayEditor existingPlay={drawing.edit ?? undefined} currentUserRole="coach"
            local={{ saveLabel: "Use this diagram", onDone: applyDrawing }}
            onClose={() => { setDrawing(null); if (startDrawing && !drawn) onCancel(); }} />
        </div>,
        document.body,
      )}
    </div>
  );
}
