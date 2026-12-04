import * as THREE from 'three/webgpu';

export interface MergeGeometryPart {
  geom: THREE.BufferGeometry;
  color?: number | THREE.Color;
  position?: [number, number, number];
  rotation?: [number, number, number];
  scale?: [number, number, number];
  matrix?: THREE.Matrix4;
}

const _pos = new THREE.Vector3();
const _norm = new THREE.Vector3();
const _color = new THREE.Color();
const _mat = new THREE.Matrix4();
const _euler = new THREE.Euler();
const _quat = new THREE.Quaternion();
const _scaleVec = new THREE.Vector3();
const _transVec = new THREE.Vector3();
const _normalMat = new THREE.Matrix3();

function composePartMatrix(part: MergeGeometryPart, out: THREE.Matrix4): THREE.Matrix4 {
  if (part.matrix) {
    return out.copy(part.matrix);
  }
  const p = part.position;
  const r = part.rotation;
  const s = part.scale;
  _transVec.set(p ? p[0] : 0, p ? p[1] : 0, p ? p[2] : 0);
  if (r) {
    _euler.set(r[0], r[1], r[2], 'XYZ');
    _quat.setFromEuler(_euler);
  } else {
    _quat.identity();
  }
  _scaleVec.set(s ? s[0] : 1, s ? s[1] : 1, s ? s[2] : 1);
  return out.compose(_transVec, _quat, _scaleVec);
}

function getTriVertexCount(geom: THREE.BufferGeometry): number {
  const index = geom.getIndex();
  if (index) {
    return index.count - (index.count % 3);
  }
  const pos = geom.getAttribute('position');
  if (!pos) return 0;
  return pos.count - (pos.count % 3);
}

function resolveLinearColor(col: number | THREE.Color | undefined, out: THREE.Color): void {
  if (col === undefined) {
    out.setRGB(1, 1, 1);
  } else if (typeof col === 'number') {
    out.setHex(col);
  } else {
    out.copy(col);
  }
}

export function mergeGeometries(
  parts: readonly MergeGeometryPart[],
  options: { vertexColors?: boolean; disposeInputs?: boolean } = {}
): THREE.BufferGeometry {
  const includeColors = options.vertexColors ?? true;
  const disposeInputs = options.disposeInputs ?? false;

  let totalVerts = 0;
  for (let i = 0; i < parts.length; i++) {
    totalVerts += getTriVertexCount(parts[i].geom);
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const colors = includeColors ? new Float32Array(totalVerts * 3) : null;

  let vOut = 0;

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const g = part.geom;
    const posAttr = g.getAttribute('position');
    if (!posAttr) continue;

    const index = g.getIndex();
    const triVerts = index ? index.count - (index.count % 3) : posAttr.count - (posAttr.count % 3);
    if (triVerts <= 0) continue;

    const normAttr = g.getAttribute('normal');
    const uvAttr = g.getAttribute('uv');
    const srcColAttr = g.getAttribute('color');

    composePartMatrix(part, _mat);
    _normalMat.getNormalMatrix(_mat);
    const flipWinding = _mat.determinant() < 0;
    resolveLinearColor(part.color, _color);
    const baseR = _color.r;
    const baseG = _color.g;
    const baseB = _color.b;

    const writeVertex = (srcIdx: number, dstVert: number) => {
      _pos.set(posAttr.getX(srcIdx), posAttr.getY(srcIdx), posAttr.getZ(srcIdx)).applyMatrix4(_mat);
      const pBase = dstVert * 3;
      positions[pBase] = _pos.x;
      positions[pBase + 1] = _pos.y;
      positions[pBase + 2] = _pos.z;

      if (normAttr) {
        _norm.set(normAttr.getX(srcIdx), normAttr.getY(srcIdx), normAttr.getZ(srcIdx)).applyMatrix3(_normalMat);
        const lenSq = _norm.lengthSq();
        if (lenSq > 1e-10) {
          _norm.multiplyScalar(1 / Math.sqrt(lenSq));
        } else {
          _norm.set(0, 0, 1);
        }
      } else {
        _norm.set(0, 0, 1);
      }
      normals[pBase] = _norm.x;
      normals[pBase + 1] = _norm.y;
      normals[pBase + 2] = _norm.z;

      const uvBase = dstVert * 2;
      if (uvAttr) {
        uvs[uvBase] = uvAttr.getX(srcIdx);
        uvs[uvBase + 1] = uvAttr.getY(srcIdx);
      } else {
        uvs[uvBase] = 0;
        uvs[uvBase + 1] = 0;
      }

      if (colors) {
        if (srcColAttr) {
          colors[pBase] = srcColAttr.getX(srcIdx) * baseR;
          colors[pBase + 1] = srcColAttr.getY(srcIdx) * baseG;
          colors[pBase + 2] = srcColAttr.getZ(srcIdx) * baseB;
        } else {
          colors[pBase] = baseR;
          colors[pBase + 1] = baseG;
          colors[pBase + 2] = baseB;
        }
      }
    };

    for (let t = 0; t < triVerts; t += 3) {
      const i0 = index ? index.getX(t) : t;
      const i1 = index ? index.getX(t + 1) : t + 1;
      const i2 = index ? index.getX(t + 2) : t + 2;
      if (flipWinding) {
        writeVertex(i0, vOut);
        writeVertex(i2, vOut + 1);
        writeVertex(i1, vOut + 2);
      } else {
        writeVertex(i0, vOut);
        writeVertex(i1, vOut + 1);
        writeVertex(i2, vOut + 2);
      }
      vOut += 3;
    }
  }

  if (disposeInputs) {
    const seen = new Set<THREE.BufferGeometry>();
    for (let i = 0; i < parts.length; i++) {
      const g = parts[i].geom;
      if (!seen.has(g)) {
        seen.add(g);
        g.dispose();
      }
    }
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  if (colors) {
    out.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}
