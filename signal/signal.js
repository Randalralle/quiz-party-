// Quiz-Party Vermittlungs-Server (Cloudflare Worker + Durable Object)
// Spricht das PeerJS-Server-Protokoll: Handys melden sich mit ihrer ID an, der Server reicht
// die Verbindungsdaten (OFFER/ANSWER/CANDIDATE) zwischen ihnen weiter. Spieldaten laufen nicht hierüber.
// Es wird nichts gespeichert. Herzschläge beantwortet Cloudflare selbst, ohne den Server zu wecken.

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS", "Cache-Control": "no-store" };
const ID_OK = /^[A-Za-z0-9_-]{1,64}$/;
const RELAY = new Set(["OFFER", "ANSWER", "CANDIDATE", "LEAVE", "EXPIRE"]);

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    const p = u.pathname.replace(/\/+$/, "");
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    if (p.endsWith("/peerjs/id")) return new Response(crypto.randomUUID(), { headers: { ...CORS, "Content-Type": "text/plain" } });
    if (p.endsWith("/peerjs/peers")) return new Response("[]", { headers: { ...CORS, "Content-Type": "application/json" } });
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
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"HEARTBEAT"}', '{"type":"HEARTBEAT"}'));
  }
  async fetch(req) {
    const u = new URL(req.url);
    const id = u.searchParams.get("id"), token = String(u.searchParams.get("token") || "").slice(0, 64);
    const [client, server] = Object.values(new WebSocketPair());
    let taken = false;
    for (const w of this.state.getWebSockets("id:" + id)) {
      const a = w.deserializeAttachment() || {};
      if (a.token === token) { try { w.close(1000, "replaced"); } catch (e) {} }   // dasselbe Handy meldet sich neu an
      else taken = true;
    }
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
  async webSocketClose(ws, code, reason) { try { ws.close(code, reason); } catch (e) {} }
  async webSocketError(ws) { try { ws.close(1011, "error"); } catch (e) {} }
}
