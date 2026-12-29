import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sea from 'node:sea';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { promisify } from 'node:util';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import QRCode from 'qrcode';
import { z } from 'zod';
import {
  getFolderPresets,
  getLanAddresses,
  isSeaRuntime,
  loadUserSettings,
  PROJECT_ROOT,
  saveUserSettings,
  validateDownloadDir,
  type ServerConfig
} from './config.js';
import { DiscoveryService } from './discovery.js';
import {
  generatePairingPin,
  isPathInsideRoot,
  resolveSafeDownloadPath,
  sanitizeFilename,
  sanitizePlainText,
  signSessionToken,
  SlidingWindowLimiter,
  verifySessionToken
} from './security.js';
import { TransferStore } from './transferStore.js';

interface WsSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: string, listener: (raw: Buffer | ArrayBuffer | Buffer[]) => void): void;
}

interface WsClientMeta {
  id: string;
  socket: WsSocketLike;
  name: string;
  platform: 'android' | 'ios' | 'desktop' | 'web';
  ip: string;
}

const PairVerifySchema = z.object({
  pin: z.string().trim().min(4).max(12),
  deviceName: z.string().trim().min(1).max(64).optional(),
  platform: z.enum(['android', 'ios', 'desktop', 'web']).optional()
});

const TextSendSchema = z.object({
  text: z.string().min(1).max(100_000),
  senderName: z.string().trim().max(64).optional(),
  senderId: z.string().trim().max(64).optional(),
  targetPeerId: z.string().trim().max(64).optional()
});

const execFileAsync = promisify(execFile);

const SettingsUpdateSchema = z.object({
  requirePin: z.boolean().optional(),
  askBeforeReceive: z.boolean().optional(),
  deviceName: z.string().trim().min(1).max(64).optional(),
  downloadDir: z.string().trim().min(1).max(512).optional()
});

const ApprovalAcceptSchema = z
  .object({
    downloadDir: z.string().trim().min(1).max(512).optional()
  })
  .optional();

const CreateFolderSchema = z.object({
  parentDir: z.string().trim().min(1).max(512),
  folderName: z.string().trim().min(1).max(120)
});

function listHostDrives(): string[] {
  if (process.platform !== 'win32') return ['/'];
  const drives: string[] = [];
  for (let code = 67; code <= 90; code += 1) {
    const drive = `${String.fromCharCode(code)}:\\`;
    try {
      if (fs.existsSync(drive)) drives.push(drive);
    } catch {
      // Skip inaccessible drive letters
    }
  }
  return drives;
}

function listDirectoryChildren(rawDir: string): {
  currentPath: string;
  parentPath: string | null;
  drives: string[];
  folders: Array<{ name: string; path: string }>;
} {
  let currentPath = path.resolve(rawDir);
  while (!fs.existsSync(currentPath)) {
    const parent = path.dirname(currentPath);
    if (parent === currentPath) break;
    currentPath = parent;
  }

  const parentCandidate = path.dirname(currentPath);
  const parentPath = parentCandidate !== currentPath ? parentCandidate : null;
  const folders: Array<{ name: string; path: string }> = [];

  try {
    const entries = fs.readdirSync(currentPath, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (
        entry.name.startsWith('.') ||
        entry.name.startsWith('$') ||
        /^(System Volume Information|Recovery|PerfLogs)$/i.test(entry.name)
      ) {
        continue;
      }
      folders.push({
        name: entry.name,
        path: path.join(currentPath, entry.name)
      });
    }
    folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  } catch {
    // Return empty list if directory lacks read permissions
  }

  return {
    currentPath,
    parentPath,
    drives: listHostDrives(),
    folders
  };
}

async function pickNativeWindowsFolder(initialDir: string): Promise<string | null> {
  if (process.platform !== 'win32') {
    throw new Error('Dialog pemilih folder bawaan hanya tersedia di Windows Desktop.');
  }
  const escapedInitial = initialDir.replace(/'/g, "''");
  const psScript = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '$owner = New-Object System.Windows.Forms.Form',
    '$owner.TopMost = $true',
    '$owner.StartPosition = "Manual"',
    '$owner.Location = New-Object System.Drawing.Point(-32000, -32000)',
    '$owner.Show()',
    '$owner.Activate()',
    '$dialog = New-Object System.Windows.Forms.OpenFileDialog',
    '$dialog.Title = "Pilih folder tujuan penyimpanan"',
    '$dialog.ValidateNames = $false',
    '$dialog.CheckFileExists = $false',
    '$dialog.CheckPathExists = $true',
    '$dialog.FileName = "Pilih Folder Ini"',
    `if (Test-Path '${escapedInitial}') { $dialog.InitialDirectory = '${escapedInitial}' }`,
    '$result = $dialog.ShowDialog($owner)',
    '$owner.Dispose()',
    'if ($result -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output (Split-Path $dialog.FileName -Parent) }'
  ].join('; ');

  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-WindowStyle', 'Hidden', '-STA', '-Command', psScript],
    { timeout: 120_000 }
  );
  const chosen = stdout.trim();
  return chosen || null;
}

const PeerPushSchema = z.object({
  peerUrl: z.string().url(),
  fileId: z.string().uuid().optional(),
  text: z.string().min(1).max(100_000).optional(),
  senderName: z.string().trim().max(64).optional()
});

const TransferRequestSchema = z.object({
  senderName: z.string().trim().min(1).max(64),
  senderId: z.string().trim().min(1).max(64),
  targetPeerId: z.string().trim().max(64).optional(),
  files: z.array(z.object({
    name: z.string().min(1).max(255),
    size: z.number().nonnegative()
  })).min(1).max(200)
});

function isLoopbackIp(ip: string): boolean {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function isLocalLanOrigin(
  origin: string,
  extraAllowed: string[],
  allowedLocalPorts?: Set<string>
): boolean {
  if (extraAllowed.includes(origin)) return true;
  if (origin === 'capacitor://localhost' || origin === 'http://localhost' || origin === 'https://localhost') {
    return true;
  }
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname;
    if (host === 'localhost' || host === '127.0.0.1') {
      if (!allowedLocalPorts || allowedLocalPorts.size === 0) return true;
      const effectivePort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
      return allowedLocalPorts.has(effectivePort);
    }
    return (
      host.startsWith('192.168.') ||
      host.startsWith('10.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    );
  } catch {
    return false;
  }
}

export interface TactileServerContext {
  app: FastifyInstance;
  config: ServerConfig;
  discovery: DiscoveryService;
  store: TransferStore;
  pairingPin: string;
}

export async function createServer(
  config: ServerConfig,
  options?: {
    enableDiscovery?: boolean;
    clientDistDir?: string;
    persistSettings?: boolean;
    settingsPath?: string;
    askBeforeReceive?: boolean;
    requirePin?: boolean;
    desktopDisconnectGraceMs?: number;
    onShutdownRequested?: () => void;
  }
): Promise<TactileServerContext> {
  const app = Fastify({
    logger: false,
    bodyLimit: 1024 * 1024 // 1MB for JSON routes; multipart handles huge files separately
  });

  const store = new TransferStore();
  const discovery = new DiscoveryService(
    config.deviceId,
    config.deviceName,
    config.port,
    config.discoveryPort,
    config.discoveryMulticastGroup
  );

  let currentDeviceName = config.deviceName;
  const persistSettings = options?.persistSettings !== false;
  const initialUserSettings = persistSettings ? loadUserSettings(options?.settingsPath) : {};
  let requirePin =
    options?.requirePin ?? initialUserSettings.requirePin ?? true;
  let askBeforeReceive =
    options?.askBeforeReceive ?? initialUserSettings.askBeforeReceive ?? true;
  const allowedDownloadRoots = new Set<string>([path.resolve(config.downloadDir)]);
  const approvalOutcomes = new Map<
    string,
    { status: 'pending' | 'accepted' | 'declined'; targetDir?: string; expiresAt: number }
  >();
  const pairingPin = generatePairingPin();
  const pairLimiter = new SlidingWindowLimiter(60_000, 20);
  const writeLimiter = new SlidingWindowLimiter(10_000, 60);
  const wsClients = new Map<string, WsClientMeta>();
  let hasSeenLoopbackWs = false;
  let desktopCloseTimer: NodeJS.Timeout | null = null;
  const allowedLocalPorts = new Set<string>();
  if (config.port > 0) allowedLocalPorts.add(String(config.port));
  if (!isSeaRuntime() && process.env.TACTILEDROP_PORTABLE !== '1') {
    allowedLocalPorts.add('5173');
  }

  function pruneExpiredApprovals(now = Date.now()): void {
    for (const [id, entry] of approvalOutcomes.entries()) {
      if (entry.expiresAt <= now) {
        approvalOutcomes.delete(id);
      }
    }
    store.pruneExpiredApprovals(10 * 60_000, now);
  }

  function clearDesktopCloseTimer(): void {
    if (desktopCloseTimer) {
      clearTimeout(desktopCloseTimer);
      desktopCloseTimer = null;
    }
  }

  function countLoopbackWsClients(): number {
    let count = 0;
    for (const client of wsClients.values()) {
      if (isLoopbackIp(client.ip)) count += 1;
    }
    return count;
  }

  function broadcast(event: string, payload: unknown, targetPeerId?: string): void {
    const message = JSON.stringify({ event, payload, ts: Date.now() });
    for (const client of wsClients.values()) {
      if (targetPeerId && client.id !== targetPeerId && !isLoopbackIp(client.ip)) {
        continue;
      }
      if (client.socket.readyState === 1) {
        client.socket.send(message);
      }
    }
  }

  function broadcastSnapshot(): void {
    const radarPeers = discovery.listPeers();
    const webPeers = store.listWebPeers();
    const ts = Date.now();
    for (const client of wsClients.values()) {
      if (client.socket.readyState !== 1) continue;
      const filter = { viewerId: client.id, isHost: isLoopbackIp(client.ip) };
      client.socket.send(
        JSON.stringify({
          event: 'state_sync',
          payload: {
            radarPeers,
            webPeers,
            files: store.listFiles(allowedDownloadRoots, filter),
            textClips: store.listTextClips(filter)
          },
          ts
        })
      );
    }
  }

  discovery.on('change', () => {
    broadcastSnapshot();
  });

  // Security headers on every response (Rule #4)
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Access-Control-Allow-Private-Network', 'true');
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss: http: https:; object-src 'none'; base-uri 'self'; frame-ancestors 'none';"
    );
    return payload;
  });

  await app.register(cors, {
    origin: (origin, callback) => {
      if (!origin || isLocalLanOrigin(origin, config.allowedOrigins, allowedLocalPorts)) {
        callback(null, true);
        return;
      }
      callback(new Error('Origin not allowed by local policy'), false);
    },
    credentials: true
  });

  await app.register(multipart, {
    limits: {
      fileSize: config.maxFileSizeBytes,
      files: 100
    }
  });

  await app.register(websocket);

  function extractAuthToken(request: FastifyRequest): string | null {
    const authHeader = request.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      return authHeader.slice(7).trim();
    }
    const query = request.query as Record<string, string | undefined>;
    if (query?.token) return query.token;
    return null;
  }

  function isAuthorizedRequest(request: FastifyRequest): boolean {
    if (isLoopbackIp(request.ip)) return true;
    if (!requirePin) return true;
    const token = extractAuthToken(request);
    if (!token) return false;
    return verifySessionToken(token, config.sessionSecret).valid;
  }

  function isHostAuthorized(
    request: FastifyRequest,
    reply: { code: (status: number) => { send: (body: unknown) => unknown } },
    forbiddenMessage: string
  ): boolean {
    if (!isLoopbackIp(request.ip)) {
      reply.code(403).send({ error: forbiddenMessage });
      return false;
    }
    const token = extractAuthToken(request);
    const verified = token ? verifySessionToken(token, config.sessionSecret) : { valid: false };
    if (!verified.valid || verified.deviceId !== 'host-local') {
      reply.code(401).send({ error: 'Token otorisasi host lokal tidak valid.' });
      return false;
    }
    return true;
  }

  // Host & network info
  app.get('/api/info', async (request) => {
    const lanAddresses = getLanAddresses(config.port);
    const primaryUrl = lanAddresses[0]?.url ?? `http://localhost:${config.port}`;
    const isHost = isLoopbackIp(request.ip);
    const authorized = isAuthorizedRequest(request);
    const query = request.query as Record<string, string | undefined>;
    const viewerId = query.clientId ? sanitizePlainText(query.clientId, 64) : null;
    const filter = { viewerId, isHost };

    return {
      protocol: 'tactiledrop/1',
      deviceId: config.deviceId,
      deviceName: currentDeviceName,
      port: config.port,
      isHost,
      requirePin,
      authorized,
      supportsWebSocket: true,
      pairingPin: isHost ? pairingPin : undefined,
      hostToken: isHost ? signSessionToken('host-local', config.sessionSecret) : undefined,
      lanAddresses: lanAddresses.map((entry) => ({
        ...entry,
        joinUrl: requirePin ? `${entry.url}/?pin=${pairingPin}` : entry.url
      })),
      primaryJoinUrl: requirePin ? `${primaryUrl}/?pin=${pairingPin}` : primaryUrl,
      maxFileSizeMb: Math.round(config.maxFileSizeBytes / (1024 * 1024)),
      askBeforeReceive,
      downloadDir: isHost ? config.downloadDir : undefined,
      folderPresets: isHost ? getFolderPresets() : undefined,
      pendingApprovals: isHost ? store.listApprovals() : [],
      radarPeers: discovery.listPeers(),
      webPeers: store.listWebPeers(),
      files: authorized ? store.listFiles(allowedDownloadRoots, filter) : [],
      textClips: authorized ? store.listTextClips(filter) : []
    };
  });

  // Generate QR SVG offline for one of our valid LAN URLs
  app.get('/api/qr', async (request, reply) => {
    const query = request.query as { url?: string };
    const lanAddresses = getLanAddresses(config.port);
    const fallbackUrl = lanAddresses[0]?.url ?? `http://localhost:${config.port}`;
    const defaultJoinUrl = requirePin ? `${fallbackUrl}/?pin=${pairingPin}` : fallbackUrl;
    const targetUrl = query.url && isLocalLanOrigin(query.url, config.allowedOrigins)
      ? query.url
      : defaultJoinUrl;

    const svg = await QRCode.toString(targetUrl, {
      type: 'svg',
      margin: 1,
      width: 240,
      color: {
        dark: '#191816',
        light: '#FAF9F6'
      }
    });
    reply.type('image/svg+xml').send(svg);
  });

  // Verify 6-digit PIN (from manual entry or scanned QR parameter)
  app.post('/api/pair/verify', async (request, reply) => {
    if (!pairLimiter.allow(request.ip)) {
      return reply.code(429).send({ error: 'Terlalu banyak percobaan PIN. Tunggu sebentar.' });
    }

    const parsed = PairVerifySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Format PIN tidak valid.' });
    }

    const provided = Buffer.from(parsed.data.pin, 'utf8');
    const expected = Buffer.from(pairingPin, 'utf8');
    const match =
      !requirePin ||
      (provided.length === expected.length && crypto.timingSafeEqual(provided, expected));

    if (!match) {
      return reply.code(401).send({ error: 'PIN pairing salah.' });
    }

    const clientId = crypto.randomUUID();
    const token = signSessionToken(clientId, config.sessionSecret);
    return {
      authorized: true,
      clientId,
      token,
      deviceName: currentDeviceName
    };
  });

  function applyDownloadDir(rawDir: string): string {
    const validated = validateDownloadDir(rawDir);
    config.downloadDir = validated;
    allowedDownloadRoots.add(validated);
    if (persistSettings) {
      saveUserSettings({ downloadDir: validated }, options?.settingsPath);
    }
    return validated;
  }

  // Host settings (PIN lock, device name & save folder) — localhost host + hostToken only
  app.patch('/api/settings', async (request, reply) => {
    if (!isHostAuthorized(request, reply, 'Hanya perangkat host desktop yang bisa mengubah pengaturan.')) {
      return reply;
    }
    const parsed = SettingsUpdateSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Pengaturan tidak valid.' });
    }
    if (typeof parsed.data.requirePin === 'boolean') {
      requirePin = parsed.data.requirePin;
      if (persistSettings) {
        saveUserSettings({ requirePin }, options?.settingsPath);
      }
    }
    if (typeof parsed.data.askBeforeReceive === 'boolean') {
      askBeforeReceive = parsed.data.askBeforeReceive;
      if (persistSettings) {
        saveUserSettings({ askBeforeReceive }, options?.settingsPath);
      }
    }
    if (parsed.data.deviceName) {
      currentDeviceName = sanitizePlainText(parsed.data.deviceName, 64) || currentDeviceName;
      if (persistSettings) {
        saveUserSettings({ deviceName: currentDeviceName }, options?.settingsPath);
      }
    }
    if (parsed.data.downloadDir) {
      try {
        applyDownloadDir(parsed.data.downloadDir);
      } catch (err) {
        return reply.code(400).send({
          error: err instanceof Error ? err.message : 'Folder simpan tidak dapat digunakan.'
        });
      }
    }
    broadcast('settings_changed', {
      requirePin,
      askBeforeReceive,
      deviceName: currentDeviceName
    });
    return {
      requirePin,
      askBeforeReceive,
      deviceName: currentDeviceName,
      downloadDir: config.downloadDir
    };
  });

  // Instant in-app directory browser (host localhost + hostToken only)
  app.get('/api/host/browse-dirs', async (request, reply) => {
    if (!isHostAuthorized(request, reply, 'Hanya perangkat host desktop yang bisa menjelajah folder.')) {
      return reply;
    }
    const query = request.query as { path?: string };
    const target = query.path?.trim() || config.downloadDir;
    return listDirectoryChildren(target);
  });

  // Create subfolder safely inside chosen parent (host localhost + hostToken only)
  app.post('/api/host/create-folder', async (request, reply) => {
    if (!isHostAuthorized(request, reply, 'Hanya perangkat host desktop yang bisa membuat folder.')) {
      return reply;
    }
    const parsed = CreateFolderSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Nama folder tidak valid.' });
    }
    const cleanFolderName = sanitizeFilename(parsed.data.folderName);
    try {
      const parentResolved = validateDownloadDir(parsed.data.parentDir);
      const targetPath = path.join(parentResolved, cleanFolderName);
      const validated = validateDownloadDir(targetPath);
      return { createdPath: validated };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Gagal membuat folder baru.'
      });
    }
  });

  // Native Windows folder picker (host localhost + hostToken only)
  app.post('/api/host/pick-folder', async (request, reply) => {
    if (!isHostAuthorized(request, reply, 'Hanya perangkat host desktop yang bisa memilih folder.')) {
      return reply;
    }
    try {
      const picked = await pickNativeWindowsFolder(config.downloadDir);
      if (!picked) {
        return { cancelled: true, downloadDir: config.downloadDir };
      }
      const savedDir = applyDownloadDir(picked);
      return { cancelled: false, downloadDir: savedDir };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Gagal membuka pemilih folder.'
      });
    }
  });

  // Open current save folder in Explorer (host localhost + hostToken only)
  app.post('/api/host/open-folder', async (request, reply) => {
    if (!isHostAuthorized(request, reply, 'Hanya perangkat host desktop yang bisa membuka folder.')) {
      return reply;
    }
    if (process.platform === 'win32') {
      execFile('explorer.exe', [config.downloadDir], () => {});
    }
    return { opened: true, downloadDir: config.downloadDir };
  });

  // Save file received via WebRTC/Online Mode directly into host Desktop folder (loopback + host-local token)
  app.post('/api/host/save-local', async (request, reply) => {
    if (!isHostAuthorized(request, reply, 'Hanya perangkat host desktop yang dapat menyimpan lokal.')) {
      return reply;
    }

    const query = request.query as { downloadDir?: string };
    let targetDir = config.downloadDir;
    if (query.downloadDir?.trim()) {
      try {
        targetDir = applyDownloadDir(query.downloadDir);
      } catch (err) {
        return reply.code(400).send({
          error: err instanceof Error ? err.message : 'Folder simpan tidak dapat digunakan.'
        });
      }
    }

    const saved: Array<{ name: string; fullPath: string }> = [];
    const parts = request.parts();
    for await (const part of parts) {
      if (part.type !== 'file') continue;
      const { fileName, fullPath } = resolveSafeDownloadPath(targetDir, part.filename);
      await pipeline(part.file, fs.createWriteStream(fullPath));
      if (part.file.truncated) {
        if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
        return reply.code(413).send({ error: `Ukuran file ${fileName} melebihi batas maksimal.` });
      }
      saved.push({ name: fileName, fullPath });
    }

    if (saved.length === 0) {
      return reply.code(400).send({ error: 'Tidak ada file yang disimpan.' });
    }
    return { saved, downloadDir: targetDir };
  });

  // Clean server shutdown from local desktop UI (requires loopback + host-local HMAC token)
  app.post('/api/host/shutdown', async (request, reply) => {
    if (!isHostAuthorized(request, reply, 'Hanya perangkat host desktop yang dapat mematikan server.')) {
      return reply;
    }

    reply.send({ shuttingDown: true });
    setTimeout(() => {
      options?.onShutdownRequested?.();
    }, 80);
    return reply;
  });

  // Bluetooth-style pre-flight transfer request (host chooses folder & accepts/declines)
  app.post('/api/transfer/request', async (request, reply) => {
    if (!isAuthorizedRequest(request)) {
      return reply.code(401).send({ error: 'Perangkat belum terhubung/terverifikasi PIN.' });
    }
    pruneExpiredApprovals();
    const parsed = TransferRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Metadata transfer tidak valid.' });
    }

    // Host self-upload, relay between web peers, or when Bluetooth prompt is turned off
    if (isLoopbackIp(request.ip) || !askBeforeReceive || parsed.data.targetPeerId) {
      const autoId = crypto.randomUUID();
      approvalOutcomes.set(autoId, {
        status: 'accepted',
        targetDir: config.downloadDir,
        expiresAt: Date.now() + 30 * 60_000
      });
      return { approvalRequired: false, accepted: true, approvalId: autoId };
    }

    const totalBytes = parsed.data.files.reduce((sum, f) => sum + f.size, 0);
    const approval = store.createApproval({
      senderId: parsed.data.senderId,
      senderName: sanitizePlainText(parsed.data.senderName, 64) || 'Perangkat',
      senderIp: request.ip,
      kind: 'files',
      fileSummary: {
        count: parsed.data.files.length,
        totalBytes,
        names: parsed.data.files.slice(0, 5).map((f) => sanitizeFilename(f.name))
      }
    });

    approvalOutcomes.set(approval.id, {
      status: 'pending',
      expiresAt: Date.now() + 10 * 60_000
    });

    for (const client of wsClients.values()) {
      if (isLoopbackIp(client.ip) && client.socket.readyState === 1) {
        client.socket.send(
          JSON.stringify({ event: 'approval_requested', payload: approval, ts: Date.now() })
        );
      }
    }

    return { approvalRequired: true, approvalId: approval.id, ...approval };
  });

  app.get('/api/transfer/approval/:id', async (request, reply) => {
    if (!isAuthorizedRequest(request)) {
      return reply.code(401).send({ error: 'Tidak diizinkan.' });
    }
    pruneExpiredApprovals();
    const { id } = request.params as { id: string };
    const outcome = approvalOutcomes.get(id);
    if (!outcome) {
      return reply.code(404).send({ error: 'Permintaan tidak ditemukan atau sudah kedaluwarsa.' });
    }
    return { id, status: outcome.status };
  });

  app.post('/api/transfer/approval/:id/accept', async (request, reply) => {
    if (!isHostAuthorized(request, reply, 'Hanya perangkat host desktop yang bisa menerima file.')) {
      return reply;
    }
    const { id } = request.params as { id: string };
    const parsedBody = ApprovalAcceptSchema.safeParse(request.body);
    if (!parsedBody.success) {
      return reply.code(400).send({ error: 'Permintaan folder tidak valid.' });
    }

    let chosenDir = config.downloadDir;
    if (parsedBody.data?.downloadDir) {
      try {
        chosenDir = applyDownloadDir(parsedBody.data.downloadDir);
      } catch (err) {
        return reply.code(400).send({
          error: err instanceof Error ? err.message : 'Folder tujuan tidak dapat digunakan.'
        });
      }
    }

    const resolved = store.resolveApproval(id);
    if (!resolved) return reply.code(404).send({ error: 'Permintaan tidak ditemukan.' });

    approvalOutcomes.set(id, {
      status: 'accepted',
      targetDir: chosenDir,
      expiresAt: Date.now() + 30 * 60_000
    });
    broadcast('approval_resolved', { id, accepted: true });
    return { accepted: true, downloadDir: chosenDir };
  });

  app.post('/api/transfer/approval/:id/decline', async (request, reply) => {
    if (!isHostAuthorized(request, reply, 'Hanya perangkat host desktop yang bisa menolak file.')) {
      return reply;
    }
    const { id } = request.params as { id: string };
    const resolved = store.resolveApproval(id);
    if (!resolved) return reply.code(404).send({ error: 'Permintaan tidak ditemukan.' });
    approvalOutcomes.set(id, {
      status: 'declined',
      expiresAt: Date.now() + 5 * 60_000
    });
    broadcast('approval_resolved', { id, accepted: false });
    return { accepted: false };
  });

  // Streaming file upload (multi-file, zero full-file RAM buffering)
  app.post('/api/upload', async (request, reply) => {
    if (!writeLimiter.allow(request.ip)) {
      return reply.code(429).send({ error: 'Batas kecepatan permintaan tercapai.' });
    }
    if (!isAuthorizedRequest(request)) {
      return reply.code(401).send({ error: 'Masukkan PIN pairing terlebih dahulu.' });
    }

    const query = request.query as Record<string, string | undefined>;
    const senderName = sanitizePlainText(query.senderName || 'Perangkat', 64) || 'Perangkat';
    const senderId = sanitizePlainText(query.senderId || request.ip, 64) || request.ip;
    const targetPeerId = query.targetPeerId ? sanitizePlainText(query.targetPeerId, 64) : undefined;
    const targetPeerName = query.targetPeerName ? sanitizePlainText(query.targetPeerName, 64) : undefined;
    const direction = isLoopbackIp(request.ip) && !targetPeerId ? 'outgoing' : targetPeerId ? 'relay' : 'incoming';

    let batchDownloadDir = config.downloadDir;
    if (!isLoopbackIp(request.ip) && askBeforeReceive && !targetPeerId) {
      const approvalId = query.approvalId;
      const outcome = approvalId ? approvalOutcomes.get(approvalId) : undefined;
      if (!outcome || outcome.status !== 'accepted' || outcome.expiresAt < Date.now()) {
        return reply.code(403).send({
          error: 'Menunggu persetujuan & pemilihan folder di Desktop terlebih dahulu.'
        });
      }
      if (outcome.targetDir) {
        batchDownloadDir = outcome.targetDir;
      }
    }

    const uploaded = [];
    const parts = request.parts();

    for await (const part of parts) {
      if (part.type !== 'file') continue;

      const { fileName, fullPath } = resolveSafeDownloadPath(batchDownloadDir, part.filename);
      const transferId = crypto.randomUUID();
      const startedAt = Date.now();
      let bytesTransferred = 0;
      let lastEmit = 0;

      const progressStream = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          bytesTransferred += chunk.length;
          const now = Date.now();
          if (now - lastEmit >= 120) {
            lastEmit = now;
            const elapsedSec = Math.max(0.05, (now - startedAt) / 1000);
            broadcast('transfer_progress', {
              transferId,
              fileName,
              bytesTransferred,
              speedBps: Math.round(bytesTransferred / elapsedSec),
              senderName
            });
          }
          callback(null, chunk);
        }
      });

      try {
        await pipeline(part.file, progressStream, fs.createWriteStream(fullPath));
      } catch (err) {
        if (fs.existsSync(fullPath)) {
          try {
            fs.unlinkSync(fullPath);
          } catch {
            // Ignore partial cleanup error
          }
        }
        throw err;
      }

      if (part.file.truncated) {
        if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
        return reply.code(413).send({ error: `Ukuran file ${fileName} melebihi batas maksimal.` });
      }

      const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
      broadcast('transfer_progress', {
        transferId,
        fileName,
        bytesTransferred,
        speedBps: Math.round(bytesTransferred / elapsedSec),
        senderName,
        completed: true
      });

      const saved = store.addFile({
        name: fileName,
        size: bytesTransferred,
        mimeType: part.mimetype || 'application/octet-stream',
        direction,
        senderName,
        senderId,
        targetPeerId,
        targetPeerName,
        rootDir: batchDownloadDir,
        diskPath: fullPath
      });
      uploaded.push(saved);
    }

    if (uploaded.length === 0) {
      return reply.code(400).send({ error: 'Tidak ada file yang dikirim.' });
    }

    broadcast('files_added', { files: uploaded, targetPeerId });
    broadcastSnapshot();
    return { uploaded };
  });

  // Secure file download by UUID (path traversal safe)
  app.get('/api/files/:id/download', async (request, reply) => {
    if (!isAuthorizedRequest(request)) {
      return reply.code(401).send({ error: 'PIN pairing diperlukan untuk mengunduh file.' });
    }

    const { id } = request.params as { id: string };
    const record = store.getFile(id);
    if (!record) {
      return reply.code(404).send({ error: 'File tidak ditemukan.' });
    }

    const resolvedRoot = path.resolve(record.rootDir);
    const resolvedFile = path.resolve(record.diskPath);
    if (
      !allowedDownloadRoots.has(resolvedRoot) ||
      !isPathInsideRoot(resolvedFile, resolvedRoot) ||
      !fs.existsSync(resolvedFile)
    ) {
      return reply.code(404).send({ error: 'File sudah tidak tersedia di penyimpanan.' });
    }

    const encodedName = encodeURIComponent(record.name);
    reply.header('Content-Disposition', `attachment; filename="${record.name.replace(/"/g, '')}"; filename*=UTF-8''${encodedName}`);
    reply.header('Content-Length', String(record.size));
    reply.type(record.mimeType || 'application/octet-stream');
    return reply.send(fs.createReadStream(resolvedFile));
  });

  app.delete('/api/transfers/:id', async (request, reply) => {
    if (!isAuthorizedRequest(request)) {
      return reply.code(401).send({ error: 'Tidak diizinkan.' });
    }
    const { id } = request.params as { id: string };
    const removed = store.removeFile(id, isLoopbackIp(request.ip));
    if (!removed) return reply.code(404).send({ error: 'Item tidak ditemukan.' });
    broadcastSnapshot();
    return { removed: true };
  });

  // Instant WA copy-paste / quick text send
  app.post('/api/text', async (request, reply) => {
    if (!writeLimiter.allow(request.ip)) {
      return reply.code(429).send({ error: 'Terlalu banyak pengiriman teks.' });
    }
    if (!isAuthorizedRequest(request)) {
      return reply.code(401).send({ error: 'Masukkan PIN pairing terlebih dahulu.' });
    }

    const parsed = TextSendSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Teks kosong atau terlalu panjang (maks 100 KB).' });
    }

    const clip = store.addTextClip({
      text: parsed.data.text,
      senderName: parsed.data.senderName || 'Perangkat',
      senderId: parsed.data.senderId || request.ip,
      targetPeerId: parsed.data.targetPeerId
    });

    if (!clip.text) {
      return reply.code(400).send({ error: 'Teks tidak boleh kosong.' });
    }

    broadcast('text_added', clip, parsed.data.targetPeerId);
    broadcastSnapshot();
    return { clip };
  });

  app.delete('/api/text/:id', async (request, reply) => {
    if (!isAuthorizedRequest(request)) {
      return reply.code(401).send({ error: 'Tidak diizinkan.' });
    }
    const { id } = request.params as { id: string };
    const removed = store.removeTextClip(id);
    if (!removed) return reply.code(404).send({ error: 'Teks tidak ditemukan.' });
    broadcastSnapshot();
    return { removed: true };
  });

  // Push file or WA text directly from Desktop Hub to a discovered native TactileDrop peer on LAN
  app.post('/api/send-to-peer', async (request, reply) => {
    if (!isHostAuthorized(request, reply, 'Fitur push langsung antar-node hanya tersedia dari host.')) {
      return reply;
    }

    const parsed = PeerPushSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Payload peer tidak valid.' });
    }

    if (!isLocalLanOrigin(parsed.data.peerUrl, [])) {
      return reply.code(400).send({ error: 'Target peer harus berada di jaringan LAN lokal.' });
    }

    const senderName = parsed.data.senderName || currentDeviceName;

    if (parsed.data.text) {
      const res = await fetch(`${parsed.data.peerUrl}/api/text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: parsed.data.text,
          senderName,
          senderId: config.deviceId
        })
      });
      if (!res.ok) {
        return reply.code(502).send({ error: 'Peer tujuan menolak atau meminta PIN.' });
      }
      return { sent: true, kind: 'text' };
    }

    if (parsed.data.fileId) {
      const record = store.getFile(parsed.data.fileId);
      if (!record || !fs.existsSync(record.diskPath)) {
        return reply.code(404).send({ error: 'File sumber tidak ditemukan.' });
      }
      const fileBlob = await fs.openAsBlob(record.diskPath, { type: record.mimeType });
      const form = new FormData();
      form.append('file', fileBlob, record.name);

      const uploadUrl = `${parsed.data.peerUrl}/api/upload?senderName=${encodeURIComponent(senderName)}&senderId=${encodeURIComponent(config.deviceId)}`;
      const res = await fetch(uploadUrl, {
        method: 'POST',
        body: form
      });
      if (!res.ok) {
        return reply.code(502).send({ error: 'Gagal mengirim file ke peer tujuan.' });
      }
      return { sent: true, kind: 'file' };
    }

    return reply.code(400).send({ error: 'Pilih fileId atau text untuk dikirim.' });
  });

  // WebSocket live signaling, peer presence, and progress channel
  app.get('/ws', { websocket: true }, (socket, request) => {
    const query = request.query as Record<string, string | undefined>;
    if (!isLoopbackIp(request.ip) && requirePin) {
      const token = query.token ?? '';
      if (!verifySessionToken(token, config.sessionSecret).valid) {
        socket.close(4401, 'Unauthorized');
        return;
      }
    }

    const clientId = sanitizePlainText(query.clientId || crypto.randomUUID(), 64);
    const clientName = sanitizePlainText(query.name || 'Browser Perangkat', 64) || 'Browser Perangkat';
    const platform =
      query.platform === 'android' || query.platform === 'ios' || query.platform === 'desktop'
        ? query.platform
        : 'web';

    wsClients.set(clientId, {
      id: clientId,
      socket,
      name: clientName,
      platform,
      ip: request.ip
    });

    if (isLoopbackIp(request.ip)) {
      hasSeenLoopbackWs = true;
      clearDesktopCloseTimer();
    } else {
      store.upsertWebPeer({
        id: clientId,
        name: clientName,
        platform,
        ip: request.ip,
        joinedAt: Date.now()
      });
    }

    broadcastSnapshot();

    socket.on('message', (raw: Buffer | ArrayBuffer | Buffer[]) => {
      try {
        const parsed = JSON.parse(raw.toString('utf8')) as { type?: string; name?: string };
        if (parsed.type === 'rename' && typeof parsed.name === 'string') {
          const clean = sanitizePlainText(parsed.name, 64);
          if (!clean) return;
          const meta = wsClients.get(clientId);
          if (meta) meta.name = clean;
          if (!isLoopbackIp(request.ip)) {
            store.upsertWebPeer({
              id: clientId,
              name: clean,
              platform,
              ip: request.ip,
              joinedAt: Date.now()
            });
          }
          broadcastSnapshot();
        }
      } catch {
        // Ignore malformed ws messages
      }
    });

    socket.on('close', () => {
      wsClients.delete(clientId);
      store.removeWebPeer(clientId);
      broadcastSnapshot();

      const graceMs = options?.desktopDisconnectGraceMs;
      if (graceMs && hasSeenLoopbackWs && countLoopbackWsClients() === 0) {
        clearDesktopCloseTimer();
        desktopCloseTimer = setTimeout(() => {
          if (countLoopbackWsClients() === 0) {
            options?.onShutdownRequested?.();
          }
        }, graceMs);
        desktopCloseTimer.unref();
      }
    });
  });

  // Serve built frontend static files (SEA assets, embedded portable assets, or disk folder)
  const clientDistDir = options?.clientDistDir ?? path.join(PROJECT_ROOT, 'client', 'dist');
  const embeddedAssets = (globalThis as { __TACTILEDROP_ASSETS__?: Record<string, string> })
    .__TACTILEDROP_ASSETS__;
  if (isSeaRuntime() || embeddedAssets) {
    const mimeTypes: Record<string, string> = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.woff2': 'font/woff2',
      '.woff': 'font/woff',
      '.svg': 'image/svg+xml',
      '.ico': 'image/x-icon',
      '.png': 'image/png',
      '.json': 'application/json; charset=utf-8',
      '.webmanifest': 'application/manifest+json; charset=utf-8'
    };
    const seaAssetKeys = isSeaRuntime() ? new Set(sea.getAssetKeys()) : null;

    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api/') || request.url.startsWith('/ws')) {
        return reply.code(404).send({ error: 'Endpoint tidak ditemukan.' });
      }
      const rawPath = (request.url.split('?')[0] || '/').replace(/\\/g, '/');
      const normalized = path.posix.normalize(rawPath).replace(/^\/+/, '');
      const candidateKey =
        normalized && !normalized.startsWith('..')
          ? `client/${normalized}`
          : 'client/index.html';

      if (seaAssetKeys) {
        const resolvedKey = seaAssetKeys.has(candidateKey) ? candidateKey : 'client/index.html';
        if (!seaAssetKeys.has(resolvedKey)) {
          return reply.code(404).send({ error: 'Aset UI tidak ditemukan.' });
        }
        const ext = path.posix.extname(resolvedKey).toLowerCase();
        reply.code(200).type(mimeTypes[ext] ?? 'application/octet-stream');
        return reply.send(Buffer.from(sea.getRawAsset(resolvedKey)));
      }

      if (embeddedAssets) {
        const resolvedKey = embeddedAssets[candidateKey] ? candidateKey : 'client/index.html';
        const base64Data = embeddedAssets[resolvedKey];
        if (!base64Data) {
          return reply.code(404).send({ error: 'Aset UI tidak ditemukan.' });
        }
        const ext = path.posix.extname(resolvedKey).toLowerCase();
        reply.code(200).type(mimeTypes[ext] ?? 'application/octet-stream');
        return reply.send(Buffer.from(base64Data, 'base64'));
      }
      return reply.code(404).send({ error: 'Aset UI tidak ditemukan.' });
    });
  } else if (fs.existsSync(clientDistDir)) {
    await app.register(fastifyStatic, {
      root: clientDistDir,
      prefix: '/'
    });

    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api/') || request.url.startsWith('/ws')) {
        return reply.code(404).send({ error: 'Endpoint tidak ditemukan.' });
      }
      return reply.code(200).sendFile('index.html');
    });
  }

  if (options?.enableDiscovery !== false) {
    discovery.start();
  }

  app.addHook('onClose', async () => {
    discovery.stop();
  });

  return { app, config, discovery, store, pairingPin };
}
