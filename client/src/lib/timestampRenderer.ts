export type ResolutionPresetId = 'original' | 'uhd4k' | 'fhd1080' | 'hd720' | 'sd480' | 'custom';
export type AspectRatioId = 'source' | '16:9' | '4:3' | '1:1' | '9:16' | '3:4';
export type StampPosition =
  | 'bottom-left'
  | 'bottom-right'
  | 'top-left'
  | 'top-right'
  | 'bottom-center';
export type StampTheme = 'industrial' | 'amber-classic' | 'minimal' | 'dark-card';
export type DateFormatStyle = 'id-short' | 'id-long' | 'numeric-dmy' | 'iso-ymd';
export type TimeFormatStyle = '24h-sec' | '24h' | '12h-sec';
export type OutputImageFormat = 'image/jpeg' | 'image/webp' | 'image/png';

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
  textScale: number; // 0.6 .. 2.2 (1.0 = default)
  stampPosition: StampPosition;
  stampTheme: StampTheme;
  textColor: string; // empty string = theme default
  showBackdrop: boolean;
  backdropOpacity: number; // 0.15 .. 0.9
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
  customTextLines: string[];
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
    aspectRatio: 'source',
    textScale: 1,
    stampPosition: 'bottom-left',
    stampTheme: 'industrial',
    textColor: '',
    showBackdrop: true,
    backdropOpacity: 0.62,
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
    outputQuality: 0.92
  };
}

export function sanitizeStampText(input: string, maxLen = 120): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    // Strip ASCII control characters (0x00-0x1F, 0x7F)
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
    const validThemes: StampTheme[] = ['industrial', 'amber-classic', 'minimal', 'dark-card'];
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
      outputQuality: clamp(Number(parsed.outputQuality ?? defaults.outputQuality), 0.6, 1)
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

export function computeTargetDimensions(
  srcWidth: number,
  srcHeight: number,
  config: Pick<TimestampConfig, 'resolutionPreset' | 'customWidth' | 'customHeight' | 'aspectRatio'>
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
  const targetRatio = aspectEntry?.ratio ?? srcRatio;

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
    // Original size clamped safely to max 4096px
    const currentLong = Math.max(outW, outH);
    if (currentLong > 4096) {
      const factor = 4096 / currentLong;
      outW = Math.max(160, Math.round(outW * factor));
      outH = Math.max(160, Math.round(outH * factor));
    }
  }

  // Keep even pixel dimensions for cleaner media encoding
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
  // getTimezoneOffset is minutes behind UTC (e.g. UTC+7 -> -420)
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
  const customDay = sanitizeStampText(config.customDayText, 40).trim();
  const dayText = config.showDay ? customDay || autoDay : '';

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

  const customTextLines = config.customLines
    .filter((line) => line.enabled)
    .map((line) => sanitizeStampText(line.text, 120).trim())
    .filter(Boolean);

  return {
    dayText,
    dateText,
    timeText,
    dateTimeLine: headerParts.join(' • '),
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

function getThemeColors(config: TimestampConfig): {
  primaryColor: string;
  secondaryColor: string;
  accentBar: string;
  cardFill: string;
  cardStroke: string;
} {
  const custom = config.textColor.trim();
  const alpha = clamp(config.backdropOpacity, 0.1, 0.95);

  switch (config.stampTheme) {
    case 'amber-classic':
      return {
        primaryColor: custom || '#FFB547',
        secondaryColor: custom || '#FFF5DF',
        accentBar: '#E56440',
        cardFill: `rgba(20, 19, 17, ${alpha})`,
        cardStroke: 'rgba(255, 181, 71, 0.35)'
      };
    case 'minimal':
      return {
        primaryColor: custom || '#FFFFFF',
        secondaryColor: custom || 'rgba(255, 255, 255, 0.92)',
        accentBar: 'rgba(255, 255, 255, 0.75)',
        cardFill: `rgba(18, 18, 18, ${alpha * 0.72})`,
        cardStroke: 'rgba(255, 255, 255, 0.18)'
      };
    case 'dark-card':
      return {
        primaryColor: custom || '#FAF9F6',
        secondaryColor: custom || '#D6D0C4',
        accentBar: '#59A882',
        cardFill: `rgba(20, 19, 17, ${Math.min(0.92, alpha + 0.16)})`,
        cardStroke: 'rgba(214, 208, 196, 0.24)'
      };
    case 'industrial':
    default:
      return {
        primaryColor: custom || '#FAF9F6',
        secondaryColor: custom || '#EDE9E0',
        accentBar: '#E56440',
        cardFill: `rgba(25, 24, 22, ${alpha})`,
        cardStroke: 'rgba(229, 100, 64, 0.4)'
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

export function renderTimestampOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  config: TimestampConfig,
  liveNow = new Date()
): void {
  const parts = formatTimestampParts(config, liveNow);
  const allEntries: Array<{ text: string; isPrimary: boolean }> = [];

  if (config.customTextPlacement === 'above') {
    for (const line of parts.customTextLines) {
      allEntries.push({ text: line, isPrimary: false });
    }
    if (parts.dateTimeLine) {
      allEntries.push({ text: parts.dateTimeLine, isPrimary: true });
    }
  } else {
    if (parts.dateTimeLine) {
      allEntries.push({ text: parts.dateTimeLine, isPrimary: true });
    }
    for (const line of parts.customTextLines) {
      allEntries.push({ text: line, isPrimary: false });
    }
  }

  if (allEntries.length === 0) return;

  const shortSide = Math.min(width, height);
  const scale = clamp(config.textScale, 0.5, 2.2);
  const primaryFontSize = Math.max(12, Math.round(shortSide * 0.031 * scale));
  const secondaryFontSize = Math.max(11, Math.round(primaryFontSize * 0.88));
  const margin = Math.max(12, Math.round(shortSide * 0.03));
  const padX = config.showBackdrop ? Math.round(primaryFontSize * 0.72) : Math.round(primaryFontSize * 0.2);
  const padY = config.showBackdrop ? Math.round(primaryFontSize * 0.52) : Math.round(primaryFontSize * 0.15);
  const lineGap = Math.round(primaryFontSize * 0.34);
  const maxBoxWidth = Math.max(120, width - margin * 2);

  const primaryFont = `700 ${primaryFontSize}px "JetBrains Mono", ui-monospace, monospace`;
  const secondaryFont = `600 ${secondaryFontSize}px "Plus Jakarta Sans", system-ui, sans-serif`;

  // Measure and wrap text lines so long notes never clip off the photo edge
  const wrappedLines: Array<{ text: string; isPrimary: boolean; font: string; fontSize: number }> = [];
  const innerMaxW = Math.max(80, maxBoxWidth - padX * 2 - Math.round(primaryFontSize * 0.35));

  for (const entry of allEntries) {
    const font = entry.isPrimary ? primaryFont : secondaryFont;
    const fontSize = entry.isPrimary ? primaryFontSize : secondaryFontSize;
    ctx.font = font;

    if (ctx.measureText(entry.text).width <= innerMaxW) {
      wrappedLines.push({ text: entry.text, isPrimary: entry.isPrimary, font, fontSize });
      continue;
    }

    const words = entry.text.split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= innerMaxW || !current) {
        current = candidate;
      } else {
        wrappedLines.push({ text: current, isPrimary: entry.isPrimary, font, fontSize });
        current = word;
      }
    }
    if (current) {
      wrappedLines.push({ text: current, isPrimary: entry.isPrimary, font, fontSize });
    }
  }

  let contentMaxW = 0;
  let totalTextH = 0;
  for (let i = 0; i < wrappedLines.length; i += 1) {
    const line = wrappedLines[i];
    ctx.font = line.font;
    contentMaxW = Math.max(contentMaxW, ctx.measureText(line.text).width);
    totalTextH += Math.round(line.fontSize * 1.24);
    if (i < wrappedLines.length - 1) totalTextH += lineGap;
  }

  const accentBarW = config.showBackdrop ? Math.max(3, Math.round(primaryFontSize * 0.16)) : 0;
  const accentGap = config.showBackdrop ? Math.round(primaryFontSize * 0.42) : 0;
  const boxW = Math.min(maxBoxWidth, Math.ceil(contentMaxW) + padX * 2 + accentBarW + accentGap);
  const boxH = totalTextH + padY * 2;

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
    const radius = Math.max(6, Math.round(primaryFontSize * 0.42));
    drawRoundedRect(ctx, boxX, boxY, boxW, boxH, radius);
    ctx.fillStyle = colors.cardFill;
    ctx.fill();
    ctx.lineWidth = Math.max(1, Math.round(primaryFontSize * 0.05));
    ctx.strokeStyle = colors.cardStroke;
    ctx.stroke();

    // Tactile left accent stripe
    drawRoundedRect(
      ctx,
      boxX + padX * 0.55,
      boxY + padY * 0.8,
      accentBarW,
      Math.max(8, boxH - padY * 1.6),
      accentBarW / 2
    );
    ctx.fillStyle = colors.accentBar;
    ctx.fill();
  }

  const isRight = config.stampPosition === 'bottom-right' || config.stampPosition === 'top-right';
  const isCenter = config.stampPosition === 'bottom-center';

  ctx.textBaseline = 'top';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
  ctx.shadowBlur = config.showBackdrop ? Math.round(primaryFontSize * 0.14) : Math.round(primaryFontSize * 0.3);
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = Math.max(1, Math.round(primaryFontSize * 0.06));

  let cursorY = boxY + padY;
  for (let i = 0; i < wrappedLines.length; i += 1) {
    const line = wrappedLines[i];
    ctx.font = line.font;
    ctx.fillStyle = line.isPrimary ? colors.primaryColor : colors.secondaryColor;

    let textX = boxX + padX + accentBarW + accentGap;
    if (!config.showBackdrop && isRight) {
      ctx.textAlign = 'right';
      textX = boxX + boxW - padX;
    } else if (!config.showBackdrop && isCenter) {
      ctx.textAlign = 'center';
      textX = boxX + boxW / 2;
    } else {
      ctx.textAlign = 'left';
    }

    ctx.fillText(line.text, textX, cursorY);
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
