import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveOfflineQrPairing } from '../src/lib/pairing.ts';

test('resolveOfflineQrPairing verifies embedded PIN and returns token before switching hub', async () => {
  const events: string[] = [];

  const result = await resolveOfflineQrPairing(
    { kind: 'offline', hubUrl: 'http://192.168.1.5:4747', pin: '482910' },
    {
      saveHubUrl: (url) => events.push(`hub:${url}`),
      saveToken: (tok) => events.push(`token:${tok}`),
      removeToken: () => events.push('removeToken'),
      verifyPin: async (url, pin) => {
        events.push(`verify:${url}:${pin}`);
        return { token: 'signed-token-123' };
      }
    }
  );

  assert.deepEqual(result, {
    hubUrl: 'http://192.168.1.5:4747',
    token: 'signed-token-123',
    autoPaired: true,
    pinRejected: false
  });
  assert.deepEqual(events, [
    'hub:http://192.168.1.5:4747',
    'verify:http://192.168.1.5:4747:482910',
    'token:signed-token-123'
  ]);
});

test('resolveOfflineQrPairing clears stale token and flags pinRejected when QR PIN fails', async () => {
  let removed = false;

  const result = await resolveOfflineQrPairing(
    { kind: 'offline', hubUrl: 'http://192.168.1.5:4747', pin: '999999' },
    {
      saveHubUrl: () => {},
      saveToken: () => {
        assert.fail('Should not save token on failed verification');
      },
      removeToken: () => {
        removed = true;
      },
      verifyPin: async () => {
        throw new Error('PIN pairing salah.');
      }
    }
  );

  assert.equal(removed, true);
  assert.deepEqual(result, {
    hubUrl: 'http://192.168.1.5:4747',
    token: null,
    autoPaired: false,
    pinRejected: true
  });
});

test('resolveOfflineQrPairing skips verification and clears stale token when QR has no PIN', async () => {
  let removed = false;
  let verifyCalled = false;

  const result = await resolveOfflineQrPairing(
    { kind: 'offline', hubUrl: 'http://192.168.1.5:4747' },
    {
      saveHubUrl: () => {},
      saveToken: () => {},
      removeToken: () => {
        removed = true;
      },
      verifyPin: async () => {
        verifyCalled = true;
        return { token: 'unexpected' };
      }
    }
  );

  assert.equal(verifyCalled, false);
  assert.equal(removed, true);
  assert.deepEqual(result, {
    hubUrl: 'http://192.168.1.5:4747',
    token: null,
    autoPaired: false,
    pinRejected: false
  });
});
