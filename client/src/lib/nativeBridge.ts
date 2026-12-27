import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { buildWhatsAppShareUrl, copyTextSafely } from './format';

export interface NativePeer {
  deviceId: string;
  name: string;
  platform: 'desktop' | 'android' | 'ios' | 'web';
  address: string;
  port: number;
  url: string;
}

export interface NativeServerStatus {
  running: boolean;
  port: number;
  deviceName: string;
  localIp: string;
  joinUrl: string;
  pairingPin: string;
}

export interface IncomingSharedFile {
  name: string;
  mimeType: string;
  size: number;
  localPath: string;
}

export interface IncomingSharePayload {
  text: string;
  files: IncomingSharedFile[];
}

export interface NativeLocationResult {
  latitude: number;
  longitude: number;
  accuracy?: number;
  altitude?: number;
}

export interface TactileLocalTransferPlugin {
  startLocalServer(options: { port?: number; deviceName?: string }): Promise<NativeServerStatus>;
  stopLocalServer(): Promise<{ stopped: boolean }>;
  getLocalStatus(): Promise<NativeServerStatus>;
  scanPeers(): Promise<{ peers: NativePeer[] }>;
  getNativeLocation(): Promise<NativeLocationResult>;
  downloadFile(options: {
    url: string;
    filename?: string;
  }): Promise<{ saved: boolean; filename: string; location: string }>;
  consumePendingOnlineRoom(): Promise<{ roomCode: string | null }>;
  consumePendingShare(): Promise<IncomingSharePayload>;
  discardSharedFiles(options: { paths: string[] }): Promise<{ cleared: boolean }>;
  shareToExternal(options: {
    text?: string;
    url?: string;
    filename?: string;
    mimeType?: string;
    targetWhatsApp?: boolean;
  }): Promise<{ shared: boolean }>;
  addListener(
    eventName: 'onlineRoomLink',
    listenerFunc: (data: { roomCode?: string }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'incomingShare',
    listenerFunc: (data: IncomingSharePayload) => void
  ): Promise<PluginListenerHandle>;
}

const TactileLocalTransfer = registerPlugin<TactileLocalTransferPlugin>('TactileLocalTransfer');

export function isCapacitorNative(): boolean {
  return Capacitor.isNativePlatform();
}

export async function startNativeHost(deviceName: string): Promise<NativeServerStatus | null> {
  if (!isCapacitorNative()) return null;
  try {
    return await TactileLocalTransfer.startLocalServer({ port: 4747, deviceName });
  } catch {
    return null;
  }
}

export async function stopNativeHost(): Promise<void> {
  if (!isCapacitorNative()) return;
  try {
    await TactileLocalTransfer.stopLocalServer();
  } catch {
    // Ignore when plugin unavailable
  }
}

export async function getNativeStatus(): Promise<NativeServerStatus | null> {
  if (!isCapacitorNative()) return null;
  try {
    return await TactileLocalTransfer.getLocalStatus();
  } catch {
    return null;
  }
}

export async function scanNativePeers(): Promise<NativePeer[]> {
  if (!isCapacitorNative()) return [];
  try {
    const res = await TactileLocalTransfer.scanPeers();
    return res.peers ?? [];
  } catch {
    return [];
  }
}

export async function downloadNativeFile(
  url: string,
  filename?: string
): Promise<{ saved: boolean; filename: string; location: string }> {
  return TactileLocalTransfer.downloadFile({ url, filename });
}

export async function consumePendingNativeOnlineRoom(): Promise<string | null> {
  if (!isCapacitorNative()) return null;
  try {
    const res = await TactileLocalTransfer.consumePendingOnlineRoom();
    return res.roomCode ?? null;
  } catch {
    return null;
  }
}

export async function listenNativeOnlineRoomLinks(
  onRoom: (roomCode: string) => void
): Promise<() => void> {
  if (!isCapacitorNative()) return () => {};
  try {
    const handle = await TactileLocalTransfer.addListener('onlineRoomLink', (data) => {
      if (data?.roomCode) onRoom(data.roomCode);
    });
    return () => {
      void handle.remove();
    };
  } catch {
    return () => {};
  }
}

export async function consumePendingNativeShare(): Promise<IncomingSharePayload | null> {
  if (!isCapacitorNative()) return null;
  try {
    const res = await TactileLocalTransfer.consumePendingShare();
    if (!res?.text && (!res?.files || res.files.length === 0)) return null;
    return {
      text: res.text ?? '',
      files: Array.isArray(res.files) ? res.files : []
    };
  } catch {
    return null;
  }
}

export async function listenNativeIncomingShares(
  onShare: (payload: IncomingSharePayload) => void
): Promise<() => void> {
  if (!isCapacitorNative()) return () => {};
  try {
    const handle = await TactileLocalTransfer.addListener('incomingShare', (data) => {
      if (data && (data.text || (Array.isArray(data.files) && data.files.length > 0))) {
        onShare({
          text: data.text ?? '',
          files: Array.isArray(data.files) ? data.files : []
        });
      }
    });
    return () => {
      void handle.remove();
    };
  } catch {
    return () => {};
  }
}

export async function discardNativeSharedFiles(paths: string[]): Promise<void> {
  if (!isCapacitorNative() || paths.length === 0) return;
  try {
    await TactileLocalTransfer.discardSharedFiles({ paths });
  } catch {
    // Ignore cleanup errors
  }
}

export async function resolveNativeSharedFilesToWebFiles(
  items: IncomingSharedFile[]
): Promise<File[]> {
  const out: File[] = [];
  for (const item of items) {
    const src = Capacitor.convertFileSrc(item.localPath);
    const res = await fetch(src);
    if (!res.ok) {
      throw new Error(`Gagal membaca file kiriman "${item.name}".`);
    }
    const blob = await res.blob();
    out.push(
      new File([blob], item.name, {
        type: item.mimeType || blob.type || 'application/octet-stream'
      })
    );
  }
  return out;
}

export async function getDeviceCoordinates(): Promise<NativeLocationResult> {
  if (isCapacitorNative()) {
    try {
      return await TactileLocalTransfer.getNativeLocation();
    } catch {
      // Fall back to WebView geolocation if available
    }
  }

  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    throw new Error('Perangkat atau browser ini tidak mendukung GPS.');
  }

  return new Promise<NativeLocationResult>((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : undefined,
          altitude:
            typeof pos.coords.altitude === 'number' && Number.isFinite(pos.coords.altitude)
              ? pos.coords.altitude
              : undefined
        });
      },
      (err) => {
        if (err.code === 1) {
          reject(new Error('Izin lokasi ditolak. Aktifkan izin lokasi di browser/perangkat.'));
        } else {
          reject(new Error('Gagal mendapatkan titik koordinat GPS.'));
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
    );
  });
}

export async function shareFileToNativeWhatsApp(options: {
  url: string;
  filename: string;
  mimeType?: string;
}): Promise<void> {
  if (!isCapacitorNative()) {
    throw new Error('Berbagi file langsung ke WhatsApp hanya tersedia di aplikasi Android.');
  }
  await TactileLocalTransfer.shareToExternal({
    url: options.url,
    filename: options.filename,
    mimeType: options.mimeType,
    targetWhatsApp: true
  });
}

export async function shareTextToWhatsApp(
  text: string
): Promise<{ mode: 'native' | 'web'; truncated: boolean }> {
  const cleaned = text.trim();
  if (!cleaned) {
    throw new Error('Teks kosong.');
  }

  if (isCapacitorNative()) {
    await TactileLocalTransfer.shareToExternal({
      text: cleaned,
      targetWhatsApp: true
    });
    return { mode: 'native', truncated: false };
  }

  const { url, truncated } = buildWhatsAppShareUrl(cleaned);
  if (truncated) {
    await copyTextSafely(cleaned);
  }
  window.open(url, '_blank', 'noopener,noreferrer');
  return { mode: 'web', truncated };
}
