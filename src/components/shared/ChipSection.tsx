// src/components/shared/ChipSection.tsx
// A row of tap-to-pick chips on a scout sheet. Coaches (canEdit) can also
// change the list of choices with ✎ Edit: reword (✎) or remove (✕) any
// chip, or "Reset to original". The list is the program's, for every new
// sheet (SQL 247, lib/scoutChips.ts); sheets already made keep what they
// picked. Chips added with "+ Add" join the list too.
// Without listKey (or before SQL 247) it works as before: the app's list.

import { useEffect, useRef, useState } from "react";
import { inputStyle } from "../../lib/inputStyle";
import { useChipLists, saveChipList, resetChipList } from "../../lib/scoutChips";

interface Props {
  label: string;
  /** The app's original choices for this section. */
  options: string[];
  selected: string[];
  onToggle: (v: string) => void;
  onAddCustom: (v: string) => void;
  /** Which saved list this section uses (one per section, e.g. "PRESS_PLAN_OPTS"). */
  listKey?: string;
  /** Coaches: may change the list. */
  canEdit?: boolean;
}

export default function ChipSection({ label, options, selected, onToggle, onAddCustom, listKey, canEdit = false }: Props) {
  const lists = useChipLists();
  const saved = listKey ? lists?.[listKey] : undefined;
  const choices = saved ?? options;
  const [adding, setAdding] = useState(false);
  const [custom, setCustom] = useState("");
  const [editing, setEditing] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [err, setErr] = useState<string | null>(null);
  // Rewording a chip this sheet has picked: un-pick the old wording now,
  // pick the new one once that has saved (each pick saves the sheet).
  const pendingPick = useRef<{ from: string; to: string } | null>(null);
  useEffect(() => {
    const p = pendingPick.current;
    if (p && !selected.includes(p.from)) {
      pendingPick.current = null;
      if (!selected.includes(p.to)) onToggle(p.to);
    }
  }, [selected]);

  const canChange = canEdit && !!listKey;
  const all = Array.from(new Set([...choices, ...selected]));

  async function save(next: string[]) {
    if (!listKey) return;
    setErr(await saveChipList(listKey, next));
  }
  function add(v: string) {
    onAddCustom(v);
    if (canChange && !choices.includes(v)) save([...choices, v]);
  }
  async function rename(from: string, to: string) {
    const t = to.trim();
    setRenaming(null);
    if (!t || t === from) return;
    const next = choices.includes(from) ? choices.map(c => c === from ? t : c) : [...choices, t];
    await save(next);
    if (selected.includes(from)) { pendingPick.current = { from, to: t }; onToggle(from); }
  }

  const chipBase: React.CSSProperties = { fontSize: 12, padding: "5px 10px", borderRadius: 8, display: "flex", alignItems: "center", gap: 6 };
  const iconBtn = (color: string): React.CSSProperties => ({ background: "none", border: "none", padding: 0, cursor: "pointer", fontSize: 12, lineHeight: 1, color, fontFamily: "inherit" });

  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
        <div style={{ fontSize: 11, color: "var(--muted)", textTransform: "uppercase", letterSpacing: 0.5 }}>
          {label}{editing && <span style={{ textTransform: "none", letterSpacing: 0 }}> · editing the list</span>}
        </div>
        {canChange && (
          <span style={{ marginLeft: "auto", display: "flex", gap: 10, alignItems: "center" }}>
            {editing && saved && (
              <button type="button" style={iconBtn("var(--muted)")}
                onClick={async () => { if (confirm(`Put "${label}" back to the app's original choices? Sheets already made keep what they picked.`)) { setErr(await resetChipList(listKey!)); } }}>
                Reset to original
              </button>
            )}
            <button type="button" onClick={() => { setEditing(e => !e); setRenaming(null); setErr(null); }}
              style={editing
                ? { fontSize: 11.5, fontWeight: 600, padding: "3px 10px", borderRadius: 7, border: "none", background: "var(--royal)", color: "#fff", cursor: "pointer", fontFamily: "inherit" }
                : iconBtn("var(--royal-light)")}>
              {editing ? "Done" : "✎ Edit"}
            </button>
          </span>
        )}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, padding: editing ? 8 : 0, borderRadius: 10, border: editing ? "1px solid var(--royal-light)" : "none" }}>
        {all.map(opt => {
          const on = selected.includes(opt);
          if (editing && renaming === opt) {
            return (
              <span key={opt} style={{ display: "flex", gap: 4, alignItems: "center" }}>
                <input autoFocus value={draft} onChange={e => setDraft(e.target.value)} aria-label={`Reword "${opt}"`}
                  onKeyDown={e => { if (e.key === "Enter") rename(opt, draft); if (e.key === "Escape") setRenaming(null); }}
                  style={{ ...inputStyle, fontSize: 12, padding: "4px 8px", width: Math.min(320, Math.max(120, draft.length * 7 + 30)) }} />
                <button type="button" onClick={() => rename(opt, draft)}
                  style={{ fontSize: 11.5, fontWeight: 600, padding: "4px 9px", borderRadius: 7, border: "none", background: "var(--royal)", color: "#fff", cursor: "pointer", fontFamily: "inherit" }}>Save</button>
              </span>
            );
          }
          if (editing) {
            const onList = choices.includes(opt);
            return (
              <span key={opt} style={{ ...chipBase, background: "var(--surface2)", color: "var(--text)", border: `1px solid ${on ? "var(--royal-light)" : "var(--border)"}` }}>
                {opt}
                <button type="button" aria-label={`Reword "${opt}"`} title="Reword" style={iconBtn("var(--royal-light)")}
                  onClick={() => { setRenaming(opt); setDraft(opt); }}>✎</button>
                {onList && (
                  <button type="button" aria-label={`Remove "${opt}" from the list`} title={on ? "Take off the list (stays on this sheet while picked)" : "Take off the list"}
                    style={iconBtn("var(--danger-text, #c0392b)")} onClick={() => save(choices.filter(c => c !== opt))}>✕</button>
                )}
              </span>
            );
          }
          return (
            <span key={opt} onClick={() => onToggle(opt)}
              style={{ ...chipBase, cursor: "pointer",
                background: on ? "rgba(26,63,168,0.15)" : "var(--surface2)", color: on ? "var(--royal-light)" : "var(--muted)",
                border: `1px solid ${on ? "var(--royal-light)" : "var(--border)"}` }}>
              {opt}
              {on && <span onClick={(e) => { e.stopPropagation(); onToggle(opt); }} style={{ fontSize: 12, lineHeight: 1 }}>×</span>}
            </span>
          );
        })}
        {!adding ? (
          <span onClick={() => setAdding(true)}
            style={{ cursor: "pointer", fontSize: 12, padding: "5px 10px", borderRadius: 8, background: "var(--surface2)", color: "var(--muted)", border: "1px dashed var(--border)" }}>
            + Add
          </span>
        ) : (
          <span style={{ display: "flex", gap: 4 }}>
            <input autoFocus value={custom} onChange={e => setCustom(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter" && custom.trim()) { add(custom.trim()); setCustom(""); setAdding(false); } if (e.key === "Escape") { setAdding(false); setCustom(""); } }}
              placeholder="New tag…" style={{ ...inputStyle, fontSize: 12, padding: "4px 8px", width: 100 }} />
            <button type="button" onClick={() => { if (custom.trim()) { add(custom.trim()); setCustom(""); setAdding(false); } }}
              style={{ fontSize: 12, padding: "4px 8px" }}>Add</button>
          </span>
        )}
      </div>
      {editing && <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 4 }}>Changes the choices on every new scout sheet in your program. Sheets already made keep what they picked.</div>}
      {err && <div style={{ fontSize: 12, color: "var(--danger-text, #c0392b)", marginTop: 4 }}>{err}</div>}
    </div>
  );
}
