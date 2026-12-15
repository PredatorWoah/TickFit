// sw.js: the service worker. It makes TickFit work offline.
//
// How it works:
//   1. On install it downloads every file in APP_FILES into a cache.
//   2. For each request it asks the network first (so a new version shows up right away
//      when you are online) and falls back to the cache when the network is down or slow.
//      It asks with cache: 'no-cache' because GitHub Pages tells browsers to keep files for 10 minutes,
//      and without this a "fresh" request could quietly be answered from the browser's own HTTP cache.
//
// MAINTAINERS: when you ADD a file to the app, add it to APP_FILES below, and bump
// CACHE_VERSION when you want everyone's cache rebuilt. (vendor/pdfjs is deliberately NOT listed: it is
// big, so it is cached the first time someone uploads a PDF instead.) `node tests/check-sw.mjs` checks the list.

const CACHE_VERSION = 'tickfit-v33';
const NETWORK_TIMEOUT_MS = 3000;

const APP_FILES = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/styles.css',
  'css/arena.css',
  'css/deck.css',
  'css/bento.css',
  'css/glass.css',
  'js/glass.js',
  'fonts/archivo-latin-wdth-normal.woff2',
  'fonts/big-shoulders-display-latin-800-normal.woff2',
  'fonts/big-shoulders-display-latin-900-normal.woff2',
  'fonts/figtree-latin-500-normal.woff2',
  'fonts/figtree-latin-700-normal.woff2',
  'fonts/figtree-latin-800-normal.woff2',
  'fonts/fredoka-latin-wght-normal.woff2',
  'fonts/ibm-plex-mono-latin-600-normal.woff2',
  'fonts/ibm-plex-mono-latin-700-normal.woff2',
  'fonts/ibm-plex-sans-latin-500-normal.woff2',
  'fonts/ibm-plex-sans-latin-700-normal.woff2',
  'js/app.js',
  'js/backup.js',
  'js/aiassist.js',
  'js/backupui.js',
  'js/burn.js',
  'js/estimate.js',
  'js/lookup.js',
  'js/install.js',
  'js/backnav.js',
  'js/adjustui.js',
  'js/platform.js',
  'js/weight.js',
  'js/weightui.js',
  'js/widgetdata.js',
  'js/widgets.js',
  'js/photos.js',
  'js/autobackup.js',
  'js/restalert.js',
  'js/gym.js',
  'js/prui.js',
  'js/camera.js',
  'js/measure.js',
  'js/measureui.js',
  'js/share.js',
  'js/shareui.js',
  'js/shareimg.js',
  'js/sharecard.js',
  'js/groceries.js',
  'js/mealsui.js',
  'js/scanner.js',
  'js/reminders.js',
  'js/steps.js',
  'js/csv.js',
  'js/llm.js',
  'js/aisettings.js',
  'js/assistant.js',
  'js/assistantui.js',
  'vendor/qrcode/qrcode.js',
  'js/photosui.js',
  'js/build.js',
  'js/builtin.js',
  'js/claude.js',
  'js/builder.js',
  'js/ai.js',
  'js/dates.js',
  'js/dayview.js',
  'js/dom.js',
  'js/exercises.js',
  'js/extract.js',
  'js/foods.js',
  'js/gemini.js',
  'js/home.js',
  'js/tour.js',
  'js/versions.js',
  'js/docreader.js',
  'js/awake.js',
  'js/skipday.js',
  'js/stride.js',
  'js/strideui.js',
  'js/coach.js',
  'js/coachui.js',
  'js/updater.js',
  'js/updateui.js',
  'js/fx.js',
  'js/icons.js',
  'js/editor.js',
  'js/library.js',
  'js/libraryui.js',
  'js/lift.js',
  'js/logging.js',
  'js/meals.js',
  'js/merge.js',
  'js/mergeui.js',
  'js/more.js',
  'js/notes.js',
  'js/notesui.js',
  'js/pickui.js',
  'js/parser.js',
  'js/plans.js',
  'js/progress.js',
  'js/safety.js',
  'js/schedule.js',
  'js/sheet.js',
  'js/stats.js',
  'js/summary.js',
  'js/store.js',
  'js/theme.js',
  'js/theme-boot.js',
  'js/timer.js',
  'js/update.js',
  'js/workout.js',
  'data/sample-plan.json',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches
      .open(CACHE_VERSION)
      // cache: 'reload' skips the browser's HTTP cache so we never store a stale copy of a file
      .then((cache) => Promise.all(APP_FILES.map((f) => cache.add(new Request(f, { cache: 'reload' })))))
      .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  // Delete caches from older versions.
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  // Only handle our own GET requests. Anything else (like the Gemini API) goes straight to the network.
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;

  event.respondWith(networkFirst(req));
});

async function networkFirst(req) {
  const cache = await caches.open(CACHE_VERSION);
  try {
    const fresh = await withTimeout(fetch(req, { cache: 'no-cache' }), NETWORK_TIMEOUT_MS); // no-cache = ask the server if it changed (a cheap 304 when it did not)
    if (fresh.ok) cache.put(req, fresh.clone());
    return fresh;
  } catch {
    // Offline or slow: serve from the cache. Navigations fall back to the app page.
    const cached = (await cache.match(req, { ignoreSearch: true })) || (req.mode === 'navigate' ? await cache.match('index.html') : null);
    return cached || new Response('Offline and not cached yet.', { status: 503, headers: { 'Content-Type': 'text/plain' } });
  }
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e))
    );
  });
}
