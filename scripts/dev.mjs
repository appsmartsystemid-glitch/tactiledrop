import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWin = process.platform === 'win32';
const npmCmd = isWin ? 'npm.cmd' : 'npm';

const serverProc = spawn(npmCmd, ['run', 'dev', '--workspace=server'], {
  cwd: rootDir,
  stdio: 'inherit',
  shell: isWin
});

const clientProc = spawn(npmCmd, ['run', 'dev', '--workspace=client'], {
  cwd: rootDir,
  stdio: 'inherit',
  shell: isWin
});

function shutdown() {
  serverProc.kill();
  clientProc.kill();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
