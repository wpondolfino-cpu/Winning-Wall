// src/components/quizzes/CopyFromQuiz.tsx
// ⧉ Copy from another quiz (draft quizzes only). Pick a quiz, tick its
// questions, then either:
//   Copy questions   -- they come over exactly as they are, at the bottom.
//   Use diagram      -- only the drawing comes over, and the play-question
//                       picker opens on it to ask a new kind of question.
// Copies aren't linked: changing one later leaves the others alone. The
// parts of a two-part question are ticked together.

import { useEffect, useMemo, useState } from "react";
import {
  QuizBundle, QuizListItem, QuizQuestion, getQuizBundle, getQuizzesToCopyFrom, copyQuestionsInto, diagramAsPlay,
} from "../../lib/quizzes";
import type { Play } from "../../lib/plays";
import { QuizPlayVisual } from "./QuizPlayVisual";
import { card, label, primaryBtn, secondaryBtn } from "./quizStyles";
import { inputStyle } from "../../lib/inputStyle";

interface Props {
  quizId: string;
  existing: QuizQuestion[];
  onCopied: (count: number) => Promise<void>;
  onUseDiagram: (play: Play) => void;
  onCancel: () => void;
}

export default function CopyFromQuiz({ quizId, existing, onCopied, onUseDiagram, onCancel }: Props) {
  const [quizzes, setQuizzes] = useState<QuizListItem[] | null>(null);
  const [sourceId, setSourceId] = useState("");
  const [source, setSource] = useState<QuizBundle | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [keepWho, setKeepWho] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { getQuizzesToCopyFrom(quizId).then(setQuizzes).catch(() => setQuizzes([])); }, [quizId]);
  useEffect(() => {
    setSource(null); setPicked(new Set()); setError(null);
    if (!sourceId) return;
    getQuizBundle(sourceId).then(setSource).catch(e => setError(e?.message ?? "Couldn't open that quiz."));
  }, [sourceId]);

  const questions = source?.questions ?? [];
  /** A question and, for a two-part one, its other part. */
  const unitOf = (q: QuizQuestion) => (q.group_id ? questions.filter(x => x.group_id === q.group_id) : [q]);
  function toggle(q: QuizQuestion) {
    setPicked(prev => {
      const next = new Set(prev);
      const on = !next.has(q.id);
      for (const x of unitOf(q)) { if (on) next.add(x.id); else next.delete(x.id); }
      return next;
    });
  }
  const chosen = questions.filter(q => picked.has(q.id));
  const units = useMemo(() => new Set(chosen.map(q => q.group_id ?? q.id)).size, [chosen]);
  const oneWithCourt = units === 1 && chosen.some(q => q.visual || q.diagram);

  async function copy() {
    if (!chosen.length) return;
    setBusy(true); setError(null);
    try { await copyQuestionsInto(quizId, existing, chosen, keepWho); setPicked(new Set()); await onCopied(units); }
    catch (e: any) { setError(e?.message ?? "Couldn't copy those questions."); }
    finally { setBusy(false); }
  }
  async function useDiagram() {
    const q = chosen.find(x => x.diagram) ?? chosen.find(x => x.visual);
    if (!q) return;
    setBusy(true); setError(null);
    const play = await diagramAsPlay(q).catch(() => null);
    setBusy(false);
    if (!play) { setError("That question doesn't have a drawing to reuse."); return; }
    onUseDiagram(play);
  }

  const name = (it: QuizListItem) =>
    `${it.quiz.title || "Untitled quiz"}${it.quiz.version > 1 ? ` (v${it.quiz.version})` : ""} · ${it.questionCount} question${it.questionCount === 1 ? "" : "s"}${it.quiz.status === "draft" ? " · draft" : ""}`;

  return (
    <div style={{ ...card, border: "1px solid var(--royal-light)", marginTop: 8 }}>
      <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 4 }}>Copy from another quiz</div>
      <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 8 }}>
        Copies aren't linked -- changing one later doesn't change the other.
      </div>
      {error && <div className="error-msg">{error}</div>}
      <div style={label}>Quiz</div>
      <select value={sourceId} onChange={e => setSourceId(e.target.value)} style={{ ...inputStyle, width: "100%", marginBottom: 10 }}>
        <option value="">{quizzes === null ? "Loading quizzes…" : quizzes.length ? "Pick a quiz…" : "No other quizzes yet"}</option>
        {(quizzes ?? []).map(it => <option key={it.quiz.id} value={it.quiz.id}>{name(it)}</option>)}
      </select>

      {sourceId && !source && !error && <div style={{ fontSize: 13, color: "var(--muted)" }}>Loading questions…</div>}
      {source && questions.length === 0 && <div style={{ fontSize: 13, color: "var(--muted)" }}>That quiz has no questions.</div>}
      {source && questions.length > 0 && (
        <div style={{ maxHeight: 420, overflowY: "auto", borderTop: "1px solid var(--border)" }}>
          {questions.map((q, i) => (
            <label key={q.id} className="cq-row"
              style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 2px", borderBottom: "1px solid var(--border)", cursor: "pointer" }}>
              <input type="checkbox" checked={picked.has(q.id)} onChange={() => toggle(q)} style={{ width: 18, height: 18, flexShrink: 0 }} />
              {q.visual ? (
                <div style={{ width: 96, flexShrink: 0, pointerEvents: "none" }}><QuizPlayVisual visual={{ ...q.visual, hide_after: false, lead_frames: [] }} compact /></div>
              ) : <div style={{ width: 96, flexShrink: 0, fontSize: 11, color: "var(--muted)", textAlign: "center" }}>No court</div>}
              <span style={{ flex: 1, minWidth: 0, fontSize: 13 }}>
                <span style={{ color: "var(--muted)", marginRight: 6 }}>{i + 1}.</span>
                {q.prompt}
                {q.group_part && <span style={{ fontSize: 11, color: "var(--gold-text)" }}> · part {q.group_part} of 2</span>}
              </span>
            </label>
          ))}
        </div>
      )}

      {chosen.length > 0 && (
        <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12, color: "var(--muted)", marginTop: 10 }}>
          <input type="checkbox" checked={keepWho} onChange={e => setKeepWho(e.target.checked)} />
          Keep who each question goes to (off: they go to everyone in this quiz)
        </label>
      )}

      <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
        <button type="button" onClick={copy} disabled={busy || !chosen.length} style={{ ...primaryBtn, opacity: chosen.length ? 1 : 0.5 }}>
          {busy ? "Working…" : chosen.length ? `Copy ${units} question${units === 1 ? "" : "s"}` : "Copy questions"}
        </button>
        <button type="button" onClick={useDiagram} disabled={busy || !oneWithCourt} title={oneWithCourt ? "" : "Tick one question with a court"}
          style={{ ...secondaryBtn, opacity: oneWithCourt ? 1 : 0.5 }}>Use diagram for a new question</button>
        <button type="button" onClick={onCancel} style={secondaryBtn}>Cancel</button>
      </div>
    </div>
  );
}
