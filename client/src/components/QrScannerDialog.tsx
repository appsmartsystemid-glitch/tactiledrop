import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Camera, ImagePlus, RefreshCw, ScanLine, X } from 'lucide-react';
import { parseJoinQrPayload, type ParsedJoinQrPayload } from '../lib/format';

interface QrScannerDialogProps {
  open: boolean;
  onClose: () => void;
  onScanned: (payload: ParsedJoinQrPayload) => void;
}

interface BarcodeDetectorLike {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
}

declare global {
  interface Window {
    BarcodeDetector?: new (options?: { formats?: string[] }) => BarcodeDetectorLike;
  }
}

async function detectWithTimeout(
  detector: BarcodeDetectorLike,
  canvas: HTMLCanvasElement,
  timeoutMs = 120
): Promise<{ ok: boolean; value: string | null }> {
  let timer: number | null = null;
  try {
    const results = await Promise.race([
      detector.detect(canvas),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error('BarcodeDetector timeout')), timeoutMs);
      })
    ]);
    const hit = results.find((item) => typeof item.rawValue === 'string' && item.rawValue.trim());
    return { ok: true, value: hit?.rawValue?.trim() || null };
  } catch {
    return { ok: false, value: null };
  } finally {
    if (timer !== null) window.clearTimeout(timer);
  }
}

async function decodeQrFromCanvas(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  detector: BarcodeDetectorLike | null,
  attemptBoth = true,
  onDetectorFailed?: () => void
): Promise<string | null> {
  if (detector) {
    const detected = await detectWithTimeout(detector, canvas);
    if (detected.value) return detected.value;
    if (!detected.ok) onDetectorFailed?.();
  }

  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const code = jsQR(imageData.data, imageData.width, imageData.height, {
    inversionAttempts: attemptBoth ? 'attemptBoth' : 'dontInvert'
  });
  return code?.data?.trim() || null;
}

export function QrScannerDialog({ open, onClose, onScanned }: QrScannerDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const captureInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);
  const onScannedRef = useRef(onScanned);
  onCloseRef.current = onClose;
  onScannedRef.current = onScanned;

  const [cameraState, setCameraState] = useState<'idle' | 'starting' | 'live' | 'fallback'>('idle');
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [retryTick, setRetryTick] = useState(0);

  function stopCameraStream() {
    const stream = streamRef.current;
    if (stream) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    if (!open) {
      stopCameraStream();
      setCameraState('idle');
      return;
    }

    let cancelled = false;
    let scanTimer: number | null = null;
    let scanningFrame = false;

    let detector: BarcodeDetectorLike | null =
      typeof window !== 'undefined' && typeof window.BarcodeDetector === 'function'
        ? new window.BarcodeDetector({ formats: ['qr_code'] })
        : null;
    const disableDetector = () => {
      detector = null;
    };

    if (!canvasRef.current) {
      canvasRef.current = document.createElement('canvas');
    }

    async function startLiveCamera() {
      setErrorMessage('');
      const hasMediaApi = Boolean(navigator.mediaDevices?.getUserMedia);

      if (!hasMediaApi) {
        setCameraState('fallback');
        setStatusMessage(
          window.isSecureContext
            ? 'Browser ini belum mendukung kamera langsung. Gunakan tombol Buka Kamera di bawah.'
            : 'Browser membatasi kamera live di http:// lokal. Ketuk "Buka Kamera" di bawah untuk scan QR.'
        );
        return;
      }

      setCameraState('starting');
      setStatusMessage('Mengaktifkan kamera belakang...');

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1920 },
            height: { ideal: 1080 }
          },
          audio: false
        });

        if (cancelled) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }

        const [videoTrack] = stream.getVideoTracks();
        if (videoTrack && typeof videoTrack.applyConstraints === 'function') {
          try {
            await videoTrack.applyConstraints({
              advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet]
            });
          } catch {
            // Device does not expose manual continuous focus constraint
          }
        }

        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();

        if (cancelled) return;
        setCameraState('live');
        setStatusMessage('Arahkan kotak ke QR Code di layar perangkat lain');

        scanTimer = window.setInterval(async () => {
          if (cancelled || scanningFrame) return;
          const v = videoRef.current;
          const canvas = canvasRef.current;
          if (!v || !canvas || v.readyState < 2 || v.videoWidth === 0) return;

          scanningFrame = true;
          try {
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (!ctx) return;

            // Pass 1: Center 68% square ROI crop matching the reticle for sharp screen QR decoding
            const minSide = Math.min(v.videoWidth, v.videoHeight);
            const cropSize = Math.max(1, Math.round(minSide * 0.68));
            const cropX = Math.max(0, Math.round((v.videoWidth - cropSize) / 2));
            const cropY = Math.max(0, Math.round((v.videoHeight - cropSize) / 2));
            const roiDim = Math.min(720, cropSize);
            canvas.width = roiDim;
            canvas.height = roiDim;
            ctx.drawImage(v, cropX, cropY, cropSize, cropSize, 0, 0, roiDim, roiDim);

            let raw = await decodeQrFromCanvas(canvas, ctx, detector, true, disableDetector);

            // Pass 2: Full frame fallback when QR fills more or sits slightly off-center
            if (!raw) {
              const maxDim = 960;
              const scale = Math.min(1, maxDim / Math.max(v.videoWidth, v.videoHeight));
              canvas.width = Math.max(1, Math.round(v.videoWidth * scale));
              canvas.height = Math.max(1, Math.round(v.videoHeight * scale));
              ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
              raw = await decodeQrFromCanvas(canvas, ctx, detector, true, disableDetector);
            }

            if (!raw) return;

            const parsed = parseJoinQrPayload(raw);
            if (parsed) {
              stopCameraStream();
              onScannedRef.current(parsed);
              onCloseRef.current();
            } else {
              setErrorMessage('QR terbaca, namun bukan alamat/kode ruang HayyanDrop yang valid.');
            }
          } finally {
            scanningFrame = false;
          }
        }, 160);
      } catch (err) {
        if (cancelled) return;
        setCameraState('fallback');
        const msg =
          err instanceof DOMException && err.name === 'NotAllowedError'
            ? 'Izin kamera ditolak. Izinkan kamera atau gunakan tombol "Buka Kamera" di bawah.'
            : 'Kamera live tidak tersedia. Gunakan tombol "Buka Kamera" di bawah.';
        setStatusMessage(msg);
      }
    }

    void startLiveCamera();

    return () => {
      cancelled = true;
      if (scanTimer !== null) window.clearInterval(scanTimer);
      stopCameraStream();
    };
  }, [open, retryTick]);

  async function handleImagePicked(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setErrorMessage('');
    setStatusMessage('Membaca QR Code dari foto...');

    let bitmap: ImageBitmap | null = null;
    let imgUrl: string | null = null;
    try {
      let source: CanvasImageSource;
      let srcWidth: number;
      let srcHeight: number;

      if (typeof createImageBitmap === 'function') {
        try {
          bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
        } catch {
          bitmap = await createImageBitmap(file);
        }
        source = bitmap;
        srcWidth = bitmap.width;
        srcHeight = bitmap.height;
      } else {
        imgUrl = URL.createObjectURL(file);
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Gagal memuat gambar QR.'));
          el.src = imgUrl!;
        });
        source = img;
        srcWidth = img.naturalWidth;
        srcHeight = img.naturalHeight;
      }

      const canvas = canvasRef.current ?? document.createElement('canvas');
      canvasRef.current = canvas;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Canvas tidak tersedia.');

      const detector =
        typeof window.BarcodeDetector === 'function'
          ? new window.BarcodeDetector({ formats: ['qr_code'] })
          : null;

      // Pass 1: Full frame up to 1600px
      const maxDim = 1600;
      const scale = Math.min(1, maxDim / Math.max(srcWidth, srcHeight));
      canvas.width = Math.max(1, Math.round(srcWidth * scale));
      canvas.height = Math.max(1, Math.round(srcHeight * scale));
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height);

      let raw = await decodeQrFromCanvas(canvas, ctx, detector, true);

      // Pass 2: Center 62% crop at high detail if QR was small inside frame
      if (!raw) {
        const cropW = Math.max(1, Math.round(srcWidth * 0.62));
        const cropH = Math.max(1, Math.round(srcHeight * 0.62));
        const cropX = Math.round((srcWidth - cropW) / 2);
        const cropY = Math.round((srcHeight - cropH) / 2);
        const cropScale = Math.min(1, 1400 / Math.max(cropW, cropH));
        canvas.width = Math.max(1, Math.round(cropW * cropScale));
        canvas.height = Math.max(1, Math.round(cropH * cropScale));
        ctx.drawImage(source, cropX, cropY, cropW, cropH, 0, 0, canvas.width, canvas.height);
        raw = await decodeQrFromCanvas(canvas, ctx, detector, true);
      }

      if (!raw) {
        setErrorMessage('QR Code tidak terdeteksi di foto. Dekatkan kamera ke QR lalu coba lagi.');
        setStatusMessage('Silakan coba foto ulang QR Code');
        return;
      }

      const parsed = parseJoinQrPayload(raw);
      if (!parsed) {
        setErrorMessage('QR terbaca, namun bukan link atau kode ruang HayyanDrop yang valid.');
        return;
      }

      stopCameraStream();
      onScanned(parsed);
      onClose();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Gagal membaca foto QR.');
    } finally {
      bitmap?.close?.();
      if (imgUrl) URL.revokeObjectURL(imgUrl);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="tactile-dialog qr-scanner-dialog"
      aria-labelledby="qr-scanner-title"
      onCancel={(e) => {
        e.preventDefault();
        stopCameraStream();
        onClose();
      }}
      onClose={() => {
        stopCameraStream();
        if (open) onClose();
      }}
    >
      <div className="scanner-head">
        <h2 id="qr-scanner-title" className="dialog-title" style={{ margin: 0 }}>
          <ScanLine size={18} style={{ verticalAlign: 'text-bottom', marginRight: '7px' }} aria-hidden="true" />
          Scan QR HayyanDrop
        </h2>
        <button
          type="button"
          className="btn btn-icon"
          onClick={() => {
            stopCameraStream();
            onClose();
          }}
          aria-label="Tutup kamera scan"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      {/* Camera Viewfinder Frame */}
      <div className={`scanner-frame ${cameraState === 'live' ? 'is-live' : ''}`}>
        <video
          ref={videoRef}
          className="scanner-video"
          playsInline
          muted
          autoPlay
          style={{ display: cameraState === 'live' ? 'block' : 'none' }}
        />

        {cameraState !== 'live' && (
          <div className="scanner-placeholder">
            <Camera size={34} style={{ color: 'var(--accent-primary)' }} aria-hidden="true" />
            <p className="scanner-status-text">{statusMessage}</p>
          </div>
        )}

        {/* Corner Reticle Brackets */}
        <div className="scanner-reticle" aria-hidden="true">
          <span className="reticle-corner tl" />
          <span className="reticle-corner tr" />
          <span className="reticle-corner bl" />
          <span className="reticle-corner br" />
          {cameraState === 'live' && <span className="reticle-beam" />}
        </div>
      </div>

      {cameraState === 'live' && (
        <p className="panel-kicker" style={{ textAlign: 'center', margin: '10px 0 0' }}>
          {statusMessage}
        </p>
      )}

      {errorMessage && (
        <p className="scanner-error" role="alert">
          {errorMessage}
        </p>
      )}

      <input
        ref={captureInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="visually-hidden"
        onChange={handleImagePicked}
        aria-label="Ambil foto QR menggunakan kamera HP"
      />
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*"
        className="visually-hidden"
        onChange={handleImagePicked}
        aria-label="Pilih foto QR dari galeri"
      />

      <div className="scanner-actions">
        <button
          type="button"
          className={`btn ${cameraState === 'live' ? 'btn-subtle' : 'btn-primary'}`}
          onClick={() => captureInputRef.current?.click()}
        >
          <Camera size={15} aria-hidden="true" />
          Buka Kamera
        </button>
        <button
          type="button"
          className="btn btn-subtle"
          onClick={() => galleryInputRef.current?.click()}
        >
          <ImagePlus size={15} aria-hidden="true" />
          Galeri
        </button>
        {cameraState === 'fallback' && (
          <button
            type="button"
            className="btn btn-icon"
            onClick={() => setRetryTick((t) => t + 1)}
            aria-label="Coba aktifkan kamera live lagi"
            title="Coba aktifkan kamera live lagi"
          >
            <RefreshCw size={15} aria-hidden="true" />
          </button>
        )}
      </div>
    </dialog>
  );
}
