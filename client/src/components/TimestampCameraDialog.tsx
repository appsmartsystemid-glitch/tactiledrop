import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Camera,
  Check,
  Clock,
  Download,
  FlipHorizontal2,
  ImagePlus,
  MapPin,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Share2,
  SlidersHorizontal,
  SwitchCamera,
  Trash2,
  Type,
  X
} from 'lucide-react';
import {
  ASPECT_RATIOS,
  buildTimestampFilename,
  computeTargetDimensions,
  createDefaultTimestampConfig,
  drawCoverCroppedSource,
  formatTimestampParts,
  loadTimestampConfig,
  RESOLUTION_PRESETS,
  renderTimestampOverlay,
  sanitizeStampText,
  saveTimestampConfig,
  toLocalDateInputValue,
  toLocalTimeInputValue,
  type AspectRatioId,
  type DateFormatStyle,
  type OutputImageFormat,
  type ResolutionPresetId,
  type StampPosition,
  type StampTheme,
  type TimeFormatStyle,
  type TimestampConfig
} from '../lib/timestampRenderer';
import {
  downloadNativeFile,
  isCapacitorNative,
  shareFileToNativeWhatsApp,
  startNativeHost
} from '../lib/nativeBridge';

interface TimestampCameraDialogProps {
  open: boolean;
  targetName: string;
  onClose: () => void;
  onSendFile: (file: File) => Promise<boolean>;
  onNotify: (msg: string) => void;
}

type StudioTab = 'content' | 'size' | 'style';

interface CapturedSource {
  drawable: HTMLCanvasElement | ImageBitmap;
  width: number;
  height: number;
  cleanup?: () => void;
}

const POSITION_OPTIONS: Array<{ id: StampPosition; label: string }> = [
  { id: 'top-left', label: 'Kiri Atas' },
  { id: 'top-right', label: 'Kanan Atas' },
  { id: 'bottom-left', label: 'Kiri Bawah' },
  { id: 'bottom-center', label: 'Tengah Bawah' },
  { id: 'bottom-right', label: 'Kanan Bawah' }
];

const THEME_OPTIONS: Array<{ id: StampTheme; label: string; swatch: string }> = [
  { id: 'industrial', label: 'Studio Terakota', swatch: '#E56440' },
  { id: 'amber-classic', label: 'Klasik Amber', swatch: '#FFB547' },
  { id: 'dark-card', label: 'Kartu Gelap', swatch: '#59A882' },
  { id: 'minimal', label: 'Putih Minimal', swatch: '#FFFFFF' }
];

const COLOR_SWATCHES = ['#FAF9F6', '#FFB547', '#E56440', '#59A882', '#93C5FD', '#191816'];

const SCALE_PRESETS: Array<{ label: string; scale: number }> = [
  { label: 'Kecil', scale: 0.75 },
  { label: 'Sedang', scale: 1.0 },
  { label: 'Besar', scale: 1.35 },
  { label: 'Jumbo', scale: 1.75 }
];

function getIdealCameraConstraint(preset: ResolutionPresetId): { width: number; height: number } {
  switch (preset) {
    case 'uhd4k':
      return { width: 3840, height: 2160 };
    case 'fhd1080':
      return { width: 1920, height: 1080 };
    case 'hd720':
      return { width: 1280, height: 720 };
    case 'sd480':
      return { width: 854, height: 480 };
    default:
      return { width: 1920, height: 1080 };
  }
}

export function TimestampCameraDialog({
  open,
  targetName,
  onClose,
  onSendFile,
  onNotify
}: TimestampCameraDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const nativeCameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);

  const [config, setConfig] = useState<TimestampConfig>(() => loadTimestampConfig());
  const [activeTab, setActiveTab] = useState<StudioTab>('content');
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [mirrorCamera, setMirrorCamera] = useState(false);
  const [cameraState, setCameraState] = useState<'idle' | 'starting' | 'live' | 'fallback'>('idle');
  const [cameraMessage, setCameraMessage] = useState('');
  const [cameraRetryTick, setCameraRetryTick] = useState(0);
  const [sourceSize, setSourceSize] = useState<{ width: number; height: number }>({
    width: 1280,
    height: 720
  });
  const [capturedSource, setCapturedSource] = useState<CapturedSource | null>(null);
  const [busyExport, setBusyExport] = useState(false);
  const [locatingGps, setLocatingGps] = useState(false);
  const [liveTick, setLiveTick] = useState(() => Date.now());

  const configRef = useRef(config);
  configRef.current = config;
  const mirrorRef = useRef(mirrorCamera);
  mirrorRef.current = mirrorCamera;

  const isNative = useMemo(() => isCapacitorNative(), []);

  useEffect(() => {
    saveTimestampConfig(config);
  }, [config]);

  const stopStream = useCallback(() => {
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
  }, []);

  const clearCapturedSource = useCallback(() => {
    setCapturedSource((prev) => {
      prev?.cleanup?.();
      return null;
    });
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Live 1-second clock tick while dialog is open in live clock mode
  useEffect(() => {
    if (!open || config.clockMode !== 'live') return;
    setLiveTick(Date.now());
    const id = window.setInterval(() => setLiveTick(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [open, config.clockMode]);

  // Start / restart live camera stream when open and not holding a captured photo
  useEffect(() => {
    if (!open || capturedSource) {
      stopStream();
      if (!open) {
        setCameraState('idle');
      }
      return;
    }

    let cancelled = false;
    async function startCamera() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraState('fallback');
        setCameraMessage(
          window.isSecureContext
            ? 'Browser ini belum mendukung kamera live. Gunakan tombol Kamera HP atau Pilih Foto di bawah.'
            : 'Browser membatasi kamera live di http:// lokal. Ketuk "Kamera HP" atau "Pilih Foto" untuk tetap memberi timestamp.'
        );
        return;
      }

      setCameraState('starting');
      setCameraMessage('Mengaktifkan kamera...');
      const ideal = getIdealCameraConstraint(configRef.current.resolutionPreset);

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facingMode },
            width: { ideal: ideal.width },
            height: { ideal: ideal.height }
          },
          audio: false
        });

        if (cancelled) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }

        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();
        if (cancelled) return;

        if (video.videoWidth > 0 && video.videoHeight > 0) {
          setSourceSize({ width: video.videoWidth, height: video.videoHeight });
        }
        setCameraState('live');
        setCameraMessage('');
      } catch (err) {
        if (cancelled) return;
        setCameraState('fallback');
        const msg =
          err instanceof DOMException && err.name === 'NotAllowedError'
            ? 'Izin kamera ditolak. Izinkan kamera di browser atau gunakan "Kamera HP" / "Pilih Foto".'
            : 'Kamera live tidak tersedia di perangkat ini. Gunakan "Kamera HP" atau "Pilih Foto".';
        setCameraMessage(msg);
      }
    }

    void startCamera();

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [
    open,
    capturedSource,
    facingMode,
    cameraRetryTick,
    config.resolutionPreset,
    stopStream
  ]);

  // Cleanup captured ImageBitmap on unmount or dialog close
  useEffect(() => {
    if (!open) {
      clearCapturedSource();
    }
  }, [open, clearCapturedSource]);

  // Render live video preview OR captured image preview onto the preview canvas
  useEffect(() => {
    if (!open) return;

    if (capturedSource) {
      const canvas = previewCanvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const fullDims = computeTargetDimensions(capturedSource.width, capturedSource.height, config);
      const previewScale = Math.min(1, 1080 / Math.max(fullDims.width, fullDims.height));
      const pW = Math.max(160, Math.round(fullDims.width * previewScale));
      const pH = Math.max(160, Math.round(fullDims.height * previewScale));

      if (canvas.width !== pW || canvas.height !== pH) {
        canvas.width = pW;
        canvas.height = pH;
      }

      ctx.clearRect(0, 0, pW, pH);
      drawCoverCroppedSource(
        ctx,
        capturedSource.drawable,
        {
          width: pW,
          height: pH,
          sx: fullDims.sx,
          sy: fullDims.sy,
          sw: fullDims.sw,
          sh: fullDims.sh
        },
        false
      );
      renderTimestampOverlay(ctx, pW, pH, config, new Date(liveTick));
      return;
    }

    if (cameraState !== 'live') return;

    let rafId = 0;
    const renderLoop = () => {
      const video = videoRef.current;
      const canvas = previewCanvasRef.current;
      if (video && canvas && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        const vw = video.videoWidth;
        const vh = video.videoHeight;
        setSourceSize((prev) => (prev.width === vw && prev.height === vh ? prev : { width: vw, height: vh }));

        const currentCfg = configRef.current;
        const fullDims = computeTargetDimensions(vw, vh, currentCfg);
        const previewScale = Math.min(1, 960 / Math.max(fullDims.width, fullDims.height));
        const pW = Math.max(160, Math.round(fullDims.width * previewScale));
        const pH = Math.max(160, Math.round(fullDims.height * previewScale));

        if (canvas.width !== pW || canvas.height !== pH) {
          canvas.width = pW;
          canvas.height = pH;
        }

        const ctx = canvas.getContext('2d');
        if (ctx) {
          drawCoverCroppedSource(
            ctx,
            video,
            {
              width: pW,
              height: pH,
              sx: fullDims.sx,
              sy: fullDims.sy,
              sw: fullDims.sw,
              sh: fullDims.sh
            },
            mirrorRef.current
          );
          renderTimestampOverlay(ctx, pW, pH, currentCfg, new Date());
        }
      }
      rafId = window.requestAnimationFrame(renderLoop);
    };

    rafId = window.requestAnimationFrame(renderLoop);
    return () => window.cancelAnimationFrame(rafId);
  }, [open, cameraState, capturedSource, config, liveTick]);

  const outputDims = useMemo(
    () =>
      computeTargetDimensions(
        capturedSource?.width ?? sourceSize.width,
        capturedSource?.height ?? sourceSize.height,
        config
      ),
    [capturedSource, config, sourceSize]
  );

  const previewParts = useMemo(
    () => formatTimestampParts(config, new Date(liveTick)),
    [config, liveTick]
  );

  function updateConfig<K extends keyof TimestampConfig>(key: K, value: TimestampConfig[K]) {
    setConfig((prev) => ({ ...prev, [key]: value }));
  }

  function handleSwitchClockMode(mode: 'live' | 'manual') {
    if (mode === 'manual') {
      const now = new Date();
      setConfig((prev) => ({
        ...prev,
        clockMode: 'manual',
        manualDate: prev.manualDate || toLocalDateInputValue(now),
        manualTime: prev.manualTime || toLocalTimeInputValue(now)
      }));
    } else {
      setConfig((prev) => ({ ...prev, clockMode: 'live' }));
    }
  }

  function handleSyncManualToNow() {
    const now = new Date();
    setConfig((prev) => ({
      ...prev,
      manualDate: toLocalDateInputValue(now),
      manualTime: toLocalTimeInputValue(now)
    }));
  }

  function handleCaptureFromLive() {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || video.videoWidth === 0) return;

    const rawCanvas = document.createElement('canvas');
    rawCanvas.width = video.videoWidth;
    rawCanvas.height = video.videoHeight;
    const rawCtx = rawCanvas.getContext('2d');
    if (!rawCtx) return;

    if (mirrorCamera) {
      rawCtx.translate(rawCanvas.width, 0);
      rawCtx.scale(-1, 1);
    }
    rawCtx.drawImage(video, 0, 0, rawCanvas.width, rawCanvas.height);

    setSourceSize({ width: rawCanvas.width, height: rawCanvas.height });
    setCapturedSource({
      drawable: rawCanvas,
      width: rawCanvas.width,
      height: rawCanvas.height
    });
  }

  async function handlePickedImageFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      if (typeof createImageBitmap === 'function') {
        let bitmap: ImageBitmap;
        try {
          bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
        } catch {
          bitmap = await createImageBitmap(file);
        }
        clearCapturedSource();
        setSourceSize({ width: bitmap.width, height: bitmap.height });
        setCapturedSource({
          drawable: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          cleanup: () => bitmap.close()
        });
      } else {
        const url = URL.createObjectURL(file);
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Gagal memuat gambar.'));
          el.src = url;
        });
        const rawCanvas = document.createElement('canvas');
        rawCanvas.width = img.naturalWidth;
        rawCanvas.height = img.naturalHeight;
        const rawCtx = rawCanvas.getContext('2d');
        rawCtx?.drawImage(img, 0, 0);
        URL.revokeObjectURL(url);
        clearCapturedSource();
        setSourceSize({ width: rawCanvas.width, height: rawCanvas.height });
        setCapturedSource({
          drawable: rawCanvas,
          width: rawCanvas.width,
          height: rawCanvas.height
        });
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal membuka foto.');
    }
  }

  async function renderExportCanvas(): Promise<{ canvas: HTMLCanvasElement; exportDate: Date }> {
    if (!capturedSource) {
      throw new Error('Belum ada foto yang diambil.');
    }
    const dims = computeTargetDimensions(capturedSource.width, capturedSource.height, config);
    const outCanvas = document.createElement('canvas');
    outCanvas.width = dims.width;
    outCanvas.height = dims.height;
    const outCtx = outCanvas.getContext('2d');
    if (!outCtx) throw new Error('Canvas tidak tersedia.');

    drawCoverCroppedSource(outCtx, capturedSource.drawable, dims, false);
    const exportDate = new Date();
    renderTimestampOverlay(outCtx, dims.width, dims.height, config, exportDate);
    return { canvas: outCanvas, exportDate };
  }

  function canvasToBlob(
    canvas: HTMLCanvasElement,
    format: OutputImageFormat,
    quality: number
  ): Promise<Blob> {
    return new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => {
          if (result) resolve(result);
          else reject(new Error('Gagal merender file gambar.'));
        },
        format,
        quality
      );
    });
  }

  async function renderExportFile(): Promise<File> {
    const { canvas, exportDate } = await renderExportCanvas();
    const blob = await canvasToBlob(canvas, config.outputFormat, config.outputQuality);
    const filename = buildTimestampFilename(exportDate, config.outputFormat);
    return new File([blob], filename, { type: config.outputFormat });
  }

  async function stageOnNativeHost(file: File): Promise<{ localPort: number; dlPath: string }> {
    const status = await startNativeHost('HayyanDrop');
    const localPort = status?.port || 4747;
    const form = new FormData();
    form.append('file', file, file.name);
    const saveRes = await fetch(
      `http://127.0.0.1:${localPort}/api/upload?senderName=${encodeURIComponent('Kamera Timestamp')}`,
      { method: 'POST', body: form }
    );
    if (!saveRes.ok) throw new Error('Gagal menyiapkan file di penyimpanan HP.');
    const payload = (await saveRes.json()) as {
      uploaded?: Array<{ downloadUrl?: string }>;
    };
    const dlPath = payload.uploaded?.[0]?.downloadUrl;
    if (!dlPath) throw new Error('Tautan file lokal HP tidak tersedia.');
    return { localPort, dlPath };
  }

  function triggerBrowserDownload(file: File) {
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function handleSendCaptured() {
    if (!capturedSource || busyExport) return;
    setBusyExport(true);
    try {
      const file = await renderExportFile();
      const ok = await onSendFile(file);
      if (ok) {
        clearCapturedSource();
        onClose();
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal mengirim foto timestamp.');
    } finally {
      setBusyExport(false);
    }
  }

  async function handleSaveLocal() {
    if (!capturedSource || busyExport) return;
    setBusyExport(true);
    try {
      const file = await renderExportFile();
      if (isNative) {
        const { localPort, dlPath } = await stageOnNativeHost(file);
        const res = await downloadNativeFile(`http://127.0.0.1:${localPort}${dlPath}`, file.name);
        onNotify(`${res.filename} tersimpan di ${res.location}`);
      } else {
        triggerBrowserDownload(file);
        onNotify(`Foto tersimpan: ${file.name}`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal menyimpan foto timestamp.');
    } finally {
      setBusyExport(false);
    }
  }

  async function handleShareToWhatsApp() {
    if (!capturedSource || busyExport) return;
    setBusyExport(true);
    try {
      const { canvas, exportDate } = await renderExportCanvas();
      const blob = await canvasToBlob(canvas, config.outputFormat, config.outputQuality);
      const filename = buildTimestampFilename(exportDate, config.outputFormat);
      const file = new File([blob], filename, { type: config.outputFormat });

      if (isNative) {
        const { localPort, dlPath } = await stageOnNativeHost(file);
        await shareFileToNativeWhatsApp({
          url: `http://127.0.0.1:${localPort}${dlPath}`,
          filename: file.name,
          mimeType: file.type
        });
        return;
      }

      if (
        typeof navigator !== 'undefined' &&
        typeof navigator.share === 'function' &&
        (!navigator.canShare || navigator.canShare({ files: [file] }))
      ) {
        try {
          await navigator.share({
            title: file.name,
            files: [file]
          });
          return;
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') return;
        }
      }

      if (
        typeof ClipboardItem !== 'undefined' &&
        typeof navigator.clipboard?.write === 'function'
      ) {
        try {
          const pngBlob =
            config.outputFormat === 'image/png'
              ? blob
              : await canvasToBlob(canvas, 'image/png', 1);
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
          onNotify('Foto disalin ke clipboard — tekan Ctrl+V di WhatsApp Web / Desktop.');
          return;
        } catch {
          // Fall back to download when clipboard image write is blocked (e.g. HTTP LAN)
        }
      }

      triggerBrowserDownload(file);
      onNotify('Foto diunduh — buka WhatsApp lalu lampirkan dari Galeri/Downloads.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal membagikan foto ke WhatsApp.');
    } finally {
      setBusyExport(false);
    }
  }

  function handleAddCustomLine() {
    if (config.customLines.length >= 8) {
      onNotify('Maksimal 8 baris teks tambahan.');
      return;
    }
    const newId = `line-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setConfig((prev) => ({
      ...prev,
      customLines: [...prev.customLines, { id: newId, text: '', enabled: true }]
    }));
  }

  function handleUpdateCustomLine(id: string, patch: { text?: string; enabled?: boolean }) {
    setConfig((prev) => ({
      ...prev,
      customLines: prev.customLines.map((line) =>
        line.id === id
          ? {
              ...line,
              text:
                patch.text !== undefined ? sanitizeStampText(patch.text, 120) : line.text,
              enabled: patch.enabled !== undefined ? patch.enabled : line.enabled
            }
          : line
      )
    }));
  }

  function handleMoveCustomLine(index: number, delta: -1 | 1) {
    setConfig((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.customLines.length) return prev;
      const next = [...prev.customLines];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return { ...prev, customLines: next };
    });
  }

  function handleDeleteCustomLine(id: string) {
    setConfig((prev) => {
      const remaining = prev.customLines.filter((l) => l.id !== id);
      return {
        ...prev,
        customLines:
          remaining.length > 0 ? remaining : [{ id: 'line-note', text: '', enabled: true }]
      };
    });
  }

  function handleInsertGps() {
    if (!navigator.geolocation) {
      onNotify('Browser atau perangkat ini tidak mendukung GPS.');
      return;
    }
    setLocatingGps(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocatingGps(false);
        const coords = `${pos.coords.latitude.toFixed(6)}, ${pos.coords.longitude.toFixed(6)}`;
        setConfig((prev) => {
          const emptyIdx = prev.customLines.findIndex((l) => !l.text.trim());
          if (emptyIdx >= 0) {
            const next = [...prev.customLines];
            next[emptyIdx] = { ...next[emptyIdx], text: `GPS: ${coords}`, enabled: true };
            return { ...prev, customLines: next };
          }
          if (prev.customLines.length >= 8) return prev;
          return {
            ...prev,
            customLines: [
              ...prev.customLines,
              { id: `gps-${Date.now()}`, text: `GPS: ${coords}`, enabled: true }
            ]
          };
        });
        onNotify('Koordinat GPS ditambahkan ke teks timestamp.');
      },
      () => {
        setLocatingGps(false);
        onNotify('Gagal mengambil lokasi GPS. Pastikan izin lokasi aktif.');
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  }

  function handleResetConfig() {
    const fresh = createDefaultTimestampConfig();
    setConfig(fresh);
    onNotify('Pengaturan timestamp dikembalikan ke standar.');
  }

  return (
    <dialog
      ref={dialogRef}
      className="tactile-dialog ts-camera-dialog"
      aria-labelledby="ts-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="scanner-head">
        <div>
          <h1 id="ts-dialog-title" className="dialog-title" style={{ margin: 0 }}>
            <Camera
              size={18}
              style={{ verticalAlign: 'text-bottom', marginRight: '7px', color: 'var(--accent-primary)' }}
              aria-hidden="true"
            />
            Kamera Timestamp
          </h1>
          <div className="panel-kicker">
            Output <span className="mono">{outputDims.width}×{outputDims.height} px</span> • Skala teks{' '}
            <span className="mono">{Math.round(config.textScale * 100)}%</span>
          </div>
        </div>
        <button
          type="button"
          className="btn btn-icon"
          onClick={onClose}
          aria-label="Tutup kamera timestamp"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="ts-studio-layout">
        {/* Left: Live Viewfinder / Captured Photo Stage */}
        <div className="ts-stage-col">
          <div className="ts-viewport">
            <video ref={videoRef} className="visually-hidden" playsInline muted />

            {capturedSource || cameraState === 'live' ? (
              <canvas
                ref={previewCanvasRef}
                className="ts-preview-canvas"
                aria-label="Pratinjau kamera dengan timestamp"
              />
            ) : (
              <div className="scanner-placeholder">
                <Camera size={32} style={{ color: '#E56440' }} aria-hidden="true" />
                <p className="scanner-status-text">
                  {cameraMessage || 'Mengaktifkan kamera...'}
                </p>
              </div>
            )}

            <div className="ts-viewport-badges">
              <span className="ts-badge mono">
                {capturedSource ? 'PRATINJAU' : cameraState === 'live' ? 'LIVE' : 'SIAP'}
              </span>
              <span className="ts-badge mono">
                {outputDims.width}×{outputDims.height}
              </span>
            </div>
          </div>

          <input
            ref={nativeCameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="visually-hidden"
            onChange={handlePickedImageFile}
            aria-label="Ambil foto dengan kamera HP"
          />
          <input
            ref={galleryInputRef}
            type="file"
            accept="image/*"
            className="visually-hidden"
            onChange={handlePickedImageFile}
            aria-label="Pilih foto dari galeri"
          />

          {capturedSource ? (
            <div className="ts-capture-bar">
              <button
                type="button"
                className="btn btn-primary"
                disabled={busyExport}
                onClick={handleSendCaptured}
              >
                <Send size={15} aria-hidden="true" />
                {busyExport ? 'Memproses...' : `Kirim ke ${targetName}`}
              </button>
              <button
                type="button"
                className="btn btn-subtle"
                disabled={busyExport}
                onClick={handleShareToWhatsApp}
              >
                <Share2 size={15} aria-hidden="true" />
                Share WA
              </button>
              <button
                type="button"
                className="btn btn-subtle"
                disabled={busyExport}
                onClick={handleSaveLocal}
              >
                <Download size={15} aria-hidden="true" />
                Simpan
              </button>
              <button
                type="button"
                className="btn"
                disabled={busyExport}
                onClick={clearCapturedSource}
              >
                <RotateCcw size={15} aria-hidden="true" />
                Ulangi
              </button>
            </div>
          ) : (
            <div className="ts-capture-bar">
              {cameraState === 'live' ? (
                <>
                  <button
                    type="button"
                    className="btn btn-primary ts-shutter-btn"
                    onClick={handleCaptureFromLive}
                  >
                    <Camera size={17} aria-hidden="true" />
                    Ambil Foto
                  </button>
                  <button
                    type="button"
                    className="btn btn-icon"
                    onClick={() =>
                      setFacingMode((m) => {
                        const next = m === 'environment' ? 'user' : 'environment';
                        setMirrorCamera(next === 'user');
                        return next;
                      })
                    }
                    title="Ganti kamera depan / belakang"
                    aria-label="Ganti kamera depan atau belakang"
                  >
                    <SwitchCamera size={16} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="btn btn-icon"
                    aria-pressed={mirrorCamera}
                    onClick={() => setMirrorCamera((v) => !v)}
                    title="Balik cermin horizontal"
                    aria-label="Balik cermin horizontal"
                  >
                    <FlipHorizontal2 size={16} aria-hidden="true" />
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => nativeCameraInputRef.current?.click()}
                  >
                    <Camera size={16} aria-hidden="true" />
                    Kamera HP
                  </button>
                  <button
                    type="button"
                    className="btn btn-subtle"
                    onClick={() => setCameraRetryTick((t) => t + 1)}
                  >
                    <RefreshCw size={15} aria-hidden="true" />
                    Coba Live
                  </button>
                </>
              )}

              <button
                type="button"
                className="btn btn-subtle"
                onClick={() => galleryInputRef.current?.click()}
              >
                <ImagePlus size={15} aria-hidden="true" />
                Pilih Foto
              </button>
            </div>
          )}

          {/* Compact live readout of formatted stamp */}
          <div className="ts-live-readout" aria-live="off">
            <span className="panel-kicker">Hasil Stempel:</span>
            <div className="mono ts-readout-line">
              {previewParts.dateTimeLine || '(Waktu disembunyikan)'}
            </div>
            {previewParts.customTextLines.map((line, idx) => (
              <div key={idx} className="ts-readout-note">
                {line}
              </div>
            ))}
          </div>
        </div>

        {/* Right: Tabbed Customizer */}
        <div className="ts-controls-col">
          <div className="segmented-bar ts-tabs" role="tablist" aria-label="Pengaturan timestamp">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'content'}
              className="seg-btn"
              onClick={() => setActiveTab('content')}
            >
              <Type size={14} aria-hidden="true" />
              <span>Teks & Waktu</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'size'}
              className="seg-btn"
              onClick={() => setActiveTab('size')}
            >
              <SlidersHorizontal size={14} aria-hidden="true" />
              <span>Ukuran & Resolusi</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'style'}
              className="seg-btn"
              onClick={() => setActiveTab('style')}
            >
              <Palette size={14} aria-hidden="true" />
              <span>Gaya & Posisi</span>
            </button>
          </div>

          {activeTab === 'content' && (
            <div className="ts-panel-body">
              <div className="ts-field-group">
                <div className="ts-row-between">
                  <span className="ts-section-label">
                    <Clock size={14} aria-hidden="true" />
                    Jam, Hari & Tanggal
                  </span>
                  <div className="segmented-bar ts-mini-seg" role="group" aria-label="Sumber waktu">
                    <button
                      type="button"
                      className="seg-btn"
                      aria-selected={config.clockMode === 'live'}
                      onClick={() => handleSwitchClockMode('live')}
                    >
                      Otomatis
                    </button>
                    <button
                      type="button"
                      className="seg-btn"
                      aria-selected={config.clockMode === 'manual'}
                      onClick={() => handleSwitchClockMode('manual')}
                    >
                      Edit Manual
                    </button>
                  </div>
                </div>

                {config.clockMode === 'manual' && (
                  <div className="ts-grid-2">
                    <div className="ts-field">
                      <label htmlFor="ts-manual-date">Tanggal</label>
                      <input
                        id="ts-manual-date"
                        type="date"
                        className="ts-input mono"
                        value={config.manualDate}
                        onChange={(e) => updateConfig('manualDate', e.target.value)}
                      />
                    </div>
                    <div className="ts-field">
                      <label htmlFor="ts-manual-time">Jam (WIB/Lokal)</label>
                      <input
                        id="ts-manual-time"
                        type="time"
                        step={1}
                        className="ts-input mono"
                        value={config.manualTime}
                        onChange={(e) => updateConfig('manualTime', e.target.value)}
                      />
                    </div>
                    <div className="ts-field" style={{ gridColumn: '1 / -1' }}>
                      <div className="ts-row-between">
                        <label htmlFor="ts-custom-day">Edit Nama Hari (opsional)</label>
                        <button
                          type="button"
                          className="btn btn-sm btn-subtle"
                          onClick={handleSyncManualToNow}
                        >
                          Pakai Jam Sekarang
                        </button>
                      </div>
                      <input
                        id="ts-custom-day"
                        type="text"
                        className="ts-input"
                        placeholder="Kosongkan untuk otomatis dari tanggal (misal: Minggu)"
                        value={config.customDayText}
                        onChange={(e) =>
                          updateConfig('customDayText', sanitizeStampText(e.target.value, 40))
                        }
                        maxLength={40}
                      />
                    </div>
                  </div>
                )}

                {config.clockMode === 'live' && (
                  <div className="ts-field">
                    <label htmlFor="ts-custom-day-live">Ganti Nama Hari (opsional)</label>
                    <input
                      id="ts-custom-day-live"
                      type="text"
                      className="ts-input"
                      placeholder="Kosongkan untuk otomatis mengikuti hari ini"
                      value={config.customDayText}
                      onChange={(e) =>
                        updateConfig('customDayText', sanitizeStampText(e.target.value, 40))
                      }
                      maxLength={40}
                    />
                  </div>
                )}

                <div className="ts-check-grid">
                  <label className="ts-check-chip">
                    <input
                      type="checkbox"
                      checked={config.showDay}
                      onChange={(e) => updateConfig('showDay', e.target.checked)}
                    />
                    <span>Hari</span>
                  </label>
                  <label className="ts-check-chip">
                    <input
                      type="checkbox"
                      checked={config.showDate}
                      onChange={(e) => updateConfig('showDate', e.target.checked)}
                    />
                    <span>Tanggal</span>
                  </label>
                  <label className="ts-check-chip">
                    <input
                      type="checkbox"
                      checked={config.showTime}
                      onChange={(e) => updateConfig('showTime', e.target.checked)}
                    />
                    <span>Jam</span>
                  </label>
                  <label className="ts-check-chip">
                    <input
                      type="checkbox"
                      checked={config.showTimezone}
                      onChange={(e) => updateConfig('showTimezone', e.target.checked)}
                    />
                    <span>Zona Waktu</span>
                  </label>
                </div>

                <div className="ts-grid-2">
                  <div className="ts-field">
                    <label htmlFor="ts-date-format">Format Tanggal</label>
                    <select
                      id="ts-date-format"
                      className="ts-input"
                      value={config.dateFormat}
                      onChange={(e) => updateConfig('dateFormat', e.target.value as DateFormatStyle)}
                    >
                      <option value="id-short">27 Des 2026</option>
                      <option value="id-long">27 Desember 2026</option>
                      <option value="numeric-dmy">27/12/2026</option>
                      <option value="iso-ymd">2026-12-27</option>
                    </select>
                  </div>
                  <div className="ts-field">
                    <label htmlFor="ts-time-format">Format Jam</label>
                    <select
                      id="ts-time-format"
                      className="ts-input"
                      value={config.timeFormat}
                      onChange={(e) => updateConfig('timeFormat', e.target.value as TimeFormatStyle)}
                    >
                      <option value="24h-sec">24 Jam (16:13:40)</option>
                      <option value="24h">24 Jam (16:13)</option>
                      <option value="12h-sec">12 Jam (04:13:40 PM)</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="ts-field-group">
                <div className="ts-row-between">
                  <span className="ts-section-label">
                    <Type size={14} aria-hidden="true" />
                    Teks Tambahan & Catatan
                  </span>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-sm btn-subtle"
                      disabled={locatingGps}
                      onClick={handleInsertGps}
                    >
                      <MapPin size={13} aria-hidden="true" />
                      {locatingGps ? 'Mencari...' : 'GPS'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={handleAddCustomLine}
                    >
                      <Plus size={13} aria-hidden="true" />
                      Tambah Teks
                    </button>
                  </div>
                </div>

                <div className="ts-lines-list">
                  {config.customLines.map((line, index) => (
                    <div key={line.id} className="ts-line-row">
                      <input
                        type="checkbox"
                        checked={line.enabled}
                        onChange={(e) =>
                          handleUpdateCustomLine(line.id, { enabled: e.target.checked })
                        }
                        aria-label={`Tampilkan baris teks ${index + 1}`}
                      />
                      <input
                        type="text"
                        className="ts-input"
                        placeholder={
                          index === 0
                            ? 'Contoh: Lokasi Proyek / Nama Petugas'
                            : `Baris teks ${index + 1}...`
                        }
                        value={line.text}
                        onChange={(e) =>
                          handleUpdateCustomLine(line.id, { text: e.target.value })
                        }
                        maxLength={120}
                        aria-label={`Isi teks baris ${index + 1}`}
                      />
                      {config.customLines.length > 1 && (
                        <>
                          <button
                            type="button"
                            className="btn btn-icon"
                            disabled={index === 0}
                            onClick={() => handleMoveCustomLine(index, -1)}
                            aria-label={`Geser baris ${index + 1} ke atas`}
                          >
                            <ArrowUp size={13} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="btn btn-icon"
                            disabled={index === config.customLines.length - 1}
                            onClick={() => handleMoveCustomLine(index, 1)}
                            aria-label={`Geser baris ${index + 1} ke bawah`}
                          >
                            <ArrowDown size={13} aria-hidden="true" />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="btn btn-icon"
                        onClick={() => handleDeleteCustomLine(line.id)}
                        aria-label={`Hapus baris teks ${index + 1}`}
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {activeTab === 'size' && (
            <div className="ts-panel-body">
              <div className="ts-field-group">
                <span className="ts-section-label">Resolusi Foto Output</span>
                <div className="ts-pill-grid">
                  {RESOLUTION_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className="btn btn-sm ts-choice-btn"
                      aria-pressed={config.resolutionPreset === preset.id}
                      onClick={() => updateConfig('resolutionPreset', preset.id)}
                    >
                      <span>{preset.label}</span>
                      <span className="panel-kicker">{preset.hint}</span>
                    </button>
                  ))}
                </div>

                {config.resolutionPreset === 'custom' && (
                  <div className="ts-grid-2" style={{ marginTop: '8px' }}>
                    <div className="ts-field">
                      <label htmlFor="ts-custom-width">Lebar (px)</label>
                      <input
                        id="ts-custom-width"
                        type="number"
                        min={160}
                        max={4096}
                        step={2}
                        className="ts-input mono"
                        value={config.customWidth}
                        onChange={(e) =>
                          updateConfig('customWidth', Number(e.target.value) || 1280)
                        }
                      />
                    </div>
                    <div className="ts-field">
                      <label htmlFor="ts-custom-height">Tinggi (px)</label>
                      <input
                        id="ts-custom-height"
                        type="number"
                        min={160}
                        max={4096}
                        step={2}
                        className="ts-input mono"
                        value={config.customHeight}
                        onChange={(e) =>
                          updateConfig('customHeight', Number(e.target.value) || 720)
                        }
                      />
                    </div>
                  </div>
                )}
              </div>

              {config.resolutionPreset !== 'custom' && (
                <div className="ts-field-group">
                  <span className="ts-section-label">Rasio Aspek / Ukuran Bingkai</span>
                  <div className="ts-ratio-row">
                    {ASPECT_RATIOS.map((ar) => (
                      <button
                        key={ar.id}
                        type="button"
                        className="btn btn-sm ts-choice-btn"
                        aria-pressed={config.aspectRatio === ar.id}
                        onClick={() => updateConfig('aspectRatio', ar.id as AspectRatioId)}
                      >
                        {ar.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="ts-field-group">
                <div className="ts-row-between">
                  <label htmlFor="ts-scale-slider" className="ts-section-label">
                    Ukuran Teks Timestamp
                  </label>
                  <span className="mono ts-value-badge">
                    {Math.round(config.textScale * 100)}%
                  </span>
                </div>
                <input
                  id="ts-scale-slider"
                  type="range"
                  min={0.5}
                  max={2.2}
                  step={0.05}
                  className="ts-range"
                  value={config.textScale}
                  onChange={(e) => updateConfig('textScale', Number(e.target.value))}
                />
                <div className="ts-ratio-row">
                  {SCALE_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      className="btn btn-sm ts-choice-btn"
                      aria-pressed={Math.abs(config.textScale - preset.scale) < 0.04}
                      onClick={() => updateConfig('textScale', preset.scale)}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="ts-grid-2">
                <div className="ts-field">
                  <label htmlFor="ts-output-format">Format File</label>
                  <select
                    id="ts-output-format"
                    className="ts-input"
                    value={config.outputFormat}
                    onChange={(e) =>
                      updateConfig('outputFormat', e.target.value as OutputImageFormat)
                    }
                  >
                    <option value="image/jpeg">JPG (Kompatibel)</option>
                    <option value="image/webp">WebP (Ringan & Tajam)</option>
                    <option value="image/png">PNG (Lossless)</option>
                  </select>
                </div>

                <div className="ts-field">
                  <div className="ts-row-between">
                    <label htmlFor="ts-quality-slider">Kualitas Kompresi</label>
                    <span className="mono panel-kicker">
                      {Math.round(config.outputQuality * 100)}%
                    </span>
                  </div>
                  <input
                    id="ts-quality-slider"
                    type="range"
                    min={0.65}
                    max={1}
                    step={0.01}
                    disabled={config.outputFormat === 'image/png'}
                    className="ts-range"
                    value={config.outputQuality}
                    onChange={(e) => updateConfig('outputQuality', Number(e.target.value))}
                  />
                </div>
              </div>
            </div>
          )}

          {activeTab === 'style' && (
            <div className="ts-panel-body">
              <div className="ts-field-group">
                <span className="ts-section-label">Posisi Timestamp di Foto</span>
                <div className="ts-ratio-row">
                  {POSITION_OPTIONS.map((pos) => (
                    <button
                      key={pos.id}
                      type="button"
                      className="btn btn-sm ts-choice-btn"
                      aria-pressed={config.stampPosition === pos.id}
                      onClick={() => updateConfig('stampPosition', pos.id)}
                    >
                      {pos.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="ts-field-group">
                <span className="ts-section-label">Tema Stempel</span>
                <div className="ts-pill-grid">
                  {THEME_OPTIONS.map((theme) => (
                    <button
                      key={theme.id}
                      type="button"
                      className="btn btn-sm ts-choice-btn"
                      aria-pressed={config.stampTheme === theme.id}
                      onClick={() => updateConfig('stampTheme', theme.id)}
                    >
                      <span
                        className="ts-swatch-dot"
                        style={{ backgroundColor: theme.swatch }}
                        aria-hidden="true"
                      />
                      <span>{theme.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="ts-field-group">
                <div className="ts-row-between">
                  <span className="ts-section-label">Warna Teks</span>
                  <button
                    type="button"
                    className="btn btn-sm btn-subtle"
                    onClick={() => updateConfig('textColor', '')}
                  >
                    Ikuti Tema
                  </button>
                </div>
                <div className="ts-color-row">
                  {COLOR_SWATCHES.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      className="ts-color-btn"
                      style={{ backgroundColor: hex }}
                      aria-pressed={config.textColor.toUpperCase() === hex}
                      aria-label={`Pilih warna ${hex}`}
                      onClick={() => updateConfig('textColor', hex)}
                    >
                      {config.textColor.toUpperCase() === hex && (
                        <Check
                          size={13}
                          style={{ color: hex === '#191816' ? '#FAF9F6' : '#191816' }}
                          aria-hidden="true"
                        />
                      )}
                    </button>
                  ))}
                  <label className="ts-color-picker-label">
                    <span className="panel-kicker">Lainnya</span>
                    <input
                      type="color"
                      value={config.textColor || '#FAF9F6'}
                      onChange={(e) => updateConfig('textColor', e.target.value)}
                      aria-label="Pilih warna teks bebas"
                    />
                  </label>
                </div>
              </div>

              <div className="ts-field-group">
                <div className="ts-row-between">
                  <label className="ts-check-chip">
                    <input
                      type="checkbox"
                      checked={config.showBackdrop}
                      onChange={(e) => updateConfig('showBackdrop', e.target.checked)}
                    />
                    <span>Kotak Latar Belakang</span>
                  </label>
                  <span className="mono panel-kicker">
                    {Math.round(config.backdropOpacity * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.15}
                  max={0.92}
                  step={0.02}
                  disabled={!config.showBackdrop}
                  className="ts-range"
                  aria-label="Transparansi kotak latar belakang"
                  value={config.backdropOpacity}
                  onChange={(e) => updateConfig('backdropOpacity', Number(e.target.value))}
                />
              </div>

              <div className="ts-field-group">
                <span className="ts-section-label">Urutan Teks Tambahan</span>
                <div className="ts-ratio-row">
                  <button
                    type="button"
                    className="btn btn-sm ts-choice-btn"
                    aria-pressed={config.customTextPlacement === 'above'}
                    onClick={() => updateConfig('customTextPlacement', 'above')}
                  >
                    Di Atas Tanggal & Jam
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm ts-choice-btn"
                    aria-pressed={config.customTextPlacement === 'below'}
                    onClick={() => updateConfig('customTextPlacement', 'below')}
                  >
                    Di Bawah Tanggal & Jam
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button type="button" className="btn btn-sm" onClick={handleResetConfig}>
                  <RotateCcw size={13} aria-hidden="true" />
                  Reset ke Standar
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
