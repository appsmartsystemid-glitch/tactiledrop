import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FileUp,
  Globe,
  Laptop,
  Lock,
  MessageSquareText,
  Moon,
  Power,
  QrCode,
  ScanLine,
  Send,
  ShieldCheck,
  Sun,
  Wifi,
  X
} from 'lucide-react';
import {
  acceptTransferApproval,
  declineTransferApproval,
  deleteTransferItem,
  fetchServerInfo,
  openHostFolder,
  pickHostFolder,
  pollTransferApproval,
  pushToNativePeer,
  requestTransferApproval,
  saveHostLocalFile,
  sendTextClip,
  shutdownHostServer,
  updateHostSettings,
  uploadFilesWithProgress,
  verifyPairingPin,
  type IncomingApprovalRequest,
  type ServerInfoResponse,
  type SharedFileItem,
  type TextClipItem,
  type UploadProgressEvent
} from './lib/api';
import {
  detectClientPlatform,
  formatBytes,
  getDefaultDeviceLabel,
  normalizeLanIp,
  normalizeRoomCode,
  resolveVisibleOfflinePeers,
  type ParsedJoinQrPayload
} from './lib/format';
import {
  clearPersistedHubUrl,
  clearSessionToken,
  clearTokenForHub,
  loadTokenForHub,
  persistHubUrl,
  persistSessionToken,
  persistTokenForHub,
  resolveOfflineQrPairing
} from './lib/pairing';
import {
  generateOnlineRoomCode,
  OnlineRoomSession,
  type OnlinePeer
} from './lib/onlineBridge';
import {
  consumePendingNativeOnlineRoom,
  consumePendingNativeShare,
  discardNativeSharedFiles,
  getNativeStatus,
  isCapacitorNative,
  listenNativeIncomingShares,
  listenNativeOnlineRoomLinks,
  resolveNativeSharedFilesToWebFiles,
  scanNativePeers,
  startNativeHost,
  stopNativeHost,
  type IncomingSharePayload
} from './lib/nativeBridge';
import { FolderBrowserDialog } from './components/FolderBrowserDialog';
import { OnlinePanel } from './components/OnlinePanel';
import { PairingDock } from './components/PairingDock';
import { QrScannerDialog } from './components/QrScannerDialog';
import { RadarPanel, type SelectedTarget } from './components/RadarPanel';
import { TimestampCameraDialog } from './components/TimestampCameraDialog';
import { TransferStage } from './components/TransferStage';
import { WaClipboardCard } from './components/WaClipboardCard';

function getStoredColorScheme(): 'light dark' | 'light' | 'dark' {
  try {
    const val = localStorage.getItem('tactiledrop-color-scheme');
    if (val === 'light' || val === 'dark') return val;
  } catch {
    // Ignore storage errors
  }
  return 'light dark';
}

export function App() {
  const [baseUrl, setBaseUrl] = useState<string>(() => {
    if (isCapacitorNative()) {
      const savedHub = localStorage.getItem('tactiledrop-hub-url') || '';
      if (savedHub.includes('127.0.0.1') || savedHub.includes('localhost')) {
        return '';
      }
      return savedHub;
    }
    return window.location.origin;
  });

  const [token, setToken] = useState<string | null>(() => {
    try {
      if (isCapacitorNative()) {
        const savedHub = localStorage.getItem('tactiledrop-hub-url') || '';
        if (!savedHub || savedHub.includes('127.0.0.1') || savedHub.includes('localhost')) {
          return null;
        }
        return loadTokenForHub(savedHub);
      }
      return sessionStorage.getItem('tactiledrop-token');
    } catch {
      return null;
    }
  });

  const [myName, setMyName] = useState<string>(() => {
    try {
      return localStorage.getItem('tactiledrop-device-name') || getDefaultDeviceLabel();
    } catch {
      return getDefaultDeviceLabel();
    }
  });

  const [clientId] = useState<string>(() => {
    try {
      const existing = sessionStorage.getItem('tactiledrop-client-id');
      if (existing) return existing;
      const fresh = crypto.randomUUID?.() ?? `peer-${Date.now()}`;
      sessionStorage.setItem('tactiledrop-client-id', fresh);
      return fresh;
    } catch {
      return `peer-${Date.now()}`;
    }
  });

  const [serverInfo, setServerInfo] = useState<ServerInfoResponse | null>(null);
  const [files, setFiles] = useState<SharedFileItem[]>([]);
  const [clips, setClips] = useState<TextClipItem[]>([]);
  const [wsConnected, setWsConnected] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [waitingApproval, setWaitingApproval] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgressEvent | null>(null);
  const [sendingText, setSendingText] = useState(false);
  const [toasts, setToasts] = useState<Array<{ id: string; text: string }>>([]);
  const [colorScheme, setColorScheme] = useState<'light dark' | 'light' | 'dark'>(
    getStoredColorScheme
  );

  // Transfer mode: offline (Wi-Fi/LAN) vs online (Internet anywhere)
  const [transferMode, setTransferMode] = useState<'offline' | 'online'>(() => {
    try {
      const urlRoom = new URLSearchParams(window.location.search).get('online');
      if (urlRoom && /^[A-Z0-9-]{4,12}$/i.test(urlRoom.trim())) return 'online';
      const savedMode =
        sessionStorage.getItem('tactiledrop-mode') || localStorage.getItem('tactiledrop-mode');
      return savedMode === 'online' ? 'online' : 'offline';
    } catch {
      return 'offline';
    }
  });
  const [onlineRoomCode, setOnlineRoomCode] = useState<string>(() => {
    try {
      const urlRoom = new URLSearchParams(window.location.search).get('online');
      if (urlRoom && /^[A-Z0-9-]{4,12}$/i.test(urlRoom.trim())) {
        const clean = normalizeRoomCode(urlRoom);
        sessionStorage.setItem('tactiledrop-online-room', clean);
        localStorage.setItem('tactiledrop-online-room', clean);
        return clean;
      }
      const saved =
        sessionStorage.getItem('tactiledrop-online-room') ||
        localStorage.getItem('tactiledrop-online-room');
      if (saved && /^[A-Z0-9-]{4,12}$/i.test(saved)) return saved;
      const fresh = generateOnlineRoomCode();
      sessionStorage.setItem('tactiledrop-online-room', fresh);
      localStorage.setItem('tactiledrop-online-room', fresh);
      return fresh;
    } catch {
      return generateOnlineRoomCode();
    }
  });
  const [onlineStatus, setOnlineStatus] = useState<'connecting' | 'connected' | 'disconnected'>(
    'disconnected'
  );
  const [onlinePeers, setOnlinePeers] = useState<OnlinePeer[]>([]);
  const [onlineSelectedPeerId, setOnlineSelectedPeerId] = useState<string | null>(null);
  const [onlineFiles, setOnlineFiles] = useState<SharedFileItem[]>([]);
  const [onlineClips, setOnlineClips] = useState<TextClipItem[]>([]);

  // Unified tab state: workspaceTab controls right panel (Files | WA Text), mobileTab also supports 'connect'
  const [workspaceTab, setWorkspaceTab] = useState<'files' | 'text'>('files');
  const [mobileTab, setMobileTab] = useState<'files' | 'text' | 'connect'>('files');

  const [nativeRunning, setNativeRunning] = useState(false);
  const [nativeLocalIp, setNativeLocalIp] = useState<string | null>(null);
  const [folderDraft, setFolderDraft] = useState('');
  const [folderError, setFolderError] = useState('');
  const [approvalQueue, setApprovalQueue] = useState<IncomingApprovalRequest[]>([]);
  const [approvalDir, setApprovalDir] = useState('');
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [browserPurpose, setBrowserPurpose] = useState<'host' | 'approval'>('host');
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');
  const [shuttingDown, setShuttingDown] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const previewTimestampCamera = useMemo(() => {
    try {
      return new URLSearchParams(window.location.search).get('preview') === 'timestamp';
    } catch {
      return false;
    }
  }, []);
  const [timestampCameraOpen, setTimestampCameraOpen] = useState(() => previewTimestampCamera);
  const [pendingShare, setPendingShare] = useState<IncomingSharePayload | null>(null);
  const [sendingPendingShare, setSendingPendingShare] = useState(false);
  const [injectedWaDraft, setInjectedWaDraft] = useState<{ key: number; text: string } | null>(null);
  const [lanNoticeDismissed, setLanNoticeDismissed] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem('tactiledrop-lan-notice-dismissed') === '1';
    } catch {
      return false;
    }
  });
  const [hubUrlInput, setHubUrlInput] = useState(baseUrl || 'http://192.168.1.10:4747');
  const [wsReconnectTick, setWsReconnectTick] = useState(0);
  const [hubRefreshTick, setHubRefreshTick] = useState(0);
  const [selectedTarget, setSelectedTarget] = useState<SelectedTarget>({
    kind: 'hub',
    id: 'hub',
    name: 'Semua Perangkat'
  });

  const pinDialogRef = useRef<HTMLDialogElement>(null);
  const connectDialogRef = useRef<HTMLDialogElement>(null);
  const folderDialogRef = useRef<HTMLDialogElement>(null);
  const approvalDialogRef = useRef<HTMLDialogElement>(null);
  const instantBrowserRef = useRef<HTMLDialogElement>(null);
  const approvalWaitersRef = useRef<Map<string, (accepted: boolean) => void>>(new Map());
  const wsRef = useRef<WebSocket | null>(null);
  const onlineSessionRef = useRef<OnlineRoomSession | null>(null);
  const onlinePendingBlobsRef = useRef<Map<string, SharedFileItem>>(new Map());
  const serverInfoRef = useRef<ServerInfoResponse | null>(null);
  serverInfoRef.current = serverInfo;
  const explicitRemoteConnectRef = useRef(false);
  const activeBaseUrlRef = useRef(baseUrl);
  activeBaseUrlRef.current = baseUrl;
  const scannerOpenRef = useRef(scannerOpen);
  scannerOpenRef.current = scannerOpen;
  const transferModeRef = useRef(transferMode);
  transferModeRef.current = transferMode;
  const qrPairingRef = useRef(false);
  const tokenRef = useRef<string | null>(token);
  tokenRef.current = token;
  const autoPinVerifyingRef = useRef<string | null>(null);
  const autoFallbackDoneRef = useRef(false);
  const manualNativeStopRef = useRef(false);
  const myNameRef = useRef(myName);
  myNameRef.current = myName;
  const initialSyncDoneRef = useRef(false);
  const seenFileIdsRef = useRef<Set<string>>(new Set());
  const seenClipIdsRef = useRef<Set<string>>(new Set());
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const isNative = useMemo(() => isCapacitorNative(), []);

  const notify = useCallback((text: string) => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((prev) => [...prev.slice(-2), { id, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3200);
  }, []);

  useEffect(() => {
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.setAttribute('content', colorScheme);
    try {
      if (colorScheme === 'light dark') {
        localStorage.removeItem('tactiledrop-color-scheme');
      } else {
        localStorage.setItem('tactiledrop-color-scheme', colorScheme);
      }
    } catch {
      // Ignore storage error
    }
  }, [colorScheme]);

  const startLocalApkReceiver = useCallback(
    async (silent = false) => {
      manualNativeStopRef.current = false;
      const status = await startNativeHost(myNameRef.current);
      if (status?.running) {
        setNativeRunning(true);
        if (status.localIp) setNativeLocalIp(status.localIp);
        const localHub = `http://127.0.0.1:${status.port}`;
        activeBaseUrlRef.current = localHub;
        tokenRef.current = null;
        setBaseUrl(localHub);
        setHubUrlInput(localHub);
        setToken(null);
        setSelectedTarget({ kind: 'hub', id: 'hub', name: 'Semua Perangkat' });
        if (!silent) {
          notify(`Receiver HP aktif di ${status.localIp}:${status.port}`);
        }
        return true;
      }
      return false;
    },
    [notify]
  );

  const loadHub = useCallback(async (overrideToken?: string | null) => {
    const requestedBaseUrl = baseUrl;
    if (!requestedBaseUrl) {
      return;
    }
    const activeToken = overrideToken !== undefined ? overrideToken : tokenRef.current;

    try {
      const info = await fetchServerInfo(requestedBaseUrl, activeToken, {
        clientId,
        name: myNameRef.current,
        platform: detectClientPlatform()
      });
      if (activeBaseUrlRef.current !== requestedBaseUrl) return;
      if (info.hostToken && !activeToken) {
        tokenRef.current = info.hostToken;
        setToken(info.hostToken);
        persistSessionToken(info.hostToken);
      }

      if (initialSyncDoneRef.current && info.supportsWebSocket === false) {
        const newIncomingFiles = info.files.filter(
          (f) => f.senderId !== clientId && !seenFileIdsRef.current.has(f.id)
        );
        if (newIncomingFiles.length > 0) {
          notify(
            `${newIncomingFiles[0].senderName} mengirim ${newIncomingFiles.length} file (${formatBytes(
              newIncomingFiles.reduce((acc, f) => acc + f.size, 0)
            )})`
          );
        }
        const newIncomingClips = info.textClips.filter(
          (c) => c.senderId !== clientId && !seenClipIdsRef.current.has(c.id)
        );
        if (newIncomingClips.length > 0) {
          notify(`Teks WA baru dari ${newIncomingClips[0].senderName}`);
        }
      }
      seenFileIdsRef.current = new Set(info.files.map((f) => f.id));
      seenClipIdsRef.current = new Set(info.textClips.map((c) => c.id));
      initialSyncDoneRef.current = true;

      setServerInfo(info);
      setFiles(info.files);
      setClips(info.textClips);

      if (info.isHost) {
        if (!isNative) setMyName(info.deviceName);
        if (info.downloadDir) {
          setApprovalDir((prev) => prev || info.downloadDir || '');
        }
        if (info.pendingApprovals && info.pendingApprovals.length > 0) {
          setApprovalQueue(info.pendingApprovals);
        }
      } else {
        setSelectedTarget((prev) =>
          prev.kind === 'hub' ? { kind: 'hub', id: 'hub', name: info.deviceName } : prev
        );
      }

      const needsAuth = !info.isHost && info.requirePin && (info.authorized === false || !activeToken);
      if (needsAuth) {
        if (activeToken) {
          tokenRef.current = null;
          setToken(null);
          clearTokenForHub(requestedBaseUrl);
        }
        if (transferModeRef.current !== 'offline' || qrPairingRef.current) {
          return;
        }
        const urlPin = new URLSearchParams(window.location.search).get('pin');
        if (urlPin) {
          if (autoPinVerifyingRef.current === urlPin) {
            return;
          }
          autoPinVerifyingRef.current = urlPin;
          try {
            const verified = await verifyPairingPin(
              requestedBaseUrl,
              urlPin,
              myNameRef.current,
              detectClientPlatform()
            );
            tokenRef.current = verified.token;
            setToken(verified.token);
            persistTokenForHub(requestedBaseUrl, verified.token);
            window.history.replaceState({}, '', window.location.pathname);
            notify('Terhubung otomatis lewat QR Code!');
            return;
          } catch {
            // Fall back to manual PIN dialog
          } finally {
            if (autoPinVerifyingRef.current === urlPin) {
              autoPinVerifyingRef.current = null;
            }
          }
        }
        if (!scannerOpenRef.current && pinDialogRef.current && !pinDialogRef.current.open) {
          pinDialogRef.current.showModal();
        }
      }
    } catch (err) {
      if (isNative) {
        if (
          !explicitRemoteConnectRef.current &&
          !requestedBaseUrl.includes('127.0.0.1') &&
          !autoFallbackDoneRef.current &&
          !manualNativeStopRef.current
        ) {
          autoFallbackDoneRef.current = true;
          clearPersistedHubUrl();
          tokenRef.current = null;
          setToken(null);
          void startLocalApkReceiver(true);
          return;
        }
        if (explicitRemoteConnectRef.current) {
          explicitRemoteConnectRef.current = false;
          notify(`Gagal terhubung ke ${baseUrl}. Pastikan satu Wi-Fi/Hotspot atau gunakan Mode Online.`);
        }
        const peers = await scanNativePeers();
        if (peers.length > 0) {
          setServerInfo((prev) =>
            prev
              ? { ...prev, radarPeers: peers }
              : {
                  protocol: 'tactiledrop/1',
                  deviceId: clientId,
                  deviceName: myNameRef.current,
                  port: 4747,
                  isHost: false,
                  requirePin: false,
                  lanAddresses: [],
                  primaryJoinUrl: baseUrl,
                  maxFileSizeMb: 4096,
                  radarPeers: peers,
                  webPeers: [],
                  files: [],
                  textClips: []
                }
          );
        }
      } else {
        notify(err instanceof Error ? err.message : 'Gagal terhubung ke server lokal.');
      }
    }
  }, [baseUrl, clientId, isNative, notify, startLocalApkReceiver, token]);

  useEffect(() => {
    void loadHub();
  }, [loadHub, hubRefreshTick]);

  useEffect(() => {
    if (transferMode === 'online' && pinDialogRef.current?.open) {
      pinDialogRef.current.close();
    }
  }, [transferMode]);

  const activeApproval = approvalQueue[0] ?? null;
  useEffect(() => {
    if (!serverInfo?.isHost) return;
    if (activeApproval && approvalDialogRef.current && !approvalDialogRef.current.open) {
      setApprovalDir(serverInfo.downloadDir ?? '');
      approvalDialogRef.current.showModal();
    } else if (!activeApproval && approvalDialogRef.current?.open) {
      approvalDialogRef.current.close();
    }
  }, [activeApproval, serverInfo?.downloadDir, serverInfo?.isHost]);

  useEffect(() => {
    if (!serverInfo || !baseUrl) return;
    if (serverInfo.supportsWebSocket === false) {
      setWsConnected(false);
      return;
    }
    if (!serverInfo.isHost && serverInfo.requirePin && !token) return;

    let disposed = false;
    let reconnectTimer: number | null = null;
    const wsProtocol = baseUrl.startsWith('https') ? 'wss' : 'ws';
    const hostPart = baseUrl.replace(/^https?:\/\//, '');
    const params = new URLSearchParams({
      clientId,
      name: myNameRef.current,
      platform: detectClientPlatform()
    });
    if (token) params.set('token', token);

    const ws = new WebSocket(`${wsProtocol}://${hostPart}/ws?${params.toString()}`);
    wsRef.current = ws;

    ws.onopen = () => setWsConnected(true);
    ws.onclose = () => {
      if (wsRef.current === ws) wsRef.current = null;
      setWsConnected(false);
      if (!disposed) {
        reconnectTimer = window.setTimeout(() => {
          setWsReconnectTick((t) => t + 1);
        }, 2000);
      }
    };
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data) as { event: string; payload: any };
        if (msg.event === 'state_sync') {
          const nextFiles = (msg.payload.files ?? []) as SharedFileItem[];
          const nextClips = (msg.payload.textClips ?? []) as TextClipItem[];
          seenFileIdsRef.current = new Set(nextFiles.map((f) => f.id));
          seenClipIdsRef.current = new Set(nextClips.map((c) => c.id));
          initialSyncDoneRef.current = true;
          setServerInfo((prev) =>
            prev
              ? {
                  ...prev,
                  radarPeers: msg.payload.radarPeers ?? prev.radarPeers,
                  webPeers: msg.payload.webPeers ?? prev.webPeers
                }
              : prev
          );
          setFiles(nextFiles);
          setClips(nextClips);
        } else if (msg.event === 'files_added') {
          const added = (msg.payload.files ?? []) as SharedFileItem[];
          if (added.length > 0 && added[0].senderId !== clientId) {
            notify(
              `${added[0].senderName} mengirim ${added.length} file (${formatBytes(
                added.reduce((acc, f) => acc + f.size, 0)
              )})`
            );
          }
        } else if (msg.event === 'text_added') {
          const clip = msg.payload as TextClipItem;
          if (clip.senderId !== clientId) {
            notify(`Teks WA baru dari ${clip.senderName}`);
          }
        } else if (msg.event === 'settings_changed') {
          setServerInfo((prev) =>
            prev
              ? {
                  ...prev,
                  requirePin: msg.payload.requirePin,
                  askBeforeReceive:
                    typeof msg.payload.askBeforeReceive === 'boolean'
                      ? msg.payload.askBeforeReceive
                      : prev.askBeforeReceive,
                  deviceName: msg.payload.deviceName
                }
              : prev
          );
        } else if (msg.event === 'approval_requested') {
          const req = msg.payload as IncomingApprovalRequest;
          setApprovalQueue((prev) => (prev.some((a) => a.id === req.id) ? prev : [...prev, req]));
        } else if (msg.event === 'approval_resolved') {
          const { id, accepted } = msg.payload as { id: string; accepted: boolean };
          setApprovalQueue((prev) => prev.filter((a) => a.id !== id));
          const waiter = approvalWaitersRef.current.get(id);
          if (waiter) {
            approvalWaitersRef.current.delete(id);
            waiter(accepted);
          }
        }
      } catch {
        // Ignore malformed ws event
      }
    };

    return () => {
      disposed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (wsRef.current === ws) wsRef.current = null;
      ws.close();
    };
  }, [
    baseUrl,
    clientId,
    notify,
    serverInfo?.isHost,
    serverInfo?.requirePin,
    serverInfo?.supportsWebSocket,
    token,
    wsReconnectTick
  ]);

  // Keep state synced over HTTP polling when WebSocket is unavailable (Android APK server or reconnect gap)
  useEffect(() => {
    if (!baseUrl) return;
    if (wsConnected) return;
    if (serverInfo && !serverInfo.isHost && serverInfo.requirePin && !token) return;

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadHub();
      }
    }, 2400);

    return () => window.clearInterval(timer);
  }, [baseUrl, loadHub, serverInfo, token, wsConnected]);

  // Refresh immediately when returning from Android gallery/file picker or WhatsApp
  useEffect(() => {
    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        void loadHub();
        if (!wsConnected && serverInfo?.supportsWebSocket !== false) {
          setWsReconnectTick((t) => t + 1);
        }
      }
    };
    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('online', handleResume);
    return () => {
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('online', handleResume);
    };
  }, [loadHub, serverInfo?.supportsWebSocket, wsConnected]);

  // Periodic native radar peer scan, deep-link listener, & Share Sheet listener on APK
  useEffect(() => {
    if (!isNative) return;
    let removeOnlineListener: (() => void) | null = null;
    let removeShareListener: (() => void) | null = null;
    let active = true;

    const joinFromLink = (roomCode: string) => {
      const clean = normalizeRoomCode(roomCode);
      if (!/^[A-Z0-9-]{4,12}$/.test(clean)) return;
      setTransferMode('online');
      setOnlineRoomCode(clean);
      setOnlineSelectedPeerId(null);
      selectTab('files');
      notify(`Bergabung ke Ruang Online ${clean}`);
    };

    const acceptIncomingShare = (payload: IncomingSharePayload) => {
      setPendingShare(payload);
      selectTab(payload.files.length > 0 ? 'files' : 'text');
      const countText =
        payload.files.length > 0 ? `${payload.files.length} file` : 'teks WhatsApp';
      notify(`Siap kirim ${countText} ke ${activeTargetNameRef.current}`);
      void scanNativePeers().then((peers) => {
        if (active && peers.length > 0) {
          setServerInfo((prev) => (prev ? { ...prev, radarPeers: peers } : prev));
        }
      });
    };

    void consumePendingNativeOnlineRoom().then((room) => {
      if (active && room) joinFromLink(room);
    });
    void listenNativeOnlineRoomLinks((room) => {
      if (active) joinFromLink(room);
    }).then((unsub) => {
      if (active) removeOnlineListener = unsub;
      else unsub();
    });

    void consumePendingNativeShare().then((share) => {
      if (active && share) acceptIncomingShare(share);
    });
    void listenNativeIncomingShares((share) => {
      if (active) acceptIncomingShare(share);
    }).then((unsub) => {
      if (active) removeShareListener = unsub;
      else unsub();
    });

    void getNativeStatus().then((st) => {
      if (!active) return;
      if (st?.running) {
        setNativeRunning(true);
        if (st.localIp) setNativeLocalIp(st.localIp);
        if (!activeBaseUrlRef.current && !manualNativeStopRef.current) {
          void startLocalApkReceiver(true);
        }
      } else if (
        transferModeRef.current === 'offline' &&
        !activeBaseUrlRef.current &&
        !manualNativeStopRef.current
      ) {
        void startLocalApkReceiver(true);
      }
    });

    const timer = window.setInterval(async () => {
      const peers = await scanNativePeers();
      if (peers.length > 0) {
        setServerInfo((prev) => (prev ? { ...prev, radarPeers: peers } : prev));
      }
    }, 3000);
    return () => {
      active = false;
      removeOnlineListener?.();
      removeShareListener?.();
      window.clearInterval(timer);
    };
  }, [isNative, notify, startLocalApkReceiver]);

  useEffect(() => {
    if (!isNative || transferMode !== 'offline') return;
    if (!baseUrl && !nativeRunning && !manualNativeStopRef.current) {
      void startLocalApkReceiver(true);
    }
  }, [baseUrl, isNative, nativeRunning, startLocalApkReceiver, transferMode]);

  // Online Mode (Internet P2P + WSS signaling) lifecycle
  useEffect(() => {
    try {
      sessionStorage.setItem('tactiledrop-mode', transferMode);
      localStorage.setItem('tactiledrop-mode', transferMode);
    } catch {
      // Ignore
    }
    if (transferMode !== 'online') {
      onlineSessionRef.current?.destroy();
      onlineSessionRef.current = null;
      setOnlineStatus('disconnected');
      setOnlinePeers([]);
      return;
    }

    try {
      sessionStorage.setItem('tactiledrop-online-room', onlineRoomCode);
      localStorage.setItem('tactiledrop-online-room', onlineRoomCode);
    } catch {
      // Ignore
    }

    const session = new OnlineRoomSession(
      onlineRoomCode,
      clientId,
      myNameRef.current,
      detectClientPlatform(),
      {
        onStatusChange: setOnlineStatus,
        onPeersChange: (nextPeers) => {
          setOnlinePeers(nextPeers);
          setOnlineSelectedPeerId((prev) =>
            prev && !nextPeers.some((p) => p.id === prev) ? null : prev
          );
        },
        onFileReceived: (file) => {
          setOnlineFiles((prev) => [file, ...prev]);
          const hostInfo = serverInfoRef.current;
          if (!isNative && hostInfo?.isHost && hostInfo.hostToken && file.downloadUrl.startsWith('blob:')) {
            if (hostInfo.askBeforeReceive) {
              const approvalId = `online-${file.id}`;
              onlinePendingBlobsRef.current.set(approvalId, file);
              setApprovalQueue((prev) => [
                ...prev,
                {
                  id: approvalId,
                  senderId: file.senderId,
                  senderName: file.senderName,
                  senderIp: 'Online',
                  kind: 'files',
                  fileSummary: {
                    count: 1,
                    totalBytes: file.size,
                    names: [file.name]
                  },
                  createdAt: file.createdAt
                }
              ]);
              return;
            }
            void fetch(file.downloadUrl)
              .then((r) => r.blob())
              .then((blob) =>
                saveHostLocalFile(
                  baseUrl,
                  hostInfo.hostToken!,
                  blob,
                  file.name,
                  hostInfo.downloadDir
                )
              )
              .then((saved) => {
                notify(`${file.name} tersimpan ke ${saved.downloadDir}`);
              })
              .catch(() => {
                notify(`${file.senderName} mengirim ${file.name} (${formatBytes(file.size)})`);
              });
            return;
          }
          notify(`${file.senderName} mengirim ${file.name} (${formatBytes(file.size)})`);
        },
        onTextReceived: (clip) => {
          setOnlineClips((prev) => [clip, ...prev]);
          notify(`Teks WA baru dari ${clip.senderName}`);
        },
        onNotify: notify
      }
    );
    onlineSessionRef.current = session;
    session.start();

    return () => {
      session.destroy();
      if (onlineSessionRef.current === session) {
        onlineSessionRef.current = null;
      }
    };
  }, [clientId, notify, onlineRoomCode, transferMode]);

  function selectTab(next: 'files' | 'text' | 'connect') {
    setMobileTab(next);
    if (next === 'files' || next === 'text') {
      setWorkspaceTab(next);
    }
  }

  async function handlePinSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPinError('');
    try {
      const res = await verifyPairingPin(baseUrl, pinInput, myName, detectClientPlatform());
      tokenRef.current = res.token;
      setToken(res.token);
      persistTokenForHub(baseUrl, res.token);
      pinDialogRef.current?.close();
      setPinInput('');
      notify('Perangkat berhasil dipasangkan!');
      await loadHub(res.token);
    } catch (err) {
      setPinError(err instanceof Error ? err.message : 'PIN tidak cocok.');
    }
  }

  function waitForApprovalDecision(approvalId: string): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (accepted: boolean) => {
        if (settled) return;
        settled = true;
        clearInterval(pollTimer);
        clearTimeout(timeoutTimer);
        approvalWaitersRef.current.delete(approvalId);
        resolve(accepted);
      };

      approvalWaitersRef.current.set(approvalId, finish);

      const pollTimer = window.setInterval(async () => {
        try {
          const res = await pollTransferApproval(baseUrl, token, approvalId);
          if (res.status === 'accepted') finish(true);
          else if (res.status === 'declined') finish(false);
        } catch {
          // Keep polling quietly while waiting on Desktop
        }
      }, 1200);

      const timeoutTimer = window.setTimeout(() => finish(false), 180_000);
    });
  }

  async function handleUploadFiles(picked: File[]): Promise<boolean> {
    if (transferMode === 'online') {
      const session = onlineSessionRef.current;
      if (!session) {
        notify('Sesi Mode Online belum siap.');
        return false;
      }
      setUploading(true);
      setUploadProgress({ loaded: 0, total: 100, percent: 0, speedBps: 0 });
      try {
        const sentItems = await session.sendFiles(
          picked,
          onlineSelectedPeerId ?? undefined,
          setUploadProgress
        );
        setOnlineFiles((prev) => [...sentItems.reverse(), ...prev]);
        notify(`${picked.length} file berhasil dikirim.`);
        return true;
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Gagal mengirim file di Mode Online.');
        return false;
      } finally {
        setUploading(false);
        setUploadProgress(null);
      }
    }

    const targetUrl =
      selectedTarget.kind === 'native-peer' && selectedTarget.url
        ? selectedTarget.url
        : baseUrl;

    let approvalId: string | undefined;
    try {
      if (
        !serverInfo?.isHost &&
        targetUrl === baseUrl &&
        selectedTarget.kind === 'hub' &&
        serverInfo?.askBeforeReceive
      ) {
        setWaitingApproval(true);
        const req = await requestTransferApproval({
          baseUrl,
          token,
          senderName: myName,
          senderId: clientId,
          files: picked
        });
        if (req.approvalRequired) {
          const accepted = await waitForApprovalDecision(req.approvalId);
          setWaitingApproval(false);
          if (!accepted) {
            notify('Pengiriman ditolak oleh Desktop.');
            return false;
          }
        }
        approvalId = req.approvalId;
      }

      setUploading(true);
      setUploadProgress({ loaded: 0, total: 100, percent: 0, speedBps: 0 });
      await uploadFilesWithProgress({
        baseUrl: targetUrl,
        token: targetUrl === baseUrl ? token : null,
        files: picked,
        senderName: myName,
        senderId: clientId,
        targetPeerId: selectedTarget.kind === 'web-peer' ? selectedTarget.id : undefined,
        targetPeerName: selectedTarget.kind === 'web-peer' ? selectedTarget.name : undefined,
        approvalId,
        onProgress: setUploadProgress
      });
      notify(`${picked.length} file terkirim ke ${activeTargetName}.`);
      await loadHub();
      return true;
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Gagal mengirim file.');
      return false;
    } finally {
      setWaitingApproval(false);
      setUploading(false);
      setUploadProgress(null);
    }
  }

  async function handleSendText(text: string): Promise<boolean> {
    if (transferMode === 'online') {
      const session = onlineSessionRef.current;
      if (!session) {
        notify('Sesi Mode Online belum siap.');
        return false;
      }
      setSendingText(true);
      try {
        const clip = await session.sendText(text, onlineSelectedPeerId ?? undefined);
        setOnlineClips((prev) => [clip, ...prev]);
        notify('Teks WA terkirim.');
        return true;
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Gagal mengirim teks.');
        return false;
      } finally {
        setSendingText(false);
      }
    }

    setSendingText(true);
    try {
      if (selectedTarget.kind === 'native-peer' && selectedTarget.url) {
        if (serverInfo?.isHost && !isNative) {
          await pushToNativePeer({
            baseUrl,
            peerUrl: selectedTarget.url,
            text,
            senderName: myName,
            hostToken: serverInfo?.hostToken ?? token
          });
        } else {
          await sendTextClip({
            baseUrl: selectedTarget.url,
            token: null,
            text,
            senderName: myName,
            senderId: clientId
          });
        }
      } else {
        await sendTextClip({
          baseUrl,
          token,
          text,
          senderName: myName,
          senderId: clientId,
          targetPeerId: selectedTarget.kind === 'web-peer' ? selectedTarget.id : undefined
        });
      }
      notify(`Teks WA terkirim ke ${activeTargetName}.`);
      await loadHub();
      return true;
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Gagal mengirim teks.');
      return false;
    } finally {
      setSendingText(false);
    }
  }

  async function handleDeleteFile(id: string) {
    if (transferMode === 'online') {
      setOnlineFiles((prev) => prev.filter((f) => f.id !== id));
      return;
    }
    try {
      await deleteTransferItem(baseUrl, token, 'file', id);
      setFiles((prev) => prev.filter((f) => f.id !== id));
    } catch {
      notify('Gagal menghapus file.');
    }
  }

  async function handleDeleteClip(id: string) {
    if (transferMode === 'online') {
      setOnlineClips((prev) => prev.filter((c) => c.id !== id));
      return;
    }
    try {
      await deleteTransferItem(baseUrl, token, 'text', id);
      setClips((prev) => prev.filter((c) => c.id !== id));
    } catch {
      notify('Gagal menghapus teks.');
    }
  }

  async function handleTogglePinLock() {
    if (!serverInfo?.isHost) return;
    try {
      const updated = await updateHostSettings(
        baseUrl,
        { requirePin: !serverInfo.requirePin },
        serverInfo.hostToken ?? token
      );
      setServerInfo((prev) => (prev ? { ...prev, requirePin: updated.requirePin } : prev));
      notify(updated.requirePin ? 'Kunci PIN aktif.' : 'Kunci PIN mati.');
    } catch {
      notify('Gagal mengubah status PIN.');
    }
  }

  function handlePickFolder() {
    if (!serverInfo?.isHost) return;
    setBrowserPurpose('host');
    instantBrowserRef.current?.showModal();
  }

  async function handleNativeWindowsDialogFallback() {
    try {
      const result = await pickHostFolder(baseUrl, serverInfo?.hostToken ?? token);
      if (!result.cancelled) {
        if (browserPurpose === 'approval') {
          setApprovalDir(result.downloadDir);
        }
        setServerInfo((prev) => (prev ? { ...prev, downloadDir: result.downloadDir } : prev));
        notify(`Folder simpan dipilih: ${result.downloadDir}`);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Gagal memilih folder.');
    }
  }

  async function handleSaveManualFolder(targetPath: string) {
    setFolderError('');
    try {
      const updated = await updateHostSettings(
        baseUrl,
        { downloadDir: targetPath },
        serverInfo?.hostToken ?? token
      );
      if (updated.downloadDir) {
        setServerInfo((prev) => (prev ? { ...prev, downloadDir: updated.downloadDir } : prev));
        notify(`Folder simpan diubah ke: ${updated.downloadDir}`);
      }
      folderDialogRef.current?.close();
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : 'Folder tidak valid.');
    }
  }

  async function handleOpenFolderExplorer() {
    try {
      await openHostFolder(baseUrl, serverInfo?.hostToken ?? token);
    } catch {
      notify('Gagal membuka folder di Explorer.');
    }
  }

  async function handleToggleAskBeforeReceive() {
    if (!serverInfo?.isHost) return;
    try {
      const updated = await updateHostSettings(
        baseUrl,
        { askBeforeReceive: !serverInfo.askBeforeReceive },
        serverInfo.hostToken ?? token
      );
      setServerInfo((prev) =>
        prev ? { ...prev, askBeforeReceive: updated.askBeforeReceive } : prev
      );
      notify(
        updated.askBeforeReceive
          ? 'Mode Bluetooth aktif: tanya folder tiap terima file.'
          : 'Auto Simpan aktif.'
      );
    } catch {
      notify('Gagal mengubah mode konfirmasi.');
    }
  }

  function handlePickApprovalFolder() {
    setBrowserPurpose('approval');
    instantBrowserRef.current?.showModal();
  }

  async function handleAcceptIncomingApproval() {
    if (!activeApproval || approvalBusy) return;
    setApprovalBusy(true);
    try {
      if (activeApproval.id.startsWith('online-')) {
        const pendingFile = onlinePendingBlobsRef.current.get(activeApproval.id);
        const hostToken = serverInfo?.hostToken;
        if (!pendingFile || !hostToken) {
          throw new Error('File online sudah tidak tersedia.');
        }
        const blob = await fetch(pendingFile.downloadUrl).then((r) => r.blob());
        const res = await saveHostLocalFile(
          baseUrl,
          hostToken,
          blob,
          pendingFile.name,
          approvalDir || serverInfo?.downloadDir
        );
        onlinePendingBlobsRef.current.delete(activeApproval.id);
        setServerInfo((prev) => (prev ? { ...prev, downloadDir: res.downloadDir } : prev));
        setApprovalQueue((prev) => prev.filter((a) => a.id !== activeApproval.id));
        notify(`Menerima file ke ${res.downloadDir}`);
      } else {
        const res = await acceptTransferApproval(
          baseUrl,
          activeApproval.id,
          approvalDir,
          serverInfo?.hostToken ?? token
        );
        setServerInfo((prev) => (prev ? { ...prev, downloadDir: res.downloadDir } : prev));
        setApprovalQueue((prev) => prev.filter((a) => a.id !== activeApproval.id));
        notify(`Menerima file ke ${res.downloadDir}`);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Gagal menyetujui file masuk.');
    } finally {
      setApprovalBusy(false);
    }
  }

  async function handleDeclineIncomingApproval() {
    if (!activeApproval || approvalBusy) return;
    setApprovalBusy(true);
    try {
      if (activeApproval.id.startsWith('online-')) {
        onlinePendingBlobsRef.current.delete(activeApproval.id);
      } else {
        await declineTransferApproval(baseUrl, activeApproval.id, serverInfo?.hostToken ?? token);
      }
      setApprovalQueue((prev) => prev.filter((a) => a.id !== activeApproval.id));
      notify('Pengiriman file ditolak.');
    } catch {
      setApprovalQueue((prev) => prev.filter((a) => a.id !== activeApproval.id));
    } finally {
      setApprovalBusy(false);
    }
  }

  async function handleToggleNativeHost() {
    if (nativeRunning) {
      manualNativeStopRef.current = true;
      await stopNativeHost();
      setNativeRunning(false);
      if (baseUrl.includes('127.0.0.1')) {
        activeBaseUrlRef.current = '';
        tokenRef.current = null;
        setBaseUrl('');
        setHubUrlInput('http://192.168.1.10:4747');
        setToken(null);
        setServerInfo(null);
        setFiles([]);
        setClips([]);
        setSelectedTarget({ kind: 'hub', id: 'hub', name: 'Semua Perangkat' });
      }
      notify('Receiver offline HP dimatikan.');
      return;
    }
    const ok = await startLocalApkReceiver(false);
    if (!ok) {
      notify('Plugin native hanya berjalan di Android APK.');
    }
  }

  async function handleShutdownHost() {
    if (!serverInfo?.hostToken || shuttingDown) return;
    setShuttingDown(true);
    try {
      await shutdownHostServer(baseUrl, serverInfo.hostToken);
      notify('Server HayyanDrop dimatikan.');
      setTimeout(() => {
        window.close();
      }, 150);
    } catch (err) {
      setShuttingDown(false);
      notify(err instanceof Error ? err.message : 'Gagal mematikan server.');
    }
  }

  function handleCycleTheme() {
    const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    const currentlyDark =
      colorScheme === 'dark' || (colorScheme === 'light dark' && prefersDark);
    const target = currentlyDark ? 'light' : 'dark';
    const systemMatches = (target === 'dark') === prefersDark;
    setColorScheme(systemMatches ? 'light dark' : target);
  }

  function openQrScanner() {
    if (pinDialogRef.current?.open) {
      pinDialogRef.current.close();
    }
    setPinError('');
    setScannerOpen(true);
  }

  function handleConnectSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'rename', name: myName }));
    }
    onlineSessionRef.current?.updateName(myName);
    const trimmed = hubUrlInput.trim().replace(/\/+$/, '');
    if (trimmed && /^https?:\/\/.+/.test(trimmed) && trimmed !== baseUrl) {
      explicitRemoteConnectRef.current = true;
      setTransferMode('offline');
      setBaseUrl(trimmed);
      setToken(null);
      persistHubUrl(trimmed);
      clearSessionToken();
      notify(`Menghubungkan ke ${trimmed}`);
    } else {
      notify('Identitas perangkat diperbarui.');
    }
    connectDialogRef.current?.close();
  }

  async function handleQrScanned(payload: ParsedJoinQrPayload) {
    if (pinDialogRef.current?.open) {
      pinDialogRef.current.close();
    }
    setPinError('');
    setPinInput('');

    if (payload.kind === 'online') {
      setTransferMode('online');
      setOnlineRoomCode(payload.roomCode);
      setOnlineSelectedPeerId(null);
      selectTab('files');
      notify(`Bergabung ke Ruang Online ${payload.roomCode}`);
      return;
    }

    qrPairingRef.current = true;
    notify(`Menghubungkan ke ${payload.hubUrl}...`);
    let verificationError: unknown = null;
    try {
      const result = await resolveOfflineQrPairing(payload, {
        verifyPin: (hubUrl, pin) =>
          verifyPairingPin(hubUrl, pin, myName, detectClientPlatform()),
        onVerificationError: (err) => {
          verificationError = err;
        }
      });

      const verifMsg = verificationError instanceof Error ? verificationError.message : '';
      const isPinMismatch = /pin/i.test(verifMsg);
      if (result.pinRejected && verificationError && !isPinMismatch) {
        clearPersistedHubUrl();
        notify(verifMsg || `Tidak dapat terhubung ke ${result.hubUrl}. Pastikan satu Wi-Fi/Hotspot.`);
        return;
      }

      const needsExplicitReload = result.hubUrl === baseUrl && result.token === token;
      activeBaseUrlRef.current = result.hubUrl;
      tokenRef.current = result.token;
      qrPairingRef.current = false;

      setTransferMode('offline');
      explicitRemoteConnectRef.current = true;
      setToken(result.token);
      setBaseUrl(result.hubUrl);
      setHubUrlInput(result.hubUrl);
      selectTab('files');

      if (needsExplicitReload) {
        setHubRefreshTick((t) => t + 1);
      }

      if (result.autoPaired) {
        notify('Terhubung otomatis lewat Scan QR!');
      } else if (result.pinRejected) {
        notify('PIN QR tidak cocok atau kedaluwarsa. Masukkan PIN dari layar Desktop.');
      } else {
        notify(`Menghubungkan ke ${result.hubUrl}`);
      }
    } finally {
      qrPairingRef.current = false;
    }
  }

  const visibleOfflinePeers = useMemo(
    () =>
      resolveVisibleOfflinePeers({
        webPeers: serverInfo?.webPeers ?? [],
        radarPeers: serverInfo?.radarPeers ?? [],
        currentClientId: clientId,
        selfLanIp: nativeLocalIp
      }),
    [clientId, nativeLocalIp, serverInfo?.radarPeers, serverInfo?.webPeers]
  );

  useEffect(() => {
    if (selectedTarget.kind !== 'native-peer' || !selectedTarget.url) return;
    const stillInRadar = visibleOfflinePeers.radarPeers.some((p) => p.url === selectedTarget.url);
    if (stillInRadar) return;
    try {
      const targetIp = normalizeLanIp(new URL(selectedTarget.url).hostname);
      const matchedWeb = visibleOfflinePeers.webPeers.find(
        (w) => normalizeLanIp(w.ip) === targetIp
      );
      if (matchedWeb) {
        setSelectedTarget({
          kind: 'web-peer',
          id: matchedWeb.id,
          name: matchedWeb.name
        });
      }
    } catch {
      // Ignore invalid URL
    }
  }, [selectedTarget, visibleOfflinePeers.radarPeers, visibleOfflinePeers.webPeers]);

  const peerCount =
    transferMode === 'online'
      ? onlinePeers.length
      : visibleOfflinePeers.radarPeers.length + visibleOfflinePeers.webPeers.length;
  const connectionReady =
    transferMode === 'online'
      ? onlineStatus === 'connected'
      : wsConnected || Boolean(serverInfo && serverInfo.supportsWebSocket === false);
  const activeFiles = transferMode === 'online' ? onlineFiles : files;
  const activeClips = transferMode === 'online' ? onlineClips : clips;
  const activeTargetName =
    transferMode === 'online'
      ? onlineSelectedPeerId
        ? onlinePeers.find((p) => p.id === onlineSelectedPeerId)?.name ?? 'Perangkat Online'
        : `Ruang ${onlineRoomCode}`
      : selectedTarget.name;
  const activeTargetNameRef = useRef(activeTargetName);
  activeTargetNameRef.current = activeTargetName;

  const needsOfflineTargetForShare =
    transferMode === 'offline' &&
    isNative &&
    Boolean(serverInfo?.isHost) &&
    selectedTarget.kind === 'hub';
  const onlineHasNoPeers = transferMode === 'online' && onlinePeers.length === 0;

  function connectToNativePeer(peer: { name: string; url: string }) {
    const cachedToken = loadTokenForHub(peer.url);
    activeBaseUrlRef.current = peer.url;
    setTransferMode('offline');
    explicitRemoteConnectRef.current = true;
    setToken(cachedToken);
    setBaseUrl(peer.url);
    setHubUrlInput(peer.url);
    setSelectedTarget({ kind: 'hub', id: 'hub', name: peer.name });
    persistHubUrl(peer.url);
    selectTab('files');
    notify(`Menghubungkan ke ${peer.name}...`);
  }

  async function handleSendPendingShare() {
    if (!pendingShare || sendingPendingShare) return;
    setSendingPendingShare(true);
    try {
      let ok = true;
      if (pendingShare.files.length > 0) {
        const webFiles = await resolveNativeSharedFilesToWebFiles(pendingShare.files);
        ok = await handleUploadFiles(webFiles);
      }
      if (ok && pendingShare.text.trim()) {
        ok = await handleSendText(pendingShare.text.trim());
      }
      if (!ok) return;
      await discardNativeSharedFiles(pendingShare.files.map((f) => f.localPath));
      setPendingShare(null);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Gagal mengirim kiriman dari WhatsApp.');
    } finally {
      setSendingPendingShare(false);
    }
  }

  async function handleDismissPendingShare() {
    if (!pendingShare) return;
    await discardNativeSharedFiles(pendingShare.files.map((f) => f.localPath));
    setPendingShare(null);
  }

  function handleEditPendingShareText() {
    if (!pendingShare?.text) return;
    setInjectedWaDraft({ key: Date.now(), text: pendingShare.text });
    selectTab('text');
    if (pendingShare.files.length === 0) {
      setPendingShare(null);
    } else {
      setPendingShare({ ...pendingShare, text: '' });
    }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-lockup">
          <div className="brand-mark brand-mark-svg" aria-hidden="true">
            <img src="./icon.svg" alt="" width={34} height={34} />
          </div>
          <div className="brand-title-row">
            <h1 className="brand-title">HayyanDrop</h1>
            <span className={`status-pill ${connectionReady ? 'live' : ''}`}>
              <span className="status-dot" aria-hidden="true" />
              {connectionReady
                ? peerCount > 0
                  ? `${peerCount} terhubung`
                  : 'Siap'
                : 'Menghubungkan'}
            </span>
          </div>
        </div>

        <div className="topbar-controls">
          {(!serverInfo?.isHost || isNative || transferMode === 'online') && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={openQrScanner}
              aria-label="Scan QR Code dengan kamera"
            >
              <ScanLine size={14} aria-hidden="true" />
              <span>Scan QR</span>
            </button>
          )}

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setHubUrlInput(baseUrl);
              connectDialogRef.current?.showModal();
            }}
            aria-label="Ubah nama perangkat atau alamat hub"
          >
            <Laptop size={14} aria-hidden="true" />
            <span className="device-chip-name">{myName}</span>
          </button>

          <button
            type="button"
            className="btn btn-icon"
            onClick={handleCycleTheme}
            aria-label="Ubah tema terang atau gelap"
          >
            {colorScheme === 'dark' ? (
              <Sun size={16} aria-hidden="true" />
            ) : (
              <Moon size={16} aria-hidden="true" />
            )}
          </button>

          {serverInfo?.isHost && serverInfo?.hostToken && !isNative && (
            <button
              type="button"
              className="btn btn-sm btn-exit"
              onClick={handleShutdownHost}
              disabled={shuttingDown}
              title="Matikan server & tutup aplikasi HayyanDrop"
              aria-label="Matikan server dan tutup aplikasi"
            >
              <Power size={14} aria-hidden="true" />
              <span>{shuttingDown ? 'Menutup...' : 'Tutup'}</span>
            </button>
          )}
        </div>
      </header>

      {/* Transfer Mode Switcher */}
      <div className="mode-switcher-row">
        <div className="segmented-bar mode-segmented" role="tablist" aria-label="Mode transfer">
          <button
            type="button"
            role="tab"
            aria-selected={transferMode === 'offline'}
            className="seg-btn"
            onClick={() => setTransferMode('offline')}
          >
            <Wifi size={14} aria-hidden="true" />
            <span>Offline</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={transferMode === 'online'}
            className="seg-btn"
            onClick={() => setTransferMode('online')}
          >
            <Globe size={14} aria-hidden="true" />
            <span>Online</span>
          </button>
        </div>
      </div>

      {/* Compact inline local-network notice for non-localhost mobile browsers */}
      {transferMode === 'offline' && serverInfo && !serverInfo.isHost && !isNative && !lanNoticeDismissed && (
        <div className="lan-notice-strip" role="note" aria-label="Informasi keamanan koneksi lokal">
          <ShieldCheck size={14} className="lan-trust-icon" aria-hidden="true" />
          <p className="lan-trust-text">
            <strong>Jalur Lokal Offline</strong> — Transfer langsung via Wi-Fi/Hotspot tanpa internet.
          </p>
          <button
            type="button"
            className="lan-trust-close"
            onClick={() => {
              setLanNoticeDismissed(true);
              try {
                sessionStorage.setItem('tactiledrop-lan-notice-dismissed', '1');
              } catch {
                // Ignore storage errors
              }
            }}
            aria-label="Tutup pemberitahuan koneksi lokal"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Mobile Top Segmented Switcher */}
      <div className="segmented-bar mobile-tabs" role="tablist" aria-label="Menu utama seluler">
        <button
          type="button"
          role="tab"
          aria-selected={mobileTab === 'files'}
          className="seg-btn"
          onClick={() => selectTab('files')}
        >
          <FileUp size={15} aria-hidden="true" />
          <span>File</span>
          {activeFiles.length > 0 && <span className="seg-count mono">{activeFiles.length}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobileTab === 'text'}
          className="seg-btn"
          onClick={() => selectTab('text')}
        >
          <MessageSquareText size={15} aria-hidden="true" />
          <span>Teks WA</span>
          {activeClips.length > 0 && <span className="seg-count mono">{activeClips.length}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobileTab === 'connect'}
          className="seg-btn"
          onClick={() => selectTab('connect')}
        >
          <QrCode size={15} aria-hidden="true" />
          <span>Koneksi</span>
        </button>
      </div>

      <main className="studio-grid">
        {/* Left Column: Connection & QR */}
        <section
          className={`studio-col ${mobileTab !== 'connect' ? 'hide-on-mobile-inactive' : ''}`}
          aria-label="Koneksi dan perangkat"
        >
          {transferMode === 'online' ? (
            <OnlinePanel
              roomCode={onlineRoomCode}
              status={onlineStatus}
              peers={onlinePeers}
              selectedPeerId={onlineSelectedPeerId}
              localLanOrigin={serverInfo?.lanAddresses?.[0]?.url ?? null}
              onSelectPeer={(peerId) => {
                setOnlineSelectedPeerId(peerId);
                selectTab('files');
              }}
              onJoinRoom={(code) => {
                setOnlineRoomCode(code);
                setOnlineSelectedPeerId(null);
                notify(`Bergabung ke Ruang Online ${code}`);
              }}
              onCreateNewRoom={() => {
                const next = generateOnlineRoomCode();
                setOnlineRoomCode(next);
                setOnlineSelectedPeerId(null);
                notify(`Ruang Online baru: ${next}`);
              }}
              onNotify={notify}
            />
          ) : (
            <>
              <RadarPanel
                hostName={serverInfo?.deviceName ?? 'HayyanDrop Hub'}
                currentClientId={clientId}
                isHost={Boolean(serverInfo?.isHost)}
                isNativeApp={isNative}
                nativeRunning={nativeRunning}
                radarPeers={serverInfo?.radarPeers ?? []}
                webPeers={serverInfo?.webPeers ?? []}
                selfLanIp={nativeLocalIp}
                selectedTarget={selectedTarget}
                onSelectTarget={(target) => {
                  if (
                    isNative &&
                    target.kind === 'native-peer' &&
                    target.url &&
                    target.url !== baseUrl
                  ) {
                    connectToNativePeer({ name: target.name, url: target.url });
                    return;
                  }
                  setSelectedTarget(target);
                  selectTab('files');
                }}
                onRefresh={() => {
                  void loadHub();
                }}
                onToggleNativeHost={handleToggleNativeHost}
                onReturnToSelfHost={() => {
                  void startLocalApkReceiver(false);
                }}
              />

              <PairingDock
                lanAddresses={serverInfo?.lanAddresses ?? []}
                pairingPin={serverInfo?.pairingPin}
                requirePin={Boolean(serverInfo?.requirePin)}
                isHost={Boolean(serverInfo?.isHost)}
                isNativeApp={isNative}
                nativeRunning={nativeRunning}
                onStartNativeReceiver={() => {
                  void startLocalApkReceiver(false);
                }}
                onTogglePinLock={handleTogglePinLock}
                onNotify={notify}
              />
            </>
          )}
        </section>

        {/* Right Column: Segmented Workspace (File & Media | Teks WA) */}
        <section
          className={`studio-col ${mobileTab === 'connect' ? 'hide-on-mobile-inactive' : ''}`}
          aria-label="Area transfer file dan teks WA"
        >
          <div className="desktop-tabs-head">
            <div className="segmented-bar" role="tablist" aria-label="Jenis transfer">
              <button
                type="button"
                role="tab"
                aria-selected={workspaceTab === 'files'}
                className="seg-btn"
                onClick={() => selectTab('files')}
              >
                <FileUp size={15} aria-hidden="true" />
                <span>File & Media</span>
                {activeFiles.length > 0 && <span className="seg-count mono">{activeFiles.length}</span>}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={workspaceTab === 'text'}
                className="seg-btn"
                onClick={() => selectTab('text')}
              >
                <MessageSquareText size={15} aria-hidden="true" />
                <span>Teks WA</span>
                {activeClips.length > 0 && <span className="seg-count mono">{activeClips.length}</span>}
              </button>
            </div>

            <span className="panel-kicker">
              Tujuan: <strong>{activeTargetName}</strong>
            </span>
          </div>

          {pendingShare && (
            <div className="share-inbox-card" role="region" aria-label="Kiriman dari WhatsApp">
              <div className="share-inbox-head">
                <span className="status-pill live">
                  <span className="status-dot" aria-hidden="true" />
                  Siap dari Bagikan
                </span>
                <button
                  type="button"
                  className="lan-trust-close"
                  onClick={handleDismissPendingShare}
                  aria-label="Batalkan antrean kiriman"
                >
                  <X size={15} aria-hidden="true" />
                </button>
              </div>

              {pendingShare.files.length > 0 && (
                <div className="share-inbox-files">
                  {pendingShare.files.map((item) => (
                    <span key={item.localPath} className="share-file-chip mono">
                      {item.name} ({formatBytes(item.size)})
                    </span>
                  ))}
                </div>
              )}

              {pendingShare.text && (
                <pre className="share-inbox-text">{pendingShare.text}</pre>
              )}

              {needsOfflineTargetForShare ? (
                <>
                  <p className="panel-kicker" style={{ margin: 0 }}>
                    {visibleOfflinePeers.radarPeers.length > 0
                      ? 'Pilih PC (HayyanDrop.bat) atau HP tujuan untuk mengirim:'
                      : 'Belum terhubung ke PC (HayyanDrop.bat) atau HP lain. Scan QR PC atau gunakan Mode Online:'}
                  </p>
                  <div className="share-inbox-actions">
                    {visibleOfflinePeers.radarPeers.map((peer) => (
                      <button
                        key={peer.deviceId}
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={sendingPendingShare}
                        onClick={() => connectToNativePeer({ name: peer.name, url: peer.url })}
                      >
                        <Laptop size={14} aria-hidden="true" />
                        Hubungkan ke {peer.name}
                      </button>
                    ))}
                    <button
                      type="button"
                      className={`btn ${visibleOfflinePeers.radarPeers.length > 0 ? 'btn-subtle' : 'btn-primary'} btn-sm`}
                      onClick={openQrScanner}
                    >
                      <ScanLine size={14} aria-hidden="true" />
                      Scan QR PC
                    </button>
                    <button
                      type="button"
                      className="btn btn-subtle btn-sm"
                      onClick={() => {
                        setTransferMode('online');
                        selectTab('connect');
                      }}
                    >
                      <Globe size={14} aria-hidden="true" />
                      Mode Online
                    </button>
                    {pendingShare.text && (
                      <button
                        type="button"
                        className="btn btn-subtle btn-sm"
                        disabled={sendingPendingShare}
                        onClick={handleEditPendingShareText}
                      >
                        Edit Teks
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <>
                  {onlineHasNoPeers && (
                    <p className="panel-kicker" style={{ margin: 0 }}>
                      Ruang Online <strong className="mono">{onlineRoomCode}</strong>: belum ada PC/HP lain bergabung.
                    </p>
                  )}
                  <div className="share-inbox-actions">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={sendingPendingShare || uploading || sendingText || onlineHasNoPeers}
                      onClick={handleSendPendingShare}
                    >
                      <Send size={14} aria-hidden="true" />
                      {sendingPendingShare
                        ? 'Mengirim...'
                        : `Kirim ke ${activeTargetName}`}
                    </button>
                    {onlineHasNoPeers && (
                      <button
                        type="button"
                        className="btn btn-subtle btn-sm"
                        onClick={() => selectTab('connect')}
                      >
                        <QrCode size={14} aria-hidden="true" />
                        Lihat Kode Ruang
                      </button>
                    )}
                    {pendingShare.text && (
                      <button
                        type="button"
                        className="btn btn-subtle btn-sm"
                        disabled={sendingPendingShare}
                        onClick={handleEditPendingShareText}
                      >
                        Edit Teks
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {workspaceTab === 'files' ? (
            <TransferStage
              files={activeFiles}
              targetName={activeTargetName}
              uploadProgress={uploadProgress}
              uploading={uploading}
              baseUrl={baseUrl}
              token={token}
              isHost={Boolean(serverInfo?.isHost)}
              downloadDir={serverInfo?.downloadDir}
              askBeforeReceive={serverInfo?.askBeforeReceive}
              waitingApproval={waitingApproval}
              onToggleAskBeforeReceive={handleToggleAskBeforeReceive}
              onPickFolder={handlePickFolder}
              onOpenFolderModal={() => {
                setFolderDraft(serverInfo?.downloadDir ?? '');
                setFolderError('');
                folderDialogRef.current?.showModal();
              }}
              onOpenFolderExplorer={handleOpenFolderExplorer}
              onUploadFiles={handleUploadFiles}
              onDeleteFile={handleDeleteFile}
              onOpenTimestampCamera={
                isNative || previewTimestampCamera ? () => setTimestampCameraOpen(true) : undefined
              }
              onNotify={notify}
              fileInputRef={fileInputRef}
              mediaInputRef={mediaInputRef}
            />
          ) : (
            <WaClipboardCard
              clips={activeClips}
              targetName={activeTargetName}
              sending={sendingText}
              injectedDraft={injectedWaDraft}
              onSendText={handleSendText}
              onDeleteClip={handleDeleteClip}
              onNotify={notify}
            />
          )}
        </section>
      </main>

      {/* PIN Verification Native Modal */}
      <dialog
        ref={pinDialogRef}
        className="tactile-dialog"
        aria-labelledby="pin-dialog-title"
        onClose={() => setPinError('')}
      >
        <h2 id="pin-dialog-title" className="dialog-title">
          <Lock size={17} style={{ verticalAlign: 'text-bottom', marginRight: '6px' }} aria-hidden="true" />
          Masukkan PIN Pairing
        </h2>
        <p className="panel-kicker">
          Ketik 6-digit PIN yang tampil di layar Desktop, atau scan ulang QR Code.
        </p>
        <form onSubmit={handlePinSubmit}>
          <input
            type="text"
            inputMode="numeric"
            autoFocus
            className="dialog-input mono"
            placeholder="Contoh: 482910"
            value={pinInput}
            onChange={(e) => setPinInput(e.target.value)}
            maxLength={12}
            aria-label="PIN Pairing 6 digit"
          />
          {pinError && (
            <p style={{ color: 'var(--danger)', fontSize: '0.82rem', margin: '4px 0' }}>
              {pinError}
            </p>
          )}
          <div className="dialog-actions">
            <button
              type="button"
              className="btn"
              onClick={() => pinDialogRef.current?.close()}
            >
              Tutup
            </button>
            <button
              type="button"
              className="btn btn-subtle"
              onClick={openQrScanner}
            >
              <ScanLine size={14} aria-hidden="true" />
              Scan QR
            </button>
            <button type="submit" className="btn btn-primary">
              Hubungkan
            </button>
          </div>
        </form>
      </dialog>

      {/* Device Name & Hub Switcher Native Modal */}
      <dialog
        ref={connectDialogRef}
        className="tactile-dialog"
        aria-labelledby="connect-dialog-title"
        onClose={() => {
          if (connectDialogRef.current) connectDialogRef.current.returnValue = '';
        }}
      >
        <h2 id="connect-dialog-title" className="dialog-title">
          Identitas & Alamat Hub
        </h2>
        <form onSubmit={handleConnectSubmit}>
          <label htmlFor="device-name-input" className="panel-kicker">
            Nama Perangkat Ini
          </label>
          <input
            id="device-name-input"
            type="text"
            className="dialog-input"
            value={myName}
            onChange={(e) => {
              setMyName(e.target.value);
              try {
                localStorage.setItem('tactiledrop-device-name', e.target.value);
              } catch {
                // Ignore
              }
            }}
            maxLength={64}
          />

          <label htmlFor="hub-url-input" className="panel-kicker">
            Alamat Server Lokal (Mode manual / APK)
          </label>
          <input
            id="hub-url-input"
            type="url"
            className="dialog-input mono"
            value={hubUrlInput}
            onChange={(e) => setHubUrlInput(e.target.value)}
          />

          <div className="dialog-actions">
            <button
              type="button"
              className="btn"
              onClick={() => connectDialogRef.current?.close()}
            >
              Tutup
            </button>
            <button type="submit" className="btn btn-primary">
              Simpan
            </button>
          </div>
        </form>
      </dialog>

      {/* Desktop Manual Path Modal */}
      <dialog
        ref={folderDialogRef}
        className="tactile-dialog"
        aria-labelledby="folder-dialog-title"
        onClose={() => {
          if (folderDialogRef.current) folderDialogRef.current.returnValue = '';
        }}
      >
        <h2 id="folder-dialog-title" className="dialog-title">
          Folder Simpan (HP → Desktop)
        </h2>
        {(serverInfo?.folderPresets ?? []).length > 0 && (
          <div className="preset-grid">
            {(serverInfo?.folderPresets ?? []).map((preset) => (
              <button
                key={preset.path}
                type="button"
                className="btn btn-subtle btn-sm"
                style={{ justifyContent: 'flex-start', textAlign: 'left' }}
                onClick={() => handleSaveManualFolder(preset.path)}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {preset.label}
                </span>
              </button>
            ))}
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSaveManualFolder(folderDraft);
          }}
        >
          <label htmlFor="folder-path-input" className="panel-kicker">
            Path folder langsung
          </label>
          <input
            id="folder-path-input"
            type="text"
            className="dialog-input mono"
            placeholder="Contoh: D:\Transfer-HP"
            value={folderDraft}
            onChange={(e) => setFolderDraft(e.target.value)}
            maxLength={512}
          />
          {folderError && (
            <p style={{ color: 'var(--danger)', fontSize: '0.82rem', margin: '4px 0' }}>
              {folderError}
            </p>
          )}
          <div className="dialog-actions">
            <button
              type="button"
              className="btn"
              onClick={() => folderDialogRef.current?.close()}
            >
              Batal
            </button>
            <button type="submit" className="btn btn-primary">
              Simpan Folder
            </button>
          </div>
        </form>
      </dialog>

      {/* Bluetooth-style Incoming File & Folder Selection Modal */}
      <dialog
        ref={approvalDialogRef}
        className="tactile-dialog"
        aria-labelledby="approval-dialog-title"
        onCancel={(e) => {
          e.preventDefault();
          handleDeclineIncomingApproval();
        }}
        onClose={() => {
          if (approvalDialogRef.current) approvalDialogRef.current.returnValue = '';
        }}
      >
        <h2 id="approval-dialog-title" className="dialog-title">
          Terima File dari {activeApproval?.senderName ?? 'Perangkat'}?
        </h2>
        {activeApproval?.fileSummary && (
          <div className="folder-bar" style={{ marginTop: '8px' }}>
            <div style={{ width: '100%' }}>
              <div style={{ fontWeight: 700, fontSize: '0.88rem' }}>
                {activeApproval.fileSummary.count} file •{' '}
                <span className="mono">{formatBytes(activeApproval.fileSummary.totalBytes)}</span>
              </div>
              <div className="panel-kicker" style={{ marginTop: '4px' }}>
                {activeApproval.fileSummary.names.join(', ')}
                {activeApproval.fileSummary.count > activeApproval.fileSummary.names.length
                  ? ' ...'
                  : ''}
              </div>
            </div>
          </div>
        )}

        <div style={{ marginTop: '12px' }}>
          <span className="panel-kicker" style={{ display: 'block' }}>
            Simpan ke folder:
          </span>
          <div className="folder-path mono" style={{ margin: '6px 0' }} title={approvalDir}>
            {approvalDir || serverInfo?.downloadDir}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '8px' }}>
            <button type="button" className="btn btn-subtle btn-sm" onClick={handlePickApprovalFolder}>
              Pilih Folder...
            </button>
            {(serverInfo?.folderPresets ?? []).slice(0, 3).map((preset) => (
              <button
                key={preset.path}
                type="button"
                className="btn btn-sm"
                onClick={() => setApprovalDir(preset.path)}
              >
                {preset.label.replace(' / HayyanDrop', '')}
              </button>
            ))}
          </div>
        </div>

        <div className="dialog-actions">
          <button
            type="button"
            className="btn"
            disabled={approvalBusy}
            onClick={handleDeclineIncomingApproval}
          >
            Tolak
          </button>
          <button
            type="button"
            className="btn btn-primary"
            autoFocus
            disabled={approvalBusy}
            onClick={handleAcceptIncomingApproval}
          >
            {approvalBusy ? 'Menyimpan...' : 'Terima & Simpan'}
          </button>
        </div>
      </dialog>

      {/* Instant In-App Folder Browser Modal */}
      <FolderBrowserDialog
        dialogRef={instantBrowserRef}
        baseUrl={baseUrl}
        hostToken={serverInfo?.hostToken ?? token}
        initialDir={
          browserPurpose === 'approval'
            ? approvalDir || serverInfo?.downloadDir || ''
            : serverInfo?.downloadDir || ''
        }
        presets={serverInfo?.folderPresets ?? []}
        onSelectFolder={async (chosenPath) => {
          if (browserPurpose === 'approval') {
            setApprovalDir(chosenPath);
            notify(`Folder tujuan: ${chosenPath}`);
          } else {
            const updated = await updateHostSettings(
              baseUrl,
              { downloadDir: chosenPath },
              serverInfo?.hostToken ?? token
            );
            if (updated.downloadDir) {
              setServerInfo((prev) => (prev ? { ...prev, downloadDir: updated.downloadDir } : prev));
              notify(`Folder simpan: ${updated.downloadDir}`);
            }
          }
        }}
        onFallbackNativePicker={handleNativeWindowsDialogFallback}
      />

      {/* Camera QR Scanner Modal (APK + Mobile Browser) */}
      <QrScannerDialog
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onScanned={handleQrScanned}
      />

      {/* Camera Timestamp Modal (APK Only, or ?preview=timestamp) */}
      {(isNative || previewTimestampCamera) && (
        <TimestampCameraDialog
          open={timestampCameraOpen}
          targetName={activeTargetName}
          onClose={() => setTimestampCameraOpen(false)}
          onSendFile={(file) => handleUploadFiles([file])}
          onNotify={notify}
        />
      )}

      {/* Toast Live Region */}
      <div className="toast-region" role="region" aria-label="Notifikasi" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className="toast-item">
            <span>{toast.text}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
