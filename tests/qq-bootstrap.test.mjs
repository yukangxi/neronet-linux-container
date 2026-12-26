import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import {
  bootstrapQQ, inspectDeb, validateDeb, validateManifest,
  DEFAULT_NETWORK_BUDGET_MS, DEFAULT_LOCK_WAIT_MS,
} from '../scripts/qq-bootstrap.mjs';

const version = '3.2.36-55539';
const arch = 'amd64';
const makeDir = async () => fs.mkdtemp(path.join(os.tmpdir(), 'neronet-qq-bootstrap-test-'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

test('QQ download and lock waits allow slow official downloads', () => {
  assert.equal(DEFAULT_NETWORK_BUDGET_MS, 10 * 60 * 1000);
  assert.equal(DEFAULT_LOCK_WAIT_MS, 5 * 60 * 1000);
});

function elf64X86() {
  const b = Buffer.alloc(64);
  b.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1], 0);
  b.writeUInt16LE(62, 18);
  return b;
}

async function createApp(root, { main = './application.asar/index.js' } = {}) {
  const app = path.join(root, 'opt', 'QQ');
  const appDir = path.join(app, 'resources', 'app');
  await fs.mkdir(appDir, { recursive: true });
  await fs.writeFile(path.join(app, 'qq'), elf64X86(), { mode: 0o755 });
  await fs.writeFile(path.join(app, 'version.json'), JSON.stringify({ qq: 'opaque-version-fingerprint' }));
  await fs.writeFile(path.join(appDir, 'application.asar'), 'test archive fixture');
  await fs.writeFile(path.join(appDir, 'package.json'), JSON.stringify({ version, main }));
  return app;
}

async function setup() {
  const root = await makeDir();
  const dataDir = path.join(root, 'data');
  const installDir = path.join(root, 'QQ');
  const cacheDir = path.join(root, 'cache');
  const hookPath = path.join(root, 'hook.js');
  await Promise.all([fs.mkdir(dataDir), fs.mkdir(cacheDir), fs.writeFile(hookPath, 'require("./application.asar/index.js");')]);
  const deb = Buffer.from('verified test deb fixture v1');
  const entry = {
    architecture: arch, size: deb.length, sha256: sha(deb), filename: 'fixture.deb', urls: [],
  };
  const manifestPath = path.join(root, 'qq-versions.json');
  const manifest = { schemaVersion: 1, version, package: 'linuxqq', minFreeMB: 1, arch: { amd64: entry } };
  await fs.writeFile(manifestPath, JSON.stringify(manifest));
  await fs.writeFile(path.join(cacheDir, entry.filename), deb);
  let extracts = 0;
  async function runCommand(command, args) {
    if (command === 'curl') {
      return promisify(execFileCallback)(command, args, { maxBuffer: 1024 * 1024 });
    }
    assert.equal(command, 'dpkg-deb');
    assert.equal(args[0], '-x');
    extracts++;
    await createApp(path.join(args[2], ''), { main: './application.asar/index.js' });
    return { stdout: '', stderr: '' };
  }
  const options = {
    arch, runCommand,
    inspectPackage: async () => ({ package: 'linuxqq', version, architecture: arch, installedSizeKB: 1024 }),
    getFreeBytes: async () => 8n * 1024n * 1024n * 1024n,
    logger: () => {},
  };
  const env = {
    QQ_DATA: dataDir, QQ_INSTALL_DIR: installDir, QQ_DEB_CACHE_DIR: cacheDir,
    QQ_BOOTSTRAP_MANIFEST: manifestPath, QQ_HOOK_PATH: hookPath, QQ_VERSION: version,
  };
  return { root, dataDir, installDir, cacheDir, hookPath, manifestPath, manifest, entry, options, env, extracts: () => extracts };
}

test('QQ manifest and dpkg metadata use verified, architecture-specific fields', async t => {
  assert.doesNotThrow(() => validateManifest({
    schemaVersion: 1, version, package: 'linuxqq', arch: { amd64: {
      architecture: arch, size: 10, sha256: 'a'.repeat(64), filename: 'qq.deb', urls: [],
    } },
  }, version));
  assert.throws(() => validateManifest({ schemaVersion: 1, version, package: 'other', arch: {} }, version), /清单/);
  const result = await inspectDeb('qq.deb', { runCommand: async () => ({ stdout: 'Package: linuxqq\nVersion: 3.2.36-55539\nArchitecture: amd64\nInstalled-Size: 628933\n' }) });
  assert.deepEqual(result, { package: 'linuxqq', version, architecture: arch, installedSizeKB: 628933 });
});

test('QQ 55539 beta release pins both architectures and verified AMD64 checksum', async t => {
  const manifest = JSON.parse(await fs.readFile(new URL('../qq-versions.json', import.meta.url), 'utf8'));
  assert.doesNotThrow(() => validateManifest(manifest, manifest.version));
  assert.equal(manifest.version, '3.2.36-55539'); assert.equal(manifest.releaseId, '55539');
  assert.equal(manifest.latestOfficialRelease, false); assert.equal(manifest.releaseChannel, 'beta');
  for (const targetArch of ['amd64', 'arm64']) {
    const entry = manifest.arch[targetArch];
    assert.equal(entry.size, targetArch === 'amd64' ? 189593446 : 210447024);
    assert.equal(entry.sha256, targetArch === 'amd64' ? '1fe79bc980a022f9d0770fd89320773f709dbb796bb10abd3b3dd70ccc2453bd' : null);
    assert.equal(entry.filename, `linuxqq_${manifest.version}_${targetArch}.deb`);
  }
  const badHost = structuredClone(manifest); badHost.arch.amd64.urls = ['https://example.invalid/' + badHost.arch.amd64.filename];
  assert.throws(() => validateManifest(badHost, badHost.version), /清单/);
  const badReleaseName = structuredClone(manifest); badReleaseName.arch.arm64.filename = 'older-release.deb';
  assert.throws(() => validateManifest(badReleaseName, badReleaseName.version), /清单/);
  const dir = await makeDir(); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const bytes = Buffer.from('test bytes for metadata-only fixture validation');
  const file = path.join(dir, 'release.deb'); await fs.writeFile(file, bytes);
  const fixtureEntry = { ...manifest.arch.amd64, size: null, sha256: null };
  const verified = await validateDeb(file, {
    entry: fixtureEntry, version: manifest.version, arch: 'amd64',
    inspectPackage: async () => ({ package: 'linuxqq', version: '3.2.36-55539', architecture: 'amd64', installedSizeKB: 1024 }),
  });
  assert.equal(verified.size, bytes.length); assert.equal(verified.sha256, sha(bytes));
  await assert.rejects(validateDeb(file, {
    entry: fixtureEntry, version: manifest.version, arch: 'arm64',
    inspectPackage: async () => ({ package: 'linuxqq', version: '3.2.36-rc1', architecture: 'arm64', installedSizeKB: 1024 }),
  }), /元数据不匹配/);
});

test('offline cache installs QQ and hook once; later boot skips download', async t => {
  const x = await setup();
  t.after(() => fs.rm(x.root, { recursive: true, force: true }));
  const first = await bootstrapQQ({ ...x.options, env: x.env });
  assert.equal(first.status, 'installed');
  assert.equal(first.source, 'cache');
  assert.equal(x.extracts(), 1);
  const pkg = JSON.parse(await fs.readFile(path.join(x.installDir, 'resources/app/package.json'), 'utf8'));
  assert.equal(pkg.main, './zz_hook.js');
  const original = JSON.parse(await fs.readFile(path.join(x.installDir, 'resources/app/.neronet-original-main.json'), 'utf8'));
  assert.equal(original.main, './application.asar/index.js');
  const marker = JSON.parse(await fs.readFile(path.join(x.installDir, '.installed.json'), 'utf8'));
  assert.equal(marker.sha256, x.entry.sha256);
  const second = await bootstrapQQ({ ...x.options, env: x.env });
  assert.equal(second.status, 'ready');
  assert.equal(x.extracts(), 1);
});

test('new image adopts the previous QQ volume and installs a migration marker', async t => {
  const x = await setup();
  t.after(() => fs.rm(x.root, { recursive: true, force: true }));
  const previousDir = await createApp(path.join(x.root, 'previous'));
  await fs.rename(previousDir, x.installDir);
  const packageFile = path.join(x.installDir, 'resources/app/package.json');
  const pkg = JSON.parse(await fs.readFile(packageFile, 'utf8'));
  await fs.writeFile(path.join(x.installDir, 'resources/app/package.json.orig'), JSON.stringify(pkg));
  pkg.main = './zz_hook.js';
  await fs.writeFile(packageFile, JSON.stringify(pkg));
  await fs.writeFile(path.join(x.installDir, 'resources/app/zz_hook.js'), '/* old image hook */');

  const result = await bootstrapQQ({ ...x.options, env: x.env });
  assert.equal(result.status, 'adopted');
  assert.equal(result.source, 'existing-volume');
  assert.equal(x.extracts(), 0);
  const marker = JSON.parse(await fs.readFile(path.join(x.installDir, '.installed.json'), 'utf8'));
  assert.equal(marker.adopted, true);
  assert.equal(marker.architecture, arch);
  assert.equal(JSON.parse(await fs.readFile(packageFile, 'utf8')).main, './zz_hook.js');
});

test('explicit local HTTP source downloads, verifies, caches, and installs', async t => {
  const x = await setup();
  t.after(() => fs.rm(x.root, { recursive: true, force: true }));
  const payload = await fs.readFile(path.join(x.cacheDir, x.entry.filename));
  await fs.rm(path.join(x.cacheDir, x.entry.filename));
  let requests = 0;
  const server = createServer((req, res) => {
    requests++;
    if (req.url !== '/qq.deb') { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Length': payload.length, 'Content-Type': 'application/vnd.debian.binary-package' });
    res.end(payload);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const address = server.address();
  const env = { ...x.env, QQ_DEB_URL: `http://127.0.0.1:${address.port}/qq.deb` };
  const logs = [];
  const result = await bootstrapQQ({ ...x.options, env, logger: line => logs.push(line), networkBudgetMs: 5000 });
  assert.equal(result.status, 'installed');
  assert.equal(result.source, 'explicit');
  assert.ok(logs.some(line => line.includes('QQ 下载进度：100%')));
  assert.ok(logs.some(line => line.includes('QQ 下载进度：100% (') && line.includes(' MB / ') && line.endsWith(' MB)')));
  assert.ok(logs.includes('QQ 下载传输完成'));
  assert.equal(requests, 1);
  assert.equal(x.extracts(), 1);
  assert.equal(await fs.readFile(path.join(x.dataDir, 'qq-cache', version, x.entry.filename)).then(sha), x.entry.sha256);
});

test('failed forced update retains previously installed valid QQ', async t => {
  const x = await setup();
  t.after(() => fs.rm(x.root, { recursive: true, force: true }));
  await bootstrapQQ({ ...x.options, env: x.env });
  const nextHash = sha(Buffer.from('replacement package for next QQ release'));
  const nextManifest = structuredClone(x.manifest);
  nextManifest.arch.amd64.sha256 = nextHash;
  await fs.writeFile(x.manifestPath, JSON.stringify(nextManifest));
  const updated = {
    ...x.env, QQ_FORCE_DOWNLOAD: '1', QQ_DEB_URL: 'https://mirror.invalid/qq.deb',
  };
  const result = await bootstrapQQ({
    ...x.options, env: updated,
    fetchSource: async () => ({ status: 404 }),
    networkBudgetMs: 1000,
  });
  assert.equal(result.status, 'retained-previous');
  assert.equal(result.version, version);
  assert.equal(x.extracts(), 1);
  const marker = JSON.parse(await fs.readFile(path.join(x.installDir, '.installed.json'), 'utf8'));
  assert.equal(marker.sha256, x.entry.sha256);
  assert.equal(await fs.readFile(path.join(x.dataDir, 'qq-download-error.json'), 'utf8').then(() => true, () => false), true);
});
