import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatCoordinates,
  formatNominatimAddress,
  latLonToTileFraction
} from '../src/lib/geoMap.ts';
import {
  buildTimestampFilename,
  computeOrientedDimensions,
  computeTargetDimensions,
  createDefaultTimestampConfig,
  formatTimestampParts,
  sanitizeStampText
} from '../src/lib/timestampRenderer.ts';

test('computeTargetDimensions handles presets, aspect ratio cover crops, and custom px', () => {
  const orig = computeTargetDimensions(1600, 1200, {
    resolutionPreset: 'original',
    customWidth: 1000,
    customHeight: 1000,
    aspectRatio: 'source'
  });
  assert.deepEqual(orig, { width: 1600, height: 1200, sx: 0, sy: 0, sw: 1600, sh: 1200 });

  const fhd169 = computeTargetDimensions(1600, 1200, {
    resolutionPreset: 'fhd1080',
    customWidth: 1000,
    customHeight: 1000,
    aspectRatio: '16:9'
  });
  assert.equal(fhd169.width, 1920);
  assert.equal(fhd169.height, 1080);
  assert.equal(fhd169.sw, 1600);
  assert.equal(fhd169.sh, 900);
  assert.equal(fhd169.sy, 150);

  const portrait = computeTargetDimensions(1920, 1080, {
    resolutionPreset: 'hd720',
    customWidth: 1000,
    customHeight: 1000,
    aspectRatio: '9:16'
  });
  assert.equal(portrait.height, 1280);
  assert.equal(portrait.width, 720);

  const custom = computeTargetDimensions(1000, 1000, {
    resolutionPreset: 'custom',
    customWidth: 2400,
    customHeight: 900,
    aspectRatio: '1:1'
  });
  assert.equal(custom.width, 2400);
  assert.equal(custom.height, 900);

  // Landscape full-screen stage override applies when aspectRatio is 'source',
  // while explicit aspect ratios still win over the stage override.
  const landscapeFill = computeTargetDimensions(
    1280,
    720,
    {
      resolutionPreset: 'fhd1080',
      customWidth: 1000,
      customHeight: 1000,
      aspectRatio: 'source'
    },
    2.16
  );
  assert.equal(landscapeFill.width, 1920);
  assert.equal(landscapeFill.height, 890);
  assert.equal(landscapeFill.sw, 1280);
  assert.ok(landscapeFill.sh < 720);

  const explicitWins = computeTargetDimensions(
    1280,
    720,
    {
      resolutionPreset: 'hd720',
      customWidth: 1000,
      customHeight: 1000,
      aspectRatio: '4:3'
    },
    2.16
  );
  assert.equal(explicitWins.width, 1280);
  assert.equal(explicitWins.height, 960);

  // Auto aspect ratio: portrait -> 9:16, landscape -> 16:9 (ignoring stage override)
  const autoPortrait = computeTargetDimensions(
    1080,
    1440,
    {
      resolutionPreset: 'fhd1080',
      customWidth: 1000,
      customHeight: 1000,
      aspectRatio: 'auto'
    },
    null,
    false
  );
  assert.equal(autoPortrait.width, 1080);
  assert.equal(autoPortrait.height, 1920);

  const autoLandscape = computeTargetDimensions(
    1440,
    1080,
    {
      resolutionPreset: 'fhd1080',
      customWidth: 1000,
      customHeight: 1000,
      aspectRatio: 'auto'
    },
    2.16,
    false
  );
  assert.equal(autoLandscape.width, 1920);
  assert.equal(autoLandscape.height, 1080);

  // Auto aspect ratio when editing gallery photo: follows original gallery photo ratio
  const autoGallerySquare = computeTargetDimensions(
    1200,
    1200,
    {
      resolutionPreset: 'fhd1080',
      customWidth: 1000,
      customHeight: 1000,
      aspectRatio: 'auto'
    },
    null,
    true
  );
  assert.equal(autoGallerySquare.width, 1920);
  assert.equal(autoGallerySquare.height, 1920);
  assert.equal(autoGallerySquare.sw, 1200);
  assert.equal(autoGallerySquare.sh, 1200);

  const autoGalleryFourThree = computeTargetDimensions(
    1200,
    1600,
    {
      resolutionPreset: 'fhd1080',
      customWidth: 1000,
      customHeight: 1000,
      aspectRatio: 'auto'
    },
    null,
    true
  );
  assert.equal(autoGalleryFourThree.width, 1440);
  assert.equal(autoGalleryFourThree.height, 1920);
});

test('formatTimestampParts formats manual date, time, location, coordinates, and custom notes', () => {
  const cfg = createDefaultTimestampConfig(new Date(2026, 11, 27, 16, 13, 40));
  assert.equal(cfg.aspectRatio, 'auto');
  cfg.clockMode = 'manual';
  cfg.manualDate = '2026-12-27';
  cfg.manualTime = '09:05:07';
  cfg.showTimezone = false;
  cfg.dateFormat = 'id-long';
  cfg.timeFormat = '24h-sec';
  cfg.latitude = -6.208763;
  cfg.longitude = 106.845599;
  cfg.accuracyMeters = 12;
  cfg.locationTitle = 'Jl. M.H. Thamrin No. 1';
  cfg.locationAddress = 'Menteng, Jakarta Pusat, DKI Jakarta';
  cfg.customLines = [
    { id: '1', text: 'Lokasi Proyek A', enabled: true },
    { id: '2', text: 'Tersembunyi', enabled: false },
    { id: '3', text: '  Petugas: Budi  ', enabled: true }
  ];

  const parts = formatTimestampParts(cfg);
  assert.equal(parts.dayText, 'Minggu');
  assert.equal(parts.dateText, '27 Desember 2026');
  assert.equal(parts.timeText, '09:05:07');
  assert.equal(parts.dateTimeLine, 'Minggu, 27 Desember 2026 • 09:05:07');
  assert.equal(parts.locationTitle, 'Jl. M.H. Thamrin No. 1');
  assert.equal(parts.locationAddress, 'Menteng, Jakarta Pusat, DKI Jakarta');
  assert.equal(parts.coordLine, '-6.208763°, 106.845599°');
  assert.deepEqual(parts.customTextLines, ['Lokasi Proyek A', 'Petugas: Budi']);

  // Weekday always follows the edited date automatically (customDayText is ignored)
  cfg.customDayText = 'Hari Libur';
  cfg.manualDate = '2026-12-28';
  cfg.dateFormat = 'numeric-dmy';
  cfg.timeFormat = '12h-sec';
  cfg.manualTime = '21:30:00';
  cfg.coordFormat = 'dms';
  cfg.showAddress = false;
  const editedDateParts = formatTimestampParts(cfg);
  assert.equal(editedDateParts.dayText, 'Senin');
  assert.equal(editedDateParts.dateText, '28/12/2026');
  assert.equal(editedDateParts.timeText, '09:30:00 PM');
  assert.equal(editedDateParts.locationTitle, '');
  assert.equal(editedDateParts.locationAddress, '');
  assert.match(editedDateParts.coordLine, /6°12'31\.5"S\s+106°50'44\.2"E/);
  assert.doesNotMatch(editedDateParts.coordLine, /±12m/);
});

test('computeOrientedDimensions swaps width and height for 90 and 270 degree rotations', () => {
  assert.deepEqual(computeOrientedDimensions(1080, 1920, 0), { width: 1080, height: 1920 });
  assert.deepEqual(computeOrientedDimensions(1080, 1920, 90), { width: 1920, height: 1080 });
  assert.deepEqual(computeOrientedDimensions(1080, 1920, 180), { width: 1080, height: 1920 });
  assert.deepEqual(computeOrientedDimensions(1080, 1920, 270), { width: 1920, height: 1080 });
});

test('geoMap utilities format coordinates, Web Mercator tiles, and Nominatim addresses accurately', () => {
  assert.equal(formatCoordinates(-6.2, 106.816667, 'decimal'), '-6.200000°, 106.816667°');
  assert.equal(formatCoordinates(0, 0, 'dms'), '0°00\'00.0"N  0°00\'00.0"E');
  assert.equal(formatCoordinates(Number.NaN, 100, 'decimal'), '');

  const tile0 = latLonToTileFraction(0, 0, 16);
  assert.equal(tile0.n, 65536);
  assert.ok(Math.abs(tile0.x - 32768) < 1e-6);
  assert.ok(Math.abs(tile0.y - 32768) < 1e-6);

  const addr = formatNominatimAddress({
    name: 'Monumen Nasional',
    address: {
      road: 'Jl. Medan Merdeka Barat',
      suburb: 'Gambir',
      city: 'Jakarta Pusat',
      state: 'DKI Jakarta',
      postcode: '10110',
      country: 'Indonesia'
    }
  });
  assert.equal(addr.title, 'Monumen Nasional, Jl. Medan Merdeka Barat');
  assert.equal(addr.subtitle, 'Gambir, Jakarta Pusat, DKI Jakarta 10110, Indonesia');
});

test('sanitizeStampText strips control characters and respects max length', () => {
  assert.equal(sanitizeStampText('Halo\x00\x07Dunia\nTest', 50), 'HaloDuniaTest');
  assert.equal(sanitizeStampText('abcdef', 4), 'abcd');
});

test('buildTimestampFilename uses expected prefix and image extension', () => {
  const sampleDate = new Date(2026, 11, 27, 8, 5, 9);
  assert.equal(buildTimestampFilename(sampleDate, 'image/jpeg'), 'HayyanDrop_TS_20261227_080509.jpg');
  assert.equal(buildTimestampFilename(sampleDate, 'image/webp'), 'HayyanDrop_TS_20261227_080509.webp');
  assert.equal(buildTimestampFilename(sampleDate, 'image/png'), 'HayyanDrop_TS_20261227_080509.png');
});
