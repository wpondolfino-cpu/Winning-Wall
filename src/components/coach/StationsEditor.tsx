// src/components/coach/StationsEditor.tsx
//
// Two kinds of stations, and the block says which it is.
//
// FIXED — people are assigned to a station and stay there. Bigs at one
// basket, guards at another. Membership lives on the drill.
//
// ROTATING — groups are made once for the block and move between
// stations. Here the split is a property of the STATION, not the people:
// station 2 runs 4v4, so whoever arrives gets halved. You aren't
// assigning people to a 4v4, you're saying this station is one.
//
// The rotation order is generated rather than configured — group i starts
// at station i and everyone shifts along each round, which is how a
// rotation is actually run.
//
// Nothing is saved until Save stations. That's the opposite of the
// grouping editor, which writes as you go, so both dialogs say which they
// are rather than leaving it to be discovered.

import { useState, useEffect } from "react";
import { SegmentDrill, PracticeBlock, setStationMembers, clearStationMembers, getRotationGroups, setRotationGroups, setBlockStationMode, setDrillSplitRule, rotationSchedule, getPracticeDrillLibrary, resolvedSplit, setSplitOverride, getOtherBlockGroups, getCurrentSeason, practiceTeamOf, getSavedGroupings, getSavedGroupingArrangement, createSavedArrangement, splitGroupingsBySeason } from "../../lib/practicePlanner";
import { getPlans, getSlots, getPositions } from "../../lib/teamDesigner";
import SplitChooser, { SplitPlayer } from "./SplitChooser";
import { inputStyle } from "../../lib/inputStyle";

interface PlayerLite { id: string; name: string; grade?: number | null; home_roster_id?: string | null; extra_roster_ids?: string[] | null; }
type Rule = "none" | "teams" | "size" | "size_exact";

import BorrowPicker from "./BorrowPicker";

interface Props {
  /** Split block: players from the team below who can be borrowed for these stations, and that team's name. */
  borrowable?: PlayerLite[];
  borrowFrom?: string;
  block: PracticeBlock;
  drills: SegmentDrill[];
  attendees: PlayerLite[];
  tryoutIds?: Set<string>;
  /** Names of people out today, so a station or group they're still in shows them crossed out. */
  outNames?: Record<string, string>;
  /** For "split by team": the program's teams, and a tryout kid's team tags. */
  rosters?: { id: string; name: string }[];
  tryoutTeams?: Record<string, string[]>;
  /** A tryout kid's linked account, to find their Team Designer card. */
  tryoutProfile?: Record<string, string>;
  /**
   * The teams whose saved groupings this block can use and save to: the
   * section's own team, or every team at the practice. First is the default
   * for saving.
   */
  savedRosterIds?: string[];
  onClose: () => void;
  onChanged: () => void;
}

export default function StationsEditor({ block, drills, attendees: baseAttendees, borrowable = [], borrowFrom = "", tryoutIds, outNames = {}, rosters = [], tryoutTeams = {}, tryoutProfile = {}, savedRosterIds = [], onClose, onChanged }: Props) {
  // Saved groupings (the same list a drill's groups use): to start from, and to save into.
  const [saved, setSaved] = useState<{ id: string; name: string; earlier?: boolean }[]>([]);
  const loadSavedList = async () => {
    if (!savedRosterIds.length) { setSaved([]); return; }
    const [lists, season] = await Promise.all([
      Promise.all(savedRosterIds.map(id => getSavedGroupings(id))),
      getCurrentSeason().catch(() => null),
    ]);
    const all = lists.flat();
    const { current, previous } = splitGroupingsBySeason(all, season?.id ?? null);
    const team = (rid: string) => (savedRosterIds.length > 1 ? ` · ${rosters.find(r => r.id === rid)?.name ?? "Team"}` : "");
    setSaved([
      ...current.map(g => ({ id: g.id, name: g.name + team(g.roster_id) })),
      ...previous.map(g => ({ id: g.id, name: g.name + team(g.roster_id), earlier: true })),
    ]);
  };
  useEffect(() => { void loadSavedList(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [savedRosterIds.join(",")]);
  // "Save these groups": the name typed, the team it's filed under.
  const [savingAs, setSavingAs] = useState<string | null>(null);
  const [saveTeam, setSaveTeam] = useState(savedRosterIds[0] ?? "");
  const [saveNote, setSaveNote] = useState<string | null>(null);
  const hasFixedAssignments = drills.some(d => (d.station_member_ids ?? []).length > 0);
  const [mode, setMode] = useState<"fixed" | "rotating">(
    block.station_mode === "fixed" && !hasFixedAssignments ? "rotating" : (block.station_mode ?? "rotating")
  );
  const [busy, setBusy] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);

  // fixed: drillId -> member ids
  const [assigned, setAssigned] = useState<Record<string, string[]>>({});
  // rotating: groups for the whole block, plus a rule per drill
  const [groups, setGroups] = useState<string[][]>([]);
  const [rules, setRules] = useState<Record<string, { rule: Rule; n: number }>>({});
  const [drillTitles, setDrillTitles] = useState<Record<string, string>>({});
  // Which station's splits are expanded, and the staged overrides for all
  // of them. Editing is opt-in: nine sub-splits shown open by default
  // would bury the two controls that matter.
  const [openSplits, setOpenSplits] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<Record<string, Record<string, string[][]>>>({});
  const [splitDrag, setSplitDrag] = useState<{ drillId: string; gi: number; playerId: string } | null>(null);
  // The player a dragged one would land above (shows a line).
  const [splitOver, setSplitOver] = useState<string | null>(null);

  // "How do you want to split them?" -- open for this tab, or closed.
  const [chooser, setChooser] = useState<"fixed" | "rotating" | null>(null);
  const [positions, setPositions] = useState<{ id: string; name: string }[]>([]);
  const [positionOf, setPositionOf] = useState<Record<string, string>>({});
  const [sources, setSources] = useState<{ blockId: string; label: string; groups: string[][] }[]>([]);
  useEffect(() => {
    (async () => {
      // Positions come from the newest Team Designer board for this season.
      const season = await getCurrentSeason().catch(() => null);
      const [pos, plans] = await Promise.all([getPositions().catch(() => []), getPlans(season?.id ?? null).catch(() => [])]);
      setPositions(pos.map(p => ({ id: p.id, name: p.name })));
      if (plans[0]) {
        const slots = await getSlots(plans[0].id).catch(() => []);
        const map: Record<string, string> = {};
        slots.filter(sl => sl.zone === "lane" && sl.position_id).forEach(sl => {
          if (sl.profile_id) map[sl.profile_id] = sl.position_id!;
          if (sl.tryout_player_id) map[sl.tryout_player_id] = sl.position_id!;
        });
        setPositionOf(map);
      }
    })();
    getOtherBlockGroups(block.practice_id, block.id).then(setSources).catch(() => setSources([]));
  }, [block.id, block.practice_id]);

  // Borrowed for these stations: anyone picked, plus anyone already placed
  // or in a group. Tagged with their team.
  const [borrowedPicked, setBorrowedPicked] = useState<string[]>([]);
  const inUse = new Set([...Object.values(assigned).flat(), ...groups.flat()]);
  const attendees: PlayerLite[] = [
    ...baseAttendees,
    ...borrowable
      .filter(b => (inUse.has(b.id) || borrowedPicked.includes(b.id)) && !baseAttendees.some(a => a.id === b.id))
      .map(b => ({ ...b, name: `${b.name} (${borrowFrom})` })),
  ];
  const borrowOptions = borrowable.filter(b => !attendees.some(a => a.id === b.id));

  const splitPlayers: SplitPlayer[] = attendees.map(p => ({
    id: p.id, name: p.name, grade: p.grade ?? null,
    // A swing player splits with the team they're here with (home first).
    teamIds: (() => {
      const t = practiceTeamOf(p, rosters.map(r => r.id)) ?? p.home_roster_id;
      return t ? [t] : (tryoutTeams[p.id] ?? []);
    })(),
    positionId: positionOf[p.id] ?? (tryoutProfile[p.id] ? positionOf[tryoutProfile[p.id]] : undefined) ?? null,
  }));

  useEffect(() => {
    const seed: Record<string, string[]> = {};
    const r: Record<string, { rule: Rule; n: number }> = {};
    const ov: Record<string, Record<string, string[][]>> = {};
    for (const d of drills) {
      seed[d.id] = [...(d.station_member_ids ?? []), ...(d.station_tryout_member_ids ?? [])];
      r[d.id] = { rule: (d.split_rule ?? "none") as Rule, n: d.split_n ?? 2 };
      ov[d.id] = { ...(d.split_overrides ?? {}) };
    }
    setAssigned(seed);
    setRules(r);
    setOverrides(ov);
    getRotationGroups(block.id).then(gs => setGroups(gs.map(g => g.member_ids))).catch(console.error);
    getPracticeDrillLibrary().then(({ drills: lib }) => {
      setDrillTitles(Object.fromEntries(lib.map(l => [l.id, l.title])));
    }).catch(console.error);
  }, [drills, block.id]);

  const nameOf = (id: string) => attendees.find(p => p.id === id)?.name ?? outNames[id] ?? "Unknown";
  // Out today: still shown where they were put, crossed out, and left off
  // the printout.
  const isOut = (id: string) => !attendees.some(p => p.id === id) && id in outNames;
  const outStyle = (id: string) => isOut(id)
    ? { textDecoration: "line-through", textDecorationThickness: 2, opacity: 0.75, background: "rgba(226,75,74,0.12)", color: "var(--tx-ff9b9b)" } : {};
  // The drill title names the station. A hand-typed sub-label is free
  // text — two drills can easily both say "Station 3" — so it's shown
  // alongside rather than instead of.
  const labelOf = (d: SegmentDrill, i: number) => drillTitles[d.drill_id ?? ""] || d.label?.trim() || `Station ${i + 1}`;
  const subLabelOf = (d: SegmentDrill) => d.label?.trim() || null;

  /* ── fixed ─────────────────────────────────────────────── */
  const placed = new Set(Object.values(assigned).flat());
  const unassigned = attendees.filter(p => !placed.has(p.id));

  function moveFixed(playerId: string, toDrillId: string | null) {
    setAssigned(prev => {
      const next: Record<string, string[]> = {};
      for (const [k, v] of Object.entries(prev)) next[k] = v.filter(id => id !== playerId);
      if (toDrillId) next[toDrillId] = [...(next[toDrillId] ?? []), playerId];
      return next;
    });
  }

  /* ── rotating ──────────────────────────────────────────── */
  const inGroups = new Set(groups.flat());
  const ungrouped = attendees.filter(p => !inGroups.has(p.id));

  function moveRot(playerId: string, toIndex: number | null) {
    setGroups(prev => {
      const next = prev.map(g => g.filter(id => id !== playerId));
      if (toIndex !== null && next[toIndex]) next[toIndex].push(playerId);
      return next;
    });
  }

  /* ── save ──────────────────────────────────────────────── */
  async function save() {
    setBusy(true);
    try {
      await setBlockStationMode(block.id, mode);
      if (mode === "fixed") {
        const { error } = await setStationMembers(drills.map(d => {
          const ids = assigned[d.id] ?? [];
          return {
            drillId: d.id,
            memberIds: ids.filter(id => !tryoutIds?.has(id)),
            tryoutIds: ids.filter(id => tryoutIds?.has(id)),
          };
        }));
        if (error) throw new Error(error);
        await setRotationGroups(block.id, []);
        // A fixed station splits its own people by the same rules, so they
        // have to be saved in this mode too.
        for (const d of drills) {
          const r = rules[d.id] ?? { rule: "none" as Rule, n: 2 };
          await setDrillSplitRule(d.id, r.rule, r.rule === "none" ? null : r.n);
          const mine = overrides[d.id] ?? {};
          const before = d.split_overrides ?? {};
          for (const k of new Set([...Object.keys(mine), ...Object.keys(before)])) {
            if (JSON.stringify(mine[k]) === JSON.stringify(before[k])) continue;
            await setSplitOverride(d.id, Number(k), mine[k] ?? null);
          }
        }
      } else {
        const { error } = await setRotationGroups(block.id, groups.filter(g => g.length > 0));
        if (error) throw new Error(error);
        for (const d of drills) {
          const r = rules[d.id] ?? { rule: "none" as Rule, n: 2 };
          await setDrillSplitRule(d.id, r.rule, r.rule === "none" ? null : r.n);
          const mine = overrides[d.id] ?? {};
          const before = d.split_overrides ?? {};
          const keys = new Set([...Object.keys(mine), ...Object.keys(before)]);
          for (const k of keys) {
            if (JSON.stringify(mine[k]) === JSON.stringify(before[k])) continue;
            await setSplitOverride(d.id, Number(k), mine[k] ?? null);
          }
        }
        await clearStationMembers(drills.map(d => d.id));
      }
      onChanged();
      onClose();
    } catch (e: any) {
      alert("Couldn't save the stations: " + e.message);
    } finally {
      setBusy(false);
    }
  }

  // A player can be dragged (computer) or tapped, then the group tapped
  // (phone: phone browsers don't drag inside a page). Tapping the same name
  // again lets go of it.
  const chip = (id: string) => {
    const picked = dragId === id;
    return (
      <div key={id} draggable onDragStart={() => setDragId(id)} onDragEnd={() => setDragId(null)}
        role="button" tabIndex={0} aria-pressed={picked}
        onClick={e => { e.stopPropagation(); setDragId(cur => (cur === id ? null : id)); }}
        onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); setDragId(cur => (cur === id ? null : id)); } }}
        style={{ background: picked ? "rgba(26,63,168,0.35)" : "var(--surface2)", border: `1px solid ${picked ? "var(--royal-light, #93b4ff)" : "var(--border)"}`,
                 borderRadius: 7, padding: "5px 8px", fontSize: 11.5, color: "var(--text)", cursor: "grab", marginBottom: 4, overflowWrap: "anywhere", minWidth: 0,
                 fontWeight: picked ? 700 : 400, ...outStyle(id) }}>
        {nameOf(id)}
      </div>
    );
  };

  const dropOn = (fn: () => void) => ({
    onDragOver: (e: React.DragEvent) => e.preventDefault(),
    onDrop: () => { fn(); setDragId(null); },
    onClick: () => { if (!dragId) return; fn(); setDragId(null); },
  });

  // Same idea for "Who's on which team": tap a player, then a team.
  // Dropped on a player: they go just above that player. Dropped anywhere
  // else on a team: the bottom of it. (Always going to the bottom is what
  // made dragging someone up seem not to work.)
  function dropSplit(drillId: string, gi: number, pi: number, parts: string[][], beforeId?: string) {
    setSplitOver(null);
    if (!splitDrag || splitDrag.drillId !== drillId || splitDrag.gi !== gi) return;
    if (beforeId === splitDrag.playerId) { setSplitDrag(null); return; }
    const moved = parts.map(p2 => p2.filter(id => id !== splitDrag.playerId));
    const at = beforeId ? moved[pi].indexOf(beforeId) : -1;
    moved[pi] = at < 0 ? [...moved[pi], splitDrag.playerId] : [...moved[pi].slice(0, at), splitDrag.playerId, ...moved[pi].slice(at)];
    setOverrides(p => ({ ...p, [drillId]: { ...(p[drillId] ?? {}), [String(gi)]: moved.filter(x => x.length > 0) } }));
    setSplitDrag(null);
  }

  const tab = (value: "fixed" | "rotating", label: string) => (
    <button onClick={() => setMode(value)}
      style={{
        flex: 1, textAlign: "center", fontSize: 11.5, padding: 7, borderRadius: 6, cursor: "pointer",
        fontFamily: "inherit", border: "none", fontWeight: 600,
        background: mode === value ? "var(--royal)" : "transparent",
        color: mode === value ? "#fff" : "var(--muted)",
      }}>{label}</button>
  );

  /**
   * How each station divides the people who turn up at it.
   *
   * Identical in both modes, because the question is: a rotating station
   * splits whichever group has rotated in, and a fixed station splits the
   * people assigned to it. Only the number of groups differs — several in
   * a rotation, exactly one when it's fixed.
   */
  function splitRules(groupsAtStation: (drill: SegmentDrill) => string[][]) {
    return (
      <>
        <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 6 }}>
          How each station splits {mode === "rotating" ? "whoever’s there" : "the people at it"}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 5, marginBottom: 14 }}>
          {drills.map((d, i) => {
            const r = rules[d.id] ?? { rule: "none" as Rule, n: 2 };
            const groupsHere = groupsAtStation(d);
            return (
              <div key={d.id}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px" }}>
                <span style={{ flex: "1 1 200px", minWidth: 0, fontSize: 12.5, color: "var(--text)" }}>
                  {labelOf(d, i)}
                  {subLabelOf(d) && <span style={{ color: "var(--muted)", fontSize: 11 }}> · {subLabelOf(d)}</span>}
                </span>
                <select value={r.rule} onChange={e => setRules(p => ({ ...p, [d.id]: { ...r, rule: e.target.value as Rule } }))}
                  style={{ ...inputStyle, padding: "5px 8px", fontSize: 11.5, flex: "1 1 auto", minWidth: 0, maxWidth: "100%" }}>
                  <option value="none">Keep together</option>
                  <option value="teams">Split into … teams</option>
                  <option value="size">Groups of … (spare joins a group)</option>
                  <option value="size_exact">Groups of exactly … (spare waits)</option>
                </select>
                {r.rule !== "none" && (
                  <input inputMode="numeric" value={String(r.n)}
                    onChange={e => {
                      const digits = e.target.value.replace(/[^0-9]/g, "");
                      setRules(p => ({ ...p, [d.id]: { ...r, n: digits === "" ? ("" as any) : parseInt(digits, 10) } }));
                    }}
                    onBlur={() => setRules(p => {
                      const n = Number(p[d.id]?.n);
                      return { ...p, [d.id]: { ...r, n: !n || n < 2 ? 2 : Math.min(n, 20) } };
                    })}
                    style={{ ...inputStyle, width: 56, padding: "5px 8px", fontSize: 11.5, textAlign: "center" }} />
                )}
              </div>
              {r.rule !== "none" && groupsHere.length > 0 && (
                <div style={{ marginLeft: 10, marginBottom: 6 }}>
                  <button onClick={() => setOpenSplits(openSplits === d.id ? null : d.id)}
                    style={{ background: "none", border: "none", color: "var(--muted)", fontSize: 11, cursor: "pointer", padding: "3px 0" }}>
                    {openSplits === d.id ? "▾" : "▸"} Who’s on which team
                    {Object.keys(overrides[d.id] ?? {}).length > 0 && (
                      <span style={{ color: "var(--gold-text)" }}> · {Object.keys(overrides[d.id] ?? {}).length} set by hand</span>
                    )}
                  </button>
                  {openSplits === d.id && mode === "rotating" && drills.some(o => o.id !== d.id && (rules[o.id]?.rule ?? "none") !== "none") && (
                    <button
                      title="Every other station that splits gets this station's rule and these exact teams"
                      onClick={() => {
                        const others = drills.filter(o => o.id !== d.id && (rules[o.id]?.rule ?? "none") !== "none");
                        // Groups visit every station, so a group's teams here
                        // are its teams there too (keyed by group).
                        const mine = { ...(overrides[d.id] ?? {}) };
                        setRules(p => ({ ...p, ...Object.fromEntries(others.map(o => [o.id, { rule: r.rule, n: r.n }])) }));
                        setOverrides(p => ({ ...p, ...Object.fromEntries(others.map(o => [o.id, { ...mine }])) }));
                      }}
                      style={{ marginLeft: 10, background: "none", border: "1px solid var(--border)", borderRadius: 6, color: "var(--royal-light)", fontSize: 11, cursor: "pointer", padding: "2px 8px" }}>
                      Use these teams at every station
                    </button>
                  )}
                  {openSplits === d.id && groupsHere.map((g, gi) => {
                    const staged = { split_rule: r.rule, split_n: r.n, split_overrides: overrides[d.id] ?? {} };
                    const { parts, overridden } = resolvedSplit(staged as any, gi, g);
                    return (
                      <div key={gi} style={{ marginTop: 6, padding: "6px 8px", background: "rgba(255,255,255,0.02)", borderRadius: 7 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                          <span style={{ fontSize: 11, color: "var(--text)", fontWeight: 600 }}>
                            {mode === "rotating" ? `Group ${String.fromCharCode(65 + gi)}` : "At this station"}
                          </span>
                          {overridden && (
                            <button onClick={() => setOverrides(p => {
                              const next = { ...(p[d.id] ?? {}) }; delete next[String(gi)];
                              return { ...p, [d.id]: next };
                            })}
                              style={{ background: "none", border: "none", color: "var(--muted)", fontSize: 10.5, cursor: "pointer", padding: 0 }}>
                              reset to the rule
                            </button>
                          )}
                        </div>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          {parts.map((part, pi) => (
                            <div key={pi}
                              onDragOver={e => { e.preventDefault(); if (e.target === e.currentTarget && splitOver) setSplitOver(null); }}
                              onDrop={() => dropSplit(d.id, gi, pi, parts)}
                              onClick={() => dropSplit(d.id, gi, pi, parts)}
                              style={{ flex: 1, minWidth: 110, border: "1px dashed var(--border)", borderRadius: 6, padding: 5 }}>
                              <div style={{ fontSize: 10, color: "var(--muted)", marginBottom: 3 }}>
                                {r.rule === "size_exact" && pi === parts.length - 1 && parts[pi].length < r.n
                                  ? "Waiting" : `Team ${pi + 1}`}
                              </div>
                              {part.map(id => (
                                <div key={id} draggable
                                  onDragStart={() => setSplitDrag({ drillId: d.id, gi, playerId: id })}
                                  onDragEnd={() => setSplitOver(null)}
                                  onDragOver={e => { e.preventDefault(); if (splitOver !== id) setSplitOver(id); }}
                                  onDrop={e => { e.stopPropagation(); dropSplit(d.id, gi, pi, parts, id); }}
                                  role="button" tabIndex={0}
                                  aria-pressed={splitDrag?.playerId === id && splitDrag.drillId === d.id && splitDrag.gi === gi}
                                  onClick={e => {
                                    e.stopPropagation();
                                    const here = splitDrag && splitDrag.drillId === d.id && splitDrag.gi === gi;
                                    // Someone else picked: tapping a player puts them just above.
                                    if (here && splitDrag!.playerId !== id) { dropSplit(d.id, gi, pi, parts, id); return; }
                                    setSplitDrag(here ? null : { drillId: d.id, gi, playerId: id });
                                  }}
                                  style={{ fontSize: 11, color: "var(--text)", borderRadius: 5, padding: "3px 6px", marginBottom: 3, cursor: "grab",
                                    boxShadow: splitOver === id && splitDrag?.playerId !== id ? "0 -2px 0 0 var(--royal)" : "none",
                                    ...(splitDrag?.playerId === id && splitDrag.drillId === d.id && splitDrag.gi === gi
                                      ? { background: "rgba(26,63,168,0.35)", border: "1px solid var(--royal-light, #93b4ff)", fontWeight: 700 }
                                      : { background: "var(--surface)", border: "1px solid var(--border)" }), ...outStyle(id) }}>
                                  {nameOf(id)}
                                </div>
                              ))}
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              </div>
            );
          })}
        </div>
      </>
    );
  }

  const schedule = mode === "rotating" && groups.length > 0
    ? rotationSchedule(groups.length, drills.length) : [];

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()}
        style={{ background: "var(--surface)", borderRadius: 16, width: "min(900px, 96vw)", maxHeight: "90vh", overflowY: "auto", padding: 22 }}>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
          <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 20, color: "var(--title)" }}>Stations</div>
          <button onClick={onClose} title="Close without saving"
            style={{ background: "none", border: "none", color: "var(--muted)", fontSize: 18, cursor: "pointer", lineHeight: 1, padding: 4 }}>✕</button>
        </div>

        <div style={{ display: "flex", gap: 5, background: "rgba(255,255,255,0.04)", borderRadius: 8, padding: 3, marginBottom: 6 }}>
          {tab("rotating", "Groups rotate")}
          {tab("fixed", "Stations are fixed")}
        </div>
        <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 14, lineHeight: 1.5 }}>
          {mode === "rotating"
            ? "Groups are made once for the block and move between stations. Each station splits whoever arrives by its own rule."
            : "People are assigned to a station and stay there — bigs at one, guards at another."}
          <br /><span style={{ color: "var(--gold-text)" }}>Nothing is saved until you press Save stations.</span>
        </div>

        {/* While a player is picked: what to tap next. Sticks to the top so
            it's still there after scrolling to the right group. */}
        {(dragId || splitDrag) && (
          <div role="status" style={{ position: "sticky", top: -22, zIndex: 2, display: "flex", alignItems: "center", gap: 8, background: "#1c2742", color: "#eef2ff",
                                       border: "1px solid rgba(147,180,255,0.45)", borderRadius: 9, padding: "8px 12px", marginBottom: 10, fontSize: 12.5 }}>
            <span style={{ flex: 1 }}>
              Moving <b>{nameOf((dragId ?? splitDrag?.playerId)!)}</b>. Tap the {dragId ? (mode === "rotating" ? "group" : "station") : "team"} to put them in.
            </span>
            <button onClick={() => { setDragId(null); setSplitDrag(null); }}
              style={{ background: "none", border: "1px solid rgba(147,180,255,0.45)", color: "#eef2ff", borderRadius: 6, padding: "3px 9px", fontSize: 11.5, cursor: "pointer", fontFamily: "inherit" }}>
              Cancel
            </button>
          </div>
        )}

        {borrowOptions.length > 0 && (
          <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 8 }}>
            <BorrowPicker from={borrowFrom} options={borrowOptions} onAdd={id => setBorrowedPicked(b => [...b, id])} />
          </div>
        )}
        {mode === "fixed" ? (
          <>
            <div style={{ display: "flex", gap: 10, marginBottom: 14, flexWrap: "wrap" }}>
              <button onClick={() => setChooser(c => c === "fixed" ? null : "fixed")} style={{ ...inputStyle, background: "var(--royal)", color: "#fff", border: "none", fontWeight: 600 }}>Split evenly…</button>
              <button onClick={() => setAssigned(Object.fromEntries(drills.map(d => [d.id, []])))} style={inputStyle}>Clear</button>
            </div>
            {chooser === "fixed" && (
              <SplitChooser players={splitPlayers} targetNames={drills.map((d, i) => labelOf(d, i))} teams={rosters} positions={positions} sources={sources} saved={saved} loadSaved={getSavedGroupingArrangement}
                onCancel={() => setChooser(null)}
                onApply={gs => { setAssigned(Object.fromEntries(drills.map((d, i) => [d.id, gs[i] ?? []]))); setChooser(null); }} />
            )}
            <div style={{ display: "grid", gridTemplateColumns: `repeat(auto-fit, minmax(130px, 1fr))`, gap: 10, marginBottom: 14 }}>
              {drills.map((d, i) => (
                <div key={d.id} {...dropOn(() => dragId && moveFixed(dragId, d.id))}
                  style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 10, padding: 10, minHeight: 130 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>{labelOf(d, i)}</div>
                  <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 8 }}>{(assigned[d.id] ?? []).length} players</div>
                  {(assigned[d.id] ?? []).map(chip)}
                </div>
              ))}
            </div>
            <div {...dropOn(() => dragId && moveFixed(dragId, null))}
              style={{ border: "1px dashed var(--border)", borderRadius: 10, padding: 12 }}>
              <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 8 }}>Not at a station ({unassigned.length})</div>
              {unassigned.length === 0
                ? <div style={{ fontSize: 12, color: "var(--muted)" }}>Everyone&rsquo;s placed.</div>
                : <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>{unassigned.map(p => chip(p.id))}</div>}
            </div>

            <div style={{ marginTop: 14 }}>
              {/* A fixed station has exactly one group to split: the people
                  assigned to it. Same rules, same editor. */}
              {splitRules(d => [assigned[d.id] ?? []])}
            </div>
          </>
        ) : (
          <>
            <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 6 }}>
              Rotation groups — one per station, so nobody is idle
            </div>
            <div style={{ display: "flex", gap: 8, marginBottom: 10, flexWrap: "wrap", alignItems: "center" }}>
              <button onClick={() => setChooser(c => c === "rotating" ? null : "rotating")} style={{ ...inputStyle, background: "var(--royal)", color: "#fff", border: "none", fontWeight: 600, padding: "7px 12px", fontSize: 12 }}>
                Split into {drills.length} groups…
              </button>
              <button onClick={() => setGroups([])} style={{ ...inputStyle, padding: "7px 11px", fontSize: 12 }}>Clear</button>
            </div>
            {chooser === "rotating" && (
              <SplitChooser players={splitPlayers} targetNames={drills.map((_, i) => `Group ${String.fromCharCode(65 + i)}`)} teams={rosters} positions={positions} sources={sources} saved={saved} loadSaved={getSavedGroupingArrangement}
                onCancel={() => setChooser(null)}
                onApply={gs => { setGroups(gs); setChooser(null); }} />
            )}

            {groups.length > 0 && (
              <div style={{ display: "grid", gridTemplateColumns: `repeat(auto-fit, minmax(130px, 1fr))`, gap: 8, marginBottom: 14 }}>
                {groups.map((g, gi) => (
                  <div key={gi} {...dropOn(() => dragId && moveRot(dragId, gi))}
                    style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 10, padding: 9, minHeight: 110 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>Group {String.fromCharCode(65 + gi)}</div>
                    <div style={{ fontSize: 10.5, color: "var(--muted)", marginBottom: 7 }}>{g.length} players</div>
                    {g.map(chip)}
                  </div>
                ))}
              </div>
            )}

            {ungrouped.length > 0 && (
              <div {...dropOn(() => dragId && moveRot(dragId, null))}
                style={{ border: "1px dashed var(--border)", borderRadius: 10, padding: 11, marginBottom: 14 }}>
                <div style={{ fontSize: 11.5, color: "var(--muted)", marginBottom: 7 }}>Not in a group ({ungrouped.length})</div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>{ungrouped.map(p => chip(p.id))}</div>
              </div>
            )}

            {splitRules(() => groups)}

            {schedule.length > 0 && (
              <div style={{ background: "rgba(44,76,155,0.12)", border: "1px solid rgba(44,76,155,0.4)", borderRadius: 8, padding: "10px 12px", marginBottom: 14 }}>
                <div style={{ fontSize: 11, color: "var(--info-text)", fontWeight: 600, marginBottom: 4 }}>Rotation order</div>
                <div style={{ fontSize: 11.5, color: "var(--text)", lineHeight: 1.6 }}>
                  {drills.map((d, i) => `${labelOf(d, i)} → ${String.fromCharCode(65 + schedule[0][i])}`).join("  ·  ")}
                  , then everyone moves one station along each round.
                </div>
                <div style={{ fontSize: 10.5, color: "var(--muted)", marginTop: 5 }}>
                  {schedule.length} round{schedule.length === 1 ? "" : "s"}. Every group visits every station once.
                </div>
              </div>
            )}
          </>
        )}

        {/* Keep these groups to use again: here on another day, or on a drill's groups. */}
        {savedRosterIds.length > 0 && (() => {
          const current = mode === "rotating" ? groups : drills.map(d => assigned[d.id] ?? []);
          const hasAny = current.some(g => g.length > 0);
          if (!hasAny) return null;
          const labels = mode === "rotating" ? current.map((_, i) => `Group ${String.fromCharCode(65 + i)}`) : drills.map((d, i) => labelOf(d, i));
          async function saveGrouping() {
            const name = (savingAs ?? "").trim();
            if (!name || !saveTeam) return;
            const res = await createSavedArrangement(name, saveTeam, current, labels, tryoutIds);
            if (res.error) { setSaveNote(res.error); return; }
            setSavingAs(null);
            setSaveNote(`Saved as "${name}". It's in Saved grouping here and on any drill's groups.`);
            void loadSavedList();
          }
          return (
            <div style={{ marginTop: 12, fontSize: 12.5 }}>
              {savingAs == null ? (
                <button type="button" onClick={() => { setSavingAs(""); setSaveNote(null); }}
                  style={{ background: "none", border: "1px dashed var(--border)", borderRadius: 8, padding: "6px 11px", fontSize: 12, color: "var(--text)", cursor: "pointer", fontFamily: "inherit" }}>
                  💾 Save these groups to use again
                </button>
              ) : (
                <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                  <input autoFocus value={savingAs} onChange={e => setSavingAs(e.target.value)} placeholder="Name, e.g. Shooting groups"
                    onKeyDown={e => { if (e.key === "Enter") void saveGrouping(); if (e.key === "Escape") setSavingAs(null); }}
                    style={{ ...inputStyle, padding: "6px 9px", fontSize: 12.5, minWidth: 180, flex: 1 }} />
                  {savedRosterIds.length > 1 && (
                    <select value={saveTeam} onChange={e => setSaveTeam(e.target.value)} style={{ ...inputStyle, padding: "6px 8px", fontSize: 12.5 }} aria-label="Team to file it under">
                      {savedRosterIds.map(id => <option key={id} value={id}>{rosters.find(r => r.id === id)?.name ?? "Team"}</option>)}
                    </select>
                  )}
                  <button type="button" onClick={() => void saveGrouping()} disabled={!savingAs.trim()}
                    style={{ ...inputStyle, background: "var(--royal)", color: "#fff", border: "none", fontWeight: 600, padding: "6px 12px", fontSize: 12, opacity: savingAs.trim() ? 1 : 0.5 }}>Save</button>
                  <button type="button" onClick={() => setSavingAs(null)} style={{ ...inputStyle, padding: "6px 10px", fontSize: 12 }}>Cancel</button>
                </div>
              )}
              {saveNote && <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 5 }}>{saveNote}</div>}
            </div>
          );
        })()}

        <div style={{ display: "flex", gap: 10, marginTop: 16 }}>
          <button onClick={onClose} disabled={busy}
            style={{ flex: 1, background: "transparent", border: "1px solid var(--border)", borderRadius: 10, padding: 10, color: "var(--muted)", fontFamily: "inherit", fontSize: 13, fontWeight: 600, cursor: "pointer" }}>
            Cancel
          </button>
          <button onClick={save} disabled={busy}
            style={{ flex: 1, background: "var(--gold)", border: "none", borderRadius: 10, padding: 10, color: "#1a1a1a", fontFamily: "inherit", fontSize: 13, fontWeight: 700, cursor: "pointer", opacity: busy ? 0.6 : 1 }}>
            {busy ? "Saving…" : "Save stations"}
          </button>
        </div>
      </div>
    </div>
  );
}
