import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Camera,
  Check,
  Clock,
  Compass,
  Download,
  ImagePlus,
  Map as MapIcon,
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
  formatCoordinates,
  getCachedMiniMapCanvas,
  isValidCoordinatePair,
  loadMiniMapTileCanvas,
  reverseGeocodeLocation,
  type CoordinateFormat
} from '../lib/geoMap';
import {
  deleteNativeTimestampPhoto,
  getDeviceCoordinates,
  isCapacitorNative,
  listNativeTimestampPhotos,
  readNativeTimestampPhotoAsFile,
  readNativeTimestampPhotoDraft,
  saveNativeTimestampPhoto,
  shareFileToNativeWhatsApp,
  watchNativeOrientation,
  type RelativeRotationCW,
  type TimestampPhotoGalleryItem
} from '../lib/nativeBridge';
import {
  ASPECT_RATIOS,
  buildTimestampFilename,
  computeOrientedDimensions,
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
  type MiniMapStyle,
  type OutputImageFormat,
  type ResolutionPresetId,
  type StampPosition,
  type StampTheme,
  type TimeFormatStyle,
  type TimestampConfig
} from '../lib/timestampRenderer';

interface TimestampCameraDialogProps {
  open: boolean;
  targetName: string;
  onClose: () => void;
  onSendFile: (file: File) => Promise<boolean>;
  onNotify: (msg: string) => void;
}

type StudioTab = 'location' | 'content' | 'size' | 'style';

interface CapturedSource {
  drawable: HTMLCanvasElement | ImageBitmap;
  width: number;
  height: number;
  aspectRatioOverride?: number | null;
  fromGallery?: boolean;
  cleanup?: () => void;
}

const POSITION_OPTIONS: Array<{ id: StampPosition; label: string }> = [
  { id: 'bottom-left', label: 'Kiri Bawah' },
  { id: 'bottom-center', label: 'Tengah Bawah' },
  { id: 'bottom-right', label: 'Kanan Bawah' },
  { id: 'top-left', label: 'Kiri Atas' },
  { id: 'top-right', label: 'Kanan Atas' }
];

const THEME_OPTIONS: Array<{ id: StampTheme; label: string; swatch: string }> = [
  { id: 'industrial', label: 'Studio Gelap', swatch: '#E56440' },
  { id: 'amber-classic', label: 'Klasik Amber', swatch: '#FFB547' },
  { id: 'dark-card', label: 'Field Emerald', swatch: '#59A882' },
  { id: 'clean-light', label: 'Kartu Terang', swatch: '#FAF9F6' },
  { id: 'minimal', label: 'Putih Minimal', swatch: '#9E9E9E' }
];

const COLOR_SWATCHES = ['#FAF9F6', '#FFB547', '#E56440', '#59A882', '#93C5FD', '#191816'];

const SCALE_PRESETS: Array<{ label: string; scale: number }> = [
  { label: 'Kecil', scale: 0.75 },
  { label: 'Sedang', scale: 1.0 },
  { label: 'Besar', scale: 1.3 },
  { label: 'Jumbo', scale: 1.65 }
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

function makeThumbDataUrl(sourceCanvas: HTMLCanvasElement, maxEdge = 220): string {
  const sw = Math.max(1, sourceCanvas.width);
  const sh = Math.max(1, sourceCanvas.height);
  const scale = Math.min(1, maxEdge / Math.max(sw, sh));
  const tw = Math.max(32, Math.round(sw * scale));
  const th = Math.max(32, Math.round(sh * scale));
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = tw;
  thumbCanvas.height = th;
  const ctx = thumbCanvas.getContext('2d');
  if (!ctx) return '';
  ctx.drawImage(sourceCanvas, 0, 0, tw, th);
  try {
    return thumbCanvas.toDataURL('image/jpeg', 0.78);
  } catch {
    return '';
  }
}

function drawOrientedVideoFrame(
  targetCanvas: HTMLCanvasElement,
  video: HTMLVideoElement,
  rotationCW: RelativeRotationCW,
  mirrorHorizontal: boolean,
  rotate180 = false
): { width: number; height: number } {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const oriented = computeOrientedDimensions(vw, vh, rotationCW);
  if (targetCanvas.width !== oriented.width || targetCanvas.height !== oriented.height) {
    targetCanvas.width = oriented.width;
    targetCanvas.height = oriented.height;
  }
  const ctx = targetCanvas.getContext('2d');
  if (ctx) {
    ctx.save();
    ctx.clearRect(0, 0, oriented.width, oriented.height);
    ctx.translate(oriented.width / 2, oriented.height / 2);
    if (mirrorHorizontal) {
      ctx.scale(-1, 1);
    }
    const effectiveDeg = rotate180 ? -rotationCW + 180 : -rotationCW;
    if (effectiveDeg !== 0) {
      ctx.rotate((effectiveDeg * Math.PI) / 180);
    }
    ctx.drawImage(video, -vw / 2, -vh / 2, vw, vh);
    ctx.restore();
  }
  return oriented;
}

function shouldFlipCamera180(
  isNative: boolean,
  facingMode: 'environment' | 'user',
  rotationCW: RelativeRotationCW
): boolean {
  // On Android WebView, front camera video orientation in landscape (90/270) is 180 deg inverted
  // relative to rear camera when rotating portrait frames to landscape.
  return isNative && facingMode === 'user' && (rotationCW === 90 || rotationCW === 270);
}

function isCompactLandscapeViewport(): boolean {
  if (typeof window === 'undefined') return false;
  return window.innerWidth > window.innerHeight && window.innerHeight <= 620;
}

function waitForVideoFrame(video: HTMLVideoElement, timeoutMs = 2000): Promise<boolean> {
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
      video.removeEventListener('resize', check);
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
    video.addEventListener('resize', check);
    rafId = window.requestAnimationFrame(poll);
    const timer = window.setTimeout(
      () => finish(video.videoWidth > 0 && video.videoHeight > 0),
      timeoutMs
    );
  });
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
  const canvasFrameRef = useRef<HTMLDivElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const orientedCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const galleryPickerInputRef = useRef<HTMLInputElement>(null);
  const stageSizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });

  const [config, setConfig] = useState<TimestampConfig>(() => ({
    ...loadTimestampConfig(),
    clockMode: 'live',
    autoFetchLocation: true
  }));
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [gallerySheetOpen, setGallerySheetOpen] = useState(false);
  const [savedGallery, setSavedGallery] = useState<TimestampPhotoGalleryItem[]>([]);
  const [galleryBusyId, setGalleryBusyId] = useState<string | null>(null);
  const [isEditingFromHistory, setIsEditingFromHistory] = useState(false);
  const [activeTab, setActiveTab] = useState<StudioTab>('location');
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('user');
  const [relativeRotationCW, setRelativeRotationCW] = useState<RelativeRotationCW>(0);
  const [viewportLandscapeCompact, setViewportLandscapeCompact] = useState<boolean>(() =>
    isCompactLandscapeViewport()
  );
  const [cameraState, setCameraState] = useState<'idle' | 'starting' | 'live' | 'fallback'>('idle');
  const [cameraMessage, setCameraMessage] = useState('');
  const [cameraRetryTick, setCameraRetryTick] = useState(0);
  const [sourceSize, setSourceSize] = useState<{ width: number; height: number }>({
    width: 1280,
    height: 720
  });
  const [capturedSource, setCapturedSource] = useState<CapturedSource | null>(null);
  const [busyExport, setBusyExport] = useState(false);
  const savingLockRef = useRef(false);
  const [locatingStatus, setLocatingStatus] = useState<'idle' | 'gps' | 'address'>('idle');
  const [locationError, setLocationError] = useState('');
  const [miniMapCanvas, setMiniMapCanvas] = useState<HTMLCanvasElement | null>(null);
  const [liveTick, setLiveTick] = useState(() => Date.now());

  const isNative = useMemo(() => isCapacitorNative(), []);
  const [orientationReady, setOrientationReady] = useState(!isNative);
  const effectiveRotationCW: RelativeRotationCW = viewportLandscapeCompact
    ? 0
    : relativeRotationCW;
  const isVirtualLandscape = effectiveRotationCW === 90 || effectiveRotationCW === 270;
  const isLandscapeLayout = viewportLandscapeCompact || isVirtualLandscape;
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0
  });

  const configRef = useRef(config);
  configRef.current = config;
  const facingModeRef = useRef(facingMode);
  facingModeRef.current = facingMode;
  const rotationRef = useRef<RelativeRotationCW>(effectiveRotationCW);
  rotationRef.current = effectiveRotationCW;
  const isLandscapeRef = useRef(isLandscapeLayout);
  isLandscapeRef.current = isLandscapeLayout;
  const miniMapRef = useRef<HTMLCanvasElement | null>(miniMapCanvas);
  miniMapRef.current = miniMapCanvas;
  const autoLocatedSessionRef = useRef(false);
  const liveConfigBackupRef = useRef<TimestampConfig | null>(null);
  const editingGalleryUriRef = useRef<string | null>(null);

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

  const restoreLiveConfigIfEditing = useCallback(() => {
    editingGalleryUriRef.current = null;
    setIsEditingFromHistory(false);
    const backup = liveConfigBackupRef.current;
    if (backup) {
      liveConfigBackupRef.current = null;
      setConfig({ ...backup, clockMode: 'live', autoFetchLocation: true });
    } else {
      setConfig((prev) =>
        prev.clockMode === 'live' && prev.autoFetchLocation
          ? prev
          : { ...prev, clockMode: 'live', autoFetchLocation: true }
      );
    }
  }, []);

  const clearCapturedSource = useCallback(() => {
    setCapturedSource((prev) => {
      prev?.cleanup?.();
      return null;
    });
    restoreLiveConfigIfEditing();
  }, [restoreLiveConfigIfEditing]);

  const refreshAddressFromCoords = useCallback(
    async (lat: number, lon: number, silent = false) => {
      setLocatingStatus('address');
      try {
        const addr = await reverseGeocodeLocation(lat, lon);
        setConfig((prev) => ({
          ...prev,
          locationTitle: addr.title || prev.locationTitle,
          locationAddress: addr.subtitle || addr.fullAddress || prev.locationAddress
        }));
        setLocationError('');
        if (!silent) {
          onNotify('Alamat otomatis dari map diperbarui.');
        }
      } catch {
        setLocationError('Koordinat siap, namun alamat map gagal dimuat (periksa internet).');
      } finally {
        setLocatingStatus('idle');
      }
    },
    [onNotify]
  );

  const refreshGpsAndAddress = useCallback(
    async (silent = false) => {
      setLocatingStatus('gps');
      setLocationError('');
      try {
        const coords = await getDeviceCoordinates();
        const lat = Number(coords.latitude.toFixed(6));
        const lon = Number(coords.longitude.toFixed(6));
        const acc =
          typeof coords.accuracy === 'number' && Number.isFinite(coords.accuracy)
            ? Math.max(1, Math.round(coords.accuracy))
            : null;

        setConfig((prev) => ({
          ...prev,
          latitude: lat,
          longitude: lon,
          accuracyMeters: acc
        }));

        await refreshAddressFromCoords(lat, lon, silent);
      } catch (err) {
        setLocatingStatus('idle');
        const msg = err instanceof Error ? err.message : 'Gagal mengambil koordinat GPS.';
        setLocationError(msg);
        if (!silent) {
          onNotify(msg);
        }
      }
    },
    [onNotify, refreshAddressFromCoords]
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Reset to front camera on close/open and clean up on close
  useEffect(() => {
    if (!open) {
      autoLocatedSessionRef.current = false;
      setDrawerOpen(false);
      setGallerySheetOpen(false);
      setRelativeRotationCW(0);
      setFacingMode('user');
      setIsEditingFromHistory(false);
      orientedCanvasRef.current = null;
      restoreLiveConfigIfEditing();
      return;
    }
    setIsEditingFromHistory(false);
    setConfig((prev) =>
      prev.clockMode === 'live' && prev.autoFetchLocation
        ? prev
        : { ...prev, clockMode: 'live', autoFetchLocation: true }
    );
  }, [open, restoreLiveConfigIfEditing]);

  // Run GPS lookup and gallery listing AFTER camera stream is ready so camera opening is never slowed down
  useEffect(() => {
    if (!open || cameraState === 'idle' || cameraState === 'starting') return;

    if (isNative) {
      void listNativeTimestampPhotos().then((items) => {
        setSavedGallery(items);
      });
    }
    if (!autoLocatedSessionRef.current && !editingGalleryUriRef.current) {
      autoLocatedSessionRef.current = true;
      void refreshGpsAndAddress(true);
    }
  }, [cameraState, isNative, open, refreshGpsAndAddress]);

  // Follow device movement between Portrait and Landscape (both auto-rotate ON and OFF)
  useEffect(() => {
    if (!open) {
      setOrientationReady(!isNative);
      return;
    }

    const updateViewportLayout = () => {
      setViewportLandscapeCompact(isCompactLandscapeViewport());
    };
    updateViewportLayout();
    window.addEventListener('resize', updateViewportLayout);
    window.addEventListener('orientationchange', updateViewportLayout);

    let stopOrientation: (() => void) | null = null;
    let active = true;
    let readyFallbackTimer: number | null = null;
    if (isNative) {
      setOrientationReady(false);
      readyFallbackTimer = window.setTimeout(() => {
        if (active) setOrientationReady(true);
      }, 700);
      void watchNativeOrientation((rot) => {
        if (active) setRelativeRotationCW(rot);
      })
        .then((unsub) => {
          if (active) stopOrientation = unsub;
          else unsub();
        })
        .finally(() => {
          if (readyFallbackTimer !== null) {
            window.clearTimeout(readyFallbackTimer);
            readyFallbackTimer = null;
          }
          if (active) setOrientationReady(true);
        });
    } else {
      setOrientationReady(true);
    }

    return () => {
      active = false;
      if (readyFallbackTimer !== null) window.clearTimeout(readyFallbackTimer);
      window.removeEventListener('resize', updateViewportLayout);
      window.removeEventListener('orientationchange', updateViewportLayout);
      stopOrientation?.();
    };
  }, [isNative, open]);

  // Keep virtual-rotation viewport CSS vars & live canvas stage size synced in real time
  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    const frameEl = canvasFrameRef.current;

    const syncDimensions = () => {
      if (dialog) {
        const vw = dialog.clientWidth || window.innerWidth;
        const vh = dialog.clientHeight || window.innerHeight;
        if (vw > 0 && vh > 0) {
          dialog.style.setProperty('--ts-vw', `${vw}px`);
          dialog.style.setProperty('--ts-vh', `${vh}px`);
        }
      }
      if (frameEl && frameEl.clientWidth > 0 && frameEl.clientHeight > 0) {
        const next = { width: frameEl.clientWidth, height: frameEl.clientHeight };
        if (
          stageSizeRef.current.width !== next.width ||
          stageSizeRef.current.height !== next.height
        ) {
          stageSizeRef.current = next;
          setStageSize(next);
        }
      } else if (dialog) {
        const vw = dialog.clientWidth || window.innerWidth;
        const vh = dialog.clientHeight || window.innerHeight;
        const fallback = isVirtualLandscape
          ? { width: vh, height: vw }
          : { width: vw, height: vh };
        if (
          fallback.width > 0 &&
          fallback.height > 0 &&
          (stageSizeRef.current.width !== fallback.width ||
            stageSizeRef.current.height !== fallback.height)
        ) {
          stageSizeRef.current = fallback;
          setStageSize(fallback);
        }
      }
    };

    syncDimensions();
    const ro =
      typeof ResizeObserver === 'function' ? new ResizeObserver(() => syncDimensions()) : null;
    if (ro) {
      if (dialog) ro.observe(dialog);
      if (frameEl) ro.observe(frameEl);
    }
    window.addEventListener('resize', syncDimensions);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', syncDimensions);
    };
  }, [open, cameraState, capturedSource, drawerOpen, isVirtualLandscape]);

  // Load CORS-safe OpenStreetMap mini-map tile patch whenever coordinates or zoom change
  useEffect(() => {
    if (!open || !config.showMiniMap || config.mapStyle !== 'osm') {
      return;
    }
    if (!isValidCoordinatePair(config.latitude, config.longitude)) {
      setMiniMapCanvas(null);
      return;
    }

    const lat = config.latitude!;
    const lon = config.longitude!;
    const zoom = config.mapZoom;
    const cached = getCachedMiniMapCanvas(lat, lon, zoom);
    if (cached) {
      setMiniMapCanvas(cached);
      return;
    }

    let cancelled = false;
    void loadMiniMapTileCanvas(lat, lon, zoom).then((canvas) => {
      if (!cancelled) {
        setMiniMapCanvas(canvas);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, config.showMiniMap, config.mapStyle, config.latitude, config.longitude, config.mapZoom]);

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
    if (!orientationReady) {
      return;
    }

    let cancelled = false;
    async function startCamera() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraState('fallback');
        setCameraMessage(
          window.isSecureContext
            ? 'Perangkat ini belum mendukung kamera live WebView.'
            : 'Browser membatasi akses kamera live pada koneksi non-HTTPS.'
        );
        return;
      }

      setCameraState('starting');
      setCameraMessage('Mengaktifkan kamera live...');
      const ideal = getIdealCameraConstraint(configRef.current.resolutionPreset);

      const attemptStream = async (): Promise<MediaStream> => {
        try {
          return await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: facingMode },
              width: { ideal: ideal.width },
              height: { ideal: ideal.height }
            },
            audio: false
          });
        } catch (firstErr) {
          if (firstErr instanceof DOMException && firstErr.name === 'NotAllowedError') {
            throw firstErr;
          }
          try {
            return await navigator.mediaDevices.getUserMedia({
              video: { facingMode: { ideal: facingMode } },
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
        const stream = await attemptStream();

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
          // Some WebViews start playback automatically via autoPlay once metadata arrives
        }
        const gotFrame = await waitForVideoFrame(video, 2200);
        if (cancelled) return;

        if (!gotFrame || video.videoWidth <= 0 || video.videoHeight <= 0) {
          stopStream();
          setCameraState('fallback');
          setCameraMessage('Kamera terbuka namun belum mengirim gambar. Ketuk Muat Ulang Kamera Live.');
          return;
        }

        const [vTrack] = stream.getVideoTracks();
        if (vTrack) {
          vTrack.onended = () => {
            if (!cancelled) {
              setCameraState('fallback');
              setCameraMessage('Koneksi kamera terhenti. Ketuk Muat Ulang Kamera Live.');
            }
          };
        }

        setSourceSize({ width: video.videoWidth, height: video.videoHeight });
        setCameraState('live');
        setCameraMessage('');
      } catch (err) {
        if (cancelled) return;
        setCameraState('fallback');
        const msg =
          err instanceof DOMException && err.name === 'NotAllowedError'
            ? 'Izin kamera ditolak. Aktifkan izin kamera lalu ketuk Muat Ulang Kamera.'
            : 'Kamera live belum siap atau sedang dipakai aplikasi lain.';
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
    orientationReady,
    capturedSource,
    facingMode,
    cameraRetryTick,
    config.resolutionPreset,
    stopStream
  ]);

  useEffect(() => {
    if (!open) {
      clearCapturedSource();
    }
  }, [open, clearCapturedSource]);

  // Render captured image preview onto the full-screen canvas
  useEffect(() => {
    if (!open || !capturedSource) return;

    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const fullDims = computeTargetDimensions(
      capturedSource.width,
      capturedSource.height,
      config,
      capturedSource.aspectRatioOverride,
      Boolean(capturedSource.fromGallery)
    );
    const previewScale = Math.min(1, 1280 / Math.max(fullDims.width, fullDims.height));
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
    renderTimestampOverlay(ctx, pW, pH, config, new Date(liveTick), {
      miniMapSource: miniMapCanvas
    });
  }, [open, capturedSource, config, liveTick, miniMapCanvas]);

  // Render live video preview onto the full-screen canvas without 500ms loop restarts
  useEffect(() => {
    if (!open || capturedSource || cameraState !== 'live') return;

    let rafId = 0;
    const renderLoop = () => {
      rafId = window.requestAnimationFrame(renderLoop);
      const video = videoRef.current;
      const canvas = previewCanvasRef.current;
      if (video && canvas && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        try {
          const vw = video.videoWidth;
          const vh = video.videoHeight;
          const rot = rotationRef.current;
          const currentFacing = facingModeRef.current;
          const mirrorLivePreview = currentFacing === 'user';
          const flip180 = shouldFlipCamera180(isNative, currentFacing, rot);

          let drawSource: CanvasImageSource = video;
          let effW = vw;
          let effH = vh;
          let mirrorInCover = mirrorLivePreview;

          if (rot !== 0 || flip180) {
            if (!orientedCanvasRef.current) {
              orientedCanvasRef.current = document.createElement('canvas');
            }
            const oriented = drawOrientedVideoFrame(
              orientedCanvasRef.current,
              video,
              rot,
              mirrorLivePreview,
              flip180
            );
            drawSource = orientedCanvasRef.current;
            effW = oriented.width;
            effH = oriented.height;
            mirrorInCover = false;
          }

          setSourceSize((prev) =>
            prev.width === effW && prev.height === effH ? prev : { width: effW, height: effH }
          );

          const currentCfg = configRef.current;
          const stage = stageSizeRef.current;
          const landscapeStageRatio =
            isLandscapeRef.current &&
            currentCfg.aspectRatio === 'source' &&
            currentCfg.resolutionPreset !== 'custom' &&
            stage.width > 0 &&
            stage.height > 0
              ? stage.width / stage.height
              : null;

          const fullDims = computeTargetDimensions(effW, effH, currentCfg, landscapeStageRatio);
          const maxPreviewEdge = isNative ? 800 : 1080;
          const previewScale = Math.min(1, maxPreviewEdge / Math.max(fullDims.width, fullDims.height));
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
              drawSource,
              {
                width: pW,
                height: pH,
                sx: fullDims.sx,
                sy: fullDims.sy,
                sw: fullDims.sw,
                sh: fullDims.sh
              },
              mirrorInCover
            );
            renderTimestampOverlay(ctx, pW, pH, currentCfg, new Date(), {
              miniMapSource: miniMapRef.current
            });
          }
        } catch {
          // Keep live loop running if a single frame fails
        }
      }
    };

    rafId = window.requestAnimationFrame(renderLoop);
    return () => window.cancelAnimationFrame(rafId);
  }, [open, cameraState, capturedSource, isNative]);

  const activeAspectOverride = useMemo(() => {
    if (capturedSource) return capturedSource.aspectRatioOverride ?? null;
    if (
      isLandscapeLayout &&
      config.aspectRatio === 'source' &&
      config.resolutionPreset !== 'custom' &&
      stageSize.width > 0 &&
      stageSize.height > 0
    ) {
      return stageSize.width / stageSize.height;
    }
    return null;
  }, [
    capturedSource,
    config.aspectRatio,
    config.resolutionPreset,
    isLandscapeLayout,
    stageSize.height,
    stageSize.width
  ]);

  const outputDims = useMemo(
    () =>
      computeTargetDimensions(
        capturedSource?.width ?? sourceSize.width,
        capturedSource?.height ?? sourceSize.height,
        config,
        activeAspectOverride,
        Boolean(capturedSource?.fromGallery)
      ),
    [activeAspectOverride, capturedSource, config, sourceSize]
  );

  const hasValidCoords = isValidCoordinatePair(config.latitude, config.longitude);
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

    // Keep front camera captures mirrored to match the live viewfinder preview.
    const mirrorCaptured = facingMode === 'user';
    const flip180 = shouldFlipCamera180(isNative, facingMode, rotationRef.current);
    const rawCanvas = document.createElement('canvas');
    const oriented = drawOrientedVideoFrame(
      rawCanvas,
      video,
      rotationRef.current,
      mirrorCaptured,
      flip180
    );

    const capturedAspectOverride =
      isLandscapeLayout &&
      config.aspectRatio === 'source' &&
      config.resolutionPreset !== 'custom' &&
      stageSizeRef.current.width > 0 &&
      stageSizeRef.current.height > 0
        ? stageSizeRef.current.width / stageSizeRef.current.height
        : null;

    setIsEditingFromHistory(false);
    setConfig((prev) => (prev.clockMode === 'live' ? prev : { ...prev, clockMode: 'live' }));
    setSourceSize({ width: oriented.width, height: oriented.height });
    setCapturedSource({
      drawable: rawCanvas,
      width: oriented.width,
      height: oriented.height,
      aspectRatioOverride: capturedAspectOverride
    });
  }

  async function renderExportCanvas(): Promise<{
    canvas: HTMLCanvasElement;
    rawCanvas: HTMLCanvasElement;
    exportDate: Date;
  }> {
    if (!capturedSource) {
      throw new Error('Belum ada foto yang diambil.');
    }
    const dims = computeTargetDimensions(
      capturedSource.width,
      capturedSource.height,
      config,
      capturedSource.aspectRatioOverride,
      Boolean(capturedSource.fromGallery)
    );
    const rawCanvas = document.createElement('canvas');
    rawCanvas.width = dims.width;
    rawCanvas.height = dims.height;
    const rawCtx = rawCanvas.getContext('2d');
    if (!rawCtx) throw new Error('Canvas tidak tersedia.');

    drawCoverCroppedSource(rawCtx, capturedSource.drawable, dims, false);

    const outCanvas = document.createElement('canvas');
    outCanvas.width = dims.width;
    outCanvas.height = dims.height;
    const outCtx = outCanvas.getContext('2d');
    if (!outCtx) throw new Error('Canvas tidak tersedia.');

    let mapSource = miniMapCanvas;
    if (
      !mapSource &&
      config.showMiniMap &&
      config.mapStyle === 'osm' &&
      isValidCoordinatePair(config.latitude, config.longitude)
    ) {
      mapSource = await loadMiniMapTileCanvas(
        config.latitude!,
        config.longitude!,
        config.mapZoom
      );
      if (mapSource) setMiniMapCanvas(mapSource);
    }

    outCtx.drawImage(rawCanvas, 0, 0);
    const exportDate = new Date();
    renderTimestampOverlay(outCtx, dims.width, dims.height, config, exportDate, {
      miniMapSource: mapSource
    });
    return { canvas: outCanvas, rawCanvas, exportDate };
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

  async function decodeImageToCapturedSource(file: File): Promise<CapturedSource> {
    if (typeof createImageBitmap === 'function') {
      let bitmap: ImageBitmap;
      try {
        bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      } catch {
        bitmap = await createImageBitmap(file);
      }
      return {
        drawable: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close()
      };
    }

    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Gagal memuat gambar.'));
        el.src = url;
      });
      const imgCanvas = document.createElement('canvas');
      imgCanvas.width = img.naturalWidth;
      imgCanvas.height = img.naturalHeight;
      imgCanvas.getContext('2d')?.drawImage(img, 0, 0);
      return {
        drawable: imgCanvas,
        width: imgCanvas.width,
        height: imgCanvas.height
      };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function handleOpenGalleryItem(item: TimestampPhotoGalleryItem) {
    if (galleryBusyId) return;
    setGalleryBusyId(item.id);
    try {
      const draft = await readNativeTimestampPhotoDraft(item.uri);
      if (!liveConfigBackupRef.current) {
        liveConfigBackupRef.current = { ...configRef.current };
      }
      editingGalleryUriRef.current = item.uri;
      setIsEditingFromHistory(true);

      if (draft.hasEditableDraft && draft.metaJson) {
        try {
          const parsed = JSON.parse(draft.metaJson) as {
            config?: Partial<TimestampConfig>;
            manualDate?: string;
            manualTime?: string;
          };
          if (parsed?.config) {
            const merged: TimestampConfig = {
              ...configRef.current,
              ...parsed.config,
              clockMode: 'manual',
              manualDate:
                parsed.manualDate ||
                parsed.config.manualDate ||
                toLocalDateInputValue(new Date()),
              manualTime:
                parsed.manualTime ||
                parsed.config.manualTime ||
                toLocalTimeInputValue(new Date())
            };
            setConfig(merged);
          }
        } catch {
          // Keep current config if draft metadata fails to parse
        }
      }

      const decoded = await decodeImageToCapturedSource(draft.file);
      setCapturedSource((prev) => {
        prev?.cleanup?.();
        return { ...decoded, fromGallery: true };
      });
      setSourceSize({ width: decoded.width, height: decoded.height });

      setGallerySheetOpen(false);
      setActiveTab('content');
      setDrawerOpen(true);
      onNotify(
        draft.hasEditableDraft
          ? 'Foto siap diedit ulang — ubah teks, lokasi, atau jam tanpa menumpuk.'
          : 'Foto dimuat dari Galeri.'
      );
    } catch (err) {
      restoreLiveConfigIfEditing();
      onNotify(err instanceof Error ? err.message : 'Gagal membuka foto dari Galeri.');
    } finally {
      setGalleryBusyId(null);
    }
  }

  async function handleImportPhoneGalleryFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const looksLikeImage =
      file.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif|bmp|gif)$/i.test(file.name);
    if (!looksLikeImage) {
      onNotify('Pilih file foto atau gambar dari galeri HP.');
      return;
    }

    try {
      if (!liveConfigBackupRef.current) {
        liveConfigBackupRef.current = { ...configRef.current };
      }
      editingGalleryUriRef.current = null;
      setIsEditingFromHistory(true);

      const photoDate =
        typeof file.lastModified === 'number' && file.lastModified > 0
          ? new Date(file.lastModified)
          : new Date();

      setConfig((prev) => ({
        ...prev,
        clockMode: 'manual',
        manualDate: toLocalDateInputValue(photoDate),
        manualTime: toLocalTimeInputValue(photoDate)
      }));

      const decoded = await decodeImageToCapturedSource(file);
      setCapturedSource((prev) => {
        prev?.cleanup?.();
        return { ...decoded, fromGallery: true };
      });
      setSourceSize({ width: decoded.width, height: decoded.height });
      setGallerySheetOpen(false);
      setActiveTab('content');
      setDrawerOpen(true);
      onNotify('Foto dari galeri siap diedit — atur waktu, lokasi, atau gaya stamp.');
    } catch (err) {
      restoreLiveConfigIfEditing();
      onNotify(err instanceof Error ? err.message : 'Gagal memuat foto dari galeri HP.');
    }
  }

  async function handleSendGalleryItem(item: TimestampPhotoGalleryItem) {
    if (galleryBusyId) return;
    setGalleryBusyId(item.id);
    try {
      const file = await readNativeTimestampPhotoAsFile(item.uri);
      const ok = await onSendFile(file);
      if (ok) {
        setGallerySheetOpen(false);
        onClose();
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal mengirim foto.');
    } finally {
      setGalleryBusyId(null);
    }
  }

  async function handleShareGalleryItem(item: TimestampPhotoGalleryItem) {
    if (galleryBusyId) return;
    setGalleryBusyId(item.id);
    try {
      const file = await readNativeTimestampPhotoAsFile(item.uri);
      await shareFileToNativeWhatsApp({
        blob: file,
        filename: file.name,
        mimeType: file.type
      });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal membagikan foto ke WhatsApp.');
    } finally {
      setGalleryBusyId(null);
    }
  }

  async function handleDeleteGalleryItem(item: TimestampPhotoGalleryItem) {
    if (galleryBusyId) return;
    setGalleryBusyId(item.id);
    try {
      const ok = await deleteNativeTimestampPhoto(item.uri);
      if (ok) {
        setSavedGallery((prev) => prev.filter((x) => x.uri !== item.uri));
        onNotify('Foto dihapus dari Galeri.');
      } else {
        onNotify('Tidak dapat menghapus foto.');
      }
    } finally {
      setGalleryBusyId(null);
    }
  }

  async function handleSaveLocal() {
    if (!capturedSource || busyExport || savingLockRef.current) return;
    savingLockRef.current = true;
    setBusyExport(true);
    try {
      const { canvas, rawCanvas, exportDate } = await renderExportCanvas();
      const blob = await canvasToBlob(canvas, config.outputFormat, config.outputQuality);
      const filename = buildTimestampFilename(exportDate, config.outputFormat);
      const thumbDataUrl = makeThumbDataUrl(canvas);

      if (isNative) {
        const rawBlob = await canvasToBlob(rawCanvas, 'image/jpeg', 0.92);
        const effectiveStampDate =
          config.clockMode === 'manual' ? undefined : exportDate;
        const snapshotConfig: TimestampConfig = {
          ...config,
          clockMode: 'manual',
          manualDate:
            config.clockMode === 'manual'
              ? config.manualDate
              : toLocalDateInputValue(effectiveStampDate!),
          manualTime:
            config.clockMode === 'manual'
              ? config.manualTime
              : toLocalTimeInputValue(effectiveStampDate!)
        };
        const metaJson = JSON.stringify({
          config: snapshotConfig,
          manualDate: snapshotConfig.manualDate,
          manualTime: snapshotConfig.manualTime
        });
        const replacingUri = editingGalleryUriRef.current;

        const res = await saveNativeTimestampPhoto({
          blob,
          rawBlob,
          metaJson,
          replaceUri: replacingUri ?? undefined,
          filename,
          mimeType: config.outputFormat
        });
        const newEntry: TimestampPhotoGalleryItem = {
          id: res.uri || `${Date.now()}`,
          uri: res.uri,
          filename: res.filename,
          mimeType: res.mimeType || config.outputFormat,
          dateAdded: exportDate.getTime(),
          thumbDataUrl,
          hasEditableDraft: Boolean(res.hasEditableDraft)
        };
        setSavedGallery((prev) => [
          newEntry,
          ...prev.filter((item) => item.uri !== newEntry.uri && item.uri !== replacingUri)
        ]);
        clearCapturedSource();
        onNotify(
          replacingUri
            ? `Perubahan disimpan: ${res.filename}`
            : `${res.filename} tersimpan di Galeri (${res.location})`
        );
      } else {
        const file = new File([blob], filename, { type: config.outputFormat });
        triggerBrowserDownload(file);
        clearCapturedSource();
        onNotify(`Foto tersimpan: ${file.name}`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal menyimpan foto timestamp.');
    } finally {
      savingLockRef.current = false;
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
        await shareFileToNativeWhatsApp({
          blob,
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
          // Fall back to download when clipboard write is blocked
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

  function handleResetConfig() {
    const fresh = createDefaultTimestampConfig();
    setConfig(fresh);
    setMiniMapCanvas(null);
    void refreshGpsAndAddress(true);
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
      <h1 id="ts-dialog-title" className="visually-hidden">
        Kamera Timestamp Profesional
      </h1>

      <div
        className={`ts-fullscreen-shell ${drawerOpen ? 'drawer-open' : ''} ${
          isLandscapeLayout ? 'ts-landscape-compact' : ''
        } ${effectiveRotationCW !== 0 ? `ts-virtual-rot-${effectiveRotationCW}` : ''} ${
          capturedSource ? 'ts-mode-captured' : 'ts-mode-live'
        }`}
      >
        {/* Main Full-Bleed Camera & Preview Stage */}
        <div className="ts-stage-full">
          <video ref={videoRef} className="ts-source-video" playsInline muted autoPlay />
          <input
            ref={galleryPickerInputRef}
            type="file"
            accept="image/*"
            hidden
            aria-label="Pilih foto dari galeri HP"
            onChange={(e) => void handleImportPhoneGalleryFile(e)}
          />

          {capturedSource || cameraState === 'live' ? (
            <div ref={canvasFrameRef} className="ts-canvas-frame">
              <canvas
                ref={previewCanvasRef}
                className="ts-full-canvas"
                aria-label="Pratinjau kamera dengan timestamp dan peta lokasi"
              />
            </div>
          ) : (
            <div className="ts-fallback-stage">
              <Camera size={42} style={{ color: '#E56440' }} aria-hidden="true" />
              <p className="scanner-status-text">
                {cameraMessage || 'Mengaktifkan kamera live...'}
              </p>
              {cameraState === 'fallback' && (
                <div className="ts-fallback-btns">
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => setCameraRetryTick((t) => t + 1)}
                  >
                    <RefreshCw size={16} aria-hidden="true" />
                    Muat Ulang Kamera Live
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Top Floating Translucent HUD */}
          <div className="ts-hud-top">
            <div className="ts-hud-cluster">
              <button
                type="button"
                className="ts-hud-btn"
                autoFocus
                onClick={onClose}
                aria-label="Tutup kamera timestamp"
              >
                <X size={18} aria-hidden="true" />
              </button>

              <div className="ts-hud-pill ts-hud-status mono" aria-label="Resolusi dan skala stamp">
                <span className={`ts-live-dot ${capturedSource ? 'frozen' : ''}`} aria-hidden="true" />
                <span>{outputDims.width}×{outputDims.height}</span>
                <span>•</span>
                <span>{Math.round(config.textScale * 100)}%</span>
              </div>
            </div>

            <div className="ts-hud-cluster">
              <button
                type="button"
                className={`ts-hud-pill ${hasValidCoords ? 'gps-ok' : ''}`}
                disabled={locatingStatus !== 'idle'}
                onClick={() => void refreshGpsAndAddress(false)}
                title="Perbarui lokasi GPS dan alamat"
                aria-label="Perbarui lokasi GPS"
              >
                <MapPin size={13} aria-hidden="true" />
                <span>
                  {locatingStatus === 'gps'
                    ? 'Mencari GPS...'
                    : locatingStatus === 'address'
                      ? 'Memuat Alamat...'
                      : hasValidCoords
                        ? previewParts.locationTitle || 'GPS Siap'
                        : 'GPS Mati'}
                </span>
              </button>

              {!capturedSource && cameraState === 'live' && (
                <button
                  type="button"
                  className="ts-hud-btn"
                  onClick={() =>
                    setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))
                  }
                  title="Ganti kamera depan / belakang"
                  aria-label="Ganti kamera depan atau belakang"
                >
                  <SwitchCamera size={17} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          {/* Bottom Floating Shutter / Action HUD */}
          <div className={`ts-hud-bottom ${capturedSource ? 'ts-captured-bar' : 'ts-rail-right'}`}>
            {capturedSource ? (
              <div className="ts-captured-actions">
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
                  className="btn ts-glass-btn"
                  disabled={busyExport}
                  onClick={handleShareToWhatsApp}
                >
                  <Share2 size={15} aria-hidden="true" />
                  Share WA
                </button>
                <button
                  type="button"
                  className="btn ts-glass-btn"
                  disabled={busyExport}
                  onClick={handleSaveLocal}
                >
                  <Download size={15} aria-hidden="true" />
                  Simpan
                </button>
                <button
                  type="button"
                  className="btn ts-glass-btn"
                  disabled={busyExport}
                  onClick={() => setDrawerOpen((v) => !v)}
                >
                  <SlidersHorizontal size={15} aria-hidden="true" />
                  Edit Stamp
                </button>
                <button
                  type="button"
                  className="btn ts-glass-btn"
                  disabled={busyExport}
                  onClick={clearCapturedSource}
                >
                  <RotateCcw size={15} aria-hidden="true" />
                  Ulangi
                </button>
              </div>
            ) : (
              <div className="ts-live-shutter-bar">
                <div className="ts-hud-side">
                  <button
                    type="button"
                    className={`ts-hud-pill ts-gallery-btn ${savedGallery.length > 0 ? 'has-thumb' : ''}`}
                    onClick={() => setGallerySheetOpen(true)}
                    aria-label={
                      savedGallery.length > 0
                        ? `Buka riwayat foto timestamp (${savedGallery.length} foto)`
                        : 'Buka riwayat foto timestamp'
                    }
                  >
                    {savedGallery[0]?.thumbDataUrl ? (
                      <img
                        src={savedGallery[0].thumbDataUrl}
                        alt=""
                        className="ts-gallery-thumb"
                      />
                    ) : (
                      <Clock size={15} aria-hidden="true" />
                    )}
                    <span>
                      {savedGallery.length > 0 ? `Riwayat (${savedGallery.length})` : 'Riwayat'}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="ts-hud-pill"
                    onClick={() => galleryPickerInputRef.current?.click()}
                    aria-label="Pilih dan edit foto dari galeri HP"
                  >
                    <ImagePlus size={15} aria-hidden="true" />
                    <span>Galeri</span>
                  </button>
                </div>

                <button
                  type="button"
                  className="ts-shutter-ring"
                  disabled={cameraState === 'starting' || cameraState === 'idle'}
                  onClick={() => {
                    if (cameraState === 'live') {
                      handleCaptureFromLive();
                    } else if (cameraState === 'fallback') {
                      setCameraRetryTick((t) => t + 1);
                    }
                  }}
                  aria-label={
                    cameraState === 'live'
                      ? 'Ambil foto dengan timestamp'
                      : 'Muat ulang kamera live'
                  }
                >
                  <span className="ts-shutter-core">
                    {cameraState !== 'live' && <Camera size={22} aria-hidden="true" />}
                  </span>
                </button>

                <div className="ts-hud-side ts-hud-side-right">
                  <button
                    type="button"
                    className={`ts-hud-pill ${drawerOpen ? 'active' : ''}`}
                    aria-expanded={drawerOpen}
                    onClick={() => setDrawerOpen((v) => !v)}
                  >
                    <SlidersHorizontal size={15} aria-hidden="true" />
                    <span>{drawerOpen ? 'Tutup' : 'Atur'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {gallerySheetOpen && (
            <div className="ts-gallery-sheet" role="dialog" aria-label="Riwayat Kamera Timestamp">
              <div className="ts-gallery-sheet-head">
                <div>
                  <div className="ts-drawer-title">Riwayat Kamera Timestamp</div>
                  <span className="panel-kicker">
                    Tersimpan di Pictures/HayyanDrop ({savedGallery.length} foto)
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => galleryPickerInputRef.current?.click()}
                  >
                    <ImagePlus size={14} aria-hidden="true" />
                    <span>Galeri HP</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-icon"
                    onClick={() => setGallerySheetOpen(false)}
                    aria-label="Tutup riwayat timestamp"
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>
              </div>

              {savedGallery.length === 0 ? (
                <div className="ts-gallery-empty">
                  <p className="scanner-status-text">
                    Belum ada foto di riwayat timestamp. Ambil foto dari kamera live atau pilih foto dari galeri HP untuk diberi/diedit timestamp.
                  </p>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => galleryPickerInputRef.current?.click()}
                  >
                    <ImagePlus size={16} aria-hidden="true" />
                    Pilih Foto dari Galeri HP
                  </button>
                </div>
              ) : (
              <div className="ts-gallery-grid">
                {savedGallery.map((item) => {
                  const busyItem = galleryBusyId === item.id;
                  return (
                    <div key={item.uri} className="ts-gallery-card">
                      <button
                        type="button"
                        className="ts-gallery-preview-btn"
                        disabled={Boolean(galleryBusyId)}
                        onClick={() => void handleOpenGalleryItem(item)}
                        title="Buka foto"
                      >
                        <img
                          src={item.thumbDataUrl}
                          alt={item.filename}
                          className="ts-gallery-card-img"
                        />
                      </button>
                      <div className="ts-gallery-card-foot">
                        <span className="ts-gallery-name mono" title={item.filename}>
                          {item.filename}
                        </span>
                        <div className="ts-gallery-card-actions">
                          <button
                            type="button"
                            className="btn btn-icon btn-sm"
                            disabled={Boolean(galleryBusyId)}
                            onClick={() => void handleSendGalleryItem(item)}
                            title={`Kirim ke ${targetName}`}
                            aria-label={`Kirim ${item.filename}`}
                          >
                            <Send size={13} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="btn btn-icon btn-sm"
                            disabled={Boolean(galleryBusyId)}
                            onClick={() => void handleShareGalleryItem(item)}
                            title="Share WhatsApp"
                            aria-label={`Bagikan ${item.filename} ke WhatsApp`}
                          >
                            <Share2 size={13} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="btn btn-icon btn-sm"
                            disabled={Boolean(galleryBusyId)}
                            onClick={() => void handleDeleteGalleryItem(item)}
                            title="Hapus foto"
                            aria-label={`Hapus ${item.filename}`}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                          </button>
                        </div>
                        {busyItem && <span className="panel-kicker">Memproses...</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
              )}
            </div>
          )}
        </div>

        {/* Collapsible Studio Customizer Drawer */}
        {drawerOpen && (
          <aside className="ts-studio-drawer" aria-label="Panel pengaturan kamera timestamp">
            <div className="ts-drawer-head">
              <span className="ts-drawer-title">Pengaturan Timestamp</span>
              <button
                type="button"
                className="btn btn-icon"
                onClick={() => setDrawerOpen(false)}
                aria-label="Tutup panel pengaturan"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div className="segmented-bar ts-tabs" role="tablist" aria-label="Kategori pengaturan">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'location'}
                className="seg-btn"
                onClick={() => setActiveTab('location')}
              >
                <MapPin size={13} aria-hidden="true" />
                <span>Lokasi</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'content'}
                className="seg-btn"
                onClick={() => setActiveTab('content')}
              >
                <Type size={13} aria-hidden="true" />
                <span>Waktu</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'size'}
                className="seg-btn"
                onClick={() => setActiveTab('size')}
              >
                <SlidersHorizontal size={13} aria-hidden="true" />
                <span>Ukuran</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'style'}
                className="seg-btn"
                onClick={() => setActiveTab('style')}
              >
                <Palette size={13} aria-hidden="true" />
                <span>Gaya</span>
              </button>
            </div>

            <div className="ts-drawer-scroll">
              {activeTab === 'location' && (
                <div className="ts-panel-body">
                  <div className="ts-field-group">
                    <div className="ts-row-between">
                      <span className="ts-section-label">
                        <Compass size={14} aria-hidden="true" />
                        GPS & Alamat Otomatis
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={locatingStatus !== 'idle'}
                        onClick={() => void refreshGpsAndAddress(false)}
                      >
                        <RefreshCw
                          size={13}
                          className={locatingStatus !== 'idle' ? 'ts-spin' : ''}
                          aria-hidden="true"
                        />
                        {locatingStatus === 'gps'
                          ? 'Mencari GPS...'
                          : locatingStatus === 'address'
                            ? 'Ambil Alamat...'
                            : 'Deteksi Lokasi'}
                      </button>
                    </div>

                    <div className="ts-check-grid">
                      <label className="ts-check-chip">
                        <input
                          type="checkbox"
                          checked={config.showMiniMap}
                          onChange={(e) => updateConfig('showMiniMap', e.target.checked)}
                        />
                        <span>Mini-Map</span>
                      </label>
                      <label className="ts-check-chip">
                        <input
                          type="checkbox"
                          checked={config.showAddress}
                          onChange={(e) => updateConfig('showAddress', e.target.checked)}
                        />
                        <span>Alamat</span>
                      </label>
                      <label className="ts-check-chip">
                        <input
                          type="checkbox"
                          checked={config.showCoordinates}
                          onChange={(e) => updateConfig('showCoordinates', e.target.checked)}
                        />
                        <span>Koordinat</span>
                      </label>
                    </div>

                    {locationError && (
                      <p className="ts-inline-warn">{locationError}</p>
                    )}

                    <div className="ts-auto-loc-card">
                      <div className="ts-field">
                        <span className="ts-auto-loc-label">Koordinat Otomatis</span>
                        <div className="ts-coord-preview mono">
                          {hasValidCoords
                            ? formatCoordinates(
                                config.latitude!,
                                config.longitude!,
                                config.coordFormat
                              )
                            : locatingStatus === 'gps'
                              ? 'Mencari koordinat GPS...'
                              : 'Menunggu sinyal GPS...'}
                        </div>
                      </div>
                      <div className="ts-field">
                        <span className="ts-auto-loc-label">Alamat Lokasi Otomatis</span>
                        <div className="ts-auto-loc-box">
                          {config.locationTitle || config.locationAddress ? (
                            <>
                              {config.locationTitle && <strong>{config.locationTitle}</strong>}
                              {config.locationAddress && <span>{config.locationAddress}</span>}
                            </>
                          ) : (
                            <span className="panel-kicker">
                              {locatingStatus === 'address'
                                ? 'Memuat alamat otomatis dari peta...'
                                : 'Alamat terisi otomatis dari GPS & peta.'}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="ts-field-group">
                    <span className="ts-section-label">
                      <MapIcon size={14} aria-hidden="true" />
                      Tampilan Map Sederhana & Koordinat
                    </span>

                    <div className="ts-grid-2">
                      <div className="ts-field">
                        <label htmlFor="ts-map-style">Gaya Mini-Map</label>
                        <select
                          id="ts-map-style"
                          className="ts-input"
                          value={config.mapStyle}
                          onChange={(e) =>
                            updateConfig('mapStyle', e.target.value as MiniMapStyle)
                          }
                        >
                          <option value="osm">Peta Jalan (OSM)</option>
                          <option value="vector">Radar Vektor (Offline)</option>
                        </select>
                      </div>

                      <div className="ts-field">
                        <label htmlFor="ts-coord-format">Format Koordinat</label>
                        <select
                          id="ts-coord-format"
                          className="ts-input"
                          value={config.coordFormat}
                          onChange={(e) =>
                            updateConfig('coordFormat', e.target.value as CoordinateFormat)
                          }
                        >
                          <option value="decimal">Desimal (-6.208763°)</option>
                          <option value="dms">Derajat DMS (6°12&apos;S)</option>
                        </select>
                      </div>
                    </div>

                    {config.mapStyle === 'osm' && (
                      <div className="ts-field">
                        <div className="ts-row-between">
                          <label htmlFor="ts-map-zoom">Zoom Peta Mini</label>
                          <span className="mono panel-kicker">Z{config.mapZoom}</span>
                        </div>
                        <input
                          id="ts-map-zoom"
                          type="range"
                          min={13}
                          max={18}
                          step={1}
                          className="ts-range"
                          value={config.mapZoom}
                          onChange={(e) => updateConfig('mapZoom', Number(e.target.value))}
                        />
                      </div>
                    )}
                  </div>
                </div>
              )}

              {activeTab === 'content' && (
                <div className="ts-panel-body">
                  <div className="ts-field-group">
                    <div className="ts-row-between">
                      <span className="ts-section-label">
                        <Clock size={14} aria-hidden="true" />
                        Jam, Hari & Tanggal
                      </span>
                      {isEditingFromHistory ? (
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
                      ) : (
                        <span className="ts-value-badge">Otomatis</span>
                      )}
                    </div>

                    {isEditingFromHistory && config.clockMode === 'manual' && (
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
                        <div className="ts-row-between" style={{ gridColumn: '1 / -1' }}>
                          <span className="panel-kicker">
                            Hari otomatis mengikuti tanggal ({previewParts.dayText || 'nonaktif'}).
                          </span>
                          <button
                            type="button"
                            className="btn btn-sm btn-subtle"
                            onClick={handleSyncManualToNow}
                          >
                            Pakai Jam Sekarang
                          </button>
                        </div>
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
                          <option value="id-short">28 Des 2026</option>
                          <option value="id-long">28 Desember 2026</option>
                          <option value="numeric-dmy">28/12/2026</option>
                          <option value="iso-ymd">2026-12-28</option>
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
                          <option value="24h-sec">24 Jam (00:14:35)</option>
                          <option value="24h">24 Jam (00:14)</option>
                          <option value="12h-sec">12 Jam (12:14:35 AM)</option>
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
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={handleAddCustomLine}
                      >
                        <Plus size={13} aria-hidden="true" />
                        Tambah Teks
                      </button>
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
                                ? 'Contoh: Proyek / Petugas / Keterangan'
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
                        Ukuran Stamp & Teks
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
                        <label htmlFor="ts-quality-slider">Kualitas</label>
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
                    <span className="ts-section-label">Posisi Stamp di Foto</span>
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
                    <span className="ts-section-label">Tema Profesional</span>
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
                        <span>Kartu Latar Belakang</span>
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
                      aria-label="Transparansi kartu latar belakang"
                      value={config.backdropOpacity}
                      onChange={(e) => updateConfig('backdropOpacity', Number(e.target.value))}
                    />
                  </div>

                  <div className="ts-field-group">
                    <span className="ts-section-label">Urutan Teks Catatan</span>
                    <div className="ts-ratio-row">
                      <button
                        type="button"
                        className="btn btn-sm ts-choice-btn"
                        aria-pressed={config.customTextPlacement === 'above'}
                        onClick={() => updateConfig('customTextPlacement', 'above')}
                      >
                        Di Atas Tanggal & Lokasi
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm ts-choice-btn"
                        aria-pressed={config.customTextPlacement === 'below'}
                        onClick={() => updateConfig('customTextPlacement', 'below')}
                      >
                        Di Bawah Koordinat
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
          </aside>
        )}
      </div>
    </dialog>
  );
}
