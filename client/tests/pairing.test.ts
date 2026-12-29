import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearTokenForHub,
  loadTokenForHub,
  persistTokenForHub,
  resolveOfflineQrPairing
} from '../src/lib/pairing.ts';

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
  let capturedError: unknown = null;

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
      onVerificationError: (err) => {
        capturedError = err;
      },
      verifyPin: async () => {
        throw new Error('PIN pairing salah.');
      }
    }
  );

  assert.equal(removed, true);
  assert.ok(capturedError instanceof Error);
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

test('persistTokenForHub, loadTokenForHub, and clearTokenForHub manage per-hub tokens safely', () => {
  const store = new Map<string, string>();
  const session = new Map<string, string>();
  const prevLocal = (globalThis as { localStorage?: Storage }).localStorage;
  const prevSession = (globalThis as { sessionStorage?: Storage }).sessionStorage;

  (globalThis as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
    key: () => null,
    length: 0
  };
  (globalThis as { sessionStorage: Storage }).sessionStorage = {
    getItem: (k: string) => session.get(k) ?? null,
    setItem: (k: string, v: string) => {
      session.set(k, v);
    },
    removeItem: (k: string) => {
      session.delete(k);
    },
    clear: () => session.clear(),
    key: () => null,
    length: 0
  };

  try {
    persistTokenForHub('http://192.168.1.5:4747', 'tok-pc-1');
    persistTokenForHub('http://127.0.0.1:4747', 'tok-loopback');
    assert.equal(loadTokenForHub('http://192.168.1.5:4747'), 'tok-pc-1');
    assert.equal(loadTokenForHub('http://127.0.0.1:4747'), null);

    clearTokenForHub('http://192.168.1.5:4747');
    assert.equal(loadTokenForHub('http://192.168.1.5:4747'), null);
  } finally {
    if (prevLocal === undefined) delete (globalThis as { localStorage?: Storage }).localStorage;
    else (globalThis as { localStorage?: Storage }).localStorage = prevLocal;
    if (prevSession === undefined) delete (globalThis as { sessionStorage?: Storage }).sessionStorage;
    else (globalThis as { sessionStorage?: Storage }).sessionStorage = prevSession;
  }
});
