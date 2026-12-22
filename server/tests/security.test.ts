import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  extractSafeUrls,
  generatePairingPin,
  resolveSafeDownloadPath,
  sanitizeFilename,
  sanitizePlainText,
  signSessionToken,
  verifySessionToken
} from '../src/security.js';
import { createServer } from '../src/app.js';
import type { ServerConfig } from '../src/config.js';

test('sanitizeFilename blocks path traversal and reserved Windows names', () => {
  assert.equal(sanitizeFilename('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeFilename('..\\..\\Windows\\system32\\cmd.exe'), 'cmd.exe');
  assert.equal(sanitizeFilename('CON.txt'), '_CON.txt');
  assert.equal(sanitizeFilename('foto\x00liburan<1>.jpg'), 'fotoliburan_1_.jpg');
});

test('resolveSafeDownloadPath keeps files inside downloadDir and deduplicates', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tactiledrop-test-'));
  try {
    const first = resolveSafeDownloadPath(tempDir, '../video-wa.mp4');
    assert.equal(first.fileName, 'video-wa.mp4');
    assert.ok(first.fullPath.startsWith(path.resolve(tempDir) + path.sep));

    fs.writeFileSync(first.fullPath, 'demo');
    const second = resolveSafeDownloadPath(tempDir, '../video-wa.mp4');
    assert.equal(second.fileName, 'video-wa (1).mp4');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('extractSafeUrls filters out javascript: and data: XSS URIs', () => {
  const input = 'Cek link ini https://example.com/file?a=1 dan javascript:alert(1) serta data:text/html,hi';
  const urls = extractSafeUrls(input);
  assert.deepEqual(urls, ['https://example.com/file?a=1']);
});

test('HMAC session token signs and verifies accurately', () => {
  const secret = 'super-secret-testing-key-32-characters';
  const token = signSessionToken('peer-abc', secret);
  assert.deepEqual(verifySessionToken(token, secret), { valid: true, deviceId: 'peer-abc' });
  assert.equal(verifySessionToken(`${token}tampered`, secret).valid, false);
});

test('generatePairingPin returns 6-digit numeric string', () => {
  const pin = generatePairingPin();
  assert.match(pin, /^\d{6}$/);
});

test('Server enforces PIN auth, streams file upload/download, and handles WA text clip', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tactiledrop-srv-'));
  const config: ServerConfig = {
    port: 0,
    host: '127.0.0.1',
    discoveryPort: 0,
    discoveryMulticastGroup: '239.255.47.47',
    deviceId: 'test-device-1',
    deviceName: 'Test Desktop',
    sessionSecret: 'test-secret-0123456789abcdef0123456789',
    downloadDir: tempDir,
    maxFileSizeBytes: 10 * 1024 * 1024,
    allowedOrigins: []
  };

  const ctx = await createServer(config, { enableDiscovery: false });
  try {
    const infoRes = await ctx.app.inject({ method: 'GET', url: '/api/info' });
    assert.equal(infoRes.statusCode, 200);
    const info = infoRes.json();
    assert.equal(info.deviceName, 'Test Desktop');
    assert.match(info.pairingPin, /^\d{6}$/);

    // Verify wrong PIN rejected
    const badPin = await ctx.app.inject({
      method: 'POST',
      url: '/api/pair/verify',
      payload: { pin: '000000' === info.pairingPin ? '111111' : '000000' }
    });
    assert.equal(badPin.statusCode, 401);

    // Verify correct PIN issues token
    const goodPin = await ctx.app.inject({
      method: 'POST',
      url: '/api/pair/verify',
      payload: { pin: info.pairingPin, deviceName: 'HP Test', platform: 'android' }
    });
    assert.equal(goodPin.statusCode, 200);
    assert.equal(goodPin.json().authorized, true);

    // Send WA copy-paste text
    const textRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/text',
      payload: {
        text: 'Halo ini pesan dari WA: https://tactile.local/test <script>alert(1)</script>',
        senderName: 'HP Budi'
      }
    });
    assert.equal(textRes.statusCode, 200);
    const clip = textRes.json().clip;
    assert.equal(sanitizePlainText(clip.text), clip.text);
    assert.deepEqual(clip.links, ['https://tactile.local/test']);

    // Upload multipart file and download it back
    const boundary = '----TactileBoundary123';
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="../../hello.txt"\r\nContent-Type: text/plain\r\n\r\n`),
      Buffer.from('Isi file dari HP'),
      Buffer.from(`\r\n--${boundary}--\r\n`)
    ]);

    const uploadRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/upload?senderName=HP%20Budi',
      headers: {
        'content-type': `multipart/form-data; boundary=${boundary}`
      },
      payload: body
    });
    assert.equal(uploadRes.statusCode, 200);
    const uploadedFile = uploadRes.json().uploaded[0];
    assert.equal(uploadedFile.name, 'hello.txt');

    const dlRes = await ctx.app.inject({
      method: 'GET',
      url: uploadedFile.downloadUrl
    });
    assert.equal(dlRes.statusCode, 200);
    assert.equal(dlRes.body, 'Isi file dari HP');
  } finally {
    await ctx.app.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
