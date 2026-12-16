// src/pages/LoginPage.tsx
import { useEffect, useState } from "react";
import { signIn, signUp, GRADE_CATEGORIES, GradeCategory } from "../lib/supabase";
import { gradYearFromGrade, gradeCategoryFromGradYear, loadAcademicYear } from "../lib/teamDesigner";
import { supabase } from "../lib/supabase";
import { isNoConnection, tryOfflineSignIn } from "../lib/offlineSignIn";

type Mode = "signin" | "signup" | "forgot";
type Role = "player" | "coach";

export default function LoginPage() {
  const [mode, setMode]           = useState<Mode>("signin");
  const [submitted, setSubmitted] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [role, setRole]           = useState<Role>("player");
  const [email, setEmail]         = useState("");
  const [password, setPassword]   = useState("");
  const [name, setName]           = useState("");
  // The year they're in, stored as a graduation year so it moves up with
  // the season. The leaderboard group is derived from it.
  const [schoolYear, setSchoolYear] = useState<string>("");
  const [error, setError]         = useState("");
  const [loading, setLoading]     = useState(false);
  const [resetSent, setResetSent] = useState(false);
  // Team code: picks the program a new account asks to join. An invite
  // link (?join=CODE) fills it in and opens Create Account.
  const [joinCode, setJoinCode] = useState<string>(() => {
    try { return (new URLSearchParams(window.location.search).get("join") ?? "").trim().toUpperCase().slice(0, 6); }
    catch { return ""; }
  });
  const [team, setTeam] = useState<{ program: string; school: string } | null>(null);
  const [teamChecked, setTeamChecked] = useState(false);

  useEffect(() => { if (joinCode) setMode("signup"); }, []);

  useEffect(() => {
    setTeam(null); setTeamChecked(false);
    if (joinCode.length !== 6) return;
    let cancelled = false;
    supabase.rpc("check_join_code", { code: joinCode }).then(({ data }) => {
      if (cancelled) return;
      setTeam((data as any) ?? null);
      setTeamChecked(true);
    });
    return () => { cancelled = true; };
  }, [joinCode]);

  async function handleSubmit() {
    setError("");
    if (!email.trim())    { setError("Please enter your email."); return; }
    if (mode !== "forgot" && !password.trim()) { setError("Please enter your password."); return; }
    if (mode === "signup" && !name.trim()) { setError("Please enter your name."); return; }
    if (mode === "signup" && !team) { setError("Enter your team code — your coach can give it to you."); return; }
    if (mode === "signup" && role === "player" && !schoolYear) { setError("Please pick your school year."); return; }
    // New passwords need 8+ (Supabase enforces the same). Signing in has no
    // length check, so older 6-7 character passwords keep working.
    if (mode === "signup" && password.length < 8) { setError("Password must be at least 8 characters."); return; }
    setLoading(true);
    try {
      if (mode === "signin") {
        await signIn(email, password);
      } else if (mode === "forgot") {
        if (!name.trim()) { setError("Please enter your name."); setLoading(false); return; }
        // The database matches the request to an account by email
        // (migration 151) -- the form can't read profiles while logged out,
        // and doesn't need to.
        await supabase.from("password_reset_requests").insert({
          name: name.trim(),
          email: email.trim(),
          status: "pending",
        });
        try {
          // A fixed message the server sends to coaches itself.
          await supabase.functions.invoke("send-push", { body: { notifyStaff: "reset_request", name: name.trim() } });
        } catch (e) { console.error("Push notification failed to send:", e); }
        setResetSent(true);
        return;
      } else {
        let gradYear: number | null = null;
        if (role === "player") {
          await loadAcademicYear();
          gradYear = gradYearFromGrade(parseInt(schoolYear, 10));
        }
        await signUp(email, password, {
          name,
          role,
          grade_category: role === "player" ? (gradeCategoryFromGradYear(gradYear) ?? GRADE_CATEGORIES[0]) as GradeCategory : undefined,
          graduation_year: gradYear,
        }, true, joinCode);
        try {
          // A fixed message the server sends to coaches itself.
          await supabase.functions.invoke("send-push", { body: { notifyStaff: "new_signup", name: name.trim(), role, joinCode } });
        } catch (e) { console.error("Push notification failed to send:", e); }
        setSubmitted(true);
        return;
      }
    } catch (e: any) {
      // No connection: the last account signed in on this device can still get in.
      if (mode === "signin" && isNoConnection(e)) {
        const r = await tryOfflineSignIn(email, password);
        if (r === "ok") return;
        setError(r === "wrong-password"
          ? "No connection, and that password doesn't match the one last used on this device."
          : "No connection. Without wifi or data, only the last account signed in on this device can sign in. Connect once to sign in to a different account.");
        return;
      }
      setError(e.message ?? "Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  // ── Pending approval screen ──
  if (submitted) {
    return (
      <div className="login-screen">
        <div className="login-box" style={{ textAlign: "center" }}>
          <div style={{ fontSize: 48, marginBottom: 16 }}>⏳</div>
          <div className="app-logo" style={{ fontSize: 24 }}>Account Submitted!</div>
          <div style={{ fontSize: 14, color: "var(--muted)", marginTop: 12, lineHeight: 1.7 }}>
            Your {role} account request has been sent to{team ? ` ${team.school} · ${team.program}` : " your team"}.
            {" A coach will review and approve your account."}
            <br/><br/>You'll be able to sign in once approved.
          </div>
          <button onClick={() => { setSubmitted(false); setMode("signin"); }}
            style={{ marginTop: 20, background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "10px 24px", fontSize: 14, fontFamily: "inherit", cursor: "pointer", fontWeight: 600 }}>
            Back to Sign In
          </button>
        </div>
      </div>
    );
  }

  // ── Reset email sent screen ──
  if (resetSent) {
    return (
      <div className="login-screen">
        <div className="login-box" style={{ textAlign: "center" }}>
          <div style={{ fontSize: 48, marginBottom: 16 }}>✅</div>
          <div className="app-logo" style={{ fontSize: 24 }}>Request Sent!</div>
          <div style={{ fontSize: 14, color: "var(--muted)", marginTop: 12, lineHeight: 1.7 }}>
            Your request has been sent to an admin.
            <br/><br/>Once they reset it, your coach will give you a temporary password. Sign in with it and you'll be prompted to create your own.
          </div>
          <button onClick={() => { setResetSent(false); setMode("signin"); setEmail(""); }}
            style={{ marginTop: 20, background: "var(--royal)", color: "#fff", border: "none", borderRadius: 8, padding: "10px 24px", fontSize: 14, fontFamily: "inherit", cursor: "pointer", fontWeight: 600 }}>
            Back to Sign In
          </button>
        </div>
      </div>
    );
  }

  // ── Forgot password screen ──
  if (mode === "forgot") {
    return (
      <div className="login-screen">
        <div className="login-box">
          <div style={{ textAlign: "center", marginBottom: 16 }}>
            <img src="/logo.png" alt="Attleboro Blue Bombardiers" style={{ height: 90, objectFit: "contain" }} />
          </div>
          <div className="app-logo" style={{ fontSize: 28 }}>Winning <span>Wall</span></div>
          <div className="logo-sub">Forgot your password?</div>

          <div style={{ fontSize: 13, color: "var(--muted)", marginBottom: 20, lineHeight: 1.6 }}>
            Enter your name and email and an admin will reset your password to a temporary one you can use to sign in.
          </div>

          <div className="form-group">
            <label>Your Name</label>
            <input
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="e.g. Marcus Johnson"
              onKeyDown={e => e.key === "Enter" && handleSubmit()}
            />
          </div>

          <div className="form-group">
            <label>Email</label>
            <input
              type="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder="you@example.com"
              onKeyDown={e => e.key === "Enter" && handleSubmit()}
            />
          </div>

          {error && <div className="error-msg">{error}</div>}

          <button className="btn-primary" onClick={handleSubmit} disabled={loading} style={{ width: "100%" }}>
            {loading ? "Sending…" : "Send Request to Admin"}
          </button>

          <button onClick={() => { setMode("signin"); setError(""); }}
            style={{ width: "100%", marginTop: 10, background: "transparent", border: "none", color: "var(--muted)", fontSize: 13, cursor: "pointer", fontFamily: "inherit", padding: "6px" }}>
            ← Back to Sign In
          </button>
        </div>
      </div>
    );
  }

  // ── Main sign in / sign up screen ──
  return (
    <div className="login-screen">
      <div className="login-box">
        <div style={{ textAlign: "center", marginBottom: 16 }}>
          <img src="/logo.png" alt="Attleboro Blue Bombardiers" style={{ height: 90, objectFit: "contain" }} />
        </div>
        <div className="app-logo" style={{ fontSize: 28 }}>Winning <span>Wall</span></div>
        <div className="logo-sub">Attleboro Blue Bombardiers · Offseason Training</div>

        {/* Player / Coach tabs */}
        <div className="role-tabs">
          <div className={`role-tab ${role === "player" ? "active" : ""}`} onClick={() => setRole("player")}>Player</div>
          <div className={`role-tab ${role === "coach" ? "active" : ""}`} onClick={() => setRole("coach")}>Coach</div>
        </div>

        {/* Sign In / Create Account toggle */}
        <div style={{ display: "flex", gap: 8, marginBottom: 20 }}>
          <button onClick={() => setMode("signin")} style={{
            flex: 1, padding: "8px", borderRadius: 8, border: "1px solid var(--border)",
            background: mode === "signin" ? "var(--royal)" : "var(--surface2)",
            color: mode === "signin" ? "#fff" : "var(--muted)",
            fontFamily: "inherit", fontSize: 13, fontWeight: 500, cursor: "pointer",
          }}>Sign In</button>
          <button onClick={() => setMode("signup")} style={{
            flex: 1, padding: "8px", borderRadius: 8, border: "1px solid var(--border)",
            background: mode === "signup" ? "var(--royal)" : "var(--surface2)",
            color: mode === "signup" ? "#fff" : "var(--muted)",
            fontFamily: "inherit", fontSize: 13, fontWeight: 500, cursor: "pointer",
          }}>Create Account</button>
        </div>

        {/* Sign up extra fields */}
        {mode === "signup" && (
          <>
            <div className="form-group">
              <label>Team code</label>
              <input value={joinCode} maxLength={6} autoCapitalize="characters" autoComplete="off"
                onChange={e => setJoinCode(e.target.value.replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, 6))}
                placeholder="6 letters/numbers from your coach"
                style={{ letterSpacing: 3, fontWeight: 600 }} />
              {team && (
                <div style={{ marginTop: 6, fontSize: 13, color: "var(--success-text)" }}>
                  Joining: {team.school} · {team.program}
                </div>
              )}
              {teamChecked && !team && (
                <div style={{ marginTop: 6, fontSize: 13, color: "var(--danger-text-2)" }}>
                  That code doesn't match a team. Check it with your coach.
                </div>
              )}
            </div>
            <div className="form-group">
              <label>Full Name</label>
              <input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Marcus Johnson" />
            </div>
            {role === "player" && (
              <div className="form-group">
                <label>School year</label>
                <select value={schoolYear} onChange={e => setSchoolYear(e.target.value)}>
                  <option value="">— pick one —</option>
                  {[9, 10, 11, 12].map(g => <option key={g} value={g}>{g}th grade</option>)}
                  <option value="13">Graduated (alumni)</option>
                </select>
              </div>
            )}
          </>
        )}

        <div className="form-group">
          <label>Email</label>
          <input
            type="email" value={email} onChange={e => setEmail(e.target.value)}
            placeholder="you@example.com" onKeyDown={e => e.key === "Enter" && handleSubmit()}
          />
        </div>
        <div className="form-group">
          <label>Password</label>
          <input
            type="password" value={password} onChange={e => setPassword(e.target.value)}
            placeholder="••••••••" onKeyDown={e => e.key === "Enter" && handleSubmit()}
          />
        </div>

        {/* Forgot password link — only on sign in */}
        {mode === "signin" && (
          <div style={{ textAlign: "right", marginTop: -10, marginBottom: 12 }}>
            <button onClick={() => { setMode("forgot"); setError(""); }} style={{
              background: "none", border: "none", color: "var(--muted)", fontSize: 12,
              cursor: "pointer", fontFamily: "inherit", padding: 0,
            }}>Forgot password?</button>
          </div>
        )}

        {/* Remember me — only on sign in */}
        {mode === "signin" && (
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "var(--muted)", cursor: "pointer", marginBottom: 12 }}>
            <input type="checkbox" checked={rememberMe} onChange={e => setRememberMe(e.target.checked)}
              style={{ width: 16, height: 16, accentColor: "var(--royal)", cursor: "pointer" }} />
            Remember me
          </label>
        )}

        {error && <div className="error-msg">{error}</div>}

        <button className="btn-primary" onClick={handleSubmit} disabled={loading} style={{ width: "100%" }}>
          {loading ? "Loading…" : mode === "signin" ? "Sign In" : "Create Account"}
        </button>
      </div>
    </div>
  );
}
