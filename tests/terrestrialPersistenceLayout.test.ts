import assert from 'node:assert/strict';
import test from 'node:test';
import { TERRAIN_BYTES, TERRAIN_DIMENSIONS, TERRAIN_PLANE_BYTES, terrainPlanes, unpackTerrain } from '../src/rendering/terrestrialPersistenceLayout.ts';

test('binary terrain restores three exact, independent RGBA8 planes without copying', () => {
  const bytes = new ArrayBuffer(TERRAIN_BYTES);
  const source = new Uint8Array(bytes);
  assert.equal(TERRAIN_BYTES, 24 * 1024 * 1024);
  const bake = unpackTerrain(bytes);
  assert.deepEqual([bake.width, bake.height], [2048, 1024]);
  assert.equal(TERRAIN_PLANE_BYTES, TERRAIN_DIMENSIONS.width * TERRAIN_DIMENSIONS.height * 4);
  for (const [index, plane] of terrainPlanes(bake).entries()) {
    const offset = index * TERRAIN_PLANE_BYTES;
    source[offset] = index + 1;
    source[offset + TERRAIN_PLANE_BYTES - 1] = index + 4;
    assert.equal(plane.buffer, bytes);
    assert.equal(plane.byteOffset, offset);
    assert.equal(plane.byteLength, TERRAIN_PLANE_BYTES);
    assert.equal(plane[0], index + 1);
    assert.equal(plane.at(-1), index + 4);
  }
  assert.throws(() => unpackTerrain(new ArrayBuffer(TERRAIN_BYTES - 1)), RangeError);
});
