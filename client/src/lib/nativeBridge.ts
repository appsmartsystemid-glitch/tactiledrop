import { Capacitor, registerPlugin } from '@capacitor/core';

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

export interface TactileLocalTransferPlugin {
  startLocalServer(options: { port?: number; deviceName?: string }): Promise<NativeServerStatus>;
  stopLocalServer(): Promise<{ stopped: boolean }>;
  getLocalStatus(): Promise<NativeServerStatus>;
  scanPeers(): Promise<{ peers: NativePeer[] }>;
  downloadFile(options: {
    url: string;
    filename?: string;
  }): Promise<{ saved: boolean; filename: string; location: string }>;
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
