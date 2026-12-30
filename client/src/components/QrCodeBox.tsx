import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Maximize2, X } from 'lucide-react';

interface QrCodeBoxProps {
  value: string;
  alt: string;
  caption?: string;
}

export function QrCodeBox({ value, alt, caption }: QrCodeBoxProps) {
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [zoomOpen, setZoomOpen] = useState(false);
  const zoomDialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!value) {
      setQrDataUrl('');
      return;
    }
    let active = true;
    QRCode.toDataURL(value, {
      margin: 2,
      width: 512,
      errorCorrectionLevel: 'M',
      color: { dark: '#000000', light: '#FFFFFF' }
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
  }, [value]);

  useEffect(() => {
    const dialog = zoomDialogRef.current;
    if (!dialog) return;
    if (zoomOpen && !dialog.open) {
      dialog.showModal();
    } else if (!zoomOpen && dialog.open) {
      dialog.close();
    }
  }, [zoomOpen]);

  return (
    <>
      <button
        type="button"
        className="qr-frame qr-frame-btn"
        onClick={() => {
          if (qrDataUrl) setZoomOpen(true);
        }}
        disabled={!qrDataUrl}
        aria-label="Perbesar QR Code agar lebih mudah discan"
        title="Ketuk untuk memperbesar QR Code"
      >
        {qrDataUrl ? (
          <>
            <img src={qrDataUrl} alt={alt} className="qr-img" />
            <span className="qr-zoom-badge" aria-hidden="true">
              <Maximize2 size={11} />
            </span>
          </>
        ) : (
          <span className="panel-kicker">Membuat QR...</span>
        )}
      </button>

      <dialog
        ref={zoomDialogRef}
        className="tactile-dialog qr-zoom-dialog"
        aria-labelledby="qr-zoom-title"
        onCancel={(e) => {
          e.preventDefault();
          setZoomOpen(false);
        }}
        onClick={(e) => {
          if (e.target === zoomDialogRef.current) {
            setZoomOpen(false);
          }
        }}
        onClose={() => {
          if (zoomOpen) setZoomOpen(false);
        }}
      >
        <div className="scanner-head">
          <h2 id="qr-zoom-title" className="dialog-title" style={{ margin: 0 }}>
            Scan QR Code
          </h2>
          <button
            type="button"
            className="btn btn-icon"
            onClick={() => setZoomOpen(false)}
            aria-label="Tutup tampilan perbesar QR"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="qr-zoom-stage">
          {qrDataUrl && <img src={qrDataUrl} alt={alt} className="qr-img qr-zoom-img" />}
        </div>

        {caption && (
          <p className="panel-kicker mono qr-zoom-caption">{caption}</p>
        )}
      </dialog>
    </>
  );
}
