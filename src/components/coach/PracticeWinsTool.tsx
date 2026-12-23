// src/components/coach/PracticeWinsTool.tsx
import { useState, useEffect, useCallback } from "react";
import { formatDateOnly } from "../../lib/schedule";
import { supabase } from "../../lib/supabase";
import { getPractice, getRosters, getWinnableDrills, WinnableDrill, Practice, getAttendanceOverrides, practiceTeamFor, getTryoutPlayers, getTryoutAbsent, getCurrentSeason } from "../../lib/practicePlanner";
import { PracticeWin, getPracticeWins, logPracticeWinsFor, deletePracticeWins } from "../../lib/practiceWins";
import { inputStyle } from "../../lib/inputStyle";

interface Props {
  practiceId: string;
  onClose: () => void;
}

/**
 * Someone who can win. Keyed by whatever id the practice uses for them:
 * an account id, or a tryout pool id. A pool kid with a linked account
 * carries both, so the win counts on the account right away.
 */
interface Person { id: string; name: string; player_id: string | null; tryout_id: string | null; home_roster_id: string | null; }

// Groups flat win rows back into the tap-clusters they were logged in
// (same drill name + created within a couple seconds of each other),
// so the log reads as "who won together" rather than one row per name.
function groupWins(wins: PracticeWin[]): { key: string; drillName: string | null; ids: string[]; rows: PracticeWin[]; when: string }[] {
  const groups: { key: string; drillName: string | null; ids: string[]; rows: PracticeWin[]; when: string; t: number }[] = [];
  const sorted = [...wins].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  for (const w of sorted) {
    const t = new Date(w.created_at).getTime();
    const existing = groups.find(g => g.drillName === w.drill_name && g.rows[0].segment_drill_id === w.segment_drill_id && Math.abs(g.t - t) < 3000);
    if (existing) { existing.ids.push(w.id); existing.rows.push(w); }
    else { groups.push({ key: w.id, drillName: w.drill_name, ids: [w.id], rows: [w], when: w.created_at, t }); }
  }
  return groups;
}

export default function PracticeWinsTool({ practiceId, onClose }: Props) {
  const [practice, setPractice] = useState<Practice | null>(null);
  // Everyone who could turn up in a group, by id.
  const [people, setPeople] = useState<Map<string, Person>>(new Map());
  // The plain list, when a drill has no groups: each team, then the tryout pool.
  const [sections, setSections] = useState<{ key: string; title: string; ids: string[] }[]>([]);
  const [absent, setAbsent] = useState<Set<string>>(new Set());
  const [wins, setWins] = useState<PracticeWin[]>([]);
  const [drillName, setDrillName] = useState("");
  // Drill first, then who won. Typing a name between blocks is the worst
  // possible input, and it's what makes "Shell Drill" and "shell drill"
  // two rows in the history.
  const [winnable, setWinnable] = useState<WinnableDrill[]>([]);
  const [winnableLoaded, setWinnableLoaded] = useState(false);
  const [pickedDrill, setPickedDrill] = useState<WinnableDrill | null>(null);
  const [freeText, setFreeText] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showEveryone, setShowEveryone] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const p = await getPractice(practiceId);
    const rosterIds = p?.roster_ids ?? [];
    const [allRosters, { data: allPlayers }, w, overrides, pool, poolOut] = await Promise.all([
      getRosters(),
      supabase.from("profiles").select("id,name,home_roster_id,extra_roster_ids").eq("role", "player"),
      getPracticeWins(practiceId),
      getAttendanceOverrides(practiceId),
      p?.is_tryout ? getCurrentSeason().then(season => getTryoutPlayers(season?.id ?? null, false, rosterIds)) : Promise.resolve([]),
      p?.is_tryout ? getTryoutAbsent(practiceId) : Promise.resolve(new Set<string>()),
    ]);
    const map = new Map<string, Person>();
    ((allPlayers ?? []) as any[]).forEach(pl => map.set(pl.id, { id: pl.id, name: pl.name, player_id: pl.id, tryout_id: null, home_roster_id: pl.home_roster_id }));
    pool.forEach(t => map.set(t.id, {
      id: t.id, name: (t.linked_profile_id && map.get(t.linked_profile_id)?.name) || t.name,
      player_id: t.linked_profile_id ?? null, tryout_id: t.id, home_roster_id: null,
    }));
    const myRosters = allRosters.filter(r => rosterIds.includes(r.id));
    const secs = myRosters.map(r => ({
      key: r.id, title: r.name,
      // Home team, or the team they swing to here (listed once).
      // A call-up counts with the team they were called up to.
      ids: ((allPlayers ?? []) as any[]).filter(pl => practiceTeamFor(pl, rosterIds, overrides) === r.id).map(pl => pl.id as string),
    }));
    const onTeams = new Set(secs.flatMap(s => s.ids));
    const poolHere = pool.filter(t => !(t.linked_profile_id && onTeams.has(t.linked_profile_id)));
    if (poolHere.length) secs.push({ key: "pool", title: "Tryout pool", ids: poolHere.map(t => t.id) });
    setPractice(p);
    setPeople(map);
    setSections(secs.filter(s => s.ids.length));
    setAbsent(new Set([...overrides.filter(o => o.override_type === "absent").map(o => o.player_id), ...poolOut]));
    setWins(w);
  }, [practiceId]);

  useEffect(() => { load().catch(console.error); }, [load]);
  // The drill list loads alongside (not after) the rest, and only once:
  // logging a win doesn't change which drills can be won.
  useEffect(() => {
    setWinnableLoaded(false);
    getWinnableDrills(practiceId).then(setWinnable).catch(console.error).finally(() => setWinnableLoaded(true));
  }, [practiceId]);

  function toggleSelect(id: string) {
    if (absent.has(id)) return;
    setSelected(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  async function submitLog() {
    if (!selected.size) return;
    setSaving(true);
    setError(null);
    try {
      const name = pickedDrill ? (pickedDrill.label?.trim() || pickedDrill.title) : drillName;
      // One win each, even if the same kid was tapped under two ids.
      const seen = new Set<string>();
      const winners = [...selected].map(id => {
        const pp = people.get(id);
        return pp ? { player_id: pp.player_id, tryout_player_id: pp.tryout_id } : { player_id: id, tryout_player_id: null };
      }).filter(w => {
        const k = w.player_id ?? w.tryout_player_id ?? "";
        if (seen.has(k)) return false;
        seen.add(k); return true;
      });
      await logPracticeWinsFor(practiceId, winners, name, pickedDrill?.drillId ?? null);
      // Clear the names but keep the drill — three rounds at one station
      // shouldn't mean re-picking it three times.
      setSelected(new Set());
      if (!pickedDrill) setDrillName("");
      await load();
    } catch (e: any) {
      setError(/tryout_player_id|null value in column "player_id"/.test(e?.message ?? "")
        ? "Wins for tryout kids without an account need SQL 226 run first."
        : "Couldn't log that: " + (e?.message ?? "unknown error"));
    } finally {
      setSaving(false);
    }
  }

  async function undoGroup(ids: string[]) {
    await deletePracticeWins(ids);
    load();
  }

  const nameOf = (id: string) => people.get(id)?.name ?? "Someone";
  const winnerName = (w: PracticeWin) =>
    (w.tryout_player_id && people.get(w.tryout_player_id)?.name) || (w.player_id && people.get(w.player_id)?.name) || "Someone";
  // A drill in the practice more than once is numbered (1st, 2nd…) so each
  // copy keeps its own tally. Wins from before SQL 238 have no copy on
  // them, so they're counted on the first copy with that name.
  const nameOfDrill = (d: WinnableDrill) => d.label?.trim() || d.title;
  const copyNo = new Map<string, { n: number; of: number }>();
  {
    const seenCount = new Map<string, number>();
    const total = new Map<string, number>();
    winnable.forEach(d => total.set(nameOfDrill(d), (total.get(nameOfDrill(d)) ?? 0) + 1));
    winnable.forEach(d => {
      const n = (seenCount.get(nameOfDrill(d)) ?? 0) + 1;
      seenCount.set(nameOfDrill(d), n);
      copyNo.set(d.drillId, { n, of: total.get(nameOfDrill(d)) ?? 1 });
    });
  }
  const ordinal = (n: number) => `${n}${n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th"}`;
  const loggedOn = (d: WinnableDrill) => wins.filter(w =>
    w.segment_drill_id ? w.segment_drill_id === d.drillId
      : w.drill_name === nameOfDrill(d) && (copyNo.get(d.drillId)?.n ?? 1) === 1).length;
  const copyLabel = (segmentDrillId: string | null | undefined) => {
    const c = segmentDrillId ? copyNo.get(segmentDrillId) : undefined;
    return c && c.of > 1 ? ` (${ordinal(c.n)} time)` : "";
  };
  const logged = groupWins(wins).map(g => ({ ...g, names: g.rows.map(winnerName) }));
  const groupsHere = pickedDrill?.groups.filter(g => g.memberIds.length > 0) ?? [];
  const isRotation = groupsHere.length > 1 && groupsHere[0]?.label.startsWith("Group ");

  if (!practice) return <div style={{ padding: 24 }}>Loading…</div>;

  const nameBtn = (id: string) => {
    const on = selected.has(id);
    const out = absent.has(id);
    return (
      <button key={id} type="button" onClick={() => toggleSelect(id)} disabled={out}
        title={out ? "Out today" : undefined}
        style={{ padding: "9px 8px", borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: out ? "default" : "pointer", textAlign: "left", fontFamily: "inherit",
          background: on ? "var(--royal)" : "var(--surface2)", color: on ? "#fff" : out ? "var(--muted)" : "var(--text)",
          border: `1px solid ${on ? "var(--royal-light)" : "var(--border)"}`,
          textDecoration: out ? "line-through" : "none", opacity: out ? 0.7 : 1 }}>
        {nameOf(id)}
      </button>
    );
  };
  return (
    <div style={{ maxWidth: 480, margin: "0 auto" }}>
      <button type="button" onClick={onClose} style={{ background: "none", border: "none", color: "var(--muted)", cursor: "pointer", fontSize: 13, marginBottom: 12 }}>← Close</button>
      <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 14 }}>Practice Wins — {formatDateOnly(practice.practice_date)}</div>

      {/* 1 — which drill. Tapping one keeps it selected after you log, so
          three rounds at a station is three taps rather than three
          re-picks. The count is what "it disappears once logged" was
          reaching for, without blocking a second win on the same drill. */}
      {winnable.length > 0 && !freeText && (
        <>
          <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 6 }}>Which drill</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 5, marginBottom: 12 }}>
            {winnable.map(d => {
              const on = pickedDrill?.drillId === d.drillId;
              const logged = loggedOn(d);
              const copy = copyNo.get(d.drillId);
              return (
                <button key={d.drillId}
                  onClick={() => { setPickedDrill(on ? null : d); setSelected(new Set()); }}
                  style={{
                    textAlign: "left", fontSize: 13, padding: "9px 11px", borderRadius: 8, cursor: "pointer",
                    fontFamily: "inherit", fontWeight: 600,
                    border: `1px solid ${on ? "var(--gold)" : "var(--border)"}`,
                    background: on ? "rgba(240,192,64,0.12)" : "var(--surface2)",
                    color: on ? "var(--gold-text)" : "var(--text)",
                  }}>
                  {d.title}{d.label ? ` · ${d.label}` : ""}
                  {copy && copy.of > 1 && <span style={{ fontWeight: 400, color: "var(--muted)" }}> · {ordinal(copy.n)} time</span>}
                  {logged > 0 && <span style={{ float: "right", fontSize: 11, color: "var(--muted)", fontWeight: 400 }}>{logged} logged</span>}
                </button>
              );
            })}
          </div>
          <button onClick={() => { setFreeText(true); setPickedDrill(null); }}
            style={{ background: "none", border: "none", color: "var(--muted)", fontSize: 11.5, cursor: "pointer", padding: 0, marginBottom: 12 }}>
            Something else…
          </button>
        </>
      )}

      {!winnableLoaded && !freeText && (
        <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 12 }}>Loading this practice&rsquo;s drills…</div>
      )}

      {(freeText || (winnableLoaded && winnable.length === 0)) && (
        <>
          <input value={drillName} onChange={e => setDrillName(e.target.value)} placeholder="Drill (optional)" style={{ ...inputStyle, width: "100%", marginBottom: 6 }} />
          {winnable.length > 0 && (
            <button onClick={() => { setFreeText(false); setDrillName(""); }}
              style={{ background: "none", border: "none", color: "var(--muted)", fontSize: 11.5, cursor: "pointer", padding: 0, marginBottom: 10 }}>
              ← Back to the practice&rsquo;s drills
            </button>
          )}
          {winnable.length === 0 && (
            <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 10, lineHeight: 1.5 }}>
              No drills in this practice are marked as ones somebody wins. Tick &ldquo;Somebody wins this drill&rdquo; in the drill library to have them offered here.
            </div>
          )}
        </>
      )}

      {/* 2 — who won. Each group lists its people: tap one winner per
          group, or "Whole group" when the group won together. Then one
          Log tap saves them all. */}
      {groupsHere.length > 0 && (
        <>
          <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 6 }}>
            {isRotation ? "Rotation groups" : "Groups at this drill"} · tap a name{groupsHere.some(g => g.teams) ? ", a team's Won" : ""}, or the whole group
          </div>
          <div style={{ display: "grid", gridTemplateColumns: `repeat(auto-fit, minmax(${groupsHere.some(g => g.teams) ? 260 : 160}px, 1fr))`, gap: 8, marginBottom: 10 }}>
            {groupsHere.map((g, gi) => {
              const here = g.memberIds.filter(id => !absent.has(id));
              const all = here.length > 0 && here.every(id => selected.has(id));
              const picked = here.filter(id => selected.has(id)).length;
              return (
                <div key={gi} style={{ border: `1px solid ${picked ? "var(--royal)" : "var(--border)"}`, borderRadius: 10, padding: 8, background: "var(--surface)" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, marginBottom: 6 }}>
                    <span style={{ fontSize: 13, fontWeight: 700 }}>
                      {g.label} <span style={{ fontWeight: 400, color: "var(--muted)" }}>({here.length})</span>
                    </span>
                    <button type="button"
                      onClick={() => setSelected(prev => {
                        const next = new Set(prev);
                        all ? here.forEach(id => next.delete(id)) : here.forEach(id => next.add(id));
                        return next;
                      })}
                      style={{ fontSize: 11, fontWeight: 600, padding: "4px 8px", borderRadius: 6, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap",
                        border: `1px solid ${all ? "var(--royal)" : "var(--border)"}`,
                        background: all ? "var(--royal)" : "transparent", color: all ? "#fff" : "var(--text)" }}>
                      Whole group
                    </button>
                  </div>
                  {g.teams ? (
                    // Split into teams: each team can win together.
                    <div style={{ display: "grid", gridTemplateColumns: g.teams.length === 2 ? "1fr 1fr" : "1fr", gap: 6 }}>
                      {g.teams.map((team, ti) => {
                        const teamHere = team.filter(id => !absent.has(id));
                        const teamAll = teamHere.length > 0 && teamHere.every(id => selected.has(id));
                        return (
                          <div key={ti} style={{ border: `1px solid ${teamAll ? "var(--royal)" : "var(--border)"}`, borderRadius: 8, padding: 6 }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 4, marginBottom: 4 }}>
                              <span style={{ fontSize: 12, fontWeight: 700 }}>Team {ti + 1}</span>
                              <button type="button"
                                onClick={() => setSelected(prev => {
                                  const next = new Set(prev);
                                  teamAll ? teamHere.forEach(id => next.delete(id)) : teamHere.forEach(id => next.add(id));
                                  return next;
                                })}
                                style={{ fontSize: 11, fontWeight: 600, padding: "3px 8px", borderRadius: 6, cursor: "pointer", fontFamily: "inherit",
                                  border: `1px solid ${teamAll ? "var(--royal)" : "var(--border)"}`,
                                  background: teamAll ? "var(--royal)" : "transparent", color: teamAll ? "#fff" : "var(--text)" }}>
                                Won
                              </button>
                            </div>
                            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                              {team.map(nameBtn)}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    {g.memberIds.map(nameBtn)}
                  </div>
                  )}
                </div>
              );
            })}
          </div>
          <button type="button" onClick={() => setShowEveryone(v => !v)}
            style={{ background: "none", border: "none", color: "var(--muted)", fontSize: 11.5, cursor: "pointer", padding: 0, marginBottom: 12, fontFamily: "inherit" }}>
            {showEveryone ? "Hide everyone else" : "Someone not in a group…"}
          </button>
        </>
      )}

      {/* The plain list: a drill with no groups, free text, or someone
          who wasn't put in a group. */}
      {(groupsHere.length === 0 || showEveryone) && sections.map(sec => {
        const pool = pickedDrill?.poolIds;
        const ids = sec.ids.filter(id => !pool || pool.includes(id));
        if (!ids.length) return null;
        return (
          <div key={sec.key} style={{ marginBottom: 14 }}>
            {(sections.length > 1 || sec.key === "pool") && <div style={{ fontSize: 11, color: "var(--muted)", textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 6 }}>{sec.title}</div>}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              {ids.map(nameBtn)}
            </div>
          </div>
        );
      })}

      {error && <div style={{ fontSize: 12, color: "var(--tx-ff9b9b)", marginBottom: 8 }}>{error}</div>}

      <button type="button" onClick={submitLog} disabled={!selected.size || saving}
        style={{ width: "100%", background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "12px", fontWeight: 700, fontSize: 14, cursor: selected.size ? "pointer" : "default", opacity: selected.size ? 1 : 0.5, marginBottom: 20 }}>
        {saving ? "Logging…" : selected.size ? `Log ${selected.size} win${selected.size > 1 ? "s" : ""}` : "Log wins"}
      </button>

      {logged.length > 0 && (
        <div>
          <div style={{ fontSize: 11, color: "var(--muted)", textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 8 }}>Logged this practice</div>
          {logged.map(g => (
            <div key={g.key} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 0", borderTop: "1px solid var(--border)", fontSize: 13 }}>
              <span>{g.names.join(", ")}{g.drillName ? ` — ${g.drillName}${copyLabel(g.rows[0].segment_drill_id)}` : ""}</span>
              <button type="button" onClick={() => undoGroup(g.ids)} style={{ background: "none", border: "1px solid var(--border)", color: "var(--muted)", borderRadius: 6, padding: "3px 10px", fontSize: 11, cursor: "pointer" }}>Undo</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
