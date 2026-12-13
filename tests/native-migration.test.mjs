import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { synchronizeNative } from '../scripts/neronet-entrypoint.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neronet-native-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourceDir = path.join(root, 'release');
  const targetDir = path.join(root, 'mounted-native');
  fs.mkdirSync(path.join(sourceDir, 'licenses'), { recursive: true });
  fs.mkdirSync(targetDir);
  const payloads = {
    'neronet_live_binding.so': Buffer.from('new binding'),
    neronet_native_locator: Buffer.from('new locator'),
    'licenses/NOTICE.md': Buffer.from('Required Notice: Copyright 2026 NeroNet 项目组'),
  };
  for (const [name, data] of Object.entries(payloads)) {
    fs.writeFileSync(path.join(sourceDir, name), data, { mode: name === 'neronet_native_locator' ? 0o755 : 0o644 });
  }
  const artifacts = Object.entries(payloads).map(([name, data]) => ({ name, bytes: data.length, sha256: sha256(data) }));
  fs.writeFileSync(path.join(sourceDir, 'native-manifest.json'), JSON.stringify({ schema: 3, controlAbi: 9, artifacts }));
  fs.writeFileSync(path.join(sourceDir, 'BUILD_SUMMARY.json'), JSON.stringify({ version: '2.3.0' }));
  return { sourceDir, targetDir, version: '2.3.0', log() {}, artifacts };
}

test('replace release files in an old native volume and preserve user cache', (t) => {
  const state = fixture(t);
  fs.writeFileSync(path.join(state.targetDir, 'neronet_live_binding.so'), 'old binding');
  fs.writeFileSync(path.join(state.targetDir, 'user-cache.bin'), 'keep this');
  const result = synchronizeNative(state);
  assert.equal(result.copied, 5);
  assert.equal(result.controlAbi, 9);
  assert.equal(fs.readFileSync(path.join(state.targetDir, 'user-cache.bin'), 'utf8'), 'keep this');
  for (const entry of state.artifacts) assert.equal(sha256(fs.readFileSync(path.join(state.targetDir, entry.name))), entry.sha256);
  assert.equal(fs.statSync(path.join(state.targetDir, 'neronet_native_locator')).mode & 0o777, 0o755);
  assert.equal(JSON.parse(fs.readFileSync(path.join(state.targetDir, '.neronet-release.log'))).version, '2.3.0');
  assert.equal(fs.existsSync(path.join(state.targetDir, '.neronet-release.json')), false);
});

test('migrate the owned JSON marker without leaving an upstream-rejected native file', (t) => {
  const state = fixture(t);
  const legacy = path.join(state.targetDir, '.neronet-release.json');
  fs.writeFileSync(legacy, JSON.stringify({ version: '2.2.2', controlAbi: 8, manifestSha256: '0'.repeat(64) }));
  synchronizeNative(state);
  assert.equal(fs.existsSync(legacy), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(state.targetDir, '.neronet-release.log'))).version, '2.3.0');
  assert.equal(synchronizeNative(state).copied, 0);
});

test('preserve an unrecognized legacy marker instead of renaming a user file', (t) => {
  const state = fixture(t);
  const legacy = path.join(state.targetDir, '.neronet-release.json');
  const text = JSON.stringify({ user: 'keep me' });
  fs.writeFileSync(legacy, text);
  assert.throws(() => synchronizeNative(state), /Unrecognized legacy native marker/);
  assert.equal(fs.readFileSync(legacy, 'utf8'), text);
});

test('repeat initialization copies nothing and repairs only a corrupt release artifact', (t) => {
  const state = fixture(t);
  synchronizeNative(state);
  const before = fs.statSync(path.join(state.targetDir, 'neronet_native_locator')).mtimeMs;
  assert.equal(synchronizeNative(state).copied, 0);
  assert.equal(fs.statSync(path.join(state.targetDir, 'neronet_native_locator')).mtimeMs, before);
  fs.writeFileSync(path.join(state.targetDir, 'neronet_live_binding.so'), 'corrupt');
  assert.equal(synchronizeNative(state).copied, 1);
  assert.equal(sha256(fs.readFileSync(path.join(state.targetDir, 'neronet_live_binding.so'))), state.artifacts[0].sha256);
});

test('repair execution permissions even when release bytes are unchanged', (t) => {
  const state = fixture(t);
  synchronizeNative(state);
  const locator = path.join(state.targetDir, 'neronet_native_locator');
  fs.chmodSync(locator, 0o644);
  assert.equal(synchronizeNative(state).copied, 1);
  assert.equal(fs.statSync(locator).mode & 0o777, 0o755);
});

test('reject an untrusted source before changing the destination', (t) => {
  const state = fixture(t);
  fs.writeFileSync(path.join(state.sourceDir, 'neronet_live_binding.so'), 'corrupt');
  assert.throws(() => synchronizeNative(state), /checksum failed/);
  assert.deepEqual(fs.readdirSync(state.targetDir), []);
});

test('reject traversal paths in a native manifest', (t) => {
  const state = fixture(t);
  fs.writeFileSync(path.join(state.sourceDir, 'native-manifest.json'), JSON.stringify({ artifacts: [{ name: '../outside', bytes: 1, sha256: '0'.repeat(64) }] }));
  assert.throws(() => synchronizeNative(state), /Invalid native artifact path/);
  assert.deepEqual(fs.readdirSync(state.targetDir), []);
});

test('reject symlink directories and replace artifact symlinks without touching their referents', (t) => {
  const state = fixture(t);
  const external = path.join(path.dirname(state.targetDir), 'external');
  fs.mkdirSync(external);
  fs.symlinkSync(external, path.join(state.targetDir, 'licenses'));
  assert.throws(() => synchronizeNative(state), /Unsafe native directory/);
  assert.deepEqual(fs.readdirSync(external), []);

  const secondTarget = path.join(path.dirname(state.targetDir), 'second-native');
  fs.mkdirSync(secondTarget);
  const referent = path.join(external, 'original-binding');
  fs.writeFileSync(referent, 'user original');
  fs.symlinkSync(referent, path.join(secondTarget, 'neronet_live_binding.so'));
  synchronizeNative({ ...state, targetDir: secondTarget });
  assert.equal(fs.lstatSync(path.join(secondTarget, 'neronet_live_binding.so')).isSymbolicLink(), false);
  assert.equal(fs.readFileSync(referent, 'utf8'), 'user original');
});
