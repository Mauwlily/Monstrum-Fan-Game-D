import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three/webgpu';
import { mergeGeometries } from './threeGeometryMerge';

test('mergeGeometries merges indexed and non-indexed boxes with accurate vertex count and bounds', () => {
  const b1 = new THREE.BoxGeometry(10, 6, 4);
  const b2 = new THREE.CylinderGeometry(2, 2, 8, 8);
  const expectedVerts = b1.getIndex()!.count + b2.getIndex()!.count;

  const merged = mergeGeometries(
    [
      { geom: b1, color: 0xff0000, position: [12, -4, 3] },
      { geom: b2, color: 0x00ff00, position: [-8, 6, 0], rotation: [Math.PI * 0.5, 0, 0] },
    ],
    { vertexColors: true, disposeInputs: true }
  );

  const pos = merged.getAttribute('position');
  const norm = merged.getAttribute('normal');
  const uv = merged.getAttribute('uv');
  const col = merged.getAttribute('color');

  assert.equal(merged.getIndex(), null);
  assert.equal(pos.count, expectedVerts);
  assert.equal(norm.count, expectedVerts);
  assert.equal(uv.count, expectedVerts);
  assert.equal(col.count, expectedVerts);
  assert.ok(merged.boundingBox);
  assert.ok(merged.boundingSphere);
  assert.ok(merged.boundingBox!.max.x >= 16.9);
  assert.ok(merged.boundingBox!.min.x <= -9.9);

  // Verify every normal stays unit length after transform
  for (let i = 0; i < norm.count; i++) {
    const len = Math.hypot(norm.getX(i), norm.getY(i), norm.getZ(i));
    assert.ok(Math.abs(len - 1) < 1e-4, `Expected unit normal, got ${len}`);
  }

  // First part vertices should carry pure linear red (1, 0, 0)
  const b1Count = b1.getIndex()!.count;
  assert.equal(col.getX(0), 1);
  assert.equal(col.getY(0), 0);
  assert.equal(col.getZ(0), 0);
  // Second part vertices should carry pure linear green (0, 1, 0)
  assert.equal(col.getX(b1Count), 0);
  assert.equal(col.getY(b1Count), 1);
  assert.equal(col.getZ(b1Count), 0);

  merged.dispose();
});

test('mergeGeometries flips triangle winding under negative scale to keep outward normals', () => {
  const plane = new THREE.PlaneGeometry(4, 4);
  const merged = mergeGeometries(
    [{ geom: plane, scale: [-1, 1, 1] }],
    { vertexColors: false, disposeInputs: true }
  );
  const pos = merged.getAttribute('position');
  const v0 = new THREE.Vector3().fromBufferAttribute(pos, 0);
  const v1 = new THREE.Vector3().fromBufferAttribute(pos, 1);
  const v2 = new THREE.Vector3().fromBufferAttribute(pos, 2);
  const faceCross = v1.clone().sub(v0).cross(v2.clone().sub(v0));
  // With scale [-1,1,1] and flipped winding, cross product still points +Z like normal
  assert.ok(faceCross.z > 0, `Expected outward winding (+Z), got z=${faceCross.z}`);
  merged.dispose();
});

test('mergeGeometries multiplies existing vertex color attribute cleanly', () => {
  const g = new THREE.BoxGeometry(2, 2, 2);
  const count = g.getAttribute('position').count;
  const srcColors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    srcColors[i * 3] = 0.5;
    srcColors[i * 3 + 1] = 0.25;
    srcColors[i * 3 + 2] = 0.5;
  }
  g.setAttribute('color', new THREE.BufferAttribute(srcColors, 3));

  const tint = new THREE.Color(0.5, 1.0, 0.2);
  const merged = mergeGeometries([{ geom: g, color: tint }], {
    vertexColors: true,
    disposeInputs: true,
  });
  const col = merged.getAttribute('color');
  assert.ok(Math.abs(col.getX(0) - 0.25) < 1e-5);
  assert.ok(Math.abs(col.getY(0) - 0.25) < 1e-5);
  assert.ok(Math.abs(col.getZ(0) - 0.1) < 1e-5);
  merged.dispose();
});
