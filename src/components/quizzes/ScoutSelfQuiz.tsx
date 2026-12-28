// src/components/quizzes/ScoutSelfQuiz.tsx
// Quiz myself on a scout: a player picks a published scout sheet and the
// parts of it to practice -- Personnel (their matchup and the other team's
// players), Offense, Defense, Specials, Keys -- and gets a practice quiz
// in the sheet's order.
//
// Built and graded on the player's device (QuizPreview's selfStudy mode),
// like Quiz myself on a playbook. Nothing is written anywhere but the
// time spent, which counts as film study (SQL 240).

import { useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";
import { listPublishedScoutSheets } from "../../lib/scoutSheets";
import { formatDateOnly } from "../../lib/schedule";
import {
  buildScoutSelfQuiz, draftsToBundle, SCOUT_SECTIONS, SCOUT_SECTION_LABEL,
  type QuizBundle, type ScoutSection,
} from "../../lib/quizzes";
import { useSelfQuizTimer } from "../../lib/playViewTime";
import QuizPreview from "./QuizPreview";
import { card, primaryBtn, secondaryBtn } from "./quizStyles";

interface Props {
  onClose: () => void;
  /** Open on this sheet (from inside a scout sheet). Omit to pick one. */
  scoutSheetId?: string;
}

const COUNTS: (number | null)[] = [5, 10, 20, null];
const SECTION_HINT: Record<ScoutSection, string> = {
  personnel: "Your matchup and their players",
  offense: "Their offense and sets",
  defense: "Their defenses, press and inbounds D",
  specials: "Their BLOB and SLOB sets",
  keys: "Our keys to the game",
};

export default function ScoutSelfQuiz({ onClose, scoutSheetId }: Props) {
  const [sheets, setSheets] = useState<{ id: string; opponentName: string; gameDate: string | null }[] | null>(null);
  const [sheetId, setSheetId] = useState<string | null>(scoutSheetId ?? null);
  const [sections, setSections] = useState<Set<ScoutSection>>(new Set(SCOUT_SECTIONS));
  const [count, setCount] = useState<number | null>(10);
  const [bundle, setBundle] = useState<QuizBundle | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Time taking it counts as film study (SQL 240): only the time, never answers.
  useSelfQuizTimer(bundle ? bundle.quiz.id : null);

  useEffect(() => {
    listPublishedScoutSheets()
      .then(list => {
        setSheets(list);
        if (!scoutSheetId && list.length) setSheetId(list[0].id);
      })
      .catch(e => setError(e?.message ?? "Couldn't load the scout sheets."));
  }, [scoutSheetId]);

  const sheet = sheets?.find(s => s.id === sheetId) ?? null;

  async function build() {
    if (!sheetId) { setNotice("Pick a scout first."); return; }
    if (!sections.size) { setNotice("Pick at least one part of the scout."); return; }
    setBusy(true); setNotice(null);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      const { drafts, hasMatchup } = await buildScoutSelfQuiz(sheetId, user?.id ?? null, { sections: [...sections], count });
      if (!drafts.length) {
        setNotice("That part of the scout doesn't have enough filled in to make questions yet. Try another part.");
        return;
      }
      setNotice(sections.has("personnel") && !hasMatchup ? "You're not assigned a matchup on this scout, so there are no matchup questions." : null);
      setBundle(draftsToBundle(drafts, `Quiz myself · ${sheet?.opponentName ?? "Scout"}`));
    } catch (e: any) {
      setNotice(e?.message ?? "Couldn't build the quiz — try again.");
    } finally {
      setBusy(false);
    }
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
  const dateLabel = (d: string | null) => d ? formatDateOnly(d, { weekday: "short", month: "short", day: "numeric" }) : "No game set";

  return (
    <div>
      <button type="button" onClick={onClose} style={{ background: "none", border: "none", color: "var(--muted)", cursor: "pointer", fontSize: 13, marginBottom: 10, padding: 0 }}>← Back</button>
      <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 2 }}>🎯 Quiz myself on a scout</div>
      <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 12 }}>
        Pick the parts of the scout you want to work on. Your answers and score aren't saved — coaches only see how long you spend, as film study time.
      </div>

      {error && <div className="error-msg">{error}</div>}
      {!sheets && !error && <div style={{ fontSize: 13, color: "var(--muted)" }}>Loading scouts…</div>}
      {sheets && sheets.length === 0 && (
        <div style={{ fontSize: 13, color: "var(--muted)" }}>No scouts to quiz yourself on yet. Once a coach publishes one, it shows up here.</div>
      )}

      {sheets && sheets.length > 0 && (
        <>
          {!scoutSheetId ? (
            <label style={{ display: "block", fontSize: 13, marginBottom: 12 }}>
              <span style={{ color: "var(--muted)", display: "block", marginBottom: 4 }}>Scout</span>
              <select value={sheetId ?? ""} onChange={e => setSheetId(e.target.value)}
                style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface2)", color: "var(--text)", fontFamily: "inherit", fontSize: 14 }}>
                {sheets.map(s => <option key={s.id} value={s.id}>{s.opponentName} · {dateLabel(s.gameDate)}</option>)}
              </select>
            </label>
          ) : sheet && (
            <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 10 }}>{sheet.opponentName} <span style={{ fontSize: 12, fontWeight: 400, color: "var(--muted)" }}>· {dateLabel(sheet.gameDate)}</span></div>
          )}

          <div style={{ ...card, padding: "8px 12px", marginBottom: 10 }}>
            {SCOUT_SECTIONS.map(sec => (
              <label key={sec} style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 0", fontSize: 14, cursor: "pointer" }}>
                <input type="checkbox" checked={sections.has(sec)}
                  onChange={() => setSections(prev => { const x = new Set(prev); x.has(sec) ? x.delete(sec) : x.add(sec); return x; })} />
                <span style={{ fontWeight: 600 }}>{SCOUT_SECTION_LABEL[sec]}</span>
                <span style={{ fontSize: 12, color: "var(--muted)" }}>{SECTION_HINT[sec]}</span>
              </label>
            ))}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", margin: "4px 0 12px", fontSize: 13 }}>
            <span style={{ color: "var(--muted)" }}>Questions</span>
            {COUNTS.map(c => (
              <button key={String(c)} type="button" onClick={() => setCount(c)} style={chip(count === c)}>{c ?? "All"}</button>
            ))}
          </div>
          {notice && <div style={{ fontSize: 13, color: "var(--danger-text)", marginBottom: 8 }}>{notice}</div>}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" onClick={build} disabled={busy} style={primaryBtn}>{busy ? "Building…" : "Start quiz"}</button>
            <button type="button" onClick={onClose} style={secondaryBtn}>Cancel</button>
          </div>
        </>
      )}
    </div>
  );
}
