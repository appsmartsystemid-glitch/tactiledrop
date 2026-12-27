import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildWhatsAppShareUrl,
  formatBytes,
  formatOnlineRoomInviteText,
  formatSpeed,
  parseJoinQrPayload,
  resolveVisibleOfflinePeers
} from '../src/lib/format.ts';

test('formatBytes formats sizes across units accurately', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024), '1.0 KB');
  assert.equal(formatBytes(1024 * 1024 * 25), '25.0 MB');
  assert.equal(formatBytes(1024 * 1024 * 1024 * 1.5), '1.5 GB');
});

test('formatSpeed appends /s suffix', () => {
  assert.equal(formatSpeed(0), '0 KB/s');
  assert.equal(formatSpeed(10 * 1024 * 1024), '10.0 MB/s');
});

test('parseJoinQrPayload extracts valid offline/online QR payloads while blocking unsafe schemes', () => {
  assert.deepEqual(parseJoinQrPayload('http://192.168.1.5:4747/?pin=828240'), {
    kind: 'offline',
    hubUrl: 'http://192.168.1.5:4747',
    pin: '828240'
  });
  assert.deepEqual(parseJoinQrPayload('http://10.84.191.167:4747'), {
    kind: 'offline',
    hubUrl: 'http://10.84.191.167:4747',
    pin: undefined
  });
  assert.deepEqual(parseJoinQrPayload('hayyandrop://online?room=482910'), {
    kind: 'online',
    roomCode: '482910'
  });
  assert.deepEqual(parseJoinQrPayload('https://hayyandrop.app/?online=AB12CD'), {
    kind: 'online',
    roomCode: 'AB12CD',
    hubUrl: 'https://hayyandrop.app'
  });
  assert.equal(parseJoinQrPayload('javascript:alert(1)'), null);
  assert.equal(parseJoinQrPayload('https://evil.example.com/?pin=123456'), null);
  assert.equal(parseJoinQrPayload('not a valid url payload!!'), null);
});

test('buildWhatsAppShareUrl strips control chars and clips oversized text safely', () => {
  const normal = buildWhatsAppShareUrl('Halo\x00 dari HayyanDrop\nBaris 2');
  assert.equal(normal.truncated, false);
  assert.equal(normal.url, 'https://wa.me/?text=Halo%20dari%20HayyanDrop%0ABaris%202');

  const huge = buildWhatsAppShareUrl('a'.repeat(4200));
  assert.equal(huge.truncated, true);
  assert.ok(huge.url.startsWith('https://wa.me/?text='));
  assert.ok(huge.url.length < 4000);
});

test('formatOnlineRoomInviteText formats web URL or app deep link cleanly', () => {
  assert.equal(
    formatOnlineRoomInviteText('ab12cd', 'https://hayyandrop.app/?online=AB12CD'),
    'Gabung Ruang Online HayyanDrop (AB12CD):\nhttps://hayyandrop.app/?online=AB12CD'
  );
  assert.equal(
    formatOnlineRoomInviteText('ab12cd', 'hayyandrop://online?room=AB12CD'),
    'Gabung Ruang Online HayyanDrop!\nKode Ruang: AB12CD\nBuka aplikasi: hayyandrop://online?room=AB12CD'
  );
});

test('resolveVisibleOfflinePeers merges duplicate Browser and Direct entries for the same IP with Browser priority', () => {
  const result = resolveVisibleOfflinePeers({
    currentClientId: 'self-id',
    selfLanIp: '10.84.191.50',
    webPeers: [
      { id: 'self-id', ip: '::ffff:10.84.191.50', name: 'HP Saya' },
      { id: 'hp-web-1', ip: '::ffff:10.84.191.21', name: 'HP Android' }
    ],
    radarPeers: [
      { deviceId: 'self-radar', address: '10.84.191.50', name: 'HP Saya' },
      { deviceId: 'hp-radar-1', address: '10.84.191.21', name: 'HP Android' },
      { deviceId: 'hp-radar-2', address: '10.84.191.99', name: 'HP Teman' }
    ]
  });

  assert.deepEqual(
    result.webPeers.map((w) => w.id),
    ['hp-web-1']
  );
  assert.deepEqual(
    result.radarPeers.map((r) => r.deviceId),
    ['hp-radar-2']
  );
});
