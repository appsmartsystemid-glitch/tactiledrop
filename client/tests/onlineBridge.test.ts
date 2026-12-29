import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assembleRelayChunks,
  decryptSignalPayload,
  deriveRoomAesKey,
  encryptSignalPayload,
  MAX_RELAY_CHUNKS
} from '../src/lib/onlineBridge.ts';

test('Online room E2EE encrypts and decrypts signaling payloads with room key', async () => {
  const keyRoomA = await deriveRoomAesKey('ABC123');
  const keyRoomB = await deriveRoomAesKey('XYZ789');
  assert.ok(keyRoomA, 'Expected Web Crypto subtle to derive AES key in Node 22+');

  const raw = JSON.stringify({
    type: 'text',
    id: 'clip-1',
    text: 'Rahasia WA',
    senderName: 'HP',
    senderId: 'peer-1',
    createdAt: 1234
  });

  const cipher = await encryptSignalPayload(raw, keyRoomA);
  assert.ok(cipher.includes('"enc":1'));
  assert.equal(cipher.includes('Rahasia WA'), false);

  const decrypted = await decryptSignalPayload(cipher, keyRoomA);
  assert.equal(decrypted?.type, 'text');
  if (decrypted?.type === 'text') {
    assert.equal(decrypted.text, 'Rahasia WA');
  }

  // Wrong room key must fail AES-GCM authentication tag
  const wrongDecrypt = await decryptSignalPayload(cipher, keyRoomB);
  assert.equal(wrongDecrypt, null);
});

test('assembleRelayChunks rejects out-of-bounds totalChunks and missing packets', () => {
  const chunks = new Map<number, Uint8Array>();
  chunks.set(0, new Uint8Array([1, 2]));
  chunks.set(2, new Uint8Array([5, 6]));

  // Missing chunk index 1 -> must fail instead of returning corrupted file
  assert.equal(assembleRelayChunks(chunks, 3), null);

  // Oversized totalChunks DoS -> rejected
  assert.equal(assembleRelayChunks(chunks, MAX_RELAY_CHUNKS + 10), null);
  assert.equal(assembleRelayChunks(chunks, 0), null);

  // Complete out-of-order map -> assembled in exact index order
  chunks.set(1, new Uint8Array([3, 4]));
  const assembled = assembleRelayChunks(chunks, 3);
  assert.ok(assembled);
  assert.deepEqual(
    assembled.map((c) => Array.from(c)),
    [
      [1, 2],
      [3, 4],
      [5, 6]
    ]
  );
});
