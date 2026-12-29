import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, Globe, Laptop, RefreshCw, Share2, Smartphone, Users } from 'lucide-react';
import type { OnlinePeer } from '../lib/onlineBridge';
import { copyTextSafely, formatOnlineRoomInviteText, normalizeRoomCode } from '../lib/format';
import { shareTextToWhatsApp } from '../lib/nativeBridge';

interface OnlinePanelProps {
  roomCode: string;
  status: 'connecting' | 'connected' | 'disconnected';
  peers: OnlinePeer[];
  selectedPeerId: string | null;
  localLanOrigin?: string | null;
  onSelectPeer: (peerId: string | null) => void;
  onJoinRoom: (roomCode: string) => void;
  onCreateNewRoom: () => void;
  onNotify: (msg: string) => void;
}

function PlatformIcon({ platform }: { platform: string }) {
  if (platform === 'android' || platform === 'ios') {
    return <Smartphone size={16} aria-hidden="true" />;
  }
  return <Laptop size={16} aria-hidden="true" />;
}

export function OnlinePanel({
  roomCode,
  status,
  peers,
  selectedPeerId,
  localLanOrigin,
  onSelectPeer,
  onJoinRoom,
  onCreateNewRoom,
  onNotify
}: OnlinePanelProps) {
  const [joinDraft, setJoinDraft] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);

  const publicAppUrl = (
    (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_PUBLIC_APP_URL ?? ''
  )
    .trim()
    .replace(/\/+$/, '');
  const safeLanOrigin =
    localLanOrigin && !localLanOrigin.includes('127.0.0.1') && !localLanOrigin.includes('localhost')
      ? localLanOrigin.replace(/\/+$/, '')
      : '';
  const onlineQrPayload = publicAppUrl
    ? `${publicAppUrl}/?online=${roomCode}`
    : typeof window !== 'undefined' && window.location.protocol === 'https:'
      ? `${window.location.origin}/?online=${roomCode}`
      : safeLanOrigin
        ? `${safeLanOrigin}/?online=${roomCode}`
        : `hayyandrop://online?room=${roomCode}`;

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(onlineQrPayload, {
      margin: 4,
      width: 480,
      errorCorrectionLevel: 'M',
      color: { dark: '#111111', light: '#FFFFFF' }
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [onlineQrPayload]);

  async function handleCopyCode() {
    const ok = await copyTextSafely(roomCode);
    if (ok) {
      setCopiedCode(true);
      onNotify(`Kode ruang ${roomCode} disalin.`);
      setTimeout(() => setCopiedCode(false), 1800);
    } else {
      onNotify('Gagal menyalin otomatis.');
    }
  }

  async function handleShareRoomToWhatsApp() {
    try {
      const invite = formatOnlineRoomInviteText(roomCode, onlineQrPayload);
      const res = await shareTextToWhatsApp(invite);
      if (res.mode === 'web') {
        onNotify('Membuka WhatsApp untuk membagikan kode ruang.');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal membagikan ke WhatsApp.');
    }
  }

  function handleJoinSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = normalizeRoomCode(joinDraft);
    if (!/^[A-Z0-9-]{4,12}$/.test(cleaned)) {
      onNotify('Masukkan 4–12 huruf/angka kode ruang.');
      return;
    }
    onJoinRoom(cleaned);
    setJoinDraft('');
  }

  return (
    <>
      <div aria-labelledby="online-peers-heading">
        <div className="panel-head">
          <div className="panel-head-text">
            <h2 id="online-peers-heading" className="panel-title">
              <Globe size={16} aria-hidden="true" />
              Tujuan Kirim
            </h2>
            <span className="panel-kicker">
              {status === 'connected'
                ? peers.length > 0
                  ? `${peers.length} perangkat di ruang ini`
                  : 'Menunggu perangkat lain bergabung'
                : status === 'connecting'
                  ? 'Menghubungkan...'
                  : 'Koneksi terputus'}
            </span>
          </div>
        </div>

        <ul className="peer-list" aria-label="Daftar perangkat di ruang online">
          <li>
            <button
              type="button"
              className="peer-item"
              aria-pressed={selectedPeerId === null}
              onClick={() => onSelectPeer(null)}
            >
              <div className="peer-meta">
                <div className="peer-avatar">
                  <Users size={16} aria-hidden="true" />
                </div>
                <div className="peer-text">
                  <div className="peer-name">Semua di Ruang ({roomCode})</div>
                  <div className="peer-sub">Kirim ke semua perangkat yang bergabung</div>
                </div>
              </div>
              <span className={`status-pill ${status === 'connected' ? 'live' : ''}`}>
                <span className="status-dot" aria-hidden="true" />
                {status === 'connected' ? 'Online' : 'Menghubungkan'}
              </span>
            </button>
          </li>

          {peers.map((peer) => (
            <li key={peer.id}>
              <button
                type="button"
                className="peer-item"
                aria-pressed={selectedPeerId === peer.id}
                onClick={() => onSelectPeer(peer.id)}
              >
                <div className="peer-meta">
                  <div className="peer-avatar">
                    <PlatformIcon platform={peer.platform} />
                  </div>
                  <div className="peer-text">
                    <div className="peer-name">{peer.name}</div>
                    <div className="peer-sub">
                      {peer.p2pReady ? 'Terhubung langsung' : 'Siap menerima'}
                    </div>
                  </div>
                </div>
                <span className={`status-pill ${peer.p2pReady ? 'live' : ''}`}>
                  {peer.p2pReady ? 'P2P' : 'Online'}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>

      <div className="qr-card" aria-labelledby="online-room-heading">
        <div className="panel-head">
          <div className="panel-head-text">
            <h2 id="online-room-heading" className="panel-title">
              Ruang Online
            </h2>
            <span className="panel-kicker">
              {onlineQrPayload.startsWith('https://')
                ? 'Scan lewat Kamera HP, Google Lens, atau Scan QR HayyanDrop'
                : onlineQrPayload.startsWith('http://')
                  ? 'Scan lewat Kamera HP (satu Wi-Fi) atau Scan QR di APK HayyanDrop'
                  : 'Buka HayyanDrop di HP lalu Scan QR atau ketik kode ruang'}
            </span>
          </div>
          <button
            type="button"
            className="btn btn-icon"
            onClick={onCreateNewRoom}
            title="Buat kode ruang baru"
            aria-label="Buat kode ruang baru"
          >
            <RefreshCw size={15} aria-hidden="true" />
          </button>
        </div>

        <div className="qr-dock">
          <div className="qr-frame">
            {qrDataUrl ? (
              <img src={qrDataUrl} alt={`QR Ruang Online ${roomCode}`} />
            ) : (
              <span className="panel-kicker">Membuat QR...</span>
            )}
          </div>

          <div className="qr-info">
            <div className="panel-kicker">Kode Ruang</div>
            <div className="pin-digits mono" style={{ marginBottom: '8px' }}>
              {roomCode}
            </div>
            <div className="qr-actions">
              <button type="button" className="btn btn-subtle btn-sm" onClick={handleCopyCode}>
                {copiedCode ? (
                  <Check size={14} aria-hidden="true" />
                ) : (
                  <Copy size={14} aria-hidden="true" />
                )}
                {copiedCode ? 'Tersalin' : 'Salin Kode'}
              </button>
              <button
                type="button"
                className="btn btn-subtle btn-sm"
                onClick={handleShareRoomToWhatsApp}
              >
                <Share2 size={14} aria-hidden="true" />
                Kirim ke WA
              </button>
            </div>
          </div>
        </div>

        <form className="online-join-form" onSubmit={handleJoinSubmit}>
          <label htmlFor="online-room-input" className="visually-hidden">
            Kode Ruang Online
          </label>
          <input
            id="online-room-input"
            type="text"
            className="dialog-input mono"
            style={{ margin: 0, flex: '1 1 140px' }}
            placeholder="Ketik kode ruang lain..."
            value={joinDraft}
            onChange={(e) => setJoinDraft(e.target.value.toUpperCase())}
            maxLength={12}
          />
          <button type="submit" className="btn btn-primary btn-sm">
            Gabung
          </button>
        </form>
      </div>
    </>
  );
}
