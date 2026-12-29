import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sea from 'node:sea';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

export function isSeaRuntime(): boolean {
  try {
    return sea.isSea();
  } catch {
    return false;
  }
}

function resolveProjectRoot(): string {
  if (isSeaRuntime()) {
    return path.dirname(process.execPath);
  }
  const hasEmbeddedAssets = Boolean(
    (globalThis as { __TACTILEDROP_ASSETS__?: unknown }).__TACTILEDROP_ASSETS__
  );
  if ((process.env.TACTILEDROP_PORTABLE === '1' || hasEmbeddedAssets) && process.argv[1]) {
    return path.dirname(path.resolve(process.argv[1]));
  }
  if (typeof __dirname !== 'undefined') {
    return path.resolve(__dirname, '..', '..');
  }
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
}

export const PROJECT_ROOT = resolveProjectRoot();

dotenv.config({ path: path.join(PROJECT_ROOT, '.env') });

export interface NetworkAddress {
  address: string;
  interfaceName: string;
  url: string;
}

export interface ServerConfig {
  port: number;
  host: string;
  discoveryPort: number;
  discoveryMulticastGroup: string;
  deviceId: string;
  deviceName: string;
  sessionSecret: string;
  downloadDir: string;
  maxFileSizeBytes: number;
  allowedOrigins: string[];
}

export interface UserSettings {
  downloadDir?: string;
  deviceName?: string;
  askBeforeReceive?: boolean;
  requirePin?: boolean;
}

export interface FolderPreset {
  label: string;
  path: string;
}

const BLOCKED_SYSTEM_PREFIXES = [
  'c:\\windows',
  'c:\\program files',
  'c:\\program files (x86)',
  'c:\\programdata',
  '/system',
  '/usr',
  '/bin',
  '/sbin',
  '/etc',
  '/boot',
  '/dev',
  '/proc',
  '/sys'
];

export function validateDownloadDir(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error('Path folder tidak valid.');
  }
  if (!path.isAbsolute(trimmed)) {
    throw new Error('Gunakan path folder lengkap (absolut), misalnya D:\\Transfer-HP.');
  }
  const resolved = path.resolve(trimmed);
  const normalizedLower = resolved.toLowerCase();

  if (normalizedLower === 'c:\\') {
    throw new Error('Tidak dapat menyimpan langsung ke root drive C:\\.');
  }
  for (const blocked of BLOCKED_SYSTEM_PREFIXES) {
    if (normalizedLower === blocked || normalizedLower.startsWith(blocked + path.sep)) {
      throw new Error('Folder sistem operasi tidak diizinkan sebagai lokasi simpan.');
    }
  }

  if (!fs.existsSync(resolved)) {
    fs.mkdirSync(resolved, { recursive: true });
  }
  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    throw new Error('Target yang dipilih bukan folder.');
  }
  fs.accessSync(resolved, fs.constants.W_OK);
  return resolved;
}

export function getSettingsFilePath(): string {
  return path.join(PROJECT_ROOT, 'tactiledrop.settings.json');
}

export function loadUserSettings(settingsPath = getSettingsFilePath()): UserSettings {
  try {
    if (!fs.existsSync(settingsPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as UserSettings;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveUserSettings(
  patch: UserSettings,
  settingsPath = getSettingsFilePath()
): void {
  const current = loadUserSettings(settingsPath);
  const next = { ...current, ...patch };
  fs.writeFileSync(settingsPath, JSON.stringify(next, null, 2), 'utf8');
}

export function getFolderPresets(): FolderPreset[] {
  const home = os.homedir();
  const presets: FolderPreset[] = [
    { label: 'Default Proyek', path: path.join(PROJECT_ROOT, 'downloads') }
  ];
  if (home) {
    presets.push(
      { label: 'Downloads / HayyanDrop', path: path.join(home, 'Downloads', 'HayyanDrop') },
      { label: 'Pictures / HayyanDrop', path: path.join(home, 'Pictures', 'HayyanDrop') },
      { label: 'Desktop / HayyanDrop', path: path.join(home, 'Desktop', 'HayyanDrop') }
    );
  }
  return presets;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadConfig(): ServerConfig {
  const port = parsePositiveInt(process.env.PORT, 4747);
  const discoveryPort = parsePositiveInt(process.env.DISCOVERY_PORT, 4748);
  const maxFileSizeMb = parsePositiveInt(process.env.MAX_FILE_SIZE_MB, 4096);
  const saved = loadUserSettings();
  const envDownloadDir = (process.env.DOWNLOAD_DIR ?? '').trim();

  let downloadDir = path.join(PROJECT_ROOT, 'downloads');
  const candidateDir = envDownloadDir || (saved.downloadDir ?? '').trim();
  if (candidateDir) {
    try {
      downloadDir = validateDownloadDir(candidateDir);
    } catch {
      downloadDir = path.join(PROJECT_ROOT, 'downloads');
    }
  }

  fs.mkdirSync(downloadDir, { recursive: true });

  const envSecret = (process.env.SESSION_SECRET ?? '').trim();
  const sessionSecret =
    envSecret.length >= 16 ? envSecret : crypto.randomBytes(32).toString('hex');

  const deviceName =
    (saved.deviceName ?? '').trim() ||
    (process.env.DEVICE_NAME ?? '').trim() ||
    os.hostname() ||
    'HayyanDrop Hub';
  const deviceId = crypto
    .createHash('sha256')
    .update(`${os.hostname()}-${os.userInfo().username}-${port}`)
    .digest('hex')
    .slice(0, 16);

  const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  return {
    port,
    host: (process.env.HOST ?? '0.0.0.0').trim() || '0.0.0.0',
    discoveryPort,
    discoveryMulticastGroup:
      (process.env.DISCOVERY_MULTICAST_GROUP ?? '239.255.47.47').trim() || '239.255.47.47',
    deviceId,
    deviceName,
    sessionSecret,
    downloadDir,
    maxFileSizeBytes: maxFileSizeMb * 1024 * 1024,
    allowedOrigins
  };
}

function isVirtualAdapter(name: string): boolean {
  return /virtual|vmware|vbox|hyper-v|vethernet|docker|wsl|tailscale|loopback|wireguard|zerotier|openvpn|hamachi|radmin|clash|mihomo|wintun|utun|npcap|bluetooth|\btap\b|\btun\b/i.test(
    name
  );
}

function isPrivateLanIp(ip: string): boolean {
  return (
    ip.startsWith('192.168.') ||
    ip.startsWith('10.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)
  );
}

export function getLanAddresses(port: number): NetworkAddress[] {
  const interfaces = os.networkInterfaces();
  const candidates: Array<NetworkAddress & { priority: number }> = [];

  for (const [interfaceName, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      const isLinkLocal = entry.address.startsWith('169.254.');
      let priority = isLinkLocal ? 4 : 3;
      if (isPrivateLanIp(entry.address) && !isVirtualAdapter(interfaceName)) {
        priority = /wi-?fi|wlan|wireless/i.test(interfaceName) ? 0 : 1;
      } else if (isPrivateLanIp(entry.address)) {
        priority = 2;
      }
      candidates.push({
        address: entry.address,
        interfaceName,
        url: `http://${entry.address}:${port}`,
        priority
      });
    }
  }

  candidates.sort((a, b) => a.priority - b.priority);
  return candidates.map(({ address, interfaceName, url }) => ({
    address,
    interfaceName,
    url
  }));
}
