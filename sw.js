// Quiz-Party: speichert die App auf dem Handy, damit sie wie eine App startet und auch offline öffnet
const CACHE = "quiz-app-v12";
const CORE = ["./", "index.html", "fragen.js", "config.js", "manifest.json", "icon-192.png", "icon-512.png", "apple-touch-icon.png",
  "peerjs.min.js", "qrcode.js", "mqtt.min.js",
  "impressum.html", "datenschutz.html", "pro.html", "legal.css", "legal.js",
  "richtig.mp3", "falsch.mp3", "flipclock.mp3", "ticktack.mp3", "jeopardy.mp3"];

self.addEventListener("install", (e) => {
  // einzeln laden: fehlt eine Datei (z. B. eine MP3), klappt der Rest trotzdem
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(CORE.map(u => c.add(u).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith("quiz-app-") && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

function cacheable(url) {
  if (url.origin === self.location.origin) return !url.searchParams.has("nocache");
  if (url.hostname === "cdn.jsdelivr.net") return !/piper-wasm.*\.(data|wasm)$/.test(url.pathname);   // die großen Stimmen-Dateien speichert die App selbst
  return false;
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (!cacheable(url)) return;   // Gemini, Stimmen-Downloads, Verbindungsserver: nie anfassen
  const same = url.origin === self.location.origin;
  const isApp = same && /\/(index\.html)?$/.test(url.pathname);
  if (isApp) {
    // App-Seite: zuerst aus dem Netz (damit Updates sofort ankommen), offline aus dem Speicher
    e.respondWith(fetch(req, { cache: "no-cache" }).then(r => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put("index.html", copy)); } return r; })
      .catch(() => caches.match("index.html").then(r => r || caches.match("./"))));
    return;
  }
  if (same && (req.mode === "navigate" || /\/(config|fragen)\.js$/.test(url.pathname) || /\.html$/.test(url.pathname))) {
    // andere Seiten (Impressum …) und config.js: auch zuerst aus dem Netz, jeweils unter eigenem Namen gespeichert
    e.respondWith(fetch(req, { cache: "no-cache" }).then(r => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(url.pathname, copy)); } return r; })
      .catch(() => caches.match(url.pathname).then(r => r || caches.match(req, { ignoreSearch: true }))));
    return;
  }
  // alles andere: zuerst aus dem Speicher, sonst laden und merken
  e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(r => {
    if (r.ok || r.type === "opaque") { const copy = r.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return r;
  })));
});
