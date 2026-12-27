// src/components/scouting/RosterPasteModal.tsx
// Scout sheet → Roster → 📋 Paste roster. Paste a roster from anywhere (a
// doc, a PDF, MaxPreps, a spreadsheet, or text copied out of a photo), check
// what was read, fix anything, then add them all at once. Read on the device
// (lib/rosterPaste.ts) -- nothing is sent anywhere. Players already on the
// sheet (same number or name) are left out so there are no doubles. It only
// adds players; it never changes the ones already there.

import { useMemo, useState } from "react";
import { inputStyle } from "../../lib/inputStyle";
import { parseRosterPaste, type RosterRow } from "../../lib/rosterPaste";
import { createScoutPlayer, updateScoutPlayer, type ScoutPlayer } from "../../lib/scoutSheets";

const POSITIONS = ["PG", "SG", "SF", "PF", "C", "G", "F", "G/F", "F/C"];
const GRADES = ["9", "10", "11", "12"];

interface Row extends RosterRow { include: boolean; dupe: boolean }

export default function RosterPasteModal({ scoutSheetId, existing, onClose, onAdded }: {
  scoutSheetId: string; existing: ScoutPlayer[]; onClose: () => void; onAdded: () => void;
}) {
  const [text, setText] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const isDupe = (r: RosterRow) => existing.some(p =>
    (r.number && p.number && String(p.number) === r.number) || p.name.trim().toLowerCase() === r.name.trim().toLowerCase());

  function read() {
    const parsed = parseRosterPaste(text).map(r => { const dupe = isDupe(r); return { ...r, dupe, include: !dupe }; });
    setRows(parsed);
    setErr(parsed.length ? null : "Couldn't find any players in that. Try one player per line, like: 22 Mohamed Nur G/F 12");
  }
  const set = (i: number, patch: Partial<Row>) => setRows(rs => (rs ?? []).map((r, k) => k === i ? { ...r, ...patch } : r));
  const chosen = useMemo(() => (rows ?? []).filter(r => r.include && r.name.trim()), [rows]);

  async function add() {
    setBusy(true); setErr(null);
    try {
      for (const r of chosen) {
        const p = await createScoutPlayer(scoutSheetId, r.name.trim());
        const patch: Record<string, unknown> = {};
        if (r.number) patch.number = r.number;
        if (r.position) patch.position = r.position;
        if (r.grade) patch.grade = r.grade;
        if (r.height) patch.height = r.height;
        if (Object.keys(patch).length) await updateScoutPlayer(p.id, patch as any);
      }
      onAdded();
      onClose();
    } catch (e: any) {
      setErr(`Stopped partway: ${e?.message ?? "couldn't save"}. Players added so far are on the sheet.`);
      onAdded();
    } finally { setBusy(false); }
  }

  const cell: React.CSSProperties = { padding: "4px 4px", borderTop: "1px solid var(--border)", verticalAlign: "middle" };
  const small: React.CSSProperties = { ...inputStyle, fontSize: 12.5, padding: "5px 6px", width: "100%", boxSizing: "border-box" };

  return (
    <div className="modal-overlay open" onClick={onClose}>
      <div className="log-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 760, width: "95%", maxHeight: "90vh", overflowY: "auto" }}>
        <button className="modal-close" onClick={onClose} aria-label="Close">✕</button>
        <h3 style={{ marginTop: 0 }}>📋 Paste a roster</h3>

        {!rows ? (
          <>
            <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 8, lineHeight: 1.5 }}>
              Copy their roster from a doc, a PDF, MaxPreps or the school's site, or a spreadsheet, and paste it here. One player per line works best: number, name, position, grade, height, in any order.
              <br /><b>From a photo:</b> on iPhone, open the photo, press and hold the text, then Copy. On Android use Google Lens, then Copy text. Then paste here.
              <br />It's read right here on your device. Nothing is sent anywhere.
            </div>
            <textarea autoFocus value={text} onChange={e => setText(e.target.value)} rows={10}
              placeholder={"22 Mohamed Nur G/F 12\n23 Mustafa Nur G/F 12\n33 Sandro Nebierdze C 6'0\" Jr"}
              style={{ ...inputStyle, width: "100%", boxSizing: "border-box", fontFamily: "inherit", fontSize: 13, resize: "vertical" }} />
            {err && <div style={{ fontSize: 12.5, color: "var(--danger-text)", marginTop: 6 }}>{err}</div>}
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button type="button" disabled={!text.trim()} onClick={read}
                style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "9px 18px", fontWeight: 700, cursor: text.trim() ? "pointer" : "default", opacity: text.trim() ? 1 : 0.5, fontFamily: "inherit" }}>
                Read roster
              </button>
            </div>
          </>
        ) : (
          <>
            <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 8 }}>
              Check it over. Fix anything it got wrong, and untick anyone you don't want.
              {rows.some(r => r.dupe) && " Players already on this sheet are unticked."}
            </div>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
              <thead>
                <tr style={{ textAlign: "left", color: "var(--muted)", fontSize: 11 }}>
                  <th style={{ width: 28 }}></th><th style={{ width: 56 }}>#</th><th>Name</th><th style={{ width: 82 }}>Pos</th><th style={{ width: 70 }}>Gr</th><th style={{ width: 62 }}>Ht</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} style={{ opacity: r.include ? 1 : 0.5 }}>
                    <td style={cell}><input type="checkbox" checked={r.include} onChange={e => set(i, { include: e.target.checked })} aria-label={`Add ${r.name}`} /></td>
                    <td style={cell}><input value={r.number} inputMode="numeric" onChange={e => set(i, { number: e.target.value.replace(/\D/g, "").slice(0, 3) })} style={small} /></td>
                    <td style={cell}>
                      <input value={r.name} onChange={e => set(i, { name: e.target.value })} style={small} />
                      {r.dupe && <div style={{ fontSize: 11, color: "var(--muted)" }}>Already on this sheet</div>}
                    </td>
                    <td style={cell}>
                      <select value={r.position} onChange={e => set(i, { position: e.target.value })} style={small}>
                        <option value="">—</option>
                        {POSITIONS.map(x => <option key={x} value={x}>{x}</option>)}
                        {r.position && !POSITIONS.includes(r.position) && <option value={r.position}>{r.position}</option>}
                      </select>
                    </td>
                    <td style={cell}>
                      <select value={r.grade} onChange={e => set(i, { grade: e.target.value })} style={small}>
                        <option value="">—</option>
                        {GRADES.map(x => <option key={x} value={x}>{x}</option>)}
                      </select>
                    </td>
                    <td style={cell}><input value={r.height} onChange={e => set(i, { height: e.target.value })} placeholder="6'2" style={small} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {err && <div style={{ fontSize: 12.5, color: "var(--danger-text)", marginTop: 8 }}>{err}</div>}
            <div style={{ display: "flex", gap: 8, marginTop: 12, alignItems: "center" }}>
              <button type="button" onClick={() => setRows(null)} disabled={busy}
                style={{ background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 14px", cursor: "pointer", fontFamily: "inherit" }}>
                ‹ Back to the text
              </button>
              <span style={{ flex: 1 }} />
              <button type="button" disabled={busy || !chosen.length} onClick={add}
                style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "9px 18px", fontWeight: 700, cursor: chosen.length ? "pointer" : "default", opacity: chosen.length && !busy ? 1 : 0.5, fontFamily: "inherit" }}>
                {busy ? "Adding…" : `Add ${chosen.length} player${chosen.length === 1 ? "" : "s"}`}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
