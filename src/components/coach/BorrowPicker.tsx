// src/components/coach/BorrowPicker.tsx
// "+ Borrow from JV" in a split block's Groups / Station Groups: pull a
// player from the team below for this one drill. They show tagged "(JV)",
// and the team below's drills in the same block leave them out.

interface Option { id: string; name: string }

export default function BorrowPicker({ from, options, onAdd }: { from: string; options: Option[]; onAdd: (id: string) => void }) {
  if (!options.length) return null;
  return (
    <select
      defaultValue=""
      onChange={(e) => { if (e.target.value) onAdd(e.target.value); e.target.value = ""; }}
      title={`Pull a ${from} player into this drill only`}
      style={{ fontSize: 12, padding: "5px 8px", borderRadius: 7, border: "1px dashed var(--border)", background: "var(--surface2)", color: "var(--text)", fontFamily: "inherit", cursor: "pointer" }}
    >
      <option value="">+ Borrow from {from}…</option>
      {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
    </select>
  );
}
