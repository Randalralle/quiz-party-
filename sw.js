// Quiz-Party: speichert die App auf dem Handy, damit sie wie eine App startet und auch offline öffnet
const CACHE = "quiz-app-v2";
const CORE = ["./", "index.html", "manifest.json", "icon-192.png", "icon-512.png", "apple-touch-icon.png",
  "richtig.mp3", "falsch.mp3", "flipclock.mp3", "ticktack.mp3", "jeopardy.mp3",
  "https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js",
  "https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js",
  "https://cdn.jsdelivr.net/npm/mqtt@5.16.1/dist/mqtt.min.js"];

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
  return url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com";
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (!cacheable(url)) return;   // Gemini, Stimmen-Downloads, Verbindungsserver: nie anfassen
  const isPage = req.mode === "navigate" || (url.origin === self.location.origin && /\/(index\.html)?$/.test(url.pathname));
  if (isPage) {
    // Seite: zuerst aus dem Netz (damit Updates sofort ankommen), offline aus dem Speicher
    e.respondWith(fetch(req).then(r => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put("index.html", copy)); } return r; })
      .catch(() => caches.match("index.html").then(r => r || caches.match("./"))));
    return;
  }
  // alles andere: zuerst aus dem Speicher, sonst laden und merken
  e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(r => {
    if (r.ok || r.type === "opaque") { const copy = r.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return r;
  })));
});
