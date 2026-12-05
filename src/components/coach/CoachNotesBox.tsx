// src/components/coach/CoachNotesBox.tsx
// Coach notes at the bottom of the practice designer: Film, Stats and
// General (SQL 233). For the clips shown in film and the numbers talked
// about, so they don't crowd the drill notes. They print under the groups
// on the one-page sheet (and under the schedule on the full sheet). Kept
// in a coaches-only table: publishing the practice never shows them to
// players or parents. Each part saves when you leave it.

import { useEffect, useRef, useState } from "react";
import { getCoachNotes, saveCoachNotes, type CoachNotes } from "../../lib/practicePlanner";
import NotesBox from "./NotesBox";

const PARTS: { key: keyof CoachNotes; label: string; placeholder: string }[] = [
  { key: "film", label: "Film", placeholder: "- Clip 3: help side late on the skip" },
  { key: "stats", label: "Stats", placeholder: "- 14 turnovers vs Taunton (goal under 10)" },
  { key: "general", label: "General", placeholder: "Anything else for today…" },
];

export default function CoachNotesBox({ practiceId }: { practiceId: string }) {
  const [notes, setNotes] = useState<CoachNotes>({ film: "", stats: "", general: "" });
  const saved = useRef<CoachNotes>({ film: "", stats: "", general: "" });
  const [status, setStatus] = useState<"" | "saving" | "saved" | string>("");

  useEffect(() => {
    let live = true;
    const empty = { film: "", stats: "", general: "" };
    setNotes(empty); saved.current = empty; setStatus("");
    getCoachNotes(practiceId).then(n => { if (live && n) { setNotes(n); saved.current = n; } });
    return () => { live = false; };
  }, [practiceId]);

  async function save(key: keyof CoachNotes, value: string) {
    const next = { ...saved.current, [key]: value };
    if (next[key] === saved.current[key]) return;
    setStatus("saving");
    const { error } = await saveCoachNotes(practiceId, next);
    if (error) { setStatus(error); return; }
    saved.current = next;
    setStatus("saved");
    setTimeout(() => setStatus(s => (s === "saved" ? "" : s)), 1500);
  }

  return (
    <div className="coach-notes" style={{ marginTop: 18, border: "1px solid var(--border)", borderRadius: 12, padding: "12px 14px", background: "var(--surface2, transparent)" }}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>Coach notes</div>
        <div style={{ fontSize: 11, color: status && status !== "saving" && status !== "saved" ? "var(--tx-ff9b9b, #e24b4a)" : "var(--muted)" }}>
          {status === "saving" ? "Saving…" : status === "saved" ? "Saved" : status || "🔒 Coaches only · prints under the groups"}
        </div>
      </div>
      {PARTS.map(p => (
        <div key={p.key} style={{ marginTop: 10 }}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.4, textTransform: "uppercase", color: "var(--muted)", marginBottom: 4 }}>{p.label}</div>
          <NotesBox value={notes[p.key]} placeholder={p.placeholder}
            onChange={v => setNotes(n => ({ ...n, [p.key]: v }))}
            onBlur={v => void save(p.key, v)} />
        </div>
      ))}
    </div>
  );
}
