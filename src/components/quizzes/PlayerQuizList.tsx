// src/components/quizzes/PlayerQuizList.tsx
// A player's quizzes. Two uses:
//   - the Quizzes page in More (no scoutSheetId): review deck, To do, Done;
//   - a scout sheet's Quiz tab (scoutSheetId): just that sheet's quiz.
// Taking, reviewing and the deck open in place.

import { useCallback, useEffect, useState } from "react";
import { MyQuiz, getMyQuizzes, getReviewDeckCount, awardDueQuizPlaces, getMyQuizPoints, MyQuizPlace, formatPoints, placeLabel } from "../../lib/quizzes";
import { isNoConnection } from "../../lib/offlineSignIn";
import { formatDateOnly } from "../../lib/schedule";
import QuizTaker from "./QuizTaker";
import QuizAttemptReview from "./QuizAttemptReview";
import ReviewDeck from "./ReviewDeck";
import SelfQuizBuilder from "./SelfQuizBuilder";
import ScoutSelfQuiz from "./ScoutSelfQuiz";
import MyFilmStudy from "./MyFilmStudy";
import { card, pill, primaryBtn, secondaryBtn, sectionTitle } from "./quizStyles";

interface Props {
  /** Only this sheet's quiz (inside a scout sheet). Omit for the full Quizzes page. */
  scoutSheetId?: string;
  /** Only this playbook's quizzes (at the top of a playbook). Shows nothing when there are none. */
  playbookId?: string;
}

function tipLabel(q: MyQuiz): string | null {
  if (q.kind === "standalone") {
    if (!q.due_at) return null;
    return `Due ${new Date(q.due_at).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}`;
  }
  if (!q.game_date) return null;
  const day = formatDateOnly(q.game_date, { weekday: "short", month: "short", day: "numeric" });
  if (!q.tip_time) return `Before the game · ${day}`;
  const [h, m] = q.tip_time.split(":").map(Number);
  return `Before tip-off · ${day} ${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

export default function PlayerQuizList({ scoutSheetId, playbookId }: Props) {
  const [quizzes, setQuizzes] = useState<MyQuiz[] | null>(null);
  const [deckCount, setDeckCount] = useState(0);
  // Points per finished attempt, and top-3 places (SQL 251).
  const [attemptPoints, setAttemptPoints] = useState<Record<string, number>>({});
  const [places, setPlaces] = useState<MyQuizPlace[]>([]);
  const [taking, setTaking] = useState<MyQuiz | null>(null);
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [deckOpen, setDeckOpen] = useState(false);
  // Quiz myself: a practice quiz the player builds; nothing saved.
  const [selfOpen, setSelfOpen] = useState(false);
  const [scoutSelfOpen, setScoutSelfOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // No connection: coaches' quizzes are graded on the server, so they wait;
  // Quiz myself works from the plays saved on this device.
  const [offlineNote, setOfflineNote] = useState(false);

  const load = useCallback(async () => {
    try {
      const filtered = !!(scoutSheetId || playbookId);
      // Quizzes that have closed give out their places first.
      await awardDueQuizPlaces();
      const [list, n, pts] = await Promise.all([getMyQuizzes(), filtered ? Promise.resolve(0) : getReviewDeckCount(), getMyQuizPoints()]);
      setAttemptPoints(pts.attempts);
      setPlaces(pts.places);
      setQuizzes(scoutSheetId ? list.filter(q => q.scout_sheet_id === scoutSheetId)
        : playbookId ? list.filter(q => q.playbook_id === playbookId)
        : list);
      setDeckCount(n);
      setOfflineNote(false);
    } catch (e: any) {
      if (isNoConnection(e)) { setQuizzes([]); setDeckCount(0); setOfflineNote(true); return; }
      setError(e?.message ?? "Couldn't load your quizzes.");
    }
  }, [scoutSheetId, playbookId]);

  useEffect(() => { load(); }, [load]);

  const close = () => { setTaking(null); setReviewId(null); setDeckOpen(false); load(); };

  if (taking) return <QuizTaker quizId={taking.quiz_id} title={taking.title} onClose={close} />;
  if (reviewId) return <QuizAttemptReview attemptId={reviewId} onClose={close} />;
  if (deckOpen) return <ReviewDeck onClose={close} />;
  if (scoutSelfOpen) return <ScoutSelfQuiz scoutSheetId={scoutSheetId} onClose={() => setScoutSelfOpen(false)} />;
  if (selfOpen) return <SelfQuizBuilder initialPlaybookId={playbookId} onClose={() => setSelfOpen(false)} />;

  if (error) return <div className="error-msg">{error}</div>;
  if (!quizzes) return <div style={{ padding: 12, color: "var(--muted)", fontSize: 13 }}>Loading…</div>;

  const isDone = (q: MyQuiz) => q.attempts.some(a => a.submitted_at) && !q.attempts.some(a => !a.submitted_at);
  const todo = quizzes.filter(q => !isDone(q));
  const done = quizzes.filter(isDone);

  const placeOf = (q: MyQuiz) => places.find(p => p.quiz_id === q.quiz_id) ?? null;
  // Places from the last two weeks get a notice at the top.
  const recentPlaces = places.filter(p => Date.now() - new Date(p.awarded_at).getTime() < 14 * 86400000);
  const placeNotice = recentPlaces.length > 0 && (
    <div style={{ ...card, marginBottom: 8, borderColor: "rgba(186,117,23,0.5)", background: "rgba(240,192,64,0.10)", fontSize: 13, lineHeight: 1.45 }}>
      {recentPlaces.map(p => (
        <div key={p.quiz_id}>🏆 You finished <strong>{placeLabel(p.place)}</strong> on {p.title} — <strong>+{p.ww_points} in-season leaderboard point{p.ww_points === 1 ? "" : "s"}</strong></div>
      ))}
    </div>
  );

  const row = (q: MyQuiz) => {
    const finished = q.attempts.filter(a => a.submitted_at);
    const open = q.attempts.find(a => !a.submitted_at);
    const latest = finished[finished.length - 1];
    const due = tipLabel(q);
    return (
      <div key={q.quiz_id} style={{ ...card, marginBottom: 8 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
              {!scoutSheetId && !playbookId && (
                <span style={pill(q.kind === "scout" ? "info" : q.kind === "plays" ? "warn" : q.kind === "review" ? "good" : "plain")}>
                  {q.kind === "scout" ? "Scout" : q.kind === "plays" ? "Plays" : q.kind === "review" ? "Game review" : "Quiz"}
                </span>
              )}
              <span style={{ fontSize: 14, fontWeight: 600 }}>{q.title}</span>
            </div>
            <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>
              {q.question_count} question{q.question_count === 1 ? "" : "s"}
              {q.time_limit_seconds ? ` · ${q.time_limit_seconds}s each` : ""}
              {due ? ` · ${due}` : ""}
            </div>
          </div>
          {placeOf(q) && <span style={pill("warn")}>🏆 {placeLabel(placeOf(q)!.place)}</span>}
          {latest && attemptPoints[latest.id] != null && <span style={{ fontSize: 12, color: "var(--muted)" }}>{formatPoints(attemptPoints[latest.id])} pts</span>}
          {latest
            ? <span style={pill("good")}>{latest.correct_count ?? 0}/{latest.total_count}</span>
            : open ? <span style={pill("warn")}>In progress</span>
            : <span style={pill("info")}>New</span>}
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
          {open && <button type="button" onClick={() => setTaking(q)} style={primaryBtn}>Resume</button>}
          {!open && !latest && <button type="button" onClick={() => setTaking(q)} style={primaryBtn}>Start quiz</button>}
          {latest && <button type="button" onClick={() => setReviewId(latest.id)} style={secondaryBtn}>See answers</button>}
          {!open && latest && q.allow_retakes && <button type="button" onClick={() => setTaking(q)} style={secondaryBtn}>Retake</button>}
        </div>
      </div>
    );
  };

  // At the top of a playbook: its quizzes, and Quiz myself with this playbook ticked.
  if (playbookId) {
    return (
      <div style={{ marginBottom: 12 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
          <span style={{ fontSize: 12, color: "var(--muted)", flex: 1 }}>📝 Test yourself on this playbook</span>
          <button type="button" onClick={() => setSelfOpen(true)} style={{ ...secondaryBtn, padding: "5px 10px", fontSize: 12 }}>🎯 Quiz myself</button>
        </div>
        {quizzes.map(row)}
      </div>
    );
  }

  // Inside a scout sheet: just that quiz.
  if (scoutSheetId) {
    return (
      <div>
        {quizzes.length === 0
          ? <div style={{ fontSize: 13, color: "var(--muted)", padding: "8px 0" }}>No quiz from your coach for this scout yet.</div>
          : quizzes.map(row)}
        <div style={{ ...card, display: "flex", alignItems: "center", gap: 10, marginTop: 8 }}>
          <span style={{ fontSize: 20 }}>🎯</span>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 14, fontWeight: 600 }}>Quiz myself on this scout</div>
            <div style={{ fontSize: 12, color: "var(--muted)" }}>Practice your matchup, their offense, defense, specials and our keys. Not saved — the time counts as film study.</div>
          </div>
          <button type="button" onClick={() => setScoutSelfOpen(true)} style={secondaryBtn}>Start</button>
        </div>
      </div>
    );
  }

  // The Quizzes page.
  return (
    <div>
      {placeNotice}
      {offlineNote && (
        <div style={{ ...card, marginBottom: 8, borderColor: "rgba(186,117,23,0.5)", background: "rgba(240,192,64,0.10)", fontSize: 13, lineHeight: 1.45 }}>
          📴 No connection. Quizzes from your coaches are checked as you answer, so they need wifi or data. Quiz myself works offline with your saved playbooks.
        </div>
      )}
      {!offlineNote && <div style={{ ...card, display: "flex", alignItems: "center", gap: 10, marginBottom: 4,
        background: deckCount ? "rgba(37,80,212,0.12)" : "var(--surface2)", borderColor: deckCount ? "var(--royal-light)" : "var(--border)" }}>
        <span style={{ fontSize: 20 }}>🃏</span>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 14, fontWeight: 600 }}>Review deck</div>
          <div style={{ fontSize: 12, color: "var(--muted)" }}>
            {deckCount ? `${deckCount} missed question${deckCount === 1 ? "" : "s"} to get right` : "All clear. Missed quiz questions show up here."}
          </div>
        </div>
        {deckCount > 0 && <button type="button" onClick={() => setDeckOpen(true)} style={primaryBtn}>Practice</button>}
      </div>}

      <div style={{ marginTop: 8 }}><MyFilmStudy /></div>
      <div style={{ ...card, display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
        <span style={{ fontSize: 20 }}>🎯</span>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 14, fontWeight: 600 }}>Quiz myself</div>
          <div style={{ fontSize: 12, color: "var(--muted)" }}>Build your own quiz from your playbooks or a scout. The time counts as film study.</div>
        </div>
        <span style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
          <button type="button" onClick={() => setSelfOpen(true)} style={secondaryBtn}>Playbooks</button>
          {!offlineNote && <button type="button" onClick={() => setScoutSelfOpen(true)} style={secondaryBtn}>Scout</button>}
        </span>
      </div>

      {!offlineNote && <div style={sectionTitle}>To do</div>}
      {!offlineNote && (todo.length ? todo.map(row) : <div style={{ fontSize: 13, color: "var(--muted)" }}>Nothing to do right now.</div>)}

      {done.length > 0 && (
        <>
          <div style={sectionTitle}>Done</div>
          {done.map(row)}
        </>
      )}
    </div>
  );
}
