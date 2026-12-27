// api/schedule.ts
// Calendar links (SQL 245): /api/schedule?t=CODE returns a team's schedule
// as a calendar feed that iPhone / Google Calendar subscribe to.
//
// Vercel runs this file by itself (anything in /api). It uses only the
// site's public key -- the same one the app uses -- and the database's
// schedule_feed() function, which hands back a schedule only for a real,
// switched-on link code. A wrong or turned-off code gets an empty calendar,
// so a turned-off link's events disappear from that person's calendar.

declare const process: { env: Record<string, string | undefined> };

interface Row {
  kind: "practice" | "game" | "event";
  id: string;
  team_id: string | null;
  team_name: string | null;
  item_date: string;          // yyyy-mm-dd
  start_time: string | null;  // HH:MM:SS
  end_time: string | null;
  title: string;
  location: string | null;
  bus_time: string | null;
  home_away: string | null;
  note: string | null;
  program_name: string;
  tz: string;
}

// ── Calendar text ───────────────────────────────────────────

function esc(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

/** Calendar lines can't be longer than 75 bytes: longer ones continue on the next line after a space. */
function fold(line: string): string {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const out: string[] = [];
  let cur = "", len = 0;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (len + n > (out.length ? 74 : 75)) { out.push(cur); cur = ""; len = 0; }
    cur += ch; len += n;
  }
  out.push(cur);
  return out.join("\r\n ");
}

const pad = (n: number) => String(n).padStart(2, "0");
const utcStamp = (d: Date) =>
  `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;

/** A wall-clock date + time in the program's time zone, as the real moment it happens. */
function zoned(date: string, time: string, tz: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  // How far the zone is from UTC at that moment (handles daylight saving).
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(new Date(guess));
  const get = (t: string) => Number(parts.find(p => p.type === t)?.value);
  const asIfUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"));
  return new Date(guess - (asIfUtc - guess));
}

function clock12(t: string): string {
  const [h, m] = t.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${pad(m)} ${h < 12 ? "AM" : "PM"}`;
}

function nextDay(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10).replace(/-/g, "");
}

function calendar(rows: Row[], name: string): string {
  const now = utcStamp(new Date());
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Winning Wall//Schedule//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    `X-WR-CALNAME:${esc(name)}`, "X-PUBLISHED-TTL:PT1H", "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
  ];
  for (const r of rows) {
    lines.push("BEGIN:VEVENT", `UID:${r.kind}-${r.id}-${r.team_id ?? "all"}@winningwall`, `DTSTAMP:${now}`);
    if (r.start_time) {
      const start = zoned(r.item_date, r.start_time, r.tz);
      const end = r.end_time ? zoned(r.item_date, r.end_time, r.tz)
        : new Date(start.getTime() + (r.kind === "event" ? 60 : 120) * 60_000);
      lines.push(`DTSTART:${utcStamp(start)}`, `DTEND:${utcStamp(end > start ? end : new Date(start.getTime() + 60 * 60_000))}`);
    } else {
      lines.push(`DTSTART;VALUE=DATE:${r.item_date.replace(/-/g, "")}`, `DTEND;VALUE=DATE:${nextDay(r.item_date)}`);
    }
    lines.push(`SUMMARY:${esc(r.title)}`);
    if (r.location) lines.push(`LOCATION:${esc(r.location)}`);
    const desc = [
      r.bus_time ? `Bus: ${clock12(r.bus_time)}` : null,
      r.home_away === "home" ? "Home" : r.home_away === "away" ? "Away" : null,
      r.note,
    ].filter(Boolean).join("\n");
    if (desc) lines.push(`DESCRIPTION:${esc(desc)}`);
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

// ── The request ─────────────────────────────────────────────

export default async function handler(req: any, res: any) {
  const raw = req.query?.t;
  const token = String(Array.isArray(raw) ? raw[0] : raw ?? "").replace(/\.ics$/i, "").trim();
  const url = process.env.VITE_SUPABASE_URL ?? process.env.SUPABASE_URL;
  const key = process.env.VITE_SUPABASE_ANON_KEY ?? process.env.SUPABASE_ANON_KEY;

  let rows: Row[] = [];
  if (url && key && /^[a-f0-9]{32,}$/i.test(token)) {
    try {
      const headers: Record<string, string> = { apikey: key, "Content-Type": "application/json" };
      if (key.startsWith("eyJ")) headers.Authorization = `Bearer ${key}`;   // older-style public key
      const r = await fetch(`${url}/rest/v1/rpc/schedule_feed`, { method: "POST", headers, body: JSON.stringify({ p_token: token }) });
      if (r.ok) rows = (await r.json()) as Row[];
      else { res.status(502).send("Couldn't load the schedule right now."); return; }
    } catch {
      res.status(502).send("Couldn't load the schedule right now.");
      return;
    }
  }

  const program = rows[0]?.program_name ?? "Winning Wall";
  const teams = [...new Set(rows.map(r => r.team_name).filter(Boolean) as string[])];
  const name = rows.length ? `${program} · ${teams.length === 1 ? teams[0] : teams.length ? teams.join(" & ") : "Schedule"}` : "Winning Wall schedule";

  res.setHeader("Content-Type", "text/calendar; charset=utf-8");
  res.setHeader("Content-Disposition", 'inline; filename="schedule.ics"');
  res.setHeader("Cache-Control", "public, max-age=300");
  res.status(200).send(calendar(rows, name));
}
