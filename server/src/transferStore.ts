import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { extractSafeUrls, isPathInsideRoot, sanitizePlainText } from './security.js';

export type TransferDirection = 'incoming' | 'outgoing' | 'relay';

export interface FileRecord {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  direction: TransferDirection;
  senderName: string;
  senderId: string;
  targetPeerId?: string;
  targetPeerName?: string;
  createdAt: number;
  rootDir: string;
  diskPath: string;
}

export interface PublicFileRecord {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  direction: TransferDirection;
  senderName: string;
  senderId: string;
  targetPeerId?: string;
  targetPeerName?: string;
  createdAt: number;
  downloadUrl: string;
}

export interface TextClip {
  id: string;
  text: string;
  links: string[];
  senderName: string;
  senderId: string;
  targetPeerId?: string;
  createdAt: number;
}

export interface ConnectedWebPeer {
  id: string;
  name: string;
  platform: 'android' | 'ios' | 'desktop' | 'web';
  ip: string;
  joinedAt: number;
}

export interface ApprovalRequest {
  id: string;
  senderId: string;
  senderName: string;
  senderIp: string;
  kind: 'pair' | 'files';
  fileSummary?: { count: number; totalBytes: number; names: string[] };
  createdAt: number;
}

function canViewerSeeTargeted(
  targetPeerId: string | undefined,
  senderId: string,
  filter?: { viewerId?: string | null; isHost?: boolean }
): boolean {
  if (!filter || filter.isHost || !targetPeerId) return true;
  if (!filter.viewerId) return false;
  return filter.viewerId === targetPeerId || filter.viewerId === senderId;
}

export class TransferStore {
  private readonly files = new Map<string, FileRecord>();
  private readonly clips: TextClip[] = [];
  private readonly webPeers = new Map<string, ConnectedWebPeer>();
  private readonly trustedPeers = new Set<string>();
  private readonly pendingApprovals = new Map<string, ApprovalRequest>();

  addFile(record: Omit<FileRecord, 'id' | 'createdAt'>): PublicFileRecord {
    const full: FileRecord = {
      ...record,
      id: crypto.randomUUID(),
      createdAt: Date.now()
    };
    this.files.set(full.id, full);
    return this.toPublicFile(full);
  }

  getFile(id: string): FileRecord | undefined {
    return this.files.get(id);
  }

  listFiles(
    allowedRoots: Set<string> | string,
    filter?: { viewerId?: string | null; isHost?: boolean }
  ): PublicFileRecord[] {
    const roots =
      typeof allowedRoots === 'string'
        ? [path.resolve(allowedRoots)]
        : Array.from(allowedRoots).map((r) => path.resolve(r));
    const items: PublicFileRecord[] = [];
    for (const record of this.files.values()) {
      if (!canViewerSeeTargeted(record.targetPeerId, record.senderId, filter)) {
        continue;
      }
      const resolvedPath = path.resolve(record.diskPath);
      const isInsideAllowed = roots.some((root) => isPathInsideRoot(resolvedPath, root));
      if (isInsideAllowed && fs.existsSync(resolvedPath)) {
        items.push(this.toPublicFile(record));
      }
    }
    return items.sort((a, b) => b.createdAt - a.createdAt);
  }

  removeFile(id: string, deleteFromDisk = false): boolean {
    const existing = this.files.get(id);
    if (!existing) return false;
    this.files.delete(id);
    if (deleteFromDisk && fs.existsSync(existing.diskPath)) {
      try {
        fs.unlinkSync(existing.diskPath);
      } catch {
        // Ignore cleanup failure
      }
    }
    return true;
  }

  addTextClip(input: {
    text: string;
    senderName: string;
    senderId: string;
    targetPeerId?: string;
  }): TextClip {
    const cleanText = sanitizePlainText(input.text);
    const clip: TextClip = {
      id: crypto.randomUUID(),
      text: cleanText,
      links: extractSafeUrls(cleanText),
      senderName: input.senderName.slice(0, 64) || 'Perangkat',
      senderId: input.senderId,
      targetPeerId: input.targetPeerId,
      createdAt: Date.now()
    };
    this.clips.unshift(clip);
    if (this.clips.length > 50) {
      this.clips.length = 50;
    }
    return clip;
  }

  listTextClips(filter?: { viewerId?: string | null; isHost?: boolean }): TextClip[] {
    if (!filter || filter.isHost) return [...this.clips];
    return this.clips.filter((clip) =>
      canViewerSeeTargeted(clip.targetPeerId, clip.senderId, filter)
    );
  }

  removeTextClip(id: string): boolean {
    const idx = this.clips.findIndex((item) => item.id === id);
    if (idx === -1) return false;
    this.clips.splice(idx, 1);
    return true;
  }

  upsertWebPeer(peer: ConnectedWebPeer): void {
    this.webPeers.set(peer.id, peer);
  }

  removeWebPeer(id: string): void {
    this.webPeers.delete(id);
  }

  listWebPeers(): ConnectedWebPeer[] {
    return Array.from(this.webPeers.values()).sort((a, b) => b.joinedAt - a.joinedAt);
  }

  trustPeer(peerId: string): void {
    this.trustedPeers.add(peerId);
  }

  isTrusted(peerId: string): boolean {
    return this.trustedPeers.has(peerId);
  }

  createApproval(req: Omit<ApprovalRequest, 'id' | 'createdAt'>): ApprovalRequest {
    const item: ApprovalRequest = {
      ...req,
      id: crypto.randomUUID(),
      createdAt: Date.now()
    };
    this.pendingApprovals.set(item.id, item);
    return item;
  }

  resolveApproval(id: string): ApprovalRequest | undefined {
    const item = this.pendingApprovals.get(id);
    if (item) this.pendingApprovals.delete(id);
    return item;
  }

  listApprovals(): ApprovalRequest[] {
    return Array.from(this.pendingApprovals.values());
  }

  pruneExpiredApprovals(maxAgeMs = 10 * 60_000, now = Date.now()): number {
    let removed = 0;
    for (const [id, item] of this.pendingApprovals.entries()) {
      if (now - item.createdAt > maxAgeMs) {
        this.pendingApprovals.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  private toPublicFile(record: FileRecord): PublicFileRecord {
    return {
      id: record.id,
      name: record.name,
      size: record.size,
      mimeType: record.mimeType,
      direction: record.direction,
      senderName: record.senderName,
      senderId: record.senderId,
      targetPeerId: record.targetPeerId,
      targetPeerName: record.targetPeerName,
      createdAt: record.createdAt,
      downloadUrl: `/api/files/${record.id}/download`
    };
  }
}
