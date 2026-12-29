package id.tactiledrop.app;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.res.AssetManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.hardware.SensorManager;
import android.hardware.display.DisplayManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.Size;
import android.view.OrientationEventListener;
import android.view.Surface;
import android.view.View;
import android.view.Window;
import android.webkit.MimeTypeMap;
import android.webkit.URLUtil;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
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
import java.net.URI;
import java.net.URL;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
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
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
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
    private volatile boolean requirePin = false;
    private final String pairingPin = generateSixDigitPin();
    private final byte[] sessionSecret = generateRandomSecret();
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
    private static final int MAX_BASE64_BYTES = 45 * 1024 * 1024;

    private OrientationEventListener orientationListener = null;
    private DisplayManager.DisplayListener displayListener = null;
    private volatile int lastPhysicalUprightCW = 0;
    private volatile int lastEmittedRelativeCW = -1;
    private Integer savedRequestedOrientation = null;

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
        String rawDataBase64 = call.getString("dataBase64");
        String rawFilename = call.getString("filename");
        String rawMime = call.getString("mimeType");
        boolean targetWhatsApp = Boolean.TRUE.equals(call.getBoolean("targetWhatsApp", false));
        String safeText = sanitizeShareText(rawText);

        boolean hasUrl = rawUrl != null && !rawUrl.trim().isEmpty();
        boolean hasBase64 = rawDataBase64 != null && !rawDataBase64.trim().isEmpty();
        if (!hasUrl && !hasBase64 && safeText.isEmpty()) {
            call.reject("Tidak ada konten untuk dibagikan.");
            return;
        }

        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                Intent shareIntent = new Intent(Intent.ACTION_SEND);
                if (hasBase64) {
                    byte[] decoded = decodeBase64Payload(rawDataBase64);
                    String candidateName = (rawFilename != null && !rawFilename.trim().isEmpty())
                        ? rawFilename.trim()
                        : ("HayyanDrop_" + System.currentTimeMillis() + ".jpg");
                    String safeName = sanitizeFilenameStatic(candidateName);

                    File outDir = new File(getContext().getCacheDir(), "shared_out");
                    if (!outDir.exists()) outDir.mkdirs();
                    cleanupOldCacheFiles(outDir, 60 * 60 * 1000L);
                    File outFile = resolveUniqueFileStatic(outDir, safeName);

                    try (OutputStream out = new BufferedOutputStream(new FileOutputStream(outFile), 65536)) {
                        out.write(decoded);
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
                } else if (hasUrl) {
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
    public void downloadBase64File(PluginCall call) {
        String rawDataBase64 = call.getString("dataBase64");
        String rawFilename = call.getString("filename");
        String rawMime = call.getString("mimeType");
        if (rawDataBase64 == null || rawDataBase64.trim().isEmpty()) {
            call.reject("Data file kosong.");
            return;
        }

        executor.execute(() -> {
            try {
                byte[] bytes = decodeBase64Payload(rawDataBase64);
                String safeName = sanitizeFilename(
                    rawFilename != null && !rawFilename.trim().isEmpty()
                        ? rawFilename.trim()
                        : ("HayyanDrop_" + System.currentTimeMillis())
                );
                String mime = (rawMime != null && !rawMime.trim().isEmpty())
                    ? rawMime.trim()
                    : guessMimeType(safeName);
                File privateDir = getPrivateDownloadDir();
                File localFile = resolveUniqueFile(privateDir, safeName);
                try (OutputStream out = new BufferedOutputStream(new FileOutputStream(localFile), 65536)) {
                    out.write(bytes);
                }
                String exportedName = exportToPublicDownloads(localFile, safeName, mime);
                JSObject res = new JSObject();
                res.put("saved", true);
                res.put("filename", exportedName);
                res.put("location", "Downloads/HayyanDrop");
                call.resolve(res);
            } catch (Exception err) {
                call.reject(err.getMessage() != null ? err.getMessage() : "Gagal menyimpan file ke HP.");
            }
        });
    }

    @PluginMethod
    public void saveTimestampPhoto(PluginCall call) {
        String rawDataBase64 = call.getString("dataBase64");
        String cleanRawDataBase64 = call.getString("rawDataBase64");
        String metaJson = call.getString("metaJson");
        String replaceUriStr = call.getString("replaceUri");
        String rawFilename = call.getString("filename");
        String rawMime = call.getString("mimeType");
        if (rawDataBase64 == null || rawDataBase64.trim().isEmpty()) {
            call.reject("Data foto tidak tersedia.");
            return;
        }

        executor.execute(() -> {
            try {
                byte[] bytes = decodeBase64Payload(rawDataBase64);
                byte[] cleanRawBytes = (cleanRawDataBase64 != null && !cleanRawDataBase64.trim().isEmpty())
                    ? decodeBase64Payload(cleanRawDataBase64)
                    : null;
                String candidate = (rawFilename != null && !rawFilename.trim().isEmpty())
                    ? rawFilename.trim()
                    : ("HayyanDrop_TS_" + System.currentTimeMillis() + ".jpg");
                String safeName = sanitizeFilename(candidate);
                String mime = (rawMime != null && !rawMime.trim().isEmpty())
                    ? rawMime.trim()
                    : guessMimeType(safeName);

                Context ctx = getContext();
                if (ctx == null) {
                    call.reject("Konteks aplikasi tidak tersedia.");
                    return;
                }

                String savedUriStr = "";
                String finalName = safeName;

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentResolver resolver = ctx.getContentResolver();
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Images.Media.DISPLAY_NAME, safeName);
                    values.put(MediaStore.Images.Media.MIME_TYPE, mime);
                    values.put(
                        MediaStore.Images.Media.RELATIVE_PATH,
                        Environment.DIRECTORY_PICTURES + "/HayyanDrop"
                    );
                    values.put(MediaStore.Images.Media.DATE_TAKEN, System.currentTimeMillis());
                    values.put(MediaStore.Images.Media.IS_PENDING, 1);

                    Uri uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) {
                        call.reject("Gagal membuat entri Galeri.");
                        return;
                    }
                    try (OutputStream out = resolver.openOutputStream(uri)) {
                        if (out == null) {
                            resolver.delete(uri, null, null);
                            call.reject("Gagal menulis foto ke Galeri.");
                            return;
                        }
                        out.write(bytes);
                    } catch (Exception writeErr) {
                        try { resolver.delete(uri, null, null); } catch (Exception ignored) {}
                        throw writeErr;
                    }
                    values.clear();
                    values.put(MediaStore.Images.Media.IS_PENDING, 0);
                    resolver.update(uri, values, null, null);
                    savedUriStr = uri.toString();
                    String queriedName = queryUriDisplayName(resolver, uri, mime);
                    if (queriedName != null && !queriedName.isEmpty()) {
                        finalName = queriedName;
                    }
                } else {
                    File picDir = new File(
                        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES),
                        "HayyanDrop"
                    );
                    if (!picDir.exists()) picDir.mkdirs();
                    File destFile = resolveUniqueFile(picDir, safeName);
                    try (OutputStream out = new BufferedOutputStream(new FileOutputStream(destFile), 65536)) {
                        out.write(bytes);
                    }
                    MediaScannerConnection.scanFile(
                        ctx,
                        new String[]{destFile.getAbsolutePath()},
                        new String[]{mime},
                        null
                    );
                    savedUriStr = Uri.fromFile(destFile).toString();
                    finalName = destFile.getName();
                }

                boolean hasDraft = false;
                if (cleanRawBytes != null && metaJson != null && !metaJson.trim().isEmpty()) {
                    hasDraft = saveTimestampDraft(ctx, savedUriStr, cleanRawBytes, metaJson);
                }

                if (replaceUriStr != null && !replaceUriStr.trim().isEmpty() && !replaceUriStr.trim().equals(savedUriStr)) {
                    try {
                        Uri oldUri = Uri.parse(replaceUriStr.trim());
                        if (isAllowedGalleryUri(oldUri)) {
                            if ("file".equalsIgnoreCase(oldUri.getScheme()) && oldUri.getPath() != null) {
                                File oldFile = new File(oldUri.getPath());
                                if (oldFile.exists()) oldFile.delete();
                            } else {
                                ctx.getContentResolver().delete(oldUri, null, null);
                            }
                            deleteTimestampDraft(ctx, replaceUriStr.trim());
                        }
                    } catch (Exception ignored) {}
                }

                JSObject res = new JSObject();
                res.put("saved", true);
                res.put("filename", finalName);
                res.put("location", "Pictures/HayyanDrop");
                res.put("uri", savedUriStr);
                res.put("mimeType", mime);
                res.put("hasEditableDraft", hasDraft);
                call.resolve(res);
            } catch (Exception err) {
                call.reject(err.getMessage() != null ? err.getMessage() : "Gagal menyimpan foto ke Galeri.");
            }
        });
    }

    @PluginMethod
    public void listTimestampPhotos(PluginCall call) {
        executor.execute(() -> {
            JSArray items = new JSArray();
            Context ctx = getContext();
            if (ctx == null) {
                JSObject res = new JSObject();
                res.put("items", items);
                call.resolve(res);
                return;
            }

            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentResolver resolver = ctx.getContentResolver();
                    String[] projection = new String[]{
                        MediaStore.Images.Media._ID,
                        MediaStore.Images.Media.DISPLAY_NAME,
                        MediaStore.Images.Media.MIME_TYPE,
                        MediaStore.Images.Media.DATE_ADDED
                    };
                    String selection = MediaStore.Images.Media.RELATIVE_PATH + " LIKE ?";
                    String[] selectionArgs = new String[]{Environment.DIRECTORY_PICTURES + "/HayyanDrop%"};
                    String sortOrder = MediaStore.Images.Media.DATE_ADDED + " DESC";

                    try (Cursor cursor = resolver.query(
                        MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                        projection,
                        selection,
                        selectionArgs,
                        sortOrder
                    )) {
                        if (cursor != null) {
                            int idCol = cursor.getColumnIndexOrThrow(MediaStore.Images.Media._ID);
                            int nameCol = cursor.getColumnIndexOrThrow(MediaStore.Images.Media.DISPLAY_NAME);
                            int mimeCol = cursor.getColumnIndexOrThrow(MediaStore.Images.Media.MIME_TYPE);
                            int dateCol = cursor.getColumnIndexOrThrow(MediaStore.Images.Media.DATE_ADDED);

                            while (cursor.moveToNext() && items.length() < 24) {
                                long id = cursor.getLong(idCol);
                                String name = cursor.getString(nameCol);
                                String mime = cursor.getString(mimeCol);
                                long dateAddedSec = cursor.getLong(dateCol);
                                Uri itemUri = Uri.withAppendedPath(
                                    MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                                    String.valueOf(id)
                                );
                                String thumb = buildThumbnailDataUrl(resolver, itemUri);
                                if (thumb == null) continue;

                                JSObject entry = new JSObject();
                                entry.put("id", String.valueOf(id));
                                entry.put("uri", itemUri.toString());
                                entry.put("filename", name != null ? name : ("HayyanDrop_" + id + ".jpg"));
                                entry.put("mimeType", mime != null ? mime : "image/jpeg");
                                entry.put("dateAdded", dateAddedSec * 1000L);
                                entry.put("thumbDataUrl", thumb);
                                entry.put("hasEditableDraft", hasTimestampDraft(ctx, itemUri.toString()));
                                items.put(entry);
                            }
                        }
                    }
                } else {
                    File picDir = new File(
                        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES),
                        "HayyanDrop"
                    );
                    File[] files = picDir.exists() ? picDir.listFiles() : null;
                    if (files != null) {
                        List<File> list = new ArrayList<>();
                        for (File f : files) {
                            if (f.isFile()) list.add(f);
                        }
                        Collections.sort(list, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
                        for (File f : list) {
                            if (items.length() >= 24) break;
                            String thumb = buildThumbnailDataUrlFromFile(f);
                            if (thumb == null) continue;
                            String uriStr = Uri.fromFile(f).toString();
                            JSObject entry = new JSObject();
                            entry.put("id", f.getName());
                            entry.put("uri", uriStr);
                            entry.put("filename", f.getName());
                            entry.put("mimeType", guessMimeType(f.getName()));
                            entry.put("dateAdded", f.lastModified());
                            entry.put("thumbDataUrl", thumb);
                            entry.put("hasEditableDraft", hasTimestampDraft(ctx, uriStr));
                            items.put(entry);
                        }
                    }
                }
            } catch (Throwable ignored) {
                // Return available items safely (guard against MediaStore/OOM errors)
            }

            JSObject res = new JSObject();
            res.put("items", items);
            call.resolve(res);
        });
    }

    @PluginMethod
    public void readTimestampPhoto(PluginCall call) {
        String rawUri = call.getString("uri");
        if (rawUri == null || rawUri.trim().isEmpty()) {
            call.reject("URI foto tidak valid.");
            return;
        }
        executor.execute(() -> {
            try {
                Uri uri = Uri.parse(rawUri.trim());
                if (!isAllowedGalleryUri(uri)) {
                    call.reject("Akses URI foto tidak diizinkan.");
                    return;
                }
                Context ctx = getContext();
                ContentResolver resolver = ctx.getContentResolver();
                String mime = resolver.getType(uri);
                String name = queryUriDisplayName(resolver, uri, mime);
                byte[] bytes;
                try (InputStream in = resolver.openInputStream(uri);
                     ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
                    if (in == null) {
                        call.reject("Foto tidak dapat dibuka.");
                        return;
                    }
                    byte[] buf = new byte[65536];
                    int n;
                    int total = 0;
                    while ((n = in.read(buf)) > 0) {
                        total += n;
                        if (total > MAX_BASE64_BYTES) {
                            call.reject("Ukuran foto melebihi batas.");
                            return;
                        }
                        baos.write(buf, 0, n);
                    }
                    bytes = baos.toByteArray();
                }

                JSObject res = new JSObject();
                res.put("dataBase64", Base64.encodeToString(bytes, Base64.NO_WRAP));
                res.put("mimeType", mime != null && !mime.isEmpty() ? mime : guessMimeType(name));
                res.put("filename", name);

                String key = draftKeyForUri(uri.toString());
                File draftsDir = getDraftsDir(ctx);
                File rawFile = key != null ? new File(draftsDir, key + ".raw") : null;
                File metaFile = key != null ? new File(draftsDir, key + ".json") : null;
                if (rawFile != null && metaFile != null && rawFile.isFile() && metaFile.isFile()) {
                    try {
                        byte[] rawBytes = readFileBytesBounded(rawFile);
                        byte[] metaBytes = readFileBytesBounded(metaFile);
                        if (rawBytes != null && metaBytes != null) {
                            res.put("hasEditableDraft", true);
                            res.put("rawDataBase64", Base64.encodeToString(rawBytes, Base64.NO_WRAP));
                            res.put("metaJson", new String(metaBytes, StandardCharsets.UTF_8));
                        } else {
                            res.put("hasEditableDraft", false);
                        }
                    } catch (Exception ignored) {
                        res.put("hasEditableDraft", false);
                    }
                } else {
                    res.put("hasEditableDraft", false);
                }

                call.resolve(res);
            } catch (Exception err) {
                call.reject(err.getMessage() != null ? err.getMessage() : "Gagal membaca foto.");
            }
        });
    }

    @PluginMethod
    public void deleteTimestampPhoto(PluginCall call) {
        String rawUri = call.getString("uri");
        if (rawUri == null || rawUri.trim().isEmpty()) {
            call.reject("URI foto tidak valid.");
            return;
        }
        executor.execute(() -> {
            try {
                Uri uri = Uri.parse(rawUri.trim());
                if (!isAllowedGalleryUri(uri)) {
                    call.reject("Akses URI foto tidak diizinkan.");
                    return;
                }
                boolean deleted = false;
                if ("file".equalsIgnoreCase(uri.getScheme()) && uri.getPath() != null) {
                    File f = new File(uri.getPath());
                    deleted = f.exists() && f.delete();
                } else {
                    int rows = getContext().getContentResolver().delete(uri, null, null);
                    deleted = rows > 0;
                }
                deleteTimestampDraft(getContext(), uri.toString());
                JSObject res = new JSObject();
                res.put("deleted", deleted);
                call.resolve(res);
            } catch (Exception err) {
                call.reject(err.getMessage() != null ? err.getMessage() : "Gagal menghapus foto.");
            }
        });
    }

    private File getDraftsDir(Context ctx) {
        File dir = new File(ctx.getFilesDir(), "ts_drafts");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private String draftKeyForUri(String uriStr) {
        if (uriStr == null || uriStr.isEmpty()) return null;
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(uriStr.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < 16 && i < digest.length; i++) {
                sb.append(String.format(Locale.ROOT, "%02x", digest[i] & 0xff));
            }
            return sb.toString();
        } catch (Exception e) {
            return null;
        }
    }

    private boolean hasTimestampDraft(Context ctx, String uriStr) {
        String key = draftKeyForUri(uriStr);
        if (key == null) return false;
        File dir = getDraftsDir(ctx);
        return new File(dir, key + ".raw").isFile() && new File(dir, key + ".json").isFile();
    }

    private boolean saveTimestampDraft(Context ctx, String uriStr, byte[] rawBytes, String metaJson) {
        String key = draftKeyForUri(uriStr);
        if (key == null) return false;
        try {
            File dir = getDraftsDir(ctx);
            File rawFile = new File(dir, key + ".raw");
            File metaFile = new File(dir, key + ".json");
            try (OutputStream out = new BufferedOutputStream(new FileOutputStream(rawFile), 65536)) {
                out.write(rawBytes);
            }
            try (OutputStream out = new BufferedOutputStream(new FileOutputStream(metaFile), 8192)) {
                out.write(metaJson.getBytes(StandardCharsets.UTF_8));
            }
            pruneOldDrafts(dir, 30);
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    private void deleteTimestampDraft(Context ctx, String uriStr) {
        String key = draftKeyForUri(uriStr);
        if (key == null) return;
        File dir = getDraftsDir(ctx);
        try { new File(dir, key + ".raw").delete(); } catch (Exception ignored) {}
        try { new File(dir, key + ".json").delete(); } catch (Exception ignored) {}
    }

    private void pruneOldDrafts(File dir, int maxPairs) {
        File[] metas = dir.listFiles((d, name) -> name.endsWith(".json"));
        if (metas == null || metas.length <= maxPairs) return;
        java.util.Arrays.sort(metas, (a, b) -> Long.compare(a.lastModified(), b.lastModified()));
        int toRemove = metas.length - maxPairs;
        for (int i = 0; i < toRemove; i++) {
            String name = metas[i].getName();
            String stem = name.substring(0, name.length() - 5);
            try { metas[i].delete(); } catch (Exception ignored) {}
            try { new File(dir, stem + ".raw").delete(); } catch (Exception ignored) {}
        }
    }

    private byte[] readFileBytesBounded(File file) throws IOException {
        if (file.length() > MAX_BASE64_BYTES) return null;
        try (InputStream in = new BufferedInputStream(new FileInputStream(file), 65536);
             ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) {
                baos.write(buf, 0, n);
            }
            return baos.toByteArray();
        }
    }

    @PluginMethod
    public void startOrientationWatch(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            JSObject res = new JSObject();
            res.put("relativeRotationCW", 0);
            res.put("physicalRotationCW", 0);
            res.put("screenRotationCW", 0);
            call.resolve(res);
            return;
        }

        Handler mainHandler = new Handler(Looper.getMainLooper());
        mainHandler.post(() -> {
            stopOrientationWatchInternal(false);
            lastEmittedRelativeCW = -1;

            int initialScreenCW = getScreenRotationCW();
            lastPhysicalUprightCW = initialScreenCW;

            // Lock Activity to portrait while camera is open so Android WebView's
            // VideoCaptureCamera2 stays in Surface.ROTATION_0 (prevents front camera 180-deg
            // upside-down bug in landscape). Virtual rotation handles portrait & landscape UI.
            Activity activity = getActivity();
            if (activity != null && !activity.isFinishing() && !activity.isDestroyed()) {
                if (savedRequestedOrientation == null) {
                    savedRequestedOrientation = activity.getRequestedOrientation();
                }
                activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
                applyImmersiveSystemBars(activity, true);
            }

            final AtomicBoolean callResolved = new AtomicBoolean(false);
            final Runnable resolveOrientationCall = () -> {
                if (callResolved.compareAndSet(false, true)) {
                    int screenCW = getScreenRotationCW();
                    int relCW = computeRelativeRotationCW(screenCW, lastPhysicalUprightCW);
                    lastEmittedRelativeCW = relCW;
                    JSObject res = new JSObject();
                    res.put("relativeRotationCW", relCW);
                    res.put("physicalRotationCW", lastPhysicalUprightCW);
                    res.put("screenRotationCW", screenCW);
                    call.resolve(res);
                }
            };

            orientationListener = new OrientationEventListener(ctx, SensorManager.SENSOR_DELAY_UI) {
                @Override
                public void onOrientationChanged(int orientation) {
                    if (orientation == OrientationEventListener.ORIENTATION_UNKNOWN) return;
                    int nextPhysical = lastPhysicalUprightCW;
                    if (orientation >= 325 || orientation <= 35) {
                        nextPhysical = 0;
                    } else if (orientation >= 55 && orientation <= 125) {
                        nextPhysical = 270;
                    } else if (orientation >= 145 && orientation <= 215) {
                        nextPhysical = 180;
                    } else if (orientation >= 235 && orientation <= 305) {
                        nextPhysical = 90;
                    }
                    if (nextPhysical != lastPhysicalUprightCW) {
                        lastPhysicalUprightCW = nextPhysical;
                        emitOrientationIfChanged();
                    }
                }
            };
            if (orientationListener.canDetectOrientation()) {
                orientationListener.enable();
            }

            DisplayManager dm = (DisplayManager) ctx.getSystemService(Context.DISPLAY_SERVICE);
            if (dm != null) {
                displayListener = new DisplayManager.DisplayListener() {
                    @Override
                    public void onDisplayAdded(int displayId) {}
                    @Override
                    public void onDisplayRemoved(int displayId) {}
                    @Override
                    public void onDisplayChanged(int displayId) {
                        mainHandler.postDelayed(() -> {
                            int updatedScreenCW = getScreenRotationCW();
                            if (updatedScreenCW != 0) {
                                lastPhysicalUprightCW = updatedScreenCW;
                            }
                            emitOrientationIfChanged();
                            if (updatedScreenCW == 0) {
                                resolveOrientationCall.run();
                            }
                        }, 60L);
                    }
                };
                dm.registerDisplayListener(displayListener, mainHandler);
            }

            if (initialScreenCW == 0) {
                resolveOrientationCall.run();
            } else {
                // Wait briefly for portrait lock transition to complete before WebView starts camera
                mainHandler.postDelayed(resolveOrientationCall, 350L);
            }
        });
    }

    @PluginMethod
    public void stopOrientationWatch(PluginCall call) {
        Handler mainHandler = new Handler(Looper.getMainLooper());
        mainHandler.post(() -> stopOrientationWatchInternal(true));
        JSObject res = new JSObject();
        res.put("stopped", true);
        call.resolve(res);
    }

    private void stopOrientationWatchInternal(boolean restoreActivityOrientation) {
        try {
            if (orientationListener != null) {
                orientationListener.disable();
                orientationListener = null;
            }
        } catch (Exception ignored) {}
        try {
            Context ctx = getContext();
            if (displayListener != null && ctx != null) {
                DisplayManager dm = (DisplayManager) ctx.getSystemService(Context.DISPLAY_SERVICE);
                if (dm != null) dm.unregisterDisplayListener(displayListener);
                displayListener = null;
            }
        } catch (Exception ignored) {}
        lastEmittedRelativeCW = -1;

        if (restoreActivityOrientation) {
            try {
                Activity activity = getActivity();
                if (activity != null && !activity.isFinishing() && !activity.isDestroyed()) {
                    applyImmersiveSystemBars(activity, false);
                    if (savedRequestedOrientation != null) {
                        int prevOrientation = savedRequestedOrientation;
                        savedRequestedOrientation = null;
                        activity.setRequestedOrientation(prevOrientation);
                    }
                }
            } catch (Exception ignored) {}
        }
    }

    private void applyImmersiveSystemBars(Activity activity, boolean enabled) {
        try {
            Window window = activity.getWindow();
            if (window == null) return;
            View decor = window.getDecorView();
            if (decor == null) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                WindowInsetsControllerCompat controller =
                    WindowCompat.getInsetsController(window, decor);
                if (controller != null) {
                    if (enabled) {
                        controller.setSystemBarsBehavior(
                            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                        );
                        controller.hide(WindowInsetsCompat.Type.systemBars());
                    } else {
                        controller.show(WindowInsetsCompat.Type.systemBars());
                    }
                }
            } else {
                @SuppressWarnings("deprecation")
                int flags = enabled
                    ? (View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION)
                    : View.SYSTEM_UI_FLAG_VISIBLE;
                //noinspection deprecation
                decor.setSystemUiVisibility(flags);
            }
        } catch (Throwable ignored) {}
    }

    private int getScreenRotationCW() {
        int rot = Surface.ROTATION_0;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                && getActivity() != null
                && getActivity().getDisplay() != null) {
                rot = getActivity().getDisplay().getRotation();
            } else if (getActivity() != null) {
                rot = getActivity().getWindowManager().getDefaultDisplay().getRotation();
            }
        } catch (Exception ignored) {}
        if (rot == Surface.ROTATION_90) return 90;
        if (rot == Surface.ROTATION_180) return 180;
        if (rot == Surface.ROTATION_270) return 270;
        return 0;
    }

    private int computeRelativeRotationCW(int screenCW, int physicalUprightCW) {
        // Only skip virtual rotation when the OS display itself is rotated (e.g. tablet/split-screen).
        if (screenCW != 0) {
            return 0;
        }
        return (physicalUprightCW - screenCW + 360) % 360;
    }

    private void emitOrientationIfChanged() {
        int screenCW = getScreenRotationCW();
        int relCW = computeRelativeRotationCW(screenCW, lastPhysicalUprightCW);
        if (relCW != lastEmittedRelativeCW) {
            lastEmittedRelativeCW = relCW;
            JSObject payload = new JSObject();
            payload.put("relativeRotationCW", relCW);
            payload.put("physicalRotationCW", lastPhysicalUprightCW);
            payload.put("screenRotationCW", screenCW);
            notifyListeners("deviceOrientation", payload, false);
        }
    }

    private byte[] decodeBase64Payload(String raw) {
        String clean = raw.trim();
        int commaIdx = clean.indexOf(',');
        if (clean.startsWith("data:") && commaIdx >= 0) {
            clean = clean.substring(commaIdx + 1);
        }
        if (clean.length() > (MAX_BASE64_BYTES * 4L) / 3L + 64) {
            throw new IllegalArgumentException("Ukuran file terlalu besar.");
        }
        return Base64.decode(clean, Base64.DEFAULT);
    }

    private boolean isAllowedGalleryUri(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        if ("content".equalsIgnoreCase(scheme)) {
            return "media".equalsIgnoreCase(uri.getAuthority())
                && uri.getPath() != null
                && uri.getPath().contains("/images/");
        }
        if ("file".equalsIgnoreCase(scheme) && uri.getPath() != null) {
            try {
                File target = new File(uri.getPath()).getCanonicalFile();
                File picDir = new File(
                    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES),
                    "HayyanDrop"
                ).getCanonicalFile();
                return target.getPath().startsWith(picDir.getPath() + File.separator);
            } catch (Exception ignored) {
                return false;
            }
        }
        return false;
    }

    private String buildThumbnailDataUrl(ContentResolver resolver, Uri uri) {
        Bitmap bmp = null;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                bmp = resolver.loadThumbnail(uri, new Size(200, 200), null);
            } else {
                BitmapFactory.Options bounds = new BitmapFactory.Options();
                bounds.inJustDecodeBounds = true;
                try (InputStream in = resolver.openInputStream(uri)) {
                    BitmapFactory.decodeStream(in, null, bounds);
                }
                BitmapFactory.Options opts = new BitmapFactory.Options();
                opts.inSampleSize = computeSampleSize(bounds.outWidth, bounds.outHeight, 200);
                try (InputStream in2 = resolver.openInputStream(uri)) {
                    bmp = BitmapFactory.decodeStream(in2, null, opts);
                }
            }
            if (bmp == null) return null;
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            bmp.compress(Bitmap.CompressFormat.JPEG, 76, baos);
            return "data:image/jpeg;base64," + Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
        } catch (Throwable ignored) {
            return null;
        } finally {
            if (bmp != null && !bmp.isRecycled()) bmp.recycle();
        }
    }

    private String buildThumbnailDataUrlFromFile(File file) {
        Bitmap bmp = null;
        try {
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(file.getAbsolutePath(), bounds);
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inSampleSize = computeSampleSize(bounds.outWidth, bounds.outHeight, 200);
            bmp = BitmapFactory.decodeFile(file.getAbsolutePath(), opts);
            if (bmp == null) return null;
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            bmp.compress(Bitmap.CompressFormat.JPEG, 76, baos);
            return "data:image/jpeg;base64," + Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
        } catch (Throwable ignored) {
            return null;
        } finally {
            if (bmp != null && !bmp.isRecycled()) bmp.recycle();
        }
    }

    private int computeSampleSize(int width, int height, int reqSize) {
        int inSampleSize = 1;
        if (height > reqSize || width > reqSize) {
            int halfH = height / 2;
            int halfW = width / 2;
            while ((halfH / inSampleSize) >= reqSize && (halfW / inSampleSize) >= reqSize) {
                inSampleSize *= 2;
            }
        }
        return Math.max(1, inSampleSize);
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
    public void locationPermissionCallback(PluginCall call) {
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
        if (bestLast != null
            && (nowMs - bestLast.getTime()) < 60_000L
            && (!bestLast.hasAccuracy() || bestLast.getAccuracy() <= 35f)) {
            call.resolve(locationToJs(bestLast));
            return;
        }

        List<String> providersToUse = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
            && lm.isProviderEnabled(LocationManager.FUSED_PROVIDER)) {
            providersToUse.add(LocationManager.FUSED_PROVIDER);
        }
        if (hasFine && lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
            providersToUse.add(LocationManager.GPS_PROVIDER);
        }
        if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
            providersToUse.add(LocationManager.NETWORK_PROVIDER);
        }

        if (providersToUse.isEmpty()) {
            if (bestLast != null) {
                call.resolve(locationToJs(bestLast));
            } else {
                call.reject("GPS dan lokasi jaringan sedang nonaktif.");
            }
            return;
        }

        Handler mainHandler = new Handler(Looper.getMainLooper());
        final AtomicBoolean done = new AtomicBoolean(false);
        final AtomicReference<Location> bestFix = new AtomicReference<>(
            (bestLast != null && (nowMs - bestLast.getTime()) < 120_000L) ? bestLast : null
        );

        mainHandler.post(() -> {
            final LocationListener listener = new LocationListener() {
                @Override
                public void onLocationChanged(Location loc) {
                    if (loc == null || done.get()) return;
                    Location currentBest = bestFix.get();
                    boolean isBetter = currentBest == null
                        || (loc.hasAccuracy() && (!currentBest.hasAccuracy() || loc.getAccuracy() <= currentBest.getAccuracy()));
                    if (isBetter) {
                        bestFix.set(loc);
                    }
                    boolean isFastGoodFix = !loc.hasAccuracy()
                        || loc.getAccuracy() <= 25f
                        || LocationManager.GPS_PROVIDER.equals(loc.getProvider())
                        || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && LocationManager.FUSED_PROVIDER.equals(loc.getProvider()));
                    if (isFastGoodFix && done.compareAndSet(false, true)) {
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

            boolean registeredAny = false;
            for (String p : providersToUse) {
                try {
                    lm.requestLocationUpdates(p, 0L, 0f, listener, Looper.getMainLooper());
                    registeredAny = true;
                } catch (SecurityException se) {
                    if (!registeredAny && done.compareAndSet(false, true)) {
                        call.reject("Akses lokasi ditolak sistem.");
                        return;
                    }
                } catch (Exception ignored) {}
            }

            if (!registeredAny) {
                if (done.compareAndSet(false, true)) {
                    Location chosen = bestFix.get() != null ? bestFix.get() : bestLast;
                    if (chosen != null) {
                        call.resolve(locationToJs(chosen));
                    } else {
                        call.reject("Gagal memulai pencarian GPS.");
                    }
                }
                return;
            }

            mainHandler.postDelayed(() -> {
                if (done.compareAndSet(false, true)) {
                    try { lm.removeUpdates(listener); } catch (Exception ignored) {}
                    Location collected = bestFix.get();
                    Location lateBest = pickBestLastKnownLocation(lm);
                    Location chosen = collected != null ? collected : (lateBest != null ? lateBest : bestLast);
                    if (chosen != null) {
                        call.resolve(locationToJs(chosen));
                    } else {
                        call.reject("Koordinat GPS belum ditemukan. Pastikan berada di area terbuka.");
                    }
                }
            }, 3200L);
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
        stopOrientationWatchInternal(true);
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
                sendCorsEmpty(output, headers);
                return;
            }

            if ("100-continue".equalsIgnoreCase(headers.get("expect"))) {
                output.write("HTTP/1.1 100 Continue\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
                output.flush();
            }

            InetAddress remoteAddr = s.getInetAddress();
            boolean isLoopback = remoteAddr != null && remoteAddr.isLoopbackAddress();
            String remoteIp = remoteAddr != null ? remoteAddr.getHostAddress() : "lan";
            boolean authorized = isAuthorizedRequest(isLoopback, headers, queryString);

            if ("GET".equals(method) && "/api/info".equals(pathOnly)) {
                registerWebPeerIfRemote(isLoopback, remoteIp, queryString);
                pruneStaleWebPeers();
                pruneStaleRadarPeers();

                List<LanEntry> lanList = getLanAddressEntries();
                String primaryIp = lanList.isEmpty() ? "127.0.0.1" : lanList.get(0).address;
                String primaryUrl = "http://" + primaryIp + ":" + listenPort;
                String primaryJoinUrl = requirePin ? (primaryUrl + "/?pin=" + pairingPin) : primaryUrl;

                JSONArray lanArray = new JSONArray();
                for (LanEntry entry : lanList) {
                    JSONObject obj = new JSONObject();
                    obj.put("address", entry.address);
                    obj.put("interfaceName", entry.interfaceName);
                    obj.put("url", entry.url);
                    obj.put("joinUrl", requirePin ? (entry.url + "/?pin=" + pairingPin) : entry.url);
                    lanArray.put(obj);
                }

                JSONObject payload = new JSONObject();
                payload.put("protocol", "tactiledrop/1");
                payload.put("deviceId", deviceId);
                payload.put("deviceName", deviceName);
                payload.put("port", listenPort);
                payload.put("isHost", isLoopback);
                payload.put("supportsWebSocket", false);
                payload.put("requirePin", requirePin);
                payload.put("authorized", authorized);
                if (isLoopback) {
                    payload.put("pairingPin", pairingPin);
                }
                payload.put("askBeforeReceive", false);
                payload.put("maxFileSizeMb", 4096);
                payload.put("primaryJoinUrl", primaryJoinUrl);
                payload.put("lanAddresses", lanArray);
                payload.put("radarPeers", new JSONArray(discoveredPeers.values()));
                payload.put("webPeers", new JSONArray(webPeers.values()));

                if (authorized) {
                    synchronized (receivedFilesList) {
                        payload.put("files", new JSONArray(receivedFilesList));
                    }
                    synchronized (textClips) {
                        payload.put("textClips", new JSONArray(textClips));
                    }
                } else {
                    payload.put("files", new JSONArray());
                    payload.put("textClips", new JSONArray());
                }
                sendJson(output, 200, payload.toString(), headers);
            } else if ("POST".equals(method) && "/api/pair/verify".equals(pathOnly)) {
                int len = parseIntSafe(headers.get("content-length"), 0);
                if (len <= 0 || len > 4096) {
                    sendJson(output, 400, "{\"error\":\"Format PIN tidak valid.\"}", headers);
                    return;
                }
                byte[] bodyBytes = readExact(input, len);
                JSONObject bodyJson = new JSONObject(new String(bodyBytes, StandardCharsets.UTF_8));
                String providedPin = bodyJson.optString("pin", "").trim();
                boolean pinMatch = !requirePin || MessageDigest.isEqual(
                    providedPin.getBytes(StandardCharsets.UTF_8),
                    pairingPin.getBytes(StandardCharsets.UTF_8)
                );
                if (!pinMatch) {
                    sendJson(output, 401, "{\"error\":\"PIN pairing salah.\"}", headers);
                    return;
                }
                String clientId = UUID.randomUUID().toString();
                String token = signSessionToken(clientId);
                JSONObject resp = new JSONObject();
                resp.put("authorized", true);
                resp.put("clientId", clientId);
                resp.put("token", token);
                resp.put("deviceName", deviceName);
                sendJson(output, 200, resp.toString(), headers);
            } else if ("PATCH".equals(method) && "/api/settings".equals(pathOnly)) {
                if (!isLoopback) {
                    sendJson(output, 403, "{\"error\":\"Hanya perangkat host yang bisa mengubah pengaturan.\"}", headers);
                    return;
                }
                int len = parseIntSafe(headers.get("content-length"), 0);
                if (len <= 0 || len > 8192) {
                    sendJson(output, 400, "{\"error\":\"Pengaturan tidak valid.\"}", headers);
                    return;
                }
                byte[] bodyBytes = readExact(input, len);
                JSONObject bodyJson = new JSONObject(new String(bodyBytes, StandardCharsets.UTF_8));
                if (bodyJson.has("requirePin")) {
                    requirePin = bodyJson.optBoolean("requirePin", requirePin);
                }
                if (bodyJson.has("deviceName")) {
                    String nextName = trimSafe(bodyJson.optString("deviceName", ""), 64);
                    if (!nextName.isEmpty()) deviceName = nextName;
                }
                JSONObject resp = new JSONObject();
                resp.put("requirePin", requirePin);
                resp.put("askBeforeReceive", false);
                resp.put("deviceName", deviceName);
                sendJson(output, 200, resp.toString(), headers);
            } else if ("POST".equals(method) && "/api/transfer/request".equals(pathOnly)) {
                if (!authorized) {
                    sendJson(output, 401, "{\"error\":\"Masukkan PIN pairing terlebih dahulu.\"}", headers);
                    return;
                }
                sendJson(output, 200, "{\"approvalRequired\":false,\"accepted\":true,\"approvalId\":\"auto\"}", headers);
            } else if ("POST".equals(method) && "/api/text".equals(pathOnly)) {
                if (!authorized) {
                    sendJson(output, 401, "{\"error\":\"Masukkan PIN pairing terlebih dahulu.\"}", headers);
                    return;
                }
                int len = parseIntSafe(headers.get("content-length"), 0);
                if (len <= 0 || len > 120_000) {
                    sendJson(output, 400, "{\"error\":\"Teks tidak valid\"}", headers);
                    return;
                }
                byte[] bodyBytes = readExact(input, len);
                JSONObject bodyJson = new JSONObject(new String(bodyBytes, StandardCharsets.UTF_8));
                String rawText = trimSafe(
                    bodyJson.optString("text", "").replace("\u0000", "").replace("\r\n", "\n"),
                    MAX_SHARE_TEXT_CHARS
                );
                if (rawText.isEmpty()) {
                    sendJson(output, 400, "{\"error\":\"Teks kosong\"}", headers);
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
                sendJson(output, 200, new JSONObject().put("clip", clip).toString(), headers);
            } else if ("DELETE".equals(method) && pathOnly.startsWith("/api/text/")) {
                if (!authorized) {
                    sendJson(output, 401, "{\"error\":\"Tidak diizinkan.\"}", headers);
                    return;
                }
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
                    sendJson(output, 200, "{\"removed\":true}", headers);
                } else {
                    sendJson(output, 404, "{\"error\":\"Teks tidak ditemukan\"}", headers);
                }
            } else if ("POST".equals(method) && "/api/upload".equals(pathOnly)) {
                if (!authorized) {
                    sendJson(output, 401, "{\"error\":\"Masukkan PIN pairing terlebih dahulu.\"}", headers);
                    return;
                }
                String rawContentType = headers.get("content-type");
                String contentType = rawContentType != null ? rawContentType : "";
                String boundary = extractBoundary(contentType);
                boolean isChunked = "chunked".equalsIgnoreCase(headers.get("transfer-encoding"));
                long contentLength = parseLongSafe(headers.get("content-length"), -1L);
                if (boundary.isEmpty() || (!isChunked && contentLength <= 0)) {
                    sendJson(output, 400, "{\"error\":\"Format upload multipart tidak valid.\"}", headers);
                    return;
                }
                String senderName = parseQueryParam(queryString, "senderName");
                if (senderName == null || senderName.isEmpty()) senderName = "Perangkat";
                String senderId = parseQueryParam(queryString, "senderId");
                if (senderId == null || senderId.isEmpty()) senderId = remoteIp;
                String targetPeerId = parseQueryParam(queryString, "targetPeerId");
                String targetPeerName = parseQueryParam(queryString, "targetPeerName");

                BufferedInputStream uploadStream = isChunked
                    ? new BufferedInputStream(new HttpChunkedInputStream(input), 65536)
                    : input;
                long streamLimit = isChunked ? Long.MAX_VALUE : contentLength;

                JSONArray uploaded = streamMultipartFiles(
                    uploadStream,
                    streamLimit,
                    boundary,
                    senderName,
                    senderId,
                    targetPeerId,
                    targetPeerName,
                    isLoopback
                );
                if (uploaded.length() == 0) {
                    sendJson(output, 400, "{\"error\":\"Tidak ada file yang diterima.\"}", headers);
                    return;
                }
                sendJson(output, 200, new JSONObject().put("uploaded", uploaded).toString(), headers);
            } else if ("DELETE".equals(method) && pathOnly.startsWith("/api/transfers/")) {
                if (!authorized) {
                    sendJson(output, 401, "{\"error\":\"Tidak diizinkan.\"}", headers);
                    return;
                }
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
                    sendJson(output, 200, "{\"removed\":true}", headers);
                } else {
                    sendJson(output, 404, "{\"error\":\"Item tidak ditemukan\"}", headers);
                }
            } else if ("GET".equals(method) && pathOnly.startsWith("/api/files/") && pathOnly.endsWith("/download")) {
                if (!authorized) {
                    sendJson(output, 401, "{\"error\":\"PIN pairing diperlukan untuk mengunduh file.\"}", headers);
                    return;
                }
                String id = pathOnly.substring("/api/files/".length(), pathOnly.length() - "/download".length());
                JSONObject meta = receivedFilesMap.get(id);
                if (meta == null) {
                    sendJson(output, 404, "{\"error\":\"File tidak ditemukan\"}", headers);
                    return;
                }
                File file = new File(meta.optString("diskPath", ""));
                File baseDir = getPrivateDownloadDir().getCanonicalFile();
                if (!file.exists() || !file.getCanonicalPath().startsWith(baseDir.getPath() + File.separator)) {
                    sendJson(output, 404, "{\"error\":\"File sudah tidak tersedia\"}", headers);
                    return;
                }
                String fileName = meta.optString("name", "file");
                String safeHeaderName = fileName.replace("\"", "").replaceAll("[\\r\\n]", "");
                String encodedName = java.net.URLEncoder.encode(fileName, "UTF-8").replace("+", "%20");
                String mime = meta.optString("mimeType", "application/octet-stream");
                String header = "HTTP/1.1 200 OK\r\n"
                    + buildCorsHeaders(headers)
                    + "X-Content-Type-Options: nosniff\r\n"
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
                serveWebAsset(output, pathOnly, headers);
            } else {
                sendJson(output, 404, "{\"error\":\"Endpoint tidak ditemukan\"}", headers);
            }
        } catch (Exception err) {
            if (output != null) {
                try {
                    String msg = err.getMessage() != null ? err.getMessage() : "Kesalahan server lokal HP.";
                    sendJson(output, 500, new JSONObject().put("error", msg).toString(), Collections.emptyMap());
                } catch (Exception ignored) {}
            }
        }
    }

    private void serveWebAsset(BufferedOutputStream output, String pathOnly, Map<String, String> headers) throws IOException {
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
            sendJson(output, 404, "{\"error\":\"Aset UI tidak ditemukan\"}", headers);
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
                + buildCorsHeaders(headers)
                + "X-Content-Type-Options: nosniff\r\n"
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
                PartCopyResult skipRes = copyPartUntilBoundary(input, remaining, fullBodyBoundary, null);
                remaining = skipRes.remaining;
                if (!skipRes.boundaryFound) break;
            } else {
                String cleanName = sanitizeFilename(filename);
                File destFile = resolveUniqueFile(privateDir, cleanName);
                PartCopyResult copyRes;
                try (BufferedOutputStream bos = new BufferedOutputStream(new FileOutputStream(destFile), 65536)) {
                    copyRes = copyPartUntilBoundary(input, remaining, fullBodyBoundary, bos);
                }
                remaining = copyRes.remaining;
                if (!copyRes.boundaryFound) {
                    try { destFile.delete(); } catch (Exception ignored) {}
                    throw new IOException("Upload terputus sebelum file selesai diterima.");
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

    private static class PartCopyResult {
        final long remaining;
        final boolean boundaryFound;

        PartCopyResult(long remaining, boolean boundaryFound) {
            this.remaining = remaining;
            this.boundaryFound = boundaryFound;
        }
    }

    private PartCopyResult copyPartUntilBoundary(
        BufferedInputStream input,
        long remaining,
        byte[] boundary,
        OutputStream out
    ) throws IOException {
        byte[] ring = new byte[boundary.length];
        int filled = 0;
        int head = 0;

        while (remaining > 0) {
            int b = input.read();
            if (b == -1) break;
            remaining--;

            if (filled < boundary.length) {
                ring[filled++] = (byte) b;
            } else {
                if (out != null) out.write(ring[head] & 0xFF);
                ring[head] = (byte) b;
                head = (head + 1) % boundary.length;
            }

            if (filled == boundary.length && matchesRing(ring, head, boundary)) {
                return new PartCopyResult(remaining, true);
            }
        }
        if (out != null && filled > 0) {
            for (int i = 0; i < filled; i++) {
                out.write(ring[(head + i) % boundary.length] & 0xFF);
            }
        }
        return new PartCopyResult(remaining, false);
    }

    private boolean matchesRing(byte[] ring, int head, byte[] boundary) {
        int len = boundary.length;
        for (int i = 0; i < len; i++) {
            if (ring[(head + i) % len] != boundary[i]) return false;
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
        String base = "http://" + ip + ":" + listenPort;
        JSObject obj = new JSObject();
        obj.put("running", running.get());
        obj.put("port", listenPort);
        obj.put("deviceName", deviceName);
        obj.put("localIp", ip);
        obj.put("joinUrl", requirePin ? (base + "/?pin=" + pairingPin) : base);
        obj.put("pairingPin", requirePin ? pairingPin : "");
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

    private static String generateSixDigitPin() {
        int val = 100000 + new SecureRandom().nextInt(900000);
        return String.valueOf(val);
    }

    private static byte[] generateRandomSecret() {
        byte[] buf = new byte[32];
        new SecureRandom().nextBytes(buf);
        return buf;
    }

    private String computeHmacHex(String payload) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(sessionSecret, "HmacSHA256"));
            byte[] raw = mac.doFinal(payload.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(raw.length * 2);
            for (byte b : raw) {
                sb.append(String.format(Locale.ROOT, "%02x", b));
            }
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    private String signSessionToken(String clientId) {
        String payload = clientId + "." + System.currentTimeMillis();
        return payload + "." + computeHmacHex(payload);
    }

    private boolean verifySessionToken(String token) {
        if (token == null || token.isEmpty()) return false;
        String[] parts = token.split("\\.");
        if (parts.length != 3 || parts[0].isEmpty() || parts[1].isEmpty() || parts[2].isEmpty()) {
            return false;
        }
        String payload = parts[0] + "." + parts[1];
        String expected = computeHmacHex(payload);
        if (expected.isEmpty()) return false;
        if (!MessageDigest.isEqual(
            parts[2].getBytes(StandardCharsets.UTF_8),
            expected.getBytes(StandardCharsets.UTF_8)
        )) {
            return false;
        }
        long issuedAt = parseLongSafe(parts[1], -1L);
        long ageMs = System.currentTimeMillis() - issuedAt;
        return issuedAt > 0 && ageMs >= 0 && ageMs <= 24L * 60L * 60L * 1000L;
    }

    private boolean isAuthorizedRequest(boolean isLoopback, Map<String, String> headers, String queryString) {
        if (isLoopback || !requirePin) return true;
        String authHeader = headers.get("authorization");
        String token = null;
        if (authHeader != null && authHeader.startsWith("Bearer ")) {
            token = authHeader.substring(7).trim();
        }
        if (token == null || token.isEmpty()) {
            token = parseQueryParam(queryString, "token");
        }
        return verifySessionToken(token);
    }

    private String resolveAllowedCorsOrigin(Map<String, String> headers) {
        String origin = headers != null ? headers.get("origin") : null;
        if (origin == null || origin.isEmpty()) return null;
        if ("capacitor://localhost".equals(origin)
            || "http://localhost".equals(origin)
            || "https://localhost".equals(origin)) {
            return origin;
        }
        try {
            URI uri = URI.create(origin);
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if (host == null || (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme))) {
                return null;
            }
            if ("localhost".equalsIgnoreCase(host) || "127.0.0.1".equals(host)) {
                int port = uri.getPort();
                return (port == -1 || port == listenPort) ? origin : null;
            }
            if (host.startsWith("192.168.")
                || host.startsWith("10.")
                || host.matches("^172\\.(1[6-9]|2\\d|3[0-1])\\..*")) {
                return origin;
            }
        } catch (Exception ignored) {}
        return null;
    }

    private String buildCorsHeaders(Map<String, String> headers) {
        String allowed = resolveAllowedCorsOrigin(headers);
        if (allowed == null) {
            return "Access-Control-Allow-Private-Network: true\r\n";
        }
        return "Access-Control-Allow-Origin: " + allowed + "\r\n"
            + "Vary: Origin\r\n"
            + "Access-Control-Allow-Credentials: true\r\n"
            + "Access-Control-Allow-Private-Network: true\r\n";
    }

    private static class HttpChunkedInputStream extends InputStream {
        private final BufferedInputStream in;
        private int chunkRemaining = 0;
        private boolean eof = false;

        HttpChunkedInputStream(BufferedInputStream in) {
            this.in = in;
        }

        @Override
        public int read() throws IOException {
            byte[] one = new byte[1];
            int n = read(one, 0, 1);
            return n == -1 ? -1 : (one[0] & 0xFF);
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            if (eof) return -1;
            if (chunkRemaining == 0) {
                String sizeLine = readAsciiLine();
                if (sizeLine == null) {
                    eof = true;
                    return -1;
                }
                int semi = sizeLine.indexOf(';');
                if (semi >= 0) sizeLine = sizeLine.substring(0, semi);
                int nextSize;
                try {
                    nextSize = Integer.parseInt(sizeLine.trim(), 16);
                } catch (NumberFormatException ex) {
                    throw new IOException("Chunked header tidak valid.");
                }
                if (nextSize <= 0) {
                    eof = true;
                    // Drain optional trailing CRLF/headers
                    while (true) {
                        String trailer = readAsciiLine();
                        if (trailer == null || trailer.isEmpty()) break;
                    }
                    return -1;
                }
                chunkRemaining = nextSize;
            }
            int toRead = Math.min(len, chunkRemaining);
            int n = in.read(b, off, toRead);
            if (n == -1) {
                eof = true;
                return -1;
            }
            chunkRemaining -= n;
            if (chunkRemaining == 0) {
                readAsciiLine(); // Consume trailing CRLF after chunk data
            }
            return n;
        }

        private String readAsciiLine() throws IOException {
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            int count = 0;
            while (true) {
                int c = in.read();
                if (c == -1) return count == 0 ? null : new String(baos.toByteArray(), StandardCharsets.US_ASCII);
                count++;
                if (c == '\n') break;
                if (c != '\r') baos.write(c);
            }
            return new String(baos.toByteArray(), StandardCharsets.US_ASCII);
        }
    }

    private void sendCorsEmpty(BufferedOutputStream output, Map<String, String> headers) throws IOException {
        String res = "HTTP/1.1 204 No Content\r\n"
            + buildCorsHeaders(headers)
            + "Access-Control-Allow-Methods: GET, POST, PATCH, DELETE, OPTIONS\r\n"
            + "Access-Control-Allow-Headers: Content-Type, Authorization\r\n"
            + "Connection: close\r\n\r\n";
        output.write(res.getBytes(StandardCharsets.US_ASCII));
        output.flush();
    }

    private void sendJson(BufferedOutputStream output, int status, String json, Map<String, String> headers) throws IOException {
        byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
        String header = "HTTP/1.1 " + status + (status == 200 ? " OK" : " Error") + "\r\n"
            + buildCorsHeaders(headers)
            + "X-Content-Type-Options: nosniff\r\n"
            + "Content-Type: application/json; charset=utf-8\r\n"
            + "Content-Length: " + bytes.length + "\r\n"
            + "Connection: close\r\n\r\n";
        output.write(header.getBytes(StandardCharsets.US_ASCII));
        output.write(bytes);
        output.flush();
    }
}
