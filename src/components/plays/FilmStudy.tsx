// src/components/plays/FilmStudy.tsx
// Film study: how much time each player has spent on plays, across every
// playbook and every play shared with them on its own, plus time taking
// quizzes they built themselves (Quiz myself) (SQL 240). Pick a
// range, sort by time, tap a player for their time by playbook, and a
// playbook for their time on each play. In season it lists players on a
// team, like the playbook assignment list.

import { useEffect, useMemo, useState } from "react";
import { getRoster, getPlaybooks, type RosterPlayer, type Playbook } from "../../lib/plays";
import { getSeasonMode } from "../../lib/seasonMode";
import {
  getViewTimeSince, getAssignedPlaysByPlayer, getPlayTitles, totalsByPlayer, dayOffset,
  formatDuration, formatWhen, getSelfQuizTimeSince, type ViewTimeRow, type SelfQuizRow,
} from "../../lib/playViewTime";
import { getFilmWatchSince, filmTotalsByPlayer, type FilmWatchRow } from "../../lib/filmShare";

type Range = "week" | "7" | "30" | "all";
const RANGES: { key: Range; label: string }[] = [
  { key: "week", label: "This week" }, { key: "7", label: "Last 7 days" },
  { key: "30", label: "Last 30 days" }, { key: "all", label: "All time" },
];

function fromDay(r: Range): string | null {
  if (r === "all") return null;
  if (r === "7") return dayOffset(6);
  if (r === "30") return dayOffset(29);
  return dayOffset(new Date().getDay());   // since Sunday
}

export default function FilmStudy() {
  const [range, setRange] = useState<Range>("week");
  const [rows, setRows] = useState<ViewTimeRow[] | null>(null);
  const [quizRows, setQuizRows] = useState<SelfQuizRow[]>([]);
  // Game film shared from Scouting and clip playlists (SQL 243/244).
  const [filmRows, setFilmRows] = useState<FilmWatchRow[]>([]);
  const [roster, setRoster] = useState<RosterPlayer[]>([]);
  const [books, setBooks] = useState<Playbook[]>([]);
  const [assigned, setAssigned] = useState<Map<string, Set<string>>>(new Map());
  const [titles, setTitles] = useState<Map<string, string>>(new Map());
  const [openPlayer, setOpenPlayer] = useState<string | null>(null);
  const [openBook, setOpenBook] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([getRoster(), getPlaybooks().catch(() => [] as Playbook[]), getAssignedPlaysByPlayer().catch(() => new Map())])
      .then(([r, b, a]) => { setRoster(r); setBooks(b); setAssigned(a); });
  }, []);

  useEffect(() => {
    setRows(null);
    getSelfQuizTimeSince(fromDay(range)).then(setQuizRows).catch(() => setQuizRows([]));
    getFilmWatchSince(fromDay(range)).then(setFilmRows).catch(() => setFilmRows([]));
    getViewTimeSince(fromDay(range)).then(async (list) => {
      setRows(list);
      const ids = [...new Set(list.map((x) => x.play_id))].filter((id) => !titles.has(id));
      if (ids.length) {
        const more = await getPlayTitles(ids);
        setTitles((cur) => new Map([...cur, ...more]));
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range]);

  const totals = useMemo(() => totalsByPlayer(rows ?? []), [rows]);
  // Quiz myself time per player.
  const quizTotals = useMemo(() => {
    const m = new Map<string, { seconds: number; quizzes: number; last: string | null }>();
    for (const r of quizRows) {
      const t = m.get(r.player_id) ?? { seconds: 0, quizzes: 0, last: null };
      t.seconds += r.seconds; t.quizzes += r.quizzes;
      if (!t.last || r.last_at > t.last) t.last = r.last_at;
      m.set(r.player_id, t);
    }
    return m;
  }, [quizRows]);
  const filmTotals = useMemo(() => filmTotalsByPlayer(filmRows), [filmRows]);
  const allSeconds = (id: string) => (totals.get(id)?.seconds ?? 0) + (quizTotals.get(id)?.seconds ?? 0) + (filmTotals.get(id)?.seconds ?? 0);
  const lastOf = (id: string) => {
    const all = [totals.get(id)?.last, quizTotals.get(id)?.last, filmTotals.get(id)?.last].filter(Boolean) as string[];
    return all.length ? all.sort().slice(-1)[0] : null;
  };
  const inSeason = getSeasonMode() === "inseason";
  const players = useMemo(() => {
    const onTeam = (p: RosterPlayer) => !!p.home_roster_id || (p.extra_roster_ids ?? []).length > 0;
    return roster
      .filter((p) => !inSeason || onTeam(p) || totals.has(p.id) || quizTotals.has(p.id) || filmTotals.has(p.id))
      .filter((p) => totals.has(p.id) || quizTotals.has(p.id) || filmTotals.has(p.id) || (assigned.get(p.id)?.size ?? 0) > 0)
      .sort((a, b) => allSeconds(b.id) - allSeconds(a.id) || a.name.localeCompare(b.name));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roster, totals, quizTotals, filmTotals, assigned, inSeason]);

  const bookName = (id: string) => (id ? books.find((b) => b.id === id)?.name ?? "A playbook" : "Plays shared on their own");
  const grid = "minmax(0,1fr) 72px 92px 120px";
  const pill = (on: boolean): React.CSSProperties => ({
    padding: "5px 12px", borderRadius: 999, fontSize: 12, cursor: "pointer", fontFamily: "inherit",
    border: `1px solid ${on ? "var(--royal)" : "var(--border)"}`, background: on ? "var(--royal)" : "transparent", color: on ? "#fff" : "var(--text)",
  });

  return (
    <div>
      <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 2 }}>🎬 Film study</div>
      <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 10 }}>
        Time players have spent on plays (every playbook and every play you've shared), on quizzes they built themselves, and on game film you shared from Scouting (YouTube time actually playing). Only time with something open and in use counts.
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
        {RANGES.map((r) => <button key={r.key} type="button" onClick={() => setRange(r.key)} style={pill(range === r.key)}>{r.label}</button>)}
      </div>

      {rows == null ? (
        <div style={{ fontSize: 13, color: "var(--muted)" }}>Loading…</div>
      ) : players.length === 0 ? (
        <div style={{ fontSize: 13, color: "var(--muted)" }}>Nothing yet. Time shows up once players open plays you've shared or playbooks you've assigned.</div>
      ) : (
        <div style={{ border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden" }}>
          <div style={{ display: "grid", gridTemplateColumns: grid, gap: 8, padding: "7px 10px", fontSize: 11, color: "var(--muted)", background: "var(--surface2)" }}>
            <span>Player</span><span>Total time</span><span>Plays opened</span><span>Last looked</span>
          </div>
          {players.map((p) => {
            const t = totals.get(p.id);
            const qz = quizTotals.get(p.id);
            const given = assigned.get(p.id) ?? new Set<string>();
            const opened = [...(t?.byPlay.entries() ?? [])].filter(([id, v]) => v.opens > 0 && given.has(id)).length;
            const isOpen = openPlayer === p.id;
            return (
              <div key={p.id} style={{ borderTop: "1px solid var(--border)" }}>
                <button type="button" onClick={() => { setOpenPlayer(isOpen ? null : p.id); setOpenBook(null); }}
                  style={{ display: "grid", gridTemplateColumns: grid, gap: 8, width: "100%", padding: "8px 10px", background: "none", border: "none", textAlign: "left", font: "inherit", fontSize: 13, color: "var(--text)", cursor: "pointer" }}>
                  <span>{p.name}{p.jersey != null ? ` (#${p.jersey})` : ""}</span>
                  <span style={{ fontWeight: allSeconds(p.id) ? 600 : 400 }}>{formatDuration(allSeconds(p.id))}</span>
                  <span style={{ color: "var(--muted)" }}>{given.size ? `${opened} of ${given.size}` : "—"}</span>
                  <span style={{ color: "var(--muted)" }}>{formatWhen(lastOf(p.id))}</span>
                </button>
                {isOpen && (t || qz || filmTotals.get(p.id)) && (
                  <div style={{ padding: "0 10px 8px 22px" }}>
                    {(() => {
                      const ft = filmTotals.get(p.id);
                      if (!ft || (!ft.seconds && !ft.opens)) return null;
                      return (
                        <div style={{ display: "grid", gridTemplateColumns: grid, gap: 8, padding: "4px 0", fontSize: 12.5 }}>
                          <span>🎥 Game film</span>
                          <span>{formatDuration(ft.seconds)}</span>
                          <span style={{ color: "var(--muted)" }}>{ft.opens} open{ft.opens === 1 ? "" : "s"}</span>
                          <span style={{ color: "var(--muted)" }}>{formatWhen(ft.last)}</span>
                        </div>
                      );
                    })()}
                    {qz && qz.seconds > 0 && (
                      <div style={{ display: "grid", gridTemplateColumns: grid, gap: 8, padding: "4px 0", fontSize: 12.5 }}>
                        <span>🎯 Quiz myself</span>
                        <span>{formatDuration(qz.seconds)}</span>
                        <span style={{ color: "var(--muted)" }}>{qz.quizzes} quiz{qz.quizzes === 1 ? "" : "zes"}</span>
                        <span style={{ color: "var(--muted)" }}>{formatWhen(qz.last)}</span>
                      </div>
                    )}
                    {[...(t?.byPlaybook.entries() ?? [])].sort((a, b) => b[1].seconds - a[1].seconds).map(([bid, bt]) => {
                      const bOpen = openBook === bid;
                      const playsHere = (rows ?? []).filter((r) => r.player_id === p.id && (r.playbook_id ?? "") === bid);
                      const perPlay = totalsByPlayer(playsHere).get(p.id)?.byPlay ?? new Map();
                      return (
                        <div key={bid || "solo"}>
                          <button type="button" onClick={() => setOpenBook(bOpen ? null : bid)}
                            style={{ display: "grid", gridTemplateColumns: grid, gap: 8, width: "100%", padding: "4px 0", background: "none", border: "none", textAlign: "left", font: "inherit", fontSize: 12.5, color: "var(--text)", cursor: "pointer" }}>
                            <span>{bOpen ? "▾" : "▸"} {bookName(bid)}</span>
                            <span>{formatDuration(bt.seconds)}</span>
                            <span style={{ color: "var(--muted)" }}>{bt.opens} open{bt.opens === 1 ? "" : "s"}</span>
                            <span style={{ color: "var(--muted)" }}>{formatWhen(bt.last)}</span>
                          </button>
                          {bOpen && [...perPlay.entries()].sort((a, b) => b[1].seconds - a[1].seconds).map(([pid, pt]) => (
                            <div key={pid} style={{ display: "grid", gridTemplateColumns: grid, gap: 8, padding: "2px 0 2px 16px", fontSize: 12, color: "var(--muted)" }}>
                              <span>{titles.get(pid) ?? "A play"}</span><span>{formatDuration(pt.seconds)}</span><span>{pt.opens} open{pt.opens === 1 ? "" : "s"}</span><span>{formatWhen(pt.last)}</span>
                            </div>
                          ))}
                        </div>
                      );
                    })}
                  </div>
                )}
                {isOpen && !t && !qz && <div style={{ padding: "0 10px 8px 22px", fontSize: 12, color: "var(--muted)" }}>No time in this range.</div>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
