// src/components/quizzes/QuizResults.tsx
// The coach's results for one published quiz version: who's done it,
// how the team did per question, and re-teach flags with an "Add to next
// practice" action.

import { useEffect, useState, useCallback } from "react";
import {
  QuizBundle, QuizResults as Results, getQuizResults, addToNextPractice, formatSeconds, qtypeLabel, QType,
  awardDueQuizPlaces, awardQuizPlaces, getQuizClosesAt, formatPoints, placeLabel,
} from "../../lib/quizzes";
import { formatDateOnly } from "../../lib/schedule";
import QuizAttemptReview from "./QuizAttemptReview";
import { card, pill, sectionTitle, smallBtn, secondaryBtn } from "./quizStyles";

interface Props {
  bundle: QuizBundle;
}

export default function QuizResults({ bundle }: Props) {
  const [results, setResults] = useState<Results | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<Record<string, string>>({});   // flag key -> practice date
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [openPlayer, setOpenPlayer] = useState<string | null>(null);
  const [reviewAttemptId, setReviewAttemptId] = useState<string | null>(null);
  const showTime = bundle.quiz.show_time_to_coaches;
  // Top 3 in-season leaderboard points (SQL 251): when the quiz closes, or the coach's button.
  const [closesAt, setClosesAt] = useState<string | null | undefined>(undefined);
  const [awarding, setAwarding] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      // Anything that closed gets its places first, so they show here.
      await awardDueQuizPlaces();
      const [r, c] = await Promise.all([getQuizResults(bundle), getQuizClosesAt(bundle.quiz.id).catch(() => undefined)]);
      setResults(r);
      setClosesAt(c);
    }
    catch (e: any) { setError(e?.message ?? "Couldn't load results."); }
  }, [bundle]);

  async function award() {
    if (!window.confirm("Give out in-season leaderboard points now? 1st gets 3, 2nd gets 2, 3rd gets 1, from each player's first try. Anyone who hasn't finished misses out, and this can't be undone.")) return;
    setAwarding(true); setError(null);
    try { await awardQuizPlaces(bundle.quiz.id); await load(); }
    catch (e: any) { setError(e?.message ?? "Couldn't give out the places."); }
    finally { setAwarding(false); }
  }

  useEffect(() => { load(); }, [load]);

  async function addFlag(key: string, labelText: string, missed: number, answered: number, questionId: string | null) {
    setBusyKey(key);
    setError(null);
    try {
      const text = `Re-teach (${bundle.quiz.title}): ${labelText} — ${missed} of ${answered} missed`;
      const date = await addToNextPractice(bundle.quiz.game_id, text, questionId, bundle.quiz.roster_ids);
      setAdded(a => ({ ...a, [key]: date }));
    } catch (e: any) {
      setError(e?.message ?? "Couldn't add it to a practice.");
    } finally {
      setBusyKey(null);
    }
  }

  if (reviewAttemptId) {
    return <QuizAttemptReview attemptId={reviewAttemptId} onClose={() => setReviewAttemptId(null)} />;
  }
  if (!results) {
    return <div style={{ padding: 12, color: "var(--muted)", fontSize: 13 }}>{error ?? "Loading results…"}</div>;
  }

  const metrics: [string, string][] = [
    ["Submitted", `${results.submittedCount} of ${results.rosterCount}`],
    ["Average score", results.averagePct == null ? "—" : `${results.averagePct}%`],
  ];
  if (showTime) metrics.push(["Average time", formatSeconds(results.averageSeconds)]);

  return (
    <div>
      {error && <div className="error-msg">{error}</div>}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 10, marginBottom: 6 }}>
        {metrics.map(([k, v]) => (
          <div key={k} style={{ background: "var(--surface2)", borderRadius: 10, padding: "10px 12px" }}>
            <div style={{ fontSize: 11, color: "var(--muted)" }}>{k}</div>
            <div style={{ fontSize: 22, fontWeight: 700 }}>{v}</div>
          </div>
        ))}
      </div>
      <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 4 }}>
        Team numbers use each player's first finished attempt.
        <button type="button" onClick={load} style={{ ...smallBtn, marginLeft: 8 }}>↻ Refresh</button>
      </div>

      {/* ── Re-teach ── */}
      <div style={sectionTitle}>Re-teach</div>
      {results.flags.length === 0 ? (
        <div style={{ fontSize: 13, color: "var(--muted)" }}>
          Nothing flagged. A question is flagged when at least half the players who answered it missed it,
          once enough of them have finished.
        </div>
      ) : results.flags.map(f => (
        <div key={f.key} style={{ ...card, display: "flex", alignItems: "center", gap: 10, marginBottom: 8,
          borderColor: "rgba(220,50,50,0.35)" }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 13, fontWeight: 600 }}>{f.label}</div>
            <div style={{ fontSize: 12, color: "var(--danger-text)" }}>{f.missed} of {f.answered} missed — cover it in pregame or at the next practice</div>
          </div>
          {added[f.key] ? (
            <span style={pill("good")}>Added to {formatDateOnly(added[f.key], { weekday: "short", month: "short", day: "numeric" })}</span>
          ) : (
            <button type="button" disabled={busyKey === f.key} onClick={() => addFlag(f.key, f.label, f.missed, f.answered, f.questionId)}
              style={secondaryBtn}>
              {busyKey === f.key ? "Adding…" : "Add to next practice"}
            </button>
          )}
        </div>
      ))}

      {/* ── By question type (play quizzes) ── */}
      {(() => {
        const typeOf = new Map(bundle.questions.map(q => [q.id, q.qtype]));
        const totals = new Map<QType, { answered: number; correct: number }>();
        for (const r of results.questions) {
          const t = typeOf.get(r.questionId);
          if (!t) continue;
          const cur = totals.get(t) ?? { answered: 0, correct: 0 };
          totals.set(t, { answered: cur.answered + r.answered, correct: cur.correct + r.correct });
        }
        if (totals.size === 0) return null;
        return (
          <>
            <div style={sectionTitle}>By question type</div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 }}>
              {[...totals.entries()].map(([t, v]) => {
                const pct = v.answered ? Math.round((v.correct / v.answered) * 100) : null;
                const color = pct == null ? "var(--muted)" : pct >= 80 ? "var(--success-text)" : pct >= 60 ? "var(--gold-text)" : "var(--danger-text)";
                return (
                  <div key={t} style={{ background: "var(--surface2)", borderRadius: 10, padding: "10px 12px" }}>
                    <div style={{ fontSize: 11, color: "var(--muted)" }}>{bundle.quiz.scout_sheet_id && t === "name_play" ? "Name that set" : qtypeLabel(t)}</div>
                    <div style={{ fontSize: 22, fontWeight: 700, color }}>{pct == null ? "—" : `${pct}%`}</div>
                    <div style={{ fontSize: 11, color: "var(--muted)" }}>{v.answered} answer{v.answered === 1 ? "" : "s"}</div>
                  </div>
                );
              })}
            </div>
          </>
        );
      })()}

      {/* ── Per question ── */}
      <div style={sectionTitle}>Question breakdown</div>
      {results.questions.map(q => {
        const pct = q.answered ? Math.round((q.correct / q.answered) * 100) : null;
        const color = pct == null ? "var(--muted)" : pct >= 80 ? "var(--success-text)" : pct >= 60 ? "var(--gold-text)" : "var(--danger-text)";
        return (
          <div key={q.questionId} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 0", borderTop: "1px solid var(--border)" }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13 }}>{q.prompt}</div>
              <div style={{ fontSize: 11, color: "var(--muted)" }}>
                {q.assigned ? `Assigned · ${q.sentTo} player${q.sentTo === 1 ? "" : "s"}` : "Everyone"} · {q.answered} answered
              </div>
            </div>
            <div style={{ width: 90, height: 6, borderRadius: 3, background: "var(--surface)", overflow: "hidden", flexShrink: 0 }}>
              <div style={{ width: `${pct ?? 0}%`, height: "100%", background: color }} />
            </div>
            <div style={{ width: 40, textAlign: "right", fontSize: 13, color, flexShrink: 0 }}>{pct == null ? "—" : `${pct}%`}</div>
          </div>
        );
      })}

      {/* ── Players ── */}
      <div style={sectionTitle}>Players</div>
      {bundle.quiz.status !== "draft" && (() => {
        const placed = results.players.filter(p => p.place).sort((a, b) => a.place!.place - b.place!.place);
        const closes = closesAt ? new Date(closesAt) : null;
        return (
          <div style={{ ...card, fontSize: 12, marginBottom: 8, padding: "8px 12px" }}>
            {placed.length > 0 ? (
              <>🏆 In-season leaderboard points given out: {placed.map(p => `${placeLabel(p.place!.place)} ${p.name} (+${p.place!.wwPoints})`).join(" · ")}</>
            ) : closes && closes > new Date() ? (
              <>🏆 Top 3 get in-season leaderboard points (3, 2, 1) when the quiz closes: {closes.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}. Ranked by each player's first try.</>
            ) : closesAt === null ? (
              <span style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span style={{ flex: 1, minWidth: 180 }}>🏆 No due date, so you choose when the top 3 get in-season leaderboard points (3, 2, 1).</span>
                <button type="button" onClick={award} disabled={awarding || results.submittedCount === 0} style={smallBtn}>{awarding ? "Giving out…" : "Award places"}</button>
              </span>
            ) : closes ? (
              <>🏆 The quiz closed — no one placed.</>
            ) : null}
            <div style={{ color: "var(--muted)", marginTop: 2 }}>Players only ever see their own points.</div>
          </div>
        );
      })()}
      {results.players.map(p => {
        const done = p.attempts.filter(a => a.submittedAt);
        const latest = done[done.length - 1];
        const kind = p.status === "submitted" ? "good" : p.status === "in_progress" ? "warn" : "bad";
        const text = p.status === "submitted" ? "Submitted" : p.status === "in_progress" ? "In progress" : "Not started";
        return (
          <div key={p.playerId} style={{ borderTop: "1px solid var(--border)" }}>
            <div onClick={() => setOpenPlayer(openPlayer === p.playerId ? null : p.playerId)}
              style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 0", cursor: done.length ? "pointer" : "default" }}>
              <span style={{ flex: 1, fontSize: 13 }}>
                {p.name}
                {p.place && <span style={{ marginLeft: 6, fontSize: 11, color: "var(--gold-text)" }}>🏆 {placeLabel(p.place.place)} +{p.place.wwPoints}</span>}
              </span>
              {latest?.points != null && <span style={{ fontSize: 12, color: "var(--muted)" }}>{formatPoints(latest.points)} pts</span>}
              <span style={pill(kind)}>{text}</span>
              <span style={{ width: 48, textAlign: "right", fontSize: 13 }}>{latest ? `${latest.correct ?? 0}/${latest.total}` : "—"}</span>
              {showTime && <span style={{ width: 44, textAlign: "right", fontSize: 12, color: "var(--muted)" }}>{formatSeconds(latest?.seconds)}</span>}
            </div>
            {openPlayer === p.playerId && done.length > 0 && (
              <div style={{ padding: "0 0 10px 10px" }}>
                {p.attempts.map(a => (
                  <div key={a.id} style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 12, padding: "3px 0", color: "var(--muted)" }}>
                    <span style={{ flex: 1 }}>Attempt {a.attemptNo}{a.submittedAt ? "" : " (in progress)"}</span>
                    {a.submittedAt && <span>{a.correct ?? 0}/{a.total}</span>}
                    {a.submittedAt && a.points != null && <span>{formatPoints(a.points)} pts</span>}
                    {showTime && a.submittedAt && <span>{formatSeconds(a.seconds)}</span>}
                    {a.submittedAt && <button type="button" onClick={() => setReviewAttemptId(a.id)} style={smallBtn}>Answers</button>}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
