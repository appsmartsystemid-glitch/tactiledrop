import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FileUp,
  Laptop,
  Lock,
  MessageSquareText,
  Moon,
  Power,
  QrCode,
  ScanLine,
  ShieldCheck,
  Sun,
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
  type ParsedJoinQrPayload
} from './lib/format';
import {
  isCapacitorNative,
  scanNativePeers,
  startNativeHost,
  stopNativeHost
} from './lib/nativeBridge';
import { FolderBrowserDialog } from './components/FolderBrowserDialog';
import { PairingDock } from './components/PairingDock';
import { QrScannerDialog } from './components/QrScannerDialog';
import { RadarPanel, type SelectedTarget } from './components/RadarPanel';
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
      return localStorage.getItem('tactiledrop-hub-url') || 'http://192.168.1.10:4747';
    }
    return window.location.origin;
  });

  const [token, setToken] = useState<string | null>(() => {
    try {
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

  // Unified tab state: workspaceTab controls right panel (Files | WA Text), mobileTab also supports 'connect'
  const [workspaceTab, setWorkspaceTab] = useState<'files' | 'text'>('files');
  const [mobileTab, setMobileTab] = useState<'files' | 'text' | 'connect'>('files');

  const [nativeRunning, setNativeRunning] = useState(false);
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
  const [lanNoticeDismissed, setLanNoticeDismissed] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem('tactiledrop-lan-notice-dismissed') === '1';
    } catch {
      return false;
    }
  });
  const [hubUrlInput, setHubUrlInput] = useState(baseUrl);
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

  const loadHub = useCallback(async () => {
    try {
      const info = await fetchServerInfo(baseUrl, token);
      if (info.hostToken && !token) {
        setToken(info.hostToken);
        try {
          sessionStorage.setItem('tactiledrop-token', info.hostToken);
        } catch {
          // Ignore
        }
      }
      setServerInfo(info);
      setFiles(info.files);
      setClips(info.textClips);

      if (info.isHost) {
        setMyName(info.deviceName);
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

      if (!info.isHost && info.requirePin && !token) {
        const urlPin = new URLSearchParams(window.location.search).get('pin');
        if (urlPin) {
          try {
            const verified = await verifyPairingPin(
              baseUrl,
              urlPin,
              myName,
              detectClientPlatform()
            );
            setToken(verified.token);
            sessionStorage.setItem('tactiledrop-token', verified.token);
            window.history.replaceState({}, '', window.location.pathname);
            notify('Terhubung otomatis lewat QR Code!');
            return;
          } catch {
            // Fall back to manual PIN dialog
          }
        }
        if (pinDialogRef.current && !pinDialogRef.current.open) {
          pinDialogRef.current.showModal();
        }
      }
    } catch (err) {
      if (isNative) {
        const peers = await scanNativePeers();
        if (peers.length > 0) {
          setServerInfo((prev) =>
            prev
              ? { ...prev, radarPeers: peers }
              : {
                  protocol: 'tactiledrop/1',
                  deviceId: clientId,
                  deviceName: myName,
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
  }, [baseUrl, clientId, isNative, myName, notify, token]);

  useEffect(() => {
    loadHub();
  }, [loadHub]);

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
    if (!serverInfo) return;
    if (!serverInfo.isHost && serverInfo.requirePin && !token) return;

    const wsProtocol = baseUrl.startsWith('https') ? 'wss' : 'ws';
    const hostPart = baseUrl.replace(/^https?:\/\//, '');
    const params = new URLSearchParams({
      clientId,
      name: myName,
      platform: detectClientPlatform()
    });
    if (token) params.set('token', token);

    const ws = new WebSocket(`${wsProtocol}://${hostPart}/ws?${params.toString()}`);

    ws.onopen = () => setWsConnected(true);
    ws.onclose = () => setWsConnected(false);
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data) as { event: string; payload: any };
        if (msg.event === 'state_sync') {
          setServerInfo((prev) =>
            prev
              ? {
                  ...prev,
                  radarPeers: msg.payload.radarPeers ?? prev.radarPeers,
                  webPeers: msg.payload.webPeers ?? prev.webPeers
                }
              : prev
          );
          setFiles(msg.payload.files ?? []);
          setClips(msg.payload.textClips ?? []);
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
      ws.close();
    };
  }, [baseUrl, clientId, myName, notify, serverInfo?.isHost, serverInfo?.requirePin, token]);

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
      setToken(res.token);
      sessionStorage.setItem('tactiledrop-token', res.token);
      pinDialogRef.current?.close();
      setPinInput('');
      notify('Perangkat berhasil dipasangkan!');
      await loadHub();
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

  async function handleUploadFiles(picked: File[]) {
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
            return;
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
      notify(`${picked.length} file berhasil dikirim.`);
      await loadHub();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Gagal mengirim file.');
    } finally {
      setWaitingApproval(false);
      setUploading(false);
      setUploadProgress(null);
    }
  }

  async function handleSendText(text: string) {
    setSendingText(true);
    try {
      if (selectedTarget.kind === 'native-peer' && selectedTarget.url) {
        if (serverInfo?.isHost) {
          await pushToNativePeer({
            baseUrl,
            peerUrl: selectedTarget.url,
            text,
            senderName: myName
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
      notify('Teks WA terkirim.');
      await loadHub();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Gagal mengirim teks.');
    } finally {
      setSendingText(false);
    }
  }

  async function handleDeleteFile(id: string) {
    try {
      await deleteTransferItem(baseUrl, token, 'file', id);
      setFiles((prev) => prev.filter((f) => f.id !== id));
    } catch {
      notify('Gagal menghapus file.');
    }
  }

  async function handleDeleteClip(id: string) {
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
      const updated = await updateHostSettings(baseUrl, {
        requirePin: !serverInfo.requirePin
      });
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
      const result = await pickHostFolder(baseUrl);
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
      const updated = await updateHostSettings(baseUrl, { downloadDir: targetPath });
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
      await openHostFolder(baseUrl);
    } catch {
      notify('Gagal membuka folder di Explorer.');
    }
  }

  async function handleToggleAskBeforeReceive() {
    if (!serverInfo?.isHost) return;
    try {
      const updated = await updateHostSettings(baseUrl, {
        askBeforeReceive: !serverInfo.askBeforeReceive
      });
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
      const res = await acceptTransferApproval(baseUrl, activeApproval.id, approvalDir);
      setServerInfo((prev) => (prev ? { ...prev, downloadDir: res.downloadDir } : prev));
      setApprovalQueue((prev) => prev.filter((a) => a.id !== activeApproval.id));
      notify(`Menerima file ke ${res.downloadDir}`);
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
      await declineTransferApproval(baseUrl, activeApproval.id);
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
      await stopNativeHost();
      setNativeRunning(false);
      notify('Receiver offline HP dimatikan.');
      return;
    }
    const status = await startNativeHost(myName);
    if (status?.running) {
      setNativeRunning(true);
      const localHub = `http://127.0.0.1:${status.port}`;
      setBaseUrl(localHub);
      notify(`Receiver HP aktif di ${status.localIp}:${status.port}`);
    } else {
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

  function handleConnectSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = hubUrlInput.trim().replace(/\/+$/, '');
    if (!/^https?:\/\/.+/.test(trimmed)) return;
    setBaseUrl(trimmed);
    setToken(null);
    localStorage.setItem('tactiledrop-hub-url', trimmed);
    connectDialogRef.current?.close();
    notify(`Menghubungkan ke ${trimmed}`);
  }

  async function handleQrScanned(payload: ParsedJoinQrPayload) {
    setBaseUrl(payload.hubUrl);
    setHubUrlInput(payload.hubUrl);
    try {
      localStorage.setItem('tactiledrop-hub-url', payload.hubUrl);
    } catch {
      // Ignore storage error
    }

    if (payload.pin) {
      try {
        const verified = await verifyPairingPin(
          payload.hubUrl,
          payload.pin,
          myName,
          detectClientPlatform()
        );
        setToken(verified.token);
        try {
          sessionStorage.setItem('tactiledrop-token', verified.token);
        } catch {
          // Ignore storage error
        }
        selectTab('files');
        notify('Terhubung otomatis lewat Scan QR!');
        return;
      } catch {
        // Fall through to clear old token and prompt PIN if needed
      }
    }

    setToken(null);
    try {
      sessionStorage.removeItem('tactiledrop-token');
    } catch {
      // Ignore
    }
    selectTab('files');
    notify(`Menghubungkan ke ${payload.hubUrl}`);
  }

  const peerCount = (serverInfo?.radarPeers.length ?? 0) + (serverInfo?.webPeers.length ?? 0);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-lockup">
          <div className="brand-mark brand-mark-svg" aria-hidden="true">
            <img src="/icon.svg" alt="" width={34} height={34} />
          </div>
          <div className="brand-title-row">
            <h1 className="brand-title">HayyanDrop</h1>
            <span className={`status-pill ${wsConnected ? 'live' : ''}`}>
              <span className="status-dot" aria-hidden="true" />
              {wsConnected
                ? peerCount > 0
                  ? `${peerCount} terhubung`
                  : 'Siap'
                : 'Menghubungkan'}
            </span>
          </div>
        </div>

        <div className="topbar-controls">
          {(!serverInfo?.isHost || isNative) && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setScannerOpen(true)}
              aria-label="Scan QR Code dengan kamera"
            >
              <ScanLine size={14} aria-hidden="true" />
              <span>Scan QR</span>
            </button>
          )}

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => connectDialogRef.current?.showModal()}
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

      {/* Reassuring local-network notice for non-localhost mobile/client browsers */}
      {serverInfo && !serverInfo.isHost && !isNative && !lanNoticeDismissed && (
        <div className="lan-trust-banner" role="note" aria-label="Informasi keamanan koneksi lokal">
          <div className="lan-trust-icon" aria-hidden="true">
            <ShieldCheck size={16} />
          </div>
          <p className="lan-trust-text">
            <strong>Jalur Lokal Offline</strong> — File dikirim langsung lewat Wi-Fi/Hotspot tanpa
            lewat internet. Label <em>“Tidak aman”</em> dari browser muncul normal untuk alamat IP
            lokal (<code>http://</code>).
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
          {files.length > 0 && <span className="seg-count mono">{files.length}</span>}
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
          {clips.length > 0 && <span className="seg-count mono">{clips.length}</span>}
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
        {/* Left Column: Unified Connection & QR Panel */}
        <section
          className={`panel ${mobileTab !== 'connect' ? 'hide-on-mobile-inactive' : ''}`}
          aria-label="Koneksi dan perangkat"
        >
          <RadarPanel
            hostName={serverInfo?.deviceName ?? 'HayyanDrop Hub'}
            isHost={Boolean(serverInfo?.isHost)}
            isNativeApp={isNative}
            nativeRunning={nativeRunning}
            radarPeers={serverInfo?.radarPeers ?? []}
            webPeers={serverInfo?.webPeers ?? []}
            selectedTarget={selectedTarget}
            onSelectTarget={(target) => {
              if (
                isNative &&
                !nativeRunning &&
                target.kind === 'native-peer' &&
                target.url &&
                target.url !== baseUrl
              ) {
                setBaseUrl(target.url);
                setHubUrlInput(target.url);
                setToken(null);
                try {
                  localStorage.setItem('tactiledrop-hub-url', target.url);
                } catch {
                  // Ignore
                }
                selectTab('files');
                notify(`Menghubungkan ke ${target.name}...`);
                return;
              }
              setSelectedTarget(target);
              selectTab('files');
            }}
            onRefresh={loadHub}
            onToggleNativeHost={handleToggleNativeHost}
            onOpenConnectDialog={() => connectDialogRef.current?.showModal()}
            onOpenQrScanner={() => setScannerOpen(true)}
          />

          <hr className="section-divider" />

          <PairingDock
            lanAddresses={serverInfo?.lanAddresses ?? []}
            pairingPin={serverInfo?.pairingPin}
            requirePin={Boolean(serverInfo?.requirePin)}
            isHost={Boolean(serverInfo?.isHost)}
            onTogglePinLock={handleTogglePinLock}
            onNotify={notify}
          />
        </section>

        {/* Right Column: Clean Segmented Workspace (File & Media | Teks WA) */}
        <section
          className={`panel ${mobileTab === 'connect' ? 'hide-on-mobile-inactive' : ''}`}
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
                {files.length > 0 && <span className="seg-count mono">{files.length}</span>}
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
                {clips.length > 0 && <span className="seg-count mono">{clips.length}</span>}
              </button>
            </div>

            <span className="panel-kicker">
              Tujuan: <strong>{selectedTarget.name}</strong>
            </span>
          </div>

          {workspaceTab === 'files' ? (
            <TransferStage
              files={files}
              targetName={selectedTarget.name}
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
              fileInputRef={fileInputRef}
              mediaInputRef={mediaInputRef}
            />
          ) : (
            <WaClipboardCard
              clips={clips}
              targetName={selectedTarget.name}
              sending={sendingText}
              onSendText={handleSendText}
              onDeleteClip={handleDeleteClip}
              onNotify={notify}
            />
          )}
        </section>
      </main>

      {/* PIN Verification Native Modal */}
      <dialog ref={pinDialogRef} className="tactile-dialog" aria-labelledby="pin-dialog-title">
        <h2 id="pin-dialog-title" className="dialog-title">
          <Lock size={17} style={{ verticalAlign: 'text-bottom', marginRight: '6px' }} aria-hidden="true" />
          Masukkan PIN Pairing
        </h2>
        <p className="panel-kicker">
          Ketik 6-digit PIN yang tampil di layar Desktop (atau scan QR Code).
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
            const updated = await updateHostSettings(baseUrl, { downloadDir: chosenPath });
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
