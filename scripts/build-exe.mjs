import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const clientDistDir = path.join(rootDir, 'client', 'dist');
const workDir = path.join(rootDir, 'dist-exe');
const releaseDir = path.join(rootDir, 'release');

if (!fs.existsSync(path.join(clientDistDir, 'index.html'))) {
  throw new Error('client/dist belum ditemukan. Jalankan "npm run build --workspace=client" terlebih dahulu.');
}

fs.rmSync(workDir, { recursive: true, force: true });
fs.mkdirSync(workDir, { recursive: true });
fs.mkdirSync(releaseDir, { recursive: true });

// 1. Bundle server into single CommonJS module with esbuild
const bundlePath = path.join(workDir, 'server-bundle.cjs');
const esbuildPkg = await import('esbuild');
await esbuildPkg.build({
  entryPoints: [path.join(rootDir, 'server', 'src', 'index.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  minify: true,
  outfile: bundlePath,
  external: ['bufferutil', 'utf-8-validate'],
  define: {
    'import.meta.url': '""'
  }
});

// 2. Collect all built client assets to embed inside the .exe
const assets = {};
function walkAssets(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkAssets(fullPath);
    } else {
      const rel = path.relative(clientDistDir, fullPath).replace(/\\/g, '/');
      assets[`client/${rel}`] = fullPath;
    }
  }
}
walkAssets(clientDistDir);

const blobPath = path.join(workDir, 'sea-prep.blob');
const seaConfigPath = path.join(workDir, 'sea-config.json');
fs.writeFileSync(
  seaConfigPath,
  JSON.stringify(
    {
      main: bundlePath,
      output: blobPath,
      disableExperimentalSEAWarning: true,
      useSnapshot: false,
      useCodeCache: false,
      assets
    },
    null,
    2
  ),
  'utf8'
);

// 3. Generate SEA preparation blob
execFileSync(process.execPath, ['--experimental-sea-config', seaConfigPath], {
  cwd: rootDir,
  stdio: 'inherit'
});

/**
 * Strips the upstream Node.js Authenticode certificate directory on Windows PE binaries
 * before postject injection so Windows does not reject the modified binary as corrupted.
 */
function stripWindowsAuthenticodeSignature(exePath) {
  const buf = fs.readFileSync(exePath);
  if (buf.readUInt16LE(0) !== 0x5a4d) return; // Not MZ PE
  const peOffset = buf.readUInt32LE(0x3c);
  if (buf.readUInt32LE(peOffset) !== 0x00004550) return; // Not PE\0\0

  const optHeaderOffset = peOffset + 24;
  const magic = buf.readUInt16LE(optHeaderOffset);
  // Security Directory (index 4): offset 128 in PE32 (0x10b), 144 in PE32+ (0x20b)
  const certDirOffset = optHeaderOffset + (magic === 0x20b ? 144 : 128);
  const certFileOffset = buf.readUInt32LE(certDirOffset);
  const certSize = buf.readUInt32LE(certDirOffset + 4);

  if (certFileOffset === 0 && certSize === 0) return;

  buf.writeUInt32LE(0, certDirOffset);
  buf.writeUInt32LE(0, certDirOffset + 4);

  if (certFileOffset > 0 && certFileOffset + certSize === buf.length) {
    fs.writeFileSync(exePath, buf.subarray(0, certFileOffset));
  } else {
    fs.writeFileSync(exePath, buf);
  }
}

// 4. Copy Node runtime, strip upstream signature on Windows, and inject SEA blob via postject
const exeName = process.platform === 'win32' ? 'TactileDrop.exe' : 'TactileDrop';
const targetExe = path.join(releaseDir, exeName);
fs.copyFileSync(process.execPath, targetExe);

if (process.platform === 'win32') {
  stripWindowsAuthenticodeSignature(targetExe);
}

const { inject } = await import('postject');
const blobBuffer = fs.readFileSync(blobPath);
await inject(targetExe, 'NODE_SEA_BLOB', blobBuffer, {
  sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
  overwrite: true
});

const stats = fs.statSync(targetExe);
console.log(`\n[TactileDrop] Single executable siap: ${targetExe} (${(stats.size / (1024 * 1024)).toFixed(1)} MB)`);
