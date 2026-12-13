import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { extractFaceRaster, rasterType } from '../webui/face-media.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6pNQAAAAASUVORK5CYII=', 'base64');
function archive({ name = '14/png/14.png', bytes = png, declaredSize = bytes.length, method = 8 } = {}) {
  const filename = Buffer.from(name), body = method === 8 ? deflateRawSync(bytes) : bytes;
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(method, 8); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(declaredSize, 22); local.writeUInt16LE(filename.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(method, 10); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(declaredSize, 24); central.writeUInt16LE(filename.length, 28);
  const directory = Buffer.concat([central, filename]);
  const offset = local.length + filename.length + body.length;
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([local, filename, body, directory, end]);
}
test('extract a QQ archive raster without writing an archive path', () => {
  for (const method of [0, 8]) {
    const image = extractFaceRaster(archive({ method }), '14');
    assert.equal(image.type, 'image/png'); assert.deepEqual(image.bytes, png);
  }
});
test('reject traversal, non-raster content, oversized expansion and truncated archives', () => {
  assert.throws(() => extractFaceRaster(archive({ name: '../14.png' }), '14'));
  assert.throws(() => extractFaceRaster(archive({ bytes: Buffer.from('<svg onload="alert(1)"/>') }), '14'));
  assert.throws(() => extractFaceRaster(archive({ declaredSize: 3 * 1024 * 1024 }), '14'));
  assert.throws(() => extractFaceRaster(archive().subarray(0, 70), '14'));
  assert.equal(rasterType(Buffer.from('<!doctype html>')), '');
});
