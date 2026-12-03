// src/components/PlayersPanel.tsx  (Coach view — manage players)
import { useState, useEffect } from "react";
import PlayerAttendanceRecord from "./coach/PlayerAttendanceRecord";
import { supabase, Score, Workout, ScoreAttempt, GRADE_CATEGORIES, approveUser, rejectUser, resetPlayerScores, createAccountForSomeoneElse, resetPasswordFor, withEmail } from "../lib/supabase";
import TempPasswordNotice from "./TempPasswordNotice";
import { getSeasonMode } from "../lib/seasonMode";
import { useLeaderboard } from "../hooks/useLeaderboard";
import { Roster, getRosters } from "../lib/practicePlanner";
import RosterManager from "./coach/RosterManager";
import NicknameField from "./NicknameField";
import { saveNickname } from "../lib/nicknames";
import TeamDesigner from "./coach/TeamDesigner";
import { gradYearFromGrade, gradeFromGradYear, gradeCategoryFromGradYear, loadAcademicYear } from "../lib/teamDesigner";

interface Props {
  allScores: Score[];
  workouts: Workout[];
}

interface EditPlayer {
  id: string;
  name: string;
  grade_category: string;
  /** Stored instead of a grade so it moves up when a new season starts. Grade and alumni status derive from it. */
  graduation_year: number | null;
  home_roster_id: string | null;
  /** Coach-assigned, and only once a player is on a roster -- somebody who
   *  doesn't make the team never needs a number. Deliberately not part of
   *  account creation. */
  jersey: number | null;
  /** Blank = the automatic short form. Saved separately via set_nickname. */
  nickname: string;
  nickname_locked: boolean;
  orig_nickname: string;
  orig_locked: boolean;
}

interface EditScore {
  id: string;
  workout_id: string;
  workout_title: string;
  scoring_type: string;
  made: number;
  reps: number;
  sprint_secs: number;
  self_points: number;
  first_place_pts?: number;
  second_place_pts?: number;
  third_place_pts?: number;
}

interface StreakBonus {
  id: string;
  player_id: string | null;
  points: number;
  reason: string;
  awarded_at: string;
}

interface PasswordResetRequest {
  id: string;
  player_id: string | null;
  name: string;
  email: string;
  status: string;
  created_at: string;
}

function getCalendarDays(year: number, month: number) {
  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  return { firstDay, daysInMonth };
}

function PlayerCalendar({ attempts }: { attempts: ScoreAttempt[] }) {
  const now = new Date();
  const [calMonth, setCalMonth] = useState(now.getMonth());
  const [calYear, setCalYear]   = useState(now.getFullYear());

  const loggedDays = new Set(attempts.map(a => {
    const d = new Date(a.attempted_at);
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  }));

  const isLogged = (day: number) => loggedDays.has(`${calYear}-${calMonth}-${day}`);
  const isToday  = (day: number) => calYear === now.getFullYear() && calMonth === now.getMonth() && day === now.getDate();
  const { firstDay, daysInMonth } = getCalendarDays(calYear, calMonth);
  const monthName = new Date(calYear, calMonth).toLocaleString("default", { month: "long", year: "numeric" });
  const loggedCount = Array.from({ length: daysInMonth }, (_, i) => i + 1).filter(isLogged).length;

  function prevMonth() { if (calMonth === 0) { setCalMonth(11); setCalYear(y => y-1); } else setCalMonth(m => m-1); }
  function nextMonth() {
    if (calYear === now.getFullYear() && calMonth === now.getMonth()) return;
    if (calMonth === 11) { setCalMonth(0); setCalYear(y => y+1); } else setCalMonth(m => m+1);
  }

  return (
    <div style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 12, padding: 16, marginBottom: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
        <button onClick={prevMonth} style={{ background: "none", border: "none", color: "var(--muted)", fontSize: 18, cursor: "pointer" }}>‹</button>
        <div style={{ textAlign: "center" }}>
          <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 16, color: "var(--text)", letterSpacing: 1 }}>{monthName}</div>
          <div style={{ fontSize: 11, color: loggedCount > 0 ? "var(--success-text)" : "var(--muted)" }}>{loggedCount} day{loggedCount !== 1 ? "s" : ""} logged</div>
        </div>
        <button onClick={nextMonth} style={{ background: "none", border: "none", color: calYear === now.getFullYear() && calMonth === now.getMonth() ? "var(--border)" : "var(--muted)", fontSize: 18, cursor: "pointer" }}>›</button>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 3, marginBottom: 4 }}>
        {["Su","Mo","Tu","We","Th","Fr","Sa"].map(d => (
          <div key={d} style={{ textAlign: "center", fontSize: 10, color: "var(--muted)", fontWeight: 600 }}>{d}</div>
        ))}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 3 }}>
        {Array.from({ length: firstDay }).map((_, i) => <div key={`e${i}`} />)}
        {Array.from({ length: daysInMonth }, (_, i) => i+1).map(day => (
          <div key={day} style={{
            aspectRatio: "1", borderRadius: 6, display: "flex", alignItems: "center", justifyContent: "center",
            fontSize: 11, fontWeight: isToday(day) ? 700 : 400,
            background: isLogged(day) ? "var(--royal)" : isToday(day) ? "rgba(26,63,168,0.2)" : "var(--surface)",
            color: isLogged(day) ? "#fff" : isToday(day) ? "var(--info-text)" : "var(--muted)",
            border: isToday(day) ? "1px solid var(--royal)" : "1px solid transparent",
          }}>{day}</div>
        ))}
      </div>
    </div>
  );
}

function PlayerChart({ attempts, workouts }: { attempts: ScoreAttempt[]; workouts: Workout[] }) {
  const [sel, setSel] = useState("all");
  const workoutIds = Array.from(new Set(attempts.map(a => a.workout_id)));
  const withAttempts = workouts.filter(w => workoutIds.includes(w.id));
  const filtered = (sel === "all" ? attempts : attempts.filter(a => a.workout_id === sel))
    .slice().sort((a, b) => new Date(a.attempted_at).getTime() - new Date(b.attempted_at).getTime()).slice(-20);
  if (filtered.length < 2) return <div style={{ textAlign: "center", color: "var(--muted)", fontSize: 13, padding: "20px 0" }}>Log at least 2 attempts to see the chart 📈</div>;
  const scores = filtered.map(a => a.self_points > 0 ? a.self_points : a.made + a.reps);
  const maxScore = Math.max(...scores), minScore = Math.min(...scores), range = maxScore - minScore || 1;
  const W = 300, H = 100, PAD = 16;
  const pts = scores.map((s, i) => ({ x: PAD + (i/(scores.length-1))*(W-PAD*2), y: PAD + (1-(s-minScore)/range)*(H-PAD*2) }));
  const polyline = pts.map(p => `${p.x},${p.y}`).join(" ");
  const area = `M${pts[0].x},${H} ` + pts.map(p => `L${p.x},${p.y}`).join(" ") + ` L${pts[pts.length-1].x},${H} Z`;
  const trend = scores[scores.length-1] > scores[0] ? "#5de098" : scores[scores.length-1] < scores[0] ? "#ff7b7b" : "var(--gold)";
  return (
    <div>
      {withAttempts.length > 1 && (
        <select value={sel} onChange={e => setSel(e.target.value)} style={{ width: "100%", background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "7px 10px", color: "var(--text)", fontSize: 12, fontFamily: "inherit", marginBottom: 10 }}>
          <option value="all">All Drills</option>
          {withAttempts.map(w => <option key={w.id} value={w.id}>{w.title}</option>)}
        </select>
      )}
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", overflow: "visible" }}>
        <path d={area} fill={trend} fillOpacity="0.08" />
        <polyline points={polyline} fill="none" stroke={trend} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        {pts.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r="3" fill={i === pts.length-1 ? trend : "var(--surface2)"} stroke={trend} strokeWidth="1.5" />)}
        <text x={pts[0].x} y={pts[0].y-7} textAnchor="middle" fontSize="9" fill="var(--muted)">{scores[0]}</text>
        <text x={pts[pts.length-1].x} y={pts[pts.length-1].y-7} textAnchor="middle" fontSize="9" fill={trend} fontWeight="bold">{scores[scores.length-1]}</text>
      </svg>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: "var(--muted)", marginTop: 4 }}>
        <span>{new Date(filtered[0].attempted_at).toLocaleDateString()}</span>
        <span style={{ color: trend, fontWeight: 600 }}>{scores[scores.length-1] > scores[0] ? "↑ Improving!" : scores[scores.length-1] < scores[0] ? "↓ Keep grinding" : "→ Consistent"}</span>
        <span>{new Date(filtered[filtered.length-1].attempted_at).toLocaleDateString()}</span>
      </div>
    </div>
  );
}

function PlayerProgressModal({ playerId, playerName, workouts, allScores, onClose }: {
  playerId: string; playerName: string; workouts: Workout[]; allScores: Score[]; onClose: () => void;
}) {
  const [profile, setProfile]     = useState<any>(null);
  const [attempts, setAttempts]   = useState<ScoreAttempt[]>([]);
  const [loading, setLoading]     = useState(true);
  const [view, setView]           = useState<"calendar"|"history"|"chart">("calendar");
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [deletingAttempt, setDeletingAttempt] = useState<string | null>(null);

  /**
   * Removes one logged attempt from History and the Chart.
   *
   * Separate from Edit Scores on purpose: that fixes the leaderboard row
   * (one per drill); this removes the entry itself, so a 550 that was
   * really 55 stops spiking the chart forever.
   */
  async function deleteAttempt(a: ScoreAttempt, title: string, raw: number) {
    if (!window.confirm(`Delete this ${title} entry (${raw}, ${new Date(a.attempted_at).toLocaleDateString()})?\n\nIt comes out of their History and Chart. Their leaderboard score doesn't change — fix that in 📊 Scores.`)) return;
    setDeletingAttempt(a.id);
    const { error } = await supabase.from("score_attempts").delete().eq("id", a.id);
    setDeletingAttempt(null);
    if (error) { alert("Couldn't delete: " + error.message); return; }
    setAttempts(prev => prev.filter(x => x.id !== a.id));
  }

  useEffect(() => {
    (async () => {
      setLoading(true);
      const [profRes, attRes] = await Promise.all([
        supabase.from("profiles").select("*").eq("id", playerId).single(),
        supabase.from("score_attempts").select("*").eq("player_id", playerId).order("attempted_at", { ascending: false }),
      ]);
      setProfile(profRes.data);
      setAttempts(attRes.data ?? []);
      setLoading(false);
    })();
  }, [playerId]);

  const totalPoints = allScores.filter(s => s.player_id === playerId).reduce((sum, s) => sum + (s.points ?? 0), 0);
  const initials = playerName.split(" ").map((n: string) => n[0]).join("").slice(0, 2).toUpperCase();

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.75)", zIndex: 1000, display: "flex", alignItems: "flex-start", justifyContent: "center", overflowY: "auto", padding: "20px 0" }} onClick={onClose}>
      <div style={{ background: "var(--surface)", borderRadius: 16, width: "min(640px, 96vw)", position: "relative" }} onClick={e => e.stopPropagation()}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 18px", borderBottom: "1px solid var(--border)", position: "sticky", top: 0, background: "var(--surface)", zIndex: 1, borderRadius: "16px 16px 0 0" }}>
          <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 20, color: "var(--title)", letterSpacing: 1 }}>📈 {playerName}</div>
          <button onClick={onClose} style={{ background: "none", border: "none", color: "var(--muted)", fontSize: 22, cursor: "pointer", padding: 0 }}>✕</button>
        </div>
        <div style={{ padding: 18 }}>
          {loading ? (
            <div style={{ textAlign: "center", padding: 60, color: "var(--muted)" }}>Loading…</div>
          ) : (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16, padding: "12px 14px", background: "var(--surface2)", borderRadius: 12, border: "1px solid var(--border)" }}>
                <div style={{ width: 44, height: 44, borderRadius: "50%", overflow: "hidden", background: "rgba(26,63,168,0.3)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                  {profile?.avatar_url ? <img src={profile.avatar_url} style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : <span style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 16, color: "var(--title)" }}>{initials}</span>}
                </div>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 700, fontSize: 15, color: "var(--text)" }}>{profile?.name ?? playerName}</div>
                  <div style={{ fontSize: 11, color: "var(--muted)" }}>{profile?.grade_category ?? "—"} · {attempts.length} attempts</div>
                </div>
                <div style={{ textAlign: "right" }}>
                  <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 26, color: "var(--title)", lineHeight: 1 }}>{totalPoints}</div>
                  <div style={{ fontSize: 10, color: "var(--muted)", textTransform: "uppercase" }}>pts</div>
                </div>
              </div>
              <div style={{ display: "flex", gap: 6, marginBottom: 14, background: "var(--surface2)", borderRadius: 10, padding: 4, border: "1px solid var(--border)" }}>
                {(["calendar","history","chart"] as const).map(t => (
                  <button key={t} onClick={() => setView(t)} style={{ flex: 1, padding: "7px 0", borderRadius: 8, border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 12, fontWeight: 600, background: view === t ? "var(--royal)" : "transparent", color: view === t ? "#fff" : "var(--muted)" }}>
                    {t === "calendar" ? "📅 Calendar" : t === "history" ? "📋 History" : "📈 Chart"}
                  </button>
                ))}
              </div>
              {view === "calendar" && <PlayerCalendar attempts={attempts} />}
              {view === "history" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {attempts.length === 0 ? (
                    <div style={{ fontSize: 13, color: "var(--muted)", textAlign: "center", padding: "20px 0" }}>No attempts yet.</div>
                  ) : (showAllHistory ? attempts : attempts.slice(0, 30)).map(a => {
                    const w = workouts.find(wk => wk.id === a.workout_id);
                    const raw = a.self_points > 0 ? a.self_points : (a.made + a.reps);
                    return (
                      <div key={a.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 12px", background: "var(--surface2)", borderRadius: 8 }}>
                        <div style={{ flex: 1 }}>
                          <div style={{ fontSize: 12, color: "var(--text)" }}>{w?.emoji ?? "🏀"} {w?.title ?? "Unknown drill"}</div>
                          <div style={{ fontSize: 10, color: "var(--muted)" }}>{new Date(a.attempted_at).toLocaleDateString()}</div>
                        </div>
                        <span style={{ fontSize: 13, fontWeight: 700, color: "var(--info-text)" }}>{raw}</span>
                        <button onClick={() => deleteAttempt(a, w?.title ?? "drill", raw)} disabled={deletingAttempt === a.id} title="Delete this entry"
                          style={{ marginLeft: 10, background: "rgba(255,60,60,0.1)", border: "1px solid rgba(255,60,60,0.3)", color: "var(--danger-text)", borderRadius: 6, padding: "3px 8px", fontSize: 11, fontFamily: "inherit", cursor: "pointer" }}>
                          {deletingAttempt === a.id ? "…" : "🗑"}
                        </button>
                      </div>
                    );
                  })}
                  {!showAllHistory && attempts.length > 30 && (
                    <button onClick={() => setShowAllHistory(true)} style={{ background: "var(--surface2)", border: "1px solid var(--border)", color: "var(--muted)", borderRadius: 8, padding: "7px 0", fontSize: 12, fontFamily: "inherit", cursor: "pointer" }}>
                      Show all {attempts.length}
                    </button>
                  )}
                </div>
              )}
              {view === "chart" && <PlayerChart attempts={attempts} workouts={workouts} />}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default function PlayersPanel({ allScores, workouts }: Props) {
  const { leaderboard, loading, refresh } = useLeaderboard();

  const [showAdd, setShowAdd]         = useState(false);
  const [addName, setAddName]         = useState("");
  const [addEmail, setAddEmail]       = useState("");
  const [addPass, setAddPass]         = useState("");
  // A school year, not a leaderboard group: stored as a graduation year so
  // it moves up with the season like everyone else's.
  const [addSchoolYear, setAddSchoolYear] = useState<string>("");
  const [addSaving, setAddSaving]     = useState(false);
  const [addError, setAddError]       = useState("");
  const [activeTab, setActiveTab]     = useState<"players"|"coaches"|"rosters"|"teams">("players");
  const [rosters, setRosters]         = useState<Roster[]>([]);
  // Swing players (SQL 230): player id -> the teams they also play for.
  const [swingOf, setSwingOf] = useState<Record<string, string[]>>({});
  useEffect(() => {
    supabase.from("profiles").select("id, extra_roster_ids").eq("role", "player").neq("extra_roster_ids", "{}")
      .then(({ data, error }: any) => { if (!error) setSwingOf(Object.fromEntries(((data ?? []) as any[]).map(r => [r.id, r.extra_roster_ids ?? []]))); });
  }, []);
  const [showInvite, setShowInvite]   = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteSending, setInviteSending] = useState(false);
  const [inviteMsg, setInviteMsg]     = useState("");
  const [editPlayer, setEditPlayer]   = useState<EditPlayer | null>(null);
  const [attendanceFor, setAttendanceFor] = useState<{ id: string; name: string } | null>(null);
  // Jersey numbers already taken on each roster, so assigning a duplicate
  // gets a warning. Not blocked -- two players can legitimately share a
  // number across a season if one leaves.
  const [takenJerseys, setTakenJerseys] = useState<{ id: string; jersey: number; roster: string | null; name: string }[]>([]);
  const [editSaving, setEditSaving]   = useState(false);
  const [editError, setEditError]     = useState("");
  const [removing, setRemoving]         = useState<string | null>(null);
  const [pendingCoaches, setPendingCoaches] = useState<any[]>([]);
  const [approvingCoach, setApprovingCoach] = useState<string | null>(null);
  const [coaches, setCoaches]               = useState<any[]>([]);
  const [inactiveTab, setInactiveTab]       = useState(false);
  const [addCoachName, setAddCoachName]     = useState("");
  const [addCoachEmail, setAddCoachEmail]   = useState("");
  const [addCoachPass, setAddCoachPass]     = useState("");
  const [addCoachSaving, setAddCoachSaving] = useState(false);
  const [showAddCoach, setShowAddCoach]     = useState(false);
  const [inviteCoachEmail, setInviteCoachEmail] = useState("");
  const [showInviteCoach, setShowInviteCoach]   = useState(false);
  const [editCoach, setEditCoach]               = useState<{id:string;name:string;role:string;nickname:string;orig_nickname:string} | null>(null);
  const [editCoachSaving, setEditCoachSaving]   = useState(false);
  const [removingCoach, setRemovingCoach]       = useState<string | null>(null);
  const [viewingPlayer, setViewingPlayer] = useState<{id:string;name:string} | null>(null);
  const [selectedIds, setSelectedIds]     = useState<Set<string>>(new Set());
  const [bulkResetting, setBulkResetting] = useState(false);
  const [pendingPlayers, setPendingPlayers] = useState<any[]>([]);
  const [approving, setApproving]         = useState<string | null>(null);

  // ── Password reset requests ──
  const [passwordResets, setPasswordResets] = useState<PasswordResetRequest[]>([]);
  const [resetting, setResetting] = useState<string | null>(null);
  // The one-time temporary password from the last reset, shown once.
  const [tempPw, setTempPw] = useState<{ name: string; password: string; email?: string | null } | null>(null);
  // A request whose email matched no account: the account picked for it.
  const [pickFor, setPickFor] = useState<Record<string, string>>({});
  const [resetPeople, setResetPeople] = useState<{ id: string; name: string; role: string | null }[]>([]);

  async function loadPasswordResets() {
    const { data } = await supabase
      .from("password_reset_requests")
      .select("*")
      .eq("status", "pending")
      .order("created_at", { ascending: true });
    setPasswordResets(data ?? []);
  }

  /** The email an account signs in with (coaches can read these). */
  async function signInEmail(id: string): Promise<string | null> {
    const { data } = await supabase.from("profile_emails").select("email").eq("id", id).maybeSingle();
    return (data as any)?.email ?? null;
  }

  async function handlePasswordReset(req: PasswordResetRequest) {
    // No account matched the email they typed: use the one picked for it.
    const targetId = req.player_id ?? pickFor[req.id] ?? null;
    if (!targetId) { alert(`No account uses ${req.email}. Pick the right account from the list first.`); return; }
    const who = req.player_id ? req.name : (resetPeople.find(p => p.id === targetId)?.name ?? req.name);
    if (!window.confirm(`Reset ${who}'s password?\n\nYou'll get a one-time temporary password to give them. They'll set their own when they sign in.`)) return;
    setResetting(req.id);
    try {
      if (!req.player_id) {
        const { error } = await supabase.from("password_reset_requests").update({ player_id: targetId }).eq("id", req.id);
        if (error) throw new Error(error.message);
      }
      const password = await resetPasswordFor(targetId, req.id);
      setPasswordResets(prev => prev.filter(r => r.id !== req.id));
      setTempPw({ name: who, password, email: await signInEmail(targetId) });
      await loadPasswordResets();
    } catch (e: any) {
      alert("Error: " + e.message);
    } finally {
      setResetting(null);
    }
  }

  /** Reset straight from someone's row, no request needed. */
  async function resetFromRow(id: string, name: string) {
    if (!window.confirm(`Reset ${name}'s password?\n\nTheir current password stops working right away. You'll get a one-time temporary password to give them, and they'll set their own when they sign in.`)) return;
    setResetting(id);
    try {
      const password = await resetPasswordFor(id);
      setTempPw({ name, password, email: await signInEmail(id) });
    } catch (e: any) {
      alert("Error: " + e.message);
    } finally {
      setResetting(null);
    }
  }

  // People to pick from when a request matched no account (wrong email).
  useEffect(() => {
    if (!passwordResets.some(r => !r.player_id) || resetPeople.length) return;
    supabase.from("profiles").select("id, name, role").order("name")
      .then(({ data }: any) => setResetPeople(((data ?? []) as any[]).filter(p => p.name)));
  }, [passwordResets]);


  async function dismissResetRequest(id: string) {
    await supabase.from("password_reset_requests").update({ status: "dismissed" }).eq("id", id);
    await loadPasswordResets();
  }

  async function resetPerks(playerId: string, name: string) {
    if (window.confirm(`Reset all perks for ${name}?`)) {
      await supabase.from("perk_usage").delete().eq("player_id", playerId);
      alert(`✅ Perks reset for ${name}`);
    }
  }

  async function removePlayer(id: string, name: string) {
    if (!window.confirm(`Remove access for "${name}"?\n\nTheir scores will stay on the leaderboard but they will no longer be able to log in.`)) return;
    setRemoving(id);
    try {
      await supabase.from("profiles").update({ role: "inactive" as any }).eq("id", id);
      refresh();
    } catch (e: any) { alert("Error: " + e.message); }
    finally { setRemoving(null); }
  }

  async function deletePlayer(id: string, name: string) {
    if (!window.confirm(`PERMANENTLY DELETE "${name}"?\n\nThis removes them AND all their scores. This cannot be undone.`)) return;
    setRemoving(id);
    try {
      await supabase.from("scores").delete().eq("player_id", id);
      await supabase.from("profiles").delete().eq("id", id);
      refresh();
    } catch (e: any) { alert("Error: " + e.message); }
    finally { setRemoving(null); }
  }

  const [editScoresFor, setEditScoresFor] = useState<string | null>(null);
  const [playerScores, setPlayerScores]   = useState<EditScore[]>([]);
  const [playerBonuses, setPlayerBonuses] = useState<StreakBonus[]>([]);
  const [scoreSaving, setScoreSaving]     = useState<string | null>(null);
  const [bonusDeleting, setBonusDeleting] = useState<string | null>(null);
  const [scoreToast, setScoreToast]       = useState("");

  function showScoreToast(msg: string) { setScoreToast(msg); setTimeout(() => setScoreToast(""), 3000); }

  const now = Date.now();
  // Inactive = hasn't opened the app in 14 days (7 in-season) -- the same
  // rule the daily nudges use (migration 153).
  const inactiveDays = getSeasonMode() === "inseason" ? 7 : 14;

  const [pushStatus, setPushStatus] = useState<Record<string, boolean>>({});
  const [lastSeen, setLastSeen] = useState<Record<string, string | null>>({});

  const playersWithStatus = leaderboard.map(entry => {
    const lastLog = entry.last_logged_at ? new Date(entry.last_logged_at).getTime() : 0;
    const daysInactive = lastLog > 0 ? Math.round((now - lastLog) / 86400000) : null;
    const seen = lastSeen[entry.id] ? new Date(lastSeen[entry.id]!).getTime() : 0;
    const daysSinceSeen = seen > 0 ? Math.floor((now - seen) / 86400000) : null;
    const isInactive = daysSinceSeen == null ? !lastLog || daysInactive! >= inactiveDays : daysSinceSeen >= inactiveDays;
    return { ...entry, daysInactive, daysSinceSeen, isInactive, pushSubscribed: pushStatus[entry.id] ?? false };
  });

  useState(() => { loadPending(); loadCoaches(); loadPasswordResets(); loadPushStatus(); getRosters().then(setRosters); });

  async function loadPushStatus() {
    const { data } = await supabase.from("profiles").select("id,push_subscribed,last_seen_at").eq("role", "player");
    const map: Record<string, boolean> = {};
    const seen: Record<string, string | null> = {};
    (data ?? []).forEach((p: any) => { map[p.id] = !!p.push_subscribed; seen[p.id] = p.last_seen_at ?? null; });
    setPushStatus(map);
    setLastSeen(seen);
  }

  async function loadPending() {
    const { data } = await supabase.from("profiles")
      .select("id,name,role,grade_category,graduation_year,created_at,profile_emails(email)")
      .in("role", ["pending_player", "pending_coach"])
      .order("created_at", { ascending: true });
    const all = withEmail(data as any[]);
    setPendingPlayers(all.filter((p: any) => p.role === "pending_player"));
    setPendingCoaches(all.filter((p: any) => p.role === "pending_coach"));
  }

  async function handleApprove(id: string, role: "player" | "coach") {
    setApproving(id);
    try { await approveUser(id, role); await loadPending(); refresh(); }
    catch (e: any) { alert("Approval failed: " + e.message); }
    finally { setApproving(null); }
  }

  async function handleReject(id: string, name: string) {
    if (!window.confirm(`Reject "${name}"? This will delete their account.`)) return;
    setApproving(id);
    try { await rejectUser(id); await loadPending(); }
    catch (e: any) { alert("Rejection failed: " + e.message); }
    finally { setApproving(null); }
  }

  async function addPlayer() {
    if (!addName.trim() || !addEmail.trim() || !addPass.trim() || !addSchoolYear) { setAddError("Please fill in name, school year, email, and password."); return; }
    if (addPass.length < 8) { setAddError("The temporary password needs at least 8 characters."); return; }
    setAddSaving(true); setAddError("");
    try {
      await loadAcademicYear();
      const gradYear = gradYearFromGrade(parseInt(addSchoolYear, 10));
      // Sign-up only ever creates pending accounts (migration 150), so the
      // account is approved from this coach's session straight after. Created
      // on a separate client so the coach stays signed in as themselves.
      const { data, error } = await createAccountForSomeoneElse(addEmail, addPass, {
        name: addName, role: "pending_player", must_change_password: true,
        graduation_year: gradYear,
        grade_category: gradeCategoryFromGradYear(gradYear) ?? GRADE_CATEGORIES[0],
      });
      if (error) throw error;
      if (data.user?.id) {
        const { error: approveErr } = await supabase.from("profiles").update({ role: "player" }).eq("id", data.user.id);
        if (approveErr) throw new Error(`Account created but not approved: ${approveErr.message}. Approve it from the pending list.`);
      }
      setShowAdd(false); setAddName(""); setAddEmail(""); setAddPass(""); setAddSchoolYear(""); refresh();
    } catch (e: any) { setAddError(e.message); }
    finally { setAddSaving(false); }
  }

  async function invitePlayer() {
    if (!inviteEmail.trim()) return;
    setInviteSending(true); setInviteMsg("");
    try {
      await supabase.auth.resetPasswordForEmail(inviteEmail, { redirectTo: window.location.origin });
      setInviteMsg(`✓ Invite sent to ${inviteEmail}`); setInviteEmail("");
    } catch (e: any) { setInviteMsg("Error: " + e.message); }
    finally { setInviteSending(false); }
  }

  async function openEditPlayer(p: typeof playersWithStatus[0]) {
    setEditError("");
    const { data: taken } = await supabase
      .from("profiles")
      .select("id, name, jersey, home_roster_id")
      .eq("role", "player")
      .not("jersey", "is", null);
    setTakenJerseys(((taken ?? []) as any[]).map((r) => ({ id: r.id, jersey: r.jersey, roster: r.home_roster_id, name: r.name ?? "" })));
    // Fetch fresh rather than trusting the leaderboard row, which may not carry this field.
    const { data } = await supabase.from("profiles").select("home_roster_id, jersey").eq("id", p.id).single();
    const { data: gy } = await supabase.from("profiles").select("*").eq("id", p.id).single();
    const nick = ((gy as any)?.nickname ?? "") as string;
    const locked = !!(gy as any)?.nickname_locked;
    setEditPlayer({
      nickname: nick, nickname_locked: locked, orig_nickname: nick, orig_locked: locked,
      id: p.id,
      name: p.name,
      grade_category: p.grade_category ?? GRADE_CATEGORIES[0],
      graduation_year: gy?.graduation_year ?? null,
      home_roster_id: data?.home_roster_id ?? null,
      jersey: data?.jersey ?? null,
    });
  }

  const jerseyClash = (() => {
    if (!editPlayer?.home_roster_id || editPlayer.jersey == null) return null;
    const clash = takenJerseys.find(
      (t) => t.id !== editPlayer.id && t.roster === editPlayer.home_roster_id && t.jersey === editPlayer.jersey,
    );
    return clash ? `${clash.name} already has #${clash.jersey} on this roster.` : null;
  })();

  async function savePlayerEdit() {
    if (!editPlayer) return;
    setEditSaving(true); setEditError("");
    try {
      // Dropping a player off a roster clears their number too -- leaving a
      // stale jersey on an unrostered player would let two people show the
      // same number once someone else inherits it.
      // Setting a school year also refreshes the leaderboard category, so
      // the two can't drift apart. grade_category stays the ranking key
      // because it's snapshotted as text into hall_of_fame and
      // season_history -- changing its VALUES would relabel past seasons.
      await loadAcademicYear();
      const derived = gradeCategoryFromGradYear(editPlayer.graduation_year);
      await supabase.from("profiles").update({
        name: editPlayer.name,
        grade_category: derived ?? editPlayer.grade_category,
        graduation_year: editPlayer.graduation_year,
        home_roster_id: editPlayer.home_roster_id,
        jersey: editPlayer.home_roster_id ? editPlayer.jersey : null,
      }).eq("id", editPlayer.id);
      if (editPlayer.nickname.trim() !== editPlayer.orig_nickname.trim() || editPlayer.nickname_locked !== editPlayer.orig_locked) {
        const { error } = await saveNickname(editPlayer.id, editPlayer.nickname, editPlayer.nickname_locked);
        if (error) throw new Error(error);
      }
      setEditPlayer(null); refresh();
    } catch (e: any) { setEditError(e.message); }
    finally { setEditSaving(false); }
  }

  async function openEditScores(playerId: string) {
    setScoreDrafts({});
    const scores = allScores.filter(s => s.player_id === playerId);
    const mapped: EditScore[] = scores.map(s => {
      const workout = workouts.find(w => w.id === s.workout_id);
      return { id: s.id, workout_id: s.workout_id, workout_title: workout?.title ?? "Unknown", scoring_type: workout?.scoring_type ?? "competitive", made: s.made, reps: s.reps, sprint_secs: s.sprint_secs, self_points: s.self_points, first_place_pts: workout?.first_place_pts, second_place_pts: workout?.second_place_pts, third_place_pts: workout?.third_place_pts };
    });
    // Alphabetical by drill. There's one row per drill (scores upserts on
    // player + drill), so this list is as long as the drills they've
    // logged, not their season of entries -- those are in History.
    mapped.sort((a, b) => a.workout_title.localeCompare(b.workout_title));
    setPlayerScores(mapped);
    const { data: bonuses } = await supabase.from("streak_bonuses").select("*").eq("player_id", playerId).order("awarded_at", { ascending: false });
    setPlayerBonuses(bonuses ?? []);
    setEditScoresFor(playerId);
  }

  async function saveScore(sc: EditScore) {
    setScoreSaving(sc.id);
    try {
      await supabase.from("scores").update({ made: sc.made, reps: sc.reps, sprint_secs: sc.sprint_secs, self_points: sc.self_points }).eq("id", sc.id);
      if (sc.scoring_type === "competitive") {
        await supabase.rpc("rerank_workout", { p_workout_id: sc.workout_id, p_first_pts: sc.first_place_pts ?? 3, p_second_pts: sc.second_place_pts ?? 2, p_third_pts: sc.third_place_pts ?? 1 });
      }
      showScoreToast("✅ Score saved!");
    } catch (e: any) { showScoreToast("Error: " + e.message); }
    finally { setScoreSaving(null); }
  }

  async function deleteScore(scoreId: string) {
    if (!window.confirm("Delete this score entry?")) return;
    await supabase.from("scores").delete().eq("id", scoreId);
    setPlayerScores(ps => ps.filter(s => s.id !== scoreId));
  }

  async function deleteBonus(bonusId: string) {
    if (!window.confirm("Delete this bonus?")) return;
    setBonusDeleting(bonusId);
    try {
      await supabase.from("streak_bonuses").delete().eq("id", bonusId);
      setPlayerBonuses(pb => pb.filter(b => b.id !== bonusId));
      showScoreToast("✅ Bonus deleted!");
    } catch (e: any) { showScoreToast("Error: " + e.message); }
    finally { setBonusDeleting(null); }
  }

  async function removeCoach(id: string, name: string) {
    if (!window.confirm(`Remove coach access for "${name}"?`)) return;
    setRemovingCoach(id);
    try { await supabase.from("profiles").update({ role: "inactive" as any }).eq("id", id); await loadCoaches(); }
    catch(e: any) { alert("Error: " + e.message); }
    finally { setRemovingCoach(null); }
  }

  async function deleteCoach(id: string, name: string) {
    if (!window.confirm(`PERMANENTLY DELETE coach "${name}"?`)) return;
    setRemovingCoach(id);
    try { await supabase.from("profiles").delete().eq("id", id); await loadCoaches(); }
    catch(e: any) { alert("Error: " + e.message); }
    finally { setRemovingCoach(null); }
  }

  async function saveCoachEdit() {
    if (!editCoach) return;
    setEditCoachSaving(true);
    try {
      // Changing a coach's role is admin-only (migration 150); say so rather than fail silently.
      const { error } = await supabase.from("profiles").update({ name: editCoach.name, role: editCoach.role }).eq("id", editCoach.id);
      if (error) throw new Error(/platform admin/i.test(error.message) ? "Only the platform admin can add or remove head coaches."
        : /admin/i.test(error.message) ? "Only an admin can change a coach's role." : error.message);
      if (editCoach.nickname.trim() !== editCoach.orig_nickname.trim()) {
        const { error: nickErr } = await saveNickname(editCoach.id, editCoach.nickname);
        if (nickErr) throw new Error(nickErr);
      }
      setEditCoach(null); await loadCoaches();
    }
    catch(e: any) { alert("Error: " + e.message); }
    finally { setEditCoachSaving(false); }
  }

  async function bulkResetScores() {
    if (selectedIds.size === 0) return;
    if (!window.confirm(`Reset scores for ${selectedIds.size} player${selectedIds.size > 1 ? "s" : ""}?`)) return;
    setBulkResetting(true);
    try {
      await resetPlayerScores(Array.from(selectedIds));
      setSelectedIds(new Set());
      alert(`✅ Scores reset for ${selectedIds.size} player${selectedIds.size > 1 ? "s" : ""}.`);
      loadPending();
    } catch(e: any) { alert("Error: " + e.message); }
    finally { setBulkResetting(false); }
  }

  async function reactivatePlayer(id: string) {
    await supabase.from("profiles").update({ role: "player" }).eq("id", id);
    refresh();
  }

  async function loadCoaches() {
    const { data } = await supabase.from("profiles").select("*,profile_emails(email)").in("role", ["coach","admin"]).order("name");
    setCoaches(withEmail(data as any[]));
  }

  async function addCoach() {
    if (!addCoachName.trim() || !addCoachEmail.trim() || !addCoachPass.trim()) { alert("Please fill in name, email and password."); return; }
    if (addCoachPass.length < 8) { alert("The temporary password needs at least 8 characters."); return; }
    setAddCoachSaving(true);
    try {
      // Created pending, then promoted -- which only an admin can do
      // (migration 150). For anyone else it stays in the pending list.
      const { data, error } = await createAccountForSomeoneElse(addCoachEmail, addCoachPass, { name: addCoachName, role: "pending_coach", must_change_password: true });
      if (error) throw error;
      if (data.user?.id) {
        const { error: promoteErr } = await supabase.from("profiles").update({ role: "coach" }).eq("id", data.user.id);
        if (promoteErr) alert("The coach account was created, but only an admin can approve coaches. It's waiting in the pending list.");
      }
      setShowAddCoach(false); setAddCoachName(""); setAddCoachEmail(""); setAddCoachPass(""); await loadCoaches();
    } catch (e: any) { alert(e.message); }
    finally { setAddCoachSaving(false); }
  }

  async function handleApproveCoach(id: string) {
    setApprovingCoach(id);
    const { error } = await supabase.from("profiles").update({ role: "coach" }).eq("id", id);
    if (error) alert(/admin/i.test(error.message) ? "Only an admin can approve coaches." : "Couldn't approve: " + error.message);
    loadPending(); setApprovingCoach(null);
  }

  async function handleRejectCoach(id: string) {
    if (!window.confirm("Reject and delete this coach request?")) return;
    await supabase.from("profiles").delete().eq("id", id);
    loadPending();
  }

  // What each box is editing, as typed. Kept as text so clearing the box
  // leaves it empty (it used to snap to 0, and typing then gave "08"), and
  // the field it edits is fixed on the first keystroke -- clearing "made"
  // used to switch the box over to editing reps.
  //
  // Declared ABOVE the loading return on purpose: a hook after an early
  // return runs on some renders and not others, and React crashes the
  // whole app (error #310, a blank screen) the moment loading finishes.
  const [scoreDrafts, setScoreDrafts] = useState<Record<string, { text: string; field: "self_points" | "reps" | "made" }>>({});

  if (loading) return <div className="loading">Loading player data…</div>;

  function getScoreValue(sc: EditScore): number {
    if (sc.scoring_type === "self_reported" || sc.scoring_type === "flat") return sc.self_points;
    return sc.made > 0 ? sc.made : sc.reps;
  }


  function scoreField(sc: EditScore): "self_points" | "reps" | "made" {
    if (sc.scoring_type === "self_reported" || sc.scoring_type === "flat") return "self_points";
    return sc.reps > 0 && sc.made === 0 ? "reps" : "made";
  }

  function editScoreText(sc: EditScore, text: string) {
    const field = scoreDrafts[sc.id]?.field ?? scoreField(sc);
    setScoreDrafts(d => ({ ...d, [sc.id]: { text, field } }));
    const n = parseInt(text, 10);
    const val = Number.isNaN(n) ? 0 : n;
    setPlayerScores(ps => ps.map(s => s.id === sc.id ? { ...s, [field]: val } : s));
  }


  function getScoringLabel(sc: EditScore): string {
    if (sc.scoring_type === "flat") return "✅ Flat";
    if (sc.scoring_type === "self_reported") return "✏️ Self-Reported";
    return "🏆 Competitive";
  }

  return (
    <div className="panel active">
      <div className="section-title">Players & Coaches</div>

      {/* ── Tabs ── */}
      <div style={{ display: "flex", background: "var(--surface2)", borderRadius: 10, padding: 4, marginBottom: 16, border: "1px solid var(--border)", width: "fit-content" }}>
        <button onClick={() => setActiveTab("players")} style={{ padding: "7px 18px", borderRadius: 8, border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 13, fontWeight: 600, background: activeTab === "players" ? "var(--royal)" : "transparent", color: activeTab === "players" ? "#fff" : "var(--muted)" }}>👥 Players</button>
        <button onClick={() => setActiveTab("coaches")} style={{ padding: "7px 18px", borderRadius: 8, border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 13, fontWeight: 600, background: activeTab === "coaches" ? "var(--royal)" : "transparent", color: activeTab === "coaches" ? "#fff" : "var(--muted)" }}>🏀 Coaches</button>
        <button onClick={() => setActiveTab("rosters")} style={{ padding: "7px 18px", borderRadius: 8, border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 13, fontWeight: 600, background: activeTab === "rosters" ? "var(--royal)" : "transparent", color: activeTab === "rosters" ? "#fff" : "var(--muted)" }}>🗂️ Rosters</button>
        <button onClick={() => setActiveTab("teams")} style={{ padding: "7px 18px", borderRadius: 8, border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 13, fontWeight: 600, background: activeTab === "teams" ? "var(--royal)" : "transparent", color: activeTab === "teams" ? "#fff" : "var(--muted)" }}>🧩 Team Designer</button>
      </div>

      {/* ══ PLAYERS TAB ══ */}
      {activeTab === "players" && (
        <div>
          <div style={{ display: "flex", gap: 10, marginBottom: 20, flexWrap: "wrap" }}>
            <button onClick={() => { setShowAdd(a => !a); setShowInvite(false); }} style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 10, padding: "9px 18px", fontSize: 13, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>➕ Add Player</button>
            <button onClick={() => { setShowInvite(a => !a); setShowAdd(false); }} style={{ background: "var(--surface2)", color: "var(--silver-light)", border: "1px solid var(--border)", borderRadius: 10, padding: "9px 18px", fontSize: 13, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>✉️ Invite by Email</button>
          </div>

          {showAdd && (
            <div className="card" style={{ marginBottom: 20 }}>
              <div className="card-title">Add Player Manually</div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 12 }}>
                <div><label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>Name</label><input value={addName} onChange={e => setAddName(e.target.value)} placeholder="Player name" style={{ width: "100%", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px", color: "var(--text)", fontFamily: "inherit", fontSize: 13 }} /></div>
                <div><label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>School year</label><select value={addSchoolYear} onChange={e => setAddSchoolYear(e.target.value)} style={{ width: "100%", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px", color: "var(--text)", fontFamily: "inherit", fontSize: 13 }}><option value="">— pick one —</option>{[9, 10, 11, 12].map(g => <option key={g} value={g}>{g}th grade</option>)}<option value="13">Alumni</option></select></div>
                <div><label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>Email</label><input type="email" value={addEmail} onChange={e => setAddEmail(e.target.value)} placeholder="player@school.edu" style={{ width: "100%", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px", color: "var(--text)", fontFamily: "inherit", fontSize: 13 }} /></div>
                <div><label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>Temp Password</label><input type="password" value={addPass} onChange={e => setAddPass(e.target.value)} placeholder="••••••••" style={{ width: "100%", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px", color: "var(--text)", fontFamily: "inherit", fontSize: 13 }} /></div>
              </div>
              {addError && <div style={{ color: "var(--danger-text)", fontSize: 12, marginBottom: 10 }}>{addError}</div>}
              <button onClick={addPlayer} disabled={addSaving} style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "9px 20px", fontSize: 13, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>{addSaving ? "Adding…" : "Add Player"}</button>
            </div>
          )}

          {showInvite && (
            <div className="card" style={{ marginBottom: 20 }}>
              <div className="card-title">Invite by Email</div>
              <div style={{ display: "flex", gap: 10, alignItems: "flex-end" }}>
                <input type="email" value={inviteEmail || ""} onChange={e => setInviteEmail(e.target.value)} placeholder="player@school.edu" style={{ flex: 1, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 12px", color: "var(--text)", fontFamily: "inherit", fontSize: 13 }} />
                <button onClick={invitePlayer} disabled={inviteSending} style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "9px 18px", fontSize: 13, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>{inviteSending ? "Sending…" : "Send Invite"}</button>
              </div>
              {inviteMsg && <div style={{ marginTop: 10, fontSize: 13, color: inviteMsg.startsWith("✓") ? "var(--success-text)" : "var(--danger-text)" }}>{inviteMsg}</div>}
            </div>
          )}

          {/* ── Password Reset Requests ── */}
          {tempPw && <TempPasswordNotice name={tempPw.name} password={tempPw.password} email={tempPw.email} onClose={() => setTempPw(null)} />}
          {passwordResets.length > 0 && (
            <div style={{ background: "rgba(255,140,66,0.08)", border: "1px solid rgba(255,140,66,0.35)", borderRadius: 14, padding: "16px 20px", marginBottom: 20 }}>
              <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 18, color: "var(--tx-ff8c42)", letterSpacing: 1, marginBottom: 14 }}>
                🔑 Password Reset Requests ({passwordResets.length})
              </div>
              <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 12 }}>
                These people used "Forgot Password." Click Reset to get a one-time temporary password to give them. They'll be asked to set their own when they sign in. You can also reset anyone from their row below with 🔑.
              </div>
              {passwordResets.map(req => (
                <div key={req.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 14px", background: "var(--surface2)", borderRadius: 10, marginBottom: 8, border: "1px solid var(--border)", flexWrap: "wrap", gap: 8 }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 14, color: "var(--text)" }}>{req.name}</div>
                    <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 2 }}>
                      <span style={{ color: "var(--info-text)" }}>{req.email}</span>
                      <span> · {new Date(req.created_at).toLocaleDateString()} {new Date(req.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                    </div>
                    {!req.player_id && (() => {
                      // The email they typed isn't on any account. Likely
                      // matches (same name) go first.
                      const norm = (x: string) => x.trim().toLowerCase();
                      const first = norm(req.name).split(/\s+/)[0] ?? "";
                      const last = norm(req.name).split(/\s+/).slice(-1)[0] ?? "";
                      const score = (n: string) => norm(n) === norm(req.name) ? 0 : (norm(n).includes(last) && last.length > 1) ? 1 : (norm(n).startsWith(first) && first.length > 1) ? 2 : 3;
                      const options = [...resetPeople].sort((a, b) => score(a.name) - score(b.name) || a.name.localeCompare(b.name));
                      const likely = options.filter(o => score(o.name) < 3);
                      return (
                        <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 5 }}>
                          <span style={{ fontSize: 12, color: "var(--amber-text, #f0c96a)" }}>⚠ No account uses this email. Pick whose account it is:</span>
                          <select value={pickFor[req.id] ?? ""} onChange={e => setPickFor(prev => ({ ...prev, [req.id]: e.target.value }))}
                            style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "6px 8px", color: "var(--text)", fontFamily: "inherit", fontSize: 12, maxWidth: 320 }}>
                            <option value="">Choose an account…</option>
                            {likely.length > 0 && <optgroup label="Same name">{likely.map(o => <option key={o.id} value={o.id}>{o.name}{o.role ? ` (${o.role})` : ""}</option>)}</optgroup>}
                            <optgroup label="Everyone">{options.filter(o => score(o.name) === 3).map(o => <option key={o.id} value={o.id}>{o.name}{o.role ? ` (${o.role})` : ""}</option>)}</optgroup>
                          </select>
                        </div>
                      );
                    })()}
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      onClick={() => handlePasswordReset(req)}
                      disabled={resetting === req.id || (!req.player_id && !pickFor[req.id])}
                      title={!req.player_id && !pickFor[req.id] ? "Pick the account first" : undefined}
                      style={{ background: "rgba(255,140,66,0.15)", border: "1px solid rgba(255,140,66,0.4)", color: "var(--tx-ff8c42)", borderRadius: 8, padding: "7px 14px", fontSize: 12, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>
                      {resetting === req.id ? "Resetting…" : "🔑 Reset Password"}
                    </button>
                    <button
                      onClick={() => dismissResetRequest(req.id)}
                      style={{ background: "var(--surface)", border: "1px solid var(--border)", color: "var(--muted)", borderRadius: 8, padding: "7px 14px", fontSize: 12, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>
                      Dismiss
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Pending Approvals -- players only here; coach requests are
              listed (and approved) on the Coaches tab, so counting them
              here showed a number over an empty box. */}
          {pendingCoaches.length > 0 && (
            <button onClick={() => setActiveTab("coaches")} style={{ display: "block", width: "100%", textAlign: "left", background: "rgba(176,122,255,0.08)", border: "1px solid rgba(176,122,255,0.3)", color: "var(--tx-c9a8ff)", borderRadius: 12, padding: "10px 16px", marginBottom: 12, fontSize: 13, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>
              ⏳ {pendingCoaches.length} coach request{pendingCoaches.length === 1 ? "" : "s"} waiting — open the Coaches tab ›
            </button>
          )}
          {pendingPlayers.length > 0 && (
            <div style={{ background: "rgba(240,192,64,0.08)", border: "1px solid rgba(240,192,64,0.3)", borderRadius: 14, padding: "16px 20px", marginBottom: 20 }}>
              <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 18, color: "var(--title)", letterSpacing: 1, marginBottom: 14 }}>
                ⏳ Pending Approvals ({pendingPlayers.length})
              </div>
              {pendingPlayers.map(p => (
                <div key={p.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 14px", background: "var(--surface2)", borderRadius: 10, marginBottom: 8, border: "1px solid var(--border)", flexWrap: "wrap", gap: 8 }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 14, color: "var(--text)" }}>{p.name || "Unknown"}</div>
                    <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 2 }}>{p.email && <span style={{ color: "var(--info-text)" }}>{p.email}</span>}{p.grade_category && <span> · {p.grade_category}</span>}</div>
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button onClick={() => handleApprove(p.id, "player")} disabled={approving === p.id} style={{ background: "rgba(40,180,80,0.15)", border: "1px solid rgba(40,180,80,0.3)", color: "var(--success-text)", borderRadius: 8, padding: "7px 14px", fontSize: 12, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>✅ Approve</button>
                    <button onClick={() => handleReject(p.id, p.name)} disabled={approving === p.id} style={{ background: "rgba(255,107,107,0.1)", border: "1px solid rgba(255,107,107,0.3)", color: "var(--danger-text)", borderRadius: 8, padding: "7px 14px", fontSize: 12, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>✕ Reject</button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Bulk Reset Bar */}
          {selectedIds.size > 0 && (
            <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
              <button onClick={bulkResetScores} disabled={bulkResetting} style={{ background: "rgba(255,107,107,0.15)", border: "1px solid rgba(255,107,107,0.4)", color: "var(--danger-text)", borderRadius: 8, padding: "6px 14px", fontSize: 12, fontWeight: 700, fontFamily: "inherit", cursor: "pointer" }}>
                {bulkResetting ? "Resetting…" : `🗑 Reset ${selectedIds.size} player${selectedIds.size > 1 ? "s" : ""}`}
              </button>
              <button onClick={() => setSelectedIds(new Set())} style={{ background: "var(--surface)", color: "var(--muted)", border: "1px solid var(--border)", borderRadius: 8, padding: "6px 12px", fontSize: 12, fontFamily: "inherit", cursor: "pointer" }}>Clear</button>
            </div>
          )}

          {/* Active / Inactive tabs */}
          <div style={{ display: "flex", gap: 8, marginBottom: 16, borderBottom: "1px solid var(--border)", paddingBottom: 12 }}>
            <button onClick={() => setInactiveTab(false)} style={{ background: !inactiveTab ? "var(--royal)" : "var(--surface2)", color: !inactiveTab ? "#fff" : "var(--muted)", border: "none", borderRadius: 8, padding: "7px 16px", fontSize: 13, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>Active</button>
            <button onClick={() => setInactiveTab(true)} style={{ background: inactiveTab ? "var(--royal)" : "var(--surface2)", color: inactiveTab ? "#fff" : "var(--muted)", border: "none", borderRadius: 8, padding: "7px 16px", fontSize: 13, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>{`Not seen ${inactiveDays}+ days`}</button>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {playersWithStatus.filter(p => inactiveTab ? p.isInactive : !p.isInactive).map(p => (
              <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 14px", background: "var(--surface2)", borderRadius: 12, border: "1px solid var(--border)", flexWrap: "wrap" }}>
                <input type="checkbox" checked={selectedIds.has(p.id)} onChange={e => { const next = new Set(selectedIds); e.target.checked ? next.add(p.id) : next.delete(p.id); setSelectedIds(next); }} style={{ width: 16, height: 16, cursor: "pointer", flexShrink: 0 }} />
                <div style={{ width: 36, height: 36, borderRadius: "50%", overflow: "hidden", background: "rgba(26,63,168,0.3)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                  {p.avatar_url ? <img src={p.avatar_url} style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : <span style={{ fontSize: 12, fontWeight: 700, color: "var(--gold-text)" }}>{p.name.split(" ").map((n: string) => n[0]).join("").slice(0,2).toUpperCase()}</span>}
                </div>
                <div style={{ flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span style={{ fontWeight: 600, fontSize: 14, color: "var(--info-text)", textDecoration: "underline dotted", cursor: "pointer" }} onClick={() => setViewingPlayer({ id: p.id, name: p.name })}>{p.name}</span>
                    <span title={p.pushSubscribed ? "Notifications on" : "Notifications not enabled"} style={{ fontSize: 12 }}>{p.pushSubscribed ? "🔔" : "🔕"}</span>
                  </div>
                  <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 2 }}>{p.grade_category}
                    {(swingOf[p.id] ?? []).length > 0 && (
                      <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, padding: "1px 6px", borderRadius: 5, background: "rgba(240,192,64,0.15)", color: "var(--gold-text)" }}>
                        Swing: {(swingOf[p.id] ?? []).map(id => rosters.find(r => r.id === id)?.name).filter(Boolean).join(", ")}
                      </span>
                    )}
                    {p.daysSinceSeen != null && ` · seen ${p.daysSinceSeen === 0 ? "today" : p.daysSinceSeen === 1 ? "yesterday" : `${p.daysSinceSeen}d ago`}`}
                    {p.daysInactive ? ` · last workout ${p.daysInactive}d ago` : ""}</div>
                </div>
                <div style={{ display: "flex", gap: 5, flexWrap: "wrap", justifyContent: "flex-end" }}>
                  <button onClick={() => openEditPlayer(p)} style={{ background: "rgba(26,63,168,0.15)", border: "1px solid rgba(26,63,168,0.3)", color: "var(--info-text)", borderRadius: 8, padding: "5px 10px", fontSize: 11, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>✏️ Edit</button>
                  <button onClick={() => openEditScores(p.id)} style={{ background: "rgba(147,92,255,0.1)", border: "1px solid rgba(147,92,255,0.3)", color: "var(--tx-b07aff)", borderRadius: 8, padding: "5px 10px", fontSize: 11, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>📊 Scores</button>
                  {/* Beside Scores rather than inside Edit: both are things
                      you look up, not things you change. */}
                  <button onClick={() => resetFromRow(p.id, p.name)} disabled={resetting === p.id} title="Reset password"
                    style={{ background: "rgba(255,140,66,0.1)", border: "1px solid rgba(255,140,66,0.32)", color: "var(--tx-ff8c42)", borderRadius: 8, padding: "5px 10px", fontSize: 11, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>
                    {resetting === p.id ? "…" : "🔑 Password"}
                  </button>
                  <button onClick={() => setAttendanceFor({ id: p.id, name: p.name })} style={{ background: "rgba(94,207,214,0.1)", border: "1px solid rgba(94,207,214,0.32)", color: "var(--tx-5ecfd6)", borderRadius: 8, padding: "5px 10px", fontSize: 11, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>🗓 Attendance</button>
                  {inactiveTab ? (
                    <button onClick={() => reactivatePlayer(p.id)} style={{ background: "rgba(40,180,80,0.15)", border: "1px solid rgba(40,180,80,0.3)", color: "var(--success-text)", borderRadius: 8, padding: "5px 10px", fontSize: 11, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>↩️ Restore</button>
                  ) : (
                    <button onClick={() => removePlayer(p.id, p.name)} disabled={removing === p.id} style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.16)", color: "var(--muted)", borderRadius: 8, padding: "5px 10px", fontSize: 11, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>🚫 Remove</button>
                  )}
                  <button onClick={() => resetPerks(p.id, p.name)} style={{ background: "rgba(240,192,64,0.1)", border: "1px solid rgba(240,192,64,0.3)", color: "var(--gold-text)", borderRadius: 8, padding: "5px 10px", fontSize: 11, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>🔄 Perks</button>
                  <button onClick={() => deletePlayer(p.id, p.name)} disabled={removing === p.id} style={{ background: "rgba(255,60,60,0.1)", border: "1px solid rgba(255,60,60,0.3)", color: "var(--tx-ff3c3c)", borderRadius: 8, padding: "5px 10px", fontSize: 11, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>🗑 Delete</button>
                </div>
              </div>
            ))}
            {playersWithStatus.filter(p => inactiveTab ? p.isInactive : !p.isInactive).length === 0 && (
              <div style={{ fontSize: 13, color: "var(--muted)", padding: "20px 0" }}>{inactiveTab ? "No inactive players." : "No active players."}</div>
            )}
          </div>
        </div>
      )}

      {/* ══ COACHES TAB ══ */}
      {activeTab === "coaches" && (
        <div>
          <div style={{ display: "flex", gap: 10, marginBottom: 16, flexWrap: "wrap" }}>
            <button onClick={() => { setShowAddCoach(a => !a); setShowInviteCoach(false); }} style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 10, padding: "9px 18px", fontSize: 13, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>➕ Add Coach</button>
            <button onClick={() => { setShowInviteCoach(a => !a); setShowAddCoach(false); }} style={{ background: "var(--surface2)", color: "var(--silver-light)", border: "1px solid var(--border)", borderRadius: 10, padding: "9px 18px", fontSize: 13, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>✉️ Invite by Email</button>
          </div>
          {showAddCoach && (
            <div className="card" style={{ marginBottom: 16 }}>
              <div className="card-title">Add Coach Manually</div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12, marginBottom: 12 }}>
                <div><label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>Name</label><input value={addCoachName} onChange={e => setAddCoachName(e.target.value)} placeholder="Coach name" style={{ width: "100%", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px", color: "var(--text)", fontFamily: "inherit", fontSize: 13 }} /></div>
                <div><label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>Email</label><input type="email" value={addCoachEmail} onChange={e => setAddCoachEmail(e.target.value)} placeholder="coach@school.edu" style={{ width: "100%", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px", color: "var(--text)", fontFamily: "inherit", fontSize: 13 }} /></div>
                <div><label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>Temp Password</label><input type="password" value={addCoachPass} onChange={e => setAddCoachPass(e.target.value)} placeholder="••••••••" style={{ width: "100%", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px", color: "var(--text)", fontFamily: "inherit", fontSize: 13 }} /></div>
              </div>
              <button onClick={addCoach} disabled={addCoachSaving} style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "9px 20px", fontSize: 13, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>{addCoachSaving ? "Adding…" : "Add Coach"}</button>
            </div>
          )}
          {showInviteCoach && (
            <div className="card" style={{ marginBottom: 16 }}>
              <div className="card-title">Invite Coach by Email</div>
              <div style={{ display: "flex", gap: 10, alignItems: "flex-end" }}>
                <input type="email" value={inviteCoachEmail} onChange={e => setInviteCoachEmail(e.target.value)} placeholder="coach@school.edu" style={{ flex: 1, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 12px", color: "var(--text)", fontFamily: "inherit", fontSize: 13 }} />
                <button onClick={async () => { await supabase.auth.resetPasswordForEmail(inviteCoachEmail); setInviteCoachEmail(""); setShowInviteCoach(false); alert("Invite sent!"); }} style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "9px 18px", fontSize: 13, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>Send Invite</button>
              </div>
            </div>
          )}
          {pendingCoaches.length > 0 && (
            <div style={{ background: "rgba(147,92,255,0.08)", border: "1px solid rgba(147,92,255,0.3)", borderRadius: 14, padding: "16px 20px", marginBottom: 16 }}>
              <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 18, color: "var(--tx-b07aff)", letterSpacing: 1, marginBottom: 14 }}>🏀 Pending Coach Approvals ({pendingCoaches.length})</div>
              {pendingCoaches.map(c => (
                <div key={c.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 14px", background: "var(--surface2)", borderRadius: 10, marginBottom: 8, border: "1px solid var(--border)", flexWrap: "wrap", gap: 8 }}>
                  <div><div style={{ fontWeight: 600, fontSize: 14 }}>{c.name}</div><div style={{ fontSize: 11, color: "var(--muted)" }}>{c.email}</div></div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button onClick={() => handleApproveCoach(c.id)} disabled={approvingCoach === c.id} style={{ background: "rgba(40,180,80,0.15)", border: "1px solid rgba(40,180,80,0.3)", color: "var(--success-text)", borderRadius: 8, padding: "7px 14px", fontSize: 12, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>{approvingCoach === c.id ? "Approving…" : "✅ Approve"}</button>
                    <button onClick={() => handleRejectCoach(c.id)} style={{ background: "rgba(255,107,107,0.1)", border: "1px solid rgba(255,107,107,0.3)", color: "var(--danger-text)", borderRadius: 8, padding: "7px 14px", fontSize: 12, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>✕ Reject</button>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {coaches.map(c => (
              <div key={c.id} style={{ marginBottom: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 14px", background: "var(--surface2)", borderRadius: 12, border: "1px solid var(--border)" }}>
                  <div style={{ width: 36, height: 36, borderRadius: "50%", overflow: "hidden", background: "rgba(26,63,168,0.3)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                    {c.avatar_url ? <img src={c.avatar_url} style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : <span style={{ fontSize: 12, fontWeight: 700, color: "var(--gold-text)" }}>{c.name.split(" ").map((n: string) => n[0]).join("").slice(0,2).toUpperCase()}</span>}
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 600, fontSize: 14, color: "var(--text)" }}>{c.name}</div>
                    <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 2 }}>{c.email} · <span style={{ color: c.role === "admin" ? "var(--gold-text)" : "var(--info-text)" }}>{c.role}</span></div>
                  </div>
                  <div style={{ display: "flex", gap: 5, flexWrap: "wrap", justifyContent: "flex-end" }}>
                    <button onClick={() => resetFromRow(c.id, c.name)} disabled={resetting === c.id} title="Reset password (head coaches)"
                      style={{ background: "rgba(255,140,66,0.1)", border: "1px solid rgba(255,140,66,0.32)", color: "var(--tx-ff8c42)", borderRadius: 8, padding: "5px 10px", fontSize: 11, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>
                      {resetting === c.id ? "…" : "🔑 Password"}
                    </button>
                    <button onClick={() => setEditCoach({ id: c.id, name: c.name, role: c.role, nickname: c.nickname ?? "", orig_nickname: c.nickname ?? "" })} style={{ background: "rgba(26,63,168,0.15)", border: "1px solid rgba(26,63,168,0.3)", color: "var(--info-text)", borderRadius: 8, padding: "5px 10px", fontSize: 11, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>✏️ Edit</button>
                    <button onClick={() => removeCoach(c.id, c.name)} disabled={removingCoach === c.id} style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.16)", color: "var(--muted)", borderRadius: 8, padding: "5px 10px", fontSize: 11, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>🚫 Remove</button>
                    <button onClick={() => deleteCoach(c.id, c.name)} disabled={removingCoach === c.id} style={{ background: "rgba(255,60,60,0.1)", border: "1px solid rgba(255,60,60,0.3)", color: "var(--tx-ff3c3c)", borderRadius: 8, padding: "5px 10px", fontSize: 11, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>🗑 Delete</button>
                  </div>
                </div>
                {editCoach?.id === c.id && (
                  <div style={{ marginTop: 10, padding: "12px 14px", background: "var(--surface)", borderRadius: 10, border: "1px solid var(--border)" }}>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 10 }}>
                      <div><label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>Name</label><input value={editCoach?.name ?? ""} onChange={e => setEditCoach(prev => prev ? { ...prev, name: e.target.value } : null)} style={{ width: "100%", background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px", color: "var(--text)", fontFamily: "inherit", fontSize: 13 }} /></div>
                      <div><label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>Role</label><select value={editCoach?.role ?? "coach"} onChange={e => setEditCoach(prev => prev ? { ...prev, role: e.target.value } : null)} style={{ width: "100%", background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px", color: "var(--text)", fontFamily: "inherit", fontSize: 13 }}><option value="coach">Coach</option><option value="admin">Admin</option></select></div>
                    </div>
                    <NicknameField fullName={editCoach?.name ?? ""} value={editCoach?.nickname ?? ""} onChange={v => setEditCoach(prev => prev ? { ...prev, nickname: v } : null)} />
                    <div style={{ display: "flex", gap: 8 }}>
                      <button onClick={saveCoachEdit} disabled={editCoachSaving} style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "7px 16px", fontSize: 12, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>{editCoachSaving ? "Saving…" : "Save"}</button>
                      <button onClick={() => setEditCoach(null)} style={{ background: "var(--surface)", color: "var(--muted)", border: "1px solid var(--border)", borderRadius: 8, padding: "7px 16px", fontSize: 12, fontFamily: "inherit", cursor: "pointer" }}>Cancel</button>
                    </div>
                  </div>
                )}
              </div>
            ))}
            {coaches.length === 0 && <div style={{ fontSize: 13, color: "var(--muted)", padding: "20px 0" }}>No coaches yet.</div>}
          </div>
        </div>
      )}

      {/* ══ ROSTERS TAB ══ */}
      {activeTab === "teams" && <TeamDesigner />}

      {activeTab === "rosters" && (
        <RosterManager onChanged={() => getRosters().then(setRosters)} />
      )}

      {/* Edit Player Modal */}
      {attendanceFor && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={() => setAttendanceFor(null)}>
          <div style={{ background: "var(--surface)", borderRadius: 16, width: "min(520px, 96vw)", maxHeight: "90vh", overflowY: "auto", padding: 24 }} onClick={e => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
              <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 20, color: "var(--title)" }}>{attendanceFor.name}</div>
              <button onClick={() => setAttendanceFor(null)} style={{ background: "none", border: "none", color: "var(--muted)", fontSize: 18, cursor: "pointer", padding: 4, lineHeight: 1 }}>✕</button>
            </div>
            <PlayerAttendanceRecord playerId={attendanceFor.id} />
          </div>
        </div>
      )}

      {editPlayer && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={() => setEditPlayer(null)}>
          <div style={{ background: "var(--surface)", borderRadius: 16, width: "min(480px, 96vw)", maxHeight: "90vh", overflowY: "auto", padding: 24 }} onClick={e => e.stopPropagation()}>
            <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 20, color: "var(--title)", marginBottom: 16 }}>✏️ Edit Player</div>
            <div style={{ marginBottom: 12 }}><label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>Name</label><input value={editPlayer.name} onChange={e => setEditPlayer({ ...editPlayer, name: e.target.value })} style={{ width: "100%", background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 12px", color: "var(--text)", fontFamily: "inherit", fontSize: 14, boxSizing: "border-box" as const }} /></div>
            <NicknameField
              fullName={editPlayer.name}
              value={editPlayer.nickname}
              onChange={v => setEditPlayer({ ...editPlayer, nickname: v })}
              lock={{ value: editPlayer.nickname_locked, onChange: v => setEditPlayer({ ...editPlayer, nickname_locked: v }) }}
            />
            <div style={{ marginBottom: 16 }}>
              <label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>School year</label>
              <select
                value={gradeFromGradYear(editPlayer.graduation_year) ?? ""}
                onChange={e => setEditPlayer({ ...editPlayer, graduation_year: e.target.value ? gradYearFromGrade(parseInt(e.target.value, 10)) : null })}
                style={{ width: "100%", background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 12px", color: "var(--text)", fontFamily: "inherit", fontSize: 14 }}
              >
                <option value="">— not set —</option>
                {[9, 10, 11, 12].map(g => <option key={g} value={g}>{g}th grade</option>)}
                <option value="13">Alumni</option>
              </select>
              {/* Stored as a graduation year, so it moves up when a new
                  season starts instead of needing a bulk update. */}
              <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 4 }}>
                {editPlayer.graduation_year
                  ? `Class of ${editPlayer.graduation_year} — moves up automatically when a new season starts. Sets their leaderboard group too.`
                  : "Needed to move them up each season, and for the Team Designer's grade colours and senior filter."}
              </div>
            </div>
{/* Only while no school year is set. Once one is, the group is
                derived from it on save and at every season start, so a
                hand-picked group here was silently overwritten. */}
            {!editPlayer.graduation_year && (
            <div style={{ marginBottom: 16 }}><label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>Leaderboard group <span style={{ color: "var(--tx-ff8c42)" }}>(set a school year instead)</span></label><select value={editPlayer.grade_category} onChange={e => setEditPlayer({ ...editPlayer, grade_category: e.target.value })} style={{ width: "100%", background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 12px", color: "var(--text)", fontFamily: "inherit", fontSize: 14 }}>{GRADE_CATEGORIES.map(g => <option key={g} value={g}>{g}</option>)}</select></div>
            )}
            <div style={{ marginBottom: 12 }}><label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>Roster</label><select value={editPlayer.home_roster_id ?? ""} onChange={e => setEditPlayer({ ...editPlayer, home_roster_id: e.target.value || null })} style={{ width: "100%", background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 12px", color: "var(--text)", fontFamily: "inherit", fontSize: 14 }}><option value="">— No roster —</option>{rosters.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></div>

            {/* Only once they're on a roster -- a player who doesn't make
                the team has no number to assign. Clearing the roster above
                clears the number on save. */}
            {editPlayer.home_roster_id && (
              <div style={{ marginBottom: 16 }}>
                <label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>Jersey number</label>
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={99}
                  value={editPlayer.jersey ?? ""}
                  onChange={e => {
                    const raw = e.target.value;
                    setEditPlayer({ ...editPlayer, jersey: raw === "" ? null : Math.max(0, Math.min(99, Number(raw))) });
                  }}
                  placeholder="—"
                  style={{ width: "100%", background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 12px", color: "var(--text)", fontFamily: "inherit", fontSize: 14, boxSizing: "border-box" as const }}
                />
                {jerseyClash && (
                  <div style={{ fontSize: 11, color: "var(--tx-c9a227)", marginTop: 4 }}>{jerseyClash}</div>
                )}
              </div>
            )}
            {editError && <div style={{ color: "var(--danger-text)", fontSize: 12, marginBottom: 10 }}>{editError}</div>}
            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={savePlayerEdit} disabled={editSaving} style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "9px 20px", fontSize: 13, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" }}>{editSaving ? "Saving…" : "Save"}</button>
              <button onClick={() => setEditPlayer(null)} style={{ background: "var(--surface)", color: "var(--muted)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 20px", fontSize: 13, fontFamily: "inherit", cursor: "pointer" }}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Scores Modal */}
      {editScoresFor && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", zIndex: 1000, display: "flex", alignItems: "flex-start", justifyContent: "center", overflowY: "auto", padding: "20px 0" }} onClick={() => setEditScoresFor(null)}>
          <div style={{ background: "var(--surface)", borderRadius: 16, width: "min(600px, 96vw)", padding: 24 }} onClick={e => e.stopPropagation()}>
            <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 20, color: "var(--title)", marginBottom: 4 }}>📊 Edit Scores</div>
            <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 16 }}>Edit any score and click Save. Competitive drills auto-rerank after saving.</div>
            {scoreToast && (
              <div style={{ padding: "8px 14px", background: scoreToast.startsWith("Error") ? "rgba(255,107,107,0.15)" : "rgba(40,180,80,0.15)", border: `1px solid ${scoreToast.startsWith("Error") ? "rgba(255,107,107,0.3)" : "rgba(40,180,80,0.3)"}`, borderRadius: 8, fontSize: 13, color: scoreToast.startsWith("Error") ? "var(--danger-text)" : "var(--success-text)", fontWeight: 600, marginBottom: 14 }}>
                {scoreToast}
              </div>
            )}
            {playerScores.length === 0 && <div style={{ color: "var(--muted)", fontSize: 13, padding: "20px 0" }}>No scores to edit.</div>}
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {playerScores.map(sc => (
                <div key={sc.id} style={{ padding: "12px 14px", background: "var(--surface2)", borderRadius: 10, border: "1px solid var(--border)" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>{sc.workout_title}</div>
                    <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 8px", borderRadius: 6, background: sc.scoring_type === "competitive" ? "rgba(240,192,64,0.15)" : sc.scoring_type === "flat" ? "rgba(40,180,80,0.15)" : "rgba(26,63,168,0.2)", color: sc.scoring_type === "competitive" ? "var(--gold-text)" : sc.scoring_type === "flat" ? "var(--success-text)" : "var(--info-text)" }}>{getScoringLabel(sc)}</span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <div style={{ flex: 1 }}>
                      <label style={{ fontSize: 11, color: "var(--muted)", display: "block", marginBottom: 4 }}>{sc.scoring_type === "self_reported" || sc.scoring_type === "flat" ? "Points" : "Score"}</label>
                      <input type="number" inputMode="numeric" value={scoreDrafts[sc.id]?.text ?? String(getScoreValue(sc))} onChange={e => editScoreText(sc, e.target.value)} style={{ width: "100%", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px", color: "var(--text)", fontFamily: "inherit", fontSize: 15, fontWeight: 600, textAlign: "center" }} />
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingTop: 20 }}>
                      <button onClick={() => saveScore(sc)} disabled={scoreSaving === sc.id} style={{ background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "7px 16px", fontSize: 12, fontWeight: 700, fontFamily: "inherit", cursor: "pointer", whiteSpace: "nowrap" }}>{scoreSaving === sc.id ? "Saving…" : "💾 Save"}</button>
                      <button onClick={() => deleteScore(sc.id)} style={{ background: "rgba(255,60,60,0.1)", border: "1px solid rgba(255,60,60,0.3)", color: "var(--tx-ff3c3c)", borderRadius: 8, padding: "7px 16px", fontSize: 12, fontWeight: 600, fontFamily: "inherit", cursor: "pointer", whiteSpace: "nowrap" }}>🗑 Delete</button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div style={{ marginTop: 24 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
                <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 18, color: "var(--tx-ff8c42)", letterSpacing: 1 }}>⭐ Bonuses</div>
                <div style={{ fontSize: 11, color: "var(--muted)" }}>{playerBonuses.length} row{playerBonuses.length !== 1 ? "s" : ""} · {playerBonuses.reduce((s, b) => s + (b.points ?? 0), 0)} pts total</div>
              </div>
              {playerBonuses.length === 0 ? (
                <div style={{ fontSize: 13, color: "var(--muted)", padding: "12px 0" }}>No bonuses on record.</div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {playerBonuses.map(b => {
                    const label = b.reason?.startsWith("personal_best") ? `🏅 Beat PB${b.reason.includes(":") ? ` — ${b.reason.split(":")[1]}` : ""}` : b.reason === "daily_completion" ? "✅ Daily Completion" : b.reason === "challenge_win" ? "⚔️ Challenge Win" : b.reason === "streak" ? "🔥 Streak Milestone" : b.reason === "team_win" ? "🏆 Team Win" : "⭐ Bonus";
                    return (
                      <div key={b.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", background: "var(--surface2)", borderRadius: 8, border: "1px solid var(--border)" }}>
                        <div style={{ flex: 1 }}>
                          <div style={{ fontSize: 13, color: "var(--text)", fontWeight: 500 }}>{label}</div>
                          <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 2 }}>{new Date(b.awarded_at).toLocaleDateString()}</div>
                        </div>
                        <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 20, color: "var(--tx-ff8c42)", flexShrink: 0 }}>+{b.points}</div>
                        <button onClick={() => deleteBonus(b.id)} disabled={bonusDeleting === b.id} style={{ background: "rgba(255,60,60,0.1)", border: "1px solid rgba(255,60,60,0.3)", color: "var(--tx-ff3c3c)", borderRadius: 8, padding: "5px 10px", fontSize: 11, fontWeight: 600, fontFamily: "inherit", cursor: "pointer", flexShrink: 0 }}>{bonusDeleting === b.id ? "…" : "🗑 Delete"}</button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            <button onClick={() => setEditScoresFor(null)} style={{ marginTop: 16, background: "var(--surface)", color: "var(--muted)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 20px", fontSize: 13, fontFamily: "inherit", cursor: "pointer" }}>Close</button>
          </div>
        </div>
      )}

      {viewingPlayer && <PlayerProgressModal playerId={viewingPlayer.id} playerName={viewingPlayer.name} workouts={workouts} allScores={allScores} onClose={() => setViewingPlayer(null)} />}
    </div>
  );
}
