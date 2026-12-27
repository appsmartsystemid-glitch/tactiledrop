package id.tactiledrop.app;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.AssetManager;
import android.database.Cursor;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;
import android.webkit.URLUtil;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.MulticastSocket;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(
    name = "TactileLocalTransfer",
    permissions = {
        @Permission(
            strings = {
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
            },
            alias = "location"
        )
    }
)
public class TactileLocalTransferPlugin extends Plugin {
    private final AtomicBoolean running = new AtomicBoolean(false);
    private ServerSocket serverSocket;
    private MulticastSocket udpSocket;
    private WifiManager.MulticastLock multicastLock;
    private final ExecutorService executor = Executors.newCachedThreadPool();

    private final String deviceId = UUID.randomUUID().toString().replace("-", "").substring(0, 16);
    private String deviceName = Build.MODEL != null ? Build.MODEL : "Android HayyanDrop";
    private int listenPort = 4747;
    private static final int DISCOVERY_PORT = 4748;
    private static final String MULTICAST_GROUP = "239.255.47.47";
    private static final Pattern SAFE_URL_PATTERN = Pattern.compile("https?://[^\\s<>\"'\\]\\)]+");

    private final ConcurrentHashMap<String, JSONObject> discoveredPeers = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, JSONObject> webPeers = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, JSONObject> receivedFilesMap = new ConcurrentHashMap<>();
    private final List<JSONObject> receivedFilesList = Collections.synchronizedList(new ArrayList<>());
    private final List<JSONObject> textClips = Collections.synchronizedList(new ArrayList<>());

    private static volatile String pendingOnlineRoom = null;
    private static volatile TactileLocalTransferPlugin activeInstance = null;
    private static final ExecutorService SHARE_EXECUTOR = Executors.newSingleThreadExecutor();
    private static final Object SHARE_LOCK = new Object();
    private static JSONObject pendingSharePayload = null;
    private static boolean sharePreparing = false;
    private static final int MAX_SHARE_FILES = 50;
    private static final int MAX_SHARE_TEXT_CHARS = 100_000;

    private static class PendingShareStream {
        final InputStream input;
        final String name;
        final String mimeType;

        PendingShareStream(InputStream input, String name, String mimeType) {
            this.input = input;
            this.name = name;
            this.mimeType = mimeType;
        }
    }

    @Override
    public void load() {
        super.load();
        activeInstance = this;
    }

    public static void handleOnlineDeepLink(String rawRoom) {
        if (rawRoom == null) return;
        String clean = rawRoom.trim().toUpperCase(Locale.ROOT);
        if (!clean.matches("^[A-Z0-9-]{4,12}$")) return;

        TactileLocalTransferPlugin inst = activeInstance;
        if (inst != null) {
            JSObject payload = new JSObject();
            payload.put("roomCode", clean);
            inst.notifyListeners("onlineRoomLink", payload, true);
        } else {
            pendingOnlineRoom = clean;
        }
    }

    public static void handleIncomingShareIntent(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            return;
        }

        String rawText = intent.getStringExtra(Intent.EXTRA_TEXT);
        if ((rawText == null || rawText.trim().isEmpty()) && intent.hasExtra(Intent.EXTRA_SUBJECT)) {
            rawText = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        }
        final String safeText = sanitizeShareText(rawText);

        Set<Uri> uris = new LinkedHashSet<>();
        if (Intent.ACTION_SEND.equals(action)) {
            Uri single = getParcelableUriExtra(intent, Intent.EXTRA_STREAM);
            if (single != null) uris.add(single);
        } else {
            ArrayList<Uri> multi = getParcelableUriListExtra(intent, Intent.EXTRA_STREAM);
            if (multi != null) {
                for (Uri u : multi) {
                    if (u != null) uris.add(u);
                }
            }
        }
        if (uris.isEmpty() && intent.getClipData() != null) {
            ClipData clip = intent.getClipData();
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri u = clip.getItemAt(i).getUri();
                if (u != null) uris.add(u);
            }
        }

        // Open streams immediately while Intent read permissions are active
        ContentResolver resolver = context.getContentResolver();
        List<PendingShareStream> streams = new ArrayList<>();
        for (Uri uri : uris) {
            if (streams.size() >= MAX_SHARE_FILES) break;
            try {
                InputStream in = resolver.openInputStream(uri);
                if (in == null) continue;
                String mime = resolver.getType(uri);
                if (mime == null || mime.trim().isEmpty()) {
                    mime = intent.getType() != null ? intent.getType() : "application/octet-stream";
                }
                String displayName = queryUriDisplayName(resolver, uri, mime);
                streams.add(new PendingShareStream(in, displayName, mime));
            } catch (Exception ignored) {
                // Skip unreadable URIs safely
            }
        }

        if (safeText.isEmpty() && streams.isEmpty()) {
            return;
        }

        final Context appCtx = context.getApplicationContext();
        synchronized (SHARE_LOCK) {
            sharePreparing = true;
        }

        SHARE_EXECUTOR.execute(() -> {
            JSONArray fileEntries = new JSONArray();
            try {
                File inboxDir = new File(appCtx.getCacheDir(), "shared_inbox");
                if (!inboxDir.exists()) inboxDir.mkdirs();
                cleanupOldCacheFiles(inboxDir, 2 * 60 * 60 * 1000L);

                for (PendingShareStream entry : streams) {
                    String safeName = sanitizeFilenameStatic(entry.name);
                    File destFile = resolveUniqueFileStatic(inboxDir, safeName);
                    try (InputStream in = new BufferedInputStream(entry.input, 65536);
                         OutputStream out = new BufferedOutputStream(new FileOutputStream(destFile), 65536)) {
                        byte[] buf = new byte[65536];
                        int n;
                        while ((n = in.read(buf)) > 0) {
                            out.write(buf, 0, n);
                        }
                    } catch (Exception ignored) {
                        if (destFile.exists()) destFile.delete();
                        continue;
                    }

                    JSONObject meta = new JSONObject();
                    meta.put("name", destFile.getName());
                    meta.put("mimeType", entry.mimeType);
                    meta.put("size", destFile.length());
                    meta.put("localPath", destFile.getAbsolutePath());
                    fileEntries.put(meta);
                }

                JSONObject payload = new JSONObject();
                payload.put("text", safeText);
                payload.put("files", fileEntries);

                synchronized (SHARE_LOCK) {
                    pendingSharePayload = payload;
                    sharePreparing = false;
                    SHARE_LOCK.notifyAll();
                }

                TactileLocalTransferPlugin inst = activeInstance;
                if (inst != null) {
                    inst.notifyListeners("incomingShare", JSObject.fromJSONObject(payload), true);
                }
            } catch (Exception ignored) {
                synchronized (SHARE_LOCK) {
                    sharePreparing = false;
                    SHARE_LOCK.notifyAll();
                }
            } finally {
                for (PendingShareStream entry : streams) {
                    try { entry.input.close(); } catch (Exception ignored) {}
                }
            }
        });
    }

    @SuppressWarnings("deprecation")
    private static Uri getParcelableUriExtra(Intent intent, String key) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableExtra(key, Uri.class);
        }
        return intent.getParcelableExtra(key);
    }

    @SuppressWarnings("deprecation")
    private static ArrayList<Uri> getParcelableUriListExtra(Intent intent, String key) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableArrayListExtra(key, Uri.class);
        }
        return intent.getParcelableArrayListExtra(key);
    }

    private static String queryUriDisplayName(ContentResolver resolver, Uri uri, String mime) {
        String name = null;
        try (Cursor cursor = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) name = cursor.getString(idx);
            }
        } catch (Exception ignored) {}
        if (name == null || name.trim().isEmpty()) {
            String last = uri.getLastPathSegment();
            name = (last != null && !last.trim().isEmpty()) ? last : "shared-file";
        }
        if (!name.contains(".") && mime != null) {
            String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
            if (ext != null && !ext.isEmpty()) {
                name = name + "." + ext;
            }
        }
        return name;
    }

    private static String sanitizeShareText(String raw) {
        if (raw == null) return "";
        String clean = raw.replaceAll("[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]", "").trim();
        return clean.length() > MAX_SHARE_TEXT_CHARS
            ? clean.substring(0, MAX_SHARE_TEXT_CHARS)
            : clean;
    }

    private static void cleanupOldCacheFiles(File dir, long maxAgeMs) {
        File[] children = dir.listFiles();
        if (children == null) return;
        long cutoff = System.currentTimeMillis() - maxAgeMs;
        for (File child : children) {
            if (child.isFile() && child.lastModified() < cutoff) {
                try { child.delete(); } catch (Exception ignored) {}
            }
        }
    }

    @PluginMethod
    public void consumePendingOnlineRoom(PluginCall call) {
        String room = pendingOnlineRoom;
        pendingOnlineRoom = null;
        JSObject res = new JSObject();
        res.put("roomCode", room);
        call.resolve(res);
    }

    @PluginMethod
    public void consumePendingShare(PluginCall call) {
        executor.execute(() -> {
            JSONObject taken = null;
            synchronized (SHARE_LOCK) {
                long deadline = System.currentTimeMillis() + 15_000L;
                while (sharePreparing && System.currentTimeMillis() < deadline) {
                    try {
                        SHARE_LOCK.wait(500);
                    } catch (InterruptedException ignored) {
                        break;
                    }
                }
                taken = pendingSharePayload;
                pendingSharePayload = null;
            }
            if (taken == null) {
                JSObject empty = new JSObject();
                empty.put("text", "");
                empty.put("files", new JSArray());
                call.resolve(empty);
                return;
            }
            try {
                call.resolve(JSObject.fromJSONObject(taken));
            } catch (Exception err) {
                JSObject empty = new JSObject();
                empty.put("text", "");
                empty.put("files", new JSArray());
                call.resolve(empty);
            }
        });
    }

    @PluginMethod
    public void discardSharedFiles(PluginCall call) {
        JSArray paths = call.getArray("paths");
        if (paths != null) {
            try {
                File inboxDir = new File(getContext().getCacheDir(), "shared_inbox");
                String rootCanonical = inboxDir.getCanonicalPath() + File.separator;
                for (int i = 0; i < paths.length(); i++) {
                    String rawPath = paths.optString(i, "");
                    if (rawPath.isEmpty()) continue;
                    File target = new File(rawPath);
                    if (target.getCanonicalPath().startsWith(rootCanonical) && target.isFile()) {
                        target.delete();
                    }
                }
            } catch (Exception ignored) {}
        }
        JSObject res = new JSObject();
        res.put("cleared", true);
        call.resolve(res);
    }

    @PluginMethod
    public void shareToExternal(PluginCall call) {
        String rawText = call.getString("text");
        String rawUrl = call.getString("url");
        String rawFilename = call.getString("filename");
        String rawMime = call.getString("mimeType");
        boolean targetWhatsApp = Boolean.TRUE.equals(call.getBoolean("targetWhatsApp", false));
        String safeText = sanitizeShareText(rawText);

        if ((rawUrl == null || rawUrl.trim().isEmpty()) && safeText.isEmpty()) {
            call.reject("Tidak ada konten untuk dibagikan.");
            return;
        }

        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                Intent shareIntent = new Intent(Intent.ACTION_SEND);
                if (rawUrl != null && !rawUrl.trim().isEmpty()) {
                    URL url = new URL(rawUrl.trim());
                    String proto = url.getProtocol().toLowerCase(Locale.ROOT);
                    if (!"http".equals(proto) && !"https".equals(proto)) {
                        call.reject("Skema URL tidak didukung.");
                        return;
                    }

                    conn = (HttpURLConnection) url.openConnection();
                    conn.setConnectTimeout(10_000);
                    conn.setReadTimeout(60_000);
                    conn.setRequestMethod("GET");
                    int code = conn.getResponseCode();
                    if (code < 200 || code >= 300) {
                        call.reject("Gagal menyiapkan file untuk dibagikan (HTTP " + code + ").");
                        return;
                    }

                    String disposition = conn.getHeaderField("Content-Disposition");
                    String contentType = conn.getContentType();
                    String candidateName = rawFilename != null && !rawFilename.trim().isEmpty()
                        ? rawFilename.trim()
                        : URLUtil.guessFileName(rawUrl, disposition, contentType);
                    String safeName = sanitizeFilenameStatic(candidateName);

                    File outDir = new File(getContext().getCacheDir(), "shared_out");
                    if (!outDir.exists()) outDir.mkdirs();
                    cleanupOldCacheFiles(outDir, 60 * 60 * 1000L);
                    File outFile = resolveUniqueFileStatic(outDir, safeName);

                    try (InputStream in = new BufferedInputStream(conn.getInputStream(), 65536);
                         OutputStream out = new BufferedOutputStream(new FileOutputStream(outFile), 65536)) {
                        byte[] buf = new byte[65536];
                        int n;
                        while ((n = in.read(buf)) > 0) {
                            out.write(buf, 0, n);
                        }
                    }

                    String resolvedMime = (rawMime != null && !rawMime.trim().isEmpty())
                        ? rawMime.trim()
                        : guessMimeType(safeName);
                    Uri contentUri = FileProvider.getUriForFile(
                        getContext(),
                        getContext().getPackageName() + ".fileprovider",
                        outFile
                    );
                    shareIntent.setType(resolvedMime);
                    shareIntent.putExtra(Intent.EXTRA_STREAM, contentUri);
                    shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    if (!safeText.isEmpty()) {
                        shareIntent.putExtra(Intent.EXTRA_TEXT, safeText);
                    }
                } else {
                    shareIntent.setType("text/plain");
                    shareIntent.putExtra(Intent.EXTRA_TEXT, safeText);
                }

                String waPackage = targetWhatsApp ? findWhatsAppPackage(getContext()) : null;
                getBridge().executeOnMainThread(() -> {
                    try {
                        if (waPackage != null) {
                            Intent direct = new Intent(shareIntent);
                            direct.setPackage(waPackage);
                            getActivity().startActivity(direct);
                        } else {
                            getActivity().startActivity(
                                Intent.createChooser(shareIntent, "Bagikan ke WhatsApp / Aplikasi")
                            );
                        }
                        JSObject res = new JSObject();
                        res.put("shared", true);
                        call.resolve(res);
                    } catch (ActivityNotFoundException notFound) {
                        try {
                            shareIntent.setPackage(null);
                            getActivity().startActivity(
                                Intent.createChooser(shareIntent, "Bagikan ke WhatsApp / Aplikasi")
                            );
                            JSObject res = new JSObject();
                            res.put("shared", true);
                            call.resolve(res);
                        } catch (Exception err) {
                            call.reject("Tidak ada aplikasi tujuan untuk berbagi.");
                        }
                    } catch (Exception err) {
                        call.reject(err.getMessage() != null ? err.getMessage() : "Gagal membuka menu berbagi.");
                    }
                });
            } catch (Exception err) {
                call.reject(err.getMessage() != null ? err.getMessage() : "Gagal membagikan konten.");
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    private static String findWhatsAppPackage(Context context) {
        PackageManager pm = context.getPackageManager();
        for (String pkg : new String[]{"com.whatsapp", "com.whatsapp.w4b"}) {
            try {
                if (pm.getLaunchIntentForPackage(pkg) != null) {
                    return pkg;
                }
            } catch (Exception ignored) {}
        }
        return null;
    }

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
            CountDownLatch bindLatch = new CountDownLatch(1);
            startHttpServer(bindLatch);
            startUdpDiscovery();
            try {
                bindLatch.await(1500, TimeUnit.MILLISECONDS);
            } catch (InterruptedException ignored) {}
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

    @PluginMethod
    public void downloadFile(PluginCall call) {
        String rawUrl = call.getString("url");
        String rawFilename = call.getString("filename");
        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            call.reject("URL file tidak valid.");
            return;
        }

        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(rawUrl.trim());
                String proto = url.getProtocol().toLowerCase(Locale.ROOT);
                if (!"http".equals(proto) && !"https".equals(proto)) {
                    call.reject("Skema URL tidak didukung.");
                    return;
                }

                conn = (HttpURLConnection) url.openConnection();
                conn.setConnectTimeout(10_000);
                conn.setReadTimeout(60_000);
                conn.setRequestMethod("GET");
                int code = conn.getResponseCode();
                if (code < 200 || code >= 300) {
                    call.reject("Gagal mengunduh file (HTTP " + code + ").");
                    return;
                }

                String disposition = conn.getHeaderField("Content-Disposition");
                String contentType = conn.getContentType();
                String candidateName = rawFilename != null && !rawFilename.trim().isEmpty()
                    ? rawFilename.trim()
                    : URLUtil.guessFileName(rawUrl, disposition, contentType);
                String safeName = sanitizeFilename(candidateName);

                File privateDir = getPrivateDownloadDir();
                File localFile = resolveUniqueFile(privateDir, safeName);

                try (InputStream in = new BufferedInputStream(conn.getInputStream(), 65536);
                     OutputStream out = new BufferedOutputStream(new FileOutputStream(localFile), 65536)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n);
                    }
                }

                String exportedName = exportToPublicDownloads(localFile, safeName, guessMimeType(safeName));
                JSObject res = new JSObject();
                res.put("saved", true);
                res.put("filename", exportedName);
                res.put("location", "Downloads/HayyanDrop");
                call.resolve(res);
            } catch (Exception err) {
                call.reject(err.getMessage() != null ? err.getMessage() : "Gagal menyimpan file ke HP.");
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    @PluginMethod
    public void getNativeLocation(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) {
            requestPermissionForAlias("location", call, "locationPermissionCallback");
            return;
        }
        resolveNativeLocation(call);
    }

    @PermissionCallback
    private void locationPermissionCallback(PluginCall call) {
        if (getPermissionState("location") == PermissionState.GRANTED) {
            resolveNativeLocation(call);
        } else {
            call.reject("Izin lokasi ditolak.");
        }
    }

    private void resolveNativeLocation(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("Konteks aplikasi tidak tersedia.");
            return;
        }
        boolean hasFine = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
        boolean hasCoarse = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
        if (!hasFine && !hasCoarse) {
            call.reject("Izin lokasi belum diberikan.");
            return;
        }

        LocationManager lm = (LocationManager) ctx.getSystemService(Context.LOCATION_SERVICE);
        if (lm == null) {
            call.reject("Layanan lokasi tidak tersedia.");
            return;
        }

        Location bestLast = pickBestLastKnownLocation(lm);
        long nowMs = System.currentTimeMillis();
        if (bestLast != null && (nowMs - bestLast.getTime()) < 90_000L && bestLast.getAccuracy() <= 50f) {
            call.resolve(locationToJs(bestLast));
            return;
        }

        String provider = null;
        if (hasFine && lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
            provider = LocationManager.GPS_PROVIDER;
        } else if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
            provider = LocationManager.NETWORK_PROVIDER;
        } else if (bestLast != null) {
            call.resolve(locationToJs(bestLast));
            return;
        } else {
            call.reject("GPS dan lokasi jaringan sedang nonaktif.");
            return;
        }

        Handler mainHandler = new Handler(Looper.getMainLooper());
        final AtomicBoolean done = new AtomicBoolean(false);
        final Location fallbackLoc = bestLast;
        final String chosenProvider = provider;

        mainHandler.post(() -> {
            final LocationListener listener = new LocationListener() {
                @Override
                public void onLocationChanged(Location loc) {
                    if (done.compareAndSet(false, true)) {
                        try { lm.removeUpdates(this); } catch (Exception ignored) {}
                        call.resolve(locationToJs(loc));
                    }
                }

                @Override
                public void onStatusChanged(String p, int status, Bundle extras) {}
                @Override
                public void onProviderEnabled(String p) {}
                @Override
                public void onProviderDisabled(String p) {}
            };

            try {
                lm.requestLocationUpdates(chosenProvider, 0L, 0f, listener, Looper.getMainLooper());
                if (!LocationManager.NETWORK_PROVIDER.equals(chosenProvider)
                    && lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                    lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 0L, 0f, listener, Looper.getMainLooper());
                }
            } catch (SecurityException se) {
                if (done.compareAndSet(false, true)) {
                    call.reject("Akses lokasi ditolak sistem.");
                }
                return;
            } catch (Exception ex) {
                if (done.compareAndSet(false, true)) {
                    if (fallbackLoc != null) {
                        call.resolve(locationToJs(fallbackLoc));
                    } else {
                        call.reject("Gagal memulai pencarian GPS.");
                    }
                }
                return;
            }

            mainHandler.postDelayed(() -> {
                if (done.compareAndSet(false, true)) {
                    try { lm.removeUpdates(listener); } catch (Exception ignored) {}
                    Location lateBest = pickBestLastKnownLocation(lm);
                    Location chosen = lateBest != null ? lateBest : fallbackLoc;
                    if (chosen != null) {
                        call.resolve(locationToJs(chosen));
                    } else {
                        call.reject("Koordinat GPS belum ditemukan. Pastikan berada di area terbuka.");
                    }
                }
            }, 6000L);
        });
    }

    private Location pickBestLastKnownLocation(LocationManager lm) {
        Location best = null;
        String[] providers = new String[] {
            LocationManager.GPS_PROVIDER,
            LocationManager.NETWORK_PROVIDER,
            LocationManager.PASSIVE_PROVIDER
        };
        for (String p : providers) {
            try {
                Location candidate = lm.getLastKnownLocation(p);
                if (candidate == null) continue;
                if (best == null) {
                    best = candidate;
                } else {
                    boolean newer = candidate.getTime() > best.getTime() + 30_000L;
                    boolean moreAccurate = candidate.hasAccuracy()
                        && (!best.hasAccuracy() || candidate.getAccuracy() < best.getAccuracy());
                    if (newer || moreAccurate) {
                        best = candidate;
                    }
                }
            } catch (SecurityException ignored) {}
        }
        return best;
    }

    private JSObject locationToJs(Location loc) {
        JSObject obj = new JSObject();
        obj.put("latitude", loc.getLatitude());
        obj.put("longitude", loc.getLongitude());
        if (loc.hasAccuracy()) {
            obj.put("accuracy", loc.getAccuracy());
        }
        if (loc.hasAltitude()) {
            obj.put("altitude", loc.getAltitude());
        }
        return obj;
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
                multicastLock = wifi.createMulticastLock("HayyanDropRadar");
                multicastLock.setReferenceCounted(true);
                multicastLock.acquire();
            }
        } catch (Exception ignored) {}
    }

    private void startHttpServer(CountDownLatch bindLatch) {
        executor.execute(() -> {
            try {
                serverSocket = new ServerSocket();
                serverSocket.setReuseAddress(true);
                serverSocket.bind(new InetSocketAddress(listenPort));
                bindLatch.countDown();
                while (running.get()) {
                    Socket client = serverSocket.accept();
                    executor.execute(() -> handleHttpClient(client));
                }
            } catch (Exception ignored) {
                bindLatch.countDown();
                running.set(false);
            }
        });
    }

    private void startUdpDiscovery() {
        executor.execute(() -> {
            try {
                udpSocket = new MulticastSocket(null);
                udpSocket.setReuseAddress(true);
                udpSocket.bind(new InetSocketAddress(DISCOVERY_PORT));
                udpSocket.setBroadcast(true);

                InetAddress group = InetAddress.getByName(MULTICAST_GROUP);
                try {
                    Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
                    boolean joinedAny = false;
                    while (ifaces != null && ifaces.hasMoreElements()) {
                        NetworkInterface iface = ifaces.nextElement();
                        if (!iface.isUp() || iface.isLoopback() || !iface.supportsMulticast()) continue;
                        try {
                            udpSocket.joinGroup(new InetSocketAddress(group, DISCOVERY_PORT), iface);
                            joinedAny = true;
                        } catch (Exception ignored) {}
                    }
                    if (!joinedAny) {
                        udpSocket.joinGroup(group);
                    }
                } catch (Exception ignored) {
                    try { udpSocket.joinGroup(group); } catch (Exception ignored2) {}
                }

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

                        try {
                            udpSocket.send(new DatagramPacket(bytes, bytes.length, group, DISCOVERY_PORT));
                        } catch (Exception ignored) {}

                        // Also broadcast on active LAN/Hotspot subnets (hotspots often block multicast)
                        for (InetAddress bcast : getLanBroadcastAddresses()) {
                            try {
                                udpSocket.send(new DatagramPacket(bytes, bytes.length, bcast, DISCOVERY_PORT));
                            } catch (Exception ignored) {}
                        }
                    } catch (Exception ignored) {}
                    Thread.sleep(2500);
                }
            } catch (Exception ignored) {}
        });
    }

    private void handleHttpClient(Socket client) {
        BufferedOutputStream output = null;
        try (Socket s = client) {
            s.setSoTimeout(60_000);
            BufferedInputStream input = new BufferedInputStream(s.getInputStream(), 65536);
            output = new BufferedOutputStream(s.getOutputStream(), 65536);

            LineResult requestLineRes = readLineWithCount(input);
            if (requestLineRes == null) return;
            String[] parts = requestLineRes.line.split(" ");
            if (parts.length < 2) return;

            String method = parts[0].toUpperCase(Locale.ROOT);
            String fullTarget = parts[1];
            int qIdx = fullTarget.indexOf('?');
            String pathOnly = qIdx >= 0 ? fullTarget.substring(0, qIdx) : fullTarget;
            String queryString = qIdx >= 0 ? fullTarget.substring(qIdx + 1) : "";

            Map<String, String> headers = new HashMap<>();
            while (true) {
                LineResult hRes = readLineWithCount(input);
                if (hRes == null || hRes.line.isEmpty()) break;
                int idx = hRes.line.indexOf(':');
                if (idx > 0) {
                    headers.put(
                        hRes.line.substring(0, idx).trim().toLowerCase(Locale.ROOT),
                        hRes.line.substring(idx + 1).trim()
                    );
                }
            }

            if ("OPTIONS".equals(method)) {
                sendCorsEmpty(output);
                return;
            }

            if ("100-continue".equalsIgnoreCase(headers.get("expect"))) {
                output.write("HTTP/1.1 100 Continue\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
                output.flush();
            }

            InetAddress remoteAddr = s.getInetAddress();
            boolean isLoopback = remoteAddr != null && remoteAddr.isLoopbackAddress();
            String remoteIp = remoteAddr != null ? remoteAddr.getHostAddress() : "lan";

            if ("GET".equals(method) && "/api/info".equals(pathOnly)) {
                registerWebPeerIfRemote(isLoopback, remoteIp, queryString);
                pruneStaleWebPeers();
                pruneStaleRadarPeers();

                List<LanEntry> lanList = getLanAddressEntries();
                String primaryIp = lanList.isEmpty() ? "127.0.0.1" : lanList.get(0).address;
                String primaryUrl = "http://" + primaryIp + ":" + listenPort;

                JSONArray lanArray = new JSONArray();
                for (LanEntry entry : lanList) {
                    JSONObject obj = new JSONObject();
                    obj.put("address", entry.address);
                    obj.put("interfaceName", entry.interfaceName);
                    obj.put("url", entry.url);
                    obj.put("joinUrl", entry.url);
                    lanArray.put(obj);
                }

                JSONObject payload = new JSONObject();
                payload.put("protocol", "tactiledrop/1");
                payload.put("deviceId", deviceId);
                payload.put("deviceName", deviceName);
                payload.put("port", listenPort);
                payload.put("isHost", isLoopback);
                payload.put("supportsWebSocket", false);
                payload.put("requirePin", false);
                payload.put("authorized", true);
                payload.put("askBeforeReceive", false);
                payload.put("maxFileSizeMb", 4096);
                payload.put("primaryJoinUrl", primaryUrl);
                payload.put("lanAddresses", lanArray);
                payload.put("radarPeers", new JSONArray(discoveredPeers.values()));
                payload.put("webPeers", new JSONArray(webPeers.values()));

                synchronized (receivedFilesList) {
                    payload.put("files", new JSONArray(receivedFilesList));
                }
                synchronized (textClips) {
                    payload.put("textClips", new JSONArray(textClips));
                }
                sendJson(output, 200, payload.toString());
            } else if ("POST".equals(method) && "/api/transfer/request".equals(pathOnly)) {
                sendJson(output, 200, "{\"approvalRequired\":false,\"accepted\":true,\"approvalId\":\"auto\"}");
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

                JSONArray links = extractSafeUrls(rawText);
                JSONObject clip = new JSONObject();
                clip.put("id", UUID.randomUUID().toString());
                clip.put("text", rawText);
                clip.put("links", links);
                clip.put("senderName", trimSafe(bodyJson.optString("senderName", "Perangkat"), 64));
                clip.put("senderId", trimSafe(bodyJson.optString("senderId", remoteIp), 64));
                String targetPeerId = bodyJson.optString("targetPeerId", "");
                if (!targetPeerId.isEmpty()) clip.put("targetPeerId", targetPeerId);
                clip.put("createdAt", System.currentTimeMillis());

                synchronized (textClips) {
                    textClips.add(0, clip);
                    if (textClips.size() > 50) textClips.remove(textClips.size() - 1);
                }
                sendJson(output, 200, new JSONObject().put("clip", clip).toString());
            } else if ("DELETE".equals(method) && pathOnly.startsWith("/api/text/")) {
                String id = pathOnly.substring("/api/text/".length());
                boolean removed = false;
                synchronized (textClips) {
                    Iterator<JSONObject> it = textClips.iterator();
                    while (it.hasNext()) {
                        if (id.equals(it.next().optString("id"))) {
                            it.remove();
                            removed = true;
                            break;
                        }
                    }
                }
                if (removed) {
                    sendJson(output, 200, "{\"removed\":true}");
                } else {
                    sendJson(output, 404, "{\"error\":\"Teks tidak ditemukan\"}");
                }
            } else if ("POST".equals(method) && "/api/upload".equals(pathOnly)) {
                String rawContentType = headers.get("content-type");
                String contentType = rawContentType != null ? rawContentType : "";
                String boundary = extractBoundary(contentType);
                long contentLength = parseLongSafe(headers.get("content-length"), -1L);
                if (boundary.isEmpty() || contentLength <= 0) {
                    sendJson(output, 400, "{\"error\":\"Format upload multipart tidak valid.\"}");
                    return;
                }
                String senderName = parseQueryParam(queryString, "senderName");
                if (senderName == null || senderName.isEmpty()) senderName = "Perangkat";
                String senderId = parseQueryParam(queryString, "senderId");
                if (senderId == null || senderId.isEmpty()) senderId = remoteIp;
                String targetPeerId = parseQueryParam(queryString, "targetPeerId");
                String targetPeerName = parseQueryParam(queryString, "targetPeerName");

                JSONArray uploaded = streamMultipartFiles(
                    input,
                    contentLength,
                    boundary,
                    senderName,
                    senderId,
                    targetPeerId,
                    targetPeerName,
                    isLoopback
                );
                if (uploaded.length() == 0) {
                    sendJson(output, 400, "{\"error\":\"Tidak ada file yang diterima.\"}");
                    return;
                }
                sendJson(output, 200, new JSONObject().put("uploaded", uploaded).toString());
            } else if ("DELETE".equals(method) && pathOnly.startsWith("/api/transfers/")) {
                String id = pathOnly.substring("/api/transfers/".length());
                JSONObject removedItem = receivedFilesMap.remove(id);
                if (removedItem != null) {
                    synchronized (receivedFilesList) {
                        Iterator<JSONObject> it = receivedFilesList.iterator();
                        while (it.hasNext()) {
                            if (id.equals(it.next().optString("id"))) {
                                it.remove();
                            }
                        }
                    }
                    if (isLoopback) {
                        String diskPath = removedItem.optString("diskPath", "");
                        if (!diskPath.isEmpty()) {
                            try { new File(diskPath).delete(); } catch (Exception ignored) {}
                        }
                    }
                    sendJson(output, 200, "{\"removed\":true}");
                } else {
                    sendJson(output, 404, "{\"error\":\"Item tidak ditemukan\"}");
                }
            } else if ("GET".equals(method) && pathOnly.startsWith("/api/files/") && pathOnly.endsWith("/download")) {
                String id = pathOnly.substring("/api/files/".length(), pathOnly.length() - "/download".length());
                JSONObject meta = receivedFilesMap.get(id);
                if (meta == null) {
                    sendJson(output, 404, "{\"error\":\"File tidak ditemukan\"}");
                    return;
                }
                File file = new File(meta.optString("diskPath", ""));
                if (!file.exists()) {
                    sendJson(output, 404, "{\"error\":\"File sudah tidak tersedia\"}");
                    return;
                }
                String fileName = meta.optString("name", "file");
                String safeHeaderName = fileName.replace("\"", "").replaceAll("[\\r\\n]", "");
                String encodedName = java.net.URLEncoder.encode(fileName, "UTF-8").replace("+", "%20");
                String mime = meta.optString("mimeType", "application/octet-stream");
                String header = "HTTP/1.1 200 OK\r\n"
                    + "Access-Control-Allow-Origin: *\r\n"
                    + "Access-Control-Allow-Private-Network: true\r\n"
                    + "Content-Disposition: attachment; filename=\"" + safeHeaderName + "\"; filename*=UTF-8''" + encodedName + "\r\n"
                    + "Content-Length: " + file.length() + "\r\n"
                    + "Content-Type: " + mime + "\r\n"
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
            } else if ("GET".equals(method) && !pathOnly.startsWith("/api/") && !"/ws".equals(pathOnly)) {
                serveWebAsset(output, pathOnly);
            } else {
                sendJson(output, 404, "{\"error\":\"Endpoint tidak ditemukan\"}");
            }
        } catch (Exception err) {
            if (output != null) {
                try {
                    String msg = err.getMessage() != null ? err.getMessage() : "Kesalahan server lokal HP.";
                    sendJson(output, 500, new JSONObject().put("error", msg).toString());
                } catch (Exception ignored) {}
            }
        }
    }

    private void serveWebAsset(BufferedOutputStream output, String pathOnly) throws IOException {
        AssetManager assets = getContext().getAssets();
        String rel = pathOnly == null ? "" : pathOnly.replace('\\', '/');
        while (rel.startsWith("/")) rel = rel.substring(1);
        if (rel.isEmpty() || rel.contains("..")) {
            rel = "index.html";
        }

        String assetPath = "public/" + rel;
        InputStream assetStream = null;
        String resolvedRel = rel;
        try {
            assetStream = assets.open(assetPath);
        } catch (IOException notFound) {
            // SPA fallback to index.html for client-side paths
            if (!rel.contains(".")) {
                resolvedRel = "index.html";
                try {
                    assetStream = assets.open("public/index.html");
                } catch (IOException ignored) {}
            }
        }

        if (assetStream == null) {
            sendJson(output, 404, "{\"error\":\"Aset UI tidak ditemukan\"}");
            return;
        }

        try (InputStream in = assetStream) {
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) {
                baos.write(buf, 0, n);
            }
            byte[] body = baos.toByteArray();
            String mime = guessWebAssetMimeType(resolvedRel);
            String header = "HTTP/1.1 200 OK\r\n"
                + "Access-Control-Allow-Origin: *\r\n"
                + "Access-Control-Allow-Private-Network: true\r\n"
                + "Content-Type: " + mime + "\r\n"
                + "Content-Length: " + body.length + "\r\n"
                + "Connection: close\r\n\r\n";
            output.write(header.getBytes(StandardCharsets.US_ASCII));
            output.write(body);
            output.flush();
        }
    }

    private void registerWebPeerIfRemote(boolean isLoopback, String remoteIp, String queryString) {
        if (isLoopback) return;
        String clientId = parseQueryParam(queryString, "clientId");
        if (clientId == null || clientId.trim().isEmpty()) return;
        String name = parseQueryParam(queryString, "name");
        if (name == null || name.trim().isEmpty()) name = "Perangkat Browser";
        String platform = parseQueryParam(queryString, "platform");
        if (platform == null || platform.trim().isEmpty()) platform = "web";

        try {
            JSONObject peer = new JSONObject();
            peer.put("id", trimSafe(clientId, 64));
            peer.put("name", trimSafe(name, 64));
            peer.put("platform", trimSafe(platform, 16));
            peer.put("ip", remoteIp);
            peer.put("joinedAt", System.currentTimeMillis());
            webPeers.put(trimSafe(clientId, 64), peer);
        } catch (Exception ignored) {}
    }

    private void pruneStaleWebPeers() {
        long cutoff = System.currentTimeMillis() - 15_000L;
        Iterator<Map.Entry<String, JSONObject>> it = webPeers.entrySet().iterator();
        while (it.hasNext()) {
            if (it.next().getValue().optLong("joinedAt", 0L) < cutoff) {
                it.remove();
            }
        }
    }

    private void pruneStaleRadarPeers() {
        long cutoff = System.currentTimeMillis() - 12_000L;
        Iterator<Map.Entry<String, JSONObject>> it = discoveredPeers.entrySet().iterator();
        while (it.hasNext()) {
            if (it.next().getValue().optLong("lastSeen", 0L) < cutoff) {
                it.remove();
            }
        }
    }

    private File getPrivateDownloadDir() {
        File extDir = getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        File base = extDir != null ? extDir : getContext().getFilesDir();
        File target = new File(base, "HayyanDrop");
        if (!target.exists()) target.mkdirs();
        return target;
    }

    private String exportToPublicDownloads(File sourceFile, String filename, String mimeType) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            try {
                ContentResolver resolver = getContext().getContentResolver();
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, filename);
                values.put(MediaStore.MediaColumns.MIME_TYPE, mimeType);
                values.put(
                    MediaStore.MediaColumns.RELATIVE_PATH,
                    Environment.DIRECTORY_DOWNLOADS + "/HayyanDrop"
                );
                values.put(MediaStore.MediaColumns.IS_PENDING, 1);

                Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri != null) {
                    try (InputStream in = new BufferedInputStream(new FileInputStream(sourceFile), 65536);
                         OutputStream out = resolver.openOutputStream(uri)) {
                        if (out != null) {
                            byte[] buf = new byte[65536];
                            int n;
                            while ((n = in.read(buf)) > 0) {
                                out.write(buf, 0, n);
                            }
                        }
                    }
                    values.clear();
                    values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    resolver.update(uri, values, null, null);
                    return filename;
                }
            } catch (Exception ignored) {
                // Keep private file available even if MediaStore export fails
            }
        } else {
            try {
                File pubDir = new File(
                    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                    "HayyanDrop"
                );
                if (!pubDir.exists()) pubDir.mkdirs();
                File pubFile = resolveUniqueFile(pubDir, filename);
                try (InputStream in = new BufferedInputStream(new FileInputStream(sourceFile), 65536);
                     OutputStream out = new BufferedOutputStream(new FileOutputStream(pubFile), 65536)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n);
                    }
                }
                return pubFile.getName();
            } catch (Exception ignored) {}
        }
        return filename;
    }

    /**
     * Streams multipart/form-data file parts directly to app-private storage (buffered 64KB)
     * and exports a copy to public Downloads/HayyanDrop via MediaStore on Android 10+.
     */
    private JSONArray streamMultipartFiles(
        BufferedInputStream input,
        long contentLength,
        String boundary,
        String senderName,
        String senderId,
        String targetPeerId,
        String targetPeerName,
        boolean isLoopback
    ) throws IOException {
        File privateDir = getPrivateDownloadDir();

        byte[] fullBodyBoundary = ("\r\n--" + boundary).getBytes(StandardCharsets.ISO_8859_1);
        byte[] startBoundary = ("--" + boundary).getBytes(StandardCharsets.ISO_8859_1);

        long remaining = contentLength;
        JSONArray result = new JSONArray();

        LineResult firstLine = readLineLimitedWithCount(input, remaining);
        if (firstLine == null) return result;
        remaining -= firstLine.bytesConsumed;
        if (!firstLine.line.startsWith(new String(startBoundary, StandardCharsets.ISO_8859_1))) {
            return result;
        }

        while (remaining > 0) {
            StringBuilder partHeaders = new StringBuilder();
            while (remaining > 0) {
                LineResult hRes = readLineLimitedWithCount(input, remaining);
                if (hRes == null) break;
                remaining -= hRes.bytesConsumed;
                if (hRes.line.isEmpty()) break;
                partHeaders.append(hRes.line).append("\n");
            }

            String filename = extractFilename(partHeaders.toString());
            if (filename == null) {
                remaining = copyPartUntilBoundary(input, remaining, fullBodyBoundary, null);
            } else {
                String cleanName = sanitizeFilename(filename);
                File destFile = resolveUniqueFile(privateDir, cleanName);
                try (BufferedOutputStream bos = new BufferedOutputStream(new FileOutputStream(destFile), 65536)) {
                    remaining = copyPartUntilBoundary(input, remaining, fullBodyBoundary, bos);
                }

                String mimeType = guessMimeType(destFile.getName());
                if (!isLoopback || (targetPeerId == null && targetPeerName == null)) {
                    exportToPublicDownloads(destFile, destFile.getName(), mimeType);
                }

                String id = UUID.randomUUID().toString();
                JSONObject item = new JSONObject();
                try {
                    item.put("id", id);
                    item.put("name", destFile.getName());
                    item.put("size", destFile.length());
                    item.put("mimeType", mimeType);
                    item.put("direction", isLoopback && targetPeerId == null ? "outgoing" : targetPeerId != null ? "relay" : "incoming");
                    item.put("senderName", trimSafe(senderName, 64));
                    item.put("senderId", trimSafe(senderId, 64));
                    if (targetPeerId != null && !targetPeerId.isEmpty()) {
                        item.put("targetPeerId", trimSafe(targetPeerId, 64));
                    }
                    if (targetPeerName != null && !targetPeerName.isEmpty()) {
                        item.put("targetPeerName", trimSafe(targetPeerName, 64));
                    }
                    item.put("createdAt", System.currentTimeMillis());
                    item.put("downloadUrl", "/api/files/" + id + "/download");
                    item.put("diskPath", destFile.getAbsolutePath());
                } catch (Exception ignored) {}
                receivedFilesMap.put(id, item);
                synchronized (receivedFilesList) {
                    receivedFilesList.add(0, item);
                    if (receivedFilesList.size() > 100) {
                        receivedFilesList.remove(receivedFilesList.size() - 1);
                    }
                }
                result.put(item);
            }

            LineResult after = readLineLimitedWithCount(input, remaining);
            if (after == null) break;
            remaining -= after.bytesConsumed;
            if (after.line.trim().startsWith("--")) break;
        }
        return result;
    }

    private long copyPartUntilBoundary(
        BufferedInputStream input,
        long remaining,
        byte[] boundary,
        OutputStream out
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
                if (out != null) out.write(tail[0] & 0xFF);
                System.arraycopy(tail, 1, tail, 0, boundary.length - 1);
                tail[boundary.length - 1] = (byte) b;
            }

            if (tailLen == boundary.length && matches(tail, boundary)) {
                return remaining;
            }
        }
        if (out != null && tailLen > 0) {
            out.write(tail, 0, tailLen);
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
        if (idx >= 0) {
            int end = headers.indexOf('"', idx + 10);
            if (end >= 0) return headers.substring(idx + 10, end);
        }
        int starIdx = headers.toLowerCase(Locale.ROOT).indexOf("filename*=utf-8''");
        if (starIdx >= 0) {
            int end = headers.indexOf('\n', starIdx);
            String raw = end >= 0 ? headers.substring(starIdx + 17, end) : headers.substring(starIdx + 17);
            int semi = raw.indexOf(';');
            if (semi >= 0) raw = raw.substring(0, semi);
            try {
                return URLDecoder.decode(raw.trim(), "UTF-8");
            } catch (Exception ignored) {}
        }
        return null;
    }

    private String sanitizeFilename(String raw) {
        return sanitizeFilenameStatic(raw);
    }

    private static String sanitizeFilenameStatic(String raw) {
        String base = raw.replace('\\', '/');
        int slash = base.lastIndexOf('/');
        if (slash >= 0) base = base.substring(slash + 1);
        String clean = base.replaceAll("[\\x00-\\x1f\\x7f<>:\"/\\\\|?*]", "_").replaceAll("^\\.+", "");
        if (clean.isEmpty()) return "file-" + System.currentTimeMillis();
        return clean.length() > 150 ? clean.substring(0, 150) : clean;
    }

    private File resolveUniqueFile(File dir, String name) {
        return resolveUniqueFileStatic(dir, name);
    }

    private static File resolveUniqueFileStatic(File dir, String name) {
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

    private JSONArray extractSafeUrls(String text) {
        JSONArray links = new JSONArray();
        Matcher matcher = SAFE_URL_PATTERN.matcher(text);
        while (matcher.find()) {
            String found = matcher.group();
            boolean dup = false;
            for (int i = 0; i < links.length(); i++) {
                if (found.equals(links.optString(i))) {
                    dup = true;
                    break;
                }
            }
            if (!dup) links.put(found);
        }
        return links;
    }

    private String trimSafe(String val, int maxLen) {
        if (val == null) return "";
        String clean = val.replaceAll("[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]", "").trim();
        return clean.length() > maxLen ? clean.substring(0, maxLen) : clean;
    }

    private JSObject buildStatusObject() {
        List<LanEntry> entries = getLanAddressEntries();
        String ip = entries.isEmpty() ? "127.0.0.1" : entries.get(0).address;
        JSObject obj = new JSObject();
        obj.put("running", running.get());
        obj.put("port", listenPort);
        obj.put("deviceName", deviceName);
        obj.put("localIp", ip);
        obj.put("joinUrl", "http://" + ip + ":" + listenPort);
        obj.put("pairingPin", "");
        return obj;
    }

    private static class LanEntry {
        final String address;
        final String interfaceName;
        final String url;
        final int priority;

        LanEntry(String address, String interfaceName, String url, int priority) {
            this.address = address;
            this.interfaceName = interfaceName;
            this.url = url;
            this.priority = priority;
        }
    }

    private List<LanEntry> getLanAddressEntries() {
        List<LanEntry> entries = new ArrayList<>();
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                NetworkInterface iface = interfaces.nextElement();
                if (iface.isLoopback() || !iface.isUp()) continue;
                String ifName = iface.getName() != null ? iface.getName().toLowerCase(Locale.ROOT) : "";
                if (ifName.startsWith("tun") || ifName.startsWith("ppp") || ifName.startsWith("dummy")) {
                    continue;
                }

                Enumeration<InetAddress> addrs = iface.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress addr = addrs.nextElement();
                    if (addr instanceof Inet4Address && !addr.isLoopbackAddress()) {
                        String hostAddr = addr.getHostAddress();
                        if (hostAddr == null) continue;
                        int priority = scoreNetworkInterface(ifName, hostAddr);
                        if (priority <= 4) {
                            entries.add(new LanEntry(
                                hostAddr,
                                iface.getDisplayName() != null ? iface.getDisplayName() : iface.getName(),
                                "http://" + hostAddr + ":" + listenPort,
                                priority
                            ));
                        }
                    }
                }
            }
        } catch (Exception ignored) {}

        Collections.sort(entries, new Comparator<LanEntry>() {
            @Override
            public int compare(LanEntry a, LanEntry b) {
                return Integer.compare(a.priority, b.priority);
            }
        });
        return entries;
    }

    private int scoreNetworkInterface(String ifName, String ip) {
        boolean isCellular = ifName.contains("rmnet") || ifName.contains("ccmni") || ifName.contains("pdp");
        if (isCellular) return 5;
        boolean isWifiOrAp =
            ifName.startsWith("wlan")
                || ifName.startsWith("ap")
                || ifName.startsWith("swlan")
                || ifName.contains("softap")
                || ifName.contains("rndis")
                || ifName.contains("wifi");
        boolean isPrivate = ip.startsWith("192.168.") || ip.startsWith("10.") || ip.matches("^172\\.(1[6-9]|2\\d|3[0-1])\\..*");
        if (isWifiOrAp && isPrivate) return 0;
        if (isWifiOrAp) return 1;
        if (isPrivate) return 2;
        return 3;
    }

    private List<InetAddress> getLanBroadcastAddresses() {
        List<InetAddress> bcasts = new ArrayList<>();
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                NetworkInterface iface = interfaces.nextElement();
                if (iface.isLoopback() || !iface.isUp()) continue;
                String ifName = iface.getName() != null ? iface.getName().toLowerCase(Locale.ROOT) : "";
                if (ifName.contains("rmnet") || ifName.contains("ccmni") || ifName.startsWith("tun")) continue;
                for (InterfaceAddress ia : iface.getInterfaceAddresses()) {
                    if (ia.getAddress() instanceof Inet4Address && ia.getBroadcast() != null) {
                        bcasts.add(ia.getBroadcast());
                    }
                }
            }
            bcasts.add(InetAddress.getByName("255.255.255.255"));
        } catch (Exception ignored) {}
        return bcasts;
    }

    private String guessMimeType(String filename) {
        String lower = filename.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".gif")) return "image/gif";
        if (lower.endsWith(".mp4")) return "video/mp4";
        if (lower.endsWith(".mov")) return "video/quicktime";
        if (lower.endsWith(".mp3")) return "audio/mpeg";
        if (lower.endsWith(".pdf")) return "application/pdf";
        if (lower.endsWith(".zip")) return "application/zip";
        if (lower.endsWith(".txt")) return "text/plain";
        return "application/octet-stream";
    }

    private String guessWebAssetMimeType(String relPath) {
        String lower = relPath.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".html")) return "text/html; charset=utf-8";
        if (lower.endsWith(".js")) return "application/javascript; charset=utf-8";
        if (lower.endsWith(".css")) return "text/css; charset=utf-8";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".ico")) return "image/x-icon";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".woff")) return "font/woff";
        if (lower.endsWith(".json")) return "application/json; charset=utf-8";
        if (lower.endsWith(".webmanifest")) return "application/manifest+json; charset=utf-8";
        return "application/octet-stream";
    }

    private static class LineResult {
        final String line;
        final long bytesConsumed;

        LineResult(String line, long bytesConsumed) {
            this.line = line;
            this.bytesConsumed = bytesConsumed;
        }
    }

    private LineResult readLineWithCount(BufferedInputStream input) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        long count = 0;
        while (true) {
            int b = input.read();
            if (b == -1) {
                if (count == 0) return null;
                return new LineResult(new String(baos.toByteArray(), StandardCharsets.UTF_8), count);
            }
            count++;
            if (b == '\n') break;
            if (b != '\r') baos.write(b);
        }
        return new LineResult(new String(baos.toByteArray(), StandardCharsets.UTF_8), count);
    }

    private LineResult readLineLimitedWithCount(BufferedInputStream input, long remaining) throws IOException {
        if (remaining <= 0) return null;
        return readLineWithCount(input);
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
            + "Access-Control-Allow-Private-Network: true\r\n"
            + "Access-Control-Allow-Methods: GET, POST, PATCH, DELETE, OPTIONS\r\n"
            + "Access-Control-Allow-Headers: Content-Type, Authorization\r\n"
            + "Connection: close\r\n\r\n";
        output.write(res.getBytes(StandardCharsets.US_ASCII));
        output.flush();
    }

    private void sendJson(BufferedOutputStream output, int status, String json) throws IOException {
        byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
        String header = "HTTP/1.1 " + status + (status == 200 ? " OK" : " Error") + "\r\n"
            + "Access-Control-Allow-Origin: *\r\n"
            + "Access-Control-Allow-Private-Network: true\r\n"
            + "Content-Type: application/json; charset=utf-8\r\n"
            + "Content-Length: " + bytes.length + "\r\n"
            + "Connection: close\r\n\r\n";
        output.write(header.getBytes(StandardCharsets.US_ASCII));
        output.write(bytes);
        output.flush();
    }
}
