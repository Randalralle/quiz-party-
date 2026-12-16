// Quiz-Party Vermittlungs-Server (Cloudflare Worker + Durable Object)
// Spricht das PeerJS-Server-Protokoll: Handys melden sich mit ihrer ID an, der Server reicht
// die Verbindungsdaten (OFFER/ANSWER/CANDIDATE) zwischen ihnen weiter. Spieldaten laufen nicht hierüber.
// Es wird nichts gespeichert. Herzschläge beantwortet Cloudflare selbst, ohne den Server zu wecken.

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS", "Cache-Control": "no-store" };
const ID_OK = /^[A-Za-z0-9_-]{1,64}$/;
const RELAY = new Set(["OFFER", "ANSWER", "CANDIDATE", "LEAVE", "EXPIRE"]);
const HOST_PREFIX = "quizparty-zs-";   // Raum-IDs der App (Host)
// Statistik-Seite: nur mit Passwort (hier steht nur der SHA-256-Wert, nicht das Passwort)
const STATS_HASH = "6ffb56a918ff671700ade7dc6facbe4caaffd8f44d6048fde15c297f48f00e55";
const SITE = "https://quiz-party-47s.pages.dev/";

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    const p = u.pathname.replace(/\/+$/, "");
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    if (p.endsWith("/peerjs/id")) return new Response(crypto.randomUUID(), { headers: { ...CORS, "Content-Type": "text/plain" } });
    if (p.endsWith("/peerjs/peers")) return new Response("[]", { headers: { ...CORS, "Content-Type": "application/json" } });
    if (p === "/rooms" || p === "/stats") return env.HUB.get(env.HUB.idFromName("hub")).fetch(req);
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
      if (a.pub && a.id && a.id.startsWith(HOST_PREFIX)) out.push(Object.assign({ code: a.id.slice(HOST_PREFIX.length) }, a.pub));
    }
    return out.sort((x, y) => (x.phase === "lobby" ? 0 : 1) - (y.phase === "lobby" ? 0 : 1) || y.since - x.since);
  }
  async fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === "/rooms") return new Response(JSON.stringify({ rooms: this.rooms().map(({ since, ...r }) => r) }), { headers: { ...CORS, "Content-Type": "application/json" } });
    if (u.pathname === "/stats") return this.stats(u);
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
  room(ws, p) {
    const a = ws.deserializeAttachment() || {};
    if (!a.id || !a.id.startsWith(HOST_PREFIX)) return;
    const str = (v, n) => String(v == null ? "" : v).replace(/[<>]/g, "").slice(0, n);
    const num = (v) => Math.max(0, Math.min(99, Number(v) || 0));
    if (p && typeof p === "object") {
      if (!a.pub) this.count("public");
      a.pub = { cat: str(p.cat, 40), lang: str(p.lang, 5), n: num(p.n), max: num(p.max), phase: p.phase === "game" ? "game" : "lobby", since: (a.pub && a.pub.since) || Date.now() };
    } else delete a.pub;
    ws.serializeAttachment(a);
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
<h2>Summen</h2><div class="k"><div class="b"><b>${tot("rooms", 0)}</b>Räume heute<div class="s">${tot("joins", 0)} Mitspieler-Beitritte</div></div><div class="b"><b>${tot("rooms", 6)}</b>Räume 7 Tage<div class="s">${tot("joins", 6)} Beitritte</div></div>
<div class="b"><b>${tot("rooms", 29)}</b>Räume 30 Tage<div class="s">${tot("joins", 29)} Beitritte</div></div><div class="b"><b>${tot("public", 29)}</b>öffentliche Räume 30 Tage</div></div>
<h2>Pro Tag</h2><table><tr><th>Tag</th><th>Räume</th><th>Beitritte</th><th>öffentlich</th></tr>${Object.keys(days).sort().reverse().map(d => `<tr><td>${d}</td><td>${days[d].rooms || 0}</td><td>${days[d].joins || 0}</td><td>${days[d].public || 0}</td></tr>`).join("") || `<tr><td colspan="4">noch keine Daten</td></tr>`}</table>
<p class="s">Gezählt werden Räume und Beitritte über den Internet-Modus. Spiele im Android-Modus „Ohne Internet“ laufen ohne Server und tauchen hier nicht auf. Es werden keine persönlichen Daten gespeichert, nur Zahlen pro Tag.</p></body></html>`;
    return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }
  async webSocketClose(ws, code, reason) { try { ws.close(code, reason); } catch (e) {} }
  async webSocketError(ws) { try { ws.close(1011, "error"); } catch (e) {} }
}
