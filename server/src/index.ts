import { getLanAddresses, isSeaRuntime, loadConfig } from './config.js';
import { createServer } from './app.js';
import { launchDesktopAppWindow, probeRunningHub } from './desktopApp.js';

async function main() {
  const config = loadConfig();
  const desktopUrl = `http://localhost:${config.port}`;
  const hasEmbeddedAssets = Boolean(
    (globalThis as { __TACTILEDROP_ASSETS__?: unknown }).__TACTILEDROP_ASSETS__
  );
  const isDesktopAppMode =
    isSeaRuntime() ||
    hasEmbeddedAssets ||
    process.env.TACTILEDROP_PORTABLE === '1' ||
    process.env.TACTILEDROP_APP_MODE === '1';
  const shouldOpenUi = isDesktopAppMode && process.env.TACTILEDROP_NO_OPEN !== '1';

  // Single-instance check: if HayyanDrop is already active on this port, focus/open UI and exit cleanly.
  if (shouldOpenUi) {
    const alreadyRunning = await probeRunningHub(config.port);
    if (alreadyRunning) {
      launchDesktopAppWindow(desktopUrl, { waitForExit: false });
      return;
    }
  }

  let shuttingDown = false;
  let ctx: Awaited<ReturnType<typeof createServer>> | null = null;

  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;

    const forceTimer = setTimeout(() => process.exit(0), 2500);
    forceTimer.unref();

    try {
      ctx?.discovery.stop();
      if (ctx) {
        await ctx.app.close();
      }
    } catch {
      // Ignore shutdown cleanup errors
    } finally {
      clearTimeout(forceTimer);
      process.exit(0);
    }
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  ctx = await createServer(config, {
    enableDiscovery: true,
    desktopDisconnectGraceMs: shouldOpenUi ? 4000 : undefined,
    onShutdownRequested: () => void shutdown()
  });

  await ctx.app.listen({
    port: config.port,
    host: config.host
  });

  const lanAddresses = getLanAddresses(config.port);
  console.log('\n==================================================');
  console.log(`  HayyanDrop Hub aktif — ${config.deviceName}`);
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

  if (shouldOpenUi) {
    launchDesktopAppWindow(desktopUrl, {
      onWindowClosed: () => void shutdown()
    });
  }
}

main().catch((err) => {
  console.error('Gagal menjalankan server HayyanDrop:', err);
  process.exit(1);
});
