// src/components/InSeasonLeaderboard.tsx
import { useState, useEffect, useCallback } from "react";
import { getPracticeWinStandings, PracticeWinStanding } from "../lib/practiceWins";
import { getRosters, RosterWithCount } from "../lib/practicePlanner";
import { useCompetition, competitionLabel, firstDay, shortDate } from "../lib/periods";
import { supabase } from "../lib/supabase";
import ChampionsPanel from "./coach/ChampionsPanel";

/** A crowned practice-wins competition's saved standings (period_snapshots). */
interface WinsSnapshot {
  id: string; period_name: string; period_start: string; period_end: string;
  snapshot: { player_id: string; name: string; total_points: number; team_name?: string; is_period_champion?: boolean }[];
}

const ALL_ROSTERS = "All Teams";

export default function InSeasonLeaderboard({ currentUserId, canManage = false }: { currentUserId?: string; canManage?: boolean }) {
  const [subTab, setSubTab] = useState<"current" | "season" | "history">("current");
  // In-season history: crowned practice-wins competitions.
  const [snaps, setSnaps] = useState<WinsSnapshot[] | null>(null);
  const [openSnap, setOpenSnap] = useState<string | null>(null);
  useEffect(() => {
    if (subTab !== "history") return;
    supabase.from("period_snapshots").select("*").eq("scored_by", "practice_wins").order("created_at", { ascending: false })
      .then(({ data }) => setSnaps((data ?? []) as WinsSnapshot[]));
  }, [subTab]);
  async function deleteSnap(id: string) {
    if (!window.confirm("Delete this saved standings? The crowns stay; only this record goes.")) return;
    const { error } = await supabase.from("period_snapshots").delete().eq("id", id);
    if (error) { alert("Couldn't delete: " + error.message); return; }
    setSnaps(s => (s ?? []).filter(x => x.id !== id));
  }
  const [rosterFilter, setRosterFilter] = useState<string>(ALL_ROSTERS);
  const [rosters, setRosters] = useState<RosterWithCount[]>([]);
  const [standings, setStandings] = useState<PracticeWinStanding[]>([]);
  const [loading, setLoading] = useState(true);
  const competition = useCompetition();
  const comp = competition.current;
  // "Current" with no competition running shows the paused state -- it
  // must not fall through to getPracticeWinStandings() with no dates,
  // which is the whole season.
  const paused = subTab === "current" && competition.loaded && !comp;

  const load = useCallback(async () => {
    if (subTab === "history") return;
    if (subTab === "current" && !competition.loaded) return; // wait for it; stays "Loading…"
    if (subTab === "current" && !comp) { setStandings([]); setRosters(await getRosters()); setLoading(false); return; }
    setLoading(true);
    const [r, s] = await Promise.all([
      getRosters(),
      subTab === "current" && comp
        ? getPracticeWinStandings(new Date(comp.starts_at), new Date(comp.ends_at))
        : getPracticeWinStandings(),
    ]);
    setRosters(r);
    setStandings(s);
    setLoading(false);
  }, [subTab, comp?.id, competition.loaded]);

  useEffect(() => { load().catch(console.error); }, [load]);

  const filtered = rosterFilter === ALL_ROSTERS ? standings : standings.filter(s => s.home_roster_id === rosterFilter);
  const ranked = filtered.filter(s => s.wins > 0);

  return (
    <div>
      {canManage && <ChampionsPanel scoring="practice_wins" />}
      <div style={{ display: "flex", background: "var(--surface2)", borderRadius: 12, padding: 4, marginBottom: 12, border: "1px solid var(--border)" }}>
        {([{ key: "current", label: "📅 Current" }, { key: "season", label: "🏆 Season" }, { key: "history", label: "📋 History" }] as const).map(t => (
          <button key={t.key} onClick={() => setSubTab(t.key)} style={{
            flex: 1, padding: "10px 4px", borderRadius: 9, border: "none", cursor: "pointer",
            fontFamily: "inherit", fontSize: 12, fontWeight: 600,
            background: subTab === t.key ? "var(--royal)" : "transparent",
            color: subTab === t.key ? "#fff" : "var(--muted)", transition: "all .2s",
          }}>{t.label}</button>
        ))}
      </div>

      {subTab === "history" ? (
        snaps === null ? (
          <div style={{ textAlign: "center", color: "var(--muted)", padding: "20px 0", fontSize: 13 }}>Loading…</div>
        ) : snaps.length === 0 ? (
          <div style={{ textAlign: "center", color: "var(--muted)", padding: "24px 0", fontSize: 13 }}>
            <div style={{ fontSize: 22 }}>📋</div>
            No practice-wins competitions crowned yet. Crowning one saves its standings here.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {snaps.map(snap => {
              const open = openSnap === snap.id;
              const champs = snap.snapshot.filter(e => e.is_period_champion);
              const day = (d: string, y = false) => new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(y ? { year: "numeric" } : {}) });
              return (
                <div key={snap.id} style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 12, overflow: "hidden" }}>
                  <div onClick={() => setOpenSnap(open ? null : snap.id)} style={{ padding: "12px 14px", cursor: "pointer", display: "flex", alignItems: "center", gap: 10 }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontWeight: 700, fontSize: 15 }}>{snap.period_name}</div>
                      <div style={{ fontSize: 12, color: "var(--muted)" }}>{day(snap.period_start)} – {day(snap.period_end, true)} · {snap.snapshot.length} players</div>
                      {champs.length > 0 && (
                        <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
                          {champs.map(c => (
                            <span key={c.player_id} style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 10, background: "rgba(240,192,64,0.15)", color: "var(--gold-text)" }}>
                              👑 {c.name}{c.team_name ? ` · ${c.team_name}` : ""}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    {canManage && (
                      <button onClick={e => { e.stopPropagation(); void deleteSnap(snap.id); }} title="Delete this saved standings"
                        style={{ background: "rgba(255,60,60,0.1)", border: "1px solid rgba(255,60,60,0.3)", color: "var(--tx-ff3c3c)", borderRadius: 7, padding: "4px 9px", fontSize: 11, fontFamily: "inherit", cursor: "pointer" }}>🗑</button>
                    )}
                    <span style={{ color: "var(--muted)" }}>{open ? "▲" : "▼"}</span>
                  </div>
                  {open && (
                    <div style={{ borderTop: "1px solid var(--border)" }}>
                      {snap.snapshot.map((e, i) => (
                        <div key={e.player_id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "8px 14px", borderTop: i ? "1px solid var(--border)" : "none", background: e.player_id === currentUserId ? "rgba(26,63,168,0.1)" : undefined }}>
                          <span style={{ width: 22, fontSize: 12, color: "var(--muted)", fontWeight: 700 }}>{i + 1}</span>
                          <span style={{ flex: 1, fontSize: 13 }}>
                            {e.is_period_champion && "👑 "}{e.name}
                            {e.team_name && <span style={{ fontSize: 11, color: "var(--muted)" }}> · {e.team_name}</span>}
                          </span>
                          <span style={{ fontSize: 14, fontWeight: 700 }}>{e.total_points}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )
      ) : (<>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 14 }}>
        {[ALL_ROSTERS, ...rosters.map(r => r.id)].map(key => {
          const label = key === ALL_ROSTERS ? ALL_ROSTERS : rosters.find(r => r.id === key)?.name ?? key;
          const on = rosterFilter === key;
          return (
            <span key={key} onClick={() => setRosterFilter(key)}
              style={{ cursor: "pointer", fontSize: 12, fontWeight: 600, padding: "6px 12px", borderRadius: 20,
                background: on ? "var(--royal)" : "var(--surface2)", color: on ? "#fff" : "var(--muted)", border: `1px solid ${on ? "var(--royal-light)" : "var(--border)"}` }}>
              {label}
            </span>
          );
        })}
      </div>

      {subTab === "current" && comp && (
        <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 10 }}>{competitionLabel(comp)}</div>
      )}
      {paused ? (
        <div style={{ textAlign: "center", color: "var(--muted)", padding: "24px 0", fontSize: 13 }}>
          <div style={{ fontSize: 22 }}>⏸️</div>
          No competition running.{competition.next ? ` ${competition.next.name} starts ${shortDate(firstDay(competition.next))}.` : ""}
          <div style={{ marginTop: 4 }}>Season totals are on the Season tab.</div>
        </div>
      ) : loading ? (
        <div style={{ textAlign: "center", color: "var(--muted)", padding: "20px 0", fontSize: 13 }}>Loading…</div>
      ) : ranked.length === 0 ? (
        <div style={{ textAlign: "center", color: "var(--muted)", padding: "20px 0", fontSize: 13 }}>
          No practice wins or quiz places yet{subTab === "current" ? " this competition" : ""}.
        </div>
      ) : (
        <div>
          {ranked.map((s, i) => (
            <div key={s.player_id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 4px", borderTop: i > 0 ? "1px solid var(--border)" : "none" }}>
              <div style={{ width: 26, height: 26, borderRadius: "50%", background: i === 0 ? "rgba(240,192,64,0.2)" : "var(--surface2)", color: i === 0 ? "var(--gold-text)" : "var(--muted)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700 }}>
                {i + 1}
              </div>
              <span style={{ flex: 1, fontSize: 14 }}>{s.name}</span>
              {s.quizPoints > 0 && (
                <span style={{ fontSize: 11, color: "var(--muted)" }}>
                  {s.practiceWins} win{s.practiceWins === 1 ? "" : "s"} + {s.quizPoints} quiz
                </span>
              )}
              <span style={{ fontSize: 14, fontWeight: 700 }}>{s.wins}</span>
            </div>
          ))}
        </div>
      )}
      </>)}
    </div>
  );
}
