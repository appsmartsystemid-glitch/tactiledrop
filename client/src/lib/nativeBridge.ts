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

export interface TimestampPhotoGalleryItem {
  id: string;
  uri: string;
  filename: string;
  mimeType: string;
  dateAdded: number;
  thumbDataUrl: string;
  hasEditableDraft?: boolean;
}

export type RelativeRotationCW = 0 | 90 | 180 | 270;

export interface DeviceOrientationEventData {
  relativeRotationCW: RelativeRotationCW;
  physicalRotationCW: number;
  screenRotationCW: number;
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
  downloadBase64File(options: {
    dataBase64: string;
    filename: string;
    mimeType?: string;
  }): Promise<{ saved: boolean; filename: string; location: string }>;
  saveTimestampPhoto(options: {
    dataBase64: string;
    rawDataBase64?: string;
    metaJson?: string;
    replaceUri?: string;
    filename: string;
    mimeType?: string;
  }): Promise<{
    saved: boolean;
    filename: string;
    location: string;
    uri: string;
    mimeType: string;
    hasEditableDraft?: boolean;
  }>;
  listTimestampPhotos(): Promise<{ items: TimestampPhotoGalleryItem[] }>;
  readTimestampPhoto(options: {
    uri: string;
  }): Promise<{
    dataBase64: string;
    mimeType: string;
    filename: string;
    hasEditableDraft?: boolean;
    rawDataBase64?: string;
    metaJson?: string;
  }>;
  deleteTimestampPhoto(options: { uri: string }): Promise<{ deleted: boolean }>;
  startOrientationWatch(): Promise<DeviceOrientationEventData>;
  stopOrientationWatch(): Promise<{ stopped: boolean }>;
  consumePendingOnlineRoom(): Promise<{ roomCode: string | null }>;
  consumePendingShare(): Promise<IncomingSharePayload>;
  discardSharedFiles(options: { paths: string[] }): Promise<{ cleared: boolean }>;
  shareToExternal(options: {
    text?: string;
    url?: string;
    dataBase64?: string;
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
  addListener(
    eventName: 'deviceOrientation',
    listenerFunc: (data: DeviceOrientationEventData) => void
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

export async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Gagal mengonversi file gambar.'));
    reader.readAsDataURL(blob);
  });
}

export function base64ToFile(base64: string, filename: string, mimeType: string): File {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new File([bytes], filename, { type: mimeType || 'image/jpeg' });
}

export async function downloadNativeBlobFile(
  blob: Blob,
  filename: string,
  mimeType?: string
): Promise<{ saved: boolean; filename: string; location: string }> {
  const dataBase64 = await blobToBase64(blob);
  return TactileLocalTransfer.downloadBase64File({
    dataBase64,
    filename,
    mimeType: mimeType || blob.type || 'application/octet-stream'
  });
}

export async function saveNativeTimestampPhoto(options: {
  blob: Blob;
  filename: string;
  mimeType?: string;
  rawBlob?: Blob;
  metaJson?: string;
  replaceUri?: string;
}): Promise<{
  saved: boolean;
  filename: string;
  location: string;
  uri: string;
  mimeType: string;
  hasEditableDraft?: boolean;
}> {
  const dataBase64 = await blobToBase64(options.blob);
  const rawDataBase64 = options.rawBlob ? await blobToBase64(options.rawBlob) : undefined;
  return TactileLocalTransfer.saveTimestampPhoto({
    dataBase64,
    rawDataBase64,
    metaJson: options.metaJson,
    replaceUri: options.replaceUri,
    filename: options.filename,
    mimeType: options.mimeType || options.blob.type || 'image/jpeg'
  });
}

export async function listNativeTimestampPhotos(): Promise<TimestampPhotoGalleryItem[]> {
  if (!isCapacitorNative()) return [];
  try {
    const res = await TactileLocalTransfer.listTimestampPhotos();
    return Array.isArray(res?.items) ? res.items : [];
  } catch {
    return [];
  }
}

export async function readNativeTimestampPhotoAsFile(uri: string): Promise<File> {
  const res = await TactileLocalTransfer.readTimestampPhoto({ uri });
  return base64ToFile(res.dataBase64, res.filename, res.mimeType);
}

export async function readNativeTimestampPhotoDraft(uri: string): Promise<{
  file: File;
  hasEditableDraft: boolean;
  metaJson?: string;
}> {
  const res = await TactileLocalTransfer.readTimestampPhoto({ uri });
  const hasDraft = Boolean(res.hasEditableDraft && res.rawDataBase64);
  const b64 = hasDraft && res.rawDataBase64 ? res.rawDataBase64 : res.dataBase64;
  return {
    file: base64ToFile(b64, res.filename, res.mimeType),
    hasEditableDraft: hasDraft,
    metaJson: res.metaJson
  };
}

export async function deleteNativeTimestampPhoto(uri: string): Promise<boolean> {
  try {
    const res = await TactileLocalTransfer.deleteTimestampPhoto({ uri });
    return Boolean(res?.deleted);
  } catch {
    return false;
  }
}

function normalizeRotationCW(val: unknown): RelativeRotationCW {
  const n = Number(val);
  if (n === 90 || n === 180 || n === 270) return n;
  return 0;
}

export async function watchNativeOrientation(
  onChange: (rot: RelativeRotationCW) => void
): Promise<() => void> {
  if (!isCapacitorNative()) return () => {};
  let active = true;
  let handle: PluginListenerHandle | null = null;
  try {
    handle = await TactileLocalTransfer.addListener('deviceOrientation', (data) => {
      if (active) {
        onChange(normalizeRotationCW(data?.relativeRotationCW));
      }
    });
    const initial = await TactileLocalTransfer.startOrientationWatch();
    if (active) {
      onChange(normalizeRotationCW(initial?.relativeRotationCW));
    }
  } catch {
    // Ignore when orientation watch is unavailable
  }

  return () => {
    active = false;
    if (handle) {
      void handle.remove();
      handle = null;
    }
    void TactileLocalTransfer.stopOrientationWatch().catch(() => {});
  };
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
      { enableHighAccuracy: true, timeout: 4500, maximumAge: 15000 }
    );
  });
}

export async function shareFileToNativeWhatsApp(options: {
  url?: string;
  blob?: Blob;
  filename: string;
  mimeType?: string;
}): Promise<void> {
  if (!isCapacitorNative()) {
    throw new Error('Berbagi file langsung ke WhatsApp hanya tersedia di aplikasi Android.');
  }
  if (options.blob) {
    const dataBase64 = await blobToBase64(options.blob);
    await TactileLocalTransfer.shareToExternal({
      dataBase64,
      filename: options.filename,
      mimeType: options.mimeType || options.blob.type,
      targetWhatsApp: true
    });
    return;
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
