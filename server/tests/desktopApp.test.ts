import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { prepareCleanAppProfile } from '../src/desktopApp.js';

test('prepareCleanAppProfile resets crashed state and stale DBs while preserving Local Storage', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hayyandrop-prof-'));
  try {
    const defDir = path.join(root, 'Default');
    const localStorageDir = path.join(defDir, 'Local Storage', 'leveldb');
    fs.mkdirSync(localStorageDir, { recursive: true });
    fs.writeFileSync(path.join(localStorageDir, '000001.log'), 'room-data', 'utf8');
    fs.writeFileSync(
      path.join(defDir, 'Preferences'),
      JSON.stringify({ profile: { exit_type: 'Crashed', exited_cleanly: false } }),
      'utf8'
    );
    fs.writeFileSync(path.join(defDir, 'History-journal'), 'stale-journal', 'utf8');
    fs.writeFileSync(path.join(defDir, 'Web Data'), 'stale-db', 'utf8');
    fs.writeFileSync(path.join(root, 'Local State'), '{broken-json', 'utf8');

    prepareCleanAppProfile(root);

    const repairedPrefs = JSON.parse(fs.readFileSync(path.join(defDir, 'Preferences'), 'utf8'));
    assert.equal(repairedPrefs.profile.exit_type, 'Normal');
    assert.equal(repairedPrefs.profile.exited_cleanly, true);
    assert.equal(fs.existsSync(path.join(defDir, 'History-journal')), false);
    assert.equal(fs.existsSync(path.join(defDir, 'Web Data')), false);
    assert.equal(fs.existsSync(path.join(root, 'Local State')), false);
    assert.equal(fs.readFileSync(path.join(localStorageDir, '000001.log'), 'utf8'), 'room-data');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
