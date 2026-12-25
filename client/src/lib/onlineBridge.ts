import type { SharedFileItem, TextClipItem, UploadProgressEvent } from './api';
import { extractSafeUrlsClient } from './format';
import { MqttSignalClient } from './mqttSignal';

export interface OnlinePeer {
  id: string;
  name: string;
  platform: 'android' | 'ios' | 'desktop' | 'web';
  p2pReady: boolean;
  lastSeen: number;
}

export interface OnlineRoomCallbacks {
  onStatusChange: (status: 'connecting' | 'connected' | 'disconnected') => void;
  onPeersChange: (peers: OnlinePeer[]) => void;
  onFileReceived: (file: SharedFileItem) => void;
  onTextReceived: (clip: TextClipItem) => void;
  onNotify: (message: string) => void;
}

type SignalMessage =
  | { type: 'hello'; peerId: string; name: string; platform: OnlinePeer['platform'] }
  | { type: 'bye'; peerId: string }
  | { type: 'offer'; from: string; to: string; sdp: RTCSessionDescriptionInit }
  | { type: 'answer'; from: string; to: string; sdp: RTCSessionDescriptionInit }
  | { type: 'ice'; from: string; to: string; candidate: RTCIceCandidateInit }
  | {
      type: 'text';
      id: string;
      text: string;
      senderName: string;
      senderId: string;
      targetPeerId?: string;
      createdAt: number;
    }
  | {
      type: 'relay-start';
      transferId: string;
      name: string;
      size: number;
      mimeType: string;
      senderName: string;
      senderId: string;
      targetPeerId?: string;
      totalChunks: number;
      createdAt: number;
    }
  | {
      type: 'relay-chunk';
      transferId: string;
      senderId: string;
      targetPeerId?: string;
      index: number;
      dataB64: string;
    }
  | {
      type: 'relay-end';
      transferId: string;
      senderId: string;
      targetPeerId?: string;
    };

type DataChannelControlMessage =
  | {
      kind: 'text';
      id: string;
      text: string;
      senderName: string;
      senderId: string;
      targetPeerId?: string;
      createdAt: number;
    }
  | {
      kind: 'file-start';
      transferId: string;
      name: string;
      size: number;
      mimeType: string;
      senderName: string;
      senderId: string;
      targetPeerId?: string;
      createdAt: number;
    }
  | {
      kind: 'file-end';
      transferId: string;
    };

const viteEnv = (import.meta as { env?: Record<string, string | undefined> }).env ?? {};

const DEFAULT_SIGNAL_BROKER =
  viteEnv.VITE_ONLINE_SIGNAL_URL?.trim() || 'wss://broker.emqx.io:8084/mqtt';

const MAX_RELAY_FILE_BYTES = 10 * 1024 * 1024; // 10 MB fallback over WSS when strict NAT blocks P2P
const DC_CHUNK_SIZE = 32 * 1024;
const RELAY_CHUNK_SIZE = 24 * 1024;
const TRANSFER_ID_LEN = 36; // Standard UUID length

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function getIceServers(): RTCIceServer[] {
  const raw = viteEnv.VITE_ICE_SERVERS?.trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {
      // Fall back to default STUN servers
    }
  }
  return [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' }
  ];
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function makeUuid36(): string {
  const raw =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(16).padStart(12, '0')}-4000-8000-${Math.random()
          .toString(16)
          .slice(2, 14)
          .padEnd(12, '0')}`;
  return raw.slice(0, TRANSFER_ID_LEN).padEnd(TRANSFER_ID_LEN, '0');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function generateOnlineRoomCode(): string {
  const digits = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let code = '';
  const rand = new Uint8Array(6);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(rand);
  } else {
    for (let i = 0; i < 6; i++) rand[i] = Math.floor(Math.random() * 256);
  }
  for (let i = 0; i < 6; i++) {
    code += digits[rand[i] % digits.length];
  }
  return code;
}

export class OnlineRoomSession {
  private readonly topic: string;
  private readonly signal: MqttSignalClient;
  private readonly peers = new Map<string, OnlinePeer>();
  private readonly connections = new Map<
    string,
    {
      pc: RTCPeerConnection;
      dc: RTCDataChannel | null;
      makingOffer: boolean;
      ignoreOffer: boolean;
    }
  >();
  private readonly incomingDcTransfers = new Map<
    string,
    {
      name: string;
      size: number;
      mimeType: string;
      senderName: string;
      senderId: string;
      targetPeerId?: string;
      createdAt: number;
      chunks: Uint8Array[];
    }
  >();
  private readonly incomingRelayTransfers = new Map<
    string,
    {
      name: string;
      size: number;
      mimeType: string;
      senderName: string;
      senderId: string;
      createdAt: number;
      chunks: Array<Uint8Array | undefined>;
    }
  >();
  private readonly seenTextIds = new Set<string>();
  private readonly createdBlobUrls: string[] = [];
  private heartbeatTimer: number | null = null;
  private pruneTimer: number | null = null;
  private destroyed = false;

  constructor(
    public readonly roomCode: string,
    private readonly myId: string,
    private myName: string,
    private readonly myPlatform: OnlinePeer['platform'],
    private readonly callbacks: OnlineRoomCallbacks
  ) {
    this.topic = `hayyandrop/v1/r/${roomCode}`;
    this.signal = new MqttSignalClient(
      DEFAULT_SIGNAL_BROKER,
      `hd_${myId.slice(0, 12)}_${Math.random().toString(16).slice(2, 6)}`,
      {
        onStatusChange: (status) => {
          if (this.destroyed) return;
          this.callbacks.onStatusChange(status);
          if (status === 'connected') {
            this.publishSignal({
              type: 'hello',
              peerId: this.myId,
              name: this.myName,
              platform: this.myPlatform
            });
          }
        },
        onMessage: (_topic, payload) => this.handleSignalRaw(payload),
        onError: (reason) => this.callbacks.onNotify(reason)
      }
    );
  }

  start(): void {
    this.signal.subscribe(this.topic);
    this.signal.connect();

    this.heartbeatTimer = window.setInterval(() => {
      if (this.destroyed) return;
      this.publishSignal({
        type: 'hello',
        peerId: this.myId,
        name: this.myName,
        platform: this.myPlatform
      });
    }, 6000);

    this.pruneTimer = window.setInterval(() => {
      if (this.destroyed) return;
      const cutoff = Date.now() - 19_000;
      let changed = false;
      for (const [id, peer] of this.peers.entries()) {
        if (peer.lastSeen < cutoff) {
          this.peers.delete(id);
          this.closePeerConnection(id);
          changed = true;
        }
      }
      if (changed) this.emitPeers();
    }, 4000);
  }

  updateName(nextName: string): void {
    this.myName = nextName.trim() || this.myName;
    this.publishSignal({
      type: 'hello',
      peerId: this.myId,
      name: this.myName,
      platform: this.myPlatform
    });
  }

  destroy(): void {
    this.destroyed = true;
    if (this.heartbeatTimer !== null) window.clearInterval(this.heartbeatTimer);
    if (this.pruneTimer !== null) window.clearInterval(this.pruneTimer);
    this.publishSignal({ type: 'bye', peerId: this.myId });
    for (const id of Array.from(this.connections.keys())) {
      this.closePeerConnection(id);
    }
    this.signal.disconnect();
    for (const url of this.createdBlobUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore
      }
    }
  }

  async sendText(text: string, targetPeerId?: string): Promise<TextClipItem> {
    const cleanText = text.trim();
    const id = makeUuid36();
    const createdAt = Date.now();
    const clip: TextClipItem = {
      id,
      text: cleanText,
      links: extractSafeUrlsClient(cleanText),
      senderName: this.myName,
      senderId: this.myId,
      targetPeerId,
      createdAt
    };
    this.seenTextIds.add(id);

    const dcTargets = this.getOpenChannels(targetPeerId);
    if (dcTargets.length > 0) {
      const msg: DataChannelControlMessage = {
        kind: 'text',
        id,
        text: cleanText,
        senderName: this.myName,
        senderId: this.myId,
        targetPeerId,
        createdAt
      };
      for (const dc of dcTargets) {
        dc.send(JSON.stringify(msg));
      }
    } else {
      const published = this.publishSignal({
        type: 'text',
        id,
        text: cleanText,
        senderName: this.myName,
        senderId: this.myId,
        targetPeerId,
        createdAt
      });
      if (!published) {
        throw new Error('Belum terhubung ke jaringan internet signaling.');
      }
    }
    return clip;
  }

  async sendFiles(
    files: File[],
    targetPeerId: string | undefined,
    onProgress: (ev: UploadProgressEvent) => void
  ): Promise<SharedFileItem[]> {
    if (this.peers.size === 0) {
      throw new Error('Belum ada perangkat lain yang bergabung di ruang Online ini.');
    }

    // Give WebRTC ICE up to 4.5s if peers exist and DataChannel is still negotiating
    let channels = this.getOpenChannels(targetPeerId);
    if (channels.length === 0) {
      for (let i = 0; i < 15 && !this.destroyed; i++) {
        await sleep(300);
        channels = this.getOpenChannels(targetPeerId);
        if (channels.length > 0) break;
      }
    }

    const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
    let sentBytesTotal = 0;
    const startedAt = Date.now();
    const sentItems: SharedFileItem[] = [];

    if (channels.length > 0) {
      // Fast WebRTC P2P DataChannel path
      for (const file of files) {
        const transferId = makeUuid36();
        const createdAt = Date.now();
        const startMsg: DataChannelControlMessage = {
          kind: 'file-start',
          transferId,
          name: file.name,
          size: file.size,
          mimeType: file.type || 'application/octet-stream',
          senderName: this.myName,
          senderId: this.myId,
          targetPeerId,
          createdAt
        };

        for (const dc of channels) {
          dc.send(JSON.stringify(startMsg));
        }

        const idPrefix = textEncoder.encode(transferId);
        let offset = 0;
        while (offset < file.size) {
          const slice = file.slice(offset, offset + DC_CHUNK_SIZE);
          const buf = new Uint8Array(await slice.arrayBuffer());
          const frame = new Uint8Array(TRANSFER_ID_LEN + buf.length);
          frame.set(idPrefix, 0);
          frame.set(buf, TRANSFER_ID_LEN);

          for (const dc of channels) {
            await this.waitForDataChannelBuffer(dc);
            dc.send(frame);
          }

          offset += buf.length;
          sentBytesTotal += buf.length;
          const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
          onProgress({
            loaded: sentBytesTotal,
            total: Math.max(1, totalBytes),
            percent: Math.min(100, Math.round((sentBytesTotal / Math.max(1, totalBytes)) * 100)),
            speedBps: Math.round(sentBytesTotal / elapsedSec)
          });
        }

        const endMsg: DataChannelControlMessage = { kind: 'file-end', transferId };
        for (const dc of channels) {
          await this.waitForDataChannelBuffer(dc);
          dc.send(JSON.stringify(endMsg));
        }

        const localBlobUrl = URL.createObjectURL(file);
        this.createdBlobUrls.push(localBlobUrl);
        sentItems.push({
          id: transferId,
          name: file.name,
          size: file.size,
          mimeType: file.type || 'application/octet-stream',
          direction: 'outgoing',
          senderName: this.myName,
          senderId: this.myId,
          targetPeerId,
          createdAt,
          downloadUrl: localBlobUrl
        });
      }
      return sentItems;
    }

    // Fallback when strict operator Symmetric NAT blocks direct WebRTC P2P
    if (totalBytes > MAX_RELAY_FILE_BYTES) {
      throw new Error(
        'Koneksi P2P langsung terblokir NAT jaringan untuk file > 10 MB. Gunakan Wi-Fi yang sama (Mode Offline) atau atur TURN server.'
      );
    }

    for (const file of files) {
      const transferId = makeUuid36();
      const createdAt = Date.now();
      const totalChunks = Math.max(1, Math.ceil(file.size / RELAY_CHUNK_SIZE));
      const okStart = this.publishSignal({
        type: 'relay-start',
        transferId,
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
        senderName: this.myName,
        senderId: this.myId,
        targetPeerId,
        totalChunks,
        createdAt
      });
      if (!okStart) {
        throw new Error('Koneksi internet signaling terputus.');
      }

      for (let idx = 0; idx < totalChunks; idx++) {
        const start = idx * RELAY_CHUNK_SIZE;
        const slice = file.slice(start, start + RELAY_CHUNK_SIZE);
        const buf = new Uint8Array(await slice.arrayBuffer());
        const okChunk = this.publishSignal({
          type: 'relay-chunk',
          transferId,
          senderId: this.myId,
          targetPeerId,
          index: idx,
          dataB64: uint8ToBase64(buf)
        });
        if (!okChunk) {
          throw new Error('Koneksi terputus saat mengirim file.');
        }

        sentBytesTotal += buf.length;
        const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
        onProgress({
          loaded: sentBytesTotal,
          total: Math.max(1, totalBytes),
          percent: Math.min(100, Math.round((sentBytesTotal / Math.max(1, totalBytes)) * 100)),
          speedBps: Math.round(sentBytesTotal / elapsedSec)
        });
        await sleep(30);
      }

      this.publishSignal({
        type: 'relay-end',
        transferId,
        senderId: this.myId,
        targetPeerId
      });

      const localBlobUrl = URL.createObjectURL(file);
      this.createdBlobUrls.push(localBlobUrl);
      sentItems.push({
        id: transferId,
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
        direction: 'outgoing',
        senderName: this.myName,
        senderId: this.myId,
        targetPeerId,
        createdAt,
        downloadUrl: localBlobUrl
      });
    }
    return sentItems;
  }

  private getOpenChannels(targetPeerId?: string): RTCDataChannel[] {
    const out: RTCDataChannel[] = [];
    for (const [peerId, entry] of this.connections.entries()) {
      if (targetPeerId && peerId !== targetPeerId) continue;
      if (entry.dc && entry.dc.readyState === 'open') {
        out.push(entry.dc);
      }
    }
    return out;
  }

  private async waitForDataChannelBuffer(dc: RTCDataChannel): Promise<void> {
    if (dc.bufferedAmount < 512 * 1024) return;
    dc.bufferedAmountLowThreshold = 256 * 1024;
    await new Promise<void>((resolve) => {
      const done = () => {
        dc.removeEventListener('bufferedamountlow', done);
        dc.removeEventListener('close', done);
        resolve();
      };
      dc.addEventListener('bufferedamountlow', done);
      dc.addEventListener('close', done);
      window.setTimeout(done, 1500);
    });
  }

  private publishSignal(msg: SignalMessage): boolean {
    return this.signal.publish(this.topic, JSON.stringify(msg));
  }

  private emitPeers(): void {
    const list = Array.from(this.peers.values()).sort((a, b) => a.name.localeCompare(b.name));
    this.callbacks.onPeersChange(list);
  }

  private handleSignalRaw(raw: string): void {
    if (this.destroyed) return;
    let msg: SignalMessage;
    try {
      msg = JSON.parse(raw) as SignalMessage;
    } catch {
      return;
    }

    if (msg.type === 'hello') {
      if (msg.peerId === this.myId) return;
      const isNew = !this.peers.has(msg.peerId);
      const existing = this.peers.get(msg.peerId);
      this.peers.set(msg.peerId, {
        id: msg.peerId,
        name: msg.name.slice(0, 64) || 'Perangkat Online',
        platform: msg.platform || 'web',
        p2pReady: existing?.p2pReady ?? false,
        lastSeen: Date.now()
      });
      this.emitPeers();
      if (isNew) {
        this.publishSignal({
          type: 'hello',
          peerId: this.myId,
          name: this.myName,
          platform: this.myPlatform
        });
      }
      this.ensurePeerConnection(msg.peerId);
      return;
    }

    if (msg.type === 'bye') {
      if (msg.peerId === this.myId) return;
      this.peers.delete(msg.peerId);
      this.closePeerConnection(msg.peerId);
      this.emitPeers();
      return;
    }

    if (msg.type === 'offer' && msg.to === this.myId) {
      void this.handleOffer(msg.from, msg.sdp);
      return;
    }

    if (msg.type === 'answer' && msg.to === this.myId) {
      void this.handleAnswer(msg.from, msg.sdp);
      return;
    }

    if (msg.type === 'ice' && msg.to === this.myId) {
      void this.handleIceCandidate(msg.from, msg.candidate);
      return;
    }

    if (msg.type === 'text') {
      if (msg.senderId === this.myId) return;
      if (msg.targetPeerId && msg.targetPeerId !== this.myId) return;
      if (this.seenTextIds.has(msg.id)) return;
      this.seenTextIds.add(msg.id);
      this.callbacks.onTextReceived({
        id: msg.id,
        text: msg.text,
        links: extractSafeUrlsClient(msg.text),
        senderName: msg.senderName,
        senderId: msg.senderId,
        targetPeerId: msg.targetPeerId,
        createdAt: msg.createdAt
      });
      return;
    }

    if (msg.type === 'relay-start') {
      if (msg.senderId === this.myId) return;
      if (msg.targetPeerId && msg.targetPeerId !== this.myId) return;
      this.incomingRelayTransfers.set(msg.transferId, {
        name: msg.name,
        size: msg.size,
        mimeType: msg.mimeType,
        senderName: msg.senderName,
        senderId: msg.senderId,
        createdAt: msg.createdAt,
        chunks: new Array(msg.totalChunks)
      });
      return;
    }

    if (msg.type === 'relay-chunk') {
      if (msg.senderId === this.myId) return;
      if (msg.targetPeerId && msg.targetPeerId !== this.myId) return;
      const entry = this.incomingRelayTransfers.get(msg.transferId);
      if (!entry) return;
      entry.chunks[msg.index] = base64ToUint8(msg.dataB64);
      return;
    }

    if (msg.type === 'relay-end') {
      if (msg.senderId === this.myId) return;
      if (msg.targetPeerId && msg.targetPeerId !== this.myId) return;
      const entry = this.incomingRelayTransfers.get(msg.transferId);
      if (!entry) return;
      this.incomingRelayTransfers.delete(msg.transferId);
      const validParts = entry.chunks.filter((c): c is Uint8Array => Boolean(c));
      const blob = new Blob(validParts as BlobPart[], { type: entry.mimeType });
      const blobUrl = URL.createObjectURL(blob);
      this.createdBlobUrls.push(blobUrl);
      this.callbacks.onFileReceived({
        id: msg.transferId,
        name: entry.name,
        size: entry.size,
        mimeType: entry.mimeType,
        direction: 'incoming',
        senderName: entry.senderName,
        senderId: entry.senderId,
        createdAt: entry.createdAt,
        downloadUrl: blobUrl
      });
    }
  }

  private ensurePeerConnection(peerId: string) {
    const existing = this.connections.get(peerId);
    if (existing) return existing;

    const pc = new RTCPeerConnection({ iceServers: getIceServers() });
    const state = {
      pc,
      dc: null as RTCDataChannel | null,
      makingOffer: false,
      ignoreOffer: false
    };
    this.connections.set(peerId, state);

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.publishSignal({
          type: 'ice',
          from: this.myId,
          to: peerId,
          candidate: event.candidate.toJSON()
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        const p = this.peers.get(peerId);
        if (p) {
          p.p2pReady = false;
          this.emitPeers();
        }
      }
    };

    pc.ondatachannel = (event) => {
      this.attachDataChannel(peerId, state, event.channel);
    };

    const isInitiator = this.myId < peerId;
    if (isInitiator) {
      const dc = pc.createDataChannel('hayyandrop-data', { ordered: true });
      this.attachDataChannel(peerId, state, dc);
      pc.onnegotiationneeded = async () => {
        try {
          state.makingOffer = true;
          await pc.setLocalDescription();
          if (pc.localDescription) {
            this.publishSignal({
              type: 'offer',
              from: this.myId,
              to: peerId,
              sdp: pc.localDescription
            });
          }
        } catch {
          // Ignore negotiation error
        } finally {
          state.makingOffer = false;
        }
      };
    }

    return state;
  }

  private attachDataChannel(
    peerId: string,
    state: { pc: RTCPeerConnection; dc: RTCDataChannel | null },
    dc: RTCDataChannel
  ): void {
    dc.binaryType = 'arraybuffer';
    state.dc = dc;

    dc.onopen = () => {
      const peer = this.peers.get(peerId);
      if (peer) {
        peer.p2pReady = true;
        this.emitPeers();
      }
    };

    dc.onclose = () => {
      const peer = this.peers.get(peerId);
      if (peer) {
        peer.p2pReady = false;
        this.emitPeers();
      }
    };

    dc.onmessage = (event) => {
      if (typeof event.data === 'string') {
        this.handleDcControl(event.data);
      } else if (event.data instanceof ArrayBuffer) {
        this.handleDcChunk(event.data);
      }
    };
  }

  private handleDcControl(raw: string): void {
    try {
      const msg = JSON.parse(raw) as DataChannelControlMessage;
      if (msg.kind === 'text') {
        if (this.seenTextIds.has(msg.id)) return;
        this.seenTextIds.add(msg.id);
        this.callbacks.onTextReceived({
          id: msg.id,
          text: msg.text,
          links: extractSafeUrlsClient(msg.text),
          senderName: msg.senderName,
          senderId: msg.senderId,
          targetPeerId: msg.targetPeerId,
          createdAt: msg.createdAt
        });
      } else if (msg.kind === 'file-start') {
        this.incomingDcTransfers.set(msg.transferId, {
          name: msg.name,
          size: msg.size,
          mimeType: msg.mimeType,
          senderName: msg.senderName,
          senderId: msg.senderId,
          targetPeerId: msg.targetPeerId,
          createdAt: msg.createdAt,
          chunks: []
        });
      } else if (msg.kind === 'file-end') {
        const entry = this.incomingDcTransfers.get(msg.transferId);
        if (!entry) return;
        this.incomingDcTransfers.delete(msg.transferId);
        const blob = new Blob(entry.chunks as BlobPart[], { type: entry.mimeType });
        const blobUrl = URL.createObjectURL(blob);
        this.createdBlobUrls.push(blobUrl);
        this.callbacks.onFileReceived({
          id: msg.transferId,
          name: entry.name,
          size: entry.size,
          mimeType: entry.mimeType,
          direction: 'incoming',
          senderName: entry.senderName,
          senderId: entry.senderId,
          targetPeerId: entry.targetPeerId,
          createdAt: entry.createdAt,
          downloadUrl: blobUrl
        });
      }
    } catch {
      // Ignore malformed DC packet
    }
  }

  private handleDcChunk(buffer: ArrayBuffer): void {
    if (buffer.byteLength < TRANSFER_ID_LEN) return;
    const view = new Uint8Array(buffer);
    const transferId = textDecoder.decode(view.subarray(0, TRANSFER_ID_LEN));
    const entry = this.incomingDcTransfers.get(transferId);
    if (!entry) return;
    entry.chunks.push(view.slice(TRANSFER_ID_LEN));
  }

  private async handleOffer(from: string, sdp: RTCSessionDescriptionInit): Promise<void> {
    const state = this.ensurePeerConnection(from);
    const polite = this.myId > from;
    const offerCollision = state.makingOffer || state.pc.signalingState !== 'stable';
    state.ignoreOffer = !polite && offerCollision;
    if (state.ignoreOffer) return;

    try {
      await state.pc.setRemoteDescription(sdp);
      await state.pc.setLocalDescription();
      if (state.pc.localDescription) {
        this.publishSignal({
          type: 'answer',
          from: this.myId,
          to: from,
          sdp: state.pc.localDescription
        });
      }
    } catch {
      // Ignore transient signaling race
    }
  }

  private async handleAnswer(from: string, sdp: RTCSessionDescriptionInit): Promise<void> {
    const state = this.connections.get(from);
    if (!state) return;
    try {
      await state.pc.setRemoteDescription(sdp);
    } catch {
      // Ignore
    }
  }

  private async handleIceCandidate(from: string, candidate: RTCIceCandidateInit): Promise<void> {
    const state = this.connections.get(from);
    if (!state) return;
    try {
      await state.pc.addIceCandidate(candidate);
    } catch {
      // Ignore ICE race before remote description
    }
  }

  private closePeerConnection(peerId: string): void {
    const entry = this.connections.get(peerId);
    if (!entry) return;
    this.connections.delete(peerId);
    try {
      entry.dc?.close();
    } catch {
      // Ignore
    }
    try {
      entry.pc.close();
    } catch {
      // Ignore
    }
  }
}
