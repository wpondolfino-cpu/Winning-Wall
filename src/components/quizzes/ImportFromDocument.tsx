// src/components/quizzes/ImportFromDocument.tsx
// 📄 From a document (draft quizzes). Upload a Word or text file, or paste
// text, say what's in it, and review the questions before adding them.
// No AI: terms become questions by rule, and written questions are read
// as written (lib/quizImport.ts). Nothing is added until "Add to quiz".

import { useMemo, useRef, useState } from "react";
import type { QuestionDraft } from "../../lib/quizzes";
import {
  readDocumentText, parseTerms, termsToQuestions, parseWrittenQuestions, type TermDirection,
} from "../../lib/quizImport";
import { inputStyle } from "../../lib/inputStyle";
import { card, label, primaryBtn, secondaryBtn, smallBtn } from "./quizStyles";

type Kind = "terms" | "questions";
interface Row { draft: QuestionDraft; keep: boolean; }

interface Props {
  onAdd: (drafts: QuestionDraft[]) => Promise<void>;
  onCancel: () => void;
}

export default function ImportFromDocument({ onAdd, onCancel }: Props) {
  const [kind, setKind] = useState<Kind>("terms");
  const [direction, setDirection] = useState<TermDirection>("def_to_term");
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [notes, setNotes] = useState<{ text: string; why: string }[]>([]);
  const [editing, setEditing] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  async function pickFile(f: File | undefined) {
    if (!f) return;
    setError(null);
    try { setText(await readDocumentText(f)); setFileName(f.name); }
    catch (e: any) { setError(e?.message ?? "Couldn't read that file."); }
  }

  function make() {
    setError(null); setNotes([]);
    if (!text.trim()) { setError("Upload a file or paste some text first."); return; }
    if (kind === "terms") {
      const { pairs, skipped } = parseTerms(text);
      if (pairs.length < 3) {
        setError(pairs.length === 0
          ? "No terms found. Put one per line, like: Horns – two bigs at the elbows"
          : "Found fewer than 3 terms. Questions need at least 3, so there are wrong answers to pick from.");
        return;
      }
      setRows(termsToQuestions(pairs, direction).map(d => ({ draft: d, keep: true })));
      setNotes(skipped.slice(0, 20).map(t => ({ text: t, why: "Not a \"term – definition\" line, so it was skipped." })));
    } else {
      const { drafts, problems } = parseWrittenQuestions(text);
      if (!drafts.length) {
        setError("No questions found. Number each question (1., 2., …) and letter its choices (a), b), …), with an \"Answer: B\" line.");
        setNotes(problems.slice(0, 20));
        return;
      }
      setRows(drafts.map(d => ({ draft: d, keep: d.correctIndex >= 0 })));
      setNotes(problems.slice(0, 20));
    }
    setEditing(null);
  }

  const edit = (i: number, patch: Partial<QuestionDraft>) =>
    setRows(rs => rs && rs.map((r, j) => (j === i ? { ...r, draft: { ...r.draft, ...patch } } : r)));
  const kept = useMemo(() => (rows ?? []).filter(r => r.keep), [rows]);

  async function add() {
    setError(null);
    for (const [i, r] of (rows ?? []).entries()) {
      if (!r.keep) continue;
      const d = r.draft;
      if (!d.prompt.trim()) { setError(`Question ${i + 1} has no wording.`); setEditing(i); return; }
      if (d.options.filter(o => o.trim()).length < 2) { setError(`Question ${i + 1} needs at least two answers.`); setEditing(i); return; }
      if (d.correctIndex < 0 || !d.options[d.correctIndex]?.trim()) { setError(`Question ${i + 1}: mark which answer is right.`); setEditing(i); return; }
    }
    setBusy(true);
    try {
      await onAdd(kept.map(r => ({ ...r.draft, prompt: r.draft.prompt.trim(), options: r.draft.options.map(o => o.trim()).filter(Boolean),
        explanation: r.draft.explanation?.trim() || null })));
    } catch (e: any) { setError(e?.message ?? "Couldn't add them."); }
    finally { setBusy(false); }
  }

  const pill = (on: boolean) => ({ ...smallBtn, ...(on ? { background: "var(--royal)", color: "#fff", borderColor: "var(--royal)" } : {}) });

  // ── Step 1: the document ──
  if (!rows) return (
    <div style={{ ...card, border: "1px solid var(--royal-light)", marginTop: 8 }}>
      <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 4 }}>📄 From a document</div>
      <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 10 }}>
        A Word (.docx) or text file, or paste the text. For a PDF or Google Doc, copy the text and paste it here.
      </div>
      {error && <div className="error-msg">{error}</div>}

      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
        <button type="button" onClick={() => fileRef.current?.click()} style={secondaryBtn}>Choose a file…</button>
        {fileName && <span style={{ fontSize: 12, color: "var(--muted)" }}>{fileName} · {text.split("\n").filter(l => l.trim()).length} lines</span>}
        <input ref={fileRef} type="file" accept=".docx,.txt,.md,.csv,.tsv,.pdf,.doc,text/plain" style={{ display: "none" }}
          onChange={e => { pickFile(e.target.files?.[0]); e.target.value = ""; }} />
      </div>
      <textarea value={text} onChange={e => { setText(e.target.value); setFileName(null); }} rows={8}
        placeholder={kind === "terms"
          ? "Horns – two bigs at the elbows\nICE – force the ball handler to the sideline\nZipper – the 2 comes up off a down screen"
          : "1. Who sets the first screen in Horns?\na) The 1\nb) The 4 or 5\nc) The 2\nAnswer: B"}
        style={{ ...inputStyle, width: "100%", boxSizing: "border-box", fontFamily: "inherit", fontSize: 13, resize: "vertical" }} />

      <div style={{ ...label, marginTop: 10 }}>What's in it?</div>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <label style={{ display: "flex", gap: 8, fontSize: 13, cursor: "pointer" }}>
          <input type="radio" checked={kind === "terms"} onChange={() => setKind("terms")} />
          <span><b>Terms and definitions</b> <span style={{ color: "var(--muted)" }}>· one per line, "Term – definition" (or "Term: definition")</span></span>
        </label>
        {kind === "terms" && (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginLeft: 26 }}>
            <button type="button" style={pill(direction === "def_to_term")} onClick={() => setDirection("def_to_term")}>Show the definition, pick the term</button>
            <button type="button" style={pill(direction === "term_to_def")} onClick={() => setDirection("term_to_def")}>Show the term, pick the definition</button>
            <button type="button" style={pill(direction === "mix")} onClick={() => setDirection("mix")}>Mix</button>
          </div>
        )}
        <label style={{ display: "flex", gap: 8, fontSize: 13, cursor: "pointer" }}>
          <input type="radio" checked={kind === "questions"} onChange={() => setKind("questions")} />
          <span><b>Questions I already wrote</b> <span style={{ color: "var(--muted)" }}>· numbered, with a) b) c) choices and "Answer: B" (or a * on the right one)</span></span>
        </label>
        <label style={{ display: "flex", gap: 8, fontSize: 13, color: "var(--muted)" }}>
          <input type="radio" disabled />
          <span>Notes or a handout <span style={{ fontSize: 11 }}>· needs AI to write questions -- not turned on yet</span></span>
        </label>
      </div>

      <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
        <button type="button" onClick={make} style={primaryBtn}>Make questions</button>
        <button type="button" onClick={onCancel} style={secondaryBtn}>Cancel</button>
      </div>
      {notes.length > 0 && <Problems notes={notes} />}
    </div>
  );

  // ── Step 2: review ──
  return (
    <div style={{ ...card, border: "1px solid var(--royal-light)", marginTop: 8 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
        <div style={{ fontSize: 15, fontWeight: 700 }}>Review</div>
        <div style={{ fontSize: 12, color: "var(--muted)" }}>{rows.length} found · {kept.length} ticked · tap a question to change it</div>
        <span style={{ flex: 1 }} />
        <button type="button" style={smallBtn} onClick={() => setRows(rs => rs && rs.map(r => ({ ...r, keep: true })))}>Tick all</button>
        <button type="button" style={smallBtn} onClick={() => setRows(rs => rs && rs.map(r => ({ ...r, keep: false })))}>Untick all</button>
      </div>
      {error && <div className="error-msg">{error}</div>}
      <div style={{ borderTop: "1px solid var(--border)" }}>
        {rows.map((r, i) => {
          const d = r.draft;
          const open = editing === i;
          return (
            <div key={i} style={{ borderBottom: "1px solid var(--border)", padding: "8px 2px" }}>
              <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                <input type="checkbox" checked={r.keep} style={{ width: 17, height: 17, marginTop: 2, flexShrink: 0 }}
                  onChange={e => setRows(rs => rs && rs.map((x, j) => (j === i ? { ...x, keep: e.target.checked } : x)))} />
                <div style={{ flex: 1, minWidth: 0, cursor: "pointer", opacity: r.keep ? 1 : 0.5 }} onClick={() => setEditing(open ? null : i)}>
                  <div style={{ fontSize: 13.5 }}><span style={{ color: "var(--muted)" }}>{i + 1}.</span> {d.prompt}</div>
                  {!open && (
                    <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>
                      {d.correctIndex >= 0
                        ? <><span style={{ color: "var(--success-text, #2f9e63)" }}>✓ {d.options[d.correctIndex]}</span>{d.options.filter((_, k) => k !== d.correctIndex).length ? ` · ${d.options.filter((_, k) => k !== d.correctIndex).join(" · ")}` : ""}</>
                        : <span style={{ color: "var(--gold-text)" }}>⚠ No right answer marked -- tap to pick one</span>}
                    </div>
                  )}
                </div>
              </div>
              {open && (
                <div style={{ marginLeft: 25, marginTop: 6 }}>
                  <div style={label}>Question</div>
                  <input value={d.prompt} onChange={e => edit(i, { prompt: e.target.value })} style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
                  <div style={{ ...label, marginTop: 8 }}>Answers — tap the circle on the right one</div>
                  {d.options.map((o, k) => (
                    <div key={k} style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 4 }}>
                      <input type="radio" name={`imp-${i}`} checked={d.correctIndex === k} onChange={() => edit(i, { correctIndex: k })} />
                      <input value={o} onChange={e => edit(i, { options: d.options.map((x, j) => (j === k ? e.target.value : x)) })}
                        style={{ ...inputStyle, flex: 1 }} />
                      {d.options.length > 2 && (
                        <button type="button" style={smallBtn} aria-label="Remove answer"
                          onClick={() => edit(i, { options: d.options.filter((_, j) => j !== k),
                            correctIndex: d.correctIndex === k ? -1 : d.correctIndex > k ? d.correctIndex - 1 : d.correctIndex })}>✕</button>
                      )}
                    </div>
                  ))}
                  {d.options.length < 6 && <button type="button" style={smallBtn} onClick={() => edit(i, { options: [...d.options, ""] })}>+ Answer</button>}
                  <div style={{ ...label, marginTop: 8 }}>Explanation (shown with the answer)</div>
                  <input value={d.explanation ?? ""} onChange={e => edit(i, { explanation: e.target.value })} style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
                  <button type="button" style={{ ...smallBtn, marginTop: 8 }} onClick={() => setEditing(null)}>Done</button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
        <button type="button" onClick={add} disabled={busy || kept.length === 0} style={{ ...primaryBtn, opacity: kept.length ? 1 : 0.5 }}>
          {busy ? "Adding…" : `Add ${kept.length} to quiz`}
        </button>
        <button type="button" onClick={() => { setRows(null); setError(null); }} style={secondaryBtn}>Back</button>
        <button type="button" onClick={onCancel} style={secondaryBtn}>Cancel</button>
      </div>
      {notes.length > 0 && <Problems notes={notes} />}
    </div>
  );
}

function Problems({ notes }: { notes: { text: string; why: string }[] }) {
  return (
    <details style={{ marginTop: 10, fontSize: 12, color: "var(--muted)" }}>
      <summary style={{ cursor: "pointer" }}>{notes.length} line{notes.length === 1 ? "" : "s"} couldn't be used</summary>
      {notes.map((n, i) => (
        <div key={i} style={{ padding: "4px 0", borderTop: "1px solid var(--border)" }}>
          <div style={{ color: "var(--text)" }}>{n.text}</div>
          <div>{n.why}</div>
        </div>
      ))}
    </details>
  );
}
