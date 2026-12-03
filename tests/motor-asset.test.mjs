import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { COMPONENTS, GEOMETRY_SI } from '../src/geometry.js';
import { BEARING_ASSET_NODES } from '../src/motor-asset.js';

test('the Blender GLB contains the named SI component meshes and requires no external resources', async () => {
  const bytes = await readFile(new URL('../public/models/motor-bench.glb', import.meta.url));
  assert.equal(bytes.subarray(0, 4).toString('ascii'), 'glTF');
  assert.equal(bytes.readUInt32LE(4), 2);
  assert.equal(bytes.readUInt32LE(8), bytes.length);
  const gltf = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)));
  assert.ok(bytes.length < 3 * 1024 * 1024);
  assert.equal(gltf.buffers.length, 1);
  assert.equal(gltf.buffers[0].uri, undefined);
  assert.ok(gltf.images?.every(image => !image.uri) ?? true);
  const nodes = new Map(gltf.nodes.map(node => [node.name, node]));
  const parts = COMPONENTS.filter(({ id }) => !id.startsWith('bearing-')).map(({ id }) => id);
  for (const id of [...parts, ...BEARING_ASSET_NODES]) {
    assert.ok(nodes.has(id), id);
    assert.ok(gltf.meshes[nodes.get(`${id}--surface`).mesh].primitives.length, id);
  }
  for (const id of ['housing', 'endbell-front', 'endbell-rear', 'magnet-n', 'magnet-s', 'load-housing', 'brush-holder-positive', 'brush-holder-negative']) {
    const cover = gltf.nodes.findIndex(node => node.name === `${id}--cover`);
    assert.ok(nodes.get(id).children.includes(cover), id);
  }
  const shaft = gltf.meshes[nodes.get('shaft--surface').mesh].primitives;
  const minX = Math.min(...shaft.map(({ attributes }) => gltf.accessors[attributes.POSITION].min[0]));
  const maxX = Math.max(...shaft.map(({ attributes }) => gltf.accessors[attributes.POSITION].max[0]));
  assert.ok(Math.abs(minX - GEOMETRY_SI.shaftX[0]) < 1e-8);
  assert.ok(Math.abs(maxX - GEOMETRY_SI.shaftX[1]) < 1e-8);
});
