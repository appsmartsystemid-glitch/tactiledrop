import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildTimestampFilename,
  computeTargetDimensions,
  createDefaultTimestampConfig,
  formatTimestampParts,
  sanitizeStampText
} from '../src/lib/timestampRenderer.ts';

test('computeTargetDimensions handles presets, aspect ratio cover crops, and custom px', () => {
  // Original preserves source dimensions cleanly
  const orig = computeTargetDimensions(1600, 1200, {
    resolutionPreset: 'original',
    customWidth: 1000,
    customHeight: 1000,
    aspectRatio: 'source'
  });
  assert.deepEqual(orig, { width: 1600, height: 1200, sx: 0, sy: 0, sw: 1600, sh: 1200 });

  // Full HD with 16:9 crop on 4:3 source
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

  // Portrait 9:16 on HD 720p sets long edge to 1280
  const portrait = computeTargetDimensions(1920, 1080, {
    resolutionPreset: 'hd720',
    customWidth: 1000,
    customHeight: 1000,
    aspectRatio: '9:16'
  });
  assert.equal(portrait.height, 1280);
  assert.equal(portrait.width, 720);

  // Custom width & height clamps out-of-bounds values safely
  const custom = computeTargetDimensions(1000, 1000, {
    resolutionPreset: 'custom',
    customWidth: 2400,
    customHeight: 900,
    aspectRatio: '1:1'
  });
  assert.equal(custom.width, 2400);
  assert.equal(custom.height, 900);
});

test('formatTimestampParts formats manual date, time, Indonesian day, and custom day override', () => {
  const cfg = createDefaultTimestampConfig(new Date(2026, 11, 27, 16, 13, 40));
  cfg.clockMode = 'manual';
  cfg.manualDate = '2026-12-27';
  cfg.manualTime = '09:05:07';
  cfg.showTimezone = false;
  cfg.dateFormat = 'id-long';
  cfg.timeFormat = '24h-sec';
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
  assert.deepEqual(parts.customTextLines, ['Lokasi Proyek A', 'Petugas: Budi']);

  // Custom day override + 12h format + numeric date
  cfg.customDayText = 'Hari Libur';
  cfg.dateFormat = 'numeric-dmy';
  cfg.timeFormat = '12h-sec';
  cfg.manualTime = '21:30:00';
  const customDayParts = formatTimestampParts(cfg);
  assert.equal(customDayParts.dayText, 'Hari Libur');
  assert.equal(customDayParts.dateText, '27/12/2026');
  assert.equal(customDayParts.timeText, '09:30:00 PM');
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
