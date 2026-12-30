import {
  formatCoordinates,
  isValidCoordinatePair,
  type CoordinateFormat
} from './geoMap';

export type ResolutionPresetId = 'original' | 'uhd4k' | 'fhd1080' | 'hd720' | 'sd480' | 'custom';
export type AspectRatioId = 'auto' | 'source' | '16:9' | '4:3' | '1:1' | '9:16' | '3:4';
export type StampPosition =
  | 'bottom-left'
  | 'bottom-right'
  | 'top-left'
  | 'top-right'
  | 'bottom-center';
export type StampTheme = 'industrial' | 'amber-classic' | 'minimal' | 'dark-card' | 'clean-light';
export type DateFormatStyle = 'id-short' | 'id-long' | 'numeric-dmy' | 'iso-ymd';
export type TimeFormatStyle = '24h-sec' | '24h' | '12h-sec';
export type OutputImageFormat = 'image/jpeg' | 'image/webp' | 'image/png';
export type MiniMapStyle = 'osm' | 'vector';

export interface CustomTextLine {
  id: string;
  text: string;
  enabled: boolean;
}

export interface TimestampConfig {
  resolutionPreset: ResolutionPresetId;
  customWidth: number;
  customHeight: number;
  aspectRatio: AspectRatioId;
  textScale: number; // 0.5 .. 2.2 (1.0 = default)
  stampPosition: StampPosition;
  stampTheme: StampTheme;
  textColor: string; // empty string = theme default
  showBackdrop: boolean;
  backdropOpacity: number; // 0.15 .. 0.92
  clockMode: 'live' | 'manual';
  manualDate: string; // YYYY-MM-DD
  manualTime: string; // HH:mm:ss
  customDayText: string; // empty = auto Indonesian weekday from date
  showDay: boolean;
  showDate: boolean;
  showTime: boolean;
  showTimezone: boolean;
  dateFormat: DateFormatStyle;
  timeFormat: TimeFormatStyle;
  customLines: CustomTextLine[];
  customTextPlacement: 'above' | 'below';
  outputFormat: OutputImageFormat;
  outputQuality: number; // 0.65 .. 1.0
  // GPS, Address & Mini-Map fields
  autoFetchLocation: boolean;
  showCoordinates: boolean;
  coordFormat: CoordinateFormat;
  showAddress: boolean;
  showMiniMap: boolean;
  mapStyle: MiniMapStyle;
  mapZoom: number; // 13 .. 18
  latitude: number | null;
  longitude: number | null;
  accuracyMeters: number | null;
  locationTitle: string;
  locationAddress: string;
}

export interface TargetDimensions {
  width: number;
  height: number;
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

export interface FormattedTimestampParts {
  dayText: string;
  dateText: string;
  timeText: string;
  dateTimeLine: string;
  locationTitle: string;
  locationAddress: string;
  coordLine: string;
  customTextLines: string[];
}

export interface RenderOverlayOptions {
  miniMapSource?: CanvasImageSource | null;
}

const STORAGE_KEY = 'hayyandrop-timestamp-config-v1';

const INDONESIAN_DAYS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const INDONESIAN_MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'Mei',
  'Jun',
  'Jul',
  'Agu',
  'Sep',
  'Okt',
  'Nov',
  'Des'
];
const INDONESIAN_MONTHS_LONG = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember'
];

export const RESOLUTION_PRESETS: Array<{
  id: ResolutionPresetId;
  label: string;
  longEdge: number | null;
  hint: string;
}> = [
  { id: 'original', label: 'Asli Kamera', longEdge: null, hint: 'Ikuti sensor/foto' },
  { id: 'uhd4k', label: '4K UHD', longEdge: 3840, hint: 'Maks 3840px' },
  { id: 'fhd1080', label: 'Full HD (1080p)', longEdge: 1920, hint: 'Maks 1920px' },
  { id: 'hd720', label: 'HD (720p)', longEdge: 1280, hint: 'Maks 1280px' },
  { id: 'sd480', label: 'SD (480p)', longEdge: 854, hint: 'Maks 854px' },
  { id: 'custom', label: 'Custom (Px)', longEdge: null, hint: 'Atur manual' }
];

export const ASPECT_RATIOS: Array<{ id: AspectRatioId; label: string; ratio: number | null }> = [
  { id: 'auto', label: 'Auto', ratio: null },
  { id: 'source', label: 'Asli', ratio: null },
  { id: '16:9', label: '16:9', ratio: 16 / 9 },
  { id: '4:3', label: '4:3', ratio: 4 / 3 },
  { id: '1:1', label: '1:1', ratio: 1 },
  { id: '3:4', label: '3:4', ratio: 3 / 4 },
  { id: '9:16', label: '9:16', ratio: 9 / 16 }
];

function pad2(n: number): string {
  return String(Math.floor(n)).padStart(2, '0');
}

export function toLocalDateInputValue(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function toLocalTimeInputValue(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function createDefaultTimestampConfig(now = new Date()): TimestampConfig {
  return {
    resolutionPreset: 'fhd1080',
    customWidth: 1600,
    customHeight: 1200,
    aspectRatio: 'auto',
    textScale: 1,
    stampPosition: 'bottom-left',
    stampTheme: 'industrial',
    textColor: '',
    showBackdrop: true,
    backdropOpacity: 0.72,
    clockMode: 'live',
    manualDate: toLocalDateInputValue(now),
    manualTime: toLocalTimeInputValue(now),
    customDayText: '',
    showDay: true,
    showDate: true,
    showTime: true,
    showTimezone: true,
    dateFormat: 'id-short',
    timeFormat: '24h-sec',
    customLines: [{ id: 'line-note', text: '', enabled: true }],
    customTextPlacement: 'below',
    outputFormat: 'image/jpeg',
    outputQuality: 0.92,
    autoFetchLocation: true,
    showCoordinates: true,
    coordFormat: 'decimal',
    showAddress: true,
    showMiniMap: true,
    mapStyle: 'osm',
    mapZoom: 16,
    latitude: null,
    longitude: null,
    accuracyMeters: null,
    locationTitle: '',
    locationAddress: ''
  };
}

export function sanitizeStampText(input: string, maxLen = 180): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += input[i];
    } else if (code === 0x09) {
      out += ' ';
    }
    if (out.length >= maxLen) break;
  }
  return out;
}

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.min(max, Math.max(min, val));
}

export function loadTimestampConfig(): TimestampConfig {
  const defaults = createDefaultTimestampConfig();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<TimestampConfig>;
    if (!parsed || typeof parsed !== 'object') return defaults;

    const validRes = RESOLUTION_PRESETS.some((r) => r.id === parsed.resolutionPreset);
    const validAspect = ASPECT_RATIOS.some((a) => a.id === parsed.aspectRatio);
    const validPos: StampPosition[] = [
      'bottom-left',
      'bottom-right',
      'top-left',
      'top-right',
      'bottom-center'
    ];
    const validThemes: StampTheme[] = [
      'industrial',
      'amber-classic',
      'minimal',
      'dark-card',
      'clean-light'
    ];
    const validDateFmt: DateFormatStyle[] = ['id-short', 'id-long', 'numeric-dmy', 'iso-ymd'];
    const validTimeFmt: TimeFormatStyle[] = ['24h-sec', '24h', '12h-sec'];
    const validOutFmt: OutputImageFormat[] = ['image/jpeg', 'image/webp', 'image/png'];

    const lines: CustomTextLine[] = Array.isArray(parsed.customLines)
      ? parsed.customLines
          .slice(0, 8)
          .filter((l): l is CustomTextLine => Boolean(l && typeof l.id === 'string'))
          .map((l) => ({
            id: l.id,
            text: sanitizeStampText(String(l.text ?? ''), 120),
            enabled: Boolean(l.enabled)
          }))
      : defaults.customLines;

    const lat =
      typeof parsed.latitude === 'number' && Number.isFinite(parsed.latitude)
        ? clamp(parsed.latitude, -90, 90)
        : null;
    const lon =
      typeof parsed.longitude === 'number' && Number.isFinite(parsed.longitude)
        ? clamp(parsed.longitude, -180, 180)
        : null;

    return {
      resolutionPreset: validRes ? parsed.resolutionPreset! : defaults.resolutionPreset,
      customWidth: Math.round(clamp(Number(parsed.customWidth ?? defaults.customWidth), 160, 4096)),
      customHeight: Math.round(clamp(Number(parsed.customHeight ?? defaults.customHeight), 160, 4096)),
      aspectRatio: validAspect ? parsed.aspectRatio! : defaults.aspectRatio,
      textScale: clamp(Number(parsed.textScale ?? defaults.textScale), 0.5, 2.2),
      stampPosition: validPos.includes(parsed.stampPosition as StampPosition)
        ? (parsed.stampPosition as StampPosition)
        : defaults.stampPosition,
      stampTheme: validThemes.includes(parsed.stampTheme as StampTheme)
        ? (parsed.stampTheme as StampTheme)
        : defaults.stampTheme,
      textColor:
        typeof parsed.textColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(parsed.textColor)
          ? parsed.textColor
          : '',
      showBackdrop:
        typeof parsed.showBackdrop === 'boolean' ? parsed.showBackdrop : defaults.showBackdrop,
      backdropOpacity: clamp(Number(parsed.backdropOpacity ?? defaults.backdropOpacity), 0.1, 0.95),
      clockMode: parsed.clockMode === 'manual' ? 'manual' : 'live',
      manualDate:
        typeof parsed.manualDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.manualDate)
          ? parsed.manualDate
          : defaults.manualDate,
      manualTime:
        typeof parsed.manualTime === 'string' && /^\d{2}:\d{2}(:\d{2})?$/.test(parsed.manualTime)
          ? parsed.manualTime.length === 5
            ? `${parsed.manualTime}:00`
            : parsed.manualTime
          : defaults.manualTime,
      customDayText:
        typeof parsed.customDayText === 'string'
          ? sanitizeStampText(parsed.customDayText, 40)
          : defaults.customDayText,
      showDay: typeof parsed.showDay === 'boolean' ? parsed.showDay : defaults.showDay,
      showDate: typeof parsed.showDate === 'boolean' ? parsed.showDate : defaults.showDate,
      showTime: typeof parsed.showTime === 'boolean' ? parsed.showTime : defaults.showTime,
      showTimezone:
        typeof parsed.showTimezone === 'boolean' ? parsed.showTimezone : defaults.showTimezone,
      dateFormat: validDateFmt.includes(parsed.dateFormat as DateFormatStyle)
        ? (parsed.dateFormat as DateFormatStyle)
        : defaults.dateFormat,
      timeFormat: validTimeFmt.includes(parsed.timeFormat as TimeFormatStyle)
        ? (parsed.timeFormat as TimeFormatStyle)
        : defaults.timeFormat,
      customLines: lines.length > 0 ? lines : defaults.customLines,
      customTextPlacement: parsed.customTextPlacement === 'above' ? 'above' : 'below',
      outputFormat: validOutFmt.includes(parsed.outputFormat as OutputImageFormat)
        ? (parsed.outputFormat as OutputImageFormat)
        : defaults.outputFormat,
      outputQuality: clamp(Number(parsed.outputQuality ?? defaults.outputQuality), 0.6, 1),
      autoFetchLocation:
        typeof parsed.autoFetchLocation === 'boolean'
          ? parsed.autoFetchLocation
          : defaults.autoFetchLocation,
      showCoordinates:
        typeof parsed.showCoordinates === 'boolean'
          ? parsed.showCoordinates
          : defaults.showCoordinates,
      coordFormat: parsed.coordFormat === 'dms' ? 'dms' : 'decimal',
      showAddress:
        typeof parsed.showAddress === 'boolean' ? parsed.showAddress : defaults.showAddress,
      showMiniMap:
        typeof parsed.showMiniMap === 'boolean' ? parsed.showMiniMap : defaults.showMiniMap,
      mapStyle: parsed.mapStyle === 'vector' ? 'vector' : 'osm',
      mapZoom: Math.round(clamp(Number(parsed.mapZoom ?? defaults.mapZoom), 13, 18)),
      latitude: lat,
      longitude: lon,
      accuracyMeters:
        typeof parsed.accuracyMeters === 'number' && Number.isFinite(parsed.accuracyMeters)
          ? Math.max(1, Math.round(parsed.accuracyMeters))
          : null,
      locationTitle:
        typeof parsed.locationTitle === 'string'
          ? sanitizeStampText(parsed.locationTitle, 100)
          : defaults.locationTitle,
      locationAddress:
        typeof parsed.locationAddress === 'string'
          ? sanitizeStampText(parsed.locationAddress, 220)
          : defaults.locationAddress
    };
  } catch {
    return defaults;
  }
}

export function saveTimestampConfig(config: TimestampConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota errors
  }
}

export function computeOrientedDimensions(
  srcWidth: number,
  srcHeight: number,
  rotationCW: 0 | 90 | 180 | 270
): { width: number; height: number } {
  const safeW = Math.max(1, Math.round(srcWidth));
  const safeH = Math.max(1, Math.round(srcHeight));
  if (rotationCW === 90 || rotationCW === 270) {
    return { width: safeH, height: safeW };
  }
  return { width: safeW, height: safeH };
}

export function computeTargetDimensions(
  srcWidth: number,
  srcHeight: number,
  config: Pick<TimestampConfig, 'resolutionPreset' | 'customWidth' | 'customHeight' | 'aspectRatio'>,
  targetAspectRatioOverride?: number | null,
  autoPreferSourceRatio = false
): TargetDimensions {
  const safeSrcW = Math.max(1, Math.round(srcWidth));
  const safeSrcH = Math.max(1, Math.round(srcHeight));
  const srcRatio = safeSrcW / safeSrcH;

  if (config.resolutionPreset === 'custom') {
    const outW = Math.round(clamp(config.customWidth, 160, 4096));
    const outH = Math.round(clamp(config.customHeight, 160, 4096));
    const outRatio = outW / outH;
    let sx = 0;
    let sy = 0;
    let sw = safeSrcW;
    let sh = safeSrcH;

    if (srcRatio > outRatio) {
      sw = Math.max(1, Math.round(safeSrcH * outRatio));
      sx = Math.round((safeSrcW - sw) / 2);
    } else if (srcRatio < outRatio) {
      sh = Math.max(1, Math.round(safeSrcW / outRatio));
      sy = Math.round((safeSrcH - sh) / 2);
    }
    return { width: outW, height: outH, sx, sy, sw, sh };
  }

  const aspectEntry = ASPECT_RATIOS.find((a) => a.id === config.aspectRatio);
  const validOverride =
    typeof targetAspectRatioOverride === 'number' &&
    Number.isFinite(targetAspectRatioOverride) &&
    targetAspectRatioOverride > 0.2 &&
    targetAspectRatioOverride < 5
      ? targetAspectRatioOverride
      : null;
  let targetRatio: number;
  if (config.aspectRatio === 'auto') {
    targetRatio = autoPreferSourceRatio
      ? srcRatio
      : srcRatio >= 1
        ? 16 / 9
        : 9 / 16;
  } else {
    targetRatio = aspectEntry?.ratio ?? validOverride ?? srcRatio;
  }

  let sx = 0;
  let sy = 0;
  let sw = safeSrcW;
  let sh = safeSrcH;

  if (Math.abs(srcRatio - targetRatio) > 0.002) {
    if (srcRatio > targetRatio) {
      sw = Math.max(1, Math.round(safeSrcH * targetRatio));
      sx = Math.round((safeSrcW - sw) / 2);
    } else {
      sh = Math.max(1, Math.round(safeSrcW / targetRatio));
      sy = Math.round((safeSrcH - sh) / 2);
    }
  }

  const preset = RESOLUTION_PRESETS.find((r) => r.id === config.resolutionPreset);
  const maxEdge = preset?.longEdge ?? null;

  let outW = sw;
  let outH = sh;

  if (maxEdge !== null) {
    if (targetRatio >= 1) {
      outW = Math.round(clamp(maxEdge, 160, 4096));
      outH = Math.max(160, Math.round(outW / targetRatio));
    } else {
      outH = Math.round(clamp(maxEdge, 160, 4096));
      outW = Math.max(160, Math.round(outH * targetRatio));
    }
  } else {
    const currentLong = Math.max(outW, outH);
    if (currentLong > 4096) {
      const factor = 4096 / currentLong;
      outW = Math.max(160, Math.round(outW * factor));
      outH = Math.max(160, Math.round(outH * factor));
    }
  }

  outW = Math.max(160, Math.round(outW / 2) * 2);
  outH = Math.max(160, Math.round(outH / 2) * 2);

  return { width: outW, height: outH, sx, sy, sw, sh };
}

export function resolveEffectiveDate(config: TimestampConfig, liveNow = new Date()): Date {
  if (config.clockMode === 'live') {
    return liveNow;
  }

  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(config.manualDate);
  const timeMatch = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(config.manualTime);

  const year = dateMatch ? Number(dateMatch[1]) : liveNow.getFullYear();
  const month = dateMatch ? Number(dateMatch[2]) - 1 : liveNow.getMonth();
  const day = dateMatch ? Number(dateMatch[3]) : liveNow.getDate();

  const hours = timeMatch ? Number(timeMatch[1]) : liveNow.getHours();
  const minutes = timeMatch ? Number(timeMatch[2]) : liveNow.getMinutes();
  const seconds = timeMatch && timeMatch[3] ? Number(timeMatch[3]) : 0;

  const constructed = new Date(year, month, day, hours, minutes, seconds);
  return Number.isNaN(constructed.getTime()) ? liveNow : constructed;
}

export function getIndonesianTimezoneLabel(date: Date): string {
  const offsetMin = -date.getTimezoneOffset();
  if (offsetMin === 420) return 'WIB';
  if (offsetMin === 480) return 'WITA';
  if (offsetMin === 540) return 'WIT';
  const sign = offsetMin >= 0 ? '+' : '-';
  const absH = Math.floor(Math.abs(offsetMin) / 60);
  const absM = Math.abs(offsetMin) % 60;
  return absM === 0 ? `UTC${sign}${absH}` : `UTC${sign}${absH}:${pad2(absM)}`;
}

export function formatTimestampParts(
  config: TimestampConfig,
  liveNow = new Date()
): FormattedTimestampParts {
  const effective = resolveEffectiveDate(config, liveNow);

  const autoDay = INDONESIAN_DAYS[effective.getDay()] ?? '';
  const dayText = config.showDay ? autoDay : '';

  const d = effective.getDate();
  const m = effective.getMonth();
  const y = effective.getFullYear();

  let dateText = '';
  if (config.showDate) {
    if (config.dateFormat === 'id-long') {
      dateText = `${d} ${INDONESIAN_MONTHS_LONG[m]} ${y}`;
    } else if (config.dateFormat === 'numeric-dmy') {
      dateText = `${pad2(d)}/${pad2(m + 1)}/${y}`;
    } else if (config.dateFormat === 'iso-ymd') {
      dateText = `${y}-${pad2(m + 1)}-${pad2(d)}`;
    } else {
      dateText = `${d} ${INDONESIAN_MONTHS_SHORT[m]} ${y}`;
    }
  }

  let timeText = '';
  if (config.showTime) {
    const h = effective.getHours();
    const min = effective.getMinutes();
    const sec = effective.getSeconds();
    if (config.timeFormat === '12h-sec') {
      const suffix = h >= 12 ? 'PM' : 'AM';
      const h12 = h % 12 === 0 ? 12 : h % 12;
      timeText = `${pad2(h12)}:${pad2(min)}:${pad2(sec)} ${suffix}`;
    } else if (config.timeFormat === '24h') {
      timeText = `${pad2(h)}:${pad2(min)}`;
    } else {
      timeText = `${pad2(h)}:${pad2(min)}:${pad2(sec)}`;
    }
    if (config.showTimezone) {
      timeText = `${timeText} ${getIndonesianTimezoneLabel(effective)}`;
    }
  }

  const headerParts: string[] = [];
  if (dayText && dateText) {
    headerParts.push(`${dayText}, ${dateText}`);
  } else if (dayText) {
    headerParts.push(dayText);
  } else if (dateText) {
    headerParts.push(dateText);
  }
  if (timeText) {
    headerParts.push(timeText);
  }

  const hasCoords = isValidCoordinatePair(config.latitude, config.longitude);
  let coordLine = '';
  if (config.showCoordinates && hasCoords) {
    coordLine = formatCoordinates(
      config.latitude!,
      config.longitude!,
      config.coordFormat
    );
  }

  const locationTitle = config.showAddress
    ? sanitizeStampText(config.locationTitle, 100).trim()
    : '';
  const locationAddress = config.showAddress
    ? sanitizeStampText(config.locationAddress, 220).trim()
    : '';

  const customTextLines = config.customLines
    .filter((line) => line.enabled)
    .map((line) => sanitizeStampText(line.text, 120).trim())
    .filter(Boolean);

  return {
    dayText,
    dateText,
    timeText,
    dateTimeLine: headerParts.join(' • '),
    locationTitle,
    locationAddress,
    coordLine,
    customTextLines
  };
}

export function drawCoverCroppedSource(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  dims: TargetDimensions,
  mirrorHorizontal = false
): void {
  ctx.save();
  if (mirrorHorizontal) {
    ctx.translate(dims.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(
    source,
    dims.sx,
    dims.sy,
    dims.sw,
    dims.sh,
    0,
    0,
    dims.width,
    dims.height
  );
  ctx.restore();
}

interface ThemeColors {
  primaryColor: string;
  titleColor: string;
  secondaryColor: string;
  mutedColor: string;
  accentBar: string;
  cardFill: string;
  cardStroke: string;
  dividerColor: string;
  isLightCard: boolean;
}

function getThemeColors(config: TimestampConfig): ThemeColors {
  const custom = config.textColor.trim();
  const alpha = clamp(config.backdropOpacity, 0.12, 0.95);

  switch (config.stampTheme) {
    case 'amber-classic':
      return {
        primaryColor: custom || '#FFB547',
        titleColor: custom || '#FAF9F6',
        secondaryColor: custom || '#E6DFD3',
        mutedColor: custom || '#C9BFA9',
        accentBar: '#FFB547',
        cardFill: `rgba(18, 17, 15, ${alpha})`,
        cardStroke: 'rgba(255, 181, 71, 0.38)',
        dividerColor: 'rgba(255, 181, 71, 0.22)',
        isLightCard: false
      };
    case 'clean-light':
      return {
        primaryColor: custom || '#C8401B',
        titleColor: custom || '#191816',
        secondaryColor: custom || '#3B3832',
        mutedColor: custom || '#5B574F',
        accentBar: '#C8401B',
        cardFill: `rgba(250, 249, 246, ${Math.min(0.95, alpha + 0.15)})`,
        cardStroke: 'rgba(25, 24, 22, 0.14)',
        dividerColor: 'rgba(25, 24, 22, 0.12)',
        isLightCard: true
      };
    case 'minimal':
      return {
        primaryColor: custom || '#FFFFFF',
        titleColor: custom || '#FFFFFF',
        secondaryColor: custom || 'rgba(255, 255, 255, 0.92)',
        mutedColor: custom || 'rgba(255, 255, 255, 0.78)',
        accentBar: 'rgba(255, 255, 255, 0.85)',
        cardFill: `rgba(16, 16, 16, ${alpha * 0.68})`,
        cardStroke: 'rgba(255, 255, 255, 0.2)',
        dividerColor: 'rgba(255, 255, 255, 0.18)',
        isLightCard: false
      };
    case 'dark-card':
      return {
        primaryColor: custom || '#59A882',
        titleColor: custom || '#FAF9F6',
        secondaryColor: custom || '#DDD7CA',
        mutedColor: custom || '#ABA496',
        accentBar: '#59A882',
        cardFill: `rgba(17, 19, 18, ${Math.min(0.94, alpha + 0.14)})`,
        cardStroke: 'rgba(89, 168, 130, 0.35)',
        dividerColor: 'rgba(214, 208, 196, 0.18)',
        isLightCard: false
      };
    case 'industrial':
    default:
      return {
        primaryColor: custom || '#FAF9F6',
        titleColor: custom || '#FFFFFF',
        secondaryColor: custom || '#E6E1D6',
        mutedColor: custom || '#C4BEB2',
        accentBar: '#E56440',
        cardFill: `rgba(20, 19, 17, ${alpha})`,
        cardStroke: 'rgba(229, 100, 64, 0.42)',
        dividerColor: 'rgba(250, 249, 246, 0.16)',
        isLightCard: false
      };
  }
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  font: string,
  maxWidth: number,
  maxLines = 4
): string[] {
  if (!text) return [];
  ctx.font = font;
  if (ctx.measureText(text).width <= maxWidth) return [text];

  const words = text.split(/\s+/);
  const out: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth || !current) {
      current = candidate;
    } else {
      out.push(current);
      current = word;
      if (out.length >= maxLines) break;
    }
  }
  if (current && out.length < maxLines) {
    out.push(current);
  }
  return out;
}

function drawVectorMiniMap(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  lat: number,
  lon: number,
  accentColor: string
): void {
  const bg = ctx.createLinearGradient(x, y, x + size, y + size);
  bg.addColorStop(0, '#1B232B');
  bg.addColorStop(1, '#12181E');
  ctx.fillStyle = bg;
  ctx.fillRect(x, y, size, size);

  const fracX = ((lon * 1000) % 1 + 1) % 1;
  const fracY = ((lat * 1000) % 1 + 1) % 1;
  const step = size / 4;

  ctx.strokeStyle = 'rgba(148, 179, 206, 0.16)';
  ctx.lineWidth = Math.max(1, size * 0.008);
  for (let i = -1; i <= 5; i += 1) {
    const gx = x + i * step - fracX * step * 0.5;
    const gy = y + i * step - fracY * step * 0.5;
    ctx.beginPath();
    ctx.moveTo(gx, y);
    ctx.lineTo(gx, y + size);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x, gy);
    ctx.lineTo(x + size, gy);
    ctx.stroke();
  }

  ctx.strokeStyle = 'rgba(229, 100, 64, 0.28)';
  ctx.lineWidth = Math.max(1.5, size * 0.022);
  ctx.beginPath();
  ctx.moveTo(x, y + size * 0.68);
  ctx.quadraticCurveTo(x + size * 0.45, y + size * 0.52, x + size, y + size * 0.34);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(250, 249, 246, 0.18)';
  ctx.lineWidth = Math.max(1.2, size * 0.016);
  ctx.beginPath();
  ctx.moveTo(x + size * 0.28, y);
  ctx.lineTo(x + size * 0.64, y + size);
  ctx.stroke();

  const cx = x + size / 2;
  const cy = y + size / 2;
  ctx.strokeStyle = accentColor;
  ctx.globalAlpha = 0.28;
  ctx.lineWidth = Math.max(1, size * 0.012);
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.22, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 0.14;
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.38, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function drawMiniMapCard(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  config: TimestampConfig,
  colors: ThemeColors,
  miniMapSource?: CanvasImageSource | null
): void {
  const lat = config.latitude!;
  const lon = config.longitude!;
  const radius = Math.max(6, Math.round(size * 0.09));

  ctx.save();
  drawRoundedRect(ctx, x, y, size, size, radius);
  ctx.clip();

  if (miniMapSource && config.mapStyle === 'osm') {
    ctx.drawImage(miniMapSource, x, y, size, size);
    ctx.fillStyle = 'rgba(15, 16, 18, 0.12)';
    ctx.fillRect(x, y, size, size);
  } else {
    drawVectorMiniMap(ctx, x, y, size, lat, lon, colors.accentBar);
  }

  const cx = x + size / 2;
  const cy = y + size / 2;
  const pinR = Math.max(4.5, size * 0.056);

  ctx.beginPath();
  ctx.arc(cx, cy, pinR * 2.5, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(200, 64, 27, 0.26)';
  ctx.fill();

  const tipY = cy;
  const headY = cy - pinR * 1.45;
  ctx.beginPath();
  ctx.arc(cx, headY, pinR, Math.PI * 0.85, Math.PI * 0.15, false);
  ctx.lineTo(cx, tipY);
  ctx.closePath();
  ctx.fillStyle = '#E54826';
  ctx.fill();
  ctx.lineWidth = Math.max(1.4, size * 0.015);
  ctx.strokeStyle = '#FFFFFF';
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, headY, pinR * 0.36, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();

  const badgePad = Math.max(4, Math.round(size * 0.05));
  const badgeFontSize = Math.max(8, Math.round(size * 0.105));
  const badgeSize = Math.round(badgeFontSize * 1.5);
  drawRoundedRect(ctx, x + badgePad, y + badgePad, badgeSize, badgeSize, badgeSize * 0.3);
  ctx.fillStyle = 'rgba(20, 19, 17, 0.78)';
  ctx.fill();

  ctx.font = `700 ${badgeFontSize}px "JetBrains Mono", ui-monospace, monospace`;
  ctx.fillStyle = '#FAF9F6';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('U', x + badgePad + badgeSize / 2, y + badgePad + badgeSize / 2 + 0.5);

  const tagText = config.mapStyle === 'osm' && miniMapSource ? `Z${config.mapZoom}` : 'GPS';
  ctx.font = `700 ${Math.max(7, Math.round(size * 0.09))}px "JetBrains Mono", ui-monospace, monospace`;
  const tagW = Math.ceil(ctx.measureText(tagText).width) + badgePad * 1.6;
  const tagH = Math.round(badgeFontSize * 1.35);
  const tagX = x + size - badgePad - tagW;
  const tagY = y + size - badgePad - tagH;
  drawRoundedRect(ctx, tagX, tagY, tagW, tagH, tagH * 0.35);
  ctx.fillStyle = 'rgba(20, 19, 17, 0.76)';
  ctx.fill();
  ctx.fillStyle = '#FAF9F6';
  ctx.fillText(tagText, tagX + tagW / 2, tagY + tagH / 2 + 0.5);

  ctx.restore();

  ctx.save();
  drawRoundedRect(ctx, x, y, size, size, radius);
  ctx.lineWidth = Math.max(1.2, size * 0.015);
  ctx.strokeStyle = colors.isLightCard ? 'rgba(25, 24, 22, 0.22)' : 'rgba(255, 255, 255, 0.28)';
  ctx.stroke();
  ctx.restore();
}

interface StampRenderLine {
  text: string;
  font: string;
  fontSize: number;
  role: 'datetime' | 'title' | 'address' | 'coord' | 'note';
  dividerBefore?: boolean;
}

export function renderTimestampOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  config: TimestampConfig,
  liveNow = new Date(),
  options?: RenderOverlayOptions
): void {
  const parts = formatTimestampParts(config, liveNow);
  const hasCoords = isValidCoordinatePair(config.latitude, config.longitude);
  const showMapBox = config.showMiniMap && hasCoords;

  const hasAnyText = Boolean(
    parts.dateTimeLine ||
      parts.locationTitle ||
      parts.locationAddress ||
      parts.coordLine ||
      parts.customTextLines.length > 0
  );

  if (!hasAnyText && !showMapBox) return;

  const shortSide = Math.min(width, height);
  const scale = clamp(config.textScale, 0.5, 2.2);

  const primaryFontSize = Math.max(11, Math.round(shortSide * 0.029 * scale));
  const titleFontSize = Math.max(11, Math.round(primaryFontSize * 1.04));
  const bodyFontSize = Math.max(10, Math.round(primaryFontSize * 0.86));
  const coordFontSize = Math.max(10, Math.round(primaryFontSize * 0.82));

  const margin = Math.max(12, Math.round(shortSide * 0.028));
  const padX = config.showBackdrop
    ? Math.round(primaryFontSize * 0.78)
    : Math.round(primaryFontSize * 0.24);
  const padY = config.showBackdrop
    ? Math.round(primaryFontSize * 0.62)
    : Math.round(primaryFontSize * 0.2);
  const lineGap = Math.round(primaryFontSize * 0.28);
  const maxCardW = Math.max(160, width - margin * 2);

  const accentBarW = config.showBackdrop ? Math.max(3, Math.round(primaryFontSize * 0.17)) : 0;
  const accentGap = config.showBackdrop ? Math.round(primaryFontSize * 0.5) : 0;

  let mapSize = showMapBox
    ? Math.round(clamp(shortSide * 0.155 * Math.min(1.45, Math.max(0.75, scale)), 64, maxCardW * 0.34))
    : 0;
  if (showMapBox && maxCardW < 300) {
    mapSize = Math.min(mapSize, Math.round(maxCardW * 0.3));
  }
  const mapGap = showMapBox ? Math.round(primaryFontSize * 0.65) : 0;

  const innerTextMaxW = Math.max(
    110,
    maxCardW - padX * 2 - accentBarW - accentGap - mapSize - mapGap
  );

  const primaryFont = `700 ${primaryFontSize}px "JetBrains Mono", ui-monospace, monospace`;
  const titleFont = `700 ${titleFontSize}px "Plus Jakarta Sans", system-ui, sans-serif`;
  const bodyFont = `500 ${bodyFontSize}px "Plus Jakarta Sans", system-ui, sans-serif`;
  const coordFont = `600 ${coordFontSize}px "JetBrains Mono", ui-monospace, monospace`;
  const noteFont = `600 ${bodyFontSize}px "Plus Jakarta Sans", system-ui, sans-serif`;

  const lines: StampRenderLine[] = [];

  const pushNotes = (dividerBefore: boolean) => {
    parts.customTextLines.forEach((note, idx) => {
      const wrapped = wrapTextLines(ctx, note, noteFont, innerTextMaxW, 3);
      wrapped.forEach((w, wIdx) => {
        lines.push({
          text: w,
          font: noteFont,
          fontSize: bodyFontSize,
          role: 'note',
          dividerBefore: dividerBefore && idx === 0 && wIdx === 0
        });
      });
    });
  };

  if (config.customTextPlacement === 'above' && parts.customTextLines.length > 0) {
    pushNotes(false);
  }

  if (parts.dateTimeLine) {
    for (const w of wrapTextLines(ctx, parts.dateTimeLine, primaryFont, innerTextMaxW, 2)) {
      lines.push({ text: w, font: primaryFont, fontSize: primaryFontSize, role: 'datetime' });
    }
  }

  if (parts.locationTitle) {
    for (const w of wrapTextLines(ctx, parts.locationTitle, titleFont, innerTextMaxW, 2)) {
      lines.push({ text: w, font: titleFont, fontSize: titleFontSize, role: 'title' });
    }
  }

  if (parts.locationAddress) {
    for (const w of wrapTextLines(ctx, parts.locationAddress, bodyFont, innerTextMaxW, 3)) {
      lines.push({ text: w, font: bodyFont, fontSize: bodyFontSize, role: 'address' });
    }
  }

  if (parts.coordLine) {
    for (const w of wrapTextLines(ctx, parts.coordLine, coordFont, innerTextMaxW, 2)) {
      lines.push({ text: w, font: coordFont, fontSize: coordFontSize, role: 'coord' });
    }
  }

  if (config.customTextPlacement !== 'above' && parts.customTextLines.length > 0) {
    pushNotes(lines.length > 0);
  }

  let textMaxW = 0;
  let totalTextH = 0;
  const dividerExtra = Math.round(primaryFontSize * 0.35);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    ctx.font = line.font;
    textMaxW = Math.max(textMaxW, ctx.measureText(line.text).width);
    if (line.dividerBefore) totalTextH += dividerExtra;
    totalTextH += Math.round(line.fontSize * 1.24);
    if (i < lines.length - 1) totalTextH += lineGap;
  }

  const contentH = Math.max(totalTextH, mapSize);
  const boxW = Math.min(
    maxCardW,
    padX * 2 + accentBarW + accentGap + mapSize + mapGap + Math.ceil(textMaxW)
  );
  const boxH = contentH + padY * 2;

  let boxX = margin;
  let boxY = height - margin - boxH;

  if (config.stampPosition === 'bottom-right') {
    boxX = width - margin - boxW;
    boxY = height - margin - boxH;
  } else if (config.stampPosition === 'top-left') {
    boxX = margin;
    boxY = margin;
  } else if (config.stampPosition === 'top-right') {
    boxX = width - margin - boxW;
    boxY = margin;
  } else if (config.stampPosition === 'bottom-center') {
    boxX = Math.round((width - boxW) / 2);
    boxY = height - margin - boxH;
  }

  const colors = getThemeColors(config);

  ctx.save();
  if (config.showBackdrop) {
    const radius = Math.max(8, Math.round(primaryFontSize * 0.5));
    ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
    ctx.shadowBlur = Math.round(primaryFontSize * 0.6);
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = Math.round(primaryFontSize * 0.16);

    drawRoundedRect(ctx, boxX, boxY, boxW, boxH, radius);
    ctx.fillStyle = colors.cardFill;
    ctx.fill();

    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.lineWidth = Math.max(1, Math.round(primaryFontSize * 0.055));
    ctx.strokeStyle = colors.cardStroke;
    ctx.stroke();

    drawRoundedRect(
      ctx,
      boxX + padX * 0.55,
      boxY + padY * 0.85,
      accentBarW,
      Math.max(10, boxH - padY * 1.7),
      accentBarW / 2
    );
    ctx.fillStyle = colors.accentBar;
    ctx.fill();
  }

  const contentStartX = boxX + padX + accentBarW + accentGap;

  if (showMapBox) {
    const mapY = boxY + padY + Math.round((contentH - mapSize) / 2);
    drawMiniMapCard(
      ctx,
      contentStartX,
      mapY,
      mapSize,
      config,
      colors,
      options?.miniMapSource
    );
  }

  const textStartX = contentStartX + mapSize + mapGap;
  const textEndX = boxX + boxW - padX;
  const isRightNoBackdrop =
    !config.showBackdrop &&
    !showMapBox &&
    (config.stampPosition === 'bottom-right' || config.stampPosition === 'top-right');
  const isCenterNoBackdrop =
    !config.showBackdrop && !showMapBox && config.stampPosition === 'bottom-center';

  ctx.textBaseline = 'top';
  if (!config.showBackdrop) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.82)';
    ctx.shadowBlur = Math.round(primaryFontSize * 0.34);
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = Math.max(1, Math.round(primaryFontSize * 0.07));
  }

  let cursorY = boxY + padY + Math.round(Math.max(0, contentH - totalTextH) / 2);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.dividerBefore) {
      const divY = cursorY + Math.round(dividerExtra * 0.35);
      ctx.beginPath();
      ctx.moveTo(textStartX, divY);
      ctx.lineTo(textEndX, divY);
      ctx.lineWidth = Math.max(1, Math.round(primaryFontSize * 0.04));
      ctx.strokeStyle = colors.dividerColor;
      ctx.stroke();
      cursorY += dividerExtra;
    }

    ctx.font = line.font;
    if (line.role === 'datetime') ctx.fillStyle = colors.primaryColor;
    else if (line.role === 'title') ctx.fillStyle = colors.titleColor;
    else if (line.role === 'coord') ctx.fillStyle = colors.mutedColor;
    else ctx.fillStyle = colors.secondaryColor;

    let drawX = textStartX;
    if (isRightNoBackdrop) {
      ctx.textAlign = 'right';
      drawX = textEndX;
    } else if (isCenterNoBackdrop) {
      ctx.textAlign = 'center';
      drawX = boxX + boxW / 2;
    } else {
      ctx.textAlign = 'left';
    }

    ctx.fillText(line.text, drawX, cursorY);
    cursorY += Math.round(line.fontSize * 1.24) + lineGap;
  }

  ctx.restore();
}

export function buildTimestampFilename(liveNow = new Date(), format: OutputImageFormat = 'image/jpeg'): string {
  const ext = format === 'image/png' ? 'png' : format === 'image/webp' ? 'webp' : 'jpg';
  const stamp = `${liveNow.getFullYear()}${pad2(liveNow.getMonth() + 1)}${pad2(liveNow.getDate())}_${pad2(
    liveNow.getHours()
  )}${pad2(liveNow.getMinutes())}${pad2(liveNow.getSeconds())}`;
  return `HayyanDrop_TS_${stamp}.${ext}`;
}
