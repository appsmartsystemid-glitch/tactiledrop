import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

/**
 * Checks whether a HayyanDrop server is already responding on loopback at the given port.
 */
export function probeRunningHub(port: number, timeoutMs = 600): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(
      {
        host: '127.0.0.1',
        port,
        path: '/api/info',
        timeout: timeoutMs
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (body.length < 4096) body += chunk;
        });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            resolve(false);
            return;
          }
          try {
            const parsed = JSON.parse(body) as { protocol?: string };
            resolve(parsed.protocol === 'tactiledrop/1');
          } catch {
            resolve(false);
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

/**
 * Finds an installed Chromium-based browser on Windows that supports standalone --app mode.
 */
export function findChromiumAppBrowser(): string | null {
  if (process.platform !== 'win32') return null;

  const programFilesX86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
  const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files';
  const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');

  const candidates = [
    path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(programFiles, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    path.join(programFilesX86, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    path.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function getAppProfileDir(browserExe: string): string {
  const localAppData = process.env.LOCALAPPDATA ?? os.tmpdir();
  const exeName = path.basename(browserExe).toLowerCase();
  const suffix = exeName.includes('chrome')
    ? 'chrome'
    : exeName.includes('msedge')
      ? 'edge'
      : 'brave';
  const dir = path.join(localAppData, 'HayyanDrop', `app-profile-${suffix}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Launches HayyanDrop UI in standalone Chromium app mode (no browser tabs or address bar).
 * When the app window closes after staying open, invokes onWindowClosed so the server exits cleanly.
 */
export function launchDesktopAppWindow(
  url: string,
  options?: {
    onWindowClosed?: () => void;
    waitForExit?: boolean;
  }
): { mode: 'app-window' | 'default-browser'; waitPromise: Promise<void> } {
  const browserExe = process.platform === 'win32' ? findChromiumAppBrowser() : null;

  if (!browserExe) {
    if (process.platform === 'win32') {
      const fallback = spawn('cmd.exe', ['/c', 'start', '', url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      fallback.unref();
    }
    return { mode: 'default-browser', waitPromise: Promise.resolve() };
  }

  const profileDir = getAppProfileDir(browserExe);
  const launchedAt = Date.now();
  const child = spawn(
    browserExe,
    [
      `--app=${url}`,
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-mode',
      '--window-size=1180,780'
    ],
    {
      detached: Boolean(options?.waitForExit === false),
      stdio: 'ignore',
      windowsHide: false
    }
  );

  if (options?.waitForExit === false) {
    child.unref();
    return { mode: 'app-window', waitPromise: Promise.resolve() };
  }

  const waitPromise = new Promise<void>((resolve) => {
    child.on('error', () => resolve());
    child.on('exit', () => {
      const elapsedMs = Date.now() - launchedAt;
      // Ignore immediate exit caused by handing off to an already-open profile window.
      if (elapsedMs >= 1500) {
        options?.onWindowClosed?.();
      }
      resolve();
    });
  });

  return { mode: 'app-window', waitPromise };
}
