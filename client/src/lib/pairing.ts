import type { ParsedJoinQrPayload } from './format.ts';

const HUB_URL_STORAGE_KEY = 'tactiledrop-hub-url';
const SESSION_TOKEN_STORAGE_KEY = 'tactiledrop-token';

export type OfflineQrPayload = Extract<ParsedJoinQrPayload, { kind: 'offline' }>;

export function persistHubUrl(hubUrl: string): void {
  try {
    localStorage.setItem(HUB_URL_STORAGE_KEY, hubUrl);
  } catch {
    // Ignore storage quota or WebView restrictions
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
  const saveToken = deps.saveToken ?? persistSessionToken;
  const removeToken = deps.removeToken ?? clearSessionToken;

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
    } catch {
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
