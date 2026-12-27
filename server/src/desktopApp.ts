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

const VOLATILE_PROFILE_DBS = [
  'History',
  'History-journal',
  'History-wal',
  'History-shm',
  'Top Sites',
  'Top Sites-journal',
  'Visited Links',
  'Web Data',
  'Web Data-journal',
  'Account Web Data',
  'Account Web Data-journal',
  'Favicons',
  'Favicons-journal',
  'Shortcuts',
  'Shortcuts-journal',
  'DIPS',
  'DIPS-wal',
  'DIPS-shm',
  'MediaDeviceSalts',
  'MediaDeviceSalts-journal',
  'Login Data',
  'Login Data For Account',
  'Network Action Predictor',
  'Network Action Predictor-journal'
];

function safeUnlink(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Ignore locked or already-removed files
  }
}

/**
 * Repairs unclean-exit markers and volatile SQLite crash journals in HayyanDrop's
 * isolated browser profile while preserving Local Storage (device name, room code, settings).
 */
export function prepareCleanAppProfile(profileDir: string): void {
  const lockPath = path.join(profileDir, 'lockfile');
  if (fs.existsSync(lockPath)) {
    try {
      // On Windows an active browser holds an exclusive lock on lockfile; only stale locks unlink.
      fs.unlinkSync(lockPath);
    } catch {
      return;
    }
  }

  const localStatePath = path.join(profileDir, 'Local State');
  if (fs.existsSync(localStatePath)) {
    try {
      JSON.parse(fs.readFileSync(localStatePath, 'utf8'));
    } catch {
      safeUnlink(localStatePath);
    }
  }

  const defaultDir = path.join(profileDir, 'Default');
  if (!fs.existsSync(defaultDir)) return;

  const prefsPath = path.join(defaultDir, 'Preferences');
  const securePrefsPath = path.join(defaultDir, 'Secure Preferences');
  let hadUncleanExit = false;

  if (fs.existsSync(prefsPath)) {
    try {
      const prefs = JSON.parse(fs.readFileSync(prefsPath, 'utf8')) as {
        profile?: { exit_type?: string; exited_cleanly?: boolean };
      };
      if (prefs.profile) {
        if (prefs.profile.exit_type !== 'Normal' || prefs.profile.exited_cleanly === false) {
          hadUncleanExit = true;
          prefs.profile.exit_type = 'Normal';
          prefs.profile.exited_cleanly = true;
          fs.writeFileSync(prefsPath, JSON.stringify(prefs), 'utf8');
        }
      }
    } catch {
      hadUncleanExit = true;
      safeUnlink(prefsPath);
      safeUnlink(securePrefsPath);
    }
  }

  if (fs.existsSync(securePrefsPath)) {
    try {
      JSON.parse(fs.readFileSync(securePrefsPath, 'utf8'));
    } catch {
      hadUncleanExit = true;
      safeUnlink(securePrefsPath);
    }
  }

  if (hadUncleanExit) {
    for (const dbFile of VOLATILE_PROFILE_DBS) {
      safeUnlink(path.join(defaultDir, dbFile));
    }
  }
}

function getAppProfileDir(browserExe: string, repairIfUnlocked: boolean): string {
  const localAppData = process.env.LOCALAPPDATA ?? os.tmpdir();
  const exeName = path.basename(browserExe).toLowerCase();
  const suffix = exeName.includes('chrome')
    ? 'chrome'
    : exeName.includes('msedge')
      ? 'edge'
      : 'brave';
  const dir = path.join(localAppData, 'HayyanDrop', `app-profile-${suffix}`);
  fs.mkdirSync(dir, { recursive: true });
  if (repairIfUnlocked) {
    prepareCleanAppProfile(dir);
  }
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

  const profileDir = getAppProfileDir(browserExe, options?.waitForExit !== false);
  const launchedAt = Date.now();
  const child = spawn(
    browserExe,
    [
      `--app=${url}`,
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-sync',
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
