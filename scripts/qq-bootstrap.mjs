#!/usr/bin/env node
/**
 * QQ runtime bootstrap. No third-party modules; safe to import in tests.
 * Pinned releases use the manifest's version/arch/package/size/SHA-256; the marked
 * latest-official release may omit unavailable size/hash and is checked by package metadata. QQ is unpacked into a same-volume staging directory and then
 * published entry-by-entry with a recoverable rollback journal (the install
 * directory itself may be a Docker mount and is never renamed).
 */
import { createHash, randomUUID } from 'node:crypto';
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import {
  access, appendFile, chmod, copyFile, mkdir, open, readFile, readdir,
  rename, rm, stat, statfs, writeFile,
} from 'node:fs/promises';
import { constants as FS } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileProm = promisify(execFileCallback);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MANIFEST = path.join(HERE, 'qq-versions.json');
const MB = 1_000_000;
const MiB = 1024 * 1024;
const MAX_DEB_SIZE = 300 * MB;
const RESERVE_BYTES = 64 * MiB;
export const DEFAULT_NETWORK_BUDGET_MS = 10 * 60 * 1000;
export const DEFAULT_LOCK_WAIT_MS = 5 * 60 * 1000;
const LOCK_NAME = '.neronet-qq-bootstrap.lock';
const TX_NAME = '.neronet-qq-bootstrap-transaction';
const STAGE_PREFIX = '.neronet-qq-bootstrap-stage-';
const HOOK_ENTRY = './zz_hook.js';
const ORIGINAL_MAIN_FILE = '.neronet-original-main.json';

export class BootstrapError extends Error {
  constructor(message, details = {}) {
    super(message, details.cause ? { cause: details.cause } : undefined);
    this.name = 'BootstrapError';
    this.details = details;
  }
}

const isoNow = (date = new Date()) => date.toISOString();
const defaultLogger = (line) => process.stdout.write(`${isoNow()} ${line}\n`);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function normalizeArch(value = process.arch) {
  const arch = value === 'x64' ? 'amd64' : value === 'arm64' ? 'arm64' : value;
  if (arch !== 'amd64' && arch !== 'arm64') {
    throw new BootstrapError(`不支持的 QQ 架构：${arch}`);
  }
  return arch;
}

function safeFilename(value) {
  return typeof value === 'string' && value.length > 0 &&
    value === path.basename(value) && !value.includes('..');
}

function versionMatches(actual, expected) {
  if (typeof actual !== 'string' || typeof expected !== 'string') return false;
  if (actual === expected) return true;
  if (!actual.startsWith(`${expected}-`)) return false;
  return /^[0-9]+(?:[.+~:-][0-9A-Za-z.+~:-]+)*$/.test(actual.slice(expected.length + 1));
}

export function validateManifest(manifest, expectedVersion = manifest?.version) {
  if (!manifest || ![1, 2].includes(manifest.schemaVersion) || typeof manifest.version !== 'string' ||
      manifest.version !== expectedVersion || manifest.package !== 'linuxqq' ||
      !manifest.arch || typeof manifest.arch !== 'object') {
    throw new BootstrapError(`QQ 清单无效或未固定目标版本 ${expectedVersion}`);
  }
  const releaseManifest = manifest.schemaVersion === 2;
  const releaseIdOk = /^\d{4,8}$/.test(String(manifest.releaseId || ''));
  const versionOk = /^\d+\.\d+\.\d+(?:[-+~:.][0-9A-Za-z.+~:-]+)*$/.test(manifest.version);
  if (manifest.schemaVersion === 2 && (!releaseIdOk || !versionOk || typeof manifest.latestOfficialRelease !== 'boolean')) {
    throw new BootstrapError('QQ 发行清单版本、发行编号或渠道标记无效');
  }
  for (const arch of ['amd64', 'arm64']) {
    const entry = manifest.arch[arch];
    if (!entry) continue;
    const sizeOk = releaseManifest ? (entry.size == null || (Number.isSafeInteger(entry.size) && entry.size > 0)) : Number.isSafeInteger(entry.size) && entry.size > 0;
    const hashOk = releaseManifest ? (entry.sha256 == null || /^[a-f0-9]{64}$/i.test(entry.sha256)) : /^[a-f0-9]{64}$/i.test(entry.sha256 ?? '');
    const officialUrls = manifest.schemaVersion === 2 && Array.isArray(entry.urls) && entry.urls.length > 0 &&
      entry.urls.every((value) => { try { const url = new URL(value); return url.protocol === 'https:' && url.hostname === 'qqdl.gtimg.cn' && url.pathname.endsWith('/' + entry.filename); } catch { return false; } });
    if (entry.architecture !== arch || !sizeOk || (entry.size != null && entry.size > MAX_DEB_SIZE) ||
        !hashOk || !safeFilename(entry.filename) || !Array.isArray(entry.urls) ||
        entry.urls.some((url) => typeof url !== 'string') || (manifest.schemaVersion === 2 && !officialUrls)) {
      throw new BootstrapError(`QQ 清单中的 ${arch} 项无效`);
    }
  }
  return manifest;
}

export async function loadManifest(filename = DEFAULT_MANIFEST, version) {
  let manifest;
  try {
    manifest = JSON.parse(await readFile(filename, 'utf8'));
  } catch (error) {
    throw new BootstrapError(`无法读取 QQ 版本清单 ${filename}: ${error.message}`, { cause: error });
  }
  return validateManifest(manifest, version ?? manifest.version);
}

function safeMain(main) {
  if (typeof main !== 'string' || !main || path.isAbsolute(main) ||
      main.split(/[\\/]/).some((part) => part === '..' || part === '')) return false;
  return true;
}

function readElfArch(buffer) {
  if (buffer.length < 20 || buffer[0] !== 0x7f || buffer.toString('ascii', 1, 4) !== 'ELF') return null;
  const endian = buffer[5];
  const machine = endian === 1 ? buffer.readUInt16LE(18) : endian === 2 ? buffer.readUInt16BE(18) : 0;
  if (machine === 62) return 'amd64'; // EM_X86_64
  if (machine === 183) return 'arm64'; // EM_AARCH64
  return null;
}

async function readElf(filename) {
  const handle = await open(filename, 'r');
  try {
    const buffer = Buffer.alloc(64);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return readElfArch(buffer.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}

export async function inspectDeb(filename, { runCommand = runCommandDefault } = {}) {
  const { stdout } = await runCommand('dpkg-deb', ['-f', filename, 'Package', 'Version', 'Architecture', 'Installed-Size']);
  const fields = {};
  for (const line of stdout.split(/\r?\n/)) {
    const separator = line.indexOf(':');
    if (separator > 0) fields[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  }
  if (!fields.Package || !fields.Version || !fields.Architecture || !fields['Installed-Size']) {
    throw new BootstrapError('dpkg-deb 返回了不完整的包元数据');
  }
  return {
    package: fields.Package, version: fields.Version, architecture: fields.Architecture,
    installedSizeKB: Number(fields['Installed-Size']),
  };
}

async function sha256File(filename) {
  const hash = createHash('sha256');
  const stream = (await import('node:fs')).createReadStream(filename);
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest('hex');
}

export async function validateDeb(filename, { entry, version, arch, packageName = 'linuxqq', runCommand = runCommandDefault, inspectPackage = inspectDeb } = {}) {
  const fileStat = await stat(filename);
  if (!fileStat.isFile() || fileStat.size <= 0 || fileStat.size > MAX_DEB_SIZE) {
    throw new BootstrapError(`QQ deb 大小超出允许范围：${fileStat.size}`);
  }
  if (Number.isSafeInteger(entry.size) && fileStat.size !== entry.size) {
    throw new BootstrapError(`QQ deb 字节数不匹配：期望 ${entry.size}，实际 ${fileStat.size}`, { expectedSize: entry.size, actualSize: fileStat.size });
  }
  const actualHash = await sha256File(filename);
  if (entry.sha256 && actualHash.toLowerCase() !== entry.sha256.toLowerCase()) {
    throw new BootstrapError(`QQ deb SHA-256 不匹配：期望 ${entry.sha256}，实际 ${actualHash}`, { expectedSha256: entry.sha256, actualSha256: actualHash });
  }
  const metadata = await inspectPackage(filename, { runCommand });
  if (metadata.package !== packageName || metadata.architecture !== arch || !versionMatches(metadata.version, version)) {
    throw new BootstrapError(`QQ deb 元数据不匹配：${metadata.package}/${metadata.version}/${metadata.architecture}`, {
      expectedPackage: packageName, expectedVersion: version, expectedArch: arch,
      actualPackage: metadata.package, actualVersion: metadata.version, actualArch: metadata.architecture,
    });
  }
  if (!Number.isFinite(metadata.installedSizeKB) || metadata.installedSizeKB <= 0) {
    throw new BootstrapError('QQ deb Installed-Size 元数据无效');
  }
  return { metadata, size: fileStat.size, sha256: actualHash };
}

async function readJson(filename) {
  return JSON.parse(await readFile(filename, 'utf8'));
}

async function checkAppTree(installDir, { version, arch, requireHook = true, manifestSha256 } = {}) {
  const qq = path.join(installDir, 'qq');
  const appDir = path.join(installDir, 'resources', 'app');
  const packageFile = path.join(appDir, 'package.json');
  const versionFile = path.join(installDir, 'version.json');
  try {
    const qqStat = await stat(qq);
    if (!qqStat.isFile() || (qqStat.mode & 0o111) === 0) return { valid: false, reason: 'qq 不可执行' };
    await access(versionFile, FS.R_OK);
    const versionJson = await readJson(versionFile);
    if (!versionJson || typeof versionJson.qq !== 'string' || !versionJson.qq) {
      return { valid: false, reason: 'version.json 格式不符合实际包格式' };
    }
    const pkg = await readJson(packageFile);
    if (version && !versionMatches(pkg.version, version)) return { valid: false, reason: `QQ package.json 版本为 ${pkg.version}` };
    const elfArch = await readElf(qq);
    if (elfArch !== arch) return { valid: false, reason: `QQ ELF 架构为 ${elfArch ?? 'unknown'}，期望 ${arch}` };
    if (requireHook) {
      const original = await readJson(path.join(appDir, ORIGINAL_MAIN_FILE)).catch(() => null);
      const legacy = await readJson(path.join(appDir, 'package.json.orig')).catch(() => null);
      const main = original?.main ?? legacy?.main;
      if (!safeMain(main) || pkg.main !== HOOK_ENTRY) return { valid: false, reason: 'QQ hook/main 未正确安装' };
      await access(path.resolve(appDir, HOOK_ENTRY), FS.R_OK);
    }
    const marker = await readJson(path.join(installDir, '.installed.json')).catch(() => null);
    const markerValid = marker?.schemaVersion === 1 && versionMatches(marker.version, version) &&
      marker.version === pkg.version && marker.architecture === arch && marker.package === 'linuxqq' &&
      (marker.adopted === true || (typeof marker.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(marker.sha256) &&
        typeof manifestSha256 === 'string' && marker.manifestSha256 === manifestSha256 &&
        (!marker.sha256Expected || marker.sha256 === marker.sha256Expected)));
    return { valid: true, arch, version: pkg.version, marker, markerValid, packageJson: pkg };
  } catch (error) {
    return { valid: false, reason: error.message };
  }
}

export async function inspectInstalled(installDir, options) {
  return checkAppTree(installDir, options);
}

async function atomicWrite(filename, data, mode = 0o644) {
  await mkdir(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.tmp-${process.pid}-${randomUUID()}`;
  const handle = await open(temporary, 'wx', mode);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, filename);
  await syncDirectory(path.dirname(filename));
}

async function syncDirectory(directory) {
  try {
    const handle = await open(directory, 'r');
    try { await handle.sync(); } finally { await handle.close(); }
  } catch { /* Some filesystems do not allow directory fsync; rename remains atomic. */ }
}

async function lockOwner(lockDir) {
  try { return await readJson(path.join(lockDir, 'owner.json')); } catch { return null; }
}

async function acquireLock(installDir, { waitMs = 180_000, sleep = delay, now = Date.now } = {}) {
  const lockDir = path.join(installDir, LOCK_NAME);
  const token = randomUUID();
  const deadline = now() + waitMs;
  await mkdir(installDir, { recursive: true });
  for (;;) {
    try {
      await mkdir(lockDir);
      await atomicWrite(path.join(lockDir, 'owner.json'), JSON.stringify({ pid: process.pid, token, startedAt: isoNow() }));
      return async () => {
        const owner = await lockOwner(lockDir);
        if (owner?.token === token) await rm(lockDir, { recursive: true, force: true });
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const owner = await lockOwner(lockDir);
      let stale = false;
      if (Number.isInteger(owner?.pid) && owner.pid > 0) {
        try { process.kill(owner.pid, 0); } catch (killError) { stale = killError.code === 'ESRCH'; }
      } else {
        try { stale = now() - (await stat(lockDir)).mtimeMs > 30_000; } catch { stale = false; }
      }
      if (stale) {
        await rm(lockDir, { recursive: true, force: true });
        continue;
      }
      if (now() >= deadline) throw new BootstrapError('等待 QQ 安装锁超时');
      await sleep(Math.min(100, deadline - now()));
    }
  }
}

async function removeStageDirs(installDir) {
  for (const name of await readdir(installDir).catch(() => [])) {
    if (name.startsWith(STAGE_PREFIX)) await rm(path.join(installDir, name), { recursive: true, force: true });
  }
}

async function recoverTransaction(installDir, logger = defaultLogger) {
  const tx = path.join(installDir, TX_NAME);
  let txStat;
  try { txStat = await stat(tx); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  if (!txStat.isDirectory()) throw new BootstrapError(`QQ 安装事务路径不是目录：${tx}`);
  const committed = await access(path.join(tx, 'COMMITTED')).then(() => true, () => false);
  const oldDir = path.join(tx, 'old');
  const newDir = path.join(tx, 'new');
  if (!committed) {
    const names = new Set();
    for (const dir of [oldDir, newDir]) {
      for (const name of await readdir(dir).catch(() => [])) if (safeFilename(name)) names.add(name);
    }
    const journal = await readJson(path.join(tx, 'journal.json')).catch(() => null);
    for (const name of journal?.names ?? []) if (safeFilename(name)) names.add(name);
    for (const name of names) {
      const backup = path.join(oldDir, name);
      const current = path.join(installDir, name);
      const backupExists = await access(backup).then(() => true, () => false);
      if (backupExists) {
        await rm(current, { recursive: true, force: true });
        await rename(backup, current);
      } else if (journal?.newNames?.includes(name)) {
        await rm(current, { recursive: true, force: true });
      }
    }
    await syncDirectory(installDir);
    logger('QQ 检测到未完成安装，已恢复之前版本');
  } else {
    logger('QQ 检测到已提交安装，清理事务备份');
  }
  await rm(tx, { recursive: true, force: true });
  await removeStageDirs(installDir);
  await syncDirectory(installDir);
  return true;
}

async function publishStage(installDir, stageRoot, logger = defaultLogger) {
  const tx = path.join(installDir, TX_NAME);
  const oldDir = path.join(tx, 'old');
  const newDir = path.join(tx, 'new');
  await rm(tx, { recursive: true, force: true });
  await mkdir(oldDir, { recursive: true });
  await mkdir(newDir, { recursive: true });
  const oldNames = (await readdir(installDir)).filter((name) => name !== TX_NAME && name !== LOCK_NAME && !name.startsWith(STAGE_PREFIX));
  const newNames = await readdir(stageRoot);
  const names = [...new Set([...oldNames, ...newNames])].filter(safeFilename).sort();
  await atomicWrite(path.join(tx, 'journal.json'), JSON.stringify({ names, newNames }));
  for (const name of newNames) await rename(path.join(stageRoot, name), path.join(newDir, name));
  await syncDirectory(newDir);
  await syncDirectory(tx);
  try {
    for (const name of oldNames) {
      await rename(path.join(installDir, name), path.join(oldDir, name));
      await syncDirectory(installDir);
      await syncDirectory(oldDir);
    }
    for (const name of newNames) {
      await rename(path.join(newDir, name), path.join(installDir, name));
      await syncDirectory(installDir);
    }
    const committed = await open(path.join(tx, 'COMMITTED'), 'wx', 0o600);
    try { await committed.writeFile(`${isoNow()}\n`); await committed.sync(); } finally { await committed.close(); }
    await syncDirectory(tx);
    await rm(tx, { recursive: true, force: true });
    await syncDirectory(installDir);
    logger('QQ 安装发布完成');
  } catch (error) {
    await recoverTransaction(installDir, logger).catch((rollbackError) => {
      throw new BootstrapError(`QQ 安装失败且回滚失败：${rollbackError.message}`, { cause: error, rollbackError: rollbackError.message });
    });
    throw error;
  }
}

function getSources({ env, entry, version, arch, cacheDirs }) {
  const sources = [];
  const seen = new Set();
  for (const root of cacheDirs) {
    for (const candidate of [path.join(root, entry.filename), path.join(root, version, entry.filename)]) {
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      sources.push({ kind: 'file', name: 'cache', path: candidate });
    }
  }
  if (env.QQ_DEB_URL) sources.push({ kind: 'url', name: 'explicit', url: env.QQ_DEB_URL });
  if (env.QQ_MIRROR_BASE) {
    const base = env.QQ_MIRROR_BASE.endsWith('/') ? env.QQ_MIRROR_BASE : `${env.QQ_MIRROR_BASE}/`;
    sources.push({ kind: 'url', name: 'mirror', url: new URL(`${encodeURIComponent(version)}/${encodeURIComponent(entry.filename)}`, base).toString() });
  }
  for (const url of entry.urls) sources.push({ kind: 'url', name: 'official', url });
  return sources;
}

function sanitizedUrl(value) {
  try {
    const parsed = new URL(value);
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch { return '[invalid-url]'; }
}

async function runCommandDefault(command, args, options = {}) {
  try {
    return await execFileProm(command, args, { maxBuffer: 16 * 1024 * 1024, ...options });
  } catch (error) {
    throw new BootstrapError(`${command} 执行失败：${error.stderr?.trim() || error.message}`, { cause: error, exitCode: error.code });
  }
}

async function streamDownload(url, destination, { remainingMs, logger = defaultLogger } = {}) {
  const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(Math.max(1, remainingMs)) });
  if (response.status !== 200) { await response.body?.cancel().catch(() => {}); return { status: response.status }; }
  const declaredLength = Number(response.headers.get('content-length')) || 0;
  if (declaredLength > MAX_DEB_SIZE) { await response.body?.cancel().catch(() => {}); throw new BootstrapError('QQ 下载包超过 300 MB 限制'); }
  if (!response.body) throw new BootstrapError('QQ 下载响应没有文件内容');
  let received = 0; let lastPercent = -5; let lastBytes = 0;
  const file = await open(destination, 'wx', 0o600);
  try {
    for await (const value of response.body) {
      const chunk = Buffer.from(value); received += chunk.length;
      if (received > MAX_DEB_SIZE) throw new BootstrapError('QQ 下载包超过 300 MB 限制');
      await file.writeFile(chunk);
      if (declaredLength > 0) {
        const percent = Math.min(100, Math.floor((received / declaredLength * 100) / 5) * 5);
        if (percent > lastPercent) { lastPercent = percent; logger(`QQ 下载进度：${percent}% (${(received / 1_000_000).toFixed(1)} MB / ${(declaredLength / 1_000_000).toFixed(1)} MB)`); }
      } else if (received - lastBytes >= 16 * MiB) {
        lastBytes = received; logger(`QQ 下载进度：已接收 ${(received / 1_000_000).toFixed(1)} MB`);
      }
    }
    await file.sync();
  } catch (error) {
    await rm(destination, { force: true }).catch(() => {});
    throw error;
  } finally { await file.close(); }
  return { status: response.status };
}

async function downloadUrl(source, destination, { deadline, now = Date.now, runCommand = runCommandDefault, fetchSource, sleep = delay, retryDelaysMs = [5000, 15000, 45000], records = [], logger = defaultLogger } = {}) {
  let lastError;
  const attempts = retryDelaysMs.length + 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const remainingMs = deadline - now();
    if (remainingMs <= 0) throw new BootstrapError('QQ 网络下载超时（约 10 分钟），请稍后重试', { source: source.name, status: 0 });
    await rm(destination, { force: true }).catch(() => {});
    let response;
    try {
      response = fetchSource
        ? await fetchSource(source, destination, { remainingMs, attempt })
        : await streamDownload(source.url, destination, { remainingMs, logger });
    } catch (error) {
      lastError = error;
      records.push({ source: source.name, url: sanitizedUrl(source.url), status: 0, message: error.message });
      if (attempt + 1 >= attempts) break;
      const delayMs = retryDelaysMs[attempt];
      if (now() + delayMs >= deadline) break;
      await sleep(delayMs);
      continue;
    }
    const status = Number(response?.status) || 0;
    if (status === 200) { logger('QQ 下载传输完成'); return { destination, status }; }
    lastError = new BootstrapError(`下载源返回 HTTP ${status || '无响应'}`, { source: source.name, status, url: sanitizedUrl(source.url) });
    records.push({ source: source.name, url: sanitizedUrl(source.url), status, message: lastError.message });
    if (status >= 500 || status === 0) {
      if (attempt + 1 < attempts) {
        const delayMs = retryDelaysMs[attempt];
        if (now() + delayMs < deadline) { await sleep(delayMs); continue; }
      }
    }
    break;
  }
  throw lastError ?? new BootstrapError(`无法下载 QQ：${source.name}`, { source: source.name });
}

async function copyToCache(sourceFile, cacheTarget) {
  await mkdir(path.dirname(cacheTarget), { recursive: true });
  const temp = `${cacheTarget}.tmp-${process.pid}-${randomUUID()}`;
  await copyFile(sourceFile, temp);
  const handle = await open(temp, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
  await rename(temp, cacheTarget);
  await syncDirectory(path.dirname(cacheTarget));
  return cacheTarget;
}

async function acquireDeb({ sources, entry, version, arch, dataDir, inspectOptions, options, logger }) {
  const records = [];
  const deadline = options.now() + options.networkBudgetMs;
  const workDir = path.join(dataDir, `.qq-bootstrap-download-${process.pid}-${randomUUID()}`);
  await mkdir(workDir, { recursive: true });
  let lastError;
  try {
    for (let i = 0; i < sources.length; i++) {
      const source = sources[i];
      if (source.kind === 'file') {
        let present = false;
        try { present = (await stat(source.path)).isFile(); } catch { /* cache miss */ }
        if (!present) continue;
        logger(`QQ 检查离线缓存：${source.path}`);
        try {
          const verified = await validateDeb(source.path, { entry, version, arch, ...inspectOptions });
          logger('QQ 离线缓存校验通过');
          return { filename: source.path, source: 'cache', url: source.path, verified, records };
        } catch (error) {
          lastError = error;
          records.push({ source: 'cache', path: source.path, status: 0, message: error.message });
          logger(`QQ 缓存不可用：${error.message}`);
        }
        continue;
      }
      logger(`QQ 下载开始：${source.name}`);
      const temporary = path.join(workDir, `${i}.deb`);
      try {
        await downloadUrl(source, temporary, {
          deadline, now: options.now, runCommand: inspectOptions.runCommand,
          fetchSource: options.fetchSource, sleep: options.sleep,
          retryDelaysMs: options.retryDelaysMs, records,
          logger,
        });
        const verified = await validateDeb(temporary, { entry, version, arch, ...inspectOptions });
        logger('QQ 校验通过');
        const cached = path.join(dataDir, 'qq-cache', version, entry.filename);
        let usablePath = temporary;
        try {
          usablePath = await copyToCache(temporary, cached);
          logger('QQ 已保存校验通过的下载缓存');
        } catch (error) {
          logger(`QQ 下载缓存写入失败，继续使用临时包：${error.message}`);
        }
        return { filename: usablePath, source: source.name, url: sanitizedUrl(source.url), verified, records };
      } catch (error) {
        lastError = error;
        if (!records.some((r) => r.source === source.name && r.message === error.message)) {
          records.push({ source: source.name, url: sanitizedUrl(source.url), status: error.details?.status ?? 0, message: error.message });
        }
        logger(`QQ 下载源不可用：${error.message}`);
      }
    }
    throw new BootstrapError(`没有可用且通过校验的 QQ 安装包${lastError ? `：${lastError.message}` : ''}`, { sources: records, cause: lastError });
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function availableBytes(filename) {
  const usage = await statfs(filename, { bigint: true });
  return usage.bavail * usage.bsize;
}

async function sameFilesystem(first, second) {
  const [a, b] = await Promise.all([stat(first), stat(second)]);
  return a.dev === b.dev;
}

export async function preflightSpace({ dataDir, installDir, entry, manifest, installedSizeKB, getFreeBytes = availableBytes }) {
  await mkdir(dataDir, { recursive: true });
  await mkdir(installDir, { recursive: true });
  const dataFree = await getFreeBytes(dataDir);
  const installFree = await getFreeBytes(installDir);
  const unpacked = installedSizeKB ? installedSizeKB * 1024 : 900 * MiB;
  const packageSize = Number.isSafeInteger(entry.size) ? entry.size : 0;
  const minimum = (manifest.minFreeMB ?? 0) * MB;
  if (await sameFilesystem(dataDir, installDir)) {
    const needed = Math.max(minimum, packageSize + unpacked + RESERVE_BYTES);
    if (dataFree < BigInt(Math.ceil(needed))) throw new BootstrapError(`QQ 空间不足：需要至少 ${(needed / MB).toFixed(1)} MB，剩余 ${(Number(dataFree) / MB).toFixed(1)} MB`);
  } else {
    const dataNeed = Math.max(minimum, packageSize + RESERVE_BYTES);
    const installNeed = Math.max(minimum, unpacked + RESERVE_BYTES);
    if (dataFree < BigInt(Math.ceil(dataNeed))) throw new BootstrapError(`QQ 下载缓存空间不足：至少需要 ${(dataNeed / MB).toFixed(1)} MB`);
    if (installFree < BigInt(Math.ceil(installNeed))) throw new BootstrapError(`QQ 安装卷空间不足：至少需要 ${(installNeed / MB).toFixed(1)} MB`);
  }
}

async function getOriginalMain(appDir) {
  const markerFile = path.join(appDir, ORIGINAL_MAIN_FILE);
  const marker = await readJson(markerFile).catch(() => null);
  if (safeMain(marker?.main)) return marker.main;
  const orig = await readJson(path.join(appDir, 'package.json.orig')).catch(() => null);
  if (safeMain(orig?.main)) return orig.main;
  const current = await readJson(path.join(appDir, 'package.json'));
  if (current.main === HOOK_ENTRY) {
    throw new BootstrapError('旧 QQ 卷缺少 package.json.orig，无法安全恢复原 main');
  }
  if (!safeMain(current.main)) throw new BootstrapError('QQ package.json 的 main 不安全');
  return current.main;
}

async function installHookAndMarker(installDir, { hookPath, version, arch, sha256, manifestSha256 = sha256, sha256Expected = sha256, adopted = false, source = null }) {
  const appDir = path.join(installDir, 'resources', 'app');
  const packagePath = path.join(appDir, 'package.json');
  const pkg = await readJson(packagePath);
  const originalMain = await getOriginalMain(appDir);
  const appRoot = path.resolve(appDir);
  const originalEntry = path.resolve(appRoot, originalMain);
  if (!originalEntry.startsWith(`${appRoot}${path.sep}`)) throw new BootstrapError('QQ 原始 main 越出 resources/app');
  // Electron's patched require resolves entries within an .asar archive; the virtual
  // `archive.asar/internal/file.js` suffix is not a real filesystem directory.
  // Validate the archive itself (or the ordinary entry on disk) instead.
  const mainParts = originalMain.split(/[\\/]/);
  const archiveIndex = mainParts.findIndex((part) => /\.asar$/i.test(part));
  const diskEntry = archiveIndex >= 0
    ? path.resolve(appRoot, ...mainParts.slice(0, archiveIndex + 1))
    : originalEntry;
  if (!diskEntry.startsWith(`${appRoot}${path.sep}`)) throw new BootstrapError('QQ 原始 main 文件越出 resources/app');
  await access(diskEntry, FS.R_OK);
  await access(hookPath, FS.R_OK);
  if (!(await stat(path.join(installDir, 'qq'))).isFile()) throw new BootstrapError('QQ qq 不是常规文件');

  const origPath = path.join(appDir, 'package.json.orig');
  if (!await access(origPath, FS.R_OK).then(() => true, () => false)) {
    await copyFile(packagePath, origPath);
  }
  const hookTemp = path.join(appDir, `zz_hook.js.tmp-${process.pid}-${randomUUID()}`);
  await copyFile(hookPath, hookTemp);
  await chmod(hookTemp, 0o644);
  await rename(hookTemp, path.join(appDir, 'zz_hook.js'));
  await atomicWrite(path.join(appDir, ORIGINAL_MAIN_FILE), `${JSON.stringify({ schemaVersion: 1, main: originalMain }, null, 2)}\n`);
  const nextPackage = { ...pkg, main: HOOK_ENTRY };
  await atomicWrite(packagePath, `${JSON.stringify(nextPackage, null, 2)}\n`);
  const installedAt = isoNow();
  const installed = {
    schemaVersion: 1, package: 'linuxqq', version, architecture: arch,
    sha256: adopted ? null : sha256, manifestSha256: adopted ? null : manifestSha256,
    sha256Expected: adopted ? null : sha256Expected, adopted, source, installedAt,
  };
  await atomicWrite(path.join(installDir, '.installed.json'), `${JSON.stringify(installed, null, 2)}\n`);
  return { originalMain, installed };
}

async function extractAndPublish(debPath, installDir, { version, arch, entry, verified, manifestSha256, hookPath, runCommand, logger, source }) {
  const stage = path.join(installDir, `${STAGE_PREFIX}${randomUUID()}`);
  const unpackRoot = path.join(stage, 'unpack');
  const stagedQQ = path.join(unpackRoot, 'opt', 'QQ');
  const stagedContent = path.join(stage, 'content');
  await mkdir(unpackRoot, { recursive: true });
  await mkdir(stagedContent, { recursive: true });
  try {
    await runCommand('dpkg-deb', ['-x', debPath, unpackRoot]);
    const stagedCheck = await checkAppTree(stagedQQ, { version, arch, requireHook: false });
    if (!stagedCheck.valid) throw new BootstrapError(`解包后 QQ 自检失败：${stagedCheck.reason}`);
    await installHookAndMarker(stagedQQ, { hookPath, version, arch, sha256: verified.sha256, manifestSha256, sha256Expected: entry.sha256, source });
    const finalCheck = await checkAppTree(stagedQQ, { version, arch, requireHook: true });
    if (!finalCheck.valid) throw new BootstrapError(`hook 安装后 QQ 自检失败：${finalCheck.reason}`);
    for (const name of await readdir(stagedQQ)) await rename(path.join(stagedQQ, name), path.join(stagedContent, name));
    await syncDirectory(stagedContent);
    await publishStage(installDir, stagedContent, logger);
    return { installedAt: finalCheck.marker?.installedAt ?? isoNow(), metadata: verified.metadata };
  } catch (error) {
    await recoverTransaction(installDir, logger).catch(() => {});
    throw error;
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}

function defaultEnv() { return process.env; }

export async function bootstrapQQ(options = {}) {
  const startMs = (options.now ?? Date.now)();
  const env = options.env ?? defaultEnv();
  const logger = options.logger ?? defaultLogger;
  const clock = options.now ?? Date.now;
  const sleep = options.sleep ?? delay;
  const config = {
    now: clock, sleep, networkBudgetMs: options.networkBudgetMs ?? DEFAULT_NETWORK_BUDGET_MS,
    retryDelaysMs: options.retryDelaysMs ?? [5000, 15000, 45000],
    fetchSource: options.fetchSource,
  };
  const dataDir = path.resolve(env.QQ_DATA || '/data');
  const installDir = path.resolve(env.QQ_INSTALL_DIR || '/opt/QQ');
  const requestedVersion = env.QQ_VERSION || '3.2.36-55539';
  const manifestFile = env.QQ_BOOTSTRAP_MANIFEST || DEFAULT_MANIFEST;
  logger('QQ 开始检测系统架构');
  const detectedArch = options.arch ?? process.arch;
  const arch = normalizeArch(detectedArch);
  logger(`QQ 当前架构：${arch}`);
  const hookPath = path.resolve(env.QQ_HOOK_PATH || '/opt/neronet-login/hook.js');
  const cacheDirs = env.QQ_DEB_CACHE_DIR
    ? env.QQ_DEB_CACHE_DIR.split(path.delimiter).filter(Boolean).map((p) => path.resolve(p))
    : [path.join(dataDir, 'qq-cache')];
  const runCommand = options.runCommand ?? runCommandDefault;
  const inspectPackage = options.inspectPackage ?? inspectDeb;
  const inspectOptions = { runCommand, inspectPackage };
  let manifest;
  let entry;
  let releaseLock;
  const records = [];
  let result;
  let failure;
  try {
    manifest = await loadManifest(manifestFile, requestedVersion);
    entry = manifest.arch[arch];
    if (!entry) throw new BootstrapError(`QQ 清单没有 ${arch} 包`);
    const releaseFingerprint = entry.sha256 || createHash('sha256').update(await readFile(manifestFile)).digest('hex');
    await mkdir(dataDir, { recursive: true });
    await mkdir(installDir, { recursive: true });
    releaseLock = await acquireLock(installDir, { waitMs: options.lockWaitMs ?? DEFAULT_LOCK_WAIT_MS, sleep, now: clock });
    await recoverTransaction(installDir, logger);
    await removeStageDirs(installDir);
    const prior = await checkAppTree(installDir, {
      version: requestedVersion, arch, requireHook: true, manifestSha256: releaseFingerprint,
    });
    const force = env.QQ_FORCE_DOWNLOAD === '1';
    if (!force && prior.valid && prior.markerValid) {
      logger(`QQ 已就绪：版本 ${requestedVersion}（跳过下载）`);
      result = { status: 'ready', version: requestedVersion, architecture: arch, source: 'installed' };
      return result;
    }
    const legacy = await checkAppTree(installDir, {
      version: requestedVersion, arch, requireHook: false,
    });
    if (!manifest.latestOfficialRelease && !force && legacy.valid && legacy.version === requestedVersion &&
        (!prior.valid || !prior.markerValid)) {
      logger('QQ 检测到同版本旧卷，采用现有安装并补齐 hook/marker');
      const adoption = {
        schemaVersion: 1, package: 'linuxqq', version: requestedVersion, architecture: arch,
        sha256: null, manifestSha256: null, adopted: true, source: 'existing-volume', installedAt: isoNow(),
      };
      await installHookAndMarker(installDir, {
        hookPath, version: requestedVersion, arch, adopted: true, source: 'existing-volume',
      });
      const afterAdoption = await checkAppTree(installDir, { version: requestedVersion, arch, requireHook: true });
      if (afterAdoption.valid && afterAdoption.markerValid) {
        logger(`QQ 已就绪：版本 ${requestedVersion}（沿用旧卷）`);
        result = { status: 'adopted', version: requestedVersion, architecture: arch, source: 'existing-volume', marker: adoption };
        return result;
      }
      throw new BootstrapError(`旧卷迁移后自检失败：${afterAdoption.reason ?? 'marker 无效'}`);
    }
    const sourceList = getSources({ env, entry, version: requestedVersion, arch, cacheDirs });
    if (!sourceList.length) throw new BootstrapError('没有 QQ 离线缓存或可用下载源');
    await preflightSpace({ dataDir, installDir, entry, manifest, getFreeBytes: options.getFreeBytes });
    const packageInfo = await acquireDeb({
      sources: sourceList, entry, version: requestedVersion, arch, dataDir,
      inspectOptions, options: config, logger,
    });
    records.push(...packageInfo.records);
    await preflightSpace({
      dataDir, installDir, entry, manifest,
      installedSizeKB: packageInfo.verified.metadata.installedSizeKB,
      getFreeBytes: options.getFreeBytes,
    });
    logger(`QQ 解包到同卷暂存区：${(packageInfo.verified.metadata.installedSizeKB * 1024 / 1_000_000).toFixed(1)} MB`);
    const installedVersion = packageInfo.verified.metadata.version;
    const installed = await extractAndPublish(packageInfo.filename, installDir, {
      version: installedVersion, arch, entry, verified: packageInfo.verified, manifestSha256: releaseFingerprint,
      hookPath, runCommand, logger, source: packageInfo.url,
    });
    const after = await checkAppTree(installDir, {
      version: requestedVersion, arch, requireHook: true, manifestSha256: releaseFingerprint,
    });
    if (!after.valid || !after.markerValid) throw new BootstrapError(`QQ 发布后检查失败：${after.reason ?? '安装 marker 无效'}`);
    logger(`QQ 安装完成：版本 ${installedVersion}（${arch}）`);
    result = { status: 'installed', version: installedVersion, architecture: arch, source: packageInfo.source, installedAt: installed.installedAt };
    return result;
  } catch (error) {
    failure = error instanceof BootstrapError ? error : new BootstrapError(error.message, { cause: error });
    const current = manifest && entry
      ? await checkAppTree(path.resolve(env.QQ_INSTALL_DIR || '/opt/QQ'), {
        version: undefined, arch, requireHook: true,
      })
      : { valid: false };
    if (current.valid && current.arch === arch) {
      logger(`QQ 更新失败，保留现有可用 ${arch} 安装继续运行：${failure.message}`);
      result = { status: 'retained-previous', version: current.version, architecture: arch, error: failure.message };
    } else {
      logger(`ERROR QQ bootstrap 失败：${failure.message}`);
    }
  } finally {
    if (releaseLock) await releaseLock().catch((error) => logger(`ERROR QQ 安装锁释放失败：${error.message}`));
    const durationMs = Math.max(0, clock() - startMs);
    const outcome = result?.status ?? 'failed';
    try {
      const metrics = {
        at: isoNow(), event: 'qq-bootstrap', status: outcome,
        version: requestedVersion, architecture: arch, durationMs,
        error: failure?.message,
      };
      await appendFile(path.join(dataDir, 'metrics.jsonl'), `${JSON.stringify(metrics)}\n`, { mode: 0o600 });
    } catch (metricError) { logger(`ERROR QQ metrics 写入失败：${metricError.message}`); }
    if (failure) {
      try {
        const record = {
          at: isoNow(), version: requestedVersion, architecture: arch,
          error: failure.message, details: failure.details,
        };
        await atomicWrite(path.join(dataDir, 'qq-download-error.json'), `${JSON.stringify(record, null, 2)}\n`, 0o600);
      } catch (recordError) { logger(`ERROR QQ 错误记录写入失败：${recordError.message}`); }
    }
  }
  if (result) return result;
  throw failure ?? new BootstrapError('QQ bootstrap 未产生结果');
}

export async function main(argv = process.argv.slice(2), options = {}) {
  // A single accepted flag makes integration with shell entrypoints self-documenting.
  const unknown = argv.filter((arg) => arg !== '--if-needed');
  if (unknown.length) {
    (options.logger ?? defaultLogger)(`ERROR QQ bootstrap 未知参数：${unknown.join(' ')}`);
    return 2;
  }
  try {
    await bootstrapQQ(options);
    return 0;
  } catch (error) {
    (options.logger ?? defaultLogger)(`ERROR QQ bootstrap 失败：${error.message}`);
    return 1;
  }
}

function delay(ms) { return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms))); }

const invokedPath = process.argv[1] && path.resolve(process.argv[1]);
if (invokedPath === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; });
}
