export type CoordinateFormat = 'decimal' | 'dms';

export interface GeocodedAddressResult {
  title: string;
  subtitle: string;
  fullAddress: string;
}

interface NominatimAddress {
  house_number?: string;
  road?: string;
  pedestrian?: string;
  footway?: string;
  neighbourhood?: string;
  hamlet?: string;
  suburb?: string;
  village?: string;
  quarter?: string;
  city_district?: string;
  town?: string;
  city?: string;
  municipality?: string;
  county?: string;
  state_district?: string;
  state?: string;
  postcode?: string;
  country?: string;
  amenity?: string;
  building?: string;
  shop?: string;
  office?: string;
}

interface NominatimResponse {
  display_name?: string;
  name?: string;
  address?: NominatimAddress;
}

const geocodeCache = new Map<string, GeocodedAddressResult>();
const miniMapCache = new Map<string, HTMLCanvasElement>();
const miniMapInflight = new Map<string, Promise<HTMLCanvasElement | null>>();

function clampLat(lat: number): number {
  return Math.max(-85.05112878, Math.min(85.05112878, lat));
}

function wrapLon(lon: number): number {
  let v = lon;
  while (v < -180) v += 360;
  while (v >= 180) v -= 360;
  return v;
}

export function isValidCoordinatePair(
  lat: number | null | undefined,
  lon: number | null | undefined
): boolean {
  return (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

function toDmsComponent(absDeg: number, posHemisphere: string, negHemisphere: string, isNeg: boolean): string {
  const degrees = Math.floor(absDeg);
  const minFloat = (absDeg - degrees) * 60;
  const minutes = Math.floor(minFloat);
  const seconds = ((minFloat - minutes) * 60).toFixed(1);
  const dir = isNeg ? negHemisphere : posHemisphere;
  return `${degrees}°${String(minutes).padStart(2, '0')}'${seconds.padStart(4, '0')}"${dir}`;
}

export function formatCoordinates(
  lat: number,
  lon: number,
  format: CoordinateFormat = 'decimal'
): string {
  if (!isValidCoordinatePair(lat, lon)) return '';
  if (format === 'dms') {
    const latStr = toDmsComponent(Math.abs(lat), 'N', 'S', lat < 0);
    const lonStr = toDmsComponent(Math.abs(lon), 'E', 'W', lon < 0);
    return `${latStr}  ${lonStr}`;
  }
  return `${lat.toFixed(6)}°, ${lon.toFixed(6)}°`;
}

export function latLonToTileFraction(
  lat: number,
  lon: number,
  zoom: number
): { x: number; y: number; n: number } {
  const z = Math.max(1, Math.min(19, Math.round(zoom)));
  const n = 2 ** z;
  const safeLat = clampLat(lat);
  const safeLon = wrapLon(lon);
  const latRad = (safeLat * Math.PI) / 180;
  const x = ((safeLon + 180) / 360) * n;
  const y =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return { x, y, n };
}

function uniqueNonEmpty(parts: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of parts) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export function formatNominatimAddress(data: NominatimResponse): GeocodedAddressResult {
  const addr = data.address;
  if (!addr) {
    const raw = (data.display_name || '').trim();
    const parts = raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return {
      title: parts[0] || '',
      subtitle: parts.slice(1, 5).join(', '),
      fullAddress: parts.slice(0, 5).join(', ')
    };
  }

  const roadName = addr.road || addr.pedestrian || addr.footway || '';
  const roadWithNo =
    roadName && addr.house_number ? `${roadName} No. ${addr.house_number}` : roadName;
  const placeName = data.name || addr.amenity || addr.building || addr.shop || addr.office || '';
  const villageArea = addr.village || addr.neighbourhood || addr.hamlet || addr.quarter || '';

  const titleParts = uniqueNonEmpty([
    placeName && placeName !== roadName ? placeName : undefined,
    roadWithNo || villageArea,
    roadWithNo && villageArea ? villageArea : undefined
  ]);

  const district = addr.city_district || addr.suburb || '';
  const city = addr.city || addr.town || addr.municipality || addr.county || addr.state_district || '';
  const province = addr.state || '';
  const regionWithPostal =
    province && addr.postcode ? `${province} ${addr.postcode}` : province || addr.postcode || '';
  const country = addr.country || '';

  const title = titleParts.slice(0, 2).join(', ') || district || city || 'Lokasi Terdeteksi';
  const subtitleParts = uniqueNonEmpty([
    !titleParts.includes(villageArea) ? villageArea : undefined,
    !titleParts.includes(district) ? district : undefined,
    city,
    regionWithPostal,
    country
  ]);

  const subtitle = subtitleParts.join(', ');
  const fullAddress = uniqueNonEmpty([title, subtitle]).join(', ');

  return { title, subtitle, fullAddress };
}

export async function reverseGeocodeLocation(
  lat: number,
  lon: number
): Promise<GeocodedAddressResult> {
  if (!isValidCoordinatePair(lat, lon)) {
    throw new Error('Koordinat tidak valid.');
  }

  const cacheKey = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  const cached = geocodeCache.get(cacheKey);
  if (cached) return cached;

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 7500);

  try {
    const url =
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2` +
      `&lat=${encodeURIComponent(lat.toFixed(6))}` +
      `&lon=${encodeURIComponent(lon.toFixed(6))}` +
      `&zoom=18&addressdetails=1&accept-language=id`;

    const res = await fetch(url, {
      method: 'GET',
      mode: 'cors',
      signal: controller.signal,
      headers: {
        Accept: 'application/json'
      }
    });

    if (!res.ok) {
      throw new Error(`Layanan alamat map gagal (${res.status}).`);
    }

    const json = (await res.json()) as NominatimResponse;
    const formatted = formatNominatimAddress(json);
    if (geocodeCache.size > 40) {
      const firstKey = geocodeCache.keys().next().value;
      if (firstKey) geocodeCache.delete(firstKey);
    }
    geocodeCache.set(cacheKey, formatted);
    return formatted;
  } finally {
    window.clearTimeout(timeoutId);
  }
}

export function getCachedMiniMapCanvas(
  lat: number,
  lon: number,
  zoom: number
): HTMLCanvasElement | null {
  if (!isValidCoordinatePair(lat, lon)) return null;
  const z = Math.max(13, Math.min(18, Math.round(zoom)));
  const key = `${z}:${lat.toFixed(4)}:${lon.toFixed(4)}`;
  return miniMapCache.get(key) ?? null;
}

async function fetchTileBitmap(z: number, x: number, y: number): Promise<ImageBitmap | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 5000);
  try {
    const url = `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
    const res = await fetch(url, { mode: 'cors', signal: controller.signal });
    if (!res.ok) return null;
    const blob = await res.blob();
    return await createImageBitmap(blob);
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Fetches a 3x3 grid of OpenStreetMap tiles via CORS fetch + createImageBitmap so
 * drawing it onto the main export canvas never triggers a SecurityError taint.
 */
export async function loadMiniMapTileCanvas(
  lat: number,
  lon: number,
  zoom: number
): Promise<HTMLCanvasElement | null> {
  if (!isValidCoordinatePair(lat, lon)) return null;
  if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') {
    return null;
  }

  const z = Math.max(13, Math.min(18, Math.round(zoom)));
  const key = `${z}:${lat.toFixed(4)}:${lon.toFixed(4)}`;

  const cached = miniMapCache.get(key);
  if (cached) return cached;

  const existing = miniMapInflight.get(key);
  if (existing) return existing;

  const task = (async () => {
    try {
      const { x, y, n } = latLonToTileFraction(lat, lon, z);
      const centerTx = Math.floor(x);
      const centerTy = Math.floor(y);
      const fracX = x - centerTx;
      const fracY = y - centerTy;

      const tileRequests: Array<{ dx: number; dy: number; tx: number; ty: number }> = [];
      for (let dy = -1; dy <= 1; dy += 1) {
        const ty = centerTy + dy;
        if (ty < 0 || ty >= n) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          const tx = ((centerTx + dx) % n + n) % n;
          tileRequests.push({ dx, dy, tx, ty });
        }
      }

      const bitmaps = await Promise.all(
        tileRequests.map(async (item) => ({
          ...item,
          bitmap: await fetchTileBitmap(z, item.tx, item.ty)
        }))
      );

      const loadedCount = bitmaps.filter((b) => b.bitmap !== null).length;
      if (loadedCount === 0) {
        return null;
      }

      const outSize = 320;
      const tileSize = 256;
      const outCanvas = document.createElement('canvas');
      outCanvas.width = outSize;
      outCanvas.height = outSize;
      const ctx = outCanvas.getContext('2d');
      if (!ctx) {
        for (const item of bitmaps) item.bitmap?.close();
        return null;
      }

      ctx.fillStyle = '#E6E2D8';
      ctx.fillRect(0, 0, outSize, outSize);

      const originX = outSize / 2 - fracX * tileSize;
      const originY = outSize / 2 - fracY * tileSize;

      for (const item of bitmaps) {
        if (!item.bitmap) continue;
        ctx.drawImage(
          item.bitmap,
          originX + item.dx * tileSize,
          originY + item.dy * tileSize,
          tileSize,
          tileSize
        );
        item.bitmap.close();
      }

      if (miniMapCache.size > 24) {
        const oldestKey = miniMapCache.keys().next().value;
        if (oldestKey) miniMapCache.delete(oldestKey);
      }
      miniMapCache.set(key, outCanvas);
      return outCanvas;
    } finally {
      miniMapInflight.delete(key);
    }
  })();

  miniMapInflight.set(key, task);
  return task;
}
