import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, QrCode, ShieldCheck } from 'lucide-react';
import type { LanAddress } from '../lib/api';
import { copyTextSafely } from '../lib/format';

interface PairingDockProps {
  lanAddresses: LanAddress[];
  pairingPin?: string;
  requirePin: boolean;
  isHost: boolean;
  onTogglePinLock: () => void;
  onNotify: (msg: string) => void;
}

export function PairingDock({
  lanAddresses,
  pairingPin,
  requirePin,
  isHost,
  onTogglePinLock,
  onNotify
}: PairingDockProps) {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copiedUrl, setCopiedUrl] = useState(false);

  const activeLan = lanAddresses[selectedIdx] ?? lanAddresses[0];
  const joinUrl = activeLan?.joinUrl ?? window.location.origin;

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(joinUrl, {
      margin: 1,
      width: 240,
      color: { dark: '#191816', light: '#FAF9F6' }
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
  }, [joinUrl]);

  async function handleCopyUrl() {
    const ok = await copyTextSafely(joinUrl);
    if (ok) {
      setCopiedUrl(true);
      onNotify('Link koneksi lokal disalin.');
      setTimeout(() => setCopiedUrl(false), 1800);
    } else {
      onNotify('Gagal menyalin otomatis. Salin link dari kotak alamat.');
    }
  }

  return (
    <section className="panel" aria-labelledby="qr-heading">
      <div className="panel-head">
        <div>
          <h2 id="qr-heading" className="panel-title">
            <QrCode size={18} aria-hidden="true" />
            Scan QR dari HP (Tanpa Internet)
          </h2>
          <span className="panel-kicker">
            Pastikan HP & Desktop berada di Wi-Fi atau Hotspot yang sama
          </span>
        </div>
        {isHost && (
          <button
            type="button"
            className="btn"
            onClick={onTogglePinLock}
            aria-pressed={requirePin}
          >
            <ShieldCheck size={16} aria-hidden="true" />
            {requirePin ? 'PIN Aktif' : 'PIN Mati'}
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

        <div style={{ minWidth: 0, width: '100%' }}>
          {lanAddresses.length > 1 && (
            <div style={{ marginBottom: '8px' }}>
              <label
                htmlFor="lan-interface-select"
                className="panel-kicker"
                style={{ display: 'block', marginBottom: '4px' }}
              >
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

          {pairingPin && requirePin && (
            <div>
              <span className="panel-kicker" style={{ display: 'block' }}>
                PIN Pairing Otomatis (Sudah tertanam di QR)
              </span>
              <div className="pin-box">
                <span className="pin-digits mono">{pairingPin}</span>
              </div>
            </div>
          )}

          <div className="panel-kicker mono" style={{ wordBreak: 'break-all', marginBottom: '10px' }}>
            {joinUrl}
          </div>

          <button type="button" className="btn btn-subtle" onClick={handleCopyUrl}>
            {copiedUrl ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
            {copiedUrl ? 'Tersalin' : 'Salin Alamat Lokal'}
          </button>
        </div>
      </div>
    </section>
  );
}
