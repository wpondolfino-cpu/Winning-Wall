// src/components/messages/CalendarLinks.tsx
// Coaches, Announcements → Families → Calendar links (SQL 245 + api/schedule.ts).
// A team's schedule in someone's own phone calendar, no account: a spouse,
// grandparents, an AD. Pick the teams (or All teams), say who it's for,
// make the link, send it. Turn any link off and its events leave that
// person's calendar at the next refresh.

import { useEffect, useState, type CSSProperties } from "react";
import { supabase } from "../../lib/supabase";
import { getTeamTags, type TeamTag } from "../../lib/scoutSheets";

interface Feed { id: string; label: string; roster_ids: string[]; token: string; created_at: string; revoked_at: string | null; last_fetched_at: string | null }

const card: CSSProperties = { background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: 14, padding: "16px 20px", marginBottom: 16 };
const title: CSSProperties = { fontFamily: "'Bebas Neue', sans-serif", fontSize: 18, color: "var(--info-text)", letterSpacing: 1 };
const sub: CSSProperties = { fontSize: 12, color: "var(--muted)", marginTop: 2 };
const field: CSSProperties = { fontSize: 13, padding: "7px 10px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontFamily: "inherit", boxSizing: "border-box" };
const btn = (kind: "go" | "plain" | "danger", off = false): CSSProperties => ({
  background: kind === "go" ? "var(--royal)" : "transparent", color: kind === "go" ? "#fff" : kind === "danger" ? "var(--danger-text)" : "var(--text)",
  border: kind === "go" ? "none" : `1px solid ${kind === "danger" ? "var(--danger-text)" : "var(--border)"}`, borderRadius: 8, padding: "6px 12px",
  fontSize: 12, fontWeight: 600, fontFamily: "inherit", cursor: off ? "default" : "pointer", whiteSpace: "nowrap", opacity: off ? 0.5 : 1,
  textDecoration: "none", display: "inline-block",
});
const chip = (on: boolean, color?: string): CSSProperties => ({
  padding: "5px 11px", borderRadius: 999, fontSize: 12, fontWeight: 600, fontFamily: "inherit", cursor: "pointer",
  border: `1px solid ${on ? (color ?? "var(--royal)") : "var(--border)"}`, background: on ? (color ?? "var(--royal)") : "transparent", color: on ? "#fff" : "var(--muted-2, var(--muted))",
});

/** The link calendar apps read. */
export function feedUrl(token: string): string { return `${window.location.origin}/api/schedule?t=${token}`; }
// iPhones only open "webcal:" links into Calendar ("webcals:" did nothing).
// iPhone may warn "Insecure connection" -- Continue is fine; the site moves
// it to a secure connection, and the link only shows the schedule. For no
// warning at all: Settings → Calendar → Accounts → Add Subscribed Calendar
// with the Copy link address (https). Google gets the https link itself.
const webcal = (token: string) => feedUrl(token).replace(/^https?:/, "webcal:");
const googleAdd = (token: string) => `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(feedUrl(token))}`;

function ago(iso: string | null): string {
  if (!iso) return "not added to a calendar yet";
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 2) return "calendar checked just now";
  if (m < 60) return `calendar checked ${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `calendar checked ${h} hr ago`;
  return `calendar checked ${Math.round(h / 24)} days ago`;
}

export default function CalendarLinks() {
  const [teams, setTeams] = useState<TeamTag[]>([]);
  const [feeds, setFeeds] = useState<Feed[] | null>(null);
  const [all, setAll] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [showOff, setShowOff] = useState(false);

  const load = async () => {
    const { data, error } = await supabase.from("schedule_feeds").select("id, label, roster_ids, token, created_at, revoked_at, last_fetched_at").order("created_at", { ascending: false });
    if (error) { setErr(/schedule_feeds/.test(error.message) ? "Run SQL 245 in Supabase first, then come back." : error.message); setFeeds([]); return; }
    setFeeds((data ?? []) as Feed[]);
  };
  useEffect(() => { getTeamTags().then(setTeams).catch(() => {}); load(); }, []);

  const teamName = (id: string) => teams.find(t => t.id === id);
  const ready = label.trim().length > 0 && (all || picked.length > 0);

  async function make() {
    if (!ready) return;
    setBusy(true); setErr(null);
    const { data: { user } } = await supabase.auth.getUser();
    const { error } = await supabase.from("schedule_feeds").insert({ label: label.trim(), roster_ids: all ? [] : picked, created_by: user?.id ?? null });
    setBusy(false);
    if (error) { setErr(/schedule_feeds/.test(error.message) ? "Run SQL 245 in Supabase first, then come back." : error.message); return; }
    setLabel(""); setPicked([]); setAll(false);
    load();
  }

  async function send(f: Feed) {
    const text = `Here's the ${who(f)} schedule for your phone's calendar. iPhone: tap the link, then Subscribe (if it says "Insecure connection", tap Continue):`;
    const url = webcal(f.token);
    if (navigator.share) {
      try { await navigator.share({ title: "Team schedule", text: `${text}\n${url}\n\nGoogle Calendar: ${googleAdd(f.token)}` }); return; } catch { /* cancelled: copy instead */ }
    }
    copy(f, `${text}\n${url}\n\nGoogle Calendar: ${googleAdd(f.token)}`);
  }
  async function copy(f: Feed, text?: string) {
    const t = text ?? feedUrl(f.token);
    try { await navigator.clipboard.writeText(t); setCopied(f.id); setTimeout(() => setCopied(null), 2000); }
    catch { window.prompt("Calendar link:", t); }
  }
  async function turnOff(f: Feed) {
    if (!confirm(`Turn off "${f.label}"? The schedule leaves their calendar the next time it refreshes. You can make a new link anytime.`)) return;
    const { error } = await supabase.from("schedule_feeds").update({ revoked_at: new Date().toISOString() }).eq("id", f.id);
    if (error) setErr(error.message); else load();
  }
  async function remove(f: Feed) {
    const { error } = await supabase.from("schedule_feeds").delete().eq("id", f.id);
    if (error) setErr(error.message); else load();
  }
  const who = (f: Feed) => f.roster_ids.length === 0 ? "all teams'" : f.roster_ids.map(id => teamName(id)?.name ?? "team").join(" & ");

  const on = (feeds ?? []).filter(f => !f.revoked_at);
  const off = (feeds ?? []).filter(f => f.revoked_at);

  return (
    <div>
      <div style={card}>
        <div style={title}>📅 Calendar links</div>
        <div style={{ ...sub, marginBottom: 12 }}>
          A team's schedule in someone's own phone calendar (iPhone or Google), no account needed. Games, practices at that team's times, events, bus times. Changes show up when their calendar refreshes (iPhone about hourly, Google can take up to a day).
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
          <button type="button" onClick={() => { setAll(a => !a); setPicked([]); }} style={chip(all)}>All teams</button>
          {teams.map(t => {
            const sel = !all && picked.includes(t.id);
            return <button key={t.id} type="button" style={chip(sel, t.color)}
              onClick={() => { setAll(false); setPicked(p => sel ? p.filter(x => x !== t.id) : [...p, t.id]); }}>{t.name}</button>;
          })}
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <input value={label} onChange={e => setLabel(e.target.value)} maxLength={60} placeholder="Who it's for: My wife"
            onKeyDown={e => { if (e.key === "Enter") make(); }} style={{ ...field, flex: "1 1 200px" }} />
          <button type="button" onClick={make} disabled={!ready || busy} style={btn("go", !ready || busy)}>{busy ? "Making…" : "+ Make link"}</button>
        </div>
        {all && <div style={{ ...sub, marginTop: 6 }}>All teams includes any team you add later.</div>}
        {err && <div style={{ fontSize: 12, color: "var(--danger-text)", marginTop: 8 }}>{err}</div>}
      </div>

      {feeds && on.length === 0 && !err && <div style={{ ...sub, margin: "0 4px 12px" }}>No calendar links yet.</div>}
      {on.map(f => (
        <div key={f.id} style={{ ...card, padding: "12px 16px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
            <span style={{ fontSize: 14, fontWeight: 700 }}>{f.label}</span>
            {f.roster_ids.length === 0
              ? <span style={{ ...chip(true), cursor: "default", padding: "1px 8px", fontSize: 11 }}>All teams</span>
              : f.roster_ids.map(id => <span key={id} style={{ ...chip(true, teamName(id)?.color), cursor: "default", padding: "1px 8px", fontSize: 11 }}>{teamName(id)?.name ?? "Team"}</span>)}
            <span style={{ fontSize: 11.5, color: "var(--muted)" }}>· {ago(f.last_fetched_at)}</span>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button type="button" onClick={() => send(f)} style={btn("go")}>{copied === f.id ? "✓ Copied" : "Send link"}</button>
            <a href={webcal(f.token)} style={btn("plain")}>Add to iPhone</a>
            <a href={googleAdd(f.token)} target="_blank" rel="noopener noreferrer" style={btn("plain")}>Add to Google</a>
            <button type="button" onClick={() => copy(f)} style={btn("plain")}>Copy link</button>
            <span style={{ flex: 1 }} />
            <button type="button" onClick={() => turnOff(f)} style={btn("danger")}>Turn off</button>
          </div>
          <div style={{ ...sub, marginTop: 6 }}>
            iPhone may say "Insecure connection": tap Continue, then Subscribe. (No warning: Settings → Calendar → Accounts → Add Account → Other → Add Subscribed Calendar, and paste the Copy link address.)
          </div>
        </div>
      ))}
      {off.length > 0 && (
        <div style={{ margin: "4px 4px 12px" }}>
          <button type="button" onClick={() => setShowOff(s => !s)} style={{ ...btn("plain"), border: "none", padding: 0, color: "var(--muted)" }}>
            {showOff ? "▾" : "▸"} Turned off ({off.length})
          </button>
          {showOff && off.map(f => (
            <div key={f.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "var(--muted)", padding: "6px 0" }}>
              <span style={{ flex: 1 }}>{f.label} · {who(f)}</span>
              <button type="button" onClick={() => remove(f)} style={btn("plain")}>Delete</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
