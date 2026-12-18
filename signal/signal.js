// Quiz-Party Vermittlungs-Server (Cloudflare Worker + Durable Object)
// Spricht das PeerJS-Server-Protokoll: Handys melden sich mit ihrer ID an, der Server reicht
// die Verbindungsdaten (OFFER/ANSWER/CANDIDATE) zwischen ihnen weiter. Spieldaten laufen nicht hierüber.
// Gespeichert werden nur Tageszähler und – wer es einschaltet – die Push-Adresse des Browsers sowie für Quiz-Freunde eine anonyme Geräte-ID mit Spielername. Herzschläge beantwortet Cloudflare selbst, ohne den Server zu wecken.

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Cache-Control": "no-store" };
const ID_OK = /^[A-Za-z0-9_-]{1,64}$/;
const RELAY = new Set(["OFFER", "ANSWER", "CANDIDATE", "LEAVE", "EXPIRE"]);
const ROOM_TTL = 3 * 60 * 1000;   // so lange bleibt ein öffentlicher Raum ohne neue Meldung sichtbar
const HOST_PREFIX = "quizparty-zs-";   // Raum-IDs der App (Host)
// Statistik-Seite: nur mit Passwort (hier steht nur der SHA-256-Wert, nicht das Passwort)
const STATS_HASH = "6ffb56a918ff671700ade7dc6facbe4caaffd8f44d6048fde15c297f48f00e55";
const SITE = "https://quiz-party-47s.pages.dev/";
// Push-Meldungen „neuer offener Raum“: nur an bekannte Push-Dienste der Browser
const PUSH_OK = /^https:\/\/([a-z0-9.-]+\.)?(fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)\//;
const PUSH_GAP = 60 * 1000;   // höchstens eine Meldungsrunde pro Minute
const PUSH_BATCH = 40;        // pro Durchlauf (Cloudflare-Grenze für ausgehende Anfragen)
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// Kinderschutz im Chat: Links, Telefonnummern, E-Mail-Adressen und @Benutzernamen sind nicht erlaubt
// (gleiche Regeln wie in der App, damit niemand auf andere Apps gelockt werden kann)
function contactInfo(t) {
  const x = String(t || "").normalize("NFKC").toLowerCase();
  if (/(https?:|www\.|\b[a-z0-9-]+\s*(\.|\(dot\)|\[dot\]|\spunkt\s)\s*(com|de|net|org|io|me|ly|gg|app|link|ru|pl|tk|xyz|info|co|at|ch|eu|tv|to|cc|biz|online|site|club|uk|us|fr|it|es|tr|cn|jp)\b)/.test(x)) return true;
  if (/[^\s@]+\s*(@|\(at\)|\[at\])\s*[^\s@]+\.[a-z]{2,}/.test(x)) return true;
  if (/(^|[^\w])@[a-z0-9_.]{3,}/.test(x)) return true;
  const digits = x.replace(/[\s\-\/().+]/g, "").match(/\d{6,}/);
  return !!digits;
}
export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    const p = u.pathname.replace(/\/+$/, "");
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    if (p.endsWith("/peerjs/id")) return new Response(crypto.randomUUID(), { headers: { ...CORS, "Content-Type": "text/plain" } });
    if (p.endsWith("/peerjs/peers")) return new Response("[]", { headers: { ...CORS, "Content-Type": "application/json" } });
    if (p === "/rooms" || p === "/stats" || p.startsWith("/push/")) return env.HUB.get(env.HUB.idFromName("hub")).fetch(req);
    if (p.endsWith("/peerjs")) {
      if (req.headers.get("Upgrade") !== "websocket") return new Response("WebSocket erwartet", { status: 426, headers: CORS });
      if (!ID_OK.test(u.searchParams.get("id") || "") || !(u.searchParams.get("token") || "")) return new Response("bad id", { status: 400, headers: CORS });
      const hub = env.HUB.get(env.HUB.idFromName("hub"));
      return hub.fetch(req);
    }
    if (p === "" || p === "/peerjs-ok") return new Response("Quiz-Party Vermittlung läuft", { headers: { ...CORS, "Content-Type": "text/plain; charset=utf-8" } });
    return new Response("not found", { status: 404, headers: CORS });
  }
};

export class Hub {
  constructor(state) {
    this.state = state;
    this.sql = state.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS subs (ep TEXT PRIMARY KEY, lang TEXT, t INTEGER)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS pushq (ep TEXT PRIMARY KEY)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS busy (ep TEXT PRIMARY KEY, until INTEGER)");   // Gerät ist gerade im Spiel: keine Push-Meldungen
    this.sql.exec("CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)");
    // Quiz-Freunde: anonyme Geräte-ID + Geheimnis (nur als Hash), optional Push-Adresse; wer wen einladen darf; offene Einladungen
    this.sql.exec("CREATE TABLE IF NOT EXISTS fr (fid TEXT PRIMARY KEY, sec TEXT NOT NULL, ep TEXT, name TEXT, t INTEGER)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS fallow (owner TEXT NOT NULL, other TEXT NOT NULL, PRIMARY KEY (owner, other))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS finbox (fid TEXT NOT NULL, code TEXT NOT NULL, name TEXT, cat TEXT, t INTEGER, PRIMARY KEY (fid, code))");
    // Chat unter Quiz-Freunden: Briefkasten – Nachrichten liegen hier nur, bis das Empfänger-Gerät sie abgeholt hat (höchstens 7 Tage)
    this.sql.exec("CREATE TABLE IF NOT EXISTS fmsg (id INTEGER PRIMARY KEY AUTOINCREMENT, rcpt TEXT NOT NULL, sender TEXT NOT NULL, name TEXT, txt TEXT, t INTEGER)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS fmsg_rcpt ON fmsg (rcpt, id)");
    try { this.sql.exec("ALTER TABLE fmsg ADD COLUMN lang TEXT"); } catch (e) {}
    try { this.sql.exec("ALTER TABLE fr ADD COLUMN nochat INTEGER"); } catch (e) {}
    try { this.sql.exec("ALTER TABLE fr ADD COLUMN quiet INTEGER"); } catch (e) {}   // Ruhe-Modus: bis zu diesem Zeitpunkt keine Chat-Nachrichten   // Gerät unter 16: keine Chat-Nachrichten   // Sprache des Absenders (für die Übersetzung beim Empfänger)
    this.sql.exec("CREATE TABLE IF NOT EXISTS stats (day TEXT NOT NULL, k TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, k))");
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"HEARTBEAT"}', '{"type":"HEARTBEAT"}'));
  }
  count(k) {
    try { this.sql.exec("INSERT INTO stats (day, k, n) VALUES (?, ?, 1) ON CONFLICT (day, k) DO UPDATE SET n = n + 1", new Date().toISOString().slice(0, 10), k); } catch (e) {}
  }
  rooms() {
    const out = [];
    for (const w of this.state.getWebSockets()) {
      const a = w.deserializeAttachment() || {};
      if (!a.pub || !a.id || !a.id.startsWith(HOST_PREFIX)) continue;
      if (Date.now() - (a.pub.seen || a.pub.since || 0) > ROOM_TTL) continue;   // Host meldet sich nicht mehr (Handy schläft, Verbindung hängt)
      out.push(Object.assign({ code: a.id.slice(HOST_PREFIX.length) }, a.pub));
    }
    return out.sort((x, y) => (x.phase === "lobby" ? 0 : 1) - (y.phase === "lobby" ? 0 : 1) || y.since - x.since);
  }
  async fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === "/rooms") return new Response(JSON.stringify({ rooms: this.rooms().map(({ since, seen, ...r }) => r) }), { headers: { ...CORS, "Content-Type": "application/json" } });
    if (u.pathname === "/stats") return this.stats(u);
    if (u.pathname.startsWith("/push/")) return this.push(req, u);
    const id = u.searchParams.get("id"), token = String(u.searchParams.get("token") || "").slice(0, 64);
    const [client, server] = Object.values(new WebSocketPair());
    let taken = false, reconnect = false;
    for (const w of this.state.getWebSockets("id:" + id)) {
      const a = w.deserializeAttachment() || {};
      if (a.token === token) { reconnect = true; try { w.close(1000, "replaced"); } catch (e) {} }   // dasselbe Handy meldet sich neu an
      else taken = true;
    }
    if (!taken && !reconnect && !id.startsWith("chk-")) this.count(id.startsWith(HOST_PREFIX) ? "rooms" : "joins");
    if (taken) {
      this.state.acceptWebSocket(server, ["rejected"]);
      server.send(JSON.stringify({ type: "ID-TAKEN", payload: { msg: "ID is taken" } }));
      server.close(1008, "ID is taken");
    } else {
      this.state.acceptWebSocket(server, ["id:" + id]);
      server.serializeAttachment({ id, token });
      server.send(JSON.stringify({ type: "OPEN" }));
    }
    return new Response(null, { status: 101, webSocket: client });
  }
  async webSocketMessage(ws, msg) {
    if (typeof msg !== "string" || msg.length > 100000) return;
    let m; try { m = JSON.parse(msg); } catch (e) { return; }
    if (m && m.type === "ROOM") return this.room(ws, m.payload);
    if (!m || !RELAY.has(m.type) || typeof m.dst !== "string" || !ID_OK.test(m.dst)) return;
    const me = (ws.deserializeAttachment() || {}).id;
    if (!me) return;
    const targets = this.state.getWebSockets("id:" + m.dst);
    if (targets.length) {
      const out = JSON.stringify({ type: m.type, src: me, dst: m.dst, payload: m.payload });
      for (const t of targets) { try { t.send(out); } catch (e) {} }
    } else if (m.type === "OFFER") {
      try { ws.send(JSON.stringify({ type: "EXPIRE", src: m.dst })); } catch (e) {}   // Gegenüber nicht da
    }
  }
  // Öffentlicher Raum: der Host meldet Eckdaten (Kategorie, Sprache, Spielerzahl, Phase) – nur wenn er es angehakt hat
  async room(ws, p) {
    const a = ws.deserializeAttachment() || {};
    if (!a.id || !a.id.startsWith(HOST_PREFIX)) return;
    const str = (v, n) => String(v == null ? "" : v).replace(/[<>]/g, "").slice(0, n);
    const num = (v) => Math.max(0, Math.min(99, Number(v) || 0));
    if (p && typeof p === "object") {
      if (!a.pub) this.count("public");
      a.pub = { cat: str(p.cat, 40), lang: str(p.lang, 5), n: num(p.n), max: num(p.max), phase: p.phase === "game" ? "game" : "lobby", since: (a.pub && a.pub.since) || Date.now(), seen: Date.now() };
      if (typeof p.me === "string") a.me = p.me.slice(0, 600);
      if (!a.told && a.pub.phase === "lobby") { a.told = 1; ws.serializeAttachment(a); return this.announce(a.me || ""); }
    } else delete a.pub;
    ws.serializeAttachment(a);
  }
  // ---------- Push: Anmelden/Abmelden, Schlüssel, Versand ohne Inhalt (der Browser holt sich die Raumliste selbst)
  kvGet(k) { const r = this.sql.exec("SELECT v FROM kv WHERE k = ?", k).toArray()[0]; return r ? r.v : null; }
  kvSet(k, v) { this.sql.exec("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", k, String(v)); }
  async vapid() {
    if (this._vapid) return this._vapid;
    let j = this.kvGet("vapid");
    if (!j) {
      const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
      j = JSON.stringify({ priv: await crypto.subtle.exportKey("jwk", kp.privateKey), pub: b64u(await crypto.subtle.exportKey("raw", kp.publicKey)) });
      this.kvSet("vapid", j);
    }
    const o = JSON.parse(j);
    this._vapid = { pub: o.pub, key: await crypto.subtle.importKey("jwk", o.priv, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]) };
    return this._vapid;
  }
  async push(req, u) {
    const J = (o, st) => new Response(JSON.stringify(o), { status: st || 200, headers: { ...CORS, "Content-Type": "application/json" } });
    if (u.pathname === "/push/key") return J({ key: (await this.vapid()).pub });
    if (req.method !== "POST") return J({ error: "POST" }, 405);
    let b; try { b = JSON.parse((await req.text()).slice(0, 12000)); } catch (e) { return J({ error: "json" }, 400); }
    if (u.pathname.startsWith("/push/f")) return this.friends(u.pathname, b || {}, J);
    const ep = String((b && b.endpoint) || "");
    if (!PUSH_OK.test(ep) || ep.length > 600) return J({ error: "endpoint" }, 400);
    if (u.pathname === "/push/sub") {
      const n = this.sql.exec("SELECT COUNT(*) AS n FROM subs").toArray()[0].n;
      if (n > 20000) return J({ error: "full" }, 503);
      this.sql.exec("INSERT INTO subs (ep, lang, t) VALUES (?, ?, ?) ON CONFLICT (ep) DO UPDATE SET lang = excluded.lang, t = excluded.t", ep, String(b.lang || "").slice(0, 5), Date.now());
      return J({ ok: true });
    }
    if (u.pathname === "/push/busy") {
      const until = Math.min(Date.now() + 10 * 60e3, Math.max(0, Number(b.until) || 0));
      if (until > Date.now()) this.sql.exec("INSERT INTO busy (ep, until) VALUES (?, ?) ON CONFLICT (ep) DO UPDATE SET until = excluded.until", ep, until);
      else this.sql.exec("DELETE FROM busy WHERE ep = ?", ep);
      return J({ ok: true });
    }
    if (u.pathname === "/push/unsub") { this.sql.exec("DELETE FROM subs WHERE ep = ?", ep); this.sql.exec("DELETE FROM pushq WHERE ep = ?", ep); return J({ ok: true }); }
    return J({ error: "?" }, 404);
  }
  // ---------- Quiz-Freunde: Einladungen in offene Räume
  // Jedes Gerät hat eine zufällige ID und ein Geheimnis. Einladen darf A nur B, wenn B A als Freund gespeichert hat
  // (B hat dann mit A gespielt). Gespeichert werden keine Telefonnummern, nur die anonyme ID, der Spielername und ggf. die Push-Adresse.
  async friends(path, b, J) {
    const FID = /^[A-Za-z0-9_-]{16,40}$/;
    const fid = String(b.fid || ""), sec = String(b.sec || "");
    if (!FID.test(fid) || sec.length < 20 || sec.length > 80) return J({ error: "id" }, 400);
    const h = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sec))), x => x.toString(16).padStart(2, "0")).join("");
    const row = this.sql.exec("SELECT sec, name FROM fr WHERE fid = ?", fid).toArray()[0];
    if (row && row.sec !== h) return J({ error: "auth" }, 403);
    const now = Date.now(), str = (v, n) => String(v == null ? "" : v).replace(/[<>]/g, "").trim().slice(0, n);
    if (path === "/push/freg") {
      if (!row && this.sql.exec("SELECT COUNT(*) AS n FROM fr").toArray()[0].n > 50000) return J({ error: "full" }, 503);
      const ep = String(b.endpoint || "");
      const epOk = PUSH_OK.test(ep) && ep.length <= 600 ? ep : null;
      this.sql.exec("INSERT INTO fr (fid, sec, ep, name, t, nochat) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (fid) DO UPDATE SET ep = excluded.ep, name = excluded.name, t = excluded.t, nochat = excluded.nochat", fid, h, epOk, str(b.name, 20), now, b.nochat ? 1 : 0);
      if (b.nochat) this.sql.exec("DELETE FROM fmsg WHERE rcpt = ?", fid);
      if (Array.isArray(b.allow)) {
        this.sql.exec("DELETE FROM fallow WHERE owner = ?", fid);
        for (const o of b.allow.slice(0, 300)) if (FID.test(String(o)) && o !== fid) this.sql.exec("INSERT OR IGNORE INTO fallow (owner, other) VALUES (?, ?)", fid, String(o));
      }
      if (Math.random() < 0.02) {   // ab und zu aufräumen: Einladungen nach 1 Stunde, Geräte nach einem Jahr ohne Lebenszeichen
        this.sql.exec("DELETE FROM finbox WHERE t < ?", now - 3600e3);
        this.sql.exec("DELETE FROM fmsg WHERE t < ?", now - 7 * 864e5);
        const old = this.sql.exec("SELECT fid FROM fr WHERE t < ?", now - 180 * 864e5).toArray().map(r => r.fid);
        for (const o of old) { this.sql.exec("DELETE FROM fr WHERE fid = ?", o); this.sql.exec("DELETE FROM fallow WHERE owner = ? OR other = ?", o, o); this.sql.exec("DELETE FROM finbox WHERE fid = ?", o); this.sql.exec("DELETE FROM fmsg WHERE rcpt = ? OR sender = ?", o, o); }
      }
      return J({ ok: true });
    }
    if (!row) return J({ error: "unknown" }, 404);
    if (path === "/push/fdel") {
      this.sql.exec("DELETE FROM fr WHERE fid = ?", fid); this.sql.exec("DELETE FROM fallow WHERE owner = ? OR other = ?", fid, fid); this.sql.exec("DELETE FROM finbox WHERE fid = ?", fid); this.sql.exec("DELETE FROM fmsg WHERE rcpt = ? OR sender = ?", fid, fid);
      return J({ ok: true });
    }
    if (path === "/push/finbox") {
      // nur Einladungen zu Räumen, deren Host noch verbunden ist – ist der Raum zu, verschwindet die Meldung beim Empfänger
      const list = this.sql.exec("SELECT code, name, cat, t FROM finbox WHERE fid = ? AND t > ? ORDER BY t DESC LIMIT 10", fid, now - 30 * 60e3).toArray()
        .filter(x => this.state.getWebSockets("id:" + HOST_PREFIX + x.code).length > 0);
      return J({ invites: list });
    }
    if (path === "/push/finv") {
      const code = String(b.code || "").replace(/[^A-Z0-9]/g, "").slice(0, 8);
      if (code.length < 4 || !Array.isArray(b.to)) return J({ error: "bad" }, 400);
      // Schutz vor Missbrauch: höchstens 60 Empfänger pro Stunde und Gerät
      const rk = "rl:" + fid, rl = JSON.parse(this.kvGet(rk) || "[]").filter(x => x > now - 3600e3);
      const to = [...new Set(b.to.map(String))].filter(x => FID.test(x) && x !== fid).slice(0, Math.min(40, Math.max(0, 60 - rl.length)));
      if (!to.length) return J({ error: "limit" }, 429);
      const name = str(b.name, 20) || row.name || "", cat = str(b.cat, 40), eps = [];
      let sent = 0;
      for (const x of to) {
        if (!this.sql.exec("SELECT 1 FROM fallow WHERE owner = ? AND other = ?", x, fid).toArray().length) continue;   // hat mich nicht als Freund
        const r = this.sql.exec("SELECT ep FROM fr WHERE fid = ?", x).toArray()[0];
        if (!r) continue;
        this.sql.exec("INSERT INTO finbox (fid, code, name, cat, t) VALUES (?, ?, ?, ?, ?) ON CONFLICT (fid, code) DO UPDATE SET name = excluded.name, cat = excluded.cat, t = excluded.t", x, code, name, cat, now);
        rl.push(now); sent++;
        if (r.ep) eps.push(r.ep);
      }
      this.kvSet(rk, JSON.stringify(rl));
      if (eps.length) await this.sendPush(eps, "invite");
      return J({ ok: true, sent });
    }
    if (path === "/push/fquiet") {
      const until = Math.min(now + 400 * 864e5, Math.max(0, Math.floor(Number(b.until) || 0)));
      this.sql.exec("UPDATE fr SET quiet = ? WHERE fid = ?", until > now ? until : null, fid);
      return J({ ok: true });
    }
    if (path === "/push/fstat") {
      // Ruhe-Modus der Freunde – nur von Geräten, die mich selbst als Freund gespeichert haben
      const out = {};
      for (const x of (Array.isArray(b.ids) ? b.ids : []).slice(0, 200).map(String)) {
        if (!FID.test(x) || !this.sql.exec("SELECT 1 FROM fallow WHERE owner = ? AND other = ?", x, fid).toArray().length) continue;
        const q = (this.sql.exec("SELECT quiet FROM fr WHERE fid = ?", x).toArray()[0] || {}).quiet;
        if (q && q > now) out[x] = q;
      }
      return J({ quiet: out });
    }
    if (path === "/push/fsend") {
      const to = String(b.to || ""), txt = String(b.text || "").replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "").trim().slice(0, 500);
      if (!FID.test(to) || to === fid || !txt) return J({ error: "bad" }, 400);
      if (contactInfo(txt)) return J({ error: "contact" }, 400);   // Kinderschutz: keine Links, Telefonnummern, E-Mail-Adressen, @Namen
      if (row.nochat) return J({ error: "nochat" }, 403);
      // nur unter gegenseitigen Quiz-Freunden: beide müssen sich gespeichert haben
      if (!this.sql.exec("SELECT 1 FROM fallow WHERE owner = ? AND other = ?", to, fid).toArray().length || !this.sql.exec("SELECT 1 FROM fallow WHERE owner = ? AND other = ?", fid, to).toArray().length) return J({ error: "notfriend" }, 403);
      const rk = "rm:" + fid, rl = JSON.parse(this.kvGet(rk) || "[]").filter(x => x > now - 3600e3);
      if (rl.length >= 120) return J({ error: "limit" }, 429);   // höchstens 120 Nachrichten pro Stunde und Gerät
      const r = this.sql.exec("SELECT ep, nochat, quiet FROM fr WHERE fid = ?", to).toArray()[0];
      if (!r) return J({ error: "notfriend" }, 403);
      if (r.quiet && r.quiet > now) return J({ error: "quiet", until: r.quiet }, 403);
      if (r.nochat) return J({ error: "nochat" }, 403);
      if (this.sql.exec("SELECT COUNT(*) AS n FROM fmsg WHERE rcpt = ?", to).toArray()[0].n >= 300) return J({ error: "full" }, 429);
      const lang = /^[a-z]{2}$/.test(String(b.lang || "")) ? String(b.lang) : null;
      this.sql.exec("INSERT INTO fmsg (rcpt, sender, name, txt, t, lang) VALUES (?, ?, ?, ?, ?, ?)", to, fid, str(b.name, 20) || row.name || "", txt, now, lang);
      rl.push(now); this.kvSet(rk, JSON.stringify(rl));
      if (r.ep) await this.sendPush([r.ep], "msg");
      return J({ ok: true, t: now });
    }
    if (path === "/push/fmsgs") {
      // ack: alles bis zu dieser Nummer ist auf dem Gerät gespeichert und wird hier gelöscht
      const ack = Math.floor(Number(b.ack) || 0);
      if (ack > 0) this.sql.exec("DELETE FROM fmsg WHERE rcpt = ? AND id <= ?", fid, ack);
      const list = this.sql.exec("SELECT id, sender AS f, name AS n, txt AS x, t, lang AS l FROM fmsg WHERE rcpt = ? ORDER BY id LIMIT 100", fid).toArray();
      return J({ msgs: list });
    }
    return J({ error: "?" }, 404);
  }
  // Push ohne Inhalt an die angegebenen Adressen (der Browser holt die Details selbst ab)
  async sendPush(eps, topic) {
    const now0 = Date.now();
    if (Math.random() < 0.05) this.sql.exec("DELETE FROM busy WHERE until < ?", now0);
    eps = eps.filter(ep => !this.sql.exec("SELECT 1 FROM busy WHERE ep = ? AND until > ?", ep, now0).toArray().length);
    if (!eps.length) return;
    const v = await this.vapid(), jwt = {}, enc = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));
    await Promise.all(eps.map(async (ep) => {
      try {
        const aud = new URL(ep).origin;
        if (!jwt[aud]) {
          const data = enc({ typ: "JWT", alg: "ES256" }) + "." + enc({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SITE });
          jwt[aud] = data + "." + b64u(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, v.key, new TextEncoder().encode(data)));
        }
        const r = await fetch(ep, { method: "POST", headers: { TTL: "900", Urgency: "high", Topic: topic, Authorization: `vapid t=${jwt[aud]}, k=${v.pub}`, "Content-Length": "0" } });
        if (r.status === 404 || r.status === 410) { this.sql.exec("DELETE FROM subs WHERE ep = ?", ep); this.sql.exec("UPDATE fr SET ep = NULL WHERE ep = ?", ep); }   // Abo gibt es nicht mehr
      } catch (e) {}
    }));
  }
  async announce(me) {
    const now = Date.now();
    if (now - Number(this.kvGet("lastPush") || 0) < PUSH_GAP) return;
    this.kvSet("lastPush", now);
    this.sql.exec("DELETE FROM subs WHERE t < ?", now - 180 * 864e5);   // nach einem halben Jahr ohne Lebenszeichen vergessen
    this.sql.exec("INSERT OR IGNORE INTO pushq (ep) SELECT ep FROM subs WHERE ep != ?", me);
    if (this.sql.exec("SELECT 1 FROM pushq LIMIT 1").toArray().length && !(await this.state.storage.getAlarm())) await this.state.storage.setAlarm(Date.now() + 50);
  }
  async alarm() {
    const batch = this.sql.exec("SELECT ep FROM pushq LIMIT ?", PUSH_BATCH).toArray().map(r => r.ep);
    for (const ep of batch) this.sql.exec("DELETE FROM pushq WHERE ep = ?", ep);
    if (batch.length) await this.sendPush(batch, "room");
    if (this.sql.exec("SELECT 1 FROM pushq LIMIT 1").toArray().length) await this.state.storage.setAlarm(Date.now() + 100);
  }
  async stats(u) {
    const k = u.searchParams.get("k") || "";
    const h = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(k))), b => b.toString(16).padStart(2, "0")).join("");
    if (h !== STATS_HASH) return new Response("Kein Zugriff", { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    let hosts = 0, players = 0;
    for (const w of this.state.getWebSockets()) { const a = w.deserializeAttachment() || {}; if (!a.id) continue; if (a.id.startsWith(HOST_PREFIX)) hosts++; else players++; }
    const rows = this.sql.exec("SELECT day, k, n FROM stats WHERE day >= ? ORDER BY day DESC", new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10)).toArray();
    const days = {}; for (const r of rows) (days[r.day] = days[r.day] || {})[r.k] = r.n;
    const tot = (k, d) => Object.entries(days).filter(([day]) => day >= new Date(Date.now() - d * 864e5).toISOString().slice(0, 10)).reduce((s, [, v]) => s + (v[k] || 0), 0);
    const esc = (t) => String(t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
    const pub = this.rooms();
    const html = `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="30"><meta name="robots" content="noindex">
<title>Quiz-Party Statistik</title><style>body{font-family:system-ui,sans-serif;background:#12162b;color:#eef;margin:0;padding:16px;max-width:640px;margin:auto}h1{font-size:22px}h2{font-size:17px;margin-top:22px}
.k{display:grid;grid-template-columns:1fr 1fr;gap:10px}.b{background:#1d2342;border-radius:14px;padding:12px}.b b{font-size:28px;display:block}.s{color:#aab;font-size:13px}
table{width:100%;border-collapse:collapse;font-size:14px}td,th{padding:6px;border-bottom:1px solid #2a3160;text-align:right}td:first-child,th:first-child{text-align:left}
a.j{display:inline-block;background:#f5c518;color:#111;padding:6px 12px;border-radius:10px;text-decoration:none;font-weight:700}</style></head><body>
<h1>Quiz-Party Statistik</h1><div class="s">aktualisiert sich alle 30 Sekunden · ${esc(new Date().toISOString().slice(0, 16).replace("T", " "))} UTC</div>
<h2>Gerade aktiv</h2><div class="k"><div class="b"><b>${hosts}</b>offene Räume</div><div class="b"><b>${players}</b>verbundene Mitspieler</div></div>
<h2>Öffentliche Räume (${pub.length})</h2>${pub.length ? `<table><tr><th>Raum</th><th>Thema</th><th>Spieler</th><th></th></tr>${pub.map(r => `<tr><td>${esc(r.code)}<br><span class="s">${esc(r.lang)} · ${r.phase === "lobby" ? "wartet" : "läuft"}</span></td><td>${esc(r.cat)}</td><td>${r.n}/${r.max}</td><td><a class="j" href="${SITE}?join=${encodeURIComponent(r.code)}">Beitreten</a></td></tr>`).join("")}</table>` : `<div class="s">Gerade keiner.</div>`}
<h2>Benachrichtigungen</h2><div class="k"><div class="b"><b>${this.sql.exec("SELECT COUNT(*) AS n FROM subs").toArray()[0].n}</b>Geräte mit Meldung bei neuen offenen Räumen</div></div>
<h2>Summen</h2><div class="k"><div class="b"><b>${tot("rooms", 0)}</b>Räume heute<div class="s">${tot("joins", 0)} Mitspieler-Beitritte</div></div><div class="b"><b>${tot("rooms", 6)}</b>Räume 7 Tage<div class="s">${tot("joins", 6)} Beitritte</div></div>
<div class="b"><b>${tot("rooms", 29)}</b>Räume 30 Tage<div class="s">${tot("joins", 29)} Beitritte</div></div><div class="b"><b>${tot("public", 29)}</b>öffentliche Räume 30 Tage</div></div>
<h2>Pro Tag</h2><table><tr><th>Tag</th><th>Räume</th><th>Beitritte</th><th>öffentlich</th></tr>${Object.keys(days).sort().reverse().map(d => `<tr><td>${d}</td><td>${days[d].rooms || 0}</td><td>${days[d].joins || 0}</td><td>${days[d].public || 0}</td></tr>`).join("") || `<tr><td colspan="4">noch keine Daten</td></tr>`}</table>
<p class="s">Gezählt werden Räume und Beitritte über den Internet-Modus. Spiele im Android-Modus „Ohne Internet“ laufen ohne Server und tauchen hier nicht auf. Es werden keine persönlichen Daten gespeichert, nur Zahlen pro Tag.</p></body></html>`;
    return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }
  async webSocketClose(ws, code, reason) { try { ws.close(code, reason); } catch (e) {} }
  async webSocketError(ws) { try { ws.close(1011, "error"); } catch (e) {} }
}
