import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { validateDownloadDir, type ServerConfig } from '../src/config.js';
import {
  extractSafeUrls,
  generatePairingPin,
  isPathInsideRoot,
  resolveSafeDownloadPath,
  sanitizeFilename,
  sanitizePlainText,
  signSessionToken,
  verifySessionToken
} from '../src/security.js';
import { createServer } from '../src/app.js';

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

  const ctx = await createServer(config, { enableDiscovery: false, persistSettings: false });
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

test('validateDownloadDir rejects unsafe system paths and allows custom directory switching', async () => {
  assert.throws(() => validateDownloadDir('relative/path'));
  assert.throws(() => validateDownloadDir('C:\\Windows\\System32'));
  if (fs.existsSync('D:\\')) {
    assert.equal(validateDownloadDir('D:\\'), 'D:\\');
    assert.equal(isPathInsideRoot('D:\\foto.jpg', 'D:\\'), true);
    assert.equal(resolveSafeDownloadPath('D:\\', 'foto.jpg').fullPath, 'D:\\foto.jpg');
  }

  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'tactiledrop-a-'));
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'tactiledrop-b-'));
  const settingsFile = path.join(dirA, 'settings.json');
  const config: ServerConfig = {
    port: 0,
    host: '127.0.0.1',
    discoveryPort: 0,
    discoveryMulticastGroup: '239.255.47.47',
    deviceId: 'test-device-2',
    deviceName: 'Test Desktop 2',
    sessionSecret: 'test-secret-0123456789abcdef0123456789',
    downloadDir: dirA,
    maxFileSizeBytes: 10 * 1024 * 1024,
    allowedOrigins: []
  };

  const ctx = await createServer(config, {
    enableDiscovery: false,
    persistSettings: true,
    settingsPath: settingsFile
  });
  try {
    const infoRes = await ctx.app.inject({ method: 'GET', url: '/api/info' });
    const hostToken = infoRes.json().hostToken as string;
    assert.ok(hostToken);

    // Non-loopback remote cannot change Desktop save folder
    const remotePatch = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      remoteAddress: '192.168.1.88',
      headers: { authorization: `Bearer ${hostToken}` },
      payload: { downloadDir: dirB }
    });
    assert.equal(remotePatch.statusCode, 403);

    // Loopback without hostToken must be rejected (prevents cross-port localhost CSRF)
    const missingTokenPatch = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      payload: { downloadDir: dirB }
    });
    assert.equal(missingTokenPatch.statusCode, 401);

    const remotePick = await ctx.app.inject({
      method: 'POST',
      url: '/api/host/pick-folder',
      remoteAddress: '192.168.1.88'
    });
    assert.equal(remotePick.statusCode, 403);

    // Host switches downloadDir to dirB and disables requirePin persistently
    const hostPatch = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      headers: { authorization: `Bearer ${hostToken}` },
      payload: { downloadDir: dirB, requirePin: false }
    });
    assert.equal(hostPatch.statusCode, 200);
    assert.equal(hostPatch.json().downloadDir, path.resolve(dirB));
    assert.equal(hostPatch.json().requirePin, false);
    const savedJson = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    assert.equal(savedJson.downloadDir, path.resolve(dirB));
    assert.equal(savedJson.requirePin, false);

    // Subsequent upload saves into dirB
    const boundary = '----TactileDirB';
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="foto.png"\r\nContent-Type: image/png\r\n\r\n`),
      Buffer.from('PNGDATA'),
      Buffer.from(`\r\n--${boundary}--\r\n`)
    ]);
    const uploadRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/upload',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: body
    });
    assert.equal(uploadRes.statusCode, 200);
    assert.equal(fs.existsSync(path.join(dirB, 'foto.png')), true);
  } finally {
    await ctx.app.close();
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

test('Bluetooth-style approval requires Desktop accept and saves to chosen folder', async () => {
  const dirDefault = fs.mkdtempSync(path.join(os.tmpdir(), 'tactiledrop-bt-def-'));
  const dirChosen = fs.mkdtempSync(path.join(os.tmpdir(), 'tactiledrop-bt-chosen-'));
  const config: ServerConfig = {
    port: 0,
    host: '127.0.0.1',
    discoveryPort: 0,
    discoveryMulticastGroup: '239.255.47.47',
    deviceId: 'test-device-bt',
    deviceName: 'Desktop Bluetooth Test',
    sessionSecret: 'test-secret-0123456789abcdef0123456789',
    downloadDir: dirDefault,
    maxFileSizeBytes: 10 * 1024 * 1024,
    allowedOrigins: []
  };

  const ctx = await createServer(config, {
    enableDiscovery: false,
    persistSettings: false,
    askBeforeReceive: true
  });

  try {
    const infoRes = await ctx.app.inject({ method: 'GET', url: '/api/info' });
    const hostToken = infoRes.json().hostToken as string;

    const pairRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/pair/verify',
      remoteAddress: '192.168.1.99',
      payload: { pin: ctx.pairingPin, deviceName: 'HP Tamu', platform: 'android' }
    });
    assert.equal(pairRes.statusCode, 200);
    const token = pairRes.json().token as string;

    const boundary = '----TactileBT';
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="surat.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
      Buffer.from('PDFBYTES'),
      Buffer.from(`\r\n--${boundary}--\r\n`)
    ]);

    // Direct upload without approval must fail when askBeforeReceive=true
    const unapprovedUpload = await ctx.app.inject({
      method: 'POST',
      url: '/api/upload',
      remoteAddress: '192.168.1.99',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': `multipart/form-data; boundary=${boundary}`
      },
      payload: body
    });
    assert.equal(unapprovedUpload.statusCode, 403);

    // HP requests approval
    const reqRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/transfer/request',
      remoteAddress: '192.168.1.99',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        senderName: 'HP Tamu',
        senderId: 'hp-tamu-1',
        files: [{ name: 'surat.pdf', size: 8 }]
      }
    });
    assert.equal(reqRes.statusCode, 200);
    const { approvalId, approvalRequired } = reqRes.json();
    assert.equal(approvalRequired, true);

    // Remote cannot self-approve
    const selfAccept = await ctx.app.inject({
      method: 'POST',
      url: `/api/transfer/approval/${approvalId}/accept`,
      remoteAddress: '192.168.1.99',
      headers: { authorization: `Bearer ${token}` },
      payload: { downloadDir: dirChosen }
    });
    assert.equal(selfAccept.statusCode, 403);

    // Desktop accepts and selects dirChosen (requires hostToken)
    const unauthAccept = await ctx.app.inject({
      method: 'POST',
      url: `/api/transfer/approval/${approvalId}/accept`,
      payload: { downloadDir: dirChosen }
    });
    assert.equal(unauthAccept.statusCode, 401);

    const hostAccept = await ctx.app.inject({
      method: 'POST',
      url: `/api/transfer/approval/${approvalId}/accept`,
      headers: { authorization: `Bearer ${hostToken}` },
      payload: { downloadDir: dirChosen }
    });
    assert.equal(hostAccept.statusCode, 200);
    assert.equal(hostAccept.json().downloadDir, path.resolve(dirChosen));

    // HP polls status -> accepted
    const pollRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/transfer/approval/${approvalId}`,
      remoteAddress: '192.168.1.99',
      headers: { authorization: `Bearer ${token}` }
    });
    assert.equal(pollRes.json().status, 'accepted');

    // HP uploads with approvalId -> lands in dirChosen
    const approvedUpload = await ctx.app.inject({
      method: 'POST',
      url: `/api/upload?approvalId=${encodeURIComponent(approvalId)}&senderName=HP%20Tamu`,
      remoteAddress: '192.168.1.99',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': `multipart/form-data; boundary=${boundary}`
      },
      payload: body
    });
    assert.equal(approvedUpload.statusCode, 200);
    assert.equal(fs.existsSync(path.join(dirChosen, 'surat.pdf')), true);
    assert.equal(fs.existsSync(path.join(dirDefault, 'surat.pdf')), false);

    // Host can browse & create subfolders quickly, while remote LAN IP is blocked (403)
    const remoteBrowse = await ctx.app.inject({
      method: 'GET',
      url: '/api/host/browse-dirs',
      remoteAddress: '192.168.1.99',
      headers: { authorization: `Bearer ${token}` }
    });
    assert.equal(remoteBrowse.statusCode, 403);

    const hostCreate = await ctx.app.inject({
      method: 'POST',
      url: '/api/host/create-folder',
      headers: { authorization: `Bearer ${hostToken}` },
      payload: { parentDir: dirChosen, folderName: '../SubBaru' }
    });
    assert.equal(hostCreate.statusCode, 200);
    assert.equal(hostCreate.json().createdPath, path.join(path.resolve(dirChosen), 'SubBaru'));

    const hostBrowse = await ctx.app.inject({
      method: 'GET',
      url: `/api/host/browse-dirs?path=${encodeURIComponent(dirChosen)}`,
      headers: { authorization: `Bearer ${hostToken}` }
    });
    assert.equal(hostBrowse.statusCode, 200);
    assert.ok(hostBrowse.json().folders.some((f: { name: string }) => f.name === 'SubBaru'));
  } finally {
    await ctx.app.close();
    fs.rmSync(dirDefault, { recursive: true, force: true });
    fs.rmSync(dirChosen, { recursive: true, force: true });
  }
});

test('Host shutdown endpoint requires loopback IP and valid host-local HMAC token', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tactiledrop-shutdown-'));
  let shutdownCalled = false;
  const config: ServerConfig = {
    port: 0,
    host: '127.0.0.1',
    discoveryPort: 0,
    discoveryMulticastGroup: '239.255.47.47',
    deviceId: 'test-device-shutdown',
    deviceName: 'Test Shutdown Host',
    sessionSecret: 'test-secret-0123456789abcdef0123456789',
    downloadDir: tempDir,
    maxFileSizeBytes: 10 * 1024 * 1024,
    allowedOrigins: []
  };

  const ctx = await createServer(config, {
    enableDiscovery: false,
    persistSettings: false,
    onShutdownRequested: () => {
      shutdownCalled = true;
    }
  });

  try {
    const infoRes = await ctx.app.inject({ method: 'GET', url: '/api/info' });
    const { hostToken, pairingPin } = infoRes.json();
    assert.ok(hostToken);

    // Peer token from LAN device must NOT be able to shut down host
    const pairRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/pair/verify',
      payload: { pin: pairingPin, deviceName: 'HP Tamu', platform: 'android' }
    });
    const peerToken = pairRes.json().token;

    const remoteAttempt = await ctx.app.inject({
      method: 'POST',
      url: '/api/host/shutdown',
      remoteAddress: '192.168.1.50',
      headers: { authorization: `Bearer ${hostToken}` }
    });
    assert.equal(remoteAttempt.statusCode, 403);

    const missingTokenAttempt = await ctx.app.inject({
      method: 'POST',
      url: '/api/host/shutdown'
    });
    assert.equal(missingTokenAttempt.statusCode, 401);

    const peerTokenAttempt = await ctx.app.inject({
      method: 'POST',
      url: '/api/host/shutdown',
      headers: { authorization: `Bearer ${peerToken}` }
    });
    assert.equal(peerTokenAttempt.statusCode, 401);

    const validShutdown = await ctx.app.inject({
      method: 'POST',
      url: '/api/host/shutdown',
      headers: { authorization: `Bearer ${hostToken}` }
    });
    assert.equal(validShutdown.statusCode, 200);
    assert.equal(validShutdown.json().shuttingDown, true);

    await new Promise((r) => setTimeout(r, 120));
    assert.equal(shutdownCalled, true);
  } finally {
    await ctx.app.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('App-mode server triggers shutdown after loopback WebSocket disconnects past grace period', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tactiledrop-ws-close-'));
  let shutdownCalled = false;
  const config: ServerConfig = {
    port: 0,
    host: '127.0.0.1',
    discoveryPort: 0,
    discoveryMulticastGroup: '239.255.47.47',
    deviceId: 'test-device-ws-close',
    deviceName: 'Test WS Close Host',
    sessionSecret: 'test-secret-0123456789abcdef0123456789',
    downloadDir: tempDir,
    maxFileSizeBytes: 10 * 1024 * 1024,
    allowedOrigins: []
  };

  const ctx = await createServer(config, {
    enableDiscovery: false,
    persistSettings: false,
    desktopDisconnectGraceMs: 120,
    onShutdownRequested: () => {
      shutdownCalled = true;
    }
  });

  try {
    await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = ctx.app.server.address();
    assert.ok(addr && typeof addr === 'object');

    const ws1 = new WebSocket(`ws://127.0.0.1:${addr.port}/ws?name=Desktop&platform=desktop`);
    await new Promise<void>((resolve, reject) => {
      ws1.addEventListener('open', () => resolve(), { once: true });
      ws1.addEventListener('error', () => reject(new Error('WS failed')), { once: true });
    });

    // Simulate page refresh: close ws1 then reconnect ws2 within grace period -> must NOT shutdown
    ws1.close();
    await new Promise((r) => setTimeout(r, 30));
    const ws2 = new WebSocket(`ws://127.0.0.1:${addr.port}/ws?name=Desktop&platform=desktop`);
    await new Promise<void>((resolve, reject) => {
      ws2.addEventListener('open', () => resolve(), { once: true });
      ws2.addEventListener('error', () => reject(new Error('WS2 failed')), { once: true });
    });
    await new Promise((r) => setTimeout(r, 180));
    assert.equal(shutdownCalled, false);

    // Close last desktop WebSocket -> triggers shutdown after grace period
    ws2.close();
    await new Promise((r) => setTimeout(r, 220));
    assert.equal(shutdownCalled, true);
  } finally {
    await ctx.app.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Host save-local endpoint requires loopback + host-local token and writes safely to chosen dir', async () => {
  const dirDefault = fs.mkdtempSync(path.join(os.tmpdir(), 'tactiledrop-sl-def-'));
  const dirCustom = fs.mkdtempSync(path.join(os.tmpdir(), 'tactiledrop-sl-cus-'));
  const config: ServerConfig = {
    port: 0,
    host: '127.0.0.1',
    discoveryPort: 0,
    discoveryMulticastGroup: '239.255.47.47',
    deviceId: 'test-device-save-local',
    deviceName: 'Test Save Local Host',
    sessionSecret: 'test-secret-0123456789abcdef0123456789',
    downloadDir: dirDefault,
    maxFileSizeBytes: 10 * 1024 * 1024,
    allowedOrigins: []
  };

  const ctx = await createServer(config, { enableDiscovery: false, persistSettings: false });
  try {
    const infoRes = await ctx.app.inject({ method: 'GET', url: '/api/info' });
    const { hostToken } = infoRes.json();

    const boundary = '----TactileSaveLocal';
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="../online-doc.txt"\r\nContent-Type: text/plain\r\n\r\n`),
      Buffer.from('Data dari Mode Online'),
      Buffer.from(`\r\n--${boundary}--\r\n`)
    ]);

    const remoteRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/host/save-local',
      remoteAddress: '192.168.1.99',
      headers: {
        authorization: `Bearer ${hostToken}`,
        'content-type': `multipart/form-data; boundary=${boundary}`
      },
      payload: body
    });
    assert.equal(remoteRes.statusCode, 403);

    const localRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/host/save-local?downloadDir=${encodeURIComponent(dirCustom)}`,
      headers: {
        authorization: `Bearer ${hostToken}`,
        'content-type': `multipart/form-data; boundary=${boundary}`
      },
      payload: body
    });
    assert.equal(localRes.statusCode, 200);
    assert.equal(localRes.json().downloadDir, path.resolve(dirCustom));
    assert.equal(fs.readFileSync(path.join(dirCustom, 'online-doc.txt'), 'utf8'), 'Data dari Mode Online');
  } finally {
    await ctx.app.close();
    fs.rmSync(dirDefault, { recursive: true, force: true });
    fs.rmSync(dirCustom, { recursive: true, force: true });
  }
});

test('Targeted peer clips/files are hidden from other LAN peers and arbitrary localhost ports are blocked by CORS', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tactiledrop-priv-'));
  const config: ServerConfig = {
    port: 4848,
    host: '127.0.0.1',
    discoveryPort: 0,
    discoveryMulticastGroup: '239.255.47.47',
    deviceId: 'test-device-priv',
    deviceName: 'Privacy Host',
    sessionSecret: 'test-secret-0123456789abcdef0123456789',
    downloadDir: tempDir,
    maxFileSizeBytes: 10 * 1024 * 1024,
    allowedOrigins: []
  };

  const ctx = await createServer(config, { enableDiscovery: false, persistSettings: false });
  try {
    const pairA = await ctx.app.inject({
      method: 'POST',
      url: '/api/pair/verify',
      remoteAddress: '192.168.1.20',
      payload: { pin: ctx.pairingPin, deviceName: 'HP A', platform: 'android' }
    });
    const pairB = await ctx.app.inject({
      method: 'POST',
      url: '/api/pair/verify',
      remoteAddress: '192.168.1.21',
      payload: { pin: ctx.pairingPin, deviceName: 'HP B', platform: 'android' }
    });
    const tokenA = pairA.json().token as string;
    const tokenB = pairB.json().token as string;

    // Host sends targeted clip specifically to peer-a
    const targeted = await ctx.app.inject({
      method: 'POST',
      url: '/api/text',
      payload: { text: 'Rahasia untuk A', senderName: 'Host', senderId: 'host', targetPeerId: 'peer-a' }
    });
    assert.equal(targeted.statusCode, 200);

    // Broadcast clip visible to all
    await ctx.app.inject({
      method: 'POST',
      url: '/api/text',
      payload: { text: 'Untuk semua', senderName: 'Host', senderId: 'host' }
    });

    const infoA = await ctx.app.inject({
      method: 'GET',
      url: '/api/info?clientId=peer-a',
      remoteAddress: '192.168.1.20',
      headers: { authorization: `Bearer ${tokenA}` }
    });
    assert.equal(infoA.json().textClips.length, 2);

    const infoB = await ctx.app.inject({
      method: 'GET',
      url: '/api/info?clientId=peer-b',
      remoteAddress: '192.168.1.21',
      headers: { authorization: `Bearer ${tokenB}` }
    });
    assert.equal(infoB.json().textClips.length, 1);
    assert.equal(infoB.json().textClips[0].text, 'Untuk semua');

    // Arbitrary localhost port must be rejected by CORS
    const badCors = await ctx.app.inject({
      method: 'GET',
      url: '/api/info',
      headers: { origin: 'http://localhost:9999' }
    });
    assert.equal(badCors.statusCode, 500);
  } finally {
    await ctx.app.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
