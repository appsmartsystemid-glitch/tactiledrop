import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateAllIcons } from './generate-icons.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const clientDistDir = path.join(rootDir, 'client', 'dist');
const clientPublicDir = path.join(rootDir, 'client', 'public');
const portableDir = path.join(rootDir, 'release', 'HayyanDrop-Portable');

if (!fs.existsSync(path.join(clientDistDir, 'index.html'))) {
  throw new Error('client/dist belum ditemukan. Jalankan "npm run build --workspace=client" terlebih dahulu.');
}

fs.mkdirSync(portableDir, { recursive: true });

// Ensure Concept B icon assets exist and copy hayyandrop.ico into the portable folder
const sourceIcoPath = path.join(clientPublicDir, 'hayyandrop.ico');
if (!fs.existsSync(sourceIcoPath)) {
  generateAllIcons(clientPublicDir);
}
fs.copyFileSync(sourceIcoPath, path.join(portableDir, 'hayyandrop.ico'));

// 1. Collect built client files as base64 map
const assets = {};
function walkAssets(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkAssets(fullPath);
    } else {
      const rel = path.relative(clientDistDir, fullPath).replace(/\\/g, '/');
      assets[`client/${rel}`] = fs.readFileSync(fullPath).toString('base64');
    }
  }
}
walkAssets(clientDistDir);

// 2. Create bootstrap entry that sets portable mode and injects embedded assets before running server
const workDir = path.join(rootDir, 'dist-exe');
fs.mkdirSync(workDir, { recursive: true });
const assetsEntryPath = path.join(workDir, 'portable-entry.ts');
fs.writeFileSync(
  assetsEntryPath,
  `process.env.TACTILEDROP_PORTABLE = process.env.TACTILEDROP_PORTABLE || '1';\n` +
    `(globalThis as any).__TACTILEDROP_ASSETS__ = ${JSON.stringify(assets)};\n` +
    `require('../server/src/index.ts');\n`,
  'utf8'
);

const esbuildPkg = await import('esbuild');
const outBundlePath = path.join(portableDir, 'hayyandrop.cjs');
await esbuildPkg.build({
  entryPoints: [assetsEntryPath],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  minify: true,
  outfile: outBundlePath,
  external: ['bufferutil', 'utf-8-validate'],
  define: {
    'import.meta.url': '""'
  }
});

// 3. Copy official signed node.exe (passes Windows Smart App Control) + launchers & Desktop shortcut installer
if (process.platform === 'win32') {
  const targetNode = path.join(portableDir, 'node.exe');
  try {
    fs.copyFileSync(process.execPath, targetNode);
  } catch (err) {
    if (!fs.existsSync(targetNode) || (err?.code !== 'EBUSY' && err?.code !== 'EPERM')) {
      throw err;
    }
  }

  // Direct launcher (no lingering CMD window on Win10 1903+ / Win11 via conhost --headless)
  fs.writeFileSync(
    path.join(portableDir, 'HayyanDrop.bat'),
    [
      '@echo off',
      'title HayyanDrop',
      'cd /d "%~dp0"',
      'set TACTILEDROP_PORTABLE=1',
      'for /f "tokens=2 delims=[]" %%v in (\'ver\') do for /f "tokens=3 delims=." %%b in ("%%v") do set "WIN_BUILD=%%b"',
      'if defined WIN_BUILD if %WIN_BUILD% GEQ 18362 (',
      '  start "" "%SystemRoot%\\System32\\conhost.exe" --headless "%~dp0node.exe" "%~dp0hayyandrop.cjs"',
      '  exit /b 0',
      ')',
      '"%~dp0node.exe" "%~dp0hayyandrop.cjs"',
      'pause'
    ].join('\r\n') + '\r\n',
    'utf8'
  );

  // 1-click installer: stops any old installed HayyanDrop runtime, copies files to %LocalAppData%\Programs\HayyanDrop & creates Desktop + Start Menu shortcuts
  const installPs = [
    "$ErrorActionPreference = 'Stop'",
    "$src = (Get-Location).Path",
    "$dst = Join-Path $env:LOCALAPPDATA 'Programs\\HayyanDrop'",
    "$targetNode = Join-Path $dst 'node.exe'",
    "$running = Get-Process -Name node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $targetNode }",
    "if ($running) { Write-Host '[Info] Menghentikan HayyanDrop yang sedang berjalan...' -ForegroundColor Yellow; $running | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 500 }",
    "if (-not (Test-Path $dst)) { New-Item -ItemType Directory -Path $dst -Force | Out-Null }",
    "if ($src.TrimEnd('\\') -ne $dst.TrimEnd('\\')) { $files = @('node.exe','hayyandrop.cjs','hayyandrop.ico','HayyanDrop.bat','Pasang di Desktop.bat','Copot Shortcut.bat','CARA-PAKAI.txt'); foreach ($f in $files) { $p = Join-Path $src $f; if (Test-Path $p) { Copy-Item $p (Join-Path $dst $f) -Force } } }",
    "$build = [System.Environment]::OSVersion.Version.Build",
    "$useHeadless = $build -ge 18362",
    "$q = [char]34",
    "$ws = New-Object -ComObject WScript.Shell",
    "$desktopDir = [Environment]::GetFolderPath('Desktop')",
    "$startDir = Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs'",
    "$targets = @((Join-Path $desktopDir 'HayyanDrop.lnk'), (Join-Path $startDir 'HayyanDrop.lnk'))",
    "foreach ($lnkPath in $targets) { $sc = $ws.CreateShortcut($lnkPath); if ($useHeadless) { $sc.TargetPath = Join-Path $env:SystemRoot 'System32\\conhost.exe'; $sc.Arguments = '--headless ' + $q + (Join-Path $dst 'node.exe') + $q + ' ' + $q + (Join-Path $dst 'hayyandrop.cjs') + $q; $sc.WindowStyle = 1 } else { $sc.TargetPath = Join-Path $dst 'HayyanDrop.bat'; $sc.Arguments = ''; $sc.WindowStyle = 7 }; $sc.WorkingDirectory = $dst; $sc.IconLocation = (Join-Path $dst 'hayyandrop.ico') + ',0'; $sc.Description = 'HayyanDrop - Transfer File dan Teks Offline & Online'; $sc.Save() }",
    "Write-Host '[OK] Ikon HayyanDrop berhasil dipasang di Desktop dan Start Menu.' -ForegroundColor Green",
    "Write-Host ('     Lokasi aplikasi: ' + $dst)"
  ].join('; ');

  fs.writeFileSync(
    path.join(portableDir, 'Pasang di Desktop.bat'),
    [
      '@echo off',
      'title Pasang HayyanDrop ke Desktop',
      'cd /d "%~dp0"',
      'echo =====================================================',
      'echo   Pasang HayyanDrop ke Desktop ^& Start Menu',
      'echo =====================================================',
      'echo.',
      `powershell -NoProfile -ExecutionPolicy Bypass -Command "${installPs.replace(/"/g, '\\"')}"`,
      'if errorlevel 1 (',
      '  echo.',
      '  echo [GAGAL] Pastikan tidak ada HayyanDrop yang masih berjalan lalu coba lagi.',
      '  pause',
      '  exit /b 1',
      ')',
      'echo.',
      'choice /C YN /N /M "Jalankan HayyanDrop sekarang? [Y/N]: "',
      'if errorlevel 2 exit /b 0',
      'if exist "%LocalAppData%\\Programs\\HayyanDrop\\HayyanDrop.bat" (',
      '  call "%LocalAppData%\\Programs\\HayyanDrop\\HayyanDrop.bat"',
      ')',
      'exit /b 0'
    ].join('\r\n') + '\r\n',
    'utf8'
  );

  // Clean uninstaller for Desktop & Start Menu shortcuts + installed runtime
  const uninstallPs = [
    "$appDir = Join-Path $env:LOCALAPPDATA 'Programs\\HayyanDrop'",
    "$targetNode = Join-Path $appDir 'node.exe'",
    "Get-Process -Name node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $targetNode } | Stop-Process -Force -ErrorAction SilentlyContinue",
    "Start-Sleep -Milliseconds 300",
    "$desktopLnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'HayyanDrop.lnk'",
    "$startLnk = Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs\\HayyanDrop.lnk'",
    "foreach ($p in @($desktopLnk, $startLnk)) { if (Test-Path $p) { Remove-Item $p -Force } }",
    "if (Test-Path $appDir) { Remove-Item $appDir -Recurse -Force -ErrorAction SilentlyContinue }",
    "$profPattern = Join-Path $env:LOCALAPPDATA 'HayyanDrop\\app-profile*'",
    "Get-Item $profPattern -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue",
    "Write-Host '[OK] Shortcut dan runtime HayyanDrop dihapus. Folder file download tetap aman.' -ForegroundColor Green"
  ].join('; ');

  fs.writeFileSync(
    path.join(portableDir, 'Copot Shortcut.bat'),
    [
      '@echo off',
      'title Copot Shortcut HayyanDrop',
      `powershell -NoProfile -ExecutionPolicy Bypass -Command "${uninstallPs.replace(/"/g, '\\"')}"`,
      'pause'
    ].join('\r\n') + '\r\n',
    'utf8'
  );

  fs.writeFileSync(
    path.join(portableDir, 'CARA-PAKAI.txt'),
    [
      'HayyanDrop Portable (Windows)',
      '=============================',
      '1. Ekstrak seluruh isi ZIP ini ke folder mana saja.',
      '2. Klik 2x "Pasang di Desktop.bat" (cukup sekali) untuk memasang',
      '   ikon HayyanDrop di Desktop & Start Menu (tanpa jendela CMD).',
      '3. Klik ikon HayyanDrop di Desktop untuk mulai transfer file.',
      '4. Saat selesai (atau sebelum ganti hotspot HP), tutup jendela [X]',
      '   atau klik tombol "Tutup" di kanan atas agar server berhenti total.',
      '',
      'Jika ingin menghapus shortcut: jalankan "Copot Shortcut.bat".'
    ].join('\r\n') + '\r\n',
    'utf8'
  );
} else {
  fs.copyFileSync(process.execPath, path.join(portableDir, 'node'));
  fs.writeFileSync(
    path.join(portableDir, 'HayyanDrop.sh'),
    `#!/usr/bin/env bash\ncd "$(dirname "$0")"\nTACTILEDROP_PORTABLE=1 ./node ./hayyandrop.cjs\n`,
    { mode: 0o755 }
  );
}

console.log(`\n[HayyanDrop] Portable bundle (Smart App Control friendly) siap di: ${portableDir}`);
