#!/usr/bin/env node
// Container native-component migration for NeroNet. No QQ/user data is removed.
// Required Notice: Copyright 2026 NeroNet 项目组
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const sameBytes = (file, expectedHash) => {
  try { return hash(fs.readFileSync(file)) === expectedHash; } catch { return false; }
};
const contained = (root, relative) => {
  if (!relative || path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) {
    throw new Error(`Invalid native artifact path: ${relative}`);
  }
  const resolved = path.resolve(root, relative);
  if (!resolved.startsWith(`${root}${path.sep}`)) throw new Error(`Artifact escapes native directory: ${relative}`);
  return resolved;
};

function ensureDirectory(root, relative = '') {
  const target = relative ? contained(root, relative) : root;
  const parts = target.split(path.sep).filter(Boolean);
  let current = path.parse(target).root;
  for (const part of parts) {
    current = path.join(current, part);
    try {
      const info = fs.lstatSync(current);
      if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`Unsafe native directory: ${current}`);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      fs.mkdirSync(current, { mode: 0o755 });
    }
  }
  return target;
}

function atomicCopy(source, destination) {
  const directory = path.dirname(destination);
  const temporary = path.join(directory, `.neronet-native-${process.pid}-${randomUUID()}`);
  try {
    fs.copyFileSync(source, temporary, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(temporary, fs.statSync(source).mode & 0o777);
    if (typeof process.getuid === 'function' && process.getuid() === 0) fs.chownSync(temporary, 0, 0);
    const handle = fs.openSync(temporary, 'r');
    try { fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
    fs.renameSync(temporary, destination);
    const directoryHandle = fs.openSync(directory, 'r');
    try { fs.fsyncSync(directoryHandle); } finally { fs.closeSync(directoryHandle); }
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

/** Refresh only release-owned files; preserve cache and user additions in the mounted native volume. */
export function synchronizeNative({ sourceDir, targetDir, version, log = console.log }) {
  const source = path.resolve(sourceDir);
  const target = path.resolve(targetDir);
  ensureDirectory(source);
  ensureDirectory(target);
  const manifestFile = path.join(source, 'native-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  if (!Array.isArray(manifest.artifacts) || manifest.artifacts.length === 0) throw new Error('Native manifest has no artifacts');
  const entries = manifest.artifacts.map((artifact) => {
    const file = contained(source, artifact.name);
    if (!/^[a-f0-9]{64}$/.test(artifact.sha256) || !Number.isSafeInteger(artifact.bytes) || artifact.bytes < 0) {
      throw new Error(`Invalid native manifest entry: ${artifact.name}`);
    }
    const sourceStat = fs.lstatSync(file);
    if (!sourceStat.isFile() || sourceStat.size !== artifact.bytes || !sameBytes(file, artifact.sha256)) {
      throw new Error(`Packaged native artifact checksum failed: ${artifact.name}`);
    }
    return { name: artifact.name, sha256: artifact.sha256, mode: sourceStat.mode & 0o777 };
  });
  for (const name of ['BUILD_SUMMARY.json', 'native-manifest.json']) {
    const file = contained(source, name);
    const sourceStat = fs.lstatSync(file);
    if (!sourceStat.isFile()) throw new Error(`Packaged native metadata is not a file: ${name}`);
    entries.push({ name, sha256: hash(fs.readFileSync(file)), mode: sourceStat.mode & 0o777 });
  }

  let copied = 0;
  // The manifest is published last. An interrupted initialization is retried before QQ can start.
  for (const entry of entries) {
    const destination = contained(target, entry.name);
    const parent = path.relative(target, path.dirname(destination));
    ensureDirectory(target, parent);
    let unsafeTarget = false;
    let sameMode = false;
    try {
      const existing = fs.lstatSync(destination);
      if (existing.isDirectory()) throw new Error(`Native artifact is a directory: ${entry.name}`);
      unsafeTarget = existing.isSymbolicLink();
      sameMode = (existing.mode & 0o777) === entry.mode;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (!unsafeTarget && sameMode && sameBytes(destination, entry.sha256)) continue;
    atomicCopy(contained(source, entry.name), destination);
    if (!sameBytes(destination, entry.sha256)) throw new Error(`Published native artifact checksum failed: ${entry.name}`);
    copied++;
  }
  const marker = { version, controlAbi: manifest.controlAbi, manifestSha256: hash(fs.readFileSync(manifestFile)) };
  // Upstream rejects extra JSON files in native; a .log marker is an allowed harmless file.
  const markerFile = path.join(target, '.neronet-release.log');
  const legacyMarker = path.join(target, '.neronet-release.json');
  try {
    const info = fs.lstatSync(legacyMarker);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Unrecognized legacy native marker');
    const value = JSON.parse(fs.readFileSync(legacyMarker, 'utf8'));
    if (!value || typeof value.version !== 'string' || !Number.isInteger(value.controlAbi) ||
        !/^[a-f0-9]{64}$/.test(value.manifestSha256 || '') ||
        Object.keys(value).sort().join(',') !== 'controlAbi,manifestSha256,version') {
      throw new Error('Unrecognized legacy native marker');
    }
    fs.renameSync(legacyMarker, markerFile);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const markerText = `${JSON.stringify(marker)}\n`;
  if (!sameBytes(markerFile, hash(markerText))) {
    const temporary = path.join(target, `.neronet-native-${process.pid}-${randomUUID()}`);
    fs.writeFileSync(temporary, markerText, { mode: 0o644, flag: 'wx' });
    fs.renameSync(temporary, markerFile);
  }
  log(`NeroNet native ${version} 校验完成（ABI ${manifest.controlAbi}，同步 ${copied} 个发行文件）`);
  return { ...marker, copied };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    synchronizeNative({
      sourceDir: process.env.NERONET_NATIVE_DIST || '/opt/neronet/native-dist',
      targetDir: process.env.NERONET_NATIVE_DIR || '/opt/neronet/NeroNet/native',
      version: process.env.NERONET_VERSION || 'unknown',
    });
  } catch (error) {
    console.error(`ERROR NeroNet native 初始化失败：${error.message}`);
    process.exitCode = 78;
  }
}
