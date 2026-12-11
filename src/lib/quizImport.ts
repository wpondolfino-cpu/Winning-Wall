// src/lib/quizImport.ts
// "From a document" for quizzes -- no AI. Turns pasted text or an uploaded
// file into question drafts by rule, the way play questions and the scout
// "Keys" blanks are built:
//
//   Terms and definitions   one per line: "Horns – two bigs at the elbows"
//                           (also "Term: definition", "Term - definition",
//                           a tab, or a two-column CSV). Each becomes a
//                           question; the other terms are the wrong answers.
//   Questions I wrote       numbered questions with a) b) c) choices and an
//                           "Answer: B" line (or a * on the right choice).
//                           Kept word for word.
//
// Files: .txt / .md / .csv are read as they are; .docx is unzipped right
// here in the browser (no library). PDFs aren't readable without a library
// -- copy the text out and paste it. Nothing is added until the coach
// reviews and taps Add.
//
// Notes and handouts (free writing) need AI to turn into questions; that
// can come later through the quiz-draft edge function.

import type { QuestionDraft } from "./quizzes";

// ── Reading a file ───────────────────────────────────────────

/** Text out of a .txt/.md/.csv or .docx file. PDFs and anything else: an error saying to paste. */
export async function readDocumentText(file: File): Promise<string> {
  const name = file.name.toLowerCase();
  if (/\.(txt|md|csv|tsv)$/.test(name) || file.type.startsWith("text/")) return await file.text();
  if (name.endsWith(".docx")) return await readDocx(file);
  if (name.endsWith(".pdf")) throw new Error("PDFs can't be read here yet. Open the PDF, select all the text, copy it, and paste it in the box instead.");
  if (name.endsWith(".doc")) throw new Error("That's an old Word file (.doc). Save it as .docx, or copy the text and paste it in.");
  throw new Error("That kind of file can't be read. Use a Word (.docx) or text file, or paste the text.");
}

/** A .docx is a zip; the words are in word/document.xml. One line per paragraph. */
async function readDocx(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer());
  const xml = await unzipEntry(buf, "word/document.xml");
  if (xml == null) throw new Error("Couldn't read that Word file. Copy the text and paste it in instead.");
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const lines: string[] = [];
  const paras = doc.getElementsByTagNameNS(W, "p");
  for (let i = 0; i < paras.length; i++) {
    const p = paras[i];
    let line = "";
    // Numbered/bulleted lists: Word stores the "1." outside the text.
    const numbered = p.getElementsByTagNameNS(W, "numPr").length > 0;
    const walk = (n: Node) => {
      n.childNodes.forEach(c => {
        if (c.nodeType !== 1) return;
        const el = c as Element;
        if (el.namespaceURI === W && el.localName === "t") line += el.textContent ?? "";
        else if (el.namespaceURI === W && el.localName === "tab") line += "\t";
        else if (el.namespaceURI === W && (el.localName === "br" || el.localName === "cr")) line += "\n";
        else walk(el);
      });
    };
    walk(p);
    lines.push(numbered && line.trim() ? `• ${line}` : line);
  }
  return lines.join("\n");
}

/** Reads one file out of a zip (stored or deflated), using the browser's own decompressor. */
async function unzipEntry(zip: Uint8Array, wanted: string): Promise<string | null> {
  const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // End of central directory: last 22+ bytes, signature 0x06054b50.
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  for (let k = 0; k < count && p + 46 <= zip.length; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) return null;
    const method = dv.getUint16(p + 10, true);
    const compSize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
    const localOff = dv.getUint32(p + 42, true);
    const name = dec.decode(zip.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (name !== wanted) continue;
    const lNameLen = dv.getUint16(localOff + 26, true), lExtraLen = dv.getUint16(localOff + 28, true);
    const start = localOff + 30 + lNameLen + lExtraLen;
    const data = zip.subarray(start, start + compSize);
    if (method === 0) return dec.decode(data);
    if (method !== 8 || typeof DecompressionStream === "undefined") return null;
    const stream = new Blob([data.slice() as unknown as ArrayBuffer]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return await new Response(stream).text();
  }
  return null;
}

// ── Small helpers ────────────────────────────────────────────

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
const clean = (s: string) => s.replace(/\s+/g, " ").trim();
/** Bullets and numbering at the start of a line: "•", "-", "1.", "1)", "Q1:". */
const stripLead = (s: string) => s.replace(/^\s*(?:[•●▪◦\-–*]|\(?\d{1,3}[.)]|q\d{1,3}[.):]?)\s+/i, "");

// ── Terms and definitions ────────────────────────────────────

export interface TermPair { term: string; definition: string; }

/** "Horns – two bigs at the elbows" → { term, definition }. Lines that don't split are returned as skipped. */
export function parseTerms(text: string): { pairs: TermPair[]; skipped: string[] } {
  const pairs: TermPair[] = [];
  const skipped: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = stripLead(raw).trim();
    if (!line) continue;
    let m: RegExpMatchArray | null =
      line.match(/^(.{1,60}?)\s*\t+\s*(.+)$/) ??                     // tab
      line.match(/^(.{1,60}?)\s+[–—-]{1,2}\s+(.+)$/) ??              // dash with spaces
      line.match(/^(.{1,60}?)\s*[:=]\s+(.+)$/) ??                    // colon / equals
      line.match(/^"?([^",]{1,60})"?\s*,\s*"?(.+?)"?$/);              // CSV
    if (!m) { skipped.push(clean(raw)); continue; }
    const term = clean(m[1]).replace(/\*\*/g, ""), definition = clean(m[2]).replace(/\*\*/g, "");
    if (!term || !definition || /^(term|word)s?$/i.test(term)) { if (!/^(term|word)s?$/i.test(term)) skipped.push(clean(raw)); continue; }
    pairs.push({ term, definition });
  }
  // The same term twice: keep the first.
  const seen = new Set<string>();
  return { pairs: pairs.filter(p => { const k = p.term.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }), skipped };
}

export type TermDirection = "def_to_term" | "term_to_def" | "mix";

/** One question per term; up to 3 other terms (or definitions) as wrong answers. Needs 3+ terms. */
export function termsToQuestions(pairs: TermPair[], direction: TermDirection): QuestionDraft[] {
  if (pairs.length < 3) return [];
  return pairs.map((p, i) => {
    const others = shuffle(pairs.filter((_, j) => j !== i)).slice(0, 3);
    const askTerm = direction === "def_to_term" || (direction === "mix" && i % 2 === 0);
    const prompt = askTerm
      ? `Which term means: "${p.definition.replace(/[.]$/, "")}"?`
      : `What does "${p.term}" mean?`;
    const right = askTerm ? p.term : p.definition;
    const wrong = others.map(o => (askTerm ? o.term : o.definition));
    const options = shuffle([right, ...wrong]);
    return {
      prompt, options, correctIndex: options.indexOf(right),
      explanation: `${p.term}: ${p.definition}`,
      source: "coach" as const, family: "doc_terms", assigneeIds: [],
    };
  });
}

// ── Questions already written ────────────────────────────────

export interface ParsedQuestions { drafts: QuestionDraft[]; problems: { text: string; why: string }[]; }

const CHOICE = /^\s*(?:\(?([a-hA-H])[.)]|([a-hA-H])\s*[-–:])\s+(.+)$/;
const ANSWER = /^\s*(?:answer|ans|correct(?: answer)?|key)\s*[:=\-–]\s*(.+)$/i;
const EXPLAIN = /^\s*(?:explanation|why|because|reason)\s*[:=\-–]\s*(.+)$/i;
const NUMBERED = /^\s*(?:q(?:uestion)?\s*)?\d{1,3}\s*[.):]\s+(.+)$/i;

/**
 * Numbered questions with lettered choices and an answer:
 *
 *   1. Who sets the first screen in Horns?
 *   a) The 1   b) The 4 or 5 *   c) The 2
 *   Answer: B
 *   Explanation: either big can come up.
 *
 * Also: the right choice marked with *, (correct) or ✓; a question with no
 * choices and "Answer: True/False" becomes true/false. Blocks that can't be
 * read come back as problems, with the reason, so they can be fixed.
 */
export function parseWrittenQuestions(text: string): ParsedQuestions {
  const lines = text.replace(/\r/g, "").split("\n");
  // Split into blocks: a numbered line starts a new one; so does a blank
  // line followed by a non-choice, non-answer line.
  const blocks: string[][] = [];
  let cur: string[] = [];
  const flush = () => { if (cur.some(l => l.trim())) blocks.push(cur); cur = []; };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim()) {
      const next = lines.slice(i + 1).find(x => x.trim()) ?? "";
      if (cur.length && !CHOICE.test(next) && !ANSWER.test(next) && !EXPLAIN.test(next)) flush();
      continue;
    }
    if (NUMBERED.test(l) && cur.some(x => CHOICE.test(x) || ANSWER.test(x))) flush();
    cur.push(l);
  }
  flush();

  const drafts: QuestionDraft[] = [];
  const problems: { text: string; why: string }[] = [];
  for (const block of blocks) {
    // Several choices on one line ("a) X   b) Y   c) Z") → one per line.
    const expanded = block.flatMap(l => {
      const parts = l.split(/\s{2,}|\t+|(?<=\S)\s+(?=\(?[b-hB-H][.)]\s)/).map(s => s.trim()).filter(Boolean);
      return parts.length > 1 && parts.slice(1).every(p => CHOICE.test(p)) && CHOICE.test(parts[0]) ? parts : [l];
    });
    let prompt = "";
    const options: string[] = [];
    let marked = -1;
    let answerText: string | null = null;
    let explanation: string | null = null;
    for (const raw of expanded) {
      const l = raw.trim();
      let m: RegExpMatchArray | null;
      if ((m = l.match(ANSWER))) { answerText = clean(m[1]); continue; }
      if ((m = l.match(EXPLAIN))) { explanation = clean(m[1]); continue; }
      if ((m = l.match(CHOICE)) && (options.length > 0 || prompt)) {
        let t = clean(m[3]);
        if (/(\s\*|^\*|\(correct\)|✓|✔)\s*$/i.test(t) || /^\*/.test(t)) {
          marked = options.length;
          t = clean(t.replace(/^\*|\*$|\(correct\)|✓|✔/gi, ""));
        }
        options.push(t);
        continue;
      }
      if (!options.length) prompt = clean(`${prompt} ${(l.match(NUMBERED)?.[1] ?? stripLead(l))}`);
      else if (options.length) options[options.length - 1] = clean(`${options[options.length - 1]} ${l}`);
    }
    const snippet = clean(block.join(" ")).slice(0, 140);
    if (!prompt) { problems.push({ text: snippet, why: "No question found." }); continue; }

    // True/false with no listed choices.
    if (!options.length && answerText && /^(true|false|t|f)$/i.test(answerText)) {
      drafts.push({ prompt, options: ["True", "False"], correctIndex: /^t/i.test(answerText) ? 0 : 1, explanation,
        source: "coach", family: "doc_question", assigneeIds: [] });
      continue;
    }
    if (options.length < 2) { problems.push({ text: snippet, why: "Needs at least two answer choices (a, b, …)." }); continue; }

    let correct = marked;
    if (answerText) {
      const letter = answerText.match(/^\(?([a-hA-H])\)?(?:[.)\s]|$)/);
      if (letter) correct = letter[1].toLowerCase().charCodeAt(0) - 97;
      else {
        const byText = options.findIndex(o => o.toLowerCase() === answerText!.toLowerCase());
        if (byText >= 0) correct = byText;
      }
    }
    if (correct < 0 || correct >= options.length) {
      problems.push({ text: snippet, why: "No right answer marked. Add a line like \"Answer: B\" or put a * after the right choice." });
      // Still bring it in, unmarked, so it can be fixed in review.
      drafts.push({ prompt, options: options.slice(0, 6), correctIndex: -1, explanation, source: "coach", family: "doc_question", assigneeIds: [] });
      continue;
    }
    drafts.push({ prompt, options: options.slice(0, 6), correctIndex: correct, explanation, source: "coach", family: "doc_question", assigneeIds: [] });
  }
  return { drafts, problems };
}
