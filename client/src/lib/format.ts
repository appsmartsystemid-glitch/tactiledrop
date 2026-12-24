export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / 1024 ** idx;
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '0 KB/s';
  return `${formatBytes(bps)}/s`;
}

export function formatTime(ts: number): string {
  try {
    return new Intl.DateTimeFormat('id-ID', {
      hour: '2-digit',
      minute: '2-digit'
    }).format(new Date(ts));
  } catch {
    return '';
  }
}

export function detectClientPlatform(): 'android' | 'ios' | 'desktop' | 'web' {
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('android')) return 'android';
  if (ua.includes('iphone') || ua.includes('ipad')) return 'ios';
  if (ua.includes('windows') || ua.includes('macintosh') || ua.includes('linux')) return 'desktop';
  return 'web';
}

export function getDefaultDeviceLabel(): string {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return 'HP Android';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Windows/i.test(ua)) return 'Browser Windows';
  if (/Macintosh/i.test(ua)) return 'Browser Mac';
  return 'Perangkat Browser';
}

/**
 * Clipboard copy with synchronous execCommand fallback so 1-click Copy works
 * reliably over HTTP LAN (http://192.168.x.x) where navigator.clipboard may be unavailable.
 */
export async function copyTextSafely(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to legacyCopy
  }

  const previousFocus = document.activeElement as HTMLElement | null;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0;pointer-events:none;';
  document.body.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus?.({ preventScroll: true });
  }
}

export interface ParsedJoinQrPayload {
  hubUrl: string;
  pin?: string;
}

/**
 * Validates and extracts a local HayyanDrop hub URL and optional pairing PIN from a scanned QR code.
 * Rejects non-HTTP(S) schemes (e.g. javascript:, data:) to guard against malicious QR payloads.
 */
export function parseJoinQrPayload(raw: string): ParsedJoinQrPayload | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    const isPrivateOrLocal =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host.endsWith('.local') ||
      host.startsWith('192.168.') ||
      host.startsWith('10.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host);

    if (!isPrivateOrLocal) {
      return null;
    }

    const rawPin = parsed.searchParams.get('pin')?.trim() ?? '';
    const pin = /^\d{4,12}$/.test(rawPin) ? rawPin : undefined;
    return {
      hubUrl: parsed.origin,
      pin
    };
  } catch {
    return null;
  }
}
