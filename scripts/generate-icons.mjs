import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = path.join(rootDir, 'client', 'public');

const COLORS = {
  bg: [0x19, 0x18, 0x16, 0xff], // #191816 Deep warm charcoal
  rim: [0x33, 0x2f, 0x2a, 0xff], // #332F2A Subtle warm rim
  terracotta: [0xc8, 0x40, 0x1b, 0xff], // #C8401B HayyanDrop primary terracotta
  ivory: [0xfa, 0xf9, 0xf6, 0xff] // #FAF9F6 Warm ivory
};

/**
 * Generates the Concept B ("Monogram H Dual-Flow") SVG master icon.
 */
export function buildConceptBSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" fill="none">
  <defs>
    <linearGradient id="hd-bridge" x1="198" y1="256" x2="314" y2="256" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#C8401B" />
      <stop offset="52%" stop-color="#E38E72" />
      <stop offset="100%" stop-color="#FAF9F6" />
    </linearGradient>
  </defs>
  <!-- Squircle Container -->
  <rect x="24" y="24" width="464" height="464" rx="108" fill="#191816" stroke="#332F2A" stroke-width="8" />
  <!-- Horizontal H Crossbar (Dual-Flow Bridge) -->
  <rect x="166" y="226" width="180" height="60" rx="12" fill="url(#hd-bridge)" />
  <!-- Left Pillar: Upward Send Arrow (Terracotta) -->
  <path
    d="M170 106 L236 196 H198 V384 C198 395 189 404 178 404 H162 C151 404 142 395 142 384 V196 H104 Z"
    fill="#C8401B"
  />
  <!-- Right Pillar: Downward Drop Arrow (Warm Ivory) -->
  <path
    d="M342 406 L276 316 H314 V128 C314 117 323 108 334 108 H350 C361 108 370 117 370 128 V316 H408 Z"
    fill="#FAF9F6"
  />
</svg>
`;
}

function roundedRectSdf(px, py, cx, cy, halfW, halfH, r) {
  const dx = Math.abs(px - cx) - (halfW - r);
  const dy = Math.abs(py - cy) - (halfH - r);
  const ox = Math.max(dx, 0);
  const oy = Math.max(dy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(dx, dy), 0) - r;
}

function pointInTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const v0x = cx - ax;
  const v0y = cy - ay;
  const v1x = bx - ax;
  const v1y = by - ay;
  const v2x = px - ax;
  const v2y = py - ay;

  const dot00 = v0x * v0x + v0y * v0y;
  const dot01 = v0x * v1x + v0y * v1y;
  const dot02 = v0x * v2x + v0y * v2y;
  const dot11 = v1x * v1x + v1y * v1y;
  const dot12 = v1x * v2x + v1y * v2y;

  const denom = dot00 * dot11 - dot01 * dot01;
  if (denom === 0) return false;
  const inv = 1 / denom;
  const u = (dot11 * dot02 - dot01 * dot12) * inv;
  const v = (dot00 * dot12 - dot01 * dot02) * inv;
  return u >= 0 && v >= 0 && u + v <= 1;
}

function insideRoundedBox(px, py, x1, y1, x2, y2, r) {
  const cx = (x1 + x2) * 0.5;
  const cy = (y1 + y2) * 0.5;
  return roundedRectSdf(px, py, cx, cy, (x2 - x1) * 0.5, (y2 - y1) * 0.5, r) <= 0;
}

function lerpColor(a, b, t) {
  const clamped = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * clamped),
    Math.round(a[1] + (b[1] - a[1]) * clamped),
    Math.round(a[2] + (b[2] - a[2]) * clamped),
    255
  ];
}

/**
 * Evaluates only the Concept B Dual-Flow "H" mark on transparent background (512x512 space).
 */
function sampleConceptBMark(x, y) {
  let color = null;

  // Crossbar (behind the vertical arrow pillars)
  if (insideRoundedBox(x, y, 166, 226, 346, 286, 12)) {
    const t = (x - 198) / (314 - 198);
    if (t <= 0.52) {
      color = lerpColor(COLORS.terracotta, [0xe3, 0x8e, 0x72, 0xff], t / 0.52);
    } else {
      color = lerpColor([0xe3, 0x8e, 0x72, 0xff], COLORS.ivory, (t - 0.52) / 0.48);
    }
  }

  // Left upward arrow (Terracotta)
  const inLeftHead = pointInTriangle(x, y, 170, 106, 104, 196, 236, 196);
  const inLeftShaft = insideRoundedBox(x, y, 142, 188, 198, 404, 18);
  if (inLeftHead || inLeftShaft) {
    color = COLORS.terracotta;
  }

  // Right downward arrow (Warm Ivory)
  const inRightHead = pointInTriangle(x, y, 342, 406, 276, 316, 408, 316);
  const inRightShaft = insideRoundedBox(x, y, 314, 108, 370, 324, 18);
  if (inRightHead || inRightShaft) {
    color = COLORS.ivory;
  }

  return color;
}

/**
 * Evaluates exact Concept B pixel color (squircle container) at normalized 512x512 coordinates.
 */
function sampleConceptB(x, y) {
  const outerDist = roundedRectSdf(x, y, 256, 256, 232, 232, 108);
  if (outerDist > 0) {
    return [0, 0, 0, 0];
  }
  const base = outerDist > -8 ? COLORS.rim : COLORS.bg;
  return sampleConceptBMark(x, y) ?? base;
}

/**
 * Evaluates Concept B inside a circular container (for Android ic_launcher_round.png).
 */
function sampleConceptBCircle(x, y) {
  const dist = Math.hypot(x - 256, y - 256) - 236;
  if (dist > 0) {
    return [0, 0, 0, 0];
  }
  const base = dist > -8 ? COLORS.rim : COLORS.bg;
  return sampleConceptBMark(x, y) ?? base;
}

/**
 * Evaluates Concept B foreground mark scaled into Android's 66/108 adaptive safe zone.
 */
function sampleConceptBAdaptiveForeground(x, y) {
  const scale = 0.72;
  const mx = 256 + (x - 256) / scale;
  const my = 256 + (y - 256) / scale;
  return sampleConceptBMark(mx, my) ?? [0, 0, 0, 0];
}

function renderRgbaPng(size, sampler = sampleConceptB) {
  const ss = size <= 32 ? 8 : 4; // 8x supersampling for crisp small taskbar icons
  const raw = Buffer.alloc(size * (1 + size * 4));

  for (let py = 0; py < size; py += 1) {
    const rowStart = py * (1 + size * 4);
    raw[rowStart] = 0; // PNG filter type 0 (None)

    for (let px = 0; px < size; px += 1) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;

      for (let sy = 0; sy < ss; sy += 1) {
        for (let sx = 0; sx < ss; sx += 1) {
          const nx = ((px + (sx + 0.5) / ss) / size) * 512;
          const ny = ((py + (sy + 0.5) / ss) / size) * 512;
          const [r, g, b, a] = sampler(nx, ny);
          const af = a / 255;
          rSum += r * af;
          gSum += g * af;
          bSum += b * af;
          aSum += a;
        }
      }

      const samples = ss * ss;
      const outA = Math.round(aSum / samples);
      const outOffset = rowStart + 1 + px * 4;

      if (outA === 0) {
        raw[outOffset] = 0;
        raw[outOffset + 1] = 0;
        raw[outOffset + 2] = 0;
        raw[outOffset + 3] = 0;
      } else {
        const aNorm = aSum / 255;
        raw[outOffset] = Math.min(255, Math.round(rSum / aNorm));
        raw[outOffset + 1] = Math.min(255, Math.round(gSum / aNorm));
        raw[outOffset + 2] = Math.min(255, Math.round(bSum / aNorm));
        raw[outOffset + 3] = outA;
      }
    }
  }

  return encodePng(size, size, raw);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rawScanlines) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idat = zlib.deflateSync(rawScanlines, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

/**
 * Packs multiple PNG buffers into a standard Windows .ico container (Vista+ PNG frames).
 */
export function buildIcoBuffer(entries) {
  const count = entries.length;
  const headerSize = 6 + count * 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: 1 = ICO
  header.writeUInt16LE(count, 4);

  let offset = headerSize;
  const chunks = [header];

  entries.forEach(({ size, png }, idx) => {
    const dirOffset = 6 + idx * 16;
    header[dirOffset] = size >= 256 ? 0 : size;
    header[dirOffset + 1] = size >= 256 ? 0 : size;
    header[dirOffset + 2] = 0; // color palette
    header[dirOffset + 3] = 0; // reserved
    header.writeUInt16LE(1, dirOffset + 4); // color planes
    header.writeUInt16LE(32, dirOffset + 6); // bits per pixel
    header.writeUInt32LE(png.length, dirOffset + 8);
    header.writeUInt32LE(offset, dirOffset + 12);
    offset += png.length;
    chunks.push(png);
  });

  return Buffer.concat(chunks);
}

export function generateAllIcons(targetDir = publicDir) {
  fs.mkdirSync(targetDir, { recursive: true });

  fs.writeFileSync(path.join(targetDir, 'icon.svg'), buildConceptBSvg(), 'utf8');

  const icoSizes = [16, 24, 32, 48, 64, 128, 256];
  const icoEntries = icoSizes.map((size) => ({
    size,
    png: renderRgbaPng(size)
  }));

  const icoBuffer = buildIcoBuffer(icoEntries);
  fs.writeFileSync(path.join(targetDir, 'hayyandrop.ico'), icoBuffer);

  fs.writeFileSync(path.join(targetDir, 'icon-192.png'), renderRgbaPng(192));
  fs.writeFileSync(path.join(targetDir, 'icon-512.png'), renderRgbaPng(512));

  return {
    svgPath: path.join(targetDir, 'icon.svg'),
    icoPath: path.join(targetDir, 'hayyandrop.ico'),
    icon192Path: path.join(targetDir, 'icon-192.png'),
    icon512Path: path.join(targetDir, 'icon-512.png')
  };
}

export function generateAndroidIcons(
  resDir = path.join(rootDir, 'android', 'app', 'src', 'main', 'res')
) {
  if (!fs.existsSync(resDir)) return null;

  const densities = [
    { folder: 'mipmap-mdpi', launcher: 48, foreground: 108 },
    { folder: 'mipmap-hdpi', launcher: 72, foreground: 162 },
    { folder: 'mipmap-xhdpi', launcher: 96, foreground: 216 },
    { folder: 'mipmap-xxhdpi', launcher: 144, foreground: 324 },
    { folder: 'mipmap-xxxhdpi', launcher: 192, foreground: 432 }
  ];

  for (const { folder, launcher, foreground } of densities) {
    const dir = path.join(resDir, folder);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ic_launcher.png'), renderRgbaPng(launcher, sampleConceptB));
    fs.writeFileSync(
      path.join(dir, 'ic_launcher_round.png'),
      renderRgbaPng(launcher, sampleConceptBCircle)
    );
    fs.writeFileSync(
      path.join(dir, 'ic_launcher_foreground.png'),
      renderRgbaPng(foreground, sampleConceptBAdaptiveForeground)
    );
  }

  const bgPath = path.join(resDir, 'values', 'ic_launcher_background.xml');
  fs.mkdirSync(path.dirname(bgPath), { recursive: true });
  fs.writeFileSync(
    bgPath,
    `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#191816</color>\n</resources>\n`,
    'utf8'
  );

  return resDir;
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const result = generateAllIcons();
  const androidDir = generateAndroidIcons();
  console.log('[HayyanDrop] Ikon Konsep B berhasil dibuat:', { ...result, androidDir });
}
