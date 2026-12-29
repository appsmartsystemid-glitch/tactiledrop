export interface LanAddress {
  address: string;
  interfaceName: string;
  url: string;
  joinUrl: string;
}

export interface RadarPeer {
  deviceId: string;
  name: string;
  platform: 'desktop' | 'android' | 'ios' | 'web';
  address: string;
  port: number;
  url: string;
  lastSeen?: number;
}

export interface WebPeer {
  id: string;
  name: string;
  platform: 'android' | 'ios' | 'desktop' | 'web';
  ip: string;
  joinedAt: number;
}

export interface SharedFileItem {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  direction: 'incoming' | 'outgoing' | 'relay';
  senderName: string;
  senderId: string;
  targetPeerId?: string;
  targetPeerName?: string;
  createdAt: number;
  downloadUrl: string;
}

export interface TextClipItem {
  id: string;
  text: string;
  links: string[];
  senderName: string;
  senderId: string;
  targetPeerId?: string;
  createdAt: number;
}

export interface FolderPreset {
  label: string;
  path: string;
}

export interface IncomingApprovalRequest {
  id: string;
  senderId: string;
  senderName: string;
  senderIp: string;
  kind: 'pair' | 'files';
  fileSummary?: {
    count: number;
    totalBytes: number;
    names: string[];
  };
  createdAt: number;
}

export interface ServerInfoResponse {
  protocol: string;
  deviceId: string;
  deviceName: string;
  port: number;
  isHost: boolean;
  requirePin: boolean;
  authorized?: boolean;
  supportsWebSocket?: boolean;
  askBeforeReceive?: boolean;
  pairingPin?: string;
  hostToken?: string;
  lanAddresses: LanAddress[];
  primaryJoinUrl: string;
  maxFileSizeMb: number;
  downloadDir?: string;
  folderPresets?: FolderPreset[];
  pendingApprovals?: IncomingApprovalRequest[];
  radarPeers: RadarPeer[];
  webPeers: WebPeer[];
  files: SharedFileItem[];
  textClips: TextClipItem[];
}

export interface UploadProgressEvent {
  loaded: number;
  total: number;
  percent: number;
  speedBps: number;
}

export function buildHeaders(token: string | null, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export async function fetchWithTimeout(
  input: string,
  init: RequestInit = {},
  timeoutMs = 6000
): Promise<Response> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Koneksi ke perangkat tujuan habis waktu (timeout). Pastikan satu Wi-Fi/Hotspot.');
    }
    throw err;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

export async function fetchServerInfo(
  baseUrl: string,
  token: string | null,
  peerMeta?: { clientId: string; name: string; platform: string }
): Promise<ServerInfoResponse> {
  const qs = peerMeta
    ? `?${new URLSearchParams({
        clientId: peerMeta.clientId,
        name: peerMeta.name,
        platform: peerMeta.platform
      }).toString()}`
    : '';
  const res = await fetchWithTimeout(`${baseUrl}/api/info${qs}`, {
    headers: buildHeaders(token)
  });
  if (!res.ok) {
    throw new Error(`Gagal terhubung ke server (${res.status})`);
  }
  return res.json();
}

export async function verifyPairingPin(
  baseUrl: string,
  pin: string,
  deviceName: string,
  platform: string
): Promise<{ authorized: boolean; clientId: string; token: string }> {
  const res = await fetchWithTimeout(`${baseUrl}/api/pair/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin, deviceName, platform })
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'PIN pairing salah.');
  }
  return data;
}

export async function updateHostSettings(
  baseUrl: string,
  patch: {
    requirePin?: boolean;
    askBeforeReceive?: boolean;
    deviceName?: string;
    downloadDir?: string;
  },
  hostToken?: string | null
): Promise<{
  requirePin: boolean;
  askBeforeReceive?: boolean;
  deviceName: string;
  downloadDir?: string;
}> {
  const res = await fetch(`${baseUrl}/api/settings`, {
    method: 'PATCH',
    headers: buildHeaders(hostToken ?? null, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(patch)
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Gagal memperbarui pengaturan.');
  }
  return data;
}

export async function requestTransferApproval(params: {
  baseUrl: string;
  token: string | null;
  senderName: string;
  senderId: string;
  targetPeerId?: string;
  files: File[];
}): Promise<{ approvalRequired: boolean; accepted?: boolean; approvalId: string }> {
  const res = await fetch(`${params.baseUrl}/api/transfer/request`, {
    method: 'POST',
    headers: buildHeaders(params.token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      senderName: params.senderName,
      senderId: params.senderId,
      targetPeerId: params.targetPeerId,
      files: params.files.map((f) => ({ name: f.name, size: f.size }))
    })
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Gagal meminta persetujuan pengiriman.');
  }
  return data;
}

export async function pollTransferApproval(
  baseUrl: string,
  token: string | null,
  approvalId: string
): Promise<{ id: string; status: 'pending' | 'accepted' | 'declined' }> {
  const res = await fetch(`${baseUrl}/api/transfer/approval/${approvalId}`, {
    headers: buildHeaders(token)
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Gagal memeriksa status persetujuan.');
  }
  return data;
}

export async function acceptTransferApproval(
  baseUrl: string,
  approvalId: string,
  downloadDir?: string,
  hostToken?: string | null
): Promise<{ accepted: boolean; downloadDir: string }> {
  const res = await fetch(`${baseUrl}/api/transfer/approval/${approvalId}/accept`, {
    method: 'POST',
    headers: buildHeaders(hostToken ?? null, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(downloadDir ? { downloadDir } : {})
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Gagal menerima transfer.');
  }
  return data;
}

export async function declineTransferApproval(
  baseUrl: string,
  approvalId: string,
  hostToken?: string | null
): Promise<void> {
  const res = await fetch(`${baseUrl}/api/transfer/approval/${approvalId}/decline`, {
    method: 'POST',
    headers: buildHeaders(hostToken ?? null)
  });
  if (!res.ok) {
    throw new Error('Gagal menolak transfer.');
  }
}

export interface BrowseDirsResponse {
  currentPath: string;
  parentPath: string | null;
  drives: string[];
  folders: Array<{ name: string; path: string }>;
}

export async function browseHostDirs(
  baseUrl: string,
  dirPath?: string,
  hostToken?: string | null
): Promise<BrowseDirsResponse> {
  const qs = dirPath ? `?path=${encodeURIComponent(dirPath)}` : '';
  const res = await fetch(`${baseUrl}/api/host/browse-dirs${qs}`, {
    headers: buildHeaders(hostToken ?? null)
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Gagal membaca daftar folder.');
  }
  return data;
}

export async function createHostFolder(
  baseUrl: string,
  parentDir: string,
  folderName: string,
  hostToken?: string | null
): Promise<{ createdPath: string }> {
  const res = await fetch(`${baseUrl}/api/host/create-folder`, {
    method: 'POST',
    headers: buildHeaders(hostToken ?? null, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ parentDir, folderName })
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Gagal membuat folder baru.');
  }
  return data;
}

export async function pickHostFolder(
  baseUrl: string,
  hostToken?: string | null
): Promise<{ cancelled: boolean; downloadDir: string }> {
  const res = await fetch(`${baseUrl}/api/host/pick-folder`, {
    method: 'POST',
    headers: buildHeaders(hostToken ?? null)
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Gagal memilih folder.');
  }
  return data;
}

export async function openHostFolder(
  baseUrl: string,
  hostToken?: string | null
): Promise<void> {
  const res = await fetch(`${baseUrl}/api/host/open-folder`, {
    method: 'POST',
    headers: buildHeaders(hostToken ?? null)
  });
  if (!res.ok) {
    throw new Error('Gagal membuka folder.');
  }
}

export async function saveHostLocalFile(
  baseUrl: string,
  hostToken: string,
  blob: Blob,
  fileName: string,
  downloadDir?: string
): Promise<{ saved: Array<{ name: string; fullPath: string }>; downloadDir: string }> {
  const qs = downloadDir ? `?downloadDir=${encodeURIComponent(downloadDir)}` : '';
  const form = new FormData();
  form.append('file', blob, fileName);
  const res = await fetch(`${baseUrl}/api/host/save-local${qs}`, {
    method: 'POST',
    headers: buildHeaders(hostToken),
    body: form
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Gagal menyimpan file ke folder Desktop.');
  }
  return data;
}

export async function shutdownHostServer(baseUrl: string, hostToken: string): Promise<void> {
  const res = await fetch(`${baseUrl}/api/host/shutdown`, {
    method: 'POST',
    headers: buildHeaders(hostToken)
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Gagal mematikan server.');
  }
}

export function uploadFilesWithProgress(params: {
  baseUrl: string;
  token: string | null;
  files: File[];
  senderName: string;
  senderId: string;
  targetPeerId?: string;
  targetPeerName?: string;
  approvalId?: string;
  onProgress: (ev: UploadProgressEvent) => void;
}): Promise<{ uploaded: SharedFileItem[] }> {
  return new Promise((resolve, reject) => {
    const query = new URLSearchParams({
      senderName: params.senderName,
      senderId: params.senderId
    });
    if (params.targetPeerId) query.set('targetPeerId', params.targetPeerId);
    if (params.targetPeerName) query.set('targetPeerName', params.targetPeerName);
    if (params.approvalId) query.set('approvalId', params.approvalId);

    const form = new FormData();
    for (const file of params.files) {
      form.append('file', file, file.name);
    }

    const xhr = new XMLHttpRequest();
    const startedAt = Date.now();
    xhr.open('POST', `${params.baseUrl}/api/upload?${query.toString()}`);
    if (params.token) {
      xhr.setRequestHeader('Authorization', `Bearer ${params.token}`);
    }

    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return;
      const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
      params.onProgress({
        loaded: e.loaded,
        total: e.total,
        percent: Math.min(100, Math.round((e.loaded / e.total) * 100)),
        speedBps: Math.round(e.loaded / elapsedSec)
      });
    };

    xhr.onload = () => {
      try {
        const parsed = JSON.parse(xhr.responseText || '{}');
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(parsed);
        } else {
          reject(new Error(parsed.error || `Gagal upload (${xhr.status})`));
        }
      } catch {
        reject(new Error(`Respon upload tidak valid (${xhr.status})`));
      }
    };

    xhr.onerror = () => reject(new Error('Koneksi terputus saat mengirim file.'));
    xhr.send(form);
  });
}

export async function sendTextClip(params: {
  baseUrl: string;
  token: string | null;
  text: string;
  senderName: string;
  senderId: string;
  targetPeerId?: string;
}): Promise<{ clip: TextClipItem }> {
  const res = await fetch(`${params.baseUrl}/api/text`, {
    method: 'POST',
    headers: buildHeaders(params.token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      text: params.text,
      senderName: params.senderName,
      senderId: params.senderId,
      targetPeerId: params.targetPeerId
    })
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Gagal mengirim teks.');
  }
  return data;
}

export async function pushToNativePeer(params: {
  baseUrl: string;
  peerUrl: string;
  fileId?: string;
  text?: string;
  senderName: string;
  hostToken?: string | null;
}): Promise<void> {
  const res = await fetch(`${params.baseUrl}/api/send-to-peer`, {
    method: 'POST',
    headers: buildHeaders(params.hostToken ?? null, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      peerUrl: params.peerUrl,
      fileId: params.fileId,
      text: params.text,
      senderName: params.senderName
    })
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Gagal mendorong ke peer tujuan.');
  }
}

export async function deleteTransferItem(
  baseUrl: string,
  token: string | null,
  kind: 'file' | 'text',
  id: string
): Promise<void> {
  const endpoint = kind === 'file' ? `/api/transfers/${id}` : `/api/text/${id}`;
  const res = await fetch(`${baseUrl}${endpoint}`, {
    method: 'DELETE',
    headers: buildHeaders(token)
  });
  if (!res.ok) {
    throw new Error('Gagal menghapus item.');
  }
}
