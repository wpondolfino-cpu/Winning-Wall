// src/components/coach/RosterManager.tsx
// Manage rosters (Varsity/JV/Freshman + any custom ones like a state
// tournament team). Permanent rosters always stay in every picker;
// seasonal rosters can be archived once the season/event is over and
// restored later without losing their history.

import { useState, useEffect } from "react";
import {
  Roster, RosterWithCount, getRosters, createRoster, updateRoster,
  archiveRoster, restoreRoster, deleteRoster, getAllPlayersLite, setPlayerRoster, setExtraRosters,
  PlayerForRosterPicker,
} from "../../lib/practicePlanner";
import SavedGroupingsManager from "./SavedGroupingsManager";
import AddPlayersToRosterModal from "./AddPlayersToRosterModal";

const PRESET_COLORS = ["#1a3fa8", "#8a8f98", "#e8e8e8", "#f0c040", "#5de098", "#d85a30", "#993c56"];

interface Props {
  onChanged?: () => void;
}

export default function RosterManager({ onChanged }: Props = {}) {
  const [rosters, setRosters]       = useState<RosterWithCount[]>([]);
  const [archived, setArchived]     = useState<RosterWithCount[]>([]);
  const [loading, setLoading]       = useState(true);
  const [showArchived, setShowArchived] = useState(false);
  const [showForm, setShowForm]     = useState(false);
  const [saving, setSaving]         = useState(false);
  const [error, setError]           = useState<string | null>(null);

  const [newName, setNewName]       = useState("");
  const [newColor, setNewColor]     = useState(PRESET_COLORS[0]);
  const [newType, setNewType]       = useState<"permanent" | "seasonal">("seasonal");
  const [newCoach, setNewCoach]     = useState("");

  const [editingId, setEditingId]   = useState<string | null>(null);
  const [editName, setEditName]     = useState("");
  const [editColor, setEditColor]   = useState("");
  const [editCoach, setEditCoach]   = useState("");
  const [groupingsRoster, setGroupingsRoster] = useState<RosterWithCount | null>(null);
  const [addPlayersRoster, setAddPlayersRoster] = useState<RosterWithCount | null>(null);
  const [allPlayers, setAllPlayers] = useState<PlayerForRosterPicker[]>([]);
  const [expandedRosterId, setExpandedRosterId] = useState<string | null>(null);
  const [movingPlayerId, setMovingPlayerId] = useState<string | null>(null);

  useEffect(() => { load(); }, []);

  async function load() {
    setLoading(true);
    const [active, all, players] = await Promise.all([getRosters(false), getRosters(true), getAllPlayersLite()]);
    setRosters(active);
    setArchived(all.filter(r => r.status === "archived"));
    setAllPlayers(players);
    setLoading(false);
  }

  /** Adds or removes a team this player also plays for (swing player, SQL 230). */
  async function toggleSwing(p: PlayerForRosterPicker, rosterId: string) {
    const now = p.extra_roster_ids ?? [];
    const next = now.includes(rosterId) ? now.filter(x => x !== rosterId) : [...now, rosterId];
    setMovingPlayerId(p.id);
    setAllPlayers(prev => prev.map(x => x.id === p.id ? { ...x, extra_roster_ids: next } : x));
    const { error } = await setExtraRosters(p.id, next);
    if (error) setError(/extra_roster_ids/.test(error) ? "Run SQL 230 to turn on swing players." : error);
    await load(); onChanged?.();
    setMovingPlayerId(null);
  }

  async function handleMovePlayer(playerId: string, newRosterId: string) {
    setMovingPlayerId(playerId);
    const { error } = await setPlayerRoster(playerId, newRosterId || null);
    if (error) setError(error);
    await load(); onChanged?.();
    setMovingPlayerId(null);
  }

  async function handleCreate() {
    if (!newName.trim()) return;
    setSaving(true); setError(null);
    const { error } = await createRoster({
      name: newName, color: newColor, roster_type: newType,
      default_coach_name: newCoach || undefined,
    });
    if (error) setError(error);
    else {
      setNewName(""); setNewCoach(""); setNewType("seasonal"); setShowForm(false);
      await load(); onChanged?.();
    }
    setSaving(false);
  }

  function startEdit(r: Roster) {
    setEditingId(r.id);
    setEditName(r.name);
    setEditColor(r.color);
    setEditCoach(r.default_coach_name ?? "");
  }

  async function saveEdit() {
    if (!editingId || !editName.trim()) return;
    setSaving(true); setError(null);
    const { error } = await updateRoster(editingId, {
      name: editName.trim(), color: editColor, default_coach_name: editCoach || null,
    });
    if (error) setError(error);
    else { setEditingId(null); await load(); onChanged?.(); }
    setSaving(false);
  }

  async function handleArchive(r: RosterWithCount) {
    if (!window.confirm(`Archive "${r.name}"? It'll drop out of the main pickers but every practice you've run with it stays intact — you can restore it anytime.`)) return;
    await archiveRoster(r.id);
    await load(); onChanged?.();
  }

  async function handleRestore(r: RosterWithCount) {
    await restoreRoster(r.id);
    await load(); onChanged?.();
  }

  async function handleDelete(r: RosterWithCount) {
    const memberWarning = r.member_count > 0 ? ` ${r.member_count} player${r.member_count === 1 ? "" : "s"} currently on it will show as having no roster.` : "";
    if (!window.confirm(`Permanently delete "${r.name}"? This can't be undone.${memberWarning} Any saved groupings for this roster will be deleted too.`)) return;
    const { error } = await deleteRoster(r.id);
    if (error) { setError(error); return; }
    await load(); onChanged?.();
  }

  function RosterRow({ r, archived: isArchived }: { r: RosterWithCount; archived?: boolean }) {
    const isEditing = editingId === r.id;
    return (
      <div style={{
        background: "var(--surface)", border: `1px solid var(--border)`, borderRadius: 10,
        padding: "12px 14px", display: "flex", flexDirection: "column", gap: isEditing ? 8 : 0,
      }}>
        {isEditing ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <input value={editName} onChange={e => setEditName(e.target.value)}
              style={inputStyle} />
            <input value={editCoach} onChange={e => setEditCoach(e.target.value)} placeholder="Default coach name (optional)"
              style={inputStyle} />
            <div style={{ display: "flex", gap: 6 }}>
              {PRESET_COLORS.map(c => (
                <button key={c} onClick={() => setEditColor(c)}
                  style={{
                    width: 24, height: 24, borderRadius: "50%", background: c, cursor: "pointer",
                    border: editColor === c ? "2px solid var(--gold)" : "1px solid var(--border)",
                  }} />
              ))}
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={saveEdit} disabled={saving} style={primaryBtn}>Save</button>
              <button onClick={() => setEditingId(null)} style={secondaryBtn}>Cancel</button>
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div style={{ width: 14, height: 14, borderRadius: "50%", background: r.color, flexShrink: 0 }} />
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text)" }}>
                {r.name} <span style={{ fontWeight: 400, color: "var(--muted)", fontSize: 12 }}>— {r.member_count} player{r.member_count === 1 ? "" : "s"}{(() => { const n = allPlayers.filter(p => p.home_roster_id !== r.id && (p.extra_roster_ids ?? []).includes(r.id)).length; return n ? ` · ${n} swing` : ""; })()}</span>
              </div>
              <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 2 }}>
                {r.roster_type === "permanent" ? "Permanent" : "Seasonal"}
                {r.default_coach_name ? ` · Coach: ${r.default_coach_name}` : ""}
              </div>
            </div>
            {!isArchived && (
              <button onClick={() => setExpandedRosterId(expandedRosterId === r.id ? null : r.id)} style={smallBtn}>
                {expandedRosterId === r.id ? "Hide" : "Players"}
              </button>
            )}
            {!isArchived && (
              <button onClick={() => setAddPlayersRoster(r)} style={smallBtn}>+ Add Players</button>
            )}
            {!isArchived && (
              <button onClick={() => startEdit(r)} style={smallBtn}>Edit</button>
            )}
            {!isArchived && (
              <button onClick={() => setGroupingsRoster(r)} style={smallBtn}>Groupings</button>
            )}
            {r.roster_type === "seasonal" && !isArchived && (
              <button onClick={() => handleArchive(r)} style={smallBtn}>Archive</button>
            )}
            {isArchived && (
              <button onClick={() => handleRestore(r)} style={smallBtn}>Restore</button>
            )}
            <button onClick={() => handleDelete(r)} style={dangerSmallBtn}>Delete</button>
          </div>
        )}
        {!isEditing && !isArchived && expandedRosterId === r.id && (
          <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--border)", display: "flex", flexDirection: "column", gap: 6 }}>
            {allPlayers.filter(p => p.home_roster_id === r.id || (p.extra_roster_ids ?? []).includes(r.id)).length === 0 && (
              <div style={{ fontSize: 12, color: "var(--muted)" }}>No players on {r.name} yet.</div>
            )}
            {allPlayers.filter(p => p.home_roster_id === r.id).map(p => (
              <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", paddingBottom: 4, borderBottom: "1px solid var(--border)" }}>
                <span style={{ fontSize: 12, flex: 1, minWidth: 120 }}>{p.name}</span>
                <select
                  value={r.id}
                  disabled={movingPlayerId === p.id}
                  onChange={e => handleMovePlayer(p.id, e.target.value)}
                  style={{ ...inputStyle, width: 150, padding: "4px 8px", fontSize: 11 }}
                >
                  {rosters.map(ro => <option key={ro.id} value={ro.id}>{ro.name}</option>)}
                  <option value="">— No roster —</option>
                </select>
                {/* Swing player: also on these teams' practices, games and announcements. */}
                {rosters.filter(ro => ro.id !== r.id && (ro as any).status !== "archived").length > 0 && (
                  <div style={{ flexBasis: "100%", display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 11, color: "var(--muted)" }}>Also plays for</span>
                    {rosters.filter(ro => ro.id !== r.id && (ro as any).status !== "archived").map(ro => {
                      const on = (p.extra_roster_ids ?? []).includes(ro.id);
                      return (
                        <button key={ro.id} disabled={movingPlayerId === p.id} onClick={() => toggleSwing(p, ro.id)}
                          style={{ fontSize: 11, fontWeight: 600, padding: "2px 8px", borderRadius: 6, cursor: "pointer", fontFamily: "inherit",
                            border: `1px solid ${on ? "var(--royal)" : "var(--border)"}`, background: on ? "rgba(26,63,168,0.18)" : "transparent",
                            color: on ? "var(--royal-light, #8fa8ff)" : "var(--muted)" }}>
                          {on ? "✓ " : "+ "}{ro.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ))}
            {/* Swing players whose home is another team. */}
            {allPlayers.filter(p => p.home_roster_id !== r.id && (p.extra_roster_ids ?? []).includes(r.id)).map(p => (
              <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span style={{ fontSize: 12, flex: 1, minWidth: 120 }}>{p.name}</span>
                <span style={{ fontSize: 10.5, fontWeight: 700, padding: "2px 7px", borderRadius: 5, background: "rgba(240,192,64,0.15)", color: "var(--gold-text)" }}>
                  Swing · home {rosters.find(ro => ro.id === p.home_roster_id)?.name ?? "none"}
                </span>
                <button disabled={movingPlayerId === p.id} onClick={() => toggleSwing(p, r.id)}
                  style={{ fontSize: 11, padding: "2px 8px", borderRadius: 6, border: "1px solid var(--border)", background: "transparent", color: "var(--muted)", cursor: "pointer", fontFamily: "inherit" }}>
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 14, padding: "16px 20px", marginBottom: 24 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
        <div>
          <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 18, color: "var(--title)", letterSpacing: 1 }}>Rosters</div>
          <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>Manage teams — Varsity, JV, Freshman, and any custom rosters</div>
        </div>
        <button onClick={() => setShowForm(s => !s)} style={primaryBtn}>
          {showForm ? "Cancel" : "+ New roster"}
        </button>
      </div>

      {error && (
        <div style={{ fontSize: 12, color: "var(--tx-f09595)", background: "rgba(226,75,74,0.08)", border: "1px solid rgba(226,75,74,0.2)", borderRadius: 8, padding: "8px 10px", marginBottom: 10 }}>
          {error}
        </div>
      )}

      {showForm && (
        <div style={{ background: "var(--surface)", border: "1px solid rgba(26,63,168,0.3)", borderRadius: 10, padding: 14, marginBottom: 14, display: "flex", flexDirection: "column", gap: 8 }}>
          <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="Roster name (e.g. State Tournament Team)" style={inputStyle} />
          <input value={newCoach} onChange={e => setNewCoach(e.target.value)} placeholder="Default coach name (optional)" style={inputStyle} />
          <div style={{ display: "flex", gap: 6 }}>
            {PRESET_COLORS.map(c => (
              <button key={c} onClick={() => setNewColor(c)}
                style={{ width: 24, height: 24, borderRadius: "50%", background: c, cursor: "pointer", border: newColor === c ? "2px solid var(--gold)" : "1px solid var(--border)" }} />
            ))}
          </div>
          <div style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 12, color: "var(--muted)" }}>
            <label style={{ display: "flex", gap: 4, alignItems: "center", cursor: "pointer" }}>
              <input type="radio" checked={newType === "permanent"} onChange={() => setNewType("permanent")} />
              Permanent — always visible in every picker
            </label>
          </div>
          <div style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 12, color: "var(--muted)" }}>
            <label style={{ display: "flex", gap: 4, alignItems: "center", cursor: "pointer" }}>
              <input type="radio" checked={newType === "seasonal"} onChange={() => setNewType("seasonal")} />
              Seasonal — can be archived once the season/event ends
            </label>
          </div>
          <button onClick={handleCreate} disabled={saving || !newName.trim()} style={primaryBtn}>
            {saving ? "Creating…" : "Create roster"}
          </button>
        </div>
      )}

      {loading ? (
        <div style={{ textAlign: "center", color: "var(--muted)", padding: "20px 0", fontSize: 13 }}>Loading…</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {rosters.map(r => <RosterRow key={r.id} r={r} />)}
        </div>
      )}

      {archived.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <button onClick={() => setShowArchived(s => !s)} style={{ ...smallBtn, marginBottom: 8 }}>
            {showArchived ? "Hide" : "Show"} archived ({archived.length})
          </button>
          {showArchived && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {archived.map(r => <RosterRow key={r.id} r={r} archived />)}
            </div>
          )}
        </div>
      )}

      {groupingsRoster && (
        <SavedGroupingsManager roster={groupingsRoster} onClose={() => setGroupingsRoster(null)} />
      )}

      {addPlayersRoster && (
        <AddPlayersToRosterModal
          roster={addPlayersRoster}
          onClose={() => setAddPlayersRoster(null)}
          onAdded={() => { load(); onChanged?.(); }}
        />
      )}
    </div>
  );
}

const inputStyle: React.CSSProperties = {
  width: "100%", background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8,
  padding: "9px 12px", color: "var(--text)", fontSize: 13, fontFamily: "inherit", outline: "none", boxSizing: "border-box",
};
const primaryBtn: React.CSSProperties = {
  background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "7px 14px",
  fontSize: 12, fontWeight: 600, fontFamily: "inherit", cursor: "pointer",
};
const secondaryBtn: React.CSSProperties = {
  background: "var(--surface2)", color: "var(--muted)", border: "1px solid var(--border)", borderRadius: 8,
  padding: "7px 14px", fontSize: 12, fontFamily: "inherit", cursor: "pointer",
};
const smallBtn: React.CSSProperties = {
  background: "var(--surface2)", border: "1px solid var(--border)", color: "var(--muted)", borderRadius: 6,
  padding: "5px 10px", fontSize: 11, fontFamily: "inherit", cursor: "pointer",
};
const dangerSmallBtn: React.CSSProperties = {
  background: "rgba(226,75,74,0.08)", border: "1px solid rgba(226,75,74,0.2)", color: "var(--danger-text)", borderRadius: 6,
  padding: "5px 10px", fontSize: 11, fontFamily: "inherit", cursor: "pointer",
};
