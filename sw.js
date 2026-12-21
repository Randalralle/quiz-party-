// Quiz-Party: speichert die App auf dem Handy, damit sie wie eine App startet und auch offline öffnet
const CACHE = "quiz-app-v105";
const CORE = ["./", "index.html", "fragen.js", "config.js", "manifest.json", "manifest-stack.json", "manifest-grid.json",
  "icon-stack-192.png", "icon-stack-180.png", "icon-stack-512.png", "icon-tile-192.png", "icon-tile-180.png", "icon-grid-192.png", "icon-grid-180.png",
  "peerjs.min.js", "qrcode.js", "jsqr.min.js", "mqtt.min.js",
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
  if (url.origin === self.location.origin) return !url.searchParams.has("nocache") && !/\/tut\/.*\.mp4$/.test(url.pathname);   // Videos: Browser lädt sie stückweise selbst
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
// Einladung von einem Quiz-Freund? Kennung und Geheimnis hat die App im Speicher „qp-meta“ hinterlegt.
const IT = {
  de: (n) => `${n} lädt dich zu Quiz-Party ein`, en: (n) => `${n} invites you to Quiz-Party`, pl: (n) => `${n} zaprasza cię do Quiz-Party`,
  ru: (n) => `${n} приглашает тебя в Quiz-Party`, es: (n) => `${n} te invita a Quiz-Party`, fr: (n) => `${n} t'invite à Quiz-Party`,
  it: (n) => `${n} ti invita a Quiz-Party`, tr: (n) => `${n} seni Quiz-Party'ye davet ediyor`
};
const MT = { de: (n) => `Nachricht von ${n}`, en: (n) => `Message from ${n}`, pl: (n) => `Wiadomość od ${n}`, ru: (n) => `Сообщение от ${n}`,
  es: (n) => `Mensaje de ${n}`, fr: (n) => `Message de ${n}`, it: (n) => `Messaggio da ${n}`, tr: (n) => `${n} kişisinden mesaj` };
async function friendMeta() { try { const c = await caches.open("qp-meta"), r = await c.match("/__qp_friend"); return r ? await r.json() : null; } catch (e) { return null; } }
// Ungelesene Chat-Nachricht nur ansehen (nicht bestätigen) – abgeholt wird sie in der App
async function friendMsg() {
  try {
    const m = await friendMeta(); if (!m) return null;
    const d = await (await fetch((m.signal || SIGNAL) + "/push/fmsgs", { method: "POST", body: JSON.stringify({ fid: m.fid, sec: m.sec }) })).json();
    const l = (d && d.msgs) || [];
    const x = l.filter(y => Date.now() - y.t < 10 * 60e3).pop();
    return x ? { x, n: l.filter(y => y.f === x.f).length } : null;
  } catch (e) { return null; }
}
async function friendInvite() {
  try {
    const c = await caches.open("qp-meta"), r = await c.match("/__qp_friend");
    if (!r) return null;
    const m = await r.json();
    const d = await (await fetch((m.signal || SIGNAL) + "/push/finbox", { method: "POST", body: JSON.stringify({ fid: m.fid, sec: m.sec }) })).json();
    return ((d && d.invites) || []).find(x => Date.now() - x.t < 10 * 60e3) || null;
  } catch (e) { return null; }
}
self.addEventListener("push", (e) => {
  const lang = String(self.navigator.language || "en").slice(0, 2);
  const L = NT[lang] || NT.en;
  e.waitUntil(friendInvite().then(async inv => {
    if (inv) return inv;
    const fm = await friendMsg();
    if (fm) { await self.registration.showNotification((MT[lang] || MT.en)(fm.x.n || "Quiz-Party"), { body: String(fm.x.x || "").slice(0, 140) + (fm.n > 1 ? ` (+${fm.n - 1})` : ""), tag: "msg-" + fm.x.f, renotify: true, icon: "icon-192.png", badge: "icon-192.png", data: { chat: String(fm.x.f || "").replace(/[^A-Za-z0-9_-]/g, "") } }); return "done"; }
    return null;
  }).then(inv => inv === "done" ? null : inv ? self.registration.showNotification((IT[lang] || IT.en)(inv.name || "Quiz-Party"), {
    body: inv.cat || "Quiz-Party", tag: "inv-" + inv.code, renotify: true, icon: "icon-192.png", badge: "icon-192.png",
    data: { code: String(inv.code || "").replace(/[^A-Z0-9]/g, "") }
  }) : fetch(SIGNAL + "/rooms", { cache: "no-store" }).then(r => r.json()).catch(() => ({})).then(d => {
    const r = ((d && d.rooms) || []).find(x => x.phase === "lobby" && x.n < x.max);
    return self.registration.showNotification(L.t, {
      body: r ? L.b(r) : L.g, tag: "room", renotify: true, icon: "icon-192.png", badge: "icon-192.png",
      data: { code: r ? String(r.code || "").replace(/[^A-Z0-9]/g, "") : "" }
    });
  })));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const dt = e.notification.data || {}, code = dt.code, chat = dt.chat, url = self.registration.scope + (code ? "?join=" + code : chat ? "?chat=" + chat : "");
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    const w = list.find(c => c.url.startsWith(self.registration.scope));
    if (w && !code && !chat) return w.focus();
    return self.clients.openWindow(url);
  }));
});
