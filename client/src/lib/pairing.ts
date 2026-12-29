import type { ParsedJoinQrPayload } from './format.ts';

const HUB_URL_STORAGE_KEY = 'tactiledrop-hub-url';
const SESSION_TOKEN_STORAGE_KEY = 'tactiledrop-token';
const HUB_TOKENS_STORAGE_KEY = 'tactiledrop-hub-tokens';

export type OfflineQrPayload = Extract<ParsedJoinQrPayload, { kind: 'offline' }>;

export function persistHubUrl(hubUrl: string): void {
  try {
    localStorage.setItem(HUB_URL_STORAGE_KEY, hubUrl);
  } catch {
    // Ignore storage quota or WebView restrictions
  }
}

export function clearPersistedHubUrl(): void {
  try {
    localStorage.removeItem(HUB_URL_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function persistSessionToken(token: string): void {
  try {
    sessionStorage.setItem(SESSION_TOKEN_STORAGE_KEY, token);
  } catch {
    // Ignore storage errors
  }
}

export function clearSessionToken(): void {
  try {
    sessionStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

function readHubTokenMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(HUB_TOKENS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function persistTokenForHub(hubUrl: string, token: string): void {
  persistSessionToken(token);
  if (!hubUrl || hubUrl.includes('127.0.0.1') || hubUrl.includes('localhost')) return;
  try {
    const map = readHubTokenMap();
    map[hubUrl] = token;
    localStorage.setItem(HUB_TOKENS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
}

export function loadTokenForHub(hubUrl: string): string | null {
  if (!hubUrl || hubUrl.includes('127.0.0.1') || hubUrl.includes('localhost')) {
    return null;
  }
  const map = readHubTokenMap();
  if (typeof map[hubUrl] === 'string' && map[hubUrl]) {
    return map[hubUrl];
  }
  try {
    return sessionStorage.getItem(SESSION_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function clearTokenForHub(hubUrl: string): void {
  clearSessionToken();
  if (!hubUrl) return;
  try {
    const map = readHubTokenMap();
    if (hubUrl in map) {
      delete map[hubUrl];
      localStorage.setItem(HUB_TOKENS_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // Ignore storage errors
  }
}

export interface OfflineQrPairingResolution {
  hubUrl: string;
  token: string | null;
  autoPaired: boolean;
  pinRejected: boolean;
}

export interface OfflineQrPairingDependencies {
  verifyPin: (hubUrl: string, pin: string) => Promise<{ token: string }>;
  saveHubUrl?: (hubUrl: string) => void;
  saveToken?: (token: string) => void;
  removeToken?: () => void;
  onVerificationError?: (err: unknown) => void;
}

/**
 * Resolves a scanned offline QR payload by verifying its embedded PIN before switching the active
 * hub URL, preventing a race where loadHub() opens the manual PIN prompt before auto-pairing finishes.
 */
export async function resolveOfflineQrPairing(
  payload: OfflineQrPayload,
  deps: OfflineQrPairingDependencies
): Promise<OfflineQrPairingResolution> {
  const saveHubUrl = deps.saveHubUrl ?? persistHubUrl;
  const saveToken =
    deps.saveToken ?? ((tok: string) => persistTokenForHub(payload.hubUrl, tok));
  const removeToken = deps.removeToken ?? (() => clearTokenForHub(payload.hubUrl));

  saveHubUrl(payload.hubUrl);

  if (payload.pin) {
    try {
      const verified = await deps.verifyPin(payload.hubUrl, payload.pin);
      saveToken(verified.token);
      return {
        hubUrl: payload.hubUrl,
        token: verified.token,
        autoPaired: true,
        pinRejected: false
      };
    } catch (err) {
      deps.onVerificationError?.(err);
      removeToken();
      return {
        hubUrl: payload.hubUrl,
        token: null,
        autoPaired: false,
        pinRejected: true
      };
    }
  }

  removeToken();
  return {
    hubUrl: payload.hubUrl,
    token: null,
    autoPaired: false,
    pinRejected: false
  };
}
