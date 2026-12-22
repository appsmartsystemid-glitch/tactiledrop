package id.tactiledrop.app;

import android.content.Context;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Environment;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(name = "TactileLocalTransfer")
public class TactileLocalTransferPlugin extends Plugin {
    private final AtomicBoolean running = new AtomicBoolean(false);
    private ServerSocket serverSocket;
    private DatagramSocket udpSocket;
    private WifiManager.MulticastLock multicastLock;
    private final ExecutorService executor = Executors.newCachedThreadPool();

    private final String deviceId = UUID.randomUUID().toString().replace("-", "").substring(0, 16);
    private String deviceName = Build.MODEL != null ? Build.MODEL : "Android TactileDrop";
    private int listenPort = 4747;
    private static final int DISCOVERY_PORT = 4748;
    private static final String MULTICAST_GROUP = "239.255.47.47";

    private final ConcurrentHashMap<String, JSONObject> discoveredPeers = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, JSONObject> receivedFiles = new ConcurrentHashMap<>();
    private final List<JSONObject> textClips = new ArrayList<>();

    @PluginMethod
    public void startLocalServer(PluginCall call) {
        Integer requestedPort = call.getInt("port", 4747);
        listenPort = requestedPort != null ? requestedPort : 4747;
        String requestedName = call.getString("deviceName");
        if (requestedName != null && !requestedName.trim().isEmpty()) {
            deviceName = requestedName.trim().substring(0, Math.min(64, requestedName.trim().length()));
        }

        if (running.compareAndSet(false, true)) {
            acquireMulticastLock();
            startHttpServer();
            startUdpDiscovery();
        }
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void stopLocalServer(PluginCall call) {
        shutdownServer();
        JSObject res = new JSObject();
        res.put("stopped", true);
        call.resolve(res);
    }

    @PluginMethod
    public void getLocalStatus(PluginCall call) {
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void scanPeers(PluginCall call) {
        long now = System.currentTimeMillis();
        JSArray list = new JSArray();
        Iterator<Map.Entry<String, JSONObject>> it = discoveredPeers.entrySet().iterator();
        while (it.hasNext()) {
            Map.Entry<String, JSONObject> entry = it.next();
            long seen = entry.getValue().optLong("lastSeen", 0L);
            if (now - seen > 12_000L) {
                it.remove();
            } else {
                list.put(entry.getValue());
            }
        }
        JSObject res = new JSObject();
        res.put("peers", list);
        call.resolve(res);
    }

    @Override
    protected void handleOnDestroy() {
        shutdownServer();
        super.handleOnDestroy();
    }

    private void shutdownServer() {
        running.set(false);
        try { if (serverSocket != null) serverSocket.close(); } catch (Exception ignored) {}
        try { if (udpSocket != null) udpSocket.close(); } catch (Exception ignored) {}
        try {
            if (multicastLock != null && multicastLock.isHeld()) multicastLock.release();
        } catch (Exception ignored) {}
        serverSocket = null;
        udpSocket = null;
    }

    private void acquireMulticastLock() {
        try {
            WifiManager wifi = (WifiManager) getContext().getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wifi != null) {
                multicastLock = wifi.createMulticastLock("TactileDropRadar");
                multicastLock.setReferenceCounted(true);
                multicastLock.acquire();
            }
        } catch (Exception ignored) {}
    }

    private void startHttpServer() {
        executor.execute(() -> {
            try {
                serverSocket = new ServerSocket(listenPort);
                while (running.get()) {
                    Socket client = serverSocket.accept();
                    executor.execute(() -> handleHttpClient(client));
                }
            } catch (Exception ignored) {
                running.set(false);
            }
        });
    }

    private void startUdpDiscovery() {
        executor.execute(() -> {
            try {
                udpSocket = new DatagramSocket(DISCOVERY_PORT);
                udpSocket.setBroadcast(true);

                executor.execute(() -> {
                    byte[] buf = new byte[2048];
                    while (running.get()) {
                        try {
                            DatagramPacket packet = new DatagramPacket(buf, buf.length);
                            udpSocket.receive(packet);
                            String raw = new String(packet.getData(), 0, packet.getLength(), StandardCharsets.UTF_8);
                            JSONObject json = new JSONObject(raw);
                            if ("tactiledrop/1".equals(json.optString("protocol"))) {
                                String peerId = json.optString("deviceId", "");
                                if (!peerId.isEmpty() && !peerId.equals(deviceId)) {
                                    String ip = packet.getAddress().getHostAddress();
                                    int port = json.optInt("port", 4747);
                                    JSONObject peer = new JSONObject();
                                    peer.put("deviceId", peerId);
                                    peer.put("name", json.optString("name", "Peer"));
                                    peer.put("platform", json.optString("platform", "desktop"));
                                    peer.put("address", ip);
                                    peer.put("port", port);
                                    peer.put("url", "http://" + ip + ":" + port);
                                    peer.put("lastSeen", System.currentTimeMillis());
                                    discoveredPeers.put(peerId, peer);
                                }
                            }
                        } catch (Exception ignored) {
                            if (!running.get()) break;
                        }
                    }
                });

                while (running.get()) {
                    try {
                        JSONObject beacon = new JSONObject();
                        beacon.put("protocol", "tactiledrop/1");
                        beacon.put("deviceId", deviceId);
                        beacon.put("name", deviceName);
                        beacon.put("platform", "android");
                        beacon.put("port", listenPort);
                        byte[] bytes = beacon.toString().getBytes(StandardCharsets.UTF_8);
                        InetAddress group = InetAddress.getByName(MULTICAST_GROUP);
                        udpSocket.send(new DatagramPacket(bytes, bytes.length, group, DISCOVERY_PORT));
                    } catch (Exception ignored) {}
                    Thread.sleep(2500);
                }
            } catch (Exception ignored) {}
        });
    }

    private void handleHttpClient(Socket client) {
        try (Socket s = client) {
            BufferedInputStream input = new BufferedInputStream(s.getInputStream());
            BufferedOutputStream output = new BufferedOutputStream(s.getOutputStream());

            String requestLine = readLine(input);
            if (requestLine == null) return;
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) return;

            String method = parts[0].toUpperCase(Locale.ROOT);
            String fullTarget = parts[1];
            int qIdx = fullTarget.indexOf('?');
            String pathOnly = qIdx >= 0 ? fullTarget.substring(0, qIdx) : fullTarget;
            String queryString = qIdx >= 0 ? fullTarget.substring(qIdx + 1) : "";

            Map<String, String> headers = new HashMap<>();
            while (true) {
                String line = readLine(input);
                if (line == null || line.isEmpty()) break;
                int idx = line.indexOf(':');
                if (idx > 0) {
                    headers.put(
                        line.substring(0, idx).trim().toLowerCase(Locale.ROOT),
                        line.substring(idx + 1).trim()
                    );
                }
            }

            if ("OPTIONS".equals(method)) {
                sendCorsEmpty(output);
                return;
            }

            if ("GET".equals(method) && "/api/info".equals(pathOnly)) {
                String ip = getLocalIpv4Address();
                JSONObject payload = new JSONObject();
                payload.put("protocol", "tactiledrop/1");
                payload.put("deviceId", deviceId);
                payload.put("deviceName", deviceName);
                payload.put("port", listenPort);
                payload.put("isHost", true);
                payload.put("requirePin", false);
                payload.put("primaryJoinUrl", "http://" + ip + ":" + listenPort);

                JSONObject lanEntry = new JSONObject();
                lanEntry.put("address", ip);
                lanEntry.put("interfaceName", "Wi-Fi/Hotspot");
                lanEntry.put("url", "http://" + ip + ":" + listenPort);
                lanEntry.put("joinUrl", "http://" + ip + ":" + listenPort);

                payload.put("lanAddresses", new JSONArray().put(lanEntry));
                payload.put("radarPeers", new JSONArray(discoveredPeers.values()));
                payload.put("webPeers", new JSONArray());
                payload.put("files", new JSONArray(receivedFiles.values()));
                synchronized (textClips) {
                    payload.put("textClips", new JSONArray(textClips));
                }
                sendJson(output, 200, payload.toString());
            } else if ("POST".equals(method) && "/api/text".equals(pathOnly)) {
                int len = parseIntSafe(headers.get("content-length"), 0);
                if (len <= 0 || len > 120_000) {
                    sendJson(output, 400, "{\"error\":\"Teks tidak valid\"}");
                    return;
                }
                byte[] bodyBytes = readExact(input, len);
                JSONObject bodyJson = new JSONObject(new String(bodyBytes, StandardCharsets.UTF_8));
                String rawText = bodyJson.optString("text", "").trim();
                if (rawText.isEmpty()) {
                    sendJson(output, 400, "{\"error\":\"Teks kosong\"}");
                    return;
                }
                JSONObject clip = new JSONObject();
                clip.put("id", UUID.randomUUID().toString());
                clip.put("text", rawText);
                clip.put("links", new JSONArray());
                clip.put("senderName", bodyJson.optString("senderName", "Perangkat"));
                clip.put("senderId", bodyJson.optString("senderId", "lan"));
                clip.put("createdAt", System.currentTimeMillis());
                synchronized (textClips) {
                    textClips.add(0, clip);
                    if (textClips.size() > 50) textClips.remove(textClips.size() - 1);
                }
                sendJson(output, 200, new JSONObject().put("clip", clip).toString());
            } else if ("POST".equals(method) && "/api/upload".equals(pathOnly)) {
                String contentType = headers.getOrDefault("content-type", "");
                String boundary = extractBoundary(contentType);
                long contentLength = parseLongSafe(headers.get("content-length"), -1L);
                if (boundary.isEmpty() || contentLength <= 0) {
                    sendJson(output, 400, "{\"error\":\"Multipart tidak valid\"}");
                    return;
                }
                String senderName = parseQueryParam(queryString, "senderName");
                if (senderName == null || senderName.isEmpty()) senderName = "Perangkat";
                JSONArray uploaded = streamMultipartFiles(input, contentLength, boundary, senderName);
                sendJson(output, 200, new JSONObject().put("uploaded", uploaded).toString());
            } else if ("GET".equals(method) && pathOnly.startsWith("/api/files/") && pathOnly.endsWith("/download")) {
                String id = pathOnly.substring("/api/files/".length(), pathOnly.length() - "/download".length());
                JSONObject meta = receivedFiles.get(id);
                if (meta == null) {
                    sendJson(output, 404, "{\"error\":\"File tidak ditemukan\"}");
                    return;
                }
                File file = new File(meta.optString("diskPath", ""));
                if (!file.exists()) {
                    sendJson(output, 404, "{\"error\":\"File tidak ada\"}");
                    return;
                }
                String safeName = meta.optString("name", "file").replace("\"", "");
                String header = "HTTP/1.1 200 OK\r\n"
                    + "Access-Control-Allow-Origin: *\r\n"
                    + "Content-Disposition: attachment; filename=\"" + safeName + "\"\r\n"
                    + "Content-Length: " + file.length() + "\r\n"
                    + "Content-Type: application/octet-stream\r\n"
                    + "Connection: close\r\n\r\n";
                output.write(header.getBytes(StandardCharsets.US_ASCII));
                try (FileInputStream fis = new FileInputStream(file)) {
                    byte[] buffer = new byte[65536];
                    int read;
                    while ((read = fis.read(buffer)) > 0) {
                        output.write(buffer, 0, read);
                    }
                }
                output.flush();
            } else {
                sendJson(output, 404, "{\"error\":\"Endpoint tidak ditemukan\"}");
            }
        } catch (Exception ignored) {}
    }

    /**
     * Streams multipart/form-data file parts directly to Downloads/TactileDrop
     * without loading large media files entirely into memory.
     */
    private JSONArray streamMultipartFiles(
        BufferedInputStream input,
        long contentLength,
        String boundary,
        String senderName
    ) throws IOException {
        File outDir = new File(
            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
            "TactileDrop"
        );
        if (!outDir.exists()) outDir.mkdirs();

        byte[] fullBodyBoundary = ("\r\n--" + boundary).getBytes(StandardCharsets.ISO_8859_1);
        byte[] startBoundary = ("--" + boundary).getBytes(StandardCharsets.ISO_8859_1);

        long remaining = contentLength;
        JSONArray result = new JSONArray();

        // Advance past initial boundary line
        String firstLine = readLineLimited(input, remaining);
        if (firstLine == null) return result;
        remaining -= (firstLine.length() + 2);
        if (!firstLine.startsWith(new String(startBoundary, StandardCharsets.ISO_8859_1))) {
            return result;
        }

        while (remaining > 0) {
            StringBuilder partHeaders = new StringBuilder();
            while (remaining > 0) {
                String hLine = readLineLimited(input, remaining);
                if (hLine == null) break;
                remaining -= (hLine.length() + 2);
                if (hLine.isEmpty()) break;
                partHeaders.append(hLine).append("\n");
            }

            String filename = extractFilename(partHeaders.toString());
            if (filename == null) {
                // Skip non-file part up to next boundary
                remaining = copyPartUntilBoundary(input, remaining, fullBodyBoundary, null);
            } else {
                File destFile = resolveUniqueFile(outDir, sanitizeFilename(filename));
                try (FileOutputStream fos = new FileOutputStream(destFile)) {
                    remaining = copyPartUntilBoundary(input, remaining, fullBodyBoundary, fos);
                }
                String id = UUID.randomUUID().toString();
                JSONObject item = new JSONObject();
                try {
                    item.put("id", id);
                    item.put("name", destFile.getName());
                    item.put("size", destFile.length());
                    item.put("mimeType", "application/octet-stream");
                    item.put("direction", "incoming");
                    item.put("senderName", senderName);
                    item.put("senderId", "lan");
                    item.put("createdAt", System.currentTimeMillis());
                    item.put("downloadUrl", "/api/files/" + id + "/download");
                    item.put("diskPath", destFile.getAbsolutePath());
                } catch (Exception ignored) {}
                receivedFiles.put(id, item);
                result.put(item);
            }

            // Read boundary suffix (-- or \r\n)
            String after = readLineLimited(input, remaining);
            if (after == null) break;
            remaining -= (after.length() + 2);
            if (after.startsWith("--")) break;
        }
        return result;
    }

    private long copyPartUntilBoundary(
        BufferedInputStream input,
        long remaining,
        byte[] boundary,
        FileOutputStream fos
    ) throws IOException {
        byte[] tail = new byte[boundary.length];
        int tailLen = 0;

        while (remaining > 0) {
            int b = input.read();
            if (b == -1) break;
            remaining--;

            if (tailLen < boundary.length) {
                tail[tailLen++] = (byte) b;
            } else {
                if (fos != null) fos.write(tail[0]);
                System.arraycopy(tail, 1, tail, 0, boundary.length - 1);
                tail[boundary.length - 1] = (byte) b;
            }

            if (tailLen == boundary.length && matches(tail, boundary)) {
                return remaining;
            }
        }
        if (fos != null && tailLen > 0) {
            fos.write(tail, 0, tailLen);
        }
        return remaining;
    }

    private boolean matches(byte[] a, byte[] b) {
        for (int i = 0; i < b.length; i++) {
            if (a[i] != b[i]) return false;
        }
        return true;
    }

    private String extractBoundary(String contentType) {
        int idx = contentType.indexOf("boundary=");
        if (idx < 0) return "";
        String b = contentType.substring(idx + 9).trim();
        int semi = b.indexOf(';');
        if (semi >= 0) b = b.substring(0, semi).trim();
        return b.replace("\"", "");
    }

    private String extractFilename(String headers) {
        int idx = headers.indexOf("filename=\"");
        if (idx < 0) return null;
        int end = headers.indexOf('"', idx + 10);
        if (end < 0) return null;
        return headers.substring(idx + 10, end);
    }

    private String sanitizeFilename(String raw) {
        String base = raw.replace('\\', '/');
        int slash = base.lastIndexOf('/');
        if (slash >= 0) base = base.substring(slash + 1);
        String clean = base.replaceAll("[\\x00-\\x1f\\x7f<>:\"/\\\\|?*]", "_").replaceAll("^\\.+", "");
        if (clean.isEmpty()) return "file-" + System.currentTimeMillis();
        return clean.length() > 150 ? clean.substring(0, 150) : clean;
    }

    private File resolveUniqueFile(File dir, String name) {
        File candidate = new File(dir, name);
        if (!candidate.exists()) return candidate;
        int dot = name.lastIndexOf('.');
        String stem = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        int i = 1;
        while (candidate.exists()) {
            candidate = new File(dir, stem + " (" + i + ")" + ext);
            i++;
        }
        return candidate;
    }

    private String parseQueryParam(String query, String key) {
        if (query == null || query.isEmpty()) return null;
        for (String pair : query.split("&")) {
            String[] kv = pair.split("=", 2);
            if (kv.length == 2 && key.equals(kv[0])) {
                try {
                    return URLDecoder.decode(kv[1], "UTF-8");
                } catch (Exception ignored) {}
            }
        }
        return null;
    }

    private JSObject buildStatusObject() {
        String ip = getLocalIpv4Address();
        JSObject obj = new JSObject();
        obj.put("running", running.get());
        obj.put("port", listenPort);
        obj.put("deviceName", deviceName);
        obj.put("localIp", ip);
        obj.put("joinUrl", "http://" + ip + ":" + listenPort);
        obj.put("pairingPin", "");
        return obj;
    }

    private String getLocalIpv4Address() {
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                NetworkInterface iface = interfaces.nextElement();
                if (iface.isLoopback() || !iface.isUp()) continue;
                Enumeration<InetAddress> addrs = iface.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress addr = addrs.nextElement();
                    if (addr instanceof Inet4Address && !addr.isLoopbackAddress()) {
                        return addr.getHostAddress();
                    }
                }
            }
        } catch (Exception ignored) {}
        return "127.0.0.1";
    }

    private String readLine(BufferedInputStream input) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        while (true) {
            int b = input.read();
            if (b == -1) return baos.size() == 0 ? null : baos.toString(StandardCharsets.ISO_8859_1.name());
            if (b == '\n') break;
            if (b != '\r') baos.write(b);
        }
        return baos.toString(StandardCharsets.ISO_8859_1.name());
    }

    private String readLineLimited(BufferedInputStream input, long remaining) throws IOException {
        if (remaining <= 0) return null;
        return readLine(input);
    }

    private byte[] readExact(BufferedInputStream input, int len) throws IOException {
        byte[] out = new byte[len];
        int offset = 0;
        while (offset < len) {
            int n = input.read(out, offset, len - offset);
            if (n <= 0) break;
            offset += n;
        }
        return out;
    }

    private int parseIntSafe(String raw, int fallback) {
        try { return Integer.parseInt(raw); } catch (Exception e) { return fallback; }
    }

    private long parseLongSafe(String raw, long fallback) {
        try { return Long.parseLong(raw); } catch (Exception e) { return fallback; }
    }

    private void sendCorsEmpty(BufferedOutputStream output) throws IOException {
        String res = "HTTP/1.1 204 No Content\r\n"
            + "Access-Control-Allow-Origin: *\r\n"
            + "Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS\r\n"
            + "Access-Control-Allow-Headers: Content-Type, Authorization\r\n"
            + "Connection: close\r\n\r\n";
        output.write(res.getBytes(StandardCharsets.US_ASCII));
        output.flush();
    }

    private void sendJson(BufferedOutputStream output, int status, String json) throws IOException {
        byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
        String header = "HTTP/1.1 " + status + (status == 200 ? " OK" : " Error") + "\r\n"
            + "Access-Control-Allow-Origin: *\r\n"
            + "Content-Type: application/json; charset=utf-8\r\n"
            + "Content-Length: " + bytes.length + "\r\n"
            + "Connection: close\r\n\r\n";
        output.write(header.getBytes(StandardCharsets.US_ASCII));
        output.write(bytes);
        output.flush();
    }
}
