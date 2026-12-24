import { execFile } from 'node:child_process';
import { getLanAddresses, isSeaRuntime, loadConfig } from './config.js';
import { createServer } from './app.js';

function openBrowserUrl(url: string): void {
  if (process.platform === 'win32') {
    execFile('cmd.exe', ['/c', 'start', '', url], () => {});
  }
}

async function main() {
  const config = loadConfig();
  const ctx = await createServer(config, { enableDiscovery: true });

  await ctx.app.listen({
    port: config.port,
    host: config.host
  });

  const desktopUrl = `http://localhost:${config.port}`;
  const lanAddresses = getLanAddresses(config.port);
  console.log('\n==================================================');
  console.log(`  TactileDrop Hub aktif — ${config.deviceName}`);
  console.log('==================================================');
  console.log(`  Desktop UI : ${desktopUrl}`);
  if (lanAddresses.length > 0) {
    for (const lan of lanAddresses) {
      console.log(`  HP (${lan.interfaceName}) : ${lan.url}/?pin=${ctx.pairingPin}`);
    }
  } else {
    console.log('  Belum ada jaringan Wi-Fi/Hotspot terdeteksi.');
  }
  console.log(`  PIN Pairing : ${ctx.pairingPin}`);
  console.log(`  Folder Simpan : ${config.downloadDir}`);
  console.log('  100% Offline Local Transfer — Ctrl+C untuk berhenti');
  console.log('==================================================\n');

  if (
    (isSeaRuntime() || process.env.TACTILEDROP_PORTABLE === '1') &&
    process.env.TACTILEDROP_NO_OPEN !== '1'
  ) {
    openBrowserUrl(desktopUrl);
  }
}

main().catch((err) => {
  console.error('Gagal menjalankan server TactileDrop:', err);
  process.exit(1);
});
