// src/components/gameday/ScoutPlaysImport.tsx
// "Import from scout sheet" on a game day sheet's Opponent group: pick a
// scout sheet, tick the sets, BLOBs and SLOBs to bring over, and each
// comes in as one line of shorthand ("Horns flare zoom") suggested from
// its name and description -- editable before it's added. The full
// description stays on the scout sheet. A linked drawing comes along.

import { useEffect, useState } from "react";
import { listScoutSheetsForPicking, getOffenseSets, getSpecials } from "../../lib/scoutSheets";
import { playShorthand, bulkCreateGameDayCalls, type GameDayCall } from "../../lib/gameDaySheets";
import { inputStyle } from "../../lib/inputStyle";

interface Props {
  sheetId: string;
  /** The calls already on the sheet, to grey out what's been brought over. */
  calls: GameDayCall[];
  onClose: () => void;
  onAdded: (created: GameDayCall[]) => void;
}

type Kind = "sets" | "blob" | "slob";
const SECTION_FOR: Record<Kind, string> = { sets: "opp_sets", blob: "opp_blobs", slob: "opp_slobs" };
const KIND_LABEL: Record<Kind, string> = { sets: "Sets", blob: "BLOBs", slob: "SLOBs" };

interface Item { id: string; kind: Kind; name: string; description: string | null; playId: string | null; shorthand: string; }

export default function ScoutPlaysImport({ sheetId, calls, onClose, onAdded }: Props) {
  const [sheets, setSheets] = useState<Awaited<ReturnType<typeof listScoutSheetsForPicking>> | null>(null);
  const [scoutId, setScoutId] = useState("");
  const [items, setItems] = useState<Item[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listScoutSheetsForPicking().then(list => {
      setSheets(list);
      if (list[0]) setScoutId(list[0].id);
    }).catch(e => setError(e?.message ?? "Couldn't load scout sheets."));
  }, []);

  useEffect(() => {
    if (!scoutId) return;
    setItems(null); setPicked(new Set());
    Promise.all([getOffenseSets(scoutId), getSpecials(scoutId)]).then(([sets, specials]) => {
      const out: Item[] = [
        ...sets.map(x => ({ id: x.id, kind: "sets" as Kind, name: x.call_name, description: x.description, playId: x.play_id, shorthand: playShorthand(x.call_name, x.description) })),
        ...specials.map(x => ({ id: x.id, kind: x.kind as Kind, name: x.call_name, description: x.description, playId: x.play_id, shorthand: playShorthand(x.call_name, x.description) })),
      ].filter(x => x.name.trim());
      setItems(out);
    }).catch(e => setError(e?.message ?? "Couldn't load that scout sheet."));
  }, [scoutId]);

  // On the sheet already: same section and the same name or shorthand.
  const already = (it: Item) => calls.some(c => c.section === SECTION_FOR[it.kind] &&
    [it.name.trim().toLowerCase(), it.shorthand.trim().toLowerCase()].includes(c.call_name.trim().toLowerCase()));

  async function add() {
    if (!items) return;
    setBusy(true); setError(null);
    try {
      const created: GameDayCall[] = [];
      for (const kind of ["sets", "blob", "slob"] as Kind[]) {
        const chosen = items.filter(it => it.kind === kind && picked.has(it.id) && it.shorthand.trim());
        if (!chosen.length) continue;
        const section = SECTION_FOR[kind];
        const inSection = calls.filter(c => c.section === section);
        const start = inSection.length ? Math.max(...inSection.map(c => c.sort_order)) + 1 : 0;
        created.push(...await bulkCreateGameDayCalls(sheetId, section, chosen.map(it => ({ callName: it.shorthand, playId: it.playId })), start));
      }
      onAdded(created);
    } catch (e: any) {
      setError(e?.message ?? "Couldn't add those.");
    } finally {
      setBusy(false);
    }
  }

  const box: React.CSSProperties = { background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 10, padding: 12, marginTop: 8 };
  return (
    <div style={box}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
        <strong style={{ fontSize: 13 }}>Import from scout sheet</strong>
        {sheets && sheets.length > 0 && (
          <select value={scoutId} onChange={e => setScoutId(e.target.value)} style={{ ...inputStyle, padding: "5px 8px", fontSize: 13, maxWidth: 320 }}>
            {sheets.map(s => (
              <option key={s.id} value={s.id}>
                {s.opponentName}{s.gameDate ? ` · ${new Date(s.gameDate + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : ""}
              </option>
            ))}
          </select>
        )}
      </div>
      {error && <div style={{ fontSize: 12, color: "var(--danger-text)", marginBottom: 6 }}>{error}</div>}
      {sheets && sheets.length === 0 && <div style={{ fontSize: 13, color: "var(--muted)" }}>No scout sheets yet.</div>}
      {scoutId && !items && !error && <div style={{ fontSize: 13, color: "var(--muted)" }}>Loading…</div>}
      {items && items.length === 0 && <div style={{ fontSize: 13, color: "var(--muted)" }}>That scout sheet has no sets, BLOBs or SLOBs yet.</div>}
      {items && items.length > 0 && (
        <>
          <div style={{ fontSize: 11.5, color: "var(--muted)", marginBottom: 6 }}>
            Each comes in as one line. The shorthand is suggested from the play's description — change it to however you call it.
          </div>
          {(["sets", "blob", "slob"] as Kind[]).map(kind => {
            const list = items.filter(it => it.kind === kind);
            if (!list.length) return null;
            return (
              <div key={kind} style={{ marginBottom: 8 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", letterSpacing: 0.4, margin: "6px 0 2px" }}>{KIND_LABEL[kind]}</div>
                {list.map(it => {
                  const on = picked.has(it.id);
                  const dup = already(it);
                  return (
                    <div key={it.id} style={{ display: "flex", gap: 8, alignItems: "flex-start", padding: "4px 0", borderTop: "1px solid var(--border)", opacity: dup ? 0.55 : 1 }}>
                      <input type="checkbox" checked={on} disabled={dup} style={{ marginTop: 4 }}
                        onChange={() => setPicked(p => { const n = new Set(p); n.has(it.id) ? n.delete(it.id) : n.add(it.id); return n; })} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        {on ? (
                          <input value={it.shorthand} onChange={e => setItems(cur => (cur ?? []).map(x => x.id === it.id ? { ...x, shorthand: e.target.value } : x))}
                            style={{ ...inputStyle, width: "100%", padding: "4px 8px", fontSize: 13, fontWeight: 600 }} aria-label={`Shorthand for ${it.name}`} />
                        ) : (
                          <div style={{ fontSize: 13, fontWeight: 600 }}>{it.shorthand}{dup && <span style={{ fontWeight: 400, color: "var(--muted)" }}> · already on the sheet</span>}</div>
                        )}
                        {it.description && <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 2 }}>{it.description}</div>}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </>
      )}
      <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
        <button type="button" onClick={add} disabled={busy || picked.size === 0}
          style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "7px 14px", fontSize: 13, fontWeight: 600, cursor: picked.size ? "pointer" : "default", opacity: picked.size ? 1 : 0.5 }}>
          {busy ? "Adding…" : `Add ${picked.size} to sheet`}
        </button>
        <button type="button" onClick={onClose} style={{ background: "none", border: "1px solid var(--border)", color: "var(--text)", borderRadius: 8, padding: "7px 14px", fontSize: 13, cursor: "pointer" }}>Cancel</button>
      </div>
    </div>
  );
}
