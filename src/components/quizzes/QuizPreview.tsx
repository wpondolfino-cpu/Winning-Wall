// src/components/quizzes/QuizPreview.tsx
// A coach taking their own quiz the way a player would -- drafts included
// -- with NOTHING saved: no attempt, no results, no review-deck entries.
//
// It grades on this device from the quiz's answer key (which coaches can
// already see), so it tests the quiz itself -- questions, wording, courts,
// timing, who gets what -- but not the server grading path players use.
// To check that, take the published quiz with a test player account.
//
// Mirrors QuizTaker: coach order, shuffled answers, the quiz's feedback
// setting and time limit (the clock starts once the answers are on
// screen), "name that play" hiding the court before the answers appear.

import { useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "../../lib/supabase";
import { QuizBundle, QuizQuestion, TapPoint, TAP_RADIUS, scoutSectionOf, SCOUT_SECTION_LABEL, gradeMulti, speedPoints, isLongQuestion, formatPoints } from "../../lib/quizzes";
import { RosterPlayer } from "../../lib/plays";
import { inputStyle } from "../../lib/inputStyle";
import { QuizPlayVisual, QuizPlayReveal, actionFromLabel } from "./QuizPlayVisual";
import { optionStyle, primaryBtn, secondaryBtn, card, label, multiState, multiBox, multiSummary } from "./quizStyles";

interface Props {
  bundle: QuizBundle;
  roster: RosterPlayer[];
  onClose: () => void;
  /**
   * A player's own Quiz myself run: starts straight away, says so, and
   * offers a new quiz at the end. Still nothing saved.
   */
  selfStudy?: { onNew: () => void };
}

interface Answer { questionId: string; chosen: string | null; tap: TapPoint | null; correct: boolean; timedOut: boolean;
  /** Check all that apply: what was ticked, and the share right (0..1). */
  ticks?: string[]; credit?: number;
  /** Points, the same way the server works them out (SQL 251). */
  points: number; }

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export default function QuizPreview({ bundle, roster, onClose, selfStudy }: Props) {
  const { quiz } = bundle;
  const [quizRoster, setQuizRoster] = useState<Set<string> | null>(null);
  const [as, setAs] = useState<string>("everyone");         // "everyone" or a player id
  const [started, setStarted] = useState(false);
  const [order, setOrder] = useState<QuizQuestion[]>([]);
  const [idx, setIdx] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const [ticks, setTicks] = useState<string[]>([]);   // check all that apply
  // When the answers appeared: the clock for points.
  const readyAt = useRef<number>(Date.now());
  const [tapPoint, setTapPoint] = useState<TapPoint | null>(null);
  const [answers, setAnswers] = useState<Answer[]>([]);
  const [feedback, setFeedback] = useState<Answer | null>(null);
  const [finished, setFinished] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [ready, setReady] = useState(true);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  // Bumped each run so the court restarts its lead-up even when "Preview
  // again" shows the very same question object.
  const [run, setRun] = useState(0);

  // Who "everyone" is for this quiz right now -- same function the results use.
  useEffect(() => {
    // A self quiz isn't a real quiz: no roster to ask about, everything is for this player.
    if (selfStudy) { setQuizRoster(new Set()); return; }
    supabase.rpc("quiz_roster", { p_quiz: quiz.id }).then(({ data }: { data: unknown }) => {
      const ids = ((data ?? []) as any[]).map(r => (typeof r === "string" ? r : r.quiz_roster ?? r.id));
      setQuizRoster(new Set(ids));
    });
  }, [quiz.id]);

  // Everyone who'd get at least one question: the quiz's roster plus
  // anyone a question is assigned to.
  const people = useMemo(() => {
    const ids = new Set<string>(quizRoster ?? []);
    bundle.questions.forEach(q => q.assignee_ids.forEach(id => ids.add(id)));
    return [...ids]
      .map(id => ({ id, name: roster.find(r => r.id === id)?.name ?? "Player" }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [quizRoster, bundle.questions, roster]);

  const questionsFor = (who: string): QuizQuestion[] => bundle.questions.filter(q =>
    who === "everyone"
      ? q.assignee_ids.length === 0
      : q.assignee_ids.includes(who) || (q.assignee_ids.length === 0 && !!quizRoster?.has(who)));

  // Answer order shuffled once per question per run, like the server does.
  const [optionOrder, setOptionOrder] = useState<Record<string, string[]>>({});

  function start() {
    // Multiple choice needs 2+ answers; a tap question has none -- it has a
    // spot instead. (This used to drop every tap question, which is why
    // part 2 of a two-part question never showed in preview.)
    const qs = questionsFor(as).filter(q => q.qtype === "tap_place" ? !!q.correct_point : q.options.length >= 2);
    if (!qs.length) { setInputError("No questions go to that choice."); return; }
    setOrder(qs);
    setOptionOrder(Object.fromEntries(qs.map(q => [q.id, shuffle(q.options.map(o => o.id))])));
    setAnswers([]); setIdx(0); setPicked(null); setFeedback(null); setFinished(false); setReviewing(false);
    setInputError(null);
    setRun(r => r + 1);
    setStarted(true);
    beginQuestion(qs[0]);
  }

  function beginQuestion(q: QuizQuestion) {
    setPicked(null); setTicks([]); setTapPoint(null); setFeedback(null); setInputError(null);
    setReady(!q.visual?.hide_after && !(q.visual?.lead_frames?.length));
    // A film clip: the clock starts when the clip would end (as on the server).
    const clip = q.visual?.clip;
    readyAt.current = Date.now() + (clip ? Math.max(0, clip.end - clip.start) * 1000 : 0);
    setRemaining(quiz.time_limit_seconds ?? null);
  }

  const q = order[idx];

  const radius = TAP_RADIUS[quiz.tap_tolerance ?? "normal"] ?? 50;
  const focusNum = (qq: QuizQuestion) => qq.visual?.frames[0]?.players.find(pl => pl.quizFocus)?.num ?? null;
  // Part 2 of a two-part question draws the action picked in its part 1.
  const part1Action = (qq: QuizQuestion) => {
    const p1 = order.find(x => x.group_id && x.group_id === qq.group_id && x.group_part === 1);
    const a = p1 ? answers.find(x => x.questionId === p1.id) : null;
    return actionFromLabel(p1?.options.find(o => o.id === a?.chosen)?.label);
  };

  function lock(choice: string | null, timedOut: boolean) {
    if (!q || feedback) return;
    const isTap = q.qtype === "tap_place";
    const g = q.qtype === "multi" ? gradeMulti(timedOut ? [] : ticks, q.correct_option_ids) : null;
    const correct = isTap
      ? !timedOut && !!tapPoint && !!q.correct_point && Math.hypot(tapPoint.x - q.correct_point.x, tapPoint.y - q.correct_point.y) <= radius
      : g ? !timedOut && g.exact
      : !timedOut && !!choice && choice === q.correct_option_id;
    const share = timedOut ? 0 : correct ? 1 : g ? g.credit : 0;
    const points = Math.round(speedPoints(Math.max(0, Date.now() - readyAt.current) / 1000, isLongQuestion(q)) * share);
    const a: Answer = { questionId: q.id, chosen: isTap || g ? null : choice, tap: isTap ? tapPoint : null, correct, timedOut, points,
      ...(g ? { ticks, credit: timedOut ? 0 : g.credit } : {}) };
    const next = [...answers, a];
    setAnswers(next);
    if (quiz.feedback_mode === "immediate") { setFeedback(a); return; }
    advance(next);
  }

  function advance(list: Answer[] = answers) {
    if (idx + 1 >= order.length) { setFinished(true); return; }
    setIdx(idx + 1);
    beginQuestion(order[idx + 1]);
    void list;
  }

  // Time limit, started once the answers are showing.
  useEffect(() => {
    if (!started || finished || remaining == null || feedback || !ready || !q) return;
    if (remaining <= 0) { const has = q.qtype === "tap_place" ? !!tapPoint : q.qtype === "multi" ? ticks.length > 0 : !!picked; lock(picked, !has); return; }
    const t = window.setTimeout(() => setRemaining(r => (r == null ? r : r - 1)), 1000);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remaining, feedback, ready, started, finished, idx]);

  // A self quiz goes straight to question 1.
  useEffect(() => {
    if (selfStudy && quizRoster && !started) start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selfStudy, quizRoster]);

  const banner = selfStudy ? (
    <div style={{ ...card, display: "flex", alignItems: "center", gap: 10, marginBottom: 12, padding: "8px 12px" }}>
      <span style={{ fontSize: 12, fontWeight: 700, color: "var(--royal-light, #4a6fe0)" }}>QUIZ MYSELF</span>
      <span style={{ flex: 1, fontSize: 12, color: "var(--muted)" }}>Your answers aren't saved. Coaches see only the time, as film study.</span>
      <button type="button" onClick={onClose} style={{ ...secondaryBtn, padding: "5px 10px", fontSize: 12 }}>Exit</button>
    </div>
  ) : (
    <div style={{ ...card, display: "flex", alignItems: "center", gap: 10, marginBottom: 12, borderColor: "rgba(240,192,64,0.4)", padding: "8px 12px" }}>
      <span style={{ fontSize: 12, fontWeight: 700, color: "var(--gold-text)" }}>PREVIEW</span>
      <span style={{ flex: 1, fontSize: 12, color: "var(--muted)" }}>Nothing is saved — no attempt, no results, no review deck.</span>
      <button type="button" onClick={onClose} style={{ ...secondaryBtn, padding: "5px 10px", fontSize: 12 }}>Exit preview</button>
    </div>
  );

  // ── Setup ──
  if (!started) {
    if (selfStudy) return <div>{banner}{inputError ? <div className="error-msg">{inputError}</div> : <div style={{ fontSize: 13, color: "var(--muted)" }}>Getting your quiz ready…</div>}</div>;
    const count = questionsFor(as).length;
    return (
      <div>
        {banner}
        <div style={card}>
          <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 4 }}>{quiz.title}</div>
          <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 12 }}>
            {quiz.feedback_mode === "immediate" ? "Answers after each question" : "Answers at the end"}
            {quiz.time_limit_seconds ? ` · ${quiz.time_limit_seconds}s per question` : " · No time limit"}
            {quiz.status === "draft" ? " · Draft — players can't see it yet" : ""}
          </div>
          <div style={label}>Preview as</div>
          <select value={as} onChange={e => { setAs(e.target.value); setInputError(null); }}
            style={{ ...inputStyle, width: "100%", marginBottom: 6 }}>
            <option value="everyone">Everyone's questions (nothing assigned)</option>
            {people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 12 }}>
            {quizRoster === null ? "Checking who gets this quiz…" : `${count} question${count === 1 ? "" : "s"}${as === "everyone" ? "" : " for this player"}`}
            {as !== "everyone" && quizRoster && !quizRoster.has(as) ? " — not on this quiz's teams, so only questions assigned to them" : ""}
          </div>
          {inputError && <div className="error-msg">{inputError}</div>}
          <button type="button" onClick={start} disabled={quizRoster === null} style={primaryBtn}>▶ Start preview</button>
        </div>
      </div>
    );
  }

  // ── Review (after finishing) ──
  if (finished && reviewing) {
    return (
      <div>
        {banner}
        {order.map((qq, i) => {
          const a = answers.find(x => x.questionId === qq.id);
          const opts = (optionOrder[qq.id] ?? []).map(id => qq.options.find(o => o.id === id)!).filter(Boolean);
          return (
            <div key={qq.id} style={{ padding: "12px 0", borderTop: "1px solid var(--border)" }}>
              <div style={{ fontSize: 12, color: a?.correct ? "var(--success-text)" : "var(--danger-text)", marginBottom: 4 }}>
                {i + 1}. {a?.correct ? "Correct" : a?.timedOut ? "Time ran out" : "Missed"}
                {qq.qtype === "multi" && a && !a.correct && !a.timedOut && ` — ${multiSummary(a.ticks ?? [], qq.correct_option_ids)}`}
              </div>
              {qq.reveal && (
                <QuizPlayReveal reveal={qq.reveal} tap={a?.tap ?? null} tapNum={focusNum(qq)}
                  target={qq.correct_point ? { point: qq.correct_point, radius } : null} />
              )}
              <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 8 }}>{qq.prompt}</div>
              {qq.qtype === "multi" && opts.map(o => {
                const st = multiState(o.id, a?.ticks ?? [], qq.correct_option_ids);
                return <div key={o.id} style={{ ...optionStyle(st), cursor: "default" }}>{multiBox(st, (a?.ticks ?? []).includes(o.id))}{o.label}</div>;
              })}
              {qq.qtype !== "multi" && opts.map(o => (
                <div key={o.id} style={{ ...optionStyle(o.id === qq.correct_option_id ? "right" : o.id === a?.chosen ? "wrong" : "idle"), cursor: "default" }}>
                  {o.label}{o.id === a?.chosen && <span style={{ fontSize: 11, marginLeft: 8, opacity: 0.8 }}>(your answer)</span>}
                </div>
              ))}
              {qq.explanation && <div style={{ fontSize: 13, color: "var(--muted)" }}>{qq.explanation}</div>}
            </div>
          );
        })}
        <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
          {selfStudy ? (
            <>
              <button type="button" onClick={selfStudy.onNew} style={primaryBtn}>New quiz, same picks</button>
              <button type="button" onClick={start} style={secondaryBtn}>Same questions again</button>
              <button type="button" onClick={onClose} style={secondaryBtn}>Done</button>
            </>
          ) : (
            <>
              <button type="button" onClick={() => setStarted(false)} style={primaryBtn}>Preview again</button>
              <button type="button" onClick={onClose} style={secondaryBtn}>Done</button>
            </>
          )}
        </div>
      </div>
    );
  }

  // ── Score ──
  if (finished) {
    const right = answers.filter(a => a.correct).length;
    return (
      <div>
        {banner}
        <div style={{ textAlign: "center", padding: "12px 0" }}>
          <div style={{ fontSize: 13, color: "var(--muted)" }}>{quiz.title}</div>
          <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 48, color: "var(--title)", lineHeight: 1.1, margin: "10px 0" }}>
            {right} / {answers.length}
          </div>
          <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 6 }}>
            {formatPoints(answers.reduce((n, a) => n + a.points, 0))} points{selfStudy ? " — just for fun" : ""}
          </div>
          <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 16 }}>
            {selfStudy ? "Only you see this score. It isn't saved." : "Not saved. A player would see their score and missed questions here."}
          </div>
          <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
            <button type="button" onClick={() => setReviewing(true)} style={primaryBtn}>See answers</button>
            {selfStudy ? (
              <>
                <button type="button" onClick={selfStudy.onNew} style={secondaryBtn}>New quiz, same picks</button>
                <button type="button" onClick={onClose} style={secondaryBtn}>Change picks</button>
              </>
            ) : (
              <button type="button" onClick={() => setStarted(false)} style={secondaryBtn}>Preview again</button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // ── A question ──
  if (!q) return null;
  const opts = (optionOrder[q.id] ?? []).map(id => q.options.find(o => o.id === id)!).filter(Boolean);
  const multi = q.qtype === "multi";
  const stateOf = (id: string) => {
    if (multi) return multiState(id, ticks, feedback ? q.correct_option_ids : null);
    if (feedback) {
      if (id === q.correct_option_id) return "right";
      if (id === feedback.chosen) return "wrong";
      return "idle";
    }
    return id === picked ? "picked" : "idle";
  };

  return (
    <div>
      {banner}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
        <span style={{ fontSize: 13, color: "var(--muted)" }}>{quiz.title}</span>
        <span style={{ fontSize: 13, color: "var(--muted)" }}>
          {remaining != null && !feedback && ready && (
            <span style={{ marginRight: 10, color: remaining <= 5 ? "var(--danger-text)" : "var(--text)", fontWeight: 600 }}>⏱ {Math.max(0, remaining)}s</span>
          )}
          {answers.length > 0 && quiz.feedback_mode === "immediate" && <span style={{ marginRight: 10 }}>{formatPoints(answers.reduce((n, a) => n + a.points, 0))} pts</span>}
          {idx + 1} of {order.length}
        </span>
      </div>
      <div style={{ height: 6, borderRadius: 3, background: "var(--surface2)", overflow: "hidden", marginBottom: 16 }}>
        <div style={{ width: `${Math.round(((idx + 1) / order.length) * 100)}%`, height: "100%", background: "var(--royal-light)" }} />
      </div>

      {q.visual && !(feedback && q.reveal) && (
        <QuizPlayVisual key={`${q.id}-${run}`} visual={q.visual} onReady={() => { setReady(true); if (!q.visual?.clip) readyAt.current = Date.now(); }}
          {...(q.qtype === "tap_place" ? {
            tap: tapPoint,
            onTap: (p: TapPoint) => { setTapPoint(p); setInputError(null); },
            tapNum: focusNum(q),
            tapAction: q.visual?.part?.n === 2 ? part1Action(q) : undefined,
          } : {})} />
      )}
      {feedback && q.reveal && (
        <QuizPlayReveal reveal={q.reveal} tap={feedback.tap} tapNum={focusNum(q)}
          tapAction={q.visual?.part?.n === 2 ? part1Action(q) : q.visual?.tap_action ?? null}
          target={q.correct_point ? { point: q.correct_point, radius } : null} />
      )}

      {scoutSectionOf(q.family) && (
        <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.4, textTransform: "uppercase", color: "var(--muted)", marginBottom: 4 }}>
          {SCOUT_SECTION_LABEL[scoutSectionOf(q.family)!]}
        </div>
      )}
      <div style={{ fontSize: 17, fontWeight: 600, lineHeight: 1.4, marginBottom: multi ? 4 : 14 }}>{q.prompt}</div>
      {multi && <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 12 }}>☑ Check all that apply — each right one counts, a wrong tick cancels one out.</div>}

      {ready && opts.map(o => (
        <button key={o.id} type="button" disabled={!!feedback} aria-pressed={multi ? ticks.includes(o.id) : undefined}
          onClick={() => {
            setInputError(null);
            if (multi) setTicks(t => (t.includes(o.id) ? t.filter(x => x !== o.id) : [...t, o.id]));
            else setPicked(o.id);
          }} style={optionStyle(stateOf(o.id))}>
          {multi && multiBox(stateOf(o.id), ticks.includes(o.id))}{o.label}
        </button>
      ))}
      {inputError && <div style={{ fontSize: 13, color: "var(--danger-text)", margin: "2px 0 8px" }}>{inputError}</div>}

      {feedback ? (
        <>
          <div style={{
            borderRadius: 10, padding: "10px 12px", margin: "6px 0 12px", fontSize: 13,
            background: feedback.correct ? "rgba(40,180,80,0.15)" : "rgba(220,50,50,0.15)",
            color: feedback.correct ? "var(--success-text)" : "var(--danger-text)",
          }}>
            {feedback.points > 0 && <span style={{ float: "right", fontWeight: 800, fontSize: 15 }}>+{formatPoints(feedback.points)}</span>}
            <strong>{feedback.correct ? "Correct." : feedback.timedOut ? "Time's up." : "Not quite."}</strong>
            {multi && !feedback.correct && !feedback.timedOut && ` ${multiSummary(ticks, q.correct_option_ids)}${q.correct_option_ids.some(id => !ticks.includes(id)) ? " The dashed ones were right too." : ""}`}
            {q.explanation ? ` ${q.explanation}` : ""}
          </div>
          <button type="button" onClick={() => advance()} style={{ ...primaryBtn, width: "100%", padding: "11px 16px" }}>
            {idx + 1 >= order.length ? "See the score" : "Next question"}
          </button>
        </>
      ) : ready && (
        <button type="button"
          onClick={() => {
            if (q.qtype === "tap_place") { if (!tapPoint) { setInputError("Tap the court first."); return; } lock(null, false); return; }
            if (multi) { if (!ticks.length) { setInputError("Tick at least one answer."); return; } lock(null, false); return; }
            if (!picked) { setInputError("Pick an answer first."); return; } lock(picked, false);
          }}
          style={{ ...primaryBtn, width: "100%", padding: "11px 16px", marginTop: 4 }}>
          {idx + 1 === order.length ? "Submit answer" : "Lock in answer"}
        </button>
      )}
    </div>
  );
}
