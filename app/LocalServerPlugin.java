package de.quizparty.app;

import android.content.res.AssetManager;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import fi.iki.elonen.NanoHTTPD;
import fi.iki.elonen.NanoWSD;
import java.io.IOException;
import java.io.InputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.Collections;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Kleiner Server auf dem Host-Handy für das Spiel ohne Internet.
 * - liefert die Web-App (aus den App-Dateien) an die Mitspieler-Handys aus
 * - /ws ist die WebSocket-Verbindung zwischen Mitspielern und dem Host
 * Ereignisse an die Web-App: "connection" {id}, "message" {id, data}, "close" {id}
 */
@CapacitorPlugin(name = "LocalServer")
public class LocalServerPlugin extends Plugin {

    private Server server;
    private final Map<String, Sock> socks = new ConcurrentHashMap<>();
    private final AtomicInteger seq = new AtomicInteger();

    @PluginMethod
    public void start(PluginCall call) {
        int want = call.getInt("port", 8787);
        if (server != null && server.isAlive()) {
            JSObject r = new JSObject();
            r.put("port", server.getListeningPort());
            call.resolve(r);
            return;
        }
        IOException last = null;
        for (int p = want; p < want + 10; p++) {
            Server s = new Server(p);
            try {
                // 30 s ohne Daten = Verbindung tot (die Mitspieler senden alle 5 s ein Lebenszeichen)
                s.start(30000, true);
                server = s;
                JSObject r = new JSObject();
                r.put("port", p);
                call.resolve(r);
                return;
            } catch (IOException e) {
                last = e;
            }
        }
        call.reject("Server start failed: " + (last != null ? last.getMessage() : "?"));
    }

    @PluginMethod
    public void stop(PluginCall call) {
        stopServer();
        call.resolve();
    }

    @PluginMethod
    public void send(PluginCall call) {
        Sock s = socks.get(call.getString("id", ""));
        String data = call.getString("data", "");
        if (s != null) {
            try {
                synchronized (s) {
                    s.send(data);
                }
            } catch (IOException e) {
                closeSock(s);
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void close(PluginCall call) {
        Sock s = socks.get(call.getString("id", ""));
        if (s != null) closeSock(s);
        call.resolve();
    }

    @PluginMethod
    public void getAddresses(PluginCall call) {
        JSArray list = new JSArray();
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                for (InetAddress a : Collections.list(ni.getInetAddresses())) {
                    if (!(a instanceof Inet4Address) || a.isLoopbackAddress()) continue;
                    JSObject o = new JSObject();
                    o.put("name", ni.getName());
                    o.put("ip", a.getHostAddress());
                    list.put(o);
                }
            }
        } catch (Exception e) {
            // keine Adressen
        }
        JSObject r = new JSObject();
        r.put("addresses", list);
        call.resolve(r);
    }

    @Override
    protected void handleOnDestroy() {
        stopServer();
    }

    private void stopServer() {
        for (Sock s : socks.values()) closeSock(s);
        socks.clear();
        if (server != null) {
            server.stop();
            server = null;
        }
    }

    private void closeSock(Sock s) {
        try {
            s.close(NanoWSD.WebSocketFrame.CloseCode.NormalClosure, "bye", false);
        } catch (Exception e) {
            // schon zu
        }
    }

    private class Sock extends NanoWSD.WebSocket {
        final String id = "c" + seq.incrementAndGet();
        private boolean gone = false;

        Sock(NanoHTTPD.IHTTPSession session) {
            super(session);
        }

        @Override
        protected void onOpen() {
            socks.put(id, this);
            JSObject o = new JSObject();
            o.put("id", id);
            notifyListeners("connection", o);
        }

        @Override
        protected void onClose(NanoWSD.WebSocketFrame.CloseCode code, String reason, boolean initiatedByRemote) {
            gone();
        }

        @Override
        protected void onMessage(NanoWSD.WebSocketFrame message) {
            JSObject o = new JSObject();
            o.put("id", id);
            o.put("data", message.getTextPayload());
            notifyListeners("message", o);
        }

        @Override
        protected void onPong(NanoWSD.WebSocketFrame pong) {}

        @Override
        protected void onException(IOException exception) {
            gone();
        }

        private synchronized void gone() {
            if (gone) return;
            gone = true;
            socks.remove(id);
            JSObject o = new JSObject();
            o.put("id", id);
            notifyListeners("close", o);
        }
    }

    private class Server extends NanoWSD {

        Server(int port) {
            super(port);
        }

        @Override
        protected NanoWSD.WebSocket openWebSocket(NanoHTTPD.IHTTPSession session) {
            return new Sock(session);
        }

        @Override
        protected NanoHTTPD.Response serveHttp(NanoHTTPD.IHTTPSession session) {
            String uri = session.getUri();
            if (uri == null || uri.isEmpty() || uri.equals("/")) uri = "/index.html";
            if (uri.contains("..") || uri.contains("\\")) return notFound();
            String path = "public" + uri;
            AssetManager am = getContext().getAssets();
            try {
                InputStream in = am.open(path);
                NanoHTTPD.Response r = NanoHTTPD.newChunkedResponse(NanoHTTPD.Response.Status.OK, mime(uri), in);
                r.addHeader("Cache-Control", "no-cache");
                return r;
            } catch (IOException e) {
                return notFound();
            }
        }

        private NanoHTTPD.Response notFound() {
            return NanoHTTPD.newFixedLengthResponse(NanoHTTPD.Response.Status.NOT_FOUND, "text/plain", "Not found");
        }

        private String mime(String uri) {
            String u = uri.toLowerCase(Locale.ROOT);
            if (u.endsWith(".html")) return "text/html; charset=utf-8";
            if (u.endsWith(".js")) return "application/javascript; charset=utf-8";
            if (u.endsWith(".css")) return "text/css; charset=utf-8";
            if (u.endsWith(".json")) return "application/json; charset=utf-8";
            if (u.endsWith(".png")) return "image/png";
            if (u.endsWith(".svg")) return "image/svg+xml";
            if (u.endsWith(".mp3")) return "audio/mpeg";
            if (u.endsWith(".wasm")) return "application/wasm";
            if (u.endsWith(".ico")) return "image/x-icon";
            return "application/octet-stream";
        }
    }
}
