// Quiz-Party: speichert die App auf dem Handy, damit sie wie eine App startet und auch offline öffnet
const CACHE = "quiz-app-v29";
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

// ---------- Meldung „neuer offener Raum“ (nur wer sie in der App eingeschaltet hat)
// Die Meldung selbst kommt ohne Inhalt; die Raumdaten holen wir hier frisch vom Vermittlungs-Server.
const SIGNAL = "https://quiz-party-signal.mirafel87.workers.dev";
const NT = {
  de: { t: "Offener Raum bei Quiz-Party", b: (r) => `${r.cat || "Allgemeinwissen"} · ${r.n}/${r.max} Spieler – jetzt mitspielen!`, g: "Gerade wurde ein offener Raum eröffnet – schau rein!" },
  en: { t: "Open room on Quiz-Party", b: (r) => `${r.cat || "General knowledge"} · ${r.n}/${r.max} players – join now!`, g: "Someone just opened a public room – take a look!" }
};
self.addEventListener("push", (e) => {
  const L = NT[String(self.navigator.language || "en").slice(0, 2)] || NT.en;
  e.waitUntil(fetch(SIGNAL + "/rooms", { cache: "no-store" }).then(r => r.json()).catch(() => ({})).then(d => {
    const r = ((d && d.rooms) || []).find(x => x.phase === "lobby" && x.n < x.max);
    return self.registration.showNotification(L.t, {
      body: r ? L.b(r) : L.g, tag: "room", renotify: true, icon: "icon-192.png", badge: "icon-192.png",
      data: { code: r ? String(r.code || "").replace(/[^A-Z0-9]/g, "") : "" }
    });
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const code = (e.notification.data || {}).code, url = self.registration.scope + (code ? "?join=" + code : "");
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    const w = list.find(c => c.url.startsWith(self.registration.scope));
    if (w && !code) return w.focus();
    return self.clients.openWindow(url);
  }));
});
