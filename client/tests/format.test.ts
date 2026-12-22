import assert from 'node:assert/strict';
import test from 'node:test';
import { formatBytes, formatSpeed } from '../src/lib/format.ts';

test('formatBytes formats sizes across units accurately', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024), '1.0 KB');
  assert.equal(formatBytes(1024 * 1024 * 25), '25.0 MB');
  assert.equal(formatBytes(1024 * 1024 * 1024 * 1.5), '1.5 GB');
});

test('formatSpeed appends /s suffix', () => {
  assert.equal(formatSpeed(0), '0 KB/s');
  assert.equal(formatSpeed(10 * 1024 * 1024), '10.0 MB/s');
});
