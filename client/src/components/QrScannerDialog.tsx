import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Camera, ImagePlus, RefreshCw, ScanLine, X, Zap } from 'lucide-react';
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
    BarcodeDetector?: (new (options?: { formats?: string[] }) => BarcodeDetectorLike) & {
      getSupportedFormats?: () => Promise<string[]>;
    };
  }
}

async function detectWithTimeout(
  detector: BarcodeDetectorLike,
  source: ImageBitmapSource,
  timeoutMs = 90
): Promise<{ ok: boolean; value: string | null }> {
  let timer: number | null = null;
  try {
    const results = await Promise.race([
      detector.detect(source),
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

function stretchImageDataContrast(data: Uint8ClampedArray): void {
  let minL = 255;
  let maxL = 0;
  for (let i = 0; i < data.length; i += 16) {
    const lum = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
    if (lum < minL) minL = lum;
    if (lum > maxL) maxL = lum;
  }
  const span = maxL - minL;
  if (span < 12 || (minL < 16 && maxL > 240)) return;
  const scale = 255 / span;
  for (let i = 0; i < data.length; i += 4) {
    const r = Math.min(255, Math.max(0, Math.round((data[i] - minL) * scale)));
    const g = Math.min(255, Math.max(0, Math.round((data[i + 1] - minL) * scale)));
    const b = Math.min(255, Math.max(0, Math.round((data[i + 2] - minL) * scale)));
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
  }
}

async function decodeQrFromCanvas(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  detector: BarcodeDetectorLike | null,
  attemptBoth = true,
  onDetectorFailed?: () => void,
  withContrastFallback = false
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
  if (code?.data?.trim()) return code.data.trim();

  if (withContrastFallback) {
    stretchImageDataContrast(imageData.data);
    const boosted = jsQR(imageData.data, imageData.width, imageData.height, {
      inversionAttempts: 'dontInvert'
    });
    if (boosted?.data?.trim()) return boosted.data.trim();
  }

  return null;
}

function waitForScannerVideoReady(video: HTMLVideoElement, timeoutMs = 2000): Promise<boolean> {
  if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let rafId = 0;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (rafId) window.cancelAnimationFrame(rafId);
      video.removeEventListener('loadeddata', check);
      video.removeEventListener('canplay', check);
      video.removeEventListener('playing', check);
      resolve(ok);
    };
    const check = () => {
      if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        finish(true);
      }
    };
    const poll = () => {
      if (settled) return;
      if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        finish(true);
        return;
      }
      rafId = window.requestAnimationFrame(poll);
    };
    video.addEventListener('loadeddata', check);
    video.addEventListener('canplay', check);
    video.addEventListener('playing', check);
    rafId = window.requestAnimationFrame(poll);
    const timer = window.setTimeout(
      () => finish(video.videoWidth > 0 && video.videoHeight > 0),
      timeoutMs
    );
  });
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
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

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
    setTorchSupported(false);
    setTorchOn(false);
  }

  async function toggleTorch() {
    const track = streamRef.current?.getVideoTracks()?.[0];
    if (!track || typeof track.applyConstraints !== 'function') return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet]
      });
      setTorchOn(next);
    } catch {
      // Ignore if torch constraint is rejected by device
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
    let handledResult = false;
    let detectorFailures = 0;

    let detector: BarcodeDetectorLike | null = null;
    const initDetector = async () => {
      if (typeof window === 'undefined' || typeof window.BarcodeDetector !== 'function') return;
      try {
        if (typeof window.BarcodeDetector.getSupportedFormats === 'function') {
          const formats = await window.BarcodeDetector.getSupportedFormats();
          if (!formats.includes('qr_code')) return;
        }
        detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      } catch {
        detector = null;
      }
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
      await initDetector();
      if (cancelled) return;

      const acquireStream = async (): Promise<MediaStream> => {
        try {
          return await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1280 },
              height: { ideal: 720 }
            },
            audio: false
          });
        } catch (firstErr) {
          if (firstErr instanceof DOMException && firstErr.name === 'NotAllowedError') {
            throw firstErr;
          }
          try {
            return await navigator.mediaDevices.getUserMedia({
              video: { facingMode: { ideal: 'environment' } },
              audio: false
            });
          } catch {
            return await navigator.mediaDevices.getUserMedia({
              video: true,
              audio: false
            });
          }
        }
      };

      try {
        const stream = await acquireStream();

        if (cancelled) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }

        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        try {
          await video.play();
        } catch {
          // autoPlay starts playback once metadata arrives
        }
        await waitForScannerVideoReady(video, 2000);
        if (cancelled) return;

        const [videoTrack] = stream.getVideoTracks();
        if (videoTrack) {
          try {
            const caps =
              typeof videoTrack.getCapabilities === 'function'
                ? (videoTrack.getCapabilities() as MediaTrackCapabilities & { torch?: boolean })
                : undefined;
            if (caps?.torch) {
              setTorchSupported(true);
            }
          } catch {
            // Capabilities unavailable
          }
          if (typeof videoTrack.applyConstraints === 'function') {
            try {
              await videoTrack.applyConstraints({
                advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet]
              });
            } catch {
              // Device does not expose manual continuous focus constraint
            }
          }
        }

        setCameraState('live');
        setStatusMessage('Arahkan kotak ke QR Code di layar perangkat lain');

        let tick = 0;
        const scheduleNext = (delayMs: number) => {
          if (cancelled || handledResult) return;
          scanTimer = window.setTimeout(() => {
            void scanOneTick();
          }, delayMs);
        };

        const scanOneTick = async () => {
          if (cancelled || handledResult) return;
          const v = videoRef.current;
          const canvas = canvasRef.current;
          if (!v || !canvas || v.readyState < 2 || v.videoWidth === 0 || v.videoHeight === 0) {
            scheduleNext(80);
            return;
          }

          let raw: string | null = null;
          try {
            // Fast hardware-accelerated pass directly on the live video element when available
            if (detector) {
              const detected = await detectWithTimeout(detector, v, 80);
              if (detected.value) {
                raw = detected.value;
              } else if (!detected.ok) {
                detectorFailures += 1;
                if (detectorFailures >= 2) {
                  detector = null;
                }
              }
            }

            if (!raw) {
              const ctx = canvas.getContext('2d', { willReadFrequently: true });
              if (ctx) {
                if (tick % 2 === 0) {
                  // Center 76% square ROI matching the reticle, scaled to 400px to reduce OLED Moiré & CPU
                  const minSide = Math.min(v.videoWidth, v.videoHeight);
                  const cropSize = Math.max(1, Math.round(minSide * 0.76));
                  const cropX = Math.max(0, Math.round((v.videoWidth - cropSize) / 2));
                  const cropY = Math.max(0, Math.round((v.videoHeight - cropSize) / 2));
                  const roiDim = Math.min(400, cropSize);
                  canvas.width = roiDim;
                  canvas.height = roiDim;
                  ctx.drawImage(v, cropX, cropY, cropSize, cropSize, 0, 0, roiDim, roiDim);

                  raw = await decodeQrFromCanvas(
                    canvas,
                    ctx,
                    null,
                    tick % 4 === 0,
                    undefined,
                    tick % 4 === 2
                  );
                } else {
                  // Alternating compact full-frame pass for close/large or off-center QRs
                  const maxDim = 480;
                  const scale = Math.min(1, maxDim / Math.max(v.videoWidth, v.videoHeight));
                  canvas.width = Math.max(1, Math.round(v.videoWidth * scale));
                  canvas.height = Math.max(1, Math.round(v.videoHeight * scale));
                  ctx.drawImage(v, 0, 0, canvas.width, canvas.height);

                  raw = await decodeQrFromCanvas(
                    canvas,
                    ctx,
                    null,
                    tick % 6 === 1,
                    undefined,
                    false
                  );
                }
              }
            }

            tick += 1;
            if (raw && !cancelled && !handledResult) {
              const parsed = parseJoinQrPayload(raw);
              if (parsed) {
                handledResult = true;
                stopCameraStream();
                onScannedRef.current(parsed);
                onCloseRef.current();
                return;
              }
              setErrorMessage('QR terbaca, namun bukan alamat/kode ruang HayyanDrop yang valid.');
            }
          } finally {
            if (!cancelled && !handledResult) {
              scheduleNext(45);
            }
          }
        };

        scheduleNext(30);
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
      if (scanTimer !== null) window.clearTimeout(scanTimer);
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

      // Pass 1: Full frame up to 1200px
      const maxDim = 1200;
      const scale = Math.min(1, maxDim / Math.max(srcWidth, srcHeight));
      canvas.width = Math.max(1, Math.round(srcWidth * scale));
      canvas.height = Math.max(1, Math.round(srcHeight * scale));
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height);

      let raw = await decodeQrFromCanvas(canvas, ctx, detector, true, undefined, true);

      // Pass 2: Center 64% crop at high detail if QR was small inside frame
      if (!raw) {
        const cropW = Math.max(1, Math.round(srcWidth * 0.64));
        const cropH = Math.max(1, Math.round(srcHeight * 0.64));
        const cropX = Math.round((srcWidth - cropW) / 2);
        const cropY = Math.round((srcHeight - cropH) / 2);
        const cropScale = Math.min(1, 900 / Math.max(cropW, cropH));
        canvas.width = Math.max(1, Math.round(cropW * cropScale));
        canvas.height = Math.max(1, Math.round(cropH * cropScale));
        ctx.drawImage(source, cropX, cropY, cropW, cropH, 0, 0, canvas.width, canvas.height);
        raw = await decodeQrFromCanvas(canvas, ctx, detector, true, undefined, true);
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
        {torchSupported && cameraState === 'live' && (
          <button
            type="button"
            className={`btn btn-icon ${torchOn ? 'btn-primary' : ''}`}
            onClick={() => void toggleTorch()}
            aria-pressed={torchOn}
            aria-label={torchOn ? 'Matikan lampu senter' : 'Nyalakan lampu senter'}
            title={torchOn ? 'Matikan lampu senter' : 'Nyalakan lampu senter'}
          >
            <Zap size={15} aria-hidden="true" />
          </button>
        )}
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
