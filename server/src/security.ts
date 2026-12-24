import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const WINDOWS_RESERVED_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9'
]);

/**
 * Sanitizes an untrusted client filename against path traversal,
 * control characters, and Windows/POSIX reserved filenames.
 */
export function sanitizeFilename(rawName: string): string {
  const base = path.basename(rawName.replace(/\\/g, '/'));
  const stripped = base
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\.\.+/g, '.')
    .trim()
    .replace(/^\.+/, '');

  if (!stripped) {
    return `file-${Date.now()}`;
  }

  const parsed = path.parse(stripped);
  const safeExt = parsed.ext.slice(0, 24);
  let safeName = parsed.name.replace(/[\s.]+$/g, '') || 'file';

  if (WINDOWS_RESERVED_NAMES.has(safeName.toUpperCase())) {
    safeName = `_${safeName}`;
  }

  const maxStemLength = Math.max(16, 160 - safeExt.length);
  safeName = safeName.slice(0, maxStemLength);

  return `${safeName}${safeExt}`;
}

export function isPathInsideRoot(candidatePath: string, rootDir: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const prefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep;
  return resolvedCandidate !== resolvedRoot && resolvedCandidate.startsWith(prefix);
}

/**
 * Resolves a guaranteed unique destination path inside downloadDir,
 * verifying boundary containment to prevent path traversal.
 */
export function resolveSafeDownloadPath(
  downloadDir: string,
  rawName: string
): { fileName: string; fullPath: string } {
  const root = path.resolve(downloadDir);
  const sanitized = sanitizeFilename(rawName);
  const parsed = path.parse(sanitized);

  let attempt = 0;
  while (attempt < 5000) {
    const candidateName =
      attempt === 0 ? sanitized : `${parsed.name} (${attempt})${parsed.ext}`;
    const candidatePath = path.resolve(root, candidateName);

    if (!isPathInsideRoot(candidatePath, root)) {
      throw new Error('Unsafe path resolution rejected');
    }

    if (!fs.existsSync(candidatePath)) {
      return { fileName: candidateName, fullPath: candidatePath };
    }
    attempt += 1;
  }

  const fallbackName = `${parsed.name}-${crypto.randomBytes(4).toString('hex')}${parsed.ext}`;
  return {
    fileName: fallbackName,
    fullPath: path.resolve(root, fallbackName)
  };
}

/**
 * Sanitizes incoming plain-text / WA copy-paste payloads without HTML interpretation.
 */
export function sanitizePlainText(input: string, maxLength = 100_000): string {
  return input
    .replace(/\u0000/g, '')
    .replace(/\r\n/g, '\n')
    .slice(0, maxLength)
    .trim();
}

/**
 * Extracts strictly valid http/https links from plain text (never javascript: or data:).
 */
export function extractSafeUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s<>"'`]+/gi) ?? [];
  const valid: string[] = [];
  const seen = new Set<string>();

  for (const raw of matches) {
    const cleaned = raw.replace(/[),.;!?]+$/, '');
    try {
      const parsed = new URL(cleaned);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !seen.has(parsed.href)) {
        seen.add(parsed.href);
        valid.push(parsed.href);
      }
    } catch {
      // Ignore malformed URLs
    }
  }
  return valid.slice(0, 10);
}

export function generatePairingPin(): string {
  return String(crypto.randomInt(100000, 1000000));
}

export function signSessionToken(deviceId: string, secret: string): string {
  const payload = `${deviceId}.${Date.now()}`;
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

export function verifySessionToken(token: string, secret: string): { valid: boolean; deviceId?: string } {
  const parts = token.split('.');
  if (parts.length !== 3) return { valid: false };
  const [deviceId, issuedAt, providedSig] = parts;
  if (!deviceId || !issuedAt || !providedSig) return { valid: false };

  const payload = `${deviceId}.${issuedAt}`;
  const expectedSig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');

  if (providedBuf.length !== expectedBuf.length) return { valid: false };
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) return { valid: false };

  const ageMs = Date.now() - Number.parseInt(issuedAt, 10);
  if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > 24 * 60 * 60 * 1000) {
    return { valid: false };
  }
  return { valid: true, deviceId };
}

export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly windowMs: number,
    private readonly maxRequests: number
  ) {}

  allow(key: string): boolean {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= this.maxRequests) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }
}
