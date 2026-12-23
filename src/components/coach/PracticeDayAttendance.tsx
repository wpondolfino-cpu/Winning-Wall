// src/components/coach/PracticeDayAttendance.tsx
// A fast, standalone attendance screen — separate from the full
// PracticeBuilder editor, reading/writing the same
// practice_attendance_overrides data. Built for a coach standing in
// the gym: big tap targets, "Mark all present" for the common case,
// and grouped by team (each alphabetical by last name, call-ups at
// the bottom of whichever team they joined) for mixed practices.
//
// Tryout practices (SQL 224) also list the tryout pool under its own
// heading. Pool kids are here unless tapped out, like everyone else, but
// there's no excused/unexcused for them.
//
// Attendance completion is a single timestamp on the practice row
// (attendance_taken_at), stamped only by the explicit "Complete
// attendance" button below — never on an individual checkbox toggle —
// and overwritten (not logged) on every later re-completion.

import { time12 } from "../../lib/scheduleImport";
import { useState, useEffect, useCallback } from "react";
import { supabase } from "../../lib/supabase";
import {
  Roster, Practice, AttendanceOverride,
  getRosters, getPractice, getAttendanceOverrides, setAttendanceOverride,
  clearAttendanceOverride, markAttendanceTaken, lastNameKey,
  setAbsenceExcused, countGroupsHolding, getTryoutPlayers, getTryoutAbsent, setTryoutAbsent, getCurrentSeason, TryoutPlayer, practiceTeamOf, practiceTeamFor, rosterBelow, teamTimesLabel } from "../../lib/practicePlanner";

interface PlayerLite { id: string; name: string; home_roster_id: string | null; extra_roster_ids?: string[] | null; }

interface Props {
  practiceId: string;
  onClose: () => void;
  onSaved: () => void; // lets the Practice Weeks list refresh its reference chip
}

export default function PracticeDayAttendance({ practiceId, onClose, onSaved }: Props) {
  const [practice, setPractice] = useState<Practice | null>(null);
  const [rosters, setRosters] = useState<Roster[]>([]);
  // Every team, for "one level down" call-ups (Varsity calls up JV).
  const [allTeams, setAllTeams] = useState<Roster[]>([]);
  const [players, setPlayers] = useState<PlayerLite[]>([]);
  const [overrides, setOverrides] = useState<AttendanceOverride[]>([]);
  const [loading, setLoading] = useState(true);
  const [completing, setCompleting] = useState(false);
  const [toast, setToast] = useState("");
  const [showCallUpFor, setShowCallUpFor] = useState<string | null>(null); // roster id whose call-up picker is open
  const [pool, setPool] = useState<TryoutPlayer[]>([]);
  const [poolOut, setPoolOut] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    setLoading(true);
    const [p, allRosters, { data: allPlayers }, ov] = await Promise.all([
      getPractice(practiceId),
      getRosters(),
      supabase.from("profiles").select("id,name,home_roster_id,extra_roster_ids").eq("role", "player"),
      getAttendanceOverrides(practiceId),
    ]);
    setPractice(p);
    setRosters(allRosters.filter(r => (p?.roster_ids ?? []).includes(r.id)).sort((a, b) => a.sort_order - b.sort_order));
    setAllTeams(allRosters);
    setPlayers(allPlayers ?? []);
    setOverrides(ov);
    // Tryouts: the pool in contention for this practice's teams, same as the practice designer shows.
    if ((p as any)?.is_tryout) {
      const season = await getCurrentSeason().catch(() => null);
      const [kids, out] = await Promise.all([getTryoutPlayers(season?.id ?? null, false, p?.roster_ids ?? []), getTryoutAbsent(practiceId)]);
      setPool(kids); setPoolOut(out);
    } else { setPool([]); setPoolOut(new Set()); }
    setLoading(false);
  }, [practiceId]);

  useEffect(() => { load(); }, [load]);

  function showToast(msg: string, ms = 3000) { setToast(msg); setTimeout(() => setToast(t => (t === msg ? "" : t)), ms); }

  /** After marking someone out: are they in any groups that now need changing? */
  async function warnIfGrouped(id: string, name: string) {
    const n = await countGroupsHolding(practiceId, id).catch(() => 0);
    if (n > 0) showToast(`⚠ ${name.split(" ")[0]} is in ${n} group${n === 1 ? "" : "s"} in this practice. They're highlighted in the practice so you can swap them.`, 6000);
  }

  const absentIds = new Set(overrides.filter(o => o.override_type === "absent").map(o => o.player_id));
  // true / false / null — null means the coach hasn't said yet.
  const excusedFlag = new Map(overrides.filter(o => o.override_type === "absent").map(o => [o.player_id, o.excused]));
  const callUps = overrides.filter(o => o.override_type === "call_up");

  async function toggleAbsent(playerId: string) {
    const goingOut = !absentIds.has(playerId);
    if (!goingOut) await clearAttendanceOverride(practiceId, playerId);
    else await setAttendanceOverride(practiceId, playerId, "absent");
    setOverrides(await getAttendanceOverrides(practiceId));
    if (goingOut) void warnIfGrouped(playerId, players.find(p => p.id === playerId)?.name ?? "They");
  }

  /** Excused / unexcused on an absence. Tapping the selected one clears it
   *  back to unanswered, so a mis-tap isn't stuck. */
  async function setExcused(playerId: string, value: boolean) {
    const current = excusedFlag.get(playerId);
    await setAbsenceExcused(practiceId, playerId, current === value ? null : value);
    setOverrides(await getAttendanceOverrides(practiceId));
  }

  async function markAllPresent() {
    const excused = [...absentIds];
    await Promise.all([
      ...excused.map(id => clearAttendanceOverride(practiceId, id)),
      ...[...poolOut].map(id => setTryoutAbsent(practiceId, id, false)),
    ]);
    setOverrides(await getAttendanceOverrides(practiceId));
    if (poolOut.size) setPoolOut(new Set());
  }

  async function togglePoolOut(id: string) {
    const out = !poolOut.has(id);
    setPoolOut(prev => { const n = new Set(prev); out ? n.add(id) : n.delete(id); return n; });
    const { error } = await setTryoutAbsent(practiceId, id, out);
    if (error) { showToast("Error: " + error); setPoolOut(await getTryoutAbsent(practiceId)); return; }
    if (out) void warnIfGrouped(id, pool.find(t => t.id === id)?.name ?? "They");
  }

  async function addCallUp(playerId: string, rosterId: string) {
    await setAttendanceOverride(practiceId, playerId, "call_up", undefined, rosterId);
    setShowCallUpFor(null);
    setOverrides(await getAttendanceOverrides(practiceId));
  }

  async function removeCallUp(playerId: string) {
    await clearAttendanceOverride(practiceId, playerId);
    setOverrides(await getAttendanceOverrides(practiceId));
  }

  async function handleComplete() {
    setCompleting(true);
    const { error } = await markAttendanceTaken(practiceId);
    if (error) { showToast("Error: " + error); setCompleting(false); return; }
    setPractice(await getPractice(practiceId));
    setCompleting(false);
    showToast("Attendance completed");
    onSaved();
  }

  if (loading || !practice) return <div style={{ padding: 20, color: "var(--muted)", fontSize: 13 }}>Loading…</div>;

  function formatDate(d: string) {
    return new Date(d + "T00:00:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  }
  function formatTimestamp(ts: string) {
    return new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }

  // Call-ups come from the team one level down (Varsity <- JV <- Freshman);
  // the bottom team has none. A JV kid already here moves up for the day.
  const practiceTeams = rosters.map(r => r.id);
  const teamToday = (p: PlayerLite) => practiceTeamFor(p, practiceTeams, callUps);
  const callUpCandidatesFor = (rosterId: string) => {
    const below = rosterBelow(allTeams, rosterId);
    if (!below) return [];
    return players.filter(p => [p.home_roster_id, ...(p.extra_roster_ids ?? [])].includes(below.id)
      && teamToday(p) !== rosterId && !callUps.some(o => o.player_id === p.id))
      .sort((a, b) => lastNameKey(a.name).localeCompare(lastNameKey(b.name)));
  };

  let totalAttending = 0;
  let totalRoster = 0;

  return (
    <div style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 14, padding: "18px 20px", maxWidth: 480, margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 4 }}>
        <div>
          <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 20, color: "var(--title)", letterSpacing: 1 }}>Practice day</div>
          <div style={{ fontSize: 13, color: "var(--muted)" }}>{formatDate(practice.practice_date)} @ {time12(practice.start_time)}</div>
          {teamTimesLabel(practice, rosters) && <div style={{ fontSize: 12, color: "var(--muted)" }}>{teamTimesLabel(practice, rosters)}</div>}
        </div>
        <button onClick={onClose} style={secondaryBtn}>Close</button>
      </div>

      {practice.attendance_taken_at && (
        <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 10 }}>
          Last completed {formatTimestamp(practice.attendance_taken_at)}
        </div>
      )}

      <button onClick={markAllPresent} style={{ ...primaryBtn, width: "100%", marginBottom: 14 }}>✔ Mark all present</button>

      {rosters.map(roster => {
        const base = players
          // Home team, or a team they swing to (listed once, under home if both are here).
          .filter(p => practiceTeamOf(p, practiceTeams) === roster.id && !callUps.some(o => o.player_id === p.id && o.called_up_to_roster_id && o.called_up_to_roster_id !== roster.id))
          .sort((a, b) => lastNameKey(a.name).localeCompare(lastNameKey(b.name)));
        const rosterCallUps = callUps
          .filter(o => o.called_up_to_roster_id === roster.id)
          .map(o => players.find(p => p.id === o.player_id))
          .filter((p): p is PlayerLite => !!p)
          .sort((a, b) => lastNameKey(a.name).localeCompare(lastNameKey(b.name)));

        const attending = [...base, ...rosterCallUps].filter(p => !absentIds.has(p.id)).length;
        totalAttending += attending;
        totalRoster += base.length + rosterCallUps.length;

        return (
          <div key={roster.id} style={{ marginBottom: 16 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ width: 8, height: 8, borderRadius: "50%", background: roster.color, display: "inline-block" }} />
                <span style={{ fontWeight: 700, fontSize: 13, color: "var(--text)" }}>{roster.name}</span>
              </div>
              <span style={{ fontSize: 11, color: "var(--muted)" }}>{attending} / {base.length + rosterCallUps.length}</span>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
              {[...base, ...rosterCallUps].map(p => {
                const absent = absentIds.has(p.id);
                const isCallUp = rosterCallUps.some(c => c.id === p.id);
                const flag = excusedFlag.get(p.id);
                const pill = (label: string, value: boolean) => (
                  <button onClick={() => setExcused(p.id, value)}
                    style={{
                      fontSize: 11, fontWeight: 600, padding: "3px 10px", borderRadius: 6, cursor: "pointer",
                      fontFamily: "inherit",
                      border: flag === value ? "1px solid transparent" : "1px solid var(--border)",
                      background: flag === value ? (value ? "rgba(40,180,80,0.18)" : "rgba(255,107,107,0.15)") : "transparent",
                      color: flag === value ? (value ? "var(--success-text)" : "var(--danger-text)") : "var(--muted)",
                    }}>
                    {label}
                  </button>
                );
                return (
                  <div key={p.id}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    {isCallUp ? (
                      // Call-ups don't get an absent toggle — "absent" and "called up"
                      // share one override row in the database, so toggling this would
                      // silently overwrite (and lose) their call-up record. If they're
                      // not coming after all, remove the call-up entirely instead.
                      <div style={{
                        flex: 1, display: "flex", justifyContent: "space-between", alignItems: "center",
                        padding: "9px 12px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface)",
                      }}>
                        <span style={{ fontSize: 13, color: "var(--text)" }}>{p.name}</span>
                        <span style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 6, background: "rgba(40,180,80,0.15)", color: "var(--success-text)" }}>
                          Present
                        </span>
                      </div>
                    ) : (
                      <button onClick={() => toggleAbsent(p.id)}
                        style={{
                          flex: 1, display: "flex", justifyContent: "space-between", alignItems: "center",
                          padding: "9px 12px", borderRadius: 8, border: "1px solid var(--border)",
                          background: "var(--surface)", cursor: "pointer", textAlign: "left",
                        }}>
                        <span style={{ fontSize: 13, color: absent ? "var(--muted)" : "var(--text)", textDecoration: absent ? "line-through" : "none" }}>
                          {p.name}
                        </span>
                        <span style={{
                          fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 6,
                          background: absent ? "rgba(255,107,107,0.12)" : "rgba(40,180,80,0.15)",
                          color: absent ? "var(--danger-text)" : "var(--success-text)",
                        }}>
                          {absent ? "Absent" : "Present"}
                        </span>
                      </button>
                    )}
                    {isCallUp && <button onClick={() => removeCallUp(p.id)} title="Remove call-up" style={iconBtn}>✕</button>}
                  </div>
                  {absent && !isCallUp && (
                    // Did you know about it — the thing that changes what you
                    // do. Neither selected means you haven't said, which is
                    // left alone rather than assumed either way.
                    <div style={{ display: "flex", gap: 6, alignItems: "center", padding: "5px 0 2px 12px" }}>
                      {pill("Excused", true)}
                      {pill("Unexcused", false)}
                    </div>
                  )}
                  </div>
                );
              })}
              {base.length + rosterCallUps.length === 0 && <div style={{ fontSize: 12, color: "var(--muted)" }}>No players on this roster.</div>}
            </div>

            {callUpCandidatesFor(roster.id).length === 0 ? null : showCallUpFor === roster.id ? (
              <select autoFocus onChange={e => { if (e.target.value) addCallUp(e.target.value, roster.id); }} style={{ ...inputStyle, marginTop: 6 }} defaultValue="">
                <option value="">Choose a {rosterBelow(allTeams, roster.id)?.name} player…</option>
                {callUpCandidatesFor(roster.id).map(p => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            ) : (
              <button onClick={() => setShowCallUpFor(roster.id)} style={{ ...smallBtn, marginTop: 6 }}>+ Call up from {rosterBelow(allTeams, roster.id)?.name}</button>
            )}
          </div>
        );
      })}

      {/* Tryout pool: kids not on a team yet. A pool kid linked to an account
          that's already listed above (on one of these teams, or called up)
          isn't listed twice. */}
      {(() => {
        if (!pool.length) return null;
        const above = new Set<string>([
          ...players.filter(p => practiceTeamOf(p, practiceTeams) !== null).map(p => p.id),
          ...callUps.map(o => o.player_id),
        ]);
        const nameOf = new Map(players.map(p => [p.id, p.name]));
        const kids = pool.filter(t => !(t.linked_profile_id && above.has(t.linked_profile_id)))
          .map(t => ({ id: t.id, name: (t.linked_profile_id && nameOf.get(t.linked_profile_id)) || t.name }))
          .sort((a, b) => lastNameKey(a.name).localeCompare(lastNameKey(b.name)));
        if (!kids.length) return null;
        const here = kids.filter(k => !poolOut.has(k.id)).length;
        totalAttending += here;
        totalRoster += kids.length;
        return (
          <div style={{ marginBottom: 16 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
              <span style={{ fontWeight: 700, fontSize: 13, color: "var(--info-text)" }}>🏀 Tryout pool</span>
              <span style={{ fontSize: 11, color: "var(--muted)" }}>{here} / {kids.length}</span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
              {kids.map(k => {
                const out = poolOut.has(k.id);
                return (
                  <button key={k.id} onClick={() => togglePoolOut(k.id)}
                    style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "9px 12px", borderRadius: 8,
                             border: "1px solid var(--border)", background: "var(--surface)", cursor: "pointer", textAlign: "left", fontFamily: "inherit" }}>
                    <span style={{ fontSize: 13, color: out ? "var(--muted)" : "var(--text)", textDecoration: out ? "line-through" : "none" }}>{k.name}</span>
                    <span style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 6,
                                   background: out ? "rgba(255,107,107,0.12)" : "rgba(40,180,80,0.15)",
                                   color: out ? "var(--danger-text)" : "var(--success-text)" }}>
                      {out ? "Absent" : "Present"}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })()}

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", padding: "10px 0", borderTop: "1px solid var(--border)", marginBottom: 12 }}>
        <span style={{ fontSize: 13, color: "var(--muted)" }}>Attending</span>
        <span style={{ fontSize: 18, fontWeight: 700, color: "var(--text)" }}>{totalAttending} / {totalRoster}</span>
      </div>

      <button onClick={handleComplete} disabled={completing} style={{ ...primaryBtn, width: "100%" }}>
        {completing ? "Saving…" : "✔ Complete attendance"}
      </button>

      {/* Pinned to the bottom of the screen so it's seen wherever you tapped. */}
      {toast && (
        <div role="status" style={{ position: "fixed", left: "50%", bottom: 20, transform: "translateX(-50%)", width: "min(440px, calc(100vw - 32px))", boxSizing: "border-box",
                                     background: "#1c2742", color: "#eef2ff", border: "1px solid rgba(147,180,255,0.45)", borderRadius: 10, padding: "10px 14px",
                                     fontSize: 13, lineHeight: 1.45, zIndex: 80, boxShadow: "0 8px 24px rgba(0,0,0,0.45)", textAlign: "center" }}>
          {toast}
        </div>
      )}
    </div>
  );
}

const primaryBtn: React.CSSProperties = {
  background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "10px 16px",
  fontSize: 13, fontWeight: 700, fontFamily: "inherit", cursor: "pointer",
};
const secondaryBtn: React.CSSProperties = {
  background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 8,
  padding: "8px 14px", fontSize: 12, fontWeight: 600, fontFamily: "inherit", cursor: "pointer",
};
const smallBtn: React.CSSProperties = {
  background: "none", border: "1px solid var(--border)", color: "var(--text)", borderRadius: 7,
  padding: "6px 10px", fontSize: 12, fontFamily: "inherit", cursor: "pointer",
};
const iconBtn: React.CSSProperties = {
  background: "none", border: "none", fontSize: 14, cursor: "pointer", padding: "2px 6px", color: "var(--muted)",
};
const inputStyle: React.CSSProperties = {
  width: "100%", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8,
  padding: "9px 12px", color: "var(--text)", fontSize: 13, fontFamily: "inherit", outline: "none", boxSizing: "border-box",
};
