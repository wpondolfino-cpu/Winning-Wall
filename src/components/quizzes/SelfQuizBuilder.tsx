// src/components/quizzes/SelfQuizBuilder.tsx
// Quiz myself: a player builds their own practice quiz from the playbooks
// assigned to them -- whole playbooks or single plays, across as many
// playbooks as they like, and only the positions they want to work on
// ("the 1 and 2 in our man sets, the 1 in press break").
//
// Built and graded on the player's device (QuizPreview in its selfStudy
// mode). Nothing is written anywhere: no quiz, no attempt, no score, no
// points, no review deck. Only the time spent goes to coaches (SQL 240).

import { useEffect, useMemo, useState } from "react";
import { getMyAssignedPlaybooks, getPlaybookPlays, type Play, type Playbook } from "../../lib/plays";
import { buildSelfQuiz, draftsToBundle, type QuizBundle } from "../../lib/quizzes";
import { useSelfQuizTimer } from "../../lib/playViewTime";
import QuizPreview from "./QuizPreview";
import { card, primaryBtn, secondaryBtn } from "./quizStyles";

interface Props {
  onClose: () => void;
  /** Open with this playbook already ticked (from inside a playbook). */
  initialPlaybookId?: string;
}

interface Book { pb: Playbook; plays: Play[]; }

const POSITIONS = [1, 2, 3, 4, 5];
const COUNTS: (number | null)[] = [5, 10, 20, null];

export default function SelfQuizBuilder({ onClose, initialPlaybookId }: Props) {
  const [books, setBooks] = useState<Book[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Ticked plays, by id.
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // Positions for a whole playbook, and per-play overrides. Empty = every position.
  const [bookPos, setBookPos] = useState<Record<string, number[]>>({});
  const [playPos, setPlayPos] = useState<Record<string, number[]>>({});
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [count, setCount] = useState<number | null>(10);
  const [namePlay, setNamePlay] = useState(true);
  const [bundle, setBundle] = useState<QuizBundle | null>(null);
  // Time taking it counts as film study (SQL 240): only the time, never answers.
  useSelfQuizTimer(bundle ? bundle.quiz.id : null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        // Only active playbooks: a draft or archived one isn't something to study.
        const pbs = (await getMyAssignedPlaybooks()).filter(p => p.status === "active");
        const loaded = await Promise.all(pbs.map(async pb => ({
          pb,
          // Hidden plays never reach players; a play with no drawing has nothing to ask.
          plays: (await getPlaybookPlays(pb.id)).filter(p => !p.hidden && (p.data?.frames?.length ?? 0) > 0) as Play[],
        })));
        const withPlays = loaded.filter(b => b.plays.length > 0);
        setBooks(withPlays);
        const start = withPlays.find(b => b.pb.id === initialPlaybookId);
        if (start) {
          setPicked(new Set(start.plays.map(p => p.id)));
          setOpen(new Set([start.pb.id]));
        }
      } catch (e: any) {
        setError(e?.message ?? "Couldn't load your playbooks.");
      }
    })();
  }, [initialPlaybookId]);

  // The same play can sit in two playbooks; it's one play in the quiz.
  const bookOf = useMemo(() => {
    const m = new Map<string, string>();
    (books ?? []).forEach(b => b.plays.forEach(p => { if (picked.has(p.id) && !m.has(p.id)) m.set(p.id, b.pb.id); }));
    return m;
  }, [books, picked]);

  const positionsFor = (bookId: string, playId: string) => playPos[playId] ?? bookPos[bookId] ?? [];

  function build() {
    if (!books) return;
    const plays: Play[] = [];
    const seen = new Set<string>();
    const posByPlay: Record<string, number[]> = {};
    books.forEach(b => b.plays.forEach(p => {
      if (!picked.has(p.id) || seen.has(p.id)) return;
      seen.add(p.id);
      plays.push(p);
      posByPlay[p.id] = positionsFor(b.pb.id, p.id);
    }));
    if (!plays.length) { setNotice("Pick at least one play."); return; }
    // Name that play needs other plays to choose from, so its wrong answers
    // can come from any play the player can see, not just the ticked ones.
    const { drafts: mine, emptyPlays: emptyMine } = buildSelfQuiz(plays, posByPlay, {
      count, namePlay, otherPlays: books.flatMap(b => b.plays),
    });
    if (!mine.length) {
      setNotice("Those picks don't have any questions. Try more positions or more plays.");
      return;
    }
    setNotice(emptyMine.length
      ? `No questions for ${emptyMine.join(", ")} with the positions you picked.`
      : null);
    setBundle(draftsToBundle(mine, "Quiz myself"));
  }

  if (bundle) {
    return (
      <div>
        {notice && <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 8 }}>{notice}</div>}
        <QuizPreview key={bundle.quiz.id} bundle={bundle} roster={[]} onClose={() => setBundle(null)}
          selfStudy={{ onNew: build }} />
      </div>
    );
  }

  const chip = (on: boolean): React.CSSProperties => ({
    padding: "3px 10px", borderRadius: 999, fontSize: 12, cursor: "pointer", fontFamily: "inherit",
    border: `1px solid ${on ? "var(--royal-light, #4a6fe0)" : "var(--border)"}`,
    background: on ? "rgba(37,80,212,0.15)" : "transparent",
    color: on ? "var(--text)" : "var(--muted)", fontWeight: on ? 700 : 400,
  });
  const posChips = (current: number[], set: (v: number[]) => void) => (
    <span style={{ display: "inline-flex", gap: 4, flexWrap: "wrap", alignItems: "center" }}>
      <button type="button" onClick={() => set([])} style={chip(!current.length)}>All</button>
      {POSITIONS.map(n => (
        <button key={n} type="button" style={chip(current.includes(n))}
          onClick={() => set(current.includes(n) ? current.filter(x => x !== n) : [...current, n].sort())}>{n}</button>
      ))}
    </span>
  );

  const totalPicked = picked.size;

  return (
    <div>
      <button type="button" onClick={onClose} style={{ background: "none", border: "none", color: "var(--muted)", cursor: "pointer", fontSize: 13, marginBottom: 10, padding: 0 }}>← Back</button>
      <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 2 }}>🎯 Quiz myself</div>
      <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 12 }}>
        Pick the plays and positions you want to work on. Your answers and score aren't saved — coaches only see how long you spend, as film study time.
      </div>

      {error && <div className="error-msg">{error}</div>}
      {!books && !error && <div style={{ fontSize: 13, color: "var(--muted)" }}>Loading your playbooks…</div>}
      {books && books.length === 0 && (
        <div style={{ fontSize: 13, color: "var(--muted)" }}>No playbooks to quiz yourself on yet. Once a coach shares one with you, it shows up here.</div>
      )}

      {books?.map(b => {
        const n = b.plays.filter(p => picked.has(p.id)).length;
        const all = n === b.plays.length;
        const isOpen = open.has(b.pb.id);
        return (
          <div key={b.pb.id} style={{ ...card, marginBottom: 8, padding: "10px 12px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <input type="checkbox" checked={all} aria-label={`All of ${b.pb.name}`}
                ref={el => { if (el) el.indeterminate = n > 0 && !all; }}
                onChange={() => setPicked(prev => {
                  const next = new Set(prev);
                  b.plays.forEach(p => (all ? next.delete(p.id) : next.add(p.id)));
                  return next;
                })} />
              <button type="button" onClick={() => setOpen(prev => { const x = new Set(prev); x.has(b.pb.id) ? x.delete(b.pb.id) : x.add(b.pb.id); return x; })}
                style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: "var(--text)", fontFamily: "inherit", textAlign: "left", display: "flex", gap: 8, alignItems: "baseline" }}>
                <span style={{ fontSize: 14, fontWeight: 600 }}>{b.pb.name}</span>
                <span style={{ fontSize: 12, color: "var(--muted)" }}>{n} of {b.plays.length} plays {isOpen ? "▴" : "▾"}</span>
              </button>
              <span style={{ flex: 1 }} />
              {n > 0 && (
                <span style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                  <span style={{ fontSize: 12, color: "var(--muted)" }}>Positions</span>
                  {posChips(bookPos[b.pb.id] ?? [], v => setBookPos(prev => ({ ...prev, [b.pb.id]: v })))}
                </span>
              )}
            </div>
            {isOpen && b.plays.map(p => {
              const on = picked.has(p.id);
              const elsewhere = on && bookOf.get(p.id) !== b.pb.id;
              return (
                <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 0 0 24px", fontSize: 13, flexWrap: "wrap" }}>
                  <input type="checkbox" checked={on} aria-label={p.title}
                    onChange={() => setPicked(prev => { const x = new Set(prev); x.has(p.id) ? x.delete(p.id) : x.add(p.id); return x; })} />
                  <span style={{ flex: 1, minWidth: 120 }}>
                    {p.title?.trim() || "Untitled play"}
                    {elsewhere && <span style={{ fontSize: 11, color: "var(--muted)" }}> · also in another playbook you picked</span>}
                  </span>
                  {on && !elsewhere && posChips(positionsFor(b.pb.id, p.id),
                    v => setPlayPos(prev => ({ ...prev, [p.id]: v })))}
                </div>
              );
            })}
          </div>
        );
      })}

      {books && books.length > 0 && (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", margin: "12px 0 6px", fontSize: 13 }}>
            <span style={{ color: "var(--muted)" }}>Questions</span>
            {COUNTS.map(c => (
              <button key={String(c)} type="button" onClick={() => setCount(c)} style={chip(count === c)}>{c ?? "All"}</button>
            ))}
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, marginBottom: 12, cursor: "pointer" }}>
            <input type="checkbox" checked={namePlay} onChange={e => setNamePlay(e.target.checked)} />
            Include "Name that play"
          </label>
          {notice && <div style={{ fontSize: 13, color: "var(--danger-text)", marginBottom: 8 }}>{notice}</div>}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" onClick={build} style={primaryBtn}>
              Start quiz{totalPicked ? ` (${totalPicked} play${totalPicked === 1 ? "" : "s"})` : ""}
            </button>
            <button type="button" onClick={onClose} style={secondaryBtn}>Cancel</button>
          </div>
        </>
      )}
    </div>
  );
}
