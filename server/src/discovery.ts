import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import { getLanAddresses } from './config.js';

export interface DiscoveredPeer {
  deviceId: string;
  name: string;
  platform: 'desktop' | 'android' | 'ios' | 'web';
  address: string;
  port: number;
  url: string;
  lastSeen: number;
}

interface BeaconPayload {
  protocol: 'tactiledrop/1';
  deviceId: string;
  name: string;
  platform: 'desktop' | 'android' | 'ios' | 'web';
  port: number;
}

const PEER_TTL_MS = 10_000;
const BEACON_INTERVAL_MS = 2_500;

export class DiscoveryService extends EventEmitter {
  private socket: dgram.Socket | null = null;
  private beaconTimer: NodeJS.Timeout | null = null;
  private sweepTimer: NodeJS.Timeout | null = null;
  private readonly peers = new Map<string, DiscoveredPeer>();
  private active = false;

  constructor(
    private readonly deviceId: string,
    private readonly deviceName: string,
    private readonly httpPort: number,
    private readonly discoveryPort: number,
    private readonly multicastGroup: string
  ) {
    super();
  }

  start(): void {
    if (this.active) return;
    this.active = true;

    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.socket = socket;

    socket.on('error', (err) => {
      // Keep running even if OS firewall blocks multicast
      this.emit('warning', `Discovery radar fallback (${err.message})`);
    });

    socket.on('message', (msg, rinfo) => {
      this.handleBeacon(msg, rinfo.address);
    });

    socket.bind(this.discoveryPort, () => {
      try {
        socket.setBroadcast(true);
        socket.setMulticastTTL(1);
        for (const lan of getLanAddresses(this.httpPort)) {
          try {
            socket.addMembership(this.multicastGroup, lan.address);
          } catch {
            // Some virtual interfaces reject multicast membership
          }
        }
      } catch {
        // Best-effort multicast setup
      }
      this.sendBeacon();
    });

    this.beaconTimer = setInterval(() => this.sendBeacon(), BEACON_INTERVAL_MS);
    this.sweepTimer = setInterval(() => this.pruneExpired(), 3_000);
  }

  stop(): void {
    this.active = false;
    if (this.beaconTimer) clearInterval(this.beaconTimer);
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.beaconTimer = null;
    this.sweepTimer = null;
    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        // Ignore close errors
      }
      this.socket = null;
    }
    this.peers.clear();
  }

  listPeers(): DiscoveredPeer[] {
    return Array.from(this.peers.values()).sort((a, b) => a.name.localeCompare(b.name));
  }

  private sendBeacon(): void {
    if (!this.socket || !this.active) return;
    const payload: BeaconPayload = {
      protocol: 'tactiledrop/1',
      deviceId: this.deviceId,
      name: this.deviceName,
      platform: 'desktop',
      port: this.httpPort
    };
    const buffer = Buffer.from(JSON.stringify(payload), 'utf8');
    try {
      this.socket.send(buffer, 0, buffer.length, this.discoveryPort, this.multicastGroup);
    } catch {
      // Ignore transient network send errors
    }
  }

  private handleBeacon(msg: Buffer, remoteAddress: string): void {
    if (msg.byteLength > 2048) return;
    let data: unknown;
    try {
      data = JSON.parse(msg.toString('utf8'));
    } catch {
      return;
    }

    if (!data || typeof data !== 'object') return;
    const candidate = data as Partial<BeaconPayload>;
    if (
      candidate.protocol !== 'tactiledrop/1' ||
      typeof candidate.deviceId !== 'string' ||
      typeof candidate.name !== 'string' ||
      typeof candidate.port !== 'number'
    ) {
      return;
    }

    if (candidate.deviceId === this.deviceId) return;
    if (candidate.port < 1 || candidate.port > 65535) return;

    const platform =
      candidate.platform === 'android' ||
      candidate.platform === 'ios' ||
      candidate.platform === 'web' ||
      candidate.platform === 'desktop'
        ? candidate.platform
        : 'desktop';

    const cleanName = candidate.name.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 64) || 'Peer Device';
    const isNew = !this.peers.has(candidate.deviceId);
    this.peers.set(candidate.deviceId, {
      deviceId: candidate.deviceId,
      name: cleanName,
      platform,
      address: remoteAddress,
      port: candidate.port,
      url: `http://${remoteAddress}:${candidate.port}`,
      lastSeen: Date.now()
    });

    if (isNew) {
      this.emit('change', this.listPeers());
    }
  }

  private pruneExpired(): void {
    const cutoff = Date.now() - PEER_TTL_MS;
    let changed = false;
    for (const [id, peer] of this.peers.entries()) {
      if (peer.lastSeen < cutoff) {
        this.peers.delete(id);
        changed = true;
      }
    }
    if (changed) {
      this.emit('change', this.listPeers());
    }
  }
}
