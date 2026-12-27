// src/lib/rosterPaste.ts
// Reads a pasted roster -- from a doc, a PDF, MaxPreps or a school site, a
// spreadsheet, or text copied out of a photo (iPhone Live Text, Google
// Lens) -- into players: number, name, position, grade, height. All on the
// device: nothing is sent anywhere (the other team's players are minors;
// their names stay in the app).
//
// It handles, among others:
//   22 Mohamed Nur G/F 12          #33  Sandro Nebierdze  C  6'0"  Jr
//   Nur, Mohamed   22   Sr   6-2   No.  Name  Pos  Ht  Yr   (a header row)
//   spreadsheet columns (tabs or commas), "Class of 2028" years
// Anything it gets wrong is fixed on the review screen before saving.

export interface RosterRow { number: string; name: string; position: string; grade: string; height: string }

const POSITIONS = ["PG", "SG", "SF", "PF", "C", "G", "F", "G/F", "F/C"];
const POS_ALIASES: Record<string, string> = {
  PG: "PG", SG: "SG", SF: "SF", PF: "PF", C: "C", G: "G", F: "F",
  "G/F": "G/F", "F/G": "G/F", "GF": "G/F", W: "G/F", WING: "G/F",
  "F/C": "F/C", "C/F": "F/C", "FC": "F/C", "P": "F/C", POST: "F/C",
  GUARD: "G", "POINT GUARD": "PG", "SHOOTING GUARD": "SG", FORWARD: "F", "SMALL FORWARD": "SF", "POWER FORWARD": "PF", CENTER: "C", CENTRE: "C",
  "PG/SG": "G", "SG/PG": "G", "SG/SF": "G/F", "SF/SG": "G/F", "SF/PF": "F", "PF/SF": "F", "PF/C": "F/C", "C/PF": "F/C",
};
const GRADE_WORDS: Record<string, string> = {
  FR: "9", FRESHMAN: "9", "9TH": "9", SO: "10", SOPH: "10", SOPHOMORE: "10", "10TH": "10",
  JR: "11", JUNIOR: "11", "11TH": "11", SR: "12", SENIOR: "12", "12TH": "12",
};
const HEADER_WORDS = /^(#|no|num(ber)?|jersey|name|player|players|athlete|pos(ition)?|ht|height|wt|weight|gr|grade|yr|year|class|cl)\.?$/i;
// Lines that aren't players: staff, titles, totals.
const NOT_A_PLAYER = /\b(coach|coaches|head coach|asst|assistant|manager|managers|trainer|athletic director|roster|varsity|jv|junior varsity|freshman team|team|record|schedule)\b\s*:?/i;

/** The season's graduating year: July onward belongs to next spring's class. */
function seniorClassYear(now = new Date()): number {
  return now.getMonth() >= 6 ? now.getFullYear() + 1 : now.getFullYear();
}
function gradeFromClassYear(y: number): string | null {
  const g = 12 - (y - seniorClassYear());
  return g >= 9 && g <= 12 ? String(g) : null;
}

/** 6'2", 6-2, 6’ 2, 6 ft 2, 6'  ->  "6'2" / "6'". */
const HEIGHT_RE = /\b([4-7])\s*(?:'|’|′|ft\.?|-)\s*(\d{1,2})?\s*(?:"|”|″|in\.?|'')?(?=\s|$|,|\t)/i;

function posOf(tok: string): string | null {
  const t = tok.toUpperCase().replace(/[.\s]+$/, "").replace(/\s*\/\s*/g, "/");
  return POS_ALIASES[t] ?? (POSITIONS.includes(t) ? t : null);
}
function gradeOf(tok: string): string | null {
  const t = tok.toUpperCase().replace(/[.,]$/, "");
  if (GRADE_WORDS[t]) return GRADE_WORDS[t];
  const cls = t.match(/^(?:'|’)?(\d{2})$/) && /^['’]/.test(t) ? 2000 + Number(t.slice(1)) : /^20\d{2}$/.test(t) ? Number(t) : null;
  return cls ? gradeFromClassYear(cls) : null;
}

function cleanName(n: string): string {
  let s = n.replace(/\s+/g, " ").replace(/^[,\-–·|]+|[,\-–·|]+$/g, "").trim();
  // "Nur, Mohamed" -> "Mohamed Nur"
  const m = s.match(/^([^,]+),\s*([^,]+)$/);
  if (m) s = `${m[2].trim()} ${m[1].trim()}`;
  return s;
}

function parseLine(cells: string[], delimited: boolean): RosterRow | null {
  let number = "", position = "", grade = "", height = "";
  const nameParts: string[] = [];
  // Pull the height out first (it has spaces and quote marks in it).
  const tokens: string[] = [];
  for (const raw of cells) {
    let c = raw.trim();
    if (!c) continue;
    const h = c.match(HEIGHT_RE);
    if (h && !height) { height = h[2] ? `${h[1]}'${h[2]}` : `${h[1]}'`; c = (c.slice(0, h.index) + " " + c.slice((h.index ?? 0) + h[0].length)).trim(); if (!c) continue; }
    if (delimited) tokens.push(c); else tokens.push(...c.split(/\s+/));
  }
  let sawName = false;
  for (const tok of tokens) {
    const t = tok.replace(/^[(\[]|[)\]]$/g, "");
    if (!t) continue;
    const jersey = t.match(/^(?:#|no\.?)\s*(\d{1,3})$/i);
    if (jersey) { if (!number) number = jersey[1]; continue; }
    if (/^\d{1,3}$/.test(t)) {
      const n = Number(t);
      // A bare number: the jersey if we don't have one yet (or it comes before
      // the name); after the name, 9-12 reads as the grade.
      if (!number && (!sawName || !(n >= 9 && n <= 12) || grade)) { number = t; continue; }
      if (!grade && n >= 9 && n <= 12) { grade = t; continue; }
      continue;   // weight or other stats
    }
    const p = posOf(t);
    if (p && !position && (sawName || t.length <= 4)) { position = p; continue; }
    const g = gradeOf(t);
    if (g) { if (!grade) grade = g; continue; }
    if (/\d/.test(t) && !/[a-z]{2,}/i.test(t)) continue;  // "185lbs", "6.2" and other stats
    if (/[a-z]/i.test(t)) { nameParts.push(t); sawName = true; }
  }
  const name = cleanName(nameParts.join(" "));
  if (!name || name.length < 2) return null;
  return { number, name, position, grade, height };
}

/** Columns named in a header row (No / Name / Pos / Ht / Yr …), if there is one. */
function headerMap(cells: string[]): Record<number, keyof RosterRow> | null {
  const map: Record<number, keyof RosterRow> = {};
  let hits = 0;
  cells.forEach((c, i) => {
    const t = c.trim().toLowerCase().replace(/\.$/, "").replace(/\.$/, "");
    if (/^(#|no|num|number|jersey)$/.test(t)) { map[i] = "number"; hits++; }
    else if (/^(name|player|players|athlete)$/.test(t)) { map[i] = "name"; hits++; }
    else if (/^(pos|position)$/.test(t)) { map[i] = "position"; hits++; }
    else if (/^(ht|height)$/.test(t)) { map[i] = "height"; hits++; }
    else if (/^(gr|grade|yr|year|class|cl)$/.test(t)) { map[i] = "grade"; hits++; }
  });
  return hits >= 2 && Object.values(map).includes("name") ? map : null;
}

export function parseRosterPaste(text: string): RosterRow[] {
  const lines = text.replace(/\r/g, "").split("\n").map(l => l.trim()).filter(Boolean);
  const tabs = lines.filter(l => l.includes("\t")).length;
  const commas = lines.filter(l => (l.match(/,/g) ?? []).length >= 2).length;
  const split = (l: string) => tabs >= lines.length / 2 ? l.split("\t") : commas >= lines.length / 2 ? l.split(",") : [l];
  const delimited = tabs >= lines.length / 2 || commas >= lines.length / 2;

  let header: Record<number, keyof RosterRow> | null = null;
  const out: RosterRow[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    const cells = split(line);
    // A header row: remember its columns (spreadsheets), or just skip it.
    if (cells.every(c => !c.trim() || HEADER_WORDS.test(c.trim())) || (!delimited && line.split(/\s+/).every(w => HEADER_WORDS.test(w)))) {
      if (delimited) header = headerMap(cells);
      continue;
    }
    // "Coach: Bob Jones", "Varsity Roster 2026-27"...
    if (NOT_A_PLAYER.test(line) && (line.includes(":") || !/\d/.test(line.replace(/20\d\d(-\d\d)?/g, "")))) continue;
    let row: RosterRow | null;
    if (header) {
      const r: RosterRow = { number: "", name: "", position: "", grade: "", height: "" };
      cells.forEach((c, i) => {
        const k = header![i]; const v = c.trim();
        if (!k || !v) return;
        if (k === "number") r.number = v.replace(/^#/, "").replace(/\D/g, "").slice(0, 3);
        else if (k === "name") r.name = cleanName(v);
        else if (k === "position") r.position = posOf(v) ?? v.toUpperCase().slice(0, 5);
        else if (k === "grade") r.grade = gradeOf(v) ?? (/^(9|10|11|12)$/.test(v) ? v : "");
        else if (k === "height") { const h = v.match(HEIGHT_RE) ?? (v + " ").match(HEIGHT_RE); r.height = h ? (h[2] ? `${h[1]}'${h[2]}` : `${h[1]}'`) : v; }
      });
      row = r.name ? r : parseLine(cells, true);
    } else {
      row = parseLine(cells, delimited);
    }
    if (!row) continue;
    const key = `${row.number}|${row.name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}
