/**
 * Minimal zero-dependency MQTT 3.1.1 over WebSocket (wss://) client
 * used solely for Online Mode room presence, WebRTC signaling, and encrypted/room-scoped relay.
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function encodeUtf8String(str: string): Uint8Array {
  const bytes = textEncoder.encode(str);
  const out = new Uint8Array(2 + bytes.length);
  out[0] = (bytes.length >> 8) & 0xff;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

function encodeRemainingLength(length: number): Uint8Array {
  const bytes: number[] = [];
  let x = length;
  do {
    let encodedByte = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) encodedByte |= 128;
    bytes.push(encodedByte);
  } while (x > 0);
  return new Uint8Array(bytes);
}

function buildPacket(fixedHeaderByte: number, bodyChunks: Uint8Array[]): Uint8Array {
  let bodyLength = 0;
  for (const chunk of bodyChunks) bodyLength += chunk.length;
  const remLenBytes = encodeRemainingLength(bodyLength);
  const packet = new Uint8Array(1 + remLenBytes.length + bodyLength);
  packet[0] = fixedHeaderByte;
  packet.set(remLenBytes, 1);
  let offset = 1 + remLenBytes.length;
  for (const chunk of bodyChunks) {
    packet.set(chunk, offset);
    offset += chunk.length;
  }
  return packet;
}

export interface MqttClientCallbacks {
  onStatusChange?: (status: 'connecting' | 'connected' | 'disconnected') => void;
  onMessage: (topic: string, payload: string) => void;
  onError?: (reason: string) => void;
}

export class MqttSignalClient {
  private ws: WebSocket | null = null;
  private active = false;
  private connected = false;
  private packetId = 1;
  private pingTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private rxBuffer: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  private subscribedTopics = new Set<string>();

  constructor(
    private readonly brokerUrl: string,
    private readonly clientId: string,
    private readonly callbacks: MqttClientCallbacks
  ) {}

  connect(): void {
    this.active = true;
    this.openSocket();
  }

  subscribe(topic: string): void {
    this.subscribedTopics.add(topic);
    if (this.connected && this.ws?.readyState === WebSocket.OPEN) {
      this.sendSubscribe(topic);
    }
  }

  publish(topic: string, payload: string): boolean {
    if (!this.connected || this.ws?.readyState !== WebSocket.OPEN) {
      return false;
    }
    const topicBytes = encodeUtf8String(topic);
    const payloadBytes = textEncoder.encode(payload);
    this.ws.send(buildPacket(0x30, [topicBytes, payloadBytes]));
    return true;
  }

  disconnect(): void {
    this.active = false;
    this.connected = false;
    this.clearTimers();
    if (this.ws) {
      try {
        if (this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(new Uint8Array([0xe0, 0x00]));
        }
        this.ws.close();
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
    this.callbacks.onStatusChange?.('disconnected');
  }

  private openSocket(): void {
    if (!this.active) return;
    this.clearTimers();
    this.rxBuffer = new Uint8Array(0);
    this.connected = false;
    this.callbacks.onStatusChange?.('connecting');

    try {
      const ws = new WebSocket(this.brokerUrl, 'mqtt');
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      ws.onopen = () => {
        if (!this.active || this.ws !== ws) return;
        const variableHeader = new Uint8Array([
          0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, // "MQTT"
          0x04, // Level 4 (MQTT 3.1.1)
          0x02, // Clean session
          0x00, 0x19 // Keep alive 25s
        ]);
        const clientIdBytes = encodeUtf8String(this.clientId);
        ws.send(buildPacket(0x10, [variableHeader, clientIdBytes]));
      };

      ws.onmessage = (event) => {
        if (!this.active || this.ws !== ws) return;
        if (!(event.data instanceof ArrayBuffer)) return;
        this.appendBuffer(new Uint8Array(event.data));
        this.drainPackets();
      };

      ws.onerror = () => {
        this.callbacks.onError?.('Koneksi ke server signaling online gagal.');
      };

      ws.onclose = () => {
        const wasCurrent = this.ws === ws;
        if (wasCurrent) {
          this.ws = null;
          this.connected = false;
          this.clearTimers();
          this.callbacks.onStatusChange?.('disconnected');
          if (this.active) {
            this.reconnectTimer = window.setTimeout(() => this.openSocket(), 2500);
          }
        }
      };
    } catch {
      this.callbacks.onStatusChange?.('disconnected');
      if (this.active) {
        this.reconnectTimer = window.setTimeout(() => this.openSocket(), 3000);
      }
    }
  }

  private sendSubscribe(topic: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const pid = this.packetId;
    this.packetId = this.packetId >= 65535 ? 1 : this.packetId + 1;
    const pidBytes = new Uint8Array([(pid >> 8) & 0xff, pid & 0xff]);
    const topicBytes = encodeUtf8String(topic);
    const qosByte = new Uint8Array([0x00]);
    this.ws.send(buildPacket(0x82, [pidBytes, topicBytes, qosByte]));
  }

  private appendBuffer(incoming: Uint8Array): void {
    if (this.rxBuffer.length === 0) {
      this.rxBuffer = incoming;
      return;
    }
    const merged = new Uint8Array(this.rxBuffer.length + incoming.length);
    merged.set(this.rxBuffer, 0);
    merged.set(incoming, this.rxBuffer.length);
    this.rxBuffer = merged;
  }

  private drainPackets(): void {
    while (this.rxBuffer.length >= 2) {
      const firstByte = this.rxBuffer[0];
      let multiplier = 1;
      let remainingLength = 0;
      let lenBytes = 0;
      let completeHeader = false;

      for (let i = 1; i < this.rxBuffer.length && i <= 4; i++) {
        const encodedByte = this.rxBuffer[i];
        remainingLength += (encodedByte & 127) * multiplier;
        lenBytes++;
        if ((encodedByte & 128) === 0) {
          completeHeader = true;
          break;
        }
        multiplier *= 128;
      }

      if (!completeHeader) return;
      const totalLen = 1 + lenBytes + remainingLength;
      if (this.rxBuffer.length < totalLen) return;

      const body = this.rxBuffer.slice(1 + lenBytes, totalLen);
      this.rxBuffer = this.rxBuffer.slice(totalLen);
      this.handlePacket(firstByte, body);
    }
  }

  private handlePacket(firstByte: number, body: Uint8Array): void {
    const packetType = firstByte >> 4;
    if (packetType === 2) {
      // CONNACK
      if (body.length >= 2 && body[1] === 0) {
        this.connected = true;
        this.callbacks.onStatusChange?.('connected');
        for (const topic of this.subscribedTopics) {
          this.sendSubscribe(topic);
        }
        this.pingTimer = window.setInterval(() => {
          if (this.ws?.readyState === WebSocket.OPEN) {
            this.ws.send(new Uint8Array([0xc0, 0x00]));
          }
        }, 18_000);
      } else {
        this.callbacks.onError?.('Broker signaling menolak koneksi.');
      }
      return;
    }

    if (packetType === 3) {
      // PUBLISH
      if (body.length < 2) return;
      const qos = (firstByte >> 1) & 0x03;
      const topicLen = (body[0] << 8) | body[1];
      let offset = 2 + topicLen;
      if (offset > body.length) return;
      const topic = textDecoder.decode(body.slice(2, offset));
      if (qos > 0) offset += 2; // Skip packet identifier if QoS > 0
      if (offset > body.length) return;
      const payload = textDecoder.decode(body.slice(offset));
      this.callbacks.onMessage(topic, payload);
    }
  }

  private clearTimers(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
