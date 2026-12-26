// src/lib/offlineFetch.ts
// What lets the app keep working in a gym with no wifi.
//
// It sits between the Supabase client and the network (supabase.ts passes
// it as the client's fetch), so every screen gets it without changing:
//
//   * Reads (GET/HEAD to the database) are saved on this device, per
//     signed-in person. With no connection -- or one so slow it's as good
//     as none -- the saved copy is used instead. Online, the network always
//     wins and refreshes the copy.
//
//   * Some writes queue instead of failing when offline, and are sent in
//     order once the connection is back: lineup changes and foul trouble
//     (shifts, lineup_events), closing a period or the final score (games),
//     and fixing or undoing a possession (possessions). New possessions
//     already have their own queue in the tracker (gameStats.ts).
//
//   * Queued and sent writes are applied to the saved reads too, so a
//     screen reopened offline shows what was just entered.
//
// Nothing here changes what the database allows: queued writes go out with
// the person's own sign-in when they're sent, through the same rules.

type Filters = { col: string; op: "eq" | "in" | "is"; vals: string[] }[];

interface Saved {
  key: string;
  user: string;
  table: string;
  url: string;
  status: number;
  headers: Record<string, string>;
  body: string;
  t: number;
}

interface Outgoing {
  seq?: number;
  user: string;
  table: string;
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | null;
  t: number;
}

const DB_NAME = "ww-offline";
const READS = "reads";
const OUTBOX = "outbox";
/** How long to wait on a slow connection before using the saved copy. */
const SLOW_MS = 6000;
/** Saved reads older than this are dropped. */
const MAX_AGE_MS = 45 * 24 * 3600 * 1000;
/** Responses bigger than this aren't worth keeping. */
const MAX_BODY = 3_000_000;

/** Writes that queue when offline, by table and method. */
const QUEUE: Record<string, string[]> = {
  shifts: ["POST", "PATCH", "DELETE"],
  lineup_events: ["POST", "PATCH", "DELETE"],
  games: ["PATCH"],
  possessions: ["PATCH", "DELETE"],
  // Practice in a gym with no wifi: wins, attendance, "attendance taken".
  practice_wins: ["POST", "DELETE"],
  practice_attendance_overrides: ["POST", "PATCH", "DELETE"],
  practices: ["PATCH"],
  // "Viewed" on a shared play or playbook, so coaches still see it was opened.
  play_shares: ["PATCH"],
  playbook_shares: ["PATCH"],
  // Film-study time keeps counting offline and sends later.
  "rpc/record_play_view": ["POST"],
  "rpc/record_self_quiz": ["POST"],
  "rpc/record_film_watch": ["POST"],
  "rpc/record_playlist_watch": ["POST"],
};
/**
 * Some tables only queue certain changes. A practice queues only "attendance
 * taken"; editing a practice plan offline still says it couldn't save,
 * rather than half-saving a plan whose drills can't be sent.
 */
const QUEUE_ONLY: Record<string, (body: string | null) => boolean> = {
  practices: (body) => {
    try { return Object.keys(JSON.parse(body ?? "{}")).every((k) => k === "attendance_taken_at"); } catch { return false; }
  },
};
/** Tables whose saved reads follow every write made from this device. */
const FOLLOW = new Set(["shifts", "lineup_events", "games", "possessions", "practice_wins", "practice_attendance_overrides", "practices"]);

let user: string | null = null;
let tokenProvider: (() => Promise<string | null>) | null = null;
let offline = typeof navigator !== "undefined" ? !navigator.onLine : false;
let pending = 0;
const listeners = new Set<(s: OfflineStatus) => void>();

export interface OfflineStatus { offline: boolean; pending: number; }

// ── Setup ────────────────────────────────────────────────────

/** Whose saved data to use. Set from sign-in; null when signed out. */
export function setOfflineUser(id: string | null) {
  if (user === id) return;
  user = id;
  void refreshPending();
  if (id) void sendQueued();
}

/** How queued writes get a current sign-in when they're sent. */
export function setOfflineTokenProvider(fn: () => Promise<string | null>) {
  tokenProvider = fn;
}

export function onOfflineStatus(cb: (s: OfflineStatus) => void): () => void {
  listeners.add(cb);
  cb({ offline, pending });
  return () => { listeners.delete(cb); };
}

export function isOffline() { return offline; }

/** No connection right now, as far as this device can tell. */
export function looksOffline() { return offline || (typeof navigator !== "undefined" && !navigator.onLine); }

/**
 * Where the sign-in is kept. Same as the default (this browser's storage),
 * with one difference: with no connection, an expired sign-in is read back
 * as still good. Otherwise every request offline first tries to renew it
 * and keeps retrying for up to half a minute -- the app would crawl. The
 * request goes to the saved copy either way, and once the connection is
 * back the real expiry shows again and the sign-in renews as normal.
 */
export const offlineAwareAuthStorage = {
  getItem(key: string): string | null {
    const v = localStorage.getItem(key);
    if (!v || !looksOffline()) return v;
    try {
      const s = JSON.parse(v);
      if (s && typeof s.expires_at === "number" && s.expires_at * 1000 < Date.now() + 60_000) {
        return JSON.stringify({ ...s, expires_at: Math.floor(Date.now() / 1000) + 3600 });
      }
    } catch { /* not a session */ }
    return v;
  },
  setItem(key: string, value: string) { localStorage.setItem(key, value); },
  removeItem(key: string) { localStorage.removeItem(key); },
};

/** Whose saved data is in use (the signed-in person, even with no connection). */
export function getOfflineUser() { return user; }

function setOffline(next: boolean) {
  if (offline === next) return;
  offline = next;
  emit();
  if (!next) void sendQueued();
}

function emit() {
  listeners.forEach((cb) => cb({ offline, pending }));
}

if (typeof window !== "undefined") {
  window.addEventListener("online", () => { setOffline(false); void sendQueued(); });
  window.addEventListener("offline", () => setOffline(true));
  window.setInterval(() => { if (pending && navigator.onLine) void sendQueued(); }, 20000);
}

// ── Storage ──────────────────────────────────────────────────

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains(READS)) d.createObjectStore(READS, { keyPath: "key" });
        if (!d.objectStoreNames.contains(OUTBOX)) d.createObjectStore(OUTBOX, { keyPath: "seq", autoIncrement: true });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { dbp = null; reject(req.error); };
    });
  }
  return dbp;
}

function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return db().then((d) => new Promise<T>((resolve, reject) => {
    const tx = d.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

const getSaved = (key: string) => run<Saved | undefined>(READS, "readonly", (s) => s.get(key)).catch(() => undefined);
const putSaved = (v: Saved) => run(READS, "readwrite", (s) => s.put(v)).catch(() => undefined);
const allSaved = () => run<Saved[]>(READS, "readonly", (s) => s.getAll()).catch(() => [] as Saved[]);
const allOutgoing = () => run<Outgoing[]>(OUTBOX, "readonly", (s) => s.getAll()).catch(() => [] as Outgoing[]);

async function refreshPending() {
  const list = await allOutgoing();
  pending = user ? list.filter((o) => o.user === user).length : 0;
  emit();
}

/** Signing out: this person's saved reads go. Unsent writes stay, to go out when they next sign in. */
export async function clearOfflineReads(forUser: string | null) {
  if (!forUser) return;
  const list = await allSaved();
  await Promise.all(list.filter((r) => r.user === forUser).map((r) => run(READS, "readwrite", (s) => s.delete(r.key)).catch(() => undefined)));
}

/** Old saved reads, once per start. */
async function prune() {
  const cutoff = Date.now() - MAX_AGE_MS;
  const list = await allSaved();
  await Promise.all(list.filter((r) => r.t < cutoff).map((r) => run(READS, "readwrite", (s) => s.delete(r.key)).catch(() => undefined)));
}
if (typeof window !== "undefined") window.setTimeout(() => { void prune(); }, 15000);

// ── Requests ─────────────────────────────────────────────────

function parse(url: string): { table: string; params: URLSearchParams } | null {
  const i = url.indexOf("/rest/v1/");
  if (i < 0) return null;
  const rest = url.slice(i + 9);
  const q = rest.indexOf("?");
  return { table: decodeURIComponent(q < 0 ? rest : rest.slice(0, q)), params: new URLSearchParams(q < 0 ? "" : rest.slice(q + 1)) };
}

function headersOf(init?: RequestInit, input?: RequestInfo | URL): Headers {
  const h = new Headers(input instanceof Request ? input.headers : undefined);
  new Headers(init?.headers).forEach((v, k) => h.set(k, v));
  return h;
}

/** The Supabase client's fetch. */
export async function offlineFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  const where = parse(url);
  // "Who am I?" with no connection: the signed-in person this device already
  // has. (Many screens ask before loading; offline that would fail them all.)
  if (!where && method === "GET" && /\/auth\/v1\/user(\?|$)/.test(url)) return whoAmI(input, init);
  // Sign-in, storage, functions: straight through.
  if (!where) return network(input, init);
  const headers = headersOf(init, input);

  if (method === "GET" || method === "HEAD") return read(input, init, url, method, where.table, headers);

  const body = typeof init?.body === "string" ? init.body : null;
  const queues = (QUEUE[where.table] ?? []).includes(method) && (QUEUE_ONLY[where.table]?.(body) ?? true);
  if (queues && user && (offline || !navigator.onLine || (await hasQueued(where.table)))) {
    return enqueue(where.table, method, url, headers, body);
  }
  try {
    const res = await network(input, init);
    if (res.ok && FOLLOW.has(where.table)) void follow(where.table, method, url, body);
    return res;
  } catch (e) {
    if (queues && user) return enqueue(where.table, method, url, headers, body);
    throw e;
  }
}

/** The signed-in person as this device has them, when the server can't be asked. */
function storedUser(): any | null {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) ?? "";
      if (!/^sb-.+-auth-token$/.test(k)) continue;
      const v = JSON.parse(localStorage.getItem(k) ?? "null");
      const s = v?.currentSession ?? v;
      if (s?.user?.id && s.user.id === user) return s.user;
    }
  } catch { /* nothing usable */ }
  return null;
}

async function whoAmI(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const kept = storedUser();
  const fromDevice = () => new Response(JSON.stringify(kept), { status: 200, headers: { "content-type": "application/json" } });
  if (kept && offline && !navigator.onLine) return fromDevice();
  try {
    return await network(input, init);
  } catch (e) {
    if (kept) return fromDevice();
    throw e;
  }
}

async function network(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    const res = await fetch(input, init);
    setOffline(false);
    return res;
  } catch (e) {
    setOffline(true);
    throw e;
  }
}

function readKey(method: string, url: string, headers: Headers): string {
  return [user, method, url, headers.get("accept") ?? "", headers.get("prefer") ?? "", headers.get("range") ?? ""].join("|");
}

async function read(input: RequestInfo | URL, init: RequestInit | undefined, url: string, method: string, table: string, headers: Headers): Promise<Response> {
  if (!user) return network(input, init);
  const key = readKey(method, url, headers);
  const fresh = network(input, init).then(async (res) => {
    if (res.ok) {
      const body = method === "HEAD" ? "" : await res.clone().text();
      if (body.length <= MAX_BODY) {
        const keep: Record<string, string> = {};
        ["content-type", "content-range"].forEach((h) => { const v = res.headers.get(h); if (v) keep[h] = v; });
        void putSaved({ key, user: user!, table, url, status: res.status, headers: keep, body, t: Date.now() });
      }
    }
    return res;
  });

  const saved = await getSaved(key);
  if (!saved) return withQueued(await fresh, table, url, method);

  const fromSaved = () => withQueued(new Response(saved.body || null, { status: saved.status, headers: saved.headers }), table, url, method);
  if (offline && !navigator.onLine) { fresh.catch(() => undefined); return fromSaved(); }
  // Online-looking but no answer in a few seconds (gym wifi that connects
  // to nothing): use the saved copy and let the real answer refresh it.
  let timer = 0;
  const slow = new Promise<"slow">((resolve) => { timer = window.setTimeout(() => resolve("slow"), SLOW_MS); });
  try {
    const first = await Promise.race([fresh, slow]);
    window.clearTimeout(timer);
    if (first === "slow") { fresh.catch(() => undefined); return fromSaved(); }
    return withQueued(first, table, url, method);
  } catch {
    window.clearTimeout(timer);
    return fromSaved();
  }
}

// ── Queued writes ────────────────────────────────────────────

async function hasQueued(table: string): Promise<boolean> {
  if (!pending) return false;
  return (await allOutgoing()).some((o) => o.user === user && o.table === table);
}

async function enqueue(table: string, method: string, url: string, headers: Headers, body: string | null): Promise<Response> {
  const keep: Record<string, string> = {};
  ["content-type", "prefer", "accept", "apikey"].forEach((h) => { const v = headers.get(h); if (v) keep[h] = v; });
  await run(OUTBOX, "readwrite", (s) => s.add({ user: user!, table, method, url, headers: keep, body, t: Date.now() } as Outgoing));
  await refreshPending();
  void follow(table, method, url, body);

  const prefer = headers.get("prefer") ?? "";
  const one = (headers.get("accept") ?? "").includes("vnd.pgrst.object");
  if (!prefer.includes("return=representation")) return new Response(null, { status: method === "POST" ? 201 : 204 });
  let rows: any[] = [];
  if (method === "POST") {
    const parsed = body ? JSON.parse(body) : [];
    rows = (Array.isArray(parsed) ? parsed : [parsed]).map((r) => ({ created_at: new Date().toISOString(), ...r }));
  } else if (method === "PATCH") {
    rows = (await savedRows(table, url)).map((r) => ({ ...r, ...(body ? JSON.parse(body) : {}) }));
  }
  return new Response(JSON.stringify(one ? rows[0] ?? null : rows), { status: method === "POST" ? 201 : 200, headers: { "content-type": "application/json" } });
}

let sending = false;
/** Sends queued writes, oldest first, for whoever's signed in. Stops at the first network failure. */
export async function sendQueued(): Promise<void> {
  if (sending || !user || !tokenProvider || (typeof navigator !== "undefined" && !navigator.onLine)) return;
  sending = true;
  try {
    const token = await tokenProvider().catch(() => null);
    if (!token) return;
    const list = (await allOutgoing()).filter((o) => o.user === user).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    for (const o of list) {
      let res: Response;
      try {
        res = await fetch(o.url, { method: o.method, headers: { ...o.headers, Authorization: `Bearer ${token}` }, body: o.body ?? undefined });
      } catch {
        setOffline(true);
        break;
      }
      setOffline(false);
      // 409: an insert that already made it on an earlier try.
      if (!res.ok && res.status !== 409) {
        console.error(`A change saved offline couldn't be sent (${o.method} ${o.table}): ${res.status} ${await res.text().catch(() => "")}`);
        if (res.status === 401) break;     // sign-in expired: try again once it's refreshed
      }
      await run(OUTBOX, "readwrite", (s) => s.delete(o.seq!)).catch(() => undefined);
    }
  } finally {
    sending = false;
    await refreshPending();
  }
}

// ── Keeping saved reads in step with writes ─────────────────

function filtersOf(params: URLSearchParams): Filters {
  const out: Filters = [];
  params.forEach((v, k) => {
    if (["select", "order", "limit", "offset", "on_conflict", "columns"].includes(k)) return;
    const m = /^(not\.)?(eq|in|is)\.(.*)$/s.exec(v);
    if (!m || m[1]) return;
    const op = m[2] as "eq" | "in" | "is";
    const vals = op === "in" ? m[3].replace(/^\(|\)$/g, "").split(",").map((x) => x.replace(/^"|"$/g, "")) : [m[3]];
    out.push({ col: k, op, vals });
  });
  return out;
}

/** True when a filter can't be checked here, so a write shouldn't be guessed at. */
function unsupported(params: URLSearchParams): boolean {
  let bad = false;
  params.forEach((v, k) => {
    if (["select", "order", "limit", "offset", "on_conflict", "columns"].includes(k)) return;
    if (!/^(eq|in|is)\./.test(v)) bad = true;
  });
  return bad;
}

function matches(row: any, filters: Filters): boolean {
  return filters.every((f) => {
    const v = row?.[f.col];
    if (f.op === "is") return f.vals[0] === "null" ? v == null : String(v) === f.vals[0];
    return f.vals.includes(v == null ? "null" : String(v));
  });
}

function applyOne(rows: any[], getParams: URLSearchParams, method: string, opParams: URLSearchParams, body: string | null): any[] {
  if (method === "POST") {
    const incoming = body ? JSON.parse(body) : [];
    const list = (Array.isArray(incoming) ? incoming : [incoming]).map((r: any) => ({ created_at: new Date().toISOString(), ...r }));
    const want = filtersOf(getParams);
    // An upsert ("on_conflict=practice_id,player_id") replaces the row it matches.
    const conflict = (opParams.get("on_conflict") ?? "").split(",").filter(Boolean);
    let out = [...rows];
    for (const r of list) {
      const i = r.id != null ? out.findIndex((x) => x?.id === r.id)
        : conflict.length ? out.findIndex((x) => x && conflict.every((c) => String(x[c]) === String(r[c])))
        : -1;
      if (i >= 0) out[i] = { ...out[i], ...r };
      else if (matches(r, want)) out.push(r);
    }
    const order = getParams.get("order");
    if (order) {
      const [col, dir] = order.split(",")[0].split(".");
      out = out.sort((a, b) => {
        const x = a?.[col], y = b?.[col];
        const c = x == null ? 1 : y == null ? -1 : x < y ? -1 : x > y ? 1 : 0;
        return dir === "desc" ? -c : c;
      });
    }
    return out;
  }
  if (unsupported(opParams)) return rows;
  const target = filtersOf(opParams);
  if (!target.length) return rows;
  if (method === "PATCH") {
    const patch = body ? JSON.parse(body) : {};
    return rows.map((r) => (matches(r, target) ? { ...r, ...patch } : r));
  }
  if (method === "DELETE") return rows.filter((r) => !matches(r, target));
  return rows;
}

function applyToBody(text: string, getParams: URLSearchParams, method: string, opUrl: string, body: string | null): string {
  if (!text) return text;
  try {
    const parsed = JSON.parse(text);
    const single = !Array.isArray(parsed);
    const rows = single ? (parsed == null ? [] : [parsed]) : parsed;
    const opParams = parse(opUrl)?.params ?? new URLSearchParams();
    const next = applyOne(rows, getParams, method, opParams, body);
    if (single) {
      // A single row only changes in place; an insert doesn't become it.
      if (method === "POST") return text;
      return JSON.stringify(next[0] ?? null);
    }
    return JSON.stringify(next);
  } catch {
    return text;
  }
}

/** A write that went out (or is queued): bring this person's saved reads of that table up to date. */
async function follow(table: string, method: string, url: string, body: string | null) {
  if (!user || !FOLLOW.has(table)) return;
  try {
    const list = (await allSaved()).filter((r) => r.user === user && r.table === table && r.body);
    for (const r of list) {
      const params = parse(r.url)?.params ?? new URLSearchParams();
      const next = applyToBody(r.body, params, method, url, body);
      if (next !== r.body) await putSaved({ ...r, body: next });
    }
  } catch { /* a saved copy that can't be updated just stays as it was */ }
}

/** Queued writes for this table, laid over a response so it shows them. */
async function withQueued(res: Response, table: string, url: string, method: string): Promise<Response> {
  if (method !== "GET" || !pending || !QUEUE[table] || !user) return res;
  const queued = (await allOutgoing()).filter((o) => o.user === user && o.table === table).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  if (!queued.length || !res.ok) return res;
  let text = await res.text();
  const params = parse(url)?.params ?? new URLSearchParams();
  for (const o of queued) text = applyToBody(text, params, o.method, o.url, o.body);
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => { headers[k] = v; });
  return new Response(text, { status: res.status, headers });
}

/** Rows of a table this device has saved that a write's filters pick out (for a queued update that asked for its rows back). */
async function savedRows(table: string, opUrl: string): Promise<any[]> {
  const target = filtersOf(parse(opUrl)?.params ?? new URLSearchParams());
  const seen = new Map<string, any>();
  for (const r of (await allSaved()).filter((x) => x.user === user && x.table === table)) {
    try {
      const parsed = JSON.parse(r.body);
      (Array.isArray(parsed) ? parsed : [parsed]).forEach((row: any) => { if (row?.id && matches(row, target)) seen.set(row.id, row); });
    } catch { /* skip */ }
  }
  return [...seen.values()];
}
