// src/components/quizzes/QuizManager.tsx
// Managing one quiz. Used two ways:
//   - the Quiz tab on a scout sheet (scoutSheetId): every version of that
//     sheet's quiz, Generate and Regenerate;
//   - a standalone quiz from the Quizzes page (quizId): one quiz, no
//     versions, its teams and due date picked by the coach.
//
//   No quiz yet  -> Generate (questions built from the sheet's structured
//                   fields; AI drafts can be added from the free text).
//   Draft        -> edit everything, settings, Publish.
//   Published    -> Results, wording-only edits, Regenerate (a new draft
//                   version; this one stays live until that's published).
//   Archived     -> read-only results of an older version.

import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Quiz, QuizBundle, QuizQuestion, QuestionDraft,
  getQuizzesForSheet, getQuiz, getQuizBundle, regeneratePlayQuiz, quizKind,
  rebuildScoutDraft, DEFAULT_SCOUT_PLAY_SETTINGS, PlayQuizSettings, PlayQType, createDraftForSheet, addQuestions, saveDraftQuestion,
  saveWording, moveQuestion, updateQuizSettings, publishQuiz, deleteQuiz,
  draftQuestionsWithAi, duplicateQuestion, effectiveSections, qtypeLabel, SCOUT_SECTION_LABEL, sortQuestionsBySection,
  placeInSection, addPartTwo, deleteQuestionOrPart, scoutSectionOf, dropQuestion, fixRightAnswer,
} from "../../lib/quizzes";
import CopyFromQuiz from "./CopyFromQuiz";
import ImportFromDocument from "./ImportFromDocument";
import type { Play } from "../../lib/plays";
import { getRoster, RosterPlayer, getPlaybookPlays } from "../../lib/plays";
import { getRosters } from "../../lib/practicePlanner";
import { inputStyle } from "../../lib/inputStyle";
import QuizQuestionEditor from "./QuizQuestionEditor";
import QuizResults from "./QuizResults";
import QuizPreview from "./QuizPreview";
import PlayQuestionPicker from "./PlayQuestionPicker";
import LiveHost from "./LiveHost";
import { startLive } from "../../lib/liveQuiz";
import { rebuildReviewDraft } from "../../lib/gameReviewQuiz";
import { QuizPlayVisual } from "./QuizPlayVisual";
import { supabase } from "../../lib/supabase";
import { card, pill, primaryBtn, secondaryBtn, dangerBtn, smallBtn, sectionTitle, label } from "./quizStyles";

interface Props {
  /** A scout sheet's quiz (all its versions). */
  scoutSheetId?: string;
  /** Or one standalone quiz. */
  quizId?: string;
  /** Standalone only: called after the quiz is deleted. */
  onDeleted?: () => void;
}

const SOURCE_LABEL = { sheet: "From sheet", ai: "AI draft", coach: "Coach" } as const;

export default function QuizManager({ scoutSheetId, quizId, onDeleted }: Props) {
  const [versions, setVersions] = useState<Quiz[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [bundle, setBundle] = useState<QuizBundle | null>(null);
  const [roster, setRoster] = useState<RosterPlayer[]>([]);
  const [teams, setTeams] = useState<{ id: string; name: string }[]>([]);
  const [view, setView] = useState<"results" | "questions">("results");
  const [editingId, setEditingId] = useState<string | null>(null);   // question id, or "new"
  const [addingPartFor, setAddingPartFor] = useState<string | null>(null);   // "+ Part 2" under this question
  const [fixingId, setFixingId] = useState<string | null>(null);   // "Fix the right answer" (published quizzes)
  // Computers: drag a question by its ⠿ handle (drafts; the arrows stay for phones).
  const canDrag = typeof window !== "undefined" && !!window.matchMedia?.("(hover: hover) and (pointer: fine)").matches;
  const [armed, setArmed] = useState<string | null>(null);     // mouse is down on this question's handle
  const [dragId, setDragId] = useState<string | null>(null);
  const [overAt, setOverAt] = useState<number | null>(null);  // drop line above this row (length = after the last)
  const endDrag = () => { setDragId(null); setOverAt(null); setArmed(null); };
  const [previewing, setPreviewing] = useState(false);
  // Plays put in this quiz's playbook since the quiz was built.
  const [newPlays, setNewPlays] = useState<string[]>([]);
  const [addingPlayQ, setAddingPlayQ] = useState(false);
  // ⧉ Copy from another quiz, and a drawing brought over to ask about.
  const [copying, setCopying] = useState(false);
  // 📄 From a document (no AI): terms or written questions.
  const [importing, setImporting] = useState(false);
  const [playSeed, setPlaySeed] = useState<Play | null>(null);
  const [liveId, setLiveId] = useState<string | null>(null);
  const [aiCount, setAiCount] = useState(6);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The "it's live" banner after publishing; stays until dismissed or another action.
  const [published, setPublished] = useState<string | null>(null);
  const publishedRef = useRef<HTMLDivElement | null>(null);
  // Publish sits at the bottom of a long draft -- bring the banner into view.
  useEffect(() => {
    if (published) publishedRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [published]);

  const loadVersions = useCallback(async (select?: string) => {
    let list: Quiz[];
    if (scoutSheetId) {
      list = await getQuizzesForSheet(scoutSheetId);
    } else {
      // A standalone or play quiz, plus the version it replaces or the
      // draft that will replace it (play quizzes' Regenerate).
      const one = quizId ? await getQuiz(quizId) : null;
      list = one ? [one] : [];
      if (one) {
        const ids = new Set<string>([one.id]);
        if (one.replaces_quiz_id) {
          const older = await getQuiz(one.replaces_quiz_id);
          if (older) { list.push(older); ids.add(older.id); }
        }
        const { data: newer } = await supabase.from("quizzes").select("*").in("replaces_quiz_id", [...ids]);
        for (const n of (newer ?? []) as Quiz[]) if (!ids.has(n.id)) list.push(n);
        list.sort((a, b) => b.version - a.version);
      }
    }
    setVersions(list);
    const live = list.find(q => q.status === "published");
    const pick = select ?? live?.id ?? list[0]?.id ?? null;
    setSelectedId(pick);
    return list;
  }, [scoutSheetId, quizId]);

  const loadBundle = useCallback(async (id: string | null) => {
    if (!id) { setBundle(null); return; }
    setBundle(await getQuizBundle(id));
  }, []);

  useEffect(() => {
    loadVersions().catch(e => setError(e?.message ?? "Couldn't load the quiz."));
    getRoster().then(setRoster).catch(() => {});
    getRosters().then(r => setTeams(r.map(t => ({ id: t.id, name: t.name })))).catch(() => {});
  }, [loadVersions]);

  // A playbook quiz doesn't change when the playbook does, so say when
  // plays have been added since it was built (Regenerate / Rebuild picks them up).
  const pbId = bundle?.quiz.playbook_id ?? null;
  const builtFrom = (bundle?.quiz.source_play_ids ?? []).join(",");
  useEffect(() => {
    setNewPlays([]);
    if (!pbId) return;
    let off = false;
    getPlaybookPlays(pbId).then(rows => {
      if (off) return;
      const had = new Set(builtFrom ? builtFrom.split(",") : []);
      setNewPlays(rows.filter(r => !r.hidden && (r as any).id && (r as any).data?.frames?.length && !had.has(r.id)).map(r => r.title?.trim() || "Untitled play"));
    }).catch(() => {});
    return () => { off = true; };
  }, [pbId, builtFrom]);

  useEffect(() => {
    setEditingId(null);
    setPreviewing(false);
    loadBundle(selectedId).catch(e => setError(e?.message ?? "Couldn't load the quiz."));
  }, [selectedId, loadBundle]);

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key); setError(null); setNotice(null); if (key !== "publish") setPublished(null);
    try { await fn(); }
    catch (e: any) { setError(e?.message ?? "Something went wrong — try again."); }
    finally { setBusy(null); }
  }

  const refresh = async () => { if (selectedId) await loadBundle(selectedId); };

  // ── Actions ──
  const generate = () => run("generate", async () => {
    if (!scoutSheetId) return;
    const id = await createDraftForSheet(scoutSheetId);
    await loadVersions(id);
    setView("questions");
  });

  const draftWithAi = () => run("ai", async () => {
    if (!bundle || !scoutSheetId) return;
    const drafts = await draftQuestionsWithAi(scoutSheetId, aiCount);
    if (!drafts.length) { setNotice("The AI didn't come back with any usable questions. Try again."); return; }
    const start = bundle.questions.reduce((m, q) => Math.max(m, q.sort_order), -1) + 1;
    await addQuestions(bundle.quiz.id, drafts, start);
    await refresh();
    setNotice(`Added ${drafts.length} AI draft${drafts.length === 1 ? "" : "s"} at the bottom. Check each one before publishing.`);
  });

  const publish = () => run("publish", async () => {
    if (!bundle || !versions) return;
    const live = versions.find(q => q.status === "published");
    const msg = live
      ? `Publish version ${bundle.quiz.version}? Version ${live.version} comes down (its results are kept). After publishing, only the wording can change.`
      : "Publish this quiz? Players on its teams will see it. After publishing, only the wording can change.";
    if (!window.confirm(msg)) return;
    await publishQuiz(bundle.quiz.id);
    // Tell the coach it worked, and who can see it now.
    let who = "Players on its teams";
    try {
      const { data } = await supabase.rpc("quiz_roster", { p_quiz: bundle.quiz.id });
      const n = ((data ?? []) as unknown[]).length;
      const names = bundle.quiz.roster_ids.map(id => teams.find(t => t.id === id)?.name).filter(Boolean).join(", ");
      who = `${n} player${n === 1 ? "" : "s"}${names ? ` on ${names}` : ""}`;
    } catch { /* the count is a nicety */ }
    await loadVersions(bundle.quiz.id);
    setView("results");
    setPublished(`${bundle.quiz.title} is live. ${who} can take it now.`);
  });

  const regenerate = () => run("regenerate", async () => {
    if (!scoutSheetId) {
      if (!bundle || quizKind(bundle.quiz) !== "plays") return;
      if (!window.confirm("Start a new version from the plays as they are now? Questions you wrote by hand carry over. This version stays live until you publish the new one.")) return;
      const id = await regeneratePlayQuiz(bundle.quiz.id);
      await loadVersions(id);
      setView("questions");
      return;
    }
    if (!window.confirm("Start a new version from the scout sheet as it is now? Questions you wrote or kept from the AI carry over. This version stays live until you publish the new one.")) return;
    const id = await createDraftForSheet(scoutSheetId);
    await loadVersions(id);
    setView("questions");
  });

  // A play quiz draft: rebuild its questions from the plays as they are now.
  const rebuildPlayDraft = () => run("rebuild", async () => {
    if (!bundle || bundle.quiz.status !== "draft") return;
    if (bundle.questions.some(q => q.qtype) &&
        !window.confirm("Rebuild the play questions from the plays as they are now? Edits to built questions are replaced; questions you wrote by hand stay.")) return;
    await regeneratePlayQuiz(bundle.quiz.id);
    await refresh();
  });

  // A scout quiz draft: rebuild from the sheet and its linked plays as they
  // are now. Questions the coach wrote or kept from the AI stay.
  const rebuildScout = () => run("rebuild", async () => {
    if (!bundle || bundle.quiz.status !== "draft" || !scoutSheetId) return;
    if (!window.confirm("Rebuild the questions from the scout sheet and its linked plays as they are now? Edits to built questions are replaced; questions you wrote or kept from the AI stay.")) return;
    const n = await rebuildScoutDraft(bundle.quiz.id);
    await refresh();
    setNotice(n ? `Rebuilt ${n} question${n === 1 ? "" : "s"} from the sheet.` : "Nothing on the sheet to build from yet.");
  });

  // A game-review draft: rebuild from the game's possessions as they are now.
  const rebuildReview = () => run("rebuild", async () => {
    if (!bundle || bundle.quiz.status !== "draft") return;
    if (bundle.questions.length && !window.confirm("Rebuild the questions from the game's stats as they are now? Edits to built questions are replaced; questions you wrote stay.")) return;
    const n = await rebuildReviewDraft(bundle.quiz.id);
    await refresh();
    setNotice(n ? `Rebuilt ${n} question${n === 1 ? "" : "s"} from the game.` : "The game's stats didn't produce any questions — add your own.");
  });

  // An empty draft (the sheet had nothing to build from): throw it away and
  // build again from the sheet as it is now.
  const rebuildEmptyDraft = () => run("rebuild", async () => {
    if (!bundle || !scoutSheetId || bundle.quiz.status !== "draft" || bundle.questions.length) return;
    await deleteQuiz(bundle.quiz.id);
    const id = await createDraftForSheet(scoutSheetId);
    await loadVersions(id);
    const fresh = await getQuizBundle(id);
    setBundle(fresh);
    if (!fresh.questions.length) setNotice("Still nothing to build from. Fill in the sheet's Roster or Defense tabs first.");
  });

  const removeQuiz = () => run("delete", async () => {
    if (!bundle) return;
    const isDraft = bundle.quiz.status === "draft";
    const msg = isDraft
      ? "Delete this draft?"
      : `Delete ${scoutSheetId ? `version ${bundle.quiz.version}` : "this quiz"}? Every player's attempts and answers on it are deleted too. This can't be undone.`;
    if (!window.confirm(msg)) return;
    await deleteQuiz(bundle.quiz.id);
    // Deleting the quiz this screen was opened for closes it; deleting
    // another version (a play quiz's new draft) just shows what's left.
    if (!scoutSheetId && bundle.quiz.id === quizId) { onDeleted?.(); return; }
    await loadVersions();
  });

  const setSetting = (patch: Parameters<typeof updateQuizSettings>[1]) => run("settings", async () => {
    if (!bundle) return;
    await updateQuizSettings(bundle.quiz.id, patch);
    setBundle({ ...bundle, quiz: { ...bundle.quiz, ...patch } });
  });

  // ── Render ──
  if (versions === null) return <div style={{ padding: 12, color: "var(--muted)", fontSize: 13 }}>{error ?? "Loading…"}</div>;

  if (versions.length === 0 && !scoutSheetId) {
    return <div style={{ padding: 12, color: "var(--muted)", fontSize: 13 }}>This quiz no longer exists.</div>;
  }

  if (versions.length === 0) {
    return (
      <div>
        {error && <div className="error-msg">{error}</div>}
        <div style={{ ...card, textAlign: "center", padding: "22px 16px" }}>
          <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 6 }}>Make a quiz from this scout</div>
          <div style={{ fontSize: 13, color: "var(--muted)", marginBottom: 14, lineHeight: 1.5 }}>
            Questions are built from the sheet's matchups, hands, strengths and defense. Matchup questions go only to
            the assigned defender. You review everything before players see it, and can add AI drafts from the
            written descriptions.
          </div>
          <button type="button" onClick={generate} disabled={busy === "generate"} style={primaryBtn}>
            {busy === "generate" ? "Building…" : "Generate quiz"}
          </button>
        </div>
      </div>
    );
  }

  const quiz = bundle?.quiz;
  const draft = versions.find(q => q.status === "draft");
  const live = versions.find(q => q.status === "published");
  const isDraft = quiz?.status === "draft";
  const isLive = quiz?.status === "published";
  const nameOf = (id: string) => roster.find(r => r.id === id)?.name ?? "Player";
  // Scout quizzes: which scout section each question is in, for the headings.
  const sections = bundle ? effectiveSections(bundle.questions) : [];

  return (
    <div>
      {error && <div className="error-msg">{error}</div>}
      {notice && <div style={{ ...card, fontSize: 13, marginBottom: 12, borderColor: "var(--royal-light)" }}>{notice}</div>}
      {published && (
        <div ref={publishedRef} role="status" style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 14, padding: "14px 16px", borderRadius: 12,
          background: "rgba(40,180,80,0.14)", border: "1px solid rgba(40,180,80,0.55)" }}>
          <span style={{ fontSize: 26 }}>✅</span>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 15, fontWeight: 700, color: "var(--success-text)" }}>Published!</div>
            <div style={{ fontSize: 13 }}>{published} Results will show below as players finish.</div>
          </div>
          <button type="button" onClick={() => setPublished(null)} aria-label="Dismiss"
            style={{ background: "none", border: "none", color: "var(--muted)", fontSize: 16, cursor: "pointer" }}>✕</button>
        </div>
      )}

      {/* ── Versions (scout quizzes only; a standalone quiz has one) ── */}
      <div style={{ display: scoutSheetId || versions.length > 1 ? "flex" : "none", gap: 6, flexWrap: "wrap", marginBottom: 12, alignItems: "center" }}>
        {versions.map(v => (
          <button key={v.id} type="button" onClick={() => setSelectedId(v.id)}
            style={{ ...smallBtn, padding: "5px 10px", color: v.id === selectedId ? "#fff" : "var(--muted)",
              background: v.id === selectedId ? "var(--royal)" : "none", border: v.id === selectedId ? "1px solid var(--royal)" : "1px solid var(--border)" }}>
            v{v.version} · {v.status === "published" ? "Live" : v.status === "draft" ? "Draft" : "Archived"}
          </button>
        ))}
      </div>

      {liveId && <LiveHost sessionId={liveId} onClose={() => setLiveId(null)} />}
      {!quiz ? <div style={{ color: "var(--muted)", fontSize: 13 }}>Loading…</div> : previewing && bundle ? (
        <QuizPreview bundle={bundle} roster={roster} onClose={() => setPreviewing(false)} />
      ) : (
        <>
          {bundle && bundle.questions.length > 0 && (
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
              <button type="button" onClick={() => { setEditingId(null); setPreviewing(true); }} style={secondaryBtn}>
                ▶ Preview as a player
              </button>
              <button type="button" disabled={busy === "live"}
                onClick={() => run("live", async () => {
                  if (!window.confirm("Start a live quiz for the team? Players on this quiz's teams get a notification to join. It doesn't count toward their quiz results.")) return;
                  setLiveId(await startLive(quiz.id, quiz.title));
                })}
                style={{ ...secondaryBtn, borderColor: "rgba(220,50,50,0.5)" }}>
                {busy === "live" ? "Starting…" : "🔴 Run live"}
              </button>
            </div>
          )}
          {isDraft && (
            <div style={{ ...card, fontSize: 13, marginBottom: 12, borderColor: "rgba(240,192,64,0.4)" }}>
              <span style={pill("warn")}>Draft</span>{" "}
              Players can't see this yet.{live ? ` Version ${live.version} stays live until you publish this one.` : ""}
            </div>
          )}
          {isLive && draft && (
            <div style={{ ...card, fontSize: 13, marginBottom: 12 }}>
              Version {draft.version} is being drafted.{" "}
              <button type="button" onClick={() => setSelectedId(draft.id)} style={smallBtn}>Open draft</button>
            </div>
          )}

          {/* ── Live: Results / Questions switch ── */}
          {!isDraft && (
            <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
              {(["results", "questions"] as const).map(t => (
                <button key={t} type="button" onClick={() => { setView(t); setEditingId(null); }}
                  style={{ fontSize: 13, fontWeight: 600, padding: "6px 12px", borderRadius: 8, border: "none", cursor: "pointer",
                    background: view === t ? "var(--royal)" : "var(--surface2)", color: view === t ? "#fff" : "var(--muted)" }}>
                  {t === "results" ? "Results" : "Questions"}
                </button>
              ))}
            </div>
          )}

          {!isDraft && view === "results" && bundle && <QuizResults key={bundle.quiz.id} bundle={bundle} />}

          {(isDraft || view === "questions") && bundle && (
            <>
              {/* ── Settings ── */}
              <div style={sectionTitle}>Settings</div>
              <div style={{ ...card, display: "grid", gap: 10 }}>
                {quiz.scout_sheet_id && (() => {
                  const ps: PlayQuizSettings = (quiz.play_settings as PlayQuizSettings)?.types ? quiz.play_settings as PlayQuizSettings : DEFAULT_SCOUT_PLAY_SETTINGS;
                  const LABELS: Partial<Record<PlayQType, string>> = { name_play: "Name that set", what_next: "What happens next", who_ball: "Who gets the ball" };
                  return (
                    <div style={{ fontSize: 13 }}>
                      <div style={{ marginBottom: 4 }}>From their linked plays <span style={{ color: "var(--muted)", fontSize: 12 }}>(sets and BLOB/SLOBs with a play attached)</span></div>
                      <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
                        {(["name_play", "what_next", "who_ball"] as PlayQType[]).map(t => (
                          <label key={t} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <input type="checkbox" checked={(ps.types[t] ?? 0) > 0} disabled={quiz.status === "archived"}
                              onChange={e => setSetting({ play_settings: { ...ps, types: { ...ps.types, [t]: e.target.checked ? 1 : 0 } } })} />
                            {LABELS[t]}
                          </label>
                        ))}
                      </div>
                      <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 4 }}>
                        {isDraft ? "Takes effect when you tap Rebuild from sheet." : "Takes effect on the next Regenerate."} Name that set needs 3 or more linked plays.
                      </div>
                    </div>
                  );
                })()}
                {quiz.scout_sheet_id ? (
                  <div style={{ fontSize: 13 }}>
                    <span style={{ color: "var(--muted)" }}>Team: </span>
                    {quiz.roster_ids.length
                      ? quiz.roster_ids.map(id => teams.find(t => t.id === id)?.name ?? "Team").join(", ")
                      : "Every player (the game has no team set)"}
                    <span style={{ color: "var(--muted)" }}> — from the game</span>
                  </div>
                ) : (
                  <>
                    <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13 }}>
                      <span style={{ width: 70 }}>Title</span>
                      <input defaultValue={quiz.title} key={`title-${quiz.id}`} disabled={quiz.status === "archived"}
                        onBlur={e => {
                          const t = e.target.value.trim();
                          if (!t) { setError("The title can't be blank."); return; }
                          if (t !== quiz.title) setSetting({ title: t });
                        }}
                        style={{ ...inputStyle, flex: 1, padding: "6px 10px" }} />
                    </label>
                    <div style={{ display: "flex", alignItems: "flex-start", gap: 10, fontSize: 13 }}>
                      <span style={{ width: 70, paddingTop: 4 }}>Teams</span>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", flex: 1 }}>
                        {teams.map(t => {
                          const on = quiz.roster_ids.includes(t.id);
                          return (
                            <button key={t.id} type="button" disabled={quiz.status === "archived"}
                              onClick={() => {
                                const next = on ? quiz.roster_ids.filter(x => x !== t.id) : [...quiz.roster_ids, t.id];
                                if (!next.length) { setError("A quiz needs at least one team."); return; }
                                setSetting({ roster_ids: next });
                              }}
                              style={{ fontSize: 12, padding: "4px 10px", borderRadius: 14, cursor: "pointer", fontFamily: "inherit",
                                border: on ? "1px solid var(--royal-light)" : "1px solid var(--border)",
                                background: on ? "rgba(37,80,212,0.18)" : "var(--surface)", color: on ? "var(--text)" : "var(--muted)" }}>
                              {t.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13 }}>
                      <span style={{ width: 70 }}>Due</span>
                      <input type="date" key={`due-${quiz.id}-${quiz.due_at ?? ""}`} disabled={quiz.status === "archived"}
                        defaultValue={quiz.due_at ? toLocalDate(quiz.due_at) : ""}
                        onChange={e => setSetting({ due_at: e.target.value ? endOfLocalDay(e.target.value) : null })}
                        style={{ ...inputStyle, padding: "6px 10px" }} />
                      <span style={{ color: "var(--muted)", fontSize: 12 }}>optional</span>
                    </label>
                    {isLive && (
                      <div style={{ fontSize: 11, color: "var(--muted)" }}>
                        Adding a team sends this quiz to its players now. Removing one hides it from players who haven't started.
                      </div>
                    )}
                  </>
                )}
                <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13 }}>
                  <span style={{ flex: 1 }}>Show answers</span>
                  <select value={quiz.feedback_mode} disabled={quiz.status === "archived"}
                    onChange={e => setSetting({ feedback_mode: e.target.value as "end" | "immediate" })}
                    style={{ ...inputStyle, padding: "6px 10px" }}>
                    <option value="end">At the end</option>
                    <option value="immediate">After each question</option>
                  </select>
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13 }}>
                  <input type="checkbox" checked={quiz.allow_retakes} disabled={quiz.status === "archived"}
                    onChange={e => setSetting({ allow_retakes: e.target.checked })} />
                  <span style={{ flex: 1 }}>Allow retakes <span style={{ color: "var(--muted)" }}>(questions and answers reshuffle each time)</span></span>
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13 }}>
                  <input type="checkbox" checked={!!quiz.shuffle_questions} disabled={quiz.status === "archived"}
                    onChange={e => setSetting({ shuffle_questions: e.target.checked })} />
                  <span style={{ flex: 1 }}>Mix up question order <span style={{ color: "var(--muted)" }}>(every player, every attempt -- two-part questions stay together)</span></span>
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13 }}>
                  <input type="checkbox" checked={quiz.time_limit_seconds != null} disabled={quiz.status === "archived"}
                    onChange={e => setSetting({ time_limit_seconds: e.target.checked ? 20 : null })} />
                  <span style={{ flex: 1 }}>Time limit per question</span>
                  {quiz.time_limit_seconds != null && (
                    <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <input type="number" min={5} max={300} step={5} defaultValue={quiz.time_limit_seconds}
                        key={`${quiz.id}-${quiz.time_limit_seconds}`}
                        disabled={quiz.status === "archived"}
                        onBlur={e => {
                          const n = Math.round(Number(e.target.value));
                          if (!Number.isFinite(n) || n < 5 || n > 300) { setError("Time limit must be 5 to 300 seconds."); return; }
                          if (n !== quiz.time_limit_seconds) setSetting({ time_limit_seconds: n });
                        }}
                        style={{ ...inputStyle, width: 70, padding: "6px 8px" }} />
                      <span style={{ color: "var(--muted)" }}>sec</span>
                    </span>
                  )}
                </label>
                {quizKind(quiz) === "plays" && (
                  <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13 }}>
                    <span style={{ flex: 1 }}>"Where do you go" — how close a tap must be</span>
                    <select value={quiz.tap_tolerance ?? "normal"} disabled={quiz.status === "archived"}
                      onChange={e => setSetting({ tap_tolerance: e.target.value as "strict" | "normal" | "loose" })}
                      style={{ ...inputStyle, padding: "6px 10px" }}>
                      <option value="strict">Strict</option>
                      <option value="normal">Normal (about two player-widths)</option>
                      <option value="loose">Loose</option>
                    </select>
                  </label>
                )}
                <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13 }}>
                  <input type="checkbox" checked={quiz.show_time_to_coaches} disabled={quiz.status === "archived"}
                    onChange={e => setSetting({ show_time_to_coaches: e.target.checked })} />
                  <span style={{ flex: 1 }}>Show coaches how long each player took</span>
                </label>
                {isLive && (
                  <div style={{ fontSize: 11, color: "var(--muted)" }}>
                    Changing the time limit or when answers show only affects players who haven't started.
                  </div>
                )}
              </div>

              {/* ── Questions ── */}
              <div style={sectionTitle}>
                {bundle.questions.length} question{bundle.questions.length === 1 ? "" : "s"}
                {isLive ? " — wording fixes only. Regenerate to change answers or who gets them." : ""}
              </div>
              {quiz.scout_sheet_id && isDraft && bundle.questions.length > 1 && (
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 12, color: "var(--muted)", marginBottom: 8 }}>
                  <span style={{ flex: 1, minWidth: 180 }}>Grouped like the scout: Personnel, Offense, Defense, Specials, Keys. Your own questions count as part of the section they sit under.</span>
                  <button type="button" disabled={!!busy} style={smallBtn}
                    onClick={() => run("sort", async () => {
                      const moved = await sortQuestionsBySection(bundle.questions);
                      await refresh();
                      setNotice(moved ? "Sorted by scout section." : "Already in scout-section order.");
                    })}>
                    {busy === "sort" ? "Sorting…" : "Sort by section"}
                  </button>
                </div>
              )}
              {bundle.questions.length === 0 && isDraft && (
                <div style={{ fontSize: 13, color: "var(--muted)", marginBottom: 10 }}>
                  {quizKind(quiz) === "review" ? (
                    <>
                      The game's numbers didn't produce questions — they need stat goals, play calls run 2+ times, or a run of 8+.{" "}
                      <button type="button" onClick={rebuildReview} disabled={!!busy} style={smallBtn}>
                        {busy === "rebuild" ? "Building…" : "Rebuild from game"}
                      </button>
                    </>
                  ) : quizKind(quiz) === "plays" ? (
                    <>
                      No questions could be built. Play questions need steps with cuts, screens or passes (and Name that play
                      needs at least 3 plays).{" "}
                      <button type="button" onClick={rebuildPlayDraft} disabled={!!busy} style={smallBtn}>
                        {busy === "rebuild" ? "Building…" : "Rebuild from plays"}
                      </button>
                    </>
                  ) : scoutSheetId ? (
                    <>
                      The scout sheet doesn't have enough filled in to build questions from yet (matchups, hands,
                      strengths, defense). Fill in the sheet, then{" "}
                      <button type="button" onClick={rebuildEmptyDraft} disabled={!!busy} style={smallBtn}>
                        {busy === "rebuild" ? "Building…" : "Rebuild from sheet"}
                      </button>
                      , or add your own questions below.
                    </>
                  ) : "No questions yet. Add your first one below."}
                </div>
              )}
              {bundle.questions.map((q, i) => <Fragment key={q.id}>
                {quiz.scout_sheet_id && sections[i] && sections[i] !== sections[i - 1] && (
                  <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: 0.4, textTransform: "uppercase", color: "var(--muted)",
                    borderBottom: "1px solid var(--border)", padding: "10px 0 4px", marginBottom: 8 }}>
                    {SCOUT_SECTION_LABEL[sections[i]!]}
                    <span style={{ fontWeight: 400, textTransform: "none", letterSpacing: 0 }}> · {sections.filter(x => x === sections[i]).length}</span>
                  </div>
                )}
                {editingId === q.id ? (
                <div key={q.id} style={{ marginBottom: 8 }}>
                  <QuizQuestionEditor
                    mode={isDraft && q.qtype !== "tap_place" ? "draft" : "wording"} question={q} roster={roster}
                    showSection={!!quiz.scout_sheet_id} section={sections[i]}
                    onCancel={() => setEditingId(null)}
                    onSaveDraft={async d => {
                      await saveDraftQuestion(q, d);
                      // Picked a different section: move it to the end of that section.
                      const picked = scoutSectionOf(d.family);
                      if (quiz.scout_sheet_id && picked && picked !== sections[i]) await placeInSection(bundle.questions, [q.id], picked);
                      setEditingId(null); await refresh();
                    }}
                    onSaveWording={async (p, l, e) => { await saveWording(q, p, l, e); setEditingId(null); await refresh(); }}
                  />
                </div>
              ) : (
                <div draggable={isDraft && canDrag && armed === q.id}
                  onDragStart={e => { setDragId(q.id); e.dataTransfer.effectAllowed = "move"; try { e.dataTransfer.setData("text/plain", q.id); } catch { /* fine */ } }}
                  onDragOver={e => {
                    if (!dragId) return;
                    e.preventDefault();
                    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    setOverAt(e.clientY < r.top + r.height / 2 ? i : i + 1);
                  }}
                  onDrop={e => {
                    e.preventDefault();
                    const id = dragId, at = overAt;
                    endDrag();
                    if (id && at != null) run("move", async () => { await dropQuestion(bundle.questions, id, at); await refresh(); });
                  }}
                  onDragEnd={endDrag}
                  style={{ opacity: dragId && (dragId === q.id || (q.group_id && bundle.questions.find(x => x.id === dragId)?.group_id === q.group_id)) ? 0.4 : 1,
                    boxShadow: dragId && overAt === i ? "inset 0 2px 0 var(--royal)" : dragId && overAt === i + 1 && i === bundle.questions.length - 1 ? "inset 0 -2px 0 var(--royal)" : "none" }}>
                <QuestionRow key={q.id} q={q} index={i} nameOf={nameOf}
                  handle={isDraft && canDrag ? (
                    <span title="Drag to move" aria-hidden="true" onMouseDown={() => setArmed(q.id)} onMouseUp={() => setArmed(null)}
                      style={{ cursor: "grab", color: "var(--muted)", fontSize: 15, padding: "0 2px", userSelect: "none" }}>⠿</span>
                  ) : undefined}
                  canEdit={quiz.status !== "archived"} canRearrange={isDraft}
                  onEdit={() => setEditingId(q.id)}
                  onUp={() => run("move", async () => { await moveQuestion(bundle.questions, i, -1); await refresh(); })}
                  onDown={() => run("move", async () => { await moveQuestion(bundle.questions, i, 1); await refresh(); })}
                  onDuplicate={() => run("dup", async () => {
                    await duplicateQuestion(bundle.questions, q);
                    await refresh();
                    setNotice(q.group_id ? "Both parts copied right below. Tap ✎ to change the copy." : "Copied right below. Tap ✎ to change the copy.");
                  })}
                  onDelete={() => run("del", async () => {
                    // Part 1 takes part 2 with it; part 2 alone leaves part 1 as a regular question.
                    const msg = !q.group_id ? "Delete this question?"
                      : (q.group_part ?? 1) === 1 ? "Delete both parts of this two-part question?"
                      : "Delete part 2? Part 1 stays as a regular question.";
                    if (!window.confirm(msg)) return;
                    await deleteQuestionOrPart(bundle.questions, q);
                    await refresh();
                  })}
                  onAddPart={isDraft && !q.group_id && q.qtype !== "tap_place" ? () => { setEditingId(null); setAddingPartFor(q.id); } : undefined}
                  onFixAnswer={isLive && q.qtype !== "tap_place" ? () => { setEditingId(null); setFixingId(f => (f === q.id ? null : q.id)); } : undefined}
                />
                </div>
              )}
              {isLive && fixingId === q.id && (
                <FixAnswerPanel q={q} onCancel={() => setFixingId(null)}
                  onSave={ids => run("fix", async () => {
                    const r = await fixRightAnswer(q.id, ids);
                    setFixingId(null);
                    await refresh();
                    setNotice(`Right answer fixed. ${r.regraded} answer${r.regraded === 1 ? "" : "s"} regraded, ${r.changed} changed from right to wrong or wrong to right.`
                      + (r.places_already_given ? " Places for this quiz were already given out and stay as they were." : ""));
                  })} />
              )}
              {isDraft && addingPartFor === q.id && (
                <div style={{ marginBottom: 8 }}>
                  <QuizQuestionEditor mode="draft" question={null} roster={roster} partTwoOf={q}
                    onCancel={() => setAddingPartFor(null)}
                    onSaveDraft={async (d: QuestionDraft) => {
                      await addPartTwo(bundle.questions, q, d);
                      setAddingPartFor(null); await refresh();
                      setNotice("Part 2 added. Players get it right after part 1.");
                    }} />
                </div>
              )}
              </Fragment>)}

              {isDraft && importing && (
                <ImportFromDocument onCancel={() => setImporting(false)}
                  onAdd={async drafts => {
                    const start = bundle.questions.reduce((m, x) => Math.max(m, x.sort_order), -1) + 1;
                    await addQuestions(bundle.quiz.id, drafts, start);
                    setImporting(false);
                    await refresh();
                    setNotice(`${drafts.length} question${drafts.length === 1 ? "" : "s"} added at the bottom.`);
                  }} />
              )}
              {isDraft && copying && (
                <CopyFromQuiz quizId={bundle.quiz.id} existing={bundle.questions}
                  onCancel={() => setCopying(false)}
                  onCopied={async n => { setCopying(false); await refresh(); setNotice(`${n} question${n === 1 ? "" : "s"} copied to the bottom.`); }}
                  onUseDiagram={play => { setCopying(false); setPlaySeed(play); setAddingPlayQ(true); }} />
              )}
              {isDraft && addingPlayQ && (
                <PlayQuestionPicker key={playSeed?.id ?? "picker"} quiz={bundle.quiz} fixedPlay={playSeed}
                  onCancel={() => { setAddingPlayQ(false); setPlaySeed(null); }}
                  onAdd={async (drafts) => {
                    const start = bundle.questions.reduce((m, x) => Math.max(m, x.sort_order), -1) + 1;
                    await addQuestions(bundle.quiz.id, drafts, start);
                    setAddingPlayQ(false); setPlaySeed(null);
                    await refresh();
                    setNotice(drafts.length > 1 ? "Two-part question added at the bottom." : "Play question added at the bottom.");
                  }} />
              )}
              {isDraft && editingId === "new" && (
                <div style={{ marginBottom: 8 }}>
                  <QuizQuestionEditor mode="draft" question={null} roster={roster}
                    showSection={!!quiz.scout_sheet_id} section={sections[sections.length - 1] ?? "personnel"}
                    onCancel={() => setEditingId(null)}
                    onSaveDraft={async (d: QuestionDraft) => {
                      const start = bundle.questions.reduce((m, x) => Math.max(m, x.sort_order), -1) + 1;
                      const ids = await addQuestions(bundle.quiz.id, [d], start);
                      // Scout quizzes: it goes at the end of the section picked, not the bottom.
                      const picked = scoutSectionOf(d.family);
                      if (quiz.scout_sheet_id && picked && ids.length) {
                        await placeInSection([...bundle.questions, { id: ids[0], group_id: null, family: d.family } as QuizQuestion], ids, picked);
                      }
                      setEditingId(null); await refresh();
                    }} />
                </div>
              )}

              {/* ── Draft actions ── */}
              {isDraft && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--border)" }}>
                  <button type="button" onClick={() => { setAddingPlayQ(false); setCopying(false); setEditingId("new"); }} style={secondaryBtn}>+ Add question</button>
                  <button type="button" onClick={() => { setEditingId(null); setCopying(false); setPlaySeed(null); setAddingPlayQ(true); }} style={secondaryBtn}>+ Play question</button>
                  <button type="button" onClick={() => { setEditingId(null); setAddingPlayQ(false); setImporting(false); setCopying(true); }} style={secondaryBtn}>⧉ Copy from another quiz</button>
                  <button type="button" onClick={() => { setEditingId(null); setAddingPlayQ(false); setCopying(false); setImporting(true); }} style={secondaryBtn}>📄 From a document</button>
                  {scoutSheetId && bundle.questions.length > 0 && (
                    <button type="button" onClick={rebuildScout} disabled={!!busy} style={secondaryBtn}>
                      {busy === "rebuild" ? "Building…" : "↻ Rebuild from sheet"}
                    </button>
                  )}
                  {quizKind(quiz) === "review" && bundle.questions.length > 0 && (
                    <button type="button" onClick={rebuildReview} disabled={!!busy} style={secondaryBtn}>
                      {busy === "rebuild" ? "Building…" : "↻ Rebuild from game"}
                    </button>
                  )}
                  {quizKind(quiz) === "plays" && bundle.questions.length > 0 && (
                    <button type="button" onClick={rebuildPlayDraft} disabled={!!busy} style={secondaryBtn}>
                      {busy === "rebuild" ? "Building…" : "↻ Rebuild from plays"}
                    </button>
                  )}
                  <span style={{ display: scoutSheetId ? "flex" : "none", gap: 6, alignItems: "center" }}>
                    <button type="button" onClick={draftWithAi} disabled={busy === "ai"} style={secondaryBtn}>
                      {busy === "ai" ? "Drafting…" : "✨ Draft with AI"}
                    </button>
                    <select value={aiCount} onChange={e => setAiCount(Number(e.target.value))} style={{ ...inputStyle, padding: "6px 8px" }}
                      aria-label="How many AI questions">
                      {[3, 6, 10].map(n => <option key={n} value={n}>{n}</option>)}
                    </select>
                  </span>
                  <span style={{ flex: 1 }} />
                  <button type="button" onClick={removeQuiz} disabled={!!busy} style={dangerBtn}>Delete draft</button>
                  <button type="button" onClick={publish} disabled={!!busy || bundle.questions.length === 0} style={primaryBtn}>
                    {busy === "publish" ? "Publishing…" : "Publish quiz"}
                  </button>
                </div>
              )}
              {isDraft && scoutSheetId && (
                <div style={{ ...label, marginTop: 8 }}>
                  AI drafts use the sheet's written descriptions, plans, notes and keys. Opposing players are sent by number only, never by name.
                </div>
              )}
            </>
          )}

          {newPlays.length > 0 && (isDraft || (isLive && !draft)) && (
            <div style={{ marginTop: 14, padding: "8px 12px", borderRadius: 8, fontSize: 12.5, lineHeight: 1.5,
              background: "rgba(240,192,64,0.12)", border: "1px solid rgba(186,117,23,0.55)", color: "var(--text)" }}>
              {newPlays.length} play{newPlays.length === 1 ? "" : "s"} added to this playbook since this quiz was built: {newPlays.join(", ")}.
              {" "}{isDraft ? "Press ↻ Rebuild from plays to add questions for them." : "Press ↻ Regenerate to start a new version that includes them."}
            </div>
          )}
          {newPlays.length > 0 && isLive && draft && (
            <div style={{ marginTop: 14, fontSize: 12, color: "var(--muted)" }}>
              {newPlays.length} play{newPlays.length === 1 ? "" : "s"} added since this version was built. Open the draft (v{draft.version}) to include them.
            </div>
          )}

          {/* ── Live / archived actions ── */}
          {!isDraft && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 16, paddingTop: 12, borderTop: "1px solid var(--border)" }}>
              {isLive && !draft && (scoutSheetId || quizKind(quiz) === "plays") && (
                <button type="button" onClick={regenerate} disabled={!!busy} style={secondaryBtn}>
                  {busy === "regenerate" ? "Building…" : "↻ Regenerate"}
                </button>
              )}
              <span style={{ flex: 1 }} />
              <button type="button" onClick={removeQuiz} disabled={!!busy} style={dangerBtn}>{scoutSheetId ? `Delete v${quiz.version}` : "Delete quiz"}</button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** "2026-10-09" from a stored due time, in the coach's own time zone. */
function toLocalDate(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** A picked date means "by the end of that day", local time. */
function endOfLocalDay(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d, 23, 59, 0).toISOString();
}

function QuestionRow(props: {
  q: QuizQuestion; index: number; nameOf: (id: string) => string;
  canEdit: boolean; canRearrange: boolean;
  onEdit: () => void; onUp: () => void; onDown: () => void; onDelete: () => void; onDuplicate: () => void;
  /** + Part 2 (drafts, questions without one). */
  onAddPart?: () => void;
  /** ⠿ drag handle (computers, drafts). */
  handle?: ReactNode;
  /** Published quizzes: fix the right answer and regrade. */
  onFixAnswer?: () => void;
}) {
  const { q, index, nameOf, canEdit, canRearrange } = props;
  const correct = q.options.find(o => o.id === q.correct_option_id);
  const isRight = (id: string) => q.qtype === "multi" ? q.correct_option_ids.includes(id) : id === correct?.id;
  const sourceKind = q.source === "ai" ? "info" : q.source === "coach" ? "good" : "plain";
  return (
    <div style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: "10px 0", borderTop: "1px solid var(--border)" }}>
      {props.handle && <span style={{ paddingTop: 1 }}>{props.handle}</span>}
      <span style={{ fontSize: 12, color: "var(--muted)", width: 18, paddingTop: 2 }}>{index + 1}</span>
      <div style={{ flex: 1, minWidth: 0 }}>
        {q.visual && (
          <div style={{ maxWidth: 220, marginBottom: 4 }}>
            <QuizPlayVisual visual={q.visual} compact />
          </div>
        )}
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", marginBottom: 3 }}>
          <span style={pill(q.qtype ? "warn" : sourceKind)}>{q.qtype ? ((q.family === "scout_play" || q.family === "scout_special") && q.qtype === "name_play" ? "Name that set" : qtypeLabel(q.qtype)) : SOURCE_LABEL[q.source]}</span>
          {q.group_part && <span style={pill("info")}>Part {q.group_part} of 2</span>}
          {q.visual?.caption && <span style={{ fontSize: 11, color: "var(--muted)" }}>{q.visual.caption}</span>}
          <span style={{ fontSize: 11, color: "var(--muted)" }}>
            {q.assignee_ids.length ? `→ ${q.assignee_ids.map(nameOf).join(", ")}` : "→ Everyone"}
          </span>
        </div>
        <div style={{ fontSize: 13, fontWeight: 600 }}>{q.prompt}</div>
        <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>
          {q.options.map(o => (
            <span key={o.id} style={{ marginRight: 10, color: isRight(o.id) ? "var(--success-text)" : undefined }}>
              {isRight(o.id) ? "✓ " : ""}{o.label}
            </span>
          ))}
          {q.qtype === "tap_place"
            ? <span style={{ color: "var(--success-text)" }}>✓ Correct spot comes from the play</span>
            : !correct && <span style={{ color: "var(--danger-text)" }}>No correct answer marked</span>}
        </div>
      </div>
      {canEdit && (
        <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
          {canRearrange && <button type="button" onClick={props.onUp} style={smallBtn} aria-label="Move up">↑</button>}
          {canRearrange && <button type="button" onClick={props.onDown} style={smallBtn} aria-label="Move down">↓</button>}
          {canRearrange && <button type="button" onClick={props.onDuplicate} style={smallBtn} aria-label="Duplicate" title="Copy this question right below it">⧉</button>}
          {props.onAddPart && <button type="button" onClick={props.onAddPart} style={smallBtn} title="Add a follow-up question, asked right after this one">+ Part 2</button>}
          {props.onFixAnswer && <button type="button" onClick={props.onFixAnswer} style={smallBtn} title="Marked the wrong answer as right? Fix it and regrade everyone">✓ Fix answer</button>}
          <button type="button" onClick={props.onEdit} style={smallBtn} aria-label="Edit">✎</button>
          {canRearrange && <button type="button" onClick={props.onDelete} style={smallBtn} aria-label="Delete">✕</button>}
        </div>
      )}
    </div>
  );
}

/**
 * ✓ Fix answer (published quizzes, SQL 254): pick the right answer(s), and
 * everyone who already answered is regraded.
 */
function FixAnswerPanel({ q, onSave, onCancel }: { q: QuizQuestion; onSave: (ids: string[]) => void; onCancel: () => void }) {
  const multi = q.qtype === "multi";
  const [picked, setPicked] = useState<string[]>(multi ? q.correct_option_ids : q.correct_option_id ? [q.correct_option_id] : []);
  const [err, setErr] = useState<string | null>(null);
  const same = multi
    ? picked.length === q.correct_option_ids.length && picked.every(id => q.correct_option_ids.includes(id))
    : picked[0] === q.correct_option_id;
  return (
    <div style={{ ...card, marginBottom: 8, borderColor: "rgba(240,192,64,0.5)" }}>
      <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 2 }}>✓ Fix the right answer</div>
      <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 8 }}>
        {multi ? "Tick every right answer." : "Pick the right answer."} Everyone who already answered is regraded — their score, points and review deck.
      </div>
      {q.options.map(o => {
        const on = picked.includes(o.id);
        return (
          <label key={o.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "5px 0", fontSize: 13, cursor: "pointer" }}>
            <input type={multi ? "checkbox" : "radio"} name={`fix-${q.id}`} checked={on}
              onChange={() => { setErr(null); setPicked(p => multi ? (on ? p.filter(x => x !== o.id) : [...p, o.id]) : [o.id]); }}
              style={{ width: 17, height: 17, accentColor: "#28b450" }} />
            <span style={{ color: on ? "var(--success-text)" : undefined, fontWeight: on ? 600 : 400 }}>{o.label}</span>
          </label>
        );
      })}
      {err && <div style={{ fontSize: 12, color: "var(--danger-text)" }} aria-live="polite">{err}</div>}
      <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
        <button type="button" style={primaryBtn} onClick={() => {
          if (!picked.length) { setErr(multi ? "Tick at least one right answer." : "Pick the right answer."); return; }
          if (same) { setErr("That's already the right answer."); return; }
          if (!window.confirm("Change the right answer and regrade everyone who already answered? Their scores and points will change.")) return;
          onSave(picked);
        }}>Fix and regrade</button>
        <button type="button" style={secondaryBtn} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
