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
  if (process.env.TACTILEDROP_PORTABLE === '1' && process.argv[1]) {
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

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadConfig(): ServerConfig {
  const port = parsePositiveInt(process.env.PORT, 4747);
  const discoveryPort = parsePositiveInt(process.env.DISCOVERY_PORT, 4748);
  const maxFileSizeMb = parsePositiveInt(process.env.MAX_FILE_SIZE_MB, 4096);
  const rawDownloadDir = (process.env.DOWNLOAD_DIR ?? '').trim();
  const downloadDir = rawDownloadDir
    ? path.resolve(rawDownloadDir)
    : path.join(PROJECT_ROOT, 'downloads');

  fs.mkdirSync(downloadDir, { recursive: true });

  const envSecret = (process.env.SESSION_SECRET ?? '').trim();
  const sessionSecret =
    envSecret.length >= 16 ? envSecret : crypto.randomBytes(32).toString('hex');

  const deviceName = (process.env.DEVICE_NAME ?? '').trim() || os.hostname() || 'TactileDrop Hub';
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
  return /virtual|vmware|vbox|hyper-v|vethernet|docker|wsl|tailscale|loopback/i.test(name);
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
      let priority = 3;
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
