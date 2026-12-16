// public/sw.js
// Service worker: keeps the app on the device so it opens with no
// connection, and carries push notifications (via OneSignal).
//
// The app's files: every file of the current build (precache.json, written
// by vite.config.ts) is saved when this installs, and again whenever the app
// is opened online after a new deploy -- so the whole app is there offline,
// not just the screens that happened to be visited. The database side of
// offline (saved reads, queued changes) lives in src/lib/offlineFetch.ts.
//
//   Pages      -> network first (a fresh deploy always wins online); with no
//                 connection, or none within a few seconds, the saved app.
//   /assets/   -> saved copy first (their names change with every build).
//   Other files-> saved copy, refreshed in the background.
//   Database, sign-in, other sites -> not touched here.

// Push and notification clicks come from OneSignal's worker. If it can't
// load (no connection while this updates), offline use still works.
try {
  importScripts("https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.sw.js");
} catch (e) {
  console.warn("Notifications worker didn't load; offline use still works.", e);
}

const SHELL_PREFIX = "ww-shell-";
const FILES = "ww-files";
const PAGE_WAIT_MS = 4000;
const PUBLIC_FILES = ["/", "/index.html", "/manifest.json", "/icon192.png", "/icon512.png", "/logo.png", "/favicon-32.png", "/favicon.ico"];

/** Saves the current build's files, once per build. */
async function saveCurrentBuild() {
  let list;
  try {
    const res = await fetch("/precache.json", { cache: "no-store" });
    if (!res.ok) return;
    list = await res.json();
  } catch {
    return;
  }
  const name = SHELL_PREFIX + list.version;
  const cache = await caches.open(name);
  const have = await cache.keys();
  const wanted = [...PUBLIC_FILES, ...list.files];
  if (have.length >= wanted.length) return;
  // One at a time and forgiving: one missing file shouldn't leave the rest unsaved.
  await Promise.all(wanted.map(async (path) => {
    try {
      const r = await fetch(path, { cache: "no-store" });
      if (r.ok) await cache.put(path, r);
    } catch { /* try again next time */ }
  }));
  // Keep this build and the one before (a page still open on it may need its files).
  const shells = (await caches.keys()).filter((k) => k.startsWith(SHELL_PREFIX) && k !== name);
  const keepOne = shells.slice(-1);
  await Promise.all(shells.filter((k) => !keepOne.includes(k)).map((k) => caches.delete(k)));
}

self.addEventListener("install", (event) => {
  event.waitUntil(saveCurrentBuild());
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    // The old single cache from before this version.
    await caches.delete("ahs-winning-wall-v1");
    await self.clients.claim();
  })());
});

/** The newest saved copy of the app's page. */
async function savedPage() {
  const shells = (await caches.keys()).filter((k) => k.startsWith(SHELL_PREFIX)).reverse();
  for (const name of shells) {
    const c = await caches.open(name);
    const hit = (await c.match("/index.html")) || (await c.match("/"));
    if (hit) return hit;
  }
  return (await caches.match("/index.html")) || (await caches.match("/"));
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === "/sw.js" || url.pathname === "/precache.json") return;

  // A page: fresh when there's a connection, the saved app when there isn't.
  if (req.mode === "navigate") {
    event.respondWith((async () => {
      const fresh = fetch(req).then(async (res) => {
        if (res.ok) {
          const copy = res.clone();
          const shells = (await caches.keys()).filter((k) => k.startsWith(SHELL_PREFIX));
          const target = await caches.open(shells[shells.length - 1] || FILES);
          await target.put("/index.html", copy);
        }
        return res;
      });
      // Online: check for a new build's files in the background.
      event.waitUntil(fresh.then(() => saveCurrentBuild()).catch(() => undefined));
      const wait = new Promise((resolve) => setTimeout(() => resolve(null), PAGE_WAIT_MS));
      try {
        const first = await Promise.race([fresh, wait]);
        if (first) return first;
        const saved = await savedPage();
        return saved || (await fresh);
      } catch {
        const saved = await savedPage();
        if (saved) return saved;
        return new Response("<h1>No connection</h1><p>Open Winning Wall once with a connection so it can be used offline.</p>",
          { status: 503, headers: { "Content-Type": "text/html" } });
      }
    })());
    return;
  }

  // Build files: names change every build, so a saved copy is always right.
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith((async () => {
      const saved = await caches.match(req);
      if (saved) return saved;
      const res = await fetch(req);
      if (res.ok) {
        const copy = res.clone();
        caches.open(FILES).then((c) => c.put(req, copy));
      }
      return res;
    })());
    return;
  }

  // Everything else on this site (icons, logos): saved copy, refreshed quietly.
  event.respondWith((async () => {
    const saved = await caches.match(req);
    const fresh = fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(FILES).then((c) => c.put(req, copy)); }
      return res;
    });
    if (saved) { event.waitUntil(fresh.catch(() => undefined)); return saved; }
    return fresh;
  })());
});

// Push notifications and notification clicks are handled by the imported
// OneSignalSDK.sw.js above.
