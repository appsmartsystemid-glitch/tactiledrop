import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const clientDistDir = path.join(rootDir, 'client', 'dist');
const portableDir = path.join(rootDir, 'release', 'TactileDrop-Portable');

if (!fs.existsSync(path.join(clientDistDir, 'index.html'))) {
  throw new Error('client/dist belum ditemukan. Jalankan "npm run build --workspace=client" terlebih dahulu.');
}

fs.mkdirSync(portableDir, { recursive: true });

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

// 2. Create bootstrap entry that injects embedded assets before running server
const workDir = path.join(rootDir, 'dist-exe');
fs.mkdirSync(workDir, { recursive: true });
const assetsEntryPath = path.join(workDir, 'portable-entry.ts');
fs.writeFileSync(
  assetsEntryPath,
  `import { createRequire } from 'node:module';\n` +
    `(globalThis as any).__TACTILEDROP_ASSETS__ = ${JSON.stringify(assets)};\n` +
    `import '../server/src/index.ts';\n`,
  'utf8'
);

const esbuildPkg = await import('esbuild');
const outBundlePath = path.join(portableDir, 'tactiledrop.cjs');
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

// 3. Copy official signed node.exe (passes Windows Smart App Control) + launcher .bat
if (process.platform === 'win32') {
  const targetNode = path.join(portableDir, 'node.exe');
  try {
    fs.copyFileSync(process.execPath, targetNode);
  } catch (err) {
    if (!fs.existsSync(targetNode) || (err?.code !== 'EBUSY' && err?.code !== 'EPERM')) {
      throw err;
    }
  }
  fs.writeFileSync(
    path.join(portableDir, 'TactileDrop.bat'),
    `@echo off\r\ntitle TactileDrop — Local Offline Transfer Hub\r\ncd /d "%~dp0"\r\nset TACTILEDROP_PORTABLE=1\r\n"%~dp0node.exe" "%~dp0tactiledrop.cjs"\r\npause\r\n`,
    'utf8'
  );
} else {
  fs.copyFileSync(process.execPath, path.join(portableDir, 'node'));
  fs.writeFileSync(
    path.join(portableDir, 'TactileDrop.sh'),
    `#!/usr/bin/env bash\ncd "$(dirname "$0")"\nTACTILEDROP_PORTABLE=1 ./node ./tactiledrop.cjs\n`,
    { mode: 0o755 }
  );
}

console.log(`\n[TactileDrop] Portable bundle (Smart App Control friendly) siap di: ${portableDir}`);
