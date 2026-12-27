// api/schedule.js
// Calendar links (SQL 245): /api/schedule?t=CODE returns a team's schedule
// as a calendar feed that iPhone / Google Calendar subscribe to.
//
// Plain JavaScript on purpose: Vercel runs files in /api as server code, and
// this project's TypeScript settings (made for the app) don't suit that, so
// a .ts version crashed on start. Nothing here needs building.
//
// It uses only the site's public key -- the same one the app uses -- and the
// database's schedule_feed() function, which hands back a schedule only for
// a real, switched-on link code. A wrong or turned-off code gets an empty
// calendar, so a turned-off link's events leave that person's calendar.

function esc(s) {
  return s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}
function fold(line) {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const out = [];
  let cur = "", len = 0;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (len + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = "";
      len = 0;
    }
    cur += ch;
    len += n;
  }
  out.push(cur);
  return out.join("\r\n ");
}
const pad = (n) => String(n).padStart(2, "0");
const utcStamp = (d) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
function zoned(date, time, tz) {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).formatToParts(new Date(guess));
  const get = (t) => Number(parts.find((p) => p.type === t)?.value);
  const asIfUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"));
  return new Date(guess - (asIfUtc - guess));
}
function clock12(t) {
  const [h, m] = t.split(":").map(Number);
  return `${(h + 11) % 12 + 1}:${pad(m)} ${h < 12 ? "AM" : "PM"}`;
}
function nextDay(date) {
  const d = /* @__PURE__ */ new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10).replace(/-/g, "");
}
function calendar(rows, name) {
  const now = utcStamp(/* @__PURE__ */ new Date());
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Winning Wall//Schedule//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${esc(name)}`,
    "X-PUBLISHED-TTL:PT1H",
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H"
  ];
  for (const r of rows) {
    lines.push("BEGIN:VEVENT", `UID:${r.kind}-${r.id}-${r.team_id ?? "all"}@winningwall`, `DTSTAMP:${now}`);
    if (r.start_time) {
      const start = zoned(r.item_date, r.start_time, r.tz);
      const end = r.end_time ? zoned(r.item_date, r.end_time, r.tz) : new Date(start.getTime() + (r.kind === "event" ? 60 : 120) * 6e4);
      lines.push(`DTSTART:${utcStamp(start)}`, `DTEND:${utcStamp(end > start ? end : new Date(start.getTime() + 60 * 6e4))}`);
    } else {
      lines.push(`DTSTART;VALUE=DATE:${r.item_date.replace(/-/g, "")}`, `DTEND;VALUE=DATE:${nextDay(r.item_date)}`);
    }
    lines.push(`SUMMARY:${esc(r.title)}`);
    if (r.location) lines.push(`LOCATION:${esc(r.location)}`);
    const desc = [
      r.bus_time ? `Bus: ${clock12(r.bus_time)}` : null,
      r.home_away === "home" ? "Home" : r.home_away === "away" ? "Away" : null,
      r.note
    ].filter(Boolean).join("\n");
    if (desc) lines.push(`DESCRIPTION:${esc(desc)}`);
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
async function handler(req, res) {
  const raw = req.query?.t;
  const token = String(Array.isArray(raw) ? raw[0] : raw ?? "").replace(/\.ics$/i, "").trim();
  const url = process.env.VITE_SUPABASE_URL ?? process.env.SUPABASE_URL;
  const key = process.env.VITE_SUPABASE_ANON_KEY ?? process.env.SUPABASE_ANON_KEY;
  let rows = [];
  if (!url || !key) {
    // Shows which setting is missing by name only (never a value).
    console.error("schedule feed: missing", !url ? "VITE_SUPABASE_URL" : "", !key ? "VITE_SUPABASE_ANON_KEY" : "");
    res.status(500).send(`Calendar link isn't set up: the server can't see ${!url ? "VITE_SUPABASE_URL " : ""}${!key ? "VITE_SUPABASE_ANON_KEY" : ""}.`);
    return;
  }
  if (/^[a-f0-9]{32,}$/i.test(token)) {
    let r;
    try {
      const headers = { apikey: key, "Content-Type": "application/json" };
      if (key.startsWith("eyJ")) headers.Authorization = `Bearer ${key}`;
      r = await fetch(`${url.replace(/\/+$/, "")}/rest/v1/rpc/schedule_feed`, { method: "POST", headers, body: JSON.stringify({ p_token: token }) });
    } catch (e) {
      console.error("schedule feed: couldn't reach the database:", e && e.message);
      res.status(502).send(`Couldn't load the schedule right now (couldn't reach the database: ${e && e.message}).`);
      return;
    }
    if (!r.ok) {
      // The database's own error (what failed and why) -- no keys in it.
      let detail = "";
      try { const b = await r.json(); detail = [b.code, b.message, b.hint, b.details].filter(Boolean).join(" | "); } catch { /* not JSON */ }
      console.error("schedule feed: database said", r.status, detail);
      res.status(502).send(`Couldn't load the schedule right now (database ${r.status}: ${detail || "no details"}).`);
      return;
    }
    rows = await r.json();
  }
  const program = rows[0]?.program_name ?? "Winning Wall";
  const teams = [...new Set(rows.map((r) => r.team_name).filter(Boolean))];
  const name = rows.length ? `${program} \xB7 ${teams.length === 1 ? teams[0] : teams.length ? teams.join(" & ") : "Schedule"}` : "Winning Wall schedule";
  res.setHeader("Content-Type", "text/calendar; charset=utf-8");
  res.setHeader("Content-Disposition", 'inline; filename="schedule.ics"');
  res.setHeader("Cache-Control", "public, max-age=300");
  res.status(200).send(calendar(rows, name));
}

module.exports = handler;
