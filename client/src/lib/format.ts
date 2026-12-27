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

export function extractSafeUrlsClient(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s<>"'\])]+/gi) ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of matches) {
    try {
      const u = new URL(raw);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
      if (!seen.has(u.href)) {
        seen.add(u.href);
        out.push(u.href);
      }
    } catch {
      // Ignore malformed URLs
    }
  }
  return out;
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

export type ParsedJoinQrPayload =
  | {
      kind: 'offline';
      hubUrl: string;
      pin?: string;
    }
  | {
      kind: 'online';
      roomCode: string;
      hubUrl?: string;
    };

export function normalizeLanIp(ip: string): string {
  return ip.trim().replace(/^::ffff:/i, '');
}

export function resolveVisibleOfflinePeers<
  TW extends { id: string; ip: string },
  TR extends { deviceId: string; address: string }
>(params: {
  webPeers: TW[];
  radarPeers: TR[];
  currentClientId: string;
  selfLanIp?: string | null;
}): {
  webPeers: TW[];
  radarPeers: TR[];
} {
  const otherWebPeers = params.webPeers.filter((peer) => peer.id !== params.currentClientId);
  const webIps = new Set(
    otherWebPeers.map((peer) => normalizeLanIp(peer.ip)).filter(Boolean)
  );
  const selfIp = params.selfLanIp ? normalizeLanIp(params.selfLanIp) : '';

  const dedupedRadarPeers = params.radarPeers.filter((peer) => {
    const peerIp = normalizeLanIp(peer.address);
    if (!peerIp) return true;
    if (selfIp && peerIp === selfIp) return false;
    return !webIps.has(peerIp);
  });

  return {
    webPeers: otherWebPeers,
    radarPeers: dedupedRadarPeers
  };
}

export function normalizeRoomCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
}

const MAX_WA_URL_TEXT_LEN = 3800;

export function buildWhatsAppShareUrl(text: string): { url: string; truncated: boolean } {
  const cleaned = text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim();
  const truncated = cleaned.length > MAX_WA_URL_TEXT_LEN;
  const snippet = truncated ? `${cleaned.slice(0, MAX_WA_URL_TEXT_LEN)}…` : cleaned;
  return {
    url: `https://wa.me/?text=${encodeURIComponent(snippet)}`,
    truncated
  };
}

export function formatOnlineRoomInviteText(roomCode: string, shareUrl?: string): string {
  const cleanRoom = normalizeRoomCode(roomCode);
  if (shareUrl && /^https?:\/\//i.test(shareUrl)) {
    return `Gabung Ruang Online HayyanDrop (${cleanRoom}):\n${shareUrl}`;
  }
  return `Gabung Ruang Online HayyanDrop!\nKode Ruang: ${cleanRoom}\nBuka aplikasi: hayyandrop://online?room=${cleanRoom}`;
}

/**
 * Validates and extracts a local HayyanDrop offline hub URL (or online room QR)
 * from a scanned QR code while blocking unsafe URI schemes and arbitrary external links.
 */
export function parseJoinQrPayload(raw: string): ParsedJoinQrPayload | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;

  if (/^[A-Z0-9]{4,12}$/i.test(trimmed)) {
    return {
      kind: 'online',
      roomCode: normalizeRoomCode(trimmed)
    };
  }

  try {
    const parsed = new URL(trimmed);

    if (parsed.protocol === 'hayyandrop:') {
      const room = normalizeRoomCode(parsed.searchParams.get('room') ?? '');
      if (/^[A-Z0-9-]{4,12}$/.test(room)) {
        return { kind: 'online', roomCode: room };
      }
      return null;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }

    const onlineRoom = normalizeRoomCode(parsed.searchParams.get('online') ?? '');
    if (/^[A-Z0-9-]{4,12}$/.test(onlineRoom)) {
      return {
        kind: 'online',
        roomCode: onlineRoom,
        hubUrl: parsed.origin
      };
    }

    const host = parsed.hostname.toLowerCase();
    const isPrivateOrLocal =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host.endsWith('.local') ||
      host.startsWith('192.168.') ||
      host.startsWith('10.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host);

    if (!isPrivateOrLocal) {
      return null;
    }

    const rawPin = parsed.searchParams.get('pin')?.trim() ?? '';
    const pin = /^\d{4,12}$/.test(rawPin) ? rawPin : undefined;
    return {
      kind: 'offline',
      hubUrl: parsed.origin,
      pin
    };
  } catch {
    return null;
  }
}
