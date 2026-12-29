import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, ChevronDown, ChevronUp, Copy, QrCode, ShieldCheck } from 'lucide-react';
import type { LanAddress } from '../lib/api';
import { copyTextSafely } from '../lib/format';

interface PairingDockProps {
  lanAddresses: LanAddress[];
  pairingPin?: string;
  requirePin: boolean;
  isHost: boolean;
  isNativeApp?: boolean;
  nativeRunning?: boolean;
  onStartNativeReceiver?: () => void;
  onTogglePinLock: () => void;
  onNotify: (msg: string) => void;
}

export function PairingDock({
  lanAddresses,
  pairingPin,
  requirePin,
  isHost,
  isNativeApp = false,
  nativeRunning = false,
  onStartNativeReceiver,
  onTogglePinLock,
  onNotify
}: PairingDockProps) {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [clientExpanded, setClientExpanded] = useState(false);

  const activeLan = lanAddresses[selectedIdx] ?? lanAddresses[0];
  const joinUrl = activeLan?.joinUrl ?? '';
  const shouldRenderQrCard = (isHost || clientExpanded) && Boolean(joinUrl);

  useEffect(() => {
    if (!shouldRenderQrCard || !joinUrl) {
      setQrDataUrl('');
      return;
    }
    let active = true;
    QRCode.toDataURL(joinUrl, {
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
  }, [joinUrl, shouldRenderQrCard]);

  async function handleCopyUrl() {
    if (!joinUrl) return;
    const ok = await copyTextSafely(joinUrl);
    if (ok) {
      setCopiedUrl(true);
      onNotify('Link koneksi lokal disalin.');
      setTimeout(() => setCopiedUrl(false), 1800);
    } else {
      onNotify('Gagal menyalin otomatis.');
    }
  }

  if (!isHost) {
    if (!joinUrl) {
    return (
      <div className="qr-card" aria-labelledby="qr-heading">
        <h2 id="qr-heading" className="panel-title">
          <QrCode size={16} aria-hidden="true" />
          Scan QR dari HP Lain
        </h2>
        <p className="panel-kicker" style={{ margin: '8px 0 0' }}>
          {isNativeApp && !nativeRunning
            ? 'Nyalakan Receiver HP dan sambungkan Wi-Fi atau Hotspot untuk membuat QR Offline.'
            : 'Nyalakan Wi-Fi atau Hotspot untuk membuat QR Offline, atau gunakan Mode Online di atas.'}
        </p>
        {isNativeApp && !nativeRunning && onStartNativeReceiver && (
          <div style={{ marginTop: '10px' }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={onStartNativeReceiver}
            >
              <QrCode size={14} aria-hidden="true" />
              Nyalakan Receiver &amp; Buat QR
            </button>
          </div>
        )}
      </div>
    );
  }
    return (
      <div className="qr-client-toggle">
        <button
          type="button"
          className="btn btn-subtle btn-sm"
          onClick={() => setClientExpanded((v) => !v)}
          aria-expanded={clientExpanded}
        >
          <QrCode size={14} aria-hidden="true" />
          <span>Bagikan QR Hub</span>
          {clientExpanded ? (
            <ChevronUp size={14} aria-hidden="true" />
          ) : (
            <ChevronDown size={14} aria-hidden="true" />
          )}
        </button>

        {shouldRenderQrCard && (
          <div className="qr-card" style={{ marginTop: '10px' }} aria-labelledby="qr-heading">
            <div className="qr-dock">
              <div className="qr-frame">
                {qrDataUrl ? (
                  <img src={qrDataUrl} alt={`QR Code koneksi lokal untuk ${joinUrl}`} />
                ) : (
                  <span className="panel-kicker">Membuat QR...</span>
                )}
              </div>
              <div className="qr-info">
                <div className="panel-kicker mono qr-url-text">{joinUrl}</div>
                <button type="button" className="btn btn-subtle btn-sm" onClick={handleCopyUrl}>
                  {copiedUrl ? (
                    <Check size={14} aria-hidden="true" />
                  ) : (
                    <Copy size={14} aria-hidden="true" />
                  )}
                  {copiedUrl ? 'Tersalin' : 'Salin Link'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (!joinUrl) {
    return (
      <div className="qr-card" aria-labelledby="qr-heading">
        <h2 id="qr-heading" className="panel-title">
          <QrCode size={16} aria-hidden="true" />
          Scan QR dari HP Lain
        </h2>
        <p className="panel-kicker" style={{ margin: '8px 0 0' }}>
          Nyalakan Wi-Fi atau Hotspot untuk membuat QR Offline, atau gunakan Mode Online di atas.
        </p>
      </div>
    );
  }

  return (
    <div className="qr-card" aria-labelledby="qr-heading">
      <div className="panel-head">
        <div className="panel-head-text">
          <h2 id="qr-heading" className="panel-title">
            <QrCode size={16} aria-hidden="true" />
            Scan QR dari HP Lain
          </h2>
          <span className="panel-kicker">Buka di browser HP atau aplikasi</span>
        </div>
        {pairingPin !== undefined && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={onTogglePinLock}
            aria-pressed={requirePin}
          >
            <ShieldCheck size={14} aria-hidden="true" />
            {requirePin ? 'PIN On' : 'PIN Off'}
          </button>
        )}
      </div>

      <div className="qr-dock">
        <div className="qr-frame">
          {qrDataUrl ? (
            <img src={qrDataUrl} alt={`QR Code koneksi lokal untuk ${joinUrl}`} />
          ) : (
            <span className="panel-kicker">Membuat QR...</span>
          )}
        </div>

        <div className="qr-info">
          {pairingPin && requirePin && (
            <div style={{ marginBottom: '6px' }}>
              <div className="panel-kicker">PIN Pairing</div>
              <div className="pin-digits mono">{pairingPin}</div>
            </div>
          )}

          <div className="panel-kicker mono qr-url-text">{joinUrl}</div>

          <button type="button" className="btn btn-subtle btn-sm" onClick={handleCopyUrl}>
            {copiedUrl ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
            {copiedUrl ? 'Tersalin' : 'Salin Link'}
          </button>
        </div>
      </div>

      {lanAddresses.length > 1 && (
        <div>
          <label htmlFor="lan-interface-select" className="visually-hidden">
            Jalur Jaringan Lokal
          </label>
          <select
            id="lan-interface-select"
            className="lan-select mono"
            value={selectedIdx}
            onChange={(e) => setSelectedIdx(Number(e.target.value))}
          >
            {lanAddresses.map((lan, index) => (
              <option key={lan.address} value={index}>
                {lan.interfaceName} ({lan.address})
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}
