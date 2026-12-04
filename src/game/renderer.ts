import * as THREE from 'three/webgpu';
import type { ProbeReading } from '../components/DebugPanel';
import { MonstrumGameEngine } from './engine';
import {
  ColorGradePreset,
  DEFAULT_CAMERA_FOV_DEG,
  DEFAULT_CAMERA_PITCH_DEG,
  DEFAULT_CAMERA_YAW_DEG,
  detectHdrCapabilities,
  getDefaultGraphicsSettings,
  GraphicsSettings,
  HdrCapabilities,
  isHdrOutputActive,
  ToneMappingMode,
} from './graphicsSettings';
import { getRoomLightFlicker } from './lighting';
import { isTileWalkable } from './mapGen';
import {
  BakedShipAssets,
  bakeShipDeckChunks,
  createDynamicSpriteLibrary,
  DynamicSpriteLibrary,
  SpriteEntry,
} from './threeAssets';
import {
  collectShipLights,
  isMapTileExterior,
  OcclusionGridBuffer,
  ShipLightPacker,
} from './threeLightingField';
import {
  BloomBlurMaterialBundle,
  BloomExtractMaterialBundle,
  createBloomBlurMaterial,
  createBloomExtractMaterial,
  createOceanMaterial,
  createScreenBlitMaterial,
  createShadedCharacterMaterial,
  createShipLightingUniforms,
  createShipSkyDomeMaterial,
  createShipWorldMaterial,
  createSrgbReadbackBlitMaterial,
  createStairPortalMaterial,
  createThinRingBatchMaterial,
  createVignetteAndDangerMaterial,
  createWorldSpriteBatchMaterial,
  OceanMaterialBundle,
  ScreenBlitMaterialBundle,
  ShadedCharacterMaterialBundle,
  ShipLightingUniforms,
  ShipWorldMaterialBundle,
  StairPortalMaterialBundle,
  VignetteDangerMaterialBundle,
} from './threeTsl';
import { Grid3DOcclusionHit, traceGrid3DOcclusion } from './raycastGrid3d';
import { createFirstPersonCull2D, createTopDownCull2D, isSphereInViewCull2D, ViewCull2D } from './threeCull';
import { ShipStructure3D } from './threeStructure';
import { ShipCharacters3D } from './threeCharacters';
import { ShipObjects3D } from './threeObjects';
import { ShipEscapes3D } from './threeEscapes';
import {
  DebugRenderMode,
  getDeckLabel,
  getViewportResolutionScale,
  RaycastDebugInfo,
  RaycastInteractTarget,
  RaycastTargetKind,
  RoomLightSwitch,
  RoomName,
  ShipDeck,
  ShipMap,
  WALL_HEIGHT_RATIO,
} from './types';
import {
  computeVisibilityPolygon,
  getLocalOccluders,
  getSensesProfile,
  hasLineOfSight,
  hasLineOfSightToEntity,
  VisibilityVertex,
} from './visibility';

const CAMERA_FOV_DEG = DEFAULT_CAMERA_FOV_DEG;

interface SpriteSlot {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.Material>;
  basicMat: THREE.MeshBasicMaterial | null;
  worldBundles: Map<THREE.Texture, ShipWorldMaterialBundle> | null;
}

class SpritePool {
  private slots: SpriteSlot[] = [];
  private cursor = 0;

  constructor(
    private scene: THREE.Object3D,
    private unitQuad: THREE.PlaneGeometry,
    private defaultRenderOrder: number,
    initialCapacity = 16,
    private depthTest = false,
    private zLayering = false,
    private shipUniforms: ShipLightingUniforms | null = null
  ) {
    for (let i = 0; i < initialCapacity; i++) {
      this.allocateSlot();
    }
  }

  private allocateSlot(): SpriteSlot {
    if (this.shipUniforms) {
      const dummyMat = new THREE.MeshBasicMaterial({
        visible: false,
        transparent: true,
        depthWrite: false,
        depthTest: this.depthTest,
      });
      const mesh = new THREE.Mesh<THREE.PlaneGeometry, THREE.Material>(this.unitQuad, dummyMat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = this.defaultRenderOrder;
      this.scene.add(mesh);
      const slot: SpriteSlot = {
        mesh,
        basicMat: dummyMat,
        worldBundles: new Map(),
      };
      this.slots.push(slot);
      return slot;
    }

    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 1,
      depthWrite: false,
      depthTest: this.depthTest,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh<THREE.PlaneGeometry, THREE.Material>(this.unitQuad, mat);
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.renderOrder = this.defaultRenderOrder;
    this.scene.add(mesh);
    const slot: SpriteSlot = { mesh, basicMat: mat, worldBundles: null };
    this.slots.push(slot);
    return slot;
  }

  public beginFrame(): void {
    this.cursor = 0;
  }

  public place(
    entry: SpriteEntry,
    wx: number,
    wy: number,
    options?: {
      rot2d?: number;
      scaleX?: number;
      scaleY?: number;
      tint?: number;
      opacity?: number;
      renderOrder?: number;
      z?: number;
      billboardQuaternion?: THREE.Quaternion;
    }
  ): void {
    if (this.cursor >= this.slots.length) {
      this.allocateSlot();
    }
    const slot = this.slots[this.cursor++];
    const sx = (options?.scaleX ?? 1) * entry.w;
    const sy = (options?.scaleY ?? 1) * entry.h;
    const ro = options?.renderOrder ?? this.defaultRenderOrder;
    const tint = options?.tint ?? 0xffffff;
    const opacity = options?.opacity ?? 1;

    if (this.shipUniforms && slot.worldBundles) {
      let bundle = slot.worldBundles.get(entry.texture);
      if (!bundle) {
        bundle = createShipWorldMaterial(this.shipUniforms, {
          map: entry.texture,
          unlit: true,
          emissiveColor: tint,
          emissiveStrength: 0.72,
          transparent: true,
          opacity,
          depthWrite: false,
          depthTest: this.depthTest,
          side: THREE.DoubleSide,
        });
        slot.worldBundles.set(entry.texture, bundle);
      }
      bundle.uTint.value.setHex(tint);
      bundle.uEmissive.value.setHex(tint);
      bundle.uEmissiveStrength.value = 0.72;
      bundle.uOpacity.value = opacity;
      if (slot.mesh.material !== bundle.material) {
        slot.mesh.material = bundle.material;
      }
    } else if (slot.basicMat) {
      if (slot.basicMat.map !== entry.texture) {
        slot.basicMat.map = entry.texture;
        slot.basicMat.needsUpdate = true;
      }
      slot.basicMat.color.setHex(tint);
      slot.basicMat.opacity = opacity;
    }

    const zPos =
      options?.z !== undefined ? options.z : this.zLayering ? 0.14 + ro * 0.08 : 0;
    slot.mesh.position.set(wx, -wy, zPos);
    if (options?.billboardQuaternion) {
      slot.mesh.quaternion.copy(options.billboardQuaternion);
    } else {
      slot.mesh.rotation.set(0, 0, -(options?.rot2d ?? 0));
    }
    slot.mesh.scale.set(sx, sy, 1);
    slot.mesh.renderOrder = ro;
    slot.mesh.visible = true;
  }

  public endFrame(): void {
    for (let i = this.cursor; i < this.slots.length; i++) {
      this.slots[i].mesh.visible = false;
    }
  }

  public dispose(): void {
    for (const s of this.slots) {
      this.scene.remove(s.mesh);
      s.basicMat?.dispose();
      if (s.worldBundles) {
        for (const b of s.worldBundles.values()) {
          b.material.dispose();
        }
        s.worldBundles.clear();
      }
    }
    this.slots = [];
  }
}

class DynamicLineBatch {
  private geom: THREE.BufferGeometry;
  private mat: THREE.LineBasicMaterial;
  private lines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private posAttr: THREE.BufferAttribute;
  private posArr: Float32Array;
  private vertexCursor = 0;
  private maxVerts: number;

  constructor(
    private parent: THREE.Object3D,
    colorHex: number,
    opacity: number,
    renderOrder: number,
    initialSegments = 256,
    depthTest = false,
    private defaultZ = 0
  ) {
    this.maxVerts = initialSegments * 2;
    this.posArr = new Float32Array(this.maxVerts * 3);
    this.posAttr = new THREE.BufferAttribute(this.posArr, 3).setUsage(THREE.DynamicDrawUsage);

    this.geom = new THREE.BufferGeometry();
    this.geom.setAttribute('position', this.posAttr);
    this.geom.setDrawRange(0, 0);

    this.mat = new THREE.LineBasicMaterial({
      color: colorHex,
      transparent: opacity < 1,
      opacity,
      depthWrite: false,
      depthTest,
    });

    this.lines = new THREE.LineSegments(this.geom, this.mat);
    this.lines.visible = false;
    this.lines.frustumCulled = false;
    this.lines.renderOrder = renderOrder;
    parent.add(this.lines);
  }

  public beginFrame(): void {
    this.vertexCursor = 0;
  }

  private ensureCapacity(addVerts: number): void {
    if (this.vertexCursor + addVerts <= this.maxVerts) return;
    const nextMax = Math.max(this.maxVerts * 2, this.vertexCursor + addVerts + 256);
    const nextPos = new Float32Array(nextMax * 3);
    if (this.vertexCursor > 0) {
      nextPos.set(this.posArr.subarray(0, this.vertexCursor * 3));
    }
    this.posArr = nextPos;
    this.posAttr = new THREE.BufferAttribute(nextPos, 3).setUsage(THREE.DynamicDrawUsage);
    this.geom.setAttribute('position', this.posAttr);
    this.maxVerts = nextMax;
  }

  public addSegment(x1: number, y1: number, x2: number, y2: number, z = this.defaultZ): void {
    this.ensureCapacity(2);
    const i3 = this.vertexCursor * 3;
    this.posArr[i3] = x1;
    this.posArr[i3 + 1] = -y1;
    this.posArr[i3 + 2] = z;
    this.posArr[i3 + 3] = x2;
    this.posArr[i3 + 4] = -y2;
    this.posArr[i3 + 5] = z;
    this.vertexCursor += 2;
  }

  public addDashedSegment(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    dashLen = 5,
    gapLen = 4
  ): void {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 0.5) return;
    const ux = dx / len;
    const uy = dy / len;
    const step = dashLen + gapLen;
    for (let d = 0; d < len; d += step) {
      const dEnd = Math.min(len, d + dashLen);
      this.addSegment(x1 + ux * d, y1 + uy * d, x1 + ux * dEnd, y1 + uy * dEnd);
    }
  }

  public addPolyLoop(pts: Array<{ x: number; y: number }>): void {
    if (pts.length < 2) return;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      this.addSegment(a.x, a.y, b.x, b.y);
    }
  }

  public addRect(x: number, y: number, w: number, h: number): void {
    this.addSegment(x, y, x + w, y);
    this.addSegment(x + w, y, x + w, y + h);
    this.addSegment(x + w, y + h, x, y + h);
    this.addSegment(x, y + h, x, y);
  }

  public endFrame(): void {
    if (this.vertexCursor === 0) {
      this.geom.setDrawRange(0, 0);
      this.lines.visible = false;
      return;
    }
    this.posAttr.needsUpdate = true;
    this.geom.setDrawRange(0, this.vertexCursor);
    this.lines.visible = true;
  }

  public dispose(): void {
    this.parent.remove(this.lines);
    this.geom.dispose();
    this.mat.dispose();
  }
}

class ThinRingBatch {
  private geom: THREE.BufferGeometry;
  private mat: THREE.MeshBasicNodeMaterial;
  private mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicNodeMaterial>;
  private posAttr: THREE.BufferAttribute;
  private offsetAttr: THREE.BufferAttribute;
  private paramsAttr: THREE.BufferAttribute;
  private colorAttr: THREE.BufferAttribute;
  private posArr: Float32Array;
  private offsetArr: Float32Array;
  private paramsArr: Float32Array;
  private colorArr: Float32Array;
  private vertexCursor = 0;
  private maxVerts: number;

  constructor(
    private parent: THREE.Object3D,
    renderOrder: number,
    initialQuads = 64
  ) {
    this.maxVerts = initialQuads * 6;
    this.posArr = new Float32Array(this.maxVerts * 3);
    this.offsetArr = new Float32Array(this.maxVerts * 2);
    this.paramsArr = new Float32Array(this.maxVerts * 3);
    this.colorArr = new Float32Array(this.maxVerts * 4);

    this.posAttr = new THREE.BufferAttribute(this.posArr, 3).setUsage(THREE.DynamicDrawUsage);
    this.offsetAttr = new THREE.BufferAttribute(this.offsetArr, 2).setUsage(THREE.DynamicDrawUsage);
    this.paramsAttr = new THREE.BufferAttribute(this.paramsArr, 3).setUsage(THREE.DynamicDrawUsage);
    this.colorAttr = new THREE.BufferAttribute(this.colorArr, 4).setUsage(THREE.DynamicDrawUsage);

    this.geom = new THREE.BufferGeometry();
    this.geom.setAttribute('position', this.posAttr);
    this.geom.setAttribute('aRingOffset', this.offsetAttr);
    this.geom.setAttribute('aRingParams', this.paramsAttr);
    this.geom.setAttribute('aRingColor', this.colorAttr);
    this.geom.setDrawRange(0, 0);

    this.mat = createThinRingBatchMaterial();
    this.mesh = new THREE.Mesh(this.geom, this.mat);
    this.mesh.visible = false;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    parent.add(this.mesh);
  }

  public beginFrame(): void {
    this.vertexCursor = 0;
  }

  private ensureCapacity(addVerts: number): void {
    if (this.vertexCursor + addVerts <= this.maxVerts) return;
    const nextMax = Math.max(this.maxVerts * 2, this.vertexCursor + addVerts + 96);
    const nextPos = new Float32Array(nextMax * 3);
    const nextOffset = new Float32Array(nextMax * 2);
    const nextParams = new Float32Array(nextMax * 3);
    const nextColor = new Float32Array(nextMax * 4);

    if (this.vertexCursor > 0) {
      nextPos.set(this.posArr.subarray(0, this.vertexCursor * 3));
      nextOffset.set(this.offsetArr.subarray(0, this.vertexCursor * 2));
      nextParams.set(this.paramsArr.subarray(0, this.vertexCursor * 3));
      nextColor.set(this.colorArr.subarray(0, this.vertexCursor * 4));
    }

    this.posArr = nextPos;
    this.offsetArr = nextOffset;
    this.paramsArr = nextParams;
    this.colorArr = nextColor;

    this.posAttr = new THREE.BufferAttribute(nextPos, 3).setUsage(THREE.DynamicDrawUsage);
    this.offsetAttr = new THREE.BufferAttribute(nextOffset, 2).setUsage(THREE.DynamicDrawUsage);
    this.paramsAttr = new THREE.BufferAttribute(nextParams, 3).setUsage(THREE.DynamicDrawUsage);
    this.colorAttr = new THREE.BufferAttribute(nextColor, 4).setUsage(THREE.DynamicDrawUsage);

    this.geom.setAttribute('position', this.posAttr);
    this.geom.setAttribute('aRingOffset', this.offsetAttr);
    this.geom.setAttribute('aRingParams', this.paramsAttr);
    this.geom.setAttribute('aRingColor', this.colorAttr);
    this.maxVerts = nextMax;
  }

  public addRing(
    wx: number,
    wy: number,
    radius: number,
    halfThickness: number,
    feather: number,
    color: THREE.Color,
    alpha: number
  ): void {
    if (radius <= 0.5 || alpha <= 0.002) return;
    this.ensureCapacity(6);

    const half = radius + halfThickness + feather + 2;
    const cx = wx;
    const cy = -wy;
    const cr = color.r;
    const cg = color.g;
    const cb = color.b;

    const corners: Array<[number, number]> = [
      [-half, -half],
      [half, -half],
      [half, half],
      [-half, -half],
      [half, half],
      [-half, half],
    ];

    let i2 = this.vertexCursor * 2;
    let i3 = this.vertexCursor * 3;
    let i4 = this.vertexCursor * 4;

    for (let k = 0; k < 6; k++) {
      const [ox, oy] = corners[k];
      this.posArr[i3] = cx + ox;
      this.posArr[i3 + 1] = cy + oy;
      this.posArr[i3 + 2] = 0;

      this.offsetArr[i2] = ox;
      this.offsetArr[i2 + 1] = oy;

      this.paramsArr[i3] = radius;
      this.paramsArr[i3 + 1] = halfThickness;
      this.paramsArr[i3 + 2] = feather;

      this.colorArr[i4] = cr;
      this.colorArr[i4 + 1] = cg;
      this.colorArr[i4 + 2] = cb;
      this.colorArr[i4 + 3] = alpha;

      i2 += 2;
      i3 += 3;
      i4 += 4;
    }

    this.vertexCursor += 6;
  }

  public endFrame(): void {
    const count = this.vertexCursor;
    if (count === 0) {
      this.geom.setDrawRange(0, 0);
      this.mesh.visible = false;
      return;
    }
    this.posAttr.clearUpdateRanges();
    this.posAttr.addUpdateRange(0, count * 3);
    this.posAttr.needsUpdate = true;

    this.offsetAttr.clearUpdateRanges();
    this.offsetAttr.addUpdateRange(0, count * 2);
    this.offsetAttr.needsUpdate = true;

    this.paramsAttr.clearUpdateRanges();
    this.paramsAttr.addUpdateRange(0, count * 3);
    this.paramsAttr.needsUpdate = true;

    this.colorAttr.clearUpdateRanges();
    this.colorAttr.addUpdateRange(0, count * 4);
    this.colorAttr.needsUpdate = true;

    this.geom.setDrawRange(0, count);
    this.mesh.visible = true;
  }

  public dispose(): void {
    this.parent.remove(this.mesh);
    this.geom.dispose();
    this.mat.dispose();
  }
}

class WorldSpriteBatch {
  private geom: THREE.BufferGeometry;
  private mat: THREE.MeshBasicNodeMaterial;
  private mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicNodeMaterial>;
  private posAttr: THREE.BufferAttribute;
  private uvAttr: THREE.BufferAttribute;
  private colorAttr: THREE.BufferAttribute;
  private posArr: Float32Array;
  private uvArr: Float32Array;
  private colorArr: Float32Array;
  private vertexCursor = 0;
  private maxVerts: number;
  private tmpColor = new THREE.Color();
  private tmpRight = new THREE.Vector3();
  private tmpUp = new THREE.Vector3();

  constructor(
    private parent: THREE.Object3D,
    shipUniforms: ShipLightingUniforms,
    softDiscTex: THREE.Texture,
    renderOrder = 13,
    initialQuads = 128
  ) {
    this.maxVerts = initialQuads * 6;
    this.posArr = new Float32Array(this.maxVerts * 3);
    this.uvArr = new Float32Array(this.maxVerts * 2);
    this.colorArr = new Float32Array(this.maxVerts * 4);

    this.posAttr = new THREE.BufferAttribute(this.posArr, 3).setUsage(THREE.DynamicDrawUsage);
    this.uvAttr = new THREE.BufferAttribute(this.uvArr, 2).setUsage(THREE.DynamicDrawUsage);
    this.colorAttr = new THREE.BufferAttribute(this.colorArr, 4).setUsage(THREE.DynamicDrawUsage);

    this.geom = new THREE.BufferGeometry();
    this.geom.setAttribute('position', this.posAttr);
    this.geom.setAttribute('uv', this.uvAttr);
    this.geom.setAttribute('aSpriteColor', this.colorAttr);
    this.geom.setDrawRange(0, 0);

    this.mat = createWorldSpriteBatchMaterial(shipUniforms, softDiscTex);
    this.mesh = new THREE.Mesh(this.geom, this.mat);
    this.mesh.visible = false;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    parent.add(this.mesh);
  }

  public beginFrame(): void {
    this.vertexCursor = 0;
  }

  private ensureCapacity(addVerts: number): void {
    if (this.vertexCursor + addVerts <= this.maxVerts) return;
    const nextMax = Math.max(this.maxVerts * 2, this.vertexCursor + addVerts + 128);
    const nextPos = new Float32Array(nextMax * 3);
    const nextUv = new Float32Array(nextMax * 2);
    const nextColor = new Float32Array(nextMax * 4);

    if (this.vertexCursor > 0) {
      nextPos.set(this.posArr.subarray(0, this.vertexCursor * 3));
      nextUv.set(this.uvArr.subarray(0, this.vertexCursor * 2));
      nextColor.set(this.colorArr.subarray(0, this.vertexCursor * 4));
    }

    this.posArr = nextPos;
    this.uvArr = nextUv;
    this.colorArr = nextColor;

    this.posAttr = new THREE.BufferAttribute(nextPos, 3).setUsage(THREE.DynamicDrawUsage);
    this.uvAttr = new THREE.BufferAttribute(nextUv, 2).setUsage(THREE.DynamicDrawUsage);
    this.colorAttr = new THREE.BufferAttribute(nextColor, 4).setUsage(THREE.DynamicDrawUsage);

    this.geom.setAttribute('position', this.posAttr);
    this.geom.setAttribute('uv', this.uvAttr);
    this.geom.setAttribute('aSpriteColor', this.colorAttr);
    this.maxVerts = nextMax;
  }

  public place(
    entry: SpriteEntry,
    wx: number,
    wy: number,
    options?: {
      rot2d?: number;
      scaleX?: number;
      scaleY?: number;
      tint?: number;
      opacity?: number;
      renderOrder?: number;
      z?: number;
      billboardQuaternion?: THREE.Quaternion;
    }
  ): void {
    const opacity = options?.opacity ?? 1;
    if (opacity <= 0.002) return;
    this.ensureCapacity(6);

    const sx = (options?.scaleX ?? 1) * entry.w;
    const sy = (options?.scaleY ?? 1) * entry.h;
    const hx = sx * 0.5;
    const hy = sy * 0.5;
    const ro = options?.renderOrder ?? 8;
    const zPos = options?.z !== undefined ? options.z : 0.14 + ro * 0.08;

    this.tmpColor.setHex(options?.tint ?? 0xffffff);
    const cr = this.tmpColor.r;
    const cg = this.tmpColor.g;
    const cb = this.tmpColor.b;

    if (options?.billboardQuaternion) {
      this.tmpRight.set(1, 0, 0).applyQuaternion(options.billboardQuaternion).multiplyScalar(hx);
      this.tmpUp.set(0, 1, 0).applyQuaternion(options.billboardQuaternion).multiplyScalar(hy);
    } else if (options?.rot2d) {
      const a = -options.rot2d;
      const c = Math.cos(a);
      const s = Math.sin(a);
      this.tmpRight.set(c * hx, s * hx, 0);
      this.tmpUp.set(-s * hy, c * hy, 0);
    } else {
      this.tmpRight.set(hx, 0, 0);
      this.tmpUp.set(0, hy, 0);
    }

    const cx = wx;
    const cy = -wy;
    const cz = zPos;
    const rx = this.tmpRight.x;
    const ry = this.tmpRight.y;
    const rz = this.tmpRight.z;
    const ux = this.tmpUp.x;
    const uy = this.tmpUp.y;
    const uz = this.tmpUp.z;

    const p0x = cx - rx - ux;
    const p0y = cy - ry - uy;
    const p0z = cz - rz - uz;
    const p1x = cx + rx - ux;
    const p1y = cy + ry - uy;
    const p1z = cz + rz - uz;
    const p2x = cx + rx + ux;
    const p2y = cy + ry + uy;
    const p2z = cz + rz + uz;
    const p3x = cx - rx + ux;
    const p3y = cy - ry + uy;
    const p3z = cz - rz + uz;

    let i2 = this.vertexCursor * 2;
    let i3 = this.vertexCursor * 3;
    let i4 = this.vertexCursor * 4;

    // Tri 1: p0, p1, p2
    this.posArr[i3] = p0x; this.posArr[i3 + 1] = p0y; this.posArr[i3 + 2] = p0z;
    this.posArr[i3 + 3] = p1x; this.posArr[i3 + 4] = p1y; this.posArr[i3 + 5] = p1z;
    this.posArr[i3 + 6] = p2x; this.posArr[i3 + 7] = p2y; this.posArr[i3 + 8] = p2z;
    // Tri 2: p0, p2, p3
    this.posArr[i3 + 9] = p0x; this.posArr[i3 + 10] = p0y; this.posArr[i3 + 11] = p0z;
    this.posArr[i3 + 12] = p2x; this.posArr[i3 + 13] = p2y; this.posArr[i3 + 14] = p2z;
    this.posArr[i3 + 15] = p3x; this.posArr[i3 + 16] = p3y; this.posArr[i3 + 17] = p3z;

    this.uvArr[i2] = 0; this.uvArr[i2 + 1] = 0;
    this.uvArr[i2 + 2] = 1; this.uvArr[i2 + 3] = 0;
    this.uvArr[i2 + 4] = 1; this.uvArr[i2 + 5] = 1;
    this.uvArr[i2 + 6] = 0; this.uvArr[i2 + 7] = 0;
    this.uvArr[i2 + 8] = 1; this.uvArr[i2 + 9] = 1;
    this.uvArr[i2 + 10] = 0; this.uvArr[i2 + 11] = 1;

    for (let k = 0; k < 6; k++) {
      this.colorArr[i4] = cr;
      this.colorArr[i4 + 1] = cg;
      this.colorArr[i4 + 2] = cb;
      this.colorArr[i4 + 3] = opacity;
      i4 += 4;
    }

    this.vertexCursor += 6;
  }

  public endFrame(): void {
    const count = this.vertexCursor;
    if (count === 0) {
      this.geom.setDrawRange(0, 0);
      this.mesh.visible = false;
      return;
    }
    this.posAttr.clearUpdateRanges();
    this.posAttr.addUpdateRange(0, count * 3);
    this.posAttr.needsUpdate = true;

    this.uvAttr.clearUpdateRanges();
    this.uvAttr.addUpdateRange(0, count * 2);
    this.uvAttr.needsUpdate = true;

    this.colorAttr.clearUpdateRanges();
    this.colorAttr.addUpdateRange(0, count * 4);
    this.colorAttr.needsUpdate = true;

    this.geom.setDrawRange(0, count);
    this.mesh.visible = true;
  }

  public dispose(): void {
    this.parent.remove(this.mesh);
    this.geom.dispose();
    this.mat.dispose();
  }
}

export class GameRenderer {
  private renderer: THREE.WebGPURenderer | null = null;
  private initialized = false;
  private disposed = false;
  private initPromise: Promise<void> | null = null;
  private anisotropy = 1;
  private isWebGPU = false;
  private isSoftwareGl = false;

  // Core GPU TSL Lighting & Occlusion State
  private shipUniforms: ShipLightingUniforms = createShipLightingUniforms();
  private occGrid: OcclusionGridBuffer | null = null;
  private lightPacker: ShipLightPacker | null = null;

  private sprites: DynamicSpriteLibrary | null = null;
  private bakedShip: BakedShipAssets | null = null;
  private bakedMapRef: ShipMap | null = null;
  private prewarmedMapRef: ShipMap | null = null;
  private upStairTileSet = new Set<number>();
  private structure3d: ShipStructure3D | null = null;
  private characters3d: ShipCharacters3D | null = null;
  private objects3d: ShipObjects3D | null = null;
  private escapes3d: ShipEscapes3D | null = null;
  private deckChunkMeshes: Array<{
    deck: ShipDeck;
    mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicNodeMaterial>;
    geom: THREE.PlaneGeometry;
    bundle: ShipWorldMaterialBundle;
  }> = [];

  // Precomputed per-map caches
  private roomFixturesCache = new Map<string, Array<{ x: number; y: number; range: number }>>();
  private lastPlayerSightPolys: VisibilityVertex[][] = [];
  private lastScreenWidth = 1280;
  private lastScreenHeight = 720;
  private lastRenderReqW = 0;
  private lastRenderReqH = 0;
  private lastRenderReqDpr = 0;
  private gpuVendor = '';
  private gpuRenderer = '';
  public readonly lastFrameProfile = {
    setupMs: 0,
    populateMs: 0,
    worldPassMs: 0,
    postBlitMs: 0,
    lightCount: 0,
  };

  // Shared Geometries & Unified Forward Scenes
  private unitQuadGeom = new THREE.PlaneGeometry(1, 1);
  private ndcQuadGeom = new THREE.PlaneGeometry(2, 2);

  private worldScene = new THREE.Scene();
  private postScene = new THREE.Scene();
  private screenOverlayScene = new THREE.Scene();
  private vignetteScene = new THREE.Scene();
  private blitScene = new THREE.Scene();
  private readbackScene = new THREE.Scene();
  private bloomExtractScene = new THREE.Scene();
  private bloomBlurHScene = new THREE.Scene();
  private bloomBlurVScene = new THREE.Scene();
  private viewmodelScene = new THREE.Scene();

  // Cameras
  private worldCamera = new THREE.PerspectiveCamera(CAMERA_FOV_DEG, 16 / 9, 10, 4000);
  private portalCamera = new THREE.PerspectiveCamera(CAMERA_FOV_DEG, 1, 10, 4000);
  private screenCamera = new THREE.OrthographicCamera(0, 1280, 0, -720, 0.1, 500);
  private ndcCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  private viewmodelCamera = new THREE.PerspectiveCamera(58, 16 / 9, 0.2, 60);

  // Graphics Settings & HDR Capability State
  private graphicsSettings: GraphicsSettings = getDefaultGraphicsSettings();
  private hdrCapabilities: HdrCapabilities = detectHdrCapabilities();
  private emptyBlackTex = (() => {
    const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat);
    tex.colorSpace = THREE.NoColorSpace;
    tex.needsUpdate = true;
    return tex;
  })();

  // Render Targets (Unified Forward Pipeline: world -> vignette -> post/portal/vm -> bloom -> screen)
  private sceneTarget: THREE.RenderTarget | null = null;
  private finalTarget: THREE.RenderTarget | null = null;
  private bloomATarget: THREE.RenderTarget | null = null;
  private bloomBTarget: THREE.RenderTarget | null = null;
  private probeTarget: THREE.RenderTarget | null = null;
  private portalTarget: THREE.RenderTarget | null = null;
  private targetPixelW = 0;
  private targetPixelH = 0;
  private portalPixelSpan = 0;

  // TSL Materials & Quads
  private oceanBundle: OceanMaterialBundle | null = null;
  private oceanMesh: THREE.Mesh | null = null;
  private skyDomeMesh: THREE.Mesh | null = null;
  private skyDomeMat: THREE.MeshBasicNodeMaterial | null = null;
  private vignetteBundle: VignetteDangerMaterialBundle | null = null;
  private vignetteQuad: THREE.Mesh | null = null;
  private portalBundle: StairPortalMaterialBundle | null = null;
  private portalQuad: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicNodeMaterial> | null = null;
  private bloomExtractBundle: BloomExtractMaterialBundle | null = null;
  private bloomBlurHBundle: BloomBlurMaterialBundle | null = null;
  private bloomBlurVBundle: BloomBlurMaterialBundle | null = null;
  private bloomExtractMesh: THREE.Mesh | null = null;
  private bloomBlurHMesh: THREE.Mesh | null = null;
  private bloomBlurVMesh: THREE.Mesh | null = null;
  private screenBlitBundle: ScreenBlitMaterialBundle | null = null;
  private readbackBlitBundle: ScreenBlitMaterialBundle | null = null;
  private screenBlitMesh: THREE.Mesh | null = null;
  private readbackBlitMesh: THREE.Mesh | null = null;

  // Sprite Pools & Batches
  private worldSpriteBatch: WorldSpriteBatch | null = null;
  private postSprites: SpritePool | null = null;
  private screenSprites: SpritePool | null = null;

  // Dynamic Line & Debug Batches
  private wakeLines: DynamicLineBatch | null = null;
  private postLinesSlate: DynamicLineBatch | null = null;
  private postLinesCyan: DynamicLineBatch | null = null;
  private postLinesAmber: DynamicLineBatch | null = null;
  private postLinesRose: DynamicLineBatch | null = null;
  private postLinesOrange: DynamicLineBatch | null = null;
  private postLinesEmerald: DynamicLineBatch | null = null;
  private postLinesRed: DynamicLineBatch | null = null;
  private postLinesWhite: DynamicLineBatch | null = null;
  private ringBatch: ThinRingBatch | null = null;
  private bruteFovGeom: THREE.BufferGeometry | null = null;
  private bruteFovMat: THREE.MeshBasicMaterial | null = null;
  private bruteFovMesh: THREE.Mesh | null = null;
  private bruteFovPosArr = new Float32Array(32 * 3 * 3);

  // Cached small procedural label textures & scratch math
  private textBadgeCache = new Map<string, SpriteEntry>();
  private readbackQueue: Promise<void> = Promise.resolve();
  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();
  private raycastScratch: THREE.Intersection[] = [];
  private raycastOccScratch: THREE.Intersection[] = [];
  private rayTargetsScratch: THREE.Object3D[] = [];
  private rayOcclScratch: THREE.Object3D[] = [];
  private fpOccScratch: THREE.Object3D[] = [];
  private gridOccScratch: Grid3DOcclusionHit = { t: 0, kind: 'WALL', ownerKey: '' };
  private eyeRaycaster = new THREE.Raycaster();
  private eyeOccScratch: THREE.Intersection[] = [];
  private eyeRayDir = new THREE.Vector3();
  private eyeTargetVec = new THREE.Vector3();
  private tmpVec2 = new THREE.Vector2();
  private tmpVec3 = new THREE.Vector3();
  private _groundPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  private _hitVec3 = new THREE.Vector3();
  private tmpColor = new THREE.Color();

  // First-person held glowstick viewmodel
  private vmGlowstickRoot: THREE.Group | null = null;
  private vmGlowstickBundle: ShadedCharacterMaterialBundle | null = null;
  private vmGlowstickAuraMat: THREE.MeshBasicMaterial | null = null;
  private vmGlowstickAuraMesh: THREE.Mesh | null = null;
  private vmGlowstickAuraTex: THREE.CanvasTexture | null = null;
  private vmGeoms: THREE.BufferGeometry[] = [];
  private vmMaterials: THREE.Material[] = [];

  private setColorFromCss(target: THREE.Color, css: string): THREE.Color {
    if (css.startsWith('rgb')) {
      const m = css.match(/[\d.]+/g);
      if (m && m.length >= 3) {
        target.setRGB(
          Number(m[0]) / 255,
          Number(m[1]) / 255,
          Number(m[2]) / 255,
          THREE.SRGBColorSpace
        );
        return target;
      }
    }
    return target.set(css);
  }

  public isInitialized(): boolean {
    return this.initialized;
  }

  public getBackendLabel(): string {
    if (!this.initialized) return 'Initializing';
    return this.isWebGPU ? 'WebGPU' : 'WebGL2';
  }

  public applyGraphicsSettings(settings: GraphicsSettings): void {
    this.graphicsSettings = { ...settings };
    this.hdrCapabilities = detectHdrCapabilities();
  }

  public getProfilerDiagnostics(): {
    backend: string;
    gpuVendor: string;
    gpuRenderer: string;
    targetPixelW: number;
    targetPixelH: number;
    lightCount: number;
  } {
    return {
      backend: this.getBackendLabel(),
      gpuVendor: this.gpuVendor,
      gpuRenderer: this.gpuRenderer,
      targetPixelW: this.targetPixelW,
      targetPixelH: this.targetPixelH,
      lightCount: this.lastFrameProfile.lightCount,
    };
  }

  public getDisplayTelemetry(): {
    backend: string;
    hdrSupported: boolean;
    hdrActive: boolean;
    wideGamutP3: boolean;
    colorGamut: string;
  } {
    const hdrActive = isHdrOutputActive(
      this.graphicsSettings,
      this.hdrCapabilities,
      this.isWebGPU
    );
    return {
      backend: this.getBackendLabel(),
      hdrSupported: this.hdrCapabilities.displayHdr,
      hdrActive,
      wideGamutP3: this.hdrCapabilities.wideGamutP3,
      colorGamut: this.hdrCapabilities.wideGamutP3 ? 'Display P3 / scRGB' : 'sRGB / Rec.709',
    };
  }

  public async init(canvas: HTMLCanvasElement): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const renderer = new THREE.WebGPURenderer({
        canvas,
        antialias: false,
        alpha: false,
        powerPreference: 'high-performance',
        outputType: THREE.HalfFloatType,
      });
      await renderer.init();

      if (this.disposed) {
        renderer.dispose();
        return;
      }

      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.setClearColor(0x000000, 1);

      const backend = renderer.backend as {
        isWebGPUBackend?: boolean;
        device?: GPUDevice & { adapterInfo?: { vendor?: string; architecture?: string; description?: string; device?: string } };
        adapter?: { info?: { vendor?: string; architecture?: string; description?: string; device?: string } };
      };
      this.isWebGPU = Boolean(backend?.isWebGPUBackend);
      if (this.isWebGPU) {
        const info = backend?.adapter?.info ?? backend?.device?.adapterInfo;
        this.gpuVendor = info?.vendor ?? '';
        this.gpuRenderer =
          [info?.description, info?.architecture, info?.device].filter(Boolean).join(' ') || 'WebGPU Adapter';
      } else {
        try {
          const gl = (canvas.getContext('webgl2') ||
            canvas.getContext('webgl')) as WebGLRenderingContext | null;
          if (gl) {
            const dbgInfo = gl.getExtension('WEBGL_debug_renderer_info');
            const vendorStr = String(
              dbgInfo
                ? gl.getParameter(dbgInfo.UNMASKED_VENDOR_WEBGL)
                : gl.getParameter(gl.VENDOR) ?? ''
            );
            const rendererStr = String(
              dbgInfo
                ? gl.getParameter(dbgInfo.UNMASKED_RENDERER_WEBGL)
                : gl.getParameter(gl.RENDERER) ?? ''
            );
            this.gpuVendor = vendorStr;
            this.gpuRenderer = rendererStr;
            this.isSoftwareGl = /swiftshader|llvmpipe|softpipe|software/i.test(rendererStr);
          }
        } catch {
          this.isSoftwareGl = false;
        }
      }
      this.hdrCapabilities = detectHdrCapabilities();
      this.anisotropy = Math.min(4, renderer.getMaxAnisotropy?.() ?? 1);

      if (this.isWebGPU && backend?.device?.lost) {
        backend.device.lost.then((info) => {
          if (!this.disposed) {
            console.warn('WebGPU device lost:', info?.message ?? info?.reason);
          }
        });
      }

      this.renderer = renderer;
      this.worldCamera.position.set(0, 0, 900);
      this.portalCamera.position.set(0, 0, 500);
      this.screenCamera.position.set(0, 0, 100);
      this.ndcCamera.position.set(0, 0, 5);

      this.sprites = createDynamicSpriteLibrary(44, this.anisotropy);
      this.characters3d = new ShipCharacters3D(this.worldScene, this.anisotropy, this.shipUniforms);

      // Ocean background quad (TSL DDA-occluded; renderOrder=11 draws after ship solids for early-Z)
      this.oceanBundle = createOceanMaterial(this.shipUniforms);
      this.oceanMesh = new THREE.Mesh(this.unitQuadGeom, this.oceanBundle.material);
      this.oceanMesh.frustumCulled = false;
      this.oceanMesh.renderOrder = 11;
      this.worldScene.add(this.oceanMesh);

      this.createSkyDome();
      this.createFirstPersonViewmodel();

      // Batched world sprites & overlay sprite pools
      this.worldSpriteBatch = new WorldSpriteBatch(
        this.worldScene,
        this.shipUniforms,
        this.sprites.softDisc.texture,
        13,
        128
      );
      this.postSprites = new SpritePool(this.postScene, this.unitQuadGeom, 1, 24, false, false);
      this.screenSprites = new SpritePool(
        this.screenOverlayScene,
        this.unitQuadGeom,
        2,
        16,
        false,
        false
      );

      // Line & debug FOV batches
      this.wakeLines = new DynamicLineBatch(this.worldScene, 0x7dd3fc, 0.14, 1, 1024, true, -0.35);
      this.postLinesSlate = new DynamicLineBatch(this.postScene, 0x0f172a, 0.85, 0, 128);
      this.postLinesCyan = new DynamicLineBatch(this.postScene, 0x38bdf8, 0.85, 5, 512);
      this.postLinesAmber = new DynamicLineBatch(this.postScene, 0xfbbf24, 0.9, 5, 256);
      this.postLinesRose = new DynamicLineBatch(this.postScene, 0xf43f5e, 0.78, 5, 1024);
      this.postLinesOrange = new DynamicLineBatch(this.postScene, 0xf97316, 0.78, 5, 512);
      this.postLinesEmerald = new DynamicLineBatch(this.postScene, 0x34d399, 0.85, 5, 128);
      this.postLinesRed = new DynamicLineBatch(this.postScene, 0xef4444, 0.95, 5, 64);
      this.postLinesWhite = new DynamicLineBatch(this.postScene, 0xf8fafc, 0.72, 2, 128);
      this.ringBatch = new ThinRingBatch(this.postScene, 2, 64);

      this.bruteFovGeom = new THREE.BufferGeometry();
      this.bruteFovGeom.setAttribute(
        'position',
        new THREE.BufferAttribute(this.bruteFovPosArr, 3).setUsage(THREE.DynamicDrawUsage)
      );
      this.bruteFovGeom.setDrawRange(0, 0);
      this.bruteFovMat = new THREE.MeshBasicMaterial({
        color: 0xf97316,
        transparent: true,
        opacity: 0.14,
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      this.bruteFovMesh = new THREE.Mesh(this.bruteFovGeom, this.bruteFovMat);
      this.bruteFovMesh.visible = false;
      this.bruteFovMesh.frustumCulled = false;
      this.bruteFovMesh.renderOrder = 4;
      this.postScene.add(this.bruteFovMesh);

      const dpr = Math.min(window.devicePixelRatio || 1, 2) * this.graphicsSettings.resolutionScale;
      this.ensureRenderTargets(window.innerWidth, window.innerHeight, dpr);
      this.ensurePortalTargets(400);

      this.initialized = true;
    })();

    return this.initPromise;
  }

  private createRt(
    w: number,
    h: number,
    type: THREE.TextureDataType,
    depthBuffer = false
  ): THREE.RenderTarget {
    const rt = new THREE.RenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      type,
      depthBuffer,
      stencilBuffer: false,
    });
    rt.texture.generateMipmaps = false;
    rt.texture.colorSpace = THREE.NoColorSpace;
    return rt;
  }

  private ensureRenderTargets(width: number, height: number, dpr: number): void {
    const renderer = this.renderer;
    if (!renderer) return;

    if (
      width === this.lastRenderReqW &&
      height === this.lastRenderReqH &&
      Math.abs(dpr - this.lastRenderReqDpr) < 1e-4 &&
      this.finalTarget
    ) {
      return;
    }

    this.lastRenderReqW = width;
    this.lastRenderReqH = height;
    this.lastRenderReqDpr = dpr;

    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height, false);
    renderer.getDrawingBufferSize(this.tmpVec2);
    const pw = Math.max(1, Math.floor(this.tmpVec2.x));
    const ph = Math.max(1, Math.floor(this.tmpVec2.y));

    if (this.targetPixelW === pw && this.targetPixelH === ph && this.finalTarget) {
      return;
    }

    this.targetPixelW = pw;
    this.targetPixelH = ph;
    const bw = Math.max(64, Math.floor(pw / 4));
    const bh = Math.max(64, Math.floor(ph / 4));

    this.sceneTarget?.dispose();
    this.finalTarget?.dispose();
    this.bloomATarget?.dispose();
    this.bloomBTarget?.dispose();
    this.probeTarget?.dispose();

    this.sceneTarget = this.createRt(pw, ph, THREE.HalfFloatType, true);
    this.finalTarget = this.createRt(pw, ph, THREE.HalfFloatType, true);
    this.bloomATarget = this.createRt(bw, bh, THREE.HalfFloatType, false);
    this.bloomBTarget = this.createRt(bw, bh, THREE.HalfFloatType, false);
    this.probeTarget = this.createRt(pw, ph, THREE.UnsignedByteType, false);

    if (!this.vignetteBundle) {
      this.vignetteBundle = createVignetteAndDangerMaterial(this.sceneTarget.texture);
      this.vignetteQuad = new THREE.Mesh(this.ndcQuadGeom, this.vignetteBundle.material);
      this.vignetteQuad.frustumCulled = false;
      this.vignetteScene.add(this.vignetteQuad);
    } else {
      this.vignetteBundle.uSceneTex.value = this.sceneTarget.texture;
    }

    if (!this.bloomExtractBundle) {
      this.bloomExtractBundle = createBloomExtractMaterial(this.finalTarget.texture);
      this.bloomExtractBundle.uThreshold.value = 0.94;
      this.bloomExtractMesh = new THREE.Mesh(this.ndcQuadGeom, this.bloomExtractBundle.material);
      this.bloomExtractMesh.frustumCulled = false;
      this.bloomExtractScene.add(this.bloomExtractMesh);
    } else {
      this.bloomExtractBundle.sceneTexNode.value = this.finalTarget.texture;
    }

    if (!this.bloomBlurHBundle) {
      this.bloomBlurHBundle = createBloomBlurMaterial(this.bloomATarget.texture);
      this.bloomBlurHMesh = new THREE.Mesh(this.ndcQuadGeom, this.bloomBlurHBundle.material);
      this.bloomBlurHMesh.frustumCulled = false;
      this.bloomBlurHScene.add(this.bloomBlurHMesh);
    } else {
      this.bloomBlurHBundle.texNode.value = this.bloomATarget.texture;
    }
    this.bloomBlurHBundle.uTexelOffset.value.set(1 / bw, 0);

    if (!this.bloomBlurVBundle) {
      this.bloomBlurVBundle = createBloomBlurMaterial(this.bloomBTarget.texture);
      this.bloomBlurVMesh = new THREE.Mesh(this.ndcQuadGeom, this.bloomBlurVBundle.material);
      this.bloomBlurVMesh.frustumCulled = false;
      this.bloomBlurVScene.add(this.bloomBlurVMesh);
    } else {
      this.bloomBlurVBundle.texNode.value = this.bloomBTarget.texture;
    }
    this.bloomBlurVBundle.uTexelOffset.value.set(0, 1 / bh);

    if (!this.screenBlitBundle) {
      this.screenBlitBundle = createScreenBlitMaterial(
        this.finalTarget.texture,
        this.bloomATarget.texture
      );
      this.screenBlitMesh = new THREE.Mesh(this.ndcQuadGeom, this.screenBlitBundle.material);
      this.screenBlitMesh.frustumCulled = false;
      this.blitScene.add(this.screenBlitMesh);
    } else {
      this.screenBlitBundle.texNode.value = this.finalTarget.texture;
      this.screenBlitBundle.bloomTexNode.value = this.bloomATarget.texture;
    }

    if (!this.readbackBlitBundle) {
      this.readbackBlitBundle = createSrgbReadbackBlitMaterial(
        this.finalTarget.texture,
        this.bloomATarget.texture
      );
      this.readbackBlitMesh = new THREE.Mesh(this.ndcQuadGeom, this.readbackBlitBundle.material);
      this.readbackBlitMesh.frustumCulled = false;
      this.readbackScene.add(this.readbackBlitMesh);
    } else {
      this.readbackBlitBundle.texNode.value = this.finalTarget.texture;
      this.readbackBlitBundle.bloomTexNode.value = this.bloomATarget.texture;
    }
  }

  private ensurePortalTargets(pixelSpan: number): void {
    const span = Math.max(64, Math.round(pixelSpan));
    if (this.portalPixelSpan === span && this.portalTarget) return;

    this.portalPixelSpan = span;
    this.portalTarget?.dispose();
    this.portalTarget = this.createRt(span, span, THREE.HalfFloatType, true);

    if (!this.portalBundle) {
      this.portalBundle = createStairPortalMaterial(this.portalTarget.texture);
      this.portalQuad = new THREE.Mesh(this.unitQuadGeom, this.portalBundle.material);
      this.portalQuad.frustumCulled = false;
      this.portalQuad.renderOrder = 0;
      this.screenOverlayScene.add(this.portalQuad);
    } else {
      this.portalBundle.portalTexNode.value = this.portalTarget.texture;
    }
  }

  private ensureMapBaked(map: ShipMap): void {
    if (this.bakedMapRef === map) return;

    for (const ch of this.deckChunkMeshes) {
      this.worldScene.remove(ch.mesh);
      ch.geom.dispose();
      ch.bundle.material.dispose();
    }
    this.deckChunkMeshes = [];
    this.bakedShip?.dispose();
    this.bakedShip = null;
    this.structure3d?.dispose();
    this.structure3d = null;
    this.objects3d?.dispose();
    this.objects3d = null;
    this.escapes3d?.dispose();
    this.escapes3d = null;
    this.occGrid?.dispose();
    this.occGrid = null;
    this.lightPacker?.dispose();
    this.lightPacker = null;

    this.roomFixturesCache.clear();
    this.lastPlayerSightPolys = [];
    this.prewarmedMapRef = null;
    this.upStairTileSet.clear();
    for (let i = 0; i < map.stairwells.length; i++) {
      const st = map.stairwells[i];
      if (st.direction === 'UP') {
        this.upStairTileSet.add(st.ty * map.width + st.tx);
      }
    }

    this.bakedShip = bakeShipDeckChunks(map, this.anisotropy);
    this.bakedMapRef = map;

    this.occGrid = new OcclusionGridBuffer(map);
    this.lightPacker = new ShipLightPacker();
    this.shipUniforms.occTexNode.value = this.occGrid.texture;
    this.shipUniforms.lightTexNode.value = this.lightPacker.texture;
    this.shipUniforms.uMapGridSize.value.set(
      map.width,
      map.height,
      map.tileSize,
      map.tileSize * WALL_HEIGHT_RATIO
    );

    for (const ch of this.bakedShip.chunks) {
      const geom = new THREE.PlaneGeometry(ch.wPx, ch.hPx);
      const bundle = createShipWorldMaterial(this.shipUniforms, {
        map: ch.texture,
        alphaTest: 0.5,
        transparent: false,
        depthWrite: true,
        depthTest: true,
        roughness: 0.78,
        metalness: 0.24,
      });
      const mesh = new THREE.Mesh(geom, bundle.material);
      mesh.position.set(ch.xPx + ch.wPx * 0.5, -(ch.yPx + ch.hPx * 0.5), 0);
      mesh.renderOrder = 1;
      mesh.frustumCulled = false;
      this.worldScene.add(mesh);
      this.deckChunkMeshes.push({ deck: ch.deck, mesh, geom, bundle });
    }

    this.structure3d = new ShipStructure3D(
      map,
      this.anisotropy,
      this.worldScene,
      this.shipUniforms
    );
    this.objects3d = new ShipObjects3D(map, this.worldScene, this.shipUniforms);
    this.escapes3d = new ShipEscapes3D(map, this.worldScene, this.shipUniforms);

    for (const sw of map.lightSwitches) {
      this.roomFixturesCache.set(sw.id, this.computeRoomLightFixturesOnce(map, sw));
    }
  }

  private prewarmPipelinesAsync(renderer: THREE.WebGPURenderer): void {
    const compileAsync = (
      renderer as unknown as {
        compileAsync?: (
          scene: THREE.Object3D,
          camera: THREE.Camera,
          targetScene?: THREE.Scene | null
        ) => Promise<unknown>;
      }
    ).compileAsync;
    if (typeof compileAsync !== 'function') return;

    const entries: Array<{ material: THREE.Material; needsColor: boolean }> = [
      ...(this.structure3d?.getWarmupMaterials() ?? []),
      ...(this.objects3d?.getWarmupMaterials() ?? []),
      ...(this.escapes3d?.getWarmupMaterials() ?? []),
      ...(this.characters3d?.getWarmupMaterials() ?? []),
    ];
    for (let i = 0; i < this.deckChunkMeshes.length; i++) {
      entries.push({ material: this.deckChunkMeshes[i].bundle.material, needsColor: false });
    }
    if (this.oceanBundle) entries.push({ material: this.oceanBundle.material, needsColor: false });
    if (this.skyDomeMat) entries.push({ material: this.skyDomeMat, needsColor: false });
    if (entries.length === 0) return;

    const warmupGroup = new THREE.Group();
    const geomPlain = new THREE.BoxGeometry(0.1, 0.1, 0.1);
    const geomColor = geomPlain.clone();
    const posCount = geomColor.getAttribute('position').count;
    const cols = new Float32Array(posCount * 3);
    cols.fill(1);
    geomColor.setAttribute('color', new THREE.BufferAttribute(cols, 3));

    const seen = new Set<string>();
    for (let i = 0; i < entries.length; i++) {
      const { material, needsColor } = entries[i];
      const key = `${material.id}:${needsColor ? 1 : 0}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const mesh = new THREE.Mesh(needsColor ? geomColor : geomPlain, material);
      mesh.frustumCulled = false;
      warmupGroup.add(mesh);
    }

    const p = compileAsync.call(renderer, warmupGroup, this.worldCamera, this.worldScene);
    void Promise.resolve(p)
      .catch(() => undefined)
      .finally(() => {
        geomPlain.dispose();
        geomColor.dispose();
      });
  }

  private findNearestWalkableInRoom(
    map: ShipMap,
    roomId: number,
    targetX: number,
    targetY: number
  ): { x: number; y: number } {
    const ts = map.tileSize;
    const tTx = Math.max(0, Math.min(map.width - 1, Math.floor(targetX / ts)));
    const tTy = Math.max(0, Math.min(map.height - 1, Math.floor(targetY / ts)));
    if (isTileWalkable(map.tiles[tTy]?.[tTx] ?? 'VOID') && map.roomIdGrid[tTy][tTx] === roomId) {
      return { x: targetX, y: targetY };
    }

    let bestDist = Infinity;
    let bestPt = { x: targetX, y: targetY };
    for (let y = 0; y < map.height; y++) {
      for (let x = 0; x < map.width; x++) {
        if (map.roomIdGrid[y][x] !== roomId || !isTileWalkable(map.tiles[y][x])) continue;
        const wx = (x + 0.5) * ts;
        const wy = (y + 0.5) * ts;
        const d = Math.hypot(wx - targetX, wy - targetY);
        if (d < bestDist) {
          bestDist = d;
          bestPt = { x: wx, y: wy };
        }
      }
    }
    return bestPt;
  }

  private computeRoomLightFixturesOnce(
    map: ShipMap,
    sw: RoomLightSwitch
  ): Array<{ x: number; y: number; range: number }> {
    const ts = map.tileSize;
    const rm = map.rooms.find((r) => r.id === sw.roomId);
    if (!rm) {
      return [{ x: sw.x, y: sw.y, range: 360 }];
    }

    const rW = (rm.x2 - rm.x1 + 1) * ts;
    const rH = (rm.y2 - rm.y1 + 1) * ts;
    const rcx = ((rm.x1 + rm.x2 + 1) / 2) * ts;
    const rcy = ((rm.y1 + rm.y2 + 1) / 2) * ts;
    const centerPt = this.findNearestWalkableInRoom(map, sw.roomId, rcx, rcy);
    const range = Math.max(310, Math.hypot(rW, rH) * 0.65 + 175);

    const fixtures: Array<{ x: number; y: number; range: number }> = [
      { x: centerPt.x, y: centerPt.y, range },
    ];

    const addUnique = (pt: { x: number; y: number }, r: number) => {
      if (fixtures.every((f) => Math.hypot(pt.x - f.x, pt.y - f.y) > ts * 1.6)) {
        fixtures.push({ x: pt.x, y: pt.y, range: r });
      }
    };

    if (rm.x2 - rm.x1 >= 5) {
      addUnique(this.findNearestWalkableInRoom(map, sw.roomId, (rm.x1 + 1.5) * ts, rcy), range * 0.92);
      addUnique(this.findNearestWalkableInRoom(map, sw.roomId, (rm.x2 - 0.5) * ts, rcy), range * 0.92);
    }
    if (rm.y2 - rm.y1 >= 5) {
      addUnique(this.findNearestWalkableInRoom(map, sw.roomId, rcx, (rm.y1 + 1.5) * ts), range * 0.92);
      addUnique(this.findNearestWalkableInRoom(map, sw.roomId, rcx, (rm.y2 - 0.5) * ts), range * 0.92);
    }

    return fixtures;
  }

  private getTextBadge(
    key: string,
    text: string,
    options: {
      font: string;
      textColor: string;
      bgColor?: string;
      borderColor?: string;
      padX?: number;
      height?: number;
    }
  ): SpriteEntry {
    const existing = this.textBadgeCache.get(key);
    if (existing) return existing;

    const c = document.createElement('canvas');
    const measureCtx = c.getContext('2d')!;
    measureCtx.font = options.font;
    const textW = measureCtx.measureText(text).width;
    const padX = options.padX ?? 9;
    const w = Math.ceil(textW + padX * 2);
    const h = options.height ?? 22;
    const scale = 2;
    c.width = w * scale;
    c.height = h * scale;
    const ctx = c.getContext('2d')!;
    ctx.scale(scale, scale);

    if (options.bgColor) {
      ctx.fillStyle = options.bgColor;
      ctx.beginPath();
      ctx.roundRect(0.5, 0.5, w - 1, h - 1, 3);
      ctx.fill();
    }
    if (options.borderColor) {
      ctx.strokeStyle = options.borderColor;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.roundRect(0.5, 0.5, w - 1, h - 1, 3);
      ctx.stroke();
    }

    ctx.font = options.font;
    ctx.fillStyle = options.textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, w / 2, h / 2 + 0.5);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;

    const entry: SpriteEntry = { texture: tex, w, h };
    this.textBadgeCache.set(key, entry);
    return entry;
  }

  private createSkyDome(): void {
    const skyGeom = new THREE.SphereGeometry(2800, 32, 16, 0, Math.PI * 2, 0, Math.PI * 0.53);
    skyGeom.rotateX(Math.PI * 0.5);

    this.skyDomeMat = createShipSkyDomeMaterial(this.shipUniforms);
    this.skyDomeMesh = new THREE.Mesh(skyGeom, this.skyDomeMat);
    this.skyDomeMesh.frustumCulled = false;
    this.skyDomeMesh.renderOrder = 12;
    this.skyDomeMesh.visible = false;
    this.worldScene.add(this.skyDomeMesh);
  }

  private createFirstPersonViewmodel(): void {
    const root = new THREE.Group();
    root.position.set(-2.65, -2.05, -6.2);
    root.rotation.set(0.18, -0.34, -0.2);

    const sleeveBundle = createShadedCharacterMaterial({
      color: 0x1e3a5f,
      roughness: 0.72,
      metalness: 0.08,
    });
    const gloveBundle = createShadedCharacterMaterial({
      color: 0x3b4859,
      roughness: 0.7,
      metalness: 0.12,
    });
    const capBundle = createShadedCharacterMaterial({
      color: 0x0f172a,
      roughness: 0.48,
      metalness: 0.28,
    });
    const glowBundle = createShadedCharacterMaterial({
      color: 0x34d399,
      roughness: 0.2,
      metalness: 0.05,
      emissiveColor: 0x10b981,
      emissiveStrength: 1.5,
    });

    const forearmGeom = new THREE.CylinderGeometry(0.46, 0.56, 4.2, 12);
    const forearm = new THREE.Mesh(forearmGeom, sleeveBundle.material);
    forearm.position.set(-0.6, -2.1, 1.3);
    forearm.rotation.set(-0.55, 0, -0.32);

    const handGeom = new THREE.SphereGeometry(0.48, 12, 10);
    const hand = new THREE.Mesh(handGeom, gloveBundle.material);
    hand.scale.set(1.05, 0.9, 1.15);
    hand.position.set(0, -0.35, 0);

    const capGeom = new THREE.CylinderGeometry(0.24, 0.24, 0.52, 12);
    const cap = new THREE.Mesh(capGeom, capBundle.material);
    cap.position.set(0, -0.1, 0);

    const tubeGeom = new THREE.CylinderGeometry(0.2, 0.2, 2.35, 14);
    const tube = new THREE.Mesh(tubeGeom, glowBundle.material);
    tube.position.set(0, 1.25, 0);

    const tipGeom = new THREE.SphereGeometry(0.2, 10, 8);
    const tip = new THREE.Mesh(tipGeom, glowBundle.material);
    tip.position.set(0, 2.42, 0);

    const auraCanvas = document.createElement('canvas');
    auraCanvas.width = 64;
    auraCanvas.height = 64;
    const actx = auraCanvas.getContext('2d');
    if (actx) {
      const grad = actx.createRadialGradient(32, 32, 2, 32, 32, 32);
      grad.addColorStop(0, 'rgba(167, 243, 208, 0.95)');
      grad.addColorStop(0.42, 'rgba(52, 211, 153, 0.42)');
      grad.addColorStop(1, 'rgba(16, 185, 129, 0)');
      actx.fillStyle = grad;
      actx.fillRect(0, 0, 64, 64);
    }
    const auraTex = new THREE.CanvasTexture(auraCanvas);
    auraTex.colorSpace = THREE.SRGBColorSpace;
    auraTex.needsUpdate = true;

    const auraMat = new THREE.MeshBasicMaterial({
      map: auraTex,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
    });
    const auraGeom = new THREE.PlaneGeometry(3.4, 4.4);
    const auraMesh = new THREE.Mesh(auraGeom, auraMat);
    auraMesh.position.set(0, 1.35, -0.05);

    root.add(forearm, hand, cap, tube, tip, auraMesh);
    this.viewmodelScene.add(root);

    this.vmGlowstickRoot = root;
    this.vmGlowstickBundle = glowBundle;
    this.vmGlowstickAuraMat = auraMat;
    this.vmGlowstickAuraMesh = auraMesh;
    this.vmGlowstickAuraTex = auraTex;
    this.vmGeoms.push(forearmGeom, handGeom, capGeom, tubeGeom, tipGeom, auraGeom);
    this.vmMaterials.push(
      sleeveBundle.material,
      gloveBundle.material,
      capBundle.material,
      glowBundle.material,
      auraMat
    );
  }

  private updateFirstPersonViewmodel(
    engine: MonstrumGameEngine,
    width: number,
    height: number,
    timeSec: number
  ): void {
    this.viewmodelCamera.aspect = width / Math.max(1, height);
    this.viewmodelCamera.updateProjectionMatrix();
    if (!this.vmGlowstickRoot) return;

    const p = engine.player;
    const stride = p.isMoving ? Math.sin(p.walkPhase) : 0;
    const bobY = p.isMoving ? Math.abs(Math.cos(p.walkPhase)) * 0.11 : Math.sin(timeSec * 2.2) * 0.025;
    const bobX = stride * (p.sprinting ? 0.14 : 0.07);
    const crouchDip = p.crouching ? -0.18 : 0;
    const pitchDrop = THREE.MathUtils.clamp(engine.fpPitchDeg, -75, 75) * 0.004;

    this.vmGlowstickRoot.position.set(
      -2.65 + bobX,
      -2.05 - bobY + crouchDip - pitchDrop,
      -6.2
    );
    this.vmGlowstickRoot.rotation.set(
      0.18 + (p.sprinting ? 0.12 : 0) + Math.sin(timeSec * 2.5) * 0.02,
      -0.34 - stride * 0.04,
      -0.2 + stride * 0.03
    );

    const life = engine.getSelectedGlowstickLife() ?? 0;
    const fadeFactor = life < 8 ? 0.38 + 0.62 * (life / 8) : 1.0;
    const pulse = 0.92 + 0.08 * Math.sin(timeSec * 7.5);
    if (this.vmGlowstickBundle) {
      this.vmGlowstickBundle.uEmissiveStrength.value = 1.5 * fadeFactor * pulse;
    }
    if (this.vmGlowstickAuraMat) {
      this.vmGlowstickAuraMat.opacity = 0.68 * fadeFactor * pulse;
    }
    if (this.vmGlowstickAuraMesh) {
      const s = 0.95 + 0.08 * Math.sin(timeSec * 6.5);
      this.vmGlowstickAuraMesh.scale.set(s, s, 1);
    }
  }

  public getCeilingStats(): Record<ShipDeck, { tiles: number; visible: boolean }> | null {
    return this.structure3d?.getCeilingStats() ?? null;
  }

  private isCeilingsVisible(engine: MonstrumGameEngine): boolean {
    if (engine.debugConfig.enabled) {
      return engine.debugConfig.showCeilings;
    }
    return engine.viewMode === 'FIRST_PERSON';
  }

  private isExteriorPos(map: ShipMap, deck: ShipDeck, wx: number, wy: number): boolean {
    const tx = Math.floor(wx / map.tileSize);
    const ty = Math.floor(wy / map.tileSize);
    return isMapTileExterior(map, deck, tx, ty);
  }

  public screenToWorldGround(
    screenX: number,
    screenY: number,
    width: number,
    height: number,
    out: { x: number; y: number },
    planeZ = 16
  ): boolean {
    if (!this.initialized || width <= 0 || height <= 0) return false;
    this.pointerNdc.set((screenX / width) * 2 - 1, -(screenY / height) * 2 + 1);
    this.worldCamera.updateMatrixWorld();
    this.raycaster.layers.set(0);
    this.raycaster.setFromCamera(this.pointerNdc, this.worldCamera);
    this._groundPlane.setComponents(0, 0, 1, -planeZ);
    const hit = this.raycaster.ray.intersectPlane(this._groundPlane, this._hitVec3);
    if (!hit) return false;
    out.x = hit.x;
    out.y = -hit.y;
    return true;
  }

  public updatePointerHover(
    engine: MonstrumGameEngine,
    screenX: number,
    screenY: number,
    width: number,
    height: number
  ): void {
    const emptyDbg: RaycastDebugInfo = {
      hitKind: null,
      targetId: null,
      subTarget: null,
      inReach: false,
      hasLos: false,
      blockedBy: null,
      hitDist: null,
      occDist: null,
      hitZ: null,
      dist2d: null,
    };
    if (!this.initialized || !this.objects3d || !this.structure3d || width <= 0 || height <= 0) {
      engine.setRaycastTarget(null, emptyDbg);
      return;
    }
    const p = engine.player;
    if (
      p.hidingSpotId !== null ||
      p.climbingStairId !== null ||
      engine.isEnded() ||
      engine.journalOpen ||
      p.openPaperMapDeck !== null
    ) {
      engine.setRaycastTarget(null, emptyDbg);
      return;
    }

    const activeDeck = engine.getCurrentDeck();
    const useCenterReticle =
      engine.viewMode === 'FIRST_PERSON' &&
      !(engine.debugConfig.enabled && engine.debugConfig.freeCamEnabled);
    const isTopDownMode = engine.viewMode === 'TOP_DOWN' && !useCenterReticle;

    const applyTopDownAuraFallback = (): boolean => {
      if (!isTopDownMode) return false;
      const aura = engine.resolveTopDownAuraTarget();
      if (!aura) return false;
      engine.setRaycastTarget(aura, {
        hitKind: aura.kind,
        targetId: aura.targetId,
        subTarget: aura.subTarget ?? null,
        inReach: true,
        hasLos: true,
        blockedBy: null,
        hitDist: aura.hitDist,
        occDist: null,
        hitZ: aura.hitZ,
        dist2d: aura.dist,
      });
      return true;
    };

    const targets = this.rayTargetsScratch;
    targets.length = 0;
    const sTargets = this.structure3d.getRaycastTargets(activeDeck, p.x, p.y, 320);
    for (let i = 0; i < sTargets.length; i++) targets.push(sTargets[i]);
    const oTargets = this.objects3d.getRaycastTargets(activeDeck, p.x, p.y, 320);
    for (let i = 0; i < oTargets.length; i++) targets.push(oTargets[i]);
    if (this.escapes3d) {
      const eTargets = this.escapes3d.getRaycastTargets(activeDeck, p.x, p.y, 460);
      for (let i = 0; i < eTargets.length; i++) targets.push(eTargets[i]);
    }
    if (targets.length === 0) {
      if (!applyTopDownAuraFallback()) {
        engine.setRaycastTarget(null, emptyDbg);
      }
      return;
    }

    if (useCenterReticle) {
      this.pointerNdc.set(0, 0);
    } else {
      this.pointerNdc.set((screenX / width) * 2 - 1, -(screenY / height) * 2 + 1);
    }
    this.worldCamera.updateMatrixWorld();
    this.raycaster.setFromCamera(this.pointerNdc, this.worldCamera);
    this.raycastScratch.length = 0;
    try {
      this.raycaster.layers.set(1);
      this.raycaster.intersectObjects(targets, false, this.raycastScratch);
    } finally {
      this.raycaster.layers.set(0);
    }
    if (this.raycastScratch.length === 0) {
      if (!applyTopDownAuraFallback()) {
        engine.setRaycastTarget(null, emptyDbg);
      }
      return;
    }

    let chosen = this.raycastScratch[0];
    const firstUd = chosen.object.userData as {
      pickKind?: RaycastTargetKind;
      targetId?: string;
      containerId?: string;
    };
    if (firstUd.pickKind === 'CONTAINER') {
      for (let i = 0; i < this.raycastScratch.length; i++) {
        const cand = this.raycastScratch[i];
        const candUd = cand.object.userData as {
          pickKind?: RaycastTargetKind;
          containerId?: string;
        };
        if (
          candUd.pickKind === 'CONTAINER_ITEM' &&
          candUd.containerId === firstUd.containerId &&
          cand.distance <= chosen.distance + 14
        ) {
          chosen = cand;
          break;
        }
      }
    } else if (firstUd.pickKind === 'ESCAPE_HELI') {
      for (let i = 0; i < this.raycastScratch.length; i++) {
        const cand = this.raycastScratch[i];
        const candUd = cand.object.userData as {
          pickKind?: RaycastTargetKind;
          subTarget?: string;
        };
        if (
          candUd.pickKind === 'ESCAPE_HELI' &&
          candUd.subTarget === 'CHAIN' &&
          cand.distance <= chosen.distance + 20
        ) {
          chosen = cand;
          break;
        }
      }
    }

    const ud = chosen.object.userData as {
      pickKind?: RaycastTargetKind;
      targetId?: string;
      subTarget?: 'DOCK' | 'LEVER' | 'CHAIN' | 'HULL';
      chainIndex?: number;
      ownerKey?: string;
      containerId?: string;
    };
    if (!ud.pickKind || !ud.targetId) {
      if (!applyTopDownAuraFallback()) {
        engine.setRaycastTarget(null, emptyDbg);
      }
      return;
    }

    const ownerKey = ud.ownerKey ?? `${ud.pickKind}:${ud.targetId}`;

    // Check 3D occlusion against walls, wall caps, ceilings (via exact 3D DDA) + dynamic doors/props/furniture
    const occluders = this.rayOcclScratch;
    occluders.length = 0;
    const sOcc = this.structure3d.getRaycastOccluders(activeDeck, p.x, p.y, 360);
    for (let i = 0; i < sOcc.length; i++) occluders.push(sOcc[i]);
    const oOcc = this.objects3d.getRaycastOccluders(activeDeck, p.x, p.y, 360);
    for (let i = 0; i < oOcc.length; i++) occluders.push(oOcc[i]);
    if (this.escapes3d) {
      const eOcc = this.escapes3d.getRaycastOccluders(activeDeck, p.x, p.y, 460);
      for (let i = 0; i < eOcc.length; i++) occluders.push(eOcc[i]);
    }

    this.raycastOccScratch.length = 0;
    if (occluders.length > 0) {
      this.raycaster.intersectObjects(occluders, false, this.raycastOccScratch);
    }

    let dynOccHit: THREE.Intersection | null = null;
    for (let i = 0; i < this.raycastOccScratch.length; i++) {
      const candidate = this.raycastOccScratch[i];
      const occKey = candidate.object.userData?.occluderOwnerKey as string | undefined;
      if (occKey && occKey === ownerKey) continue;
      dynOccHit = candidate;
      break;
    }

    const ray = this.raycaster.ray;
    const gridOccHit = traceGrid3DOcclusion(
      engine.map,
      activeDeck,
      this.isCeilingsVisible(engine),
      ray.origin.x,
      -ray.origin.y,
      ray.origin.z,
      ray.direction.x,
      -ray.direction.y,
      ray.direction.z,
      chosen.distance + 2,
      this.upStairTileSet,
      this.gridOccScratch
    );

    let bestOccDist: number | null = null;
    let bestOccKey: string | null = null;
    if (dynOccHit && (!gridOccHit || dynOccHit.distance <= gridOccHit.t)) {
      bestOccDist = dynOccHit.distance;
      bestOccKey =
        (dynOccHit.object.userData?.occluderOwnerKey as string | undefined) ?? 'OCCLUDER';
    } else if (gridOccHit) {
      bestOccDist = gridOccHit.t;
      bestOccKey = gridOccHit.ownerKey;
    }

    const ts = engine.map.tileSize;
    let entityX = chosen.point.x;
    let entityY = -chosen.point.y;
    let maxReach = 70;
    let item: RaycastInteractTarget['item'] | undefined;

    if (ud.pickKind === 'DOOR') {
      const door = engine.map.doors.find((d) => d.id === ud.targetId);
      if (!door || door.isBroken) {
        if (!applyTopDownAuraFallback()) {
          engine.setRaycastTarget(null, emptyDbg);
        }
        return;
      }
      entityX = (door.tx + 0.5) * ts;
      entityY = (door.ty + 0.5) * ts;
      maxReach = 74;
    } else if (ud.pickKind === 'STAIRWELL') {
      const st = engine.map.stairwells.find((s) => s.id === ud.targetId);
      if (!st) {
        if (!applyTopDownAuraFallback()) {
          engine.setRaycastTarget(null, emptyDbg);
        }
        return;
      }
      entityX = st.x;
      entityY = st.y;
      maxReach = 52;
    } else if (ud.pickKind === 'FUSE_SOCKET') {
      const fs = engine.map.fuseSockets.find((f) => f.id === ud.targetId);
      if (!fs) {
        if (!applyTopDownAuraFallback()) {
          engine.setRaycastTarget(null, emptyDbg);
        }
        return;
      }
      entityX = fs.x;
      entityY = fs.y;
      maxReach = 54;
    } else if (ud.pickKind === 'LIGHT_SWITCH') {
      const sw = engine.map.lightSwitches.find((s) => s.id === ud.targetId);
      if (!sw) {
        if (!applyTopDownAuraFallback()) {
          engine.setRaycastTarget(null, emptyDbg);
        }
        return;
      }
      entityX = sw.x;
      entityY = sw.y;
      maxReach = 48;
    } else if (ud.pickKind === 'PICKUP') {
      const wpId = Number(ud.targetId);
      const wp = engine.worldPickups.find((w) => w.id === wpId);
      if (!wp) {
        if (!applyTopDownAuraFallback()) {
          engine.setRaycastTarget(null, emptyDbg);
        }
        return;
      }
      entityX = wp.x;
      entityY = wp.y;
      item = wp.item;
      maxReach = 48;
    } else if (ud.pickKind === 'HIDING') {
      const hs = engine.map.hidingSpots.find((h) => h.id === ud.targetId);
      if (!hs) {
        if (!applyTopDownAuraFallback()) {
          engine.setRaycastTarget(null, emptyDbg);
        }
        return;
      }
      entityX = hs.x;
      entityY = hs.y;
      maxReach = 50;
    } else if (ud.pickKind === 'PAPER_MAP') {
      const pm = engine.map.paperMaps.find((m) => m.id === ud.targetId);
      if (!pm) {
        if (!applyTopDownAuraFallback()) {
          engine.setRaycastTarget(null, emptyDbg);
        }
        return;
      }
      entityX = pm.x;
      entityY = pm.y;
      maxReach = 56;
    } else if (ud.pickKind === 'CONTAINER' || ud.pickKind === 'CONTAINER_ITEM') {
      const cont = engine.map.containers.find((c) => c.id === ud.targetId);
      if (!cont) {
        if (!applyTopDownAuraFallback()) {
          engine.setRaycastTarget(null, emptyDbg);
        }
        return;
      }
      entityX = cont.x;
      entityY = cont.y;
      item = cont.item ?? undefined;
      maxReach = 86;
    } else if (ud.pickKind === 'ESCAPE_LIFEBOAT') {
      entityX = engine.map.lifeboatPos.x;
      entityY = engine.map.lifeboatPos.y;
      maxReach = 84;
    } else if (ud.pickKind === 'ESCAPE_HELI') {
      entityX = engine.map.heliPos.x;
      entityY = engine.map.heliPos.y;
      maxReach = 88;
    } else if (ud.pickKind === 'ESCAPE_SUBMARINE') {
      if (ud.subTarget === 'LEVER') {
        entityX = engine.map.submarinePos.leverX;
        entityY = engine.map.submarinePos.leverY;
        maxReach = 84;
      } else {
        entityX = engine.map.submarinePos.x;
        entityY = engine.map.submarinePos.y;
        maxReach = 98;
      }
    }

    let dist2d = Math.hypot(entityX - p.x, entityY - p.y);
    if (ud.pickKind === 'ESCAPE_HELI' && ud.subTarget === 'CHAIN') {
      dist2d = Math.min(dist2d, Math.hypot(chosen.point.x - p.x, -chosen.point.y - p.y));
    }
    const inReach = dist2d <= maxReach;
    const hasLos2d = hasLineOfSightToEntity(engine.map, engine.doorsByTile, p.x, p.y, entityX, entityY);
    const occTolerance =
      ud.pickKind === 'DOOR' || ud.pickKind === 'LIGHT_SWITCH' || ud.pickKind === 'FUSE_SOCKET'
        ? 1.2
        : 0.6;
    const occluded3d = bestOccDist !== null && bestOccDist + occTolerance < chosen.distance;
    const blockedBy = occluded3d
      ? (bestOccKey ?? 'OCCLUDER')
      : !hasLos2d
        ? '2D_LOS'
        : dist2d > 260
          ? 'OUT_OF_RANGE'
          : null;

    const dbgInfo: RaycastDebugInfo = {
      hitKind: ud.pickKind,
      targetId: ud.targetId,
      subTarget: ud.subTarget ?? null,
      inReach,
      hasLos: hasLos2d && !occluded3d,
      blockedBy,
      hitDist: chosen.distance,
      occDist: bestOccDist,
      hitZ: chosen.point.z,
      dist2d,
    };

    const validCursorHit = !occluded3d && hasLos2d && dist2d <= 260;
    if (!validCursorHit || !inReach) {
      if (applyTopDownAuraFallback()) {
        return;
      }
    }

    if (!validCursorHit) {
      engine.setRaycastTarget(null, dbgInfo);
      return;
    }

    const effectiveKind: RaycastTargetKind =
      ud.pickKind === 'CONTAINER_ITEM'
        ? engine.map.containers.find((c) => c.id === ud.targetId && c.isOpen && c.item !== null)
          ? 'CONTAINER_ITEM'
          : 'CONTAINER'
        : ud.pickKind;

    engine.setRaycastTarget(
      {
        kind: effectiveKind,
        targetId: ud.targetId,
        subTarget: ud.subTarget,
        chainIndex: ud.chainIndex,
        ownerKey,
        dist: dist2d,
        inReach,
        hasLos: true,
        hitX: chosen.point.x,
        hitY: -chosen.point.y,
        hitZ: chosen.point.z,
        hitDist: chosen.distance,
        item,
        fromCursorRaycast: true,
      },
      dbgInfo
    );
  }

  public getInteractableScreenPoint(
    kind: RaycastTargetKind,
    targetId: string,
    subTarget: RaycastInteractTarget['subTarget'] | undefined,
    width: number,
    height: number,
    engine?: MonstrumGameEngine
  ): { x: number; y: number } | null {
    if (width <= 0 || height <= 0) return null;
    let found = false;
    if (
      (kind === 'CONTAINER' ||
        kind === 'CONTAINER_ITEM' ||
        kind === 'HIDING' ||
        kind === 'PAPER_MAP' ||
        kind === 'FUSE_SOCKET' ||
        kind === 'LIGHT_SWITCH' ||
        kind === 'PICKUP') &&
      this.objects3d
    ) {
      found = this.objects3d.getTargetWorldHitCenter(kind, targetId, this.tmpVec3);
    } else if (
      (kind === 'ESCAPE_HELI' || kind === 'ESCAPE_LIFEBOAT' || kind === 'ESCAPE_SUBMARINE') &&
      this.escapes3d
    ) {
      found = this.escapes3d.getTargetWorldHitCenter(kind, subTarget, this.tmpVec3);
    } else if (kind === 'DOOR' && engine) {
      const door = engine.map.doors.find((d) => d.id === targetId);
      if (door) {
        this.tmpVec3.set(
          (door.tx + 0.5) * engine.map.tileSize,
          -(door.ty + 0.5) * engine.map.tileSize,
          20
        );
        found = true;
      }
    } else if (kind === 'STAIRWELL' && engine) {
      const st = engine.map.stairwells.find((s) => s.id === targetId);
      if (st) {
        this.tmpVec3.set(st.x, -st.y, 10);
        found = true;
      }
    }
    if (!found) return null;
    this.worldCamera.updateMatrixWorld();
    this.tmpVec3.project(this.worldCamera);
    return {
      x: (this.tmpVec3.x * 0.5 + 0.5) * width,
      y: (-this.tmpVec3.y * 0.5 + 0.5) * height,
    };
  }

  public getContainerScreenPoint(
    containerId: string,
    targetPart: 'CONTAINER' | 'CONTAINER_ITEM',
    width: number,
    height: number
  ): { x: number; y: number } | null {
    return this.getInteractableScreenPoint(targetPart, containerId, undefined, width, height);
  }

  private colorGradeToIndex(grade: ColorGradePreset): number {
    switch (grade) {
      case 'AMBER_RUST':
        return 1;
      case 'NOIR_CONTRAST':
        return 2;
      case 'NEUTRAL':
        return 3;
      default:
        return 0; // COLD_HORROR
    }
  }

  private toneMapToIndex(tm: ToneMappingMode): number {
    switch (tm) {
      case 'NEUTRAL':
        return 1;
      case 'REINHARD_EXTENDED':
        return 2;
      default:
        return 0; // ACES_FILMIC
    }
  }

  private syncPostUniforms(
    bundle: ScreenBlitMaterialBundle,
    timeSec: number,
    renderMode: DebugRenderMode,
    bloomActive: boolean,
    allowHdrOutput: boolean
  ): void {
    const gfx = this.graphicsSettings;
    const inspectionBypass = renderMode !== 'NORMAL';
    bundle.bloomTexNode.value =
      bloomActive && this.bloomATarget ? this.bloomATarget.texture : this.emptyBlackTex;
    bundle.uBloomIntensity.value =
      inspectionBypass || !bloomActive ? 0 : gfx.bloomIntensity;
    bundle.uExposure.value = inspectionBypass ? 1.0 : 1.42;
    bundle.uToneMappingMode.value = inspectionBypass
      ? 1
      : this.toneMapToIndex(gfx.toneMapping);
    bundle.uColorGradeMode.value = inspectionBypass
      ? 3
      : this.colorGradeToIndex(gfx.colorGrade);
    bundle.uFilmGrain.value = inspectionBypass ? 0 : gfx.filmGrain;
    bundle.uTime.value = timeSec;

    const hdrOn = !inspectionBypass && allowHdrOutput;
    bundle.uHdrActive.value = hdrOn ? 1 : 0;
    bundle.uPaperWhiteScale.value = hdrOn
      ? Math.max(0.35, gfx.hdrPaperWhiteNits / 203)
      : 1.0;
    bundle.uHdrPeakRatio.value = hdrOn
      ? Math.max(1.0, gfx.hdrPeakNits / Math.max(80, gfx.hdrPaperWhiteNits))
      : 1.0;
    bundle.uBypassMask.value = inspectionBypass ? 1 : 0;
  }

  private renderModeToIndex(renderMode: DebugRenderMode): number {
    switch (renderMode) {
      case 'FULLBRIGHT':
        return 1;
      case 'LOS_ONLY':
        return 2;
      case 'LOS_MASK':
        return 3;
      case 'LIGHT_MASK':
        return 4;
      default:
        return 0;
    }
  }

  private syncShipLightingUniforms(
    engine: MonstrumGameEngine,
    renderDeck: ShipDeck,
    renderMode: DebugRenderMode,
    timeSec: number,
    width: number,
    height: number,
    zoom: number,
    isFirstPerson: boolean,
    eyeDx: number,
    eyeDy: number,
    eyeDz: number,
    eyeZ: number,
    moonActive: boolean,
    incomingStairId: string | null,
    overridePos?: { x: number; y: number }
  ): void {
    if (!this.occGrid || !this.lightPacker) return;

    this.occGrid.updateDoors(engine.map.doors);

    const u = this.shipUniforms;
    const p = engine.player;
    const ts = engine.map.tileSize;
    const bounds = engine.map.deckBounds[renderDeck];
    const gfx = this.graphicsSettings;
    const dbg = engine.debugConfig;
    const debugActive = dbg.enabled;

    u.uRenderMode.value = this.renderModeToIndex(renderMode);
    u.uTime.value = timeSec;
    u.uMapGridSize.value.set(engine.map.width, engine.map.height, ts, ts * WALL_HEIGHT_RATIO);
    u.uDeckYBounds.value.set(bounds.y1 * ts, (bounds.y2 + 1) * ts);
    u.uMoonActive.value = moonActive ? 1 : 0;
    u.uAoStrength.value =
      gfx.aoQuality === 'OFF' ? 0 : gfx.aoQuality === 'LOW' ? 0.5 : 1.0;

    if (overridePos) {
      // Stair peek portal destination view (unrestricted 360 sight around destination landing)
      u.uEyeOrigin.value.set(overridePos.x, overridePos.y);
      u.uEyeDir3.value.set(1, 0, -0.15).normalize();
      u.uEyeZ.value = 34;
      u.uMaxSightDist.value = 640;
      u.uAmbientRadius.value = 215;
      u.uHiddenInside.value = 0;
      u.uVentConeActive.value = 0;
      u.uPeekActive.value = 0;
      u.uPlayerFlashOn.value = 0;
      u.uPlayerGlowActive.value = 0;

      const lights = collectShipLights({
        map: engine.map,
        renderDeck,
        camX: overridePos.x,
        camY: overridePos.y,
        timeSec,
        poweredDecks: engine.poweredDecks,
        roomFixturesCache: this.roomFixturesCache,
        brute: engine.brute,
        incomingStairId,
        droppedLights: engine.droppedLights,
        escape: engine.escape,
        doorPeekLight: null,
        overrideRadius: 720,
      });
      u.uLightCount.value = this.lightPacker.pack(lights, overridePos.x, overridePos.y);
      u.occTexNode.value = this.occGrid.texture;
      u.lightTexNode.value = this.lightPacker.texture;
      return;
    }

    // Main render view
    u.uEyeOrigin.value.set(p.x, p.y);
    u.uEyeZ.value = eyeZ;
    if (isFirstPerson) {
      u.uEyeDir3.value.set(eyeDx, eyeDy, eyeDz).normalize();
    } else {
      u.uEyeDir3.value.set(Math.cos(p.angle), -Math.sin(p.angle), -0.1).normalize();
    }

    u.uMaxSightDist.value = isFirstPerson ? 1480 : Math.max(width, height) / zoom + 280;
    u.uAmbientRadius.value = isFirstPerson ? 150 : 140;

    const isHiding = p.hidingSpotId !== null;
    const isPeekingVent =
      isHiding && (p.peekingSpotId !== null || (debugActive && dbg.forceVentPeek));
    u.uHiddenInside.value = isHiding && !isPeekingVent ? 1 : 0;

    if (isPeekingVent) {
      u.uVentConeActive.value = 1;
      u.uVentConeDir.value.set(Math.cos(p.angle), Math.sin(p.angle));
      const halfVentDeg = isFirstPerson ? 56 : 30;
      u.uVentConeCos.value = Math.cos((halfVentDeg * Math.PI) / 180);
    } else {
      u.uVentConeActive.value = 0;
    }

    // Closed-door keyhole peek beam
    let doorPeekLight: {
      x: number;
      y: number;
      angle: number;
      range: number;
      isLitSide: boolean;
    } | null = null;
    if (!isHiding && p.peekingDoorId) {
      const door = engine.map.doors.find(
        (d) => d.id === p.peekingDoorId && !d.isOpen && !d.isBroken
      );
      if (door) {
        const isLitSide = engine.isDoorFarSideLit(door, p.x, p.y);
        if (isLitSide || p.battery > 0) {
          const dcx = (door.tx + 0.5) * ts;
          const dcy = (door.ty + 0.5) * ts;
          const peekAngle = Math.atan2(dcy - p.y, dcx - p.x);
          const crossSign =
            door.orientation === 'H' ? Math.sign(dcy - p.y) || 1 : Math.sign(dcx - p.x) || 1;
          const ox = door.orientation === 'H' ? dcx : dcx + crossSign * 11;
          const oy = door.orientation === 'H' ? dcy + crossSign * 11 : dcy;
          const halfDeg = isLitSide ? 28 : 22;
          const range = isLitSide ? 420 : 440;

          u.uPeekActive.value = 1;
          u.uPeekOrigin.value.set(ox, oy);
          u.uPeekDir.value.set(Math.cos(peekAngle), Math.sin(peekAngle));
          u.uPeekCos.value = Math.cos((halfDeg * Math.PI) / 180);
          u.uPeekRange.value = range;

          if (!isLitSide) {
            doorPeekLight = { x: ox, y: oy, angle: peekAngle, range, isLitSide };
          }
        } else {
          u.uPeekActive.value = 0;
        }
      } else {
        u.uPeekActive.value = 0;
      }
    } else {
      u.uPeekActive.value = 0;
    }

    // Player flashlight
    if (
      p.flashlightOn &&
      p.battery > 0 &&
      !(isHiding && !isPeekingVent) &&
      !p.peekingDoorId
    ) {
      const flicker = p.battery < 18 && Math.sin(timeSec * 37) > 0.72 ? 0.45 : 1.0;
      u.uPlayerFlashOn.value = flicker;
      u.uPlayerFlashRange.value = isFirstPerson ? 650 : 540;
      u.uPlayerFlashCos.value.set(
        Math.cos((13 * Math.PI) / 180),
        Math.cos((34 * Math.PI) / 180)
      );
    } else {
      u.uPlayerFlashOn.value = 0;
    }

    // Held activated glowstick (lights only when selected slot is lit glowstick)
    const heldGlowLife = engine.getSelectedGlowstickLife();
    if (
      heldGlowLife !== null &&
      heldGlowLife > 0 &&
      (!isHiding || isPeekingVent)
    ) {
      u.uPlayerGlowActive.value = heldGlowLife < 8 ? 0.35 + 0.65 * (heldGlowLife / 8) : 1.0;
      u.uPlayerGlowRadius.value = 185;
    } else {
      u.uPlayerGlowActive.value = 0;
    }

    const lights = collectShipLights({
      map: engine.map,
      renderDeck,
      camX: p.x,
      camY: p.y,
      timeSec,
      poweredDecks: engine.poweredDecks,
      roomFixturesCache: this.roomFixturesCache,
      brute: engine.brute,
      incomingStairId,
      droppedLights: engine.droppedLights,
      escape: engine.escape,
      doorPeekLight,
    });
    u.uLightCount.value = this.lightPacker.pack(lights, p.x, p.y);
    u.occTexNode.value = this.occGrid.texture;
    u.lightTexNode.value = this.lightPacker.texture;
  }

  public render(
    engine: MonstrumGameEngine,
    width: number,
    height: number,
    timeSec: number
  ): void {
    if (!this.initialized || !this.renderer || !this.sprites) return;
    if (width <= 0 || height <= 0) return;

    const tRenderStart = performance.now();
    this.lastScreenWidth = width;
    this.lastScreenHeight = height;

    const gfx = this.graphicsSettings;
    const dpr = Math.min(window.devicePixelRatio || 1, 2) * gfx.resolutionScale;
    this.ensureRenderTargets(width, height, dpr);
    this.ensureMapBaked(engine.map);

    const renderer = this.renderer;
    const dbg = engine.debugConfig;
    const debugActive = dbg.enabled;
    const freeCam = debugActive && dbg.freeCamEnabled;
    const isFirstPerson = !freeCam && engine.viewMode === 'FIRST_PERSON';
    const ceilVis = this.isCeilingsVisible(engine);
    const renderMode: DebugRenderMode = debugActive ? dbg.renderMode : 'NORMAL';

    const shakeX =
      engine.screenShake > 0 && !freeCam ? (Math.random() - 0.5) * engine.screenShake : 0;
    const shakeY =
      engine.screenShake > 0 && !freeCam ? (Math.random() - 0.5) * engine.screenShake : 0;
    const zoom = freeCam
      ? Math.max(0.25, dbg.freeCamZoom * getViewportResolutionScale(width, height))
      : engine.getEffectiveZoom(width, height);
    let camWorldX = freeCam ? dbg.freeCamX : engine.cameraX - shakeX / zoom;
    let camWorldY = freeCam ? dbg.freeCamY : engine.cameraY - shakeY / zoom;
    const viewCenterX = width / 2 + shakeX;
    const viewCenterY = height / 2 + shakeY;

    const baseFov = gfx.cameraFovDeg ?? DEFAULT_CAMERA_FOV_DEG;
    const basePitch = gfx.cameraPitchDeg ?? DEFAULT_CAMERA_PITCH_DEG;
    const baseYaw = gfx.cameraYawDeg ?? DEFAULT_CAMERA_YAW_DEG;
    const halfW = width / (2 * zoom);
    const halfH = height / (2 * zoom);

    let camZ = 0;
    let cullHalfW = halfW;
    let cullHalfH = halfH;
    let tiltExpand = 1;
    let lookDx = Math.cos(engine.player.angle);
    let lookDy = -Math.sin(engine.player.angle);
    let lookDz = -0.1;
    let eyeZ = 34;
    const activeDeck = engine.getCurrentDeck();
    const renderDeck =
      debugActive && dbg.debugDeckOverride !== 'AUTO' ? dbg.debugDeckOverride : activeDeck;

    if (isFirstPerson) {
      const p = engine.player;
      const fpBaseFov = gfx.cameraFovDeg > 55 ? gfx.cameraFovDeg : 75;
      const fovDeg = THREE.MathUtils.clamp(debugActive ? dbg.cameraFovDeg : fpBaseFov, 55, 100);
      if (this.worldCamera.fov !== fovDeg) {
        this.worldCamera.fov = fovDeg;
      }
      this.worldCamera.near = 1.6;
      this.worldCamera.aspect = width / Math.max(1, height);
      this.worldCamera.far = 5200;

      let eyeX = p.x;
      let eyeY = p.y;
      eyeZ =
        engine.fpEyeZ +
        (engine.screenShake > 0 ? (Math.random() - 0.5) * engine.screenShake * 0.16 : 0);

      if (p.peekingDoorId) {
        const pDoor = engine.map.doors.find((d) => d.id === p.peekingDoorId);
        if (pDoor) {
          const dcx = (pDoor.tx + 0.5) * engine.map.tileSize;
          const dcy = (pDoor.ty + 0.5) * engine.map.tileSize;
          if (pDoor.orientation === 'H') {
            const crossSign = Math.sign(dcy - p.y) || 1;
            eyeX = dcx;
            eyeY = dcy + crossSign * 9;
          } else {
            const crossSign = Math.sign(dcx - p.x) || 1;
            eyeX = dcx + crossSign * 9;
            eyeY = dcy;
          }
        }
      } else if (p.peekingSpotId) {
        eyeX += Math.cos(p.angle) * 6;
        eyeY += Math.sin(p.angle) * 6;
      }

      camWorldX = eyeX;
      camWorldY = eyeY;
      camZ = eyeZ;

      const pitchRadFp = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(engine.fpPitchDeg, -75, 75));
      const cosPitch = Math.cos(pitchRadFp);
      lookDx = Math.cos(p.angle) * cosPitch;
      lookDy = -Math.sin(p.angle) * cosPitch;
      lookDz = Math.sin(pitchRadFp);

      this.worldCamera.position.set(eyeX, -eyeY, eyeZ);
      this.worldCamera.up.set(0, 0, 1);
      this.worldCamera.lookAt(eyeX + lookDx * 120, -eyeY + lookDy * 120, eyeZ + lookDz * 120);
      this.worldCamera.updateProjectionMatrix();

      cullHalfW = 2600;
      cullHalfH = 2600;
    } else {
      const fovDeg = THREE.MathUtils.clamp(debugActive ? dbg.cameraFovDeg : baseFov, 25, 92);
      const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(fovDeg * 0.5));
      const pitchRad = THREE.MathUtils.degToRad(
        THREE.MathUtils.clamp(debugActive ? dbg.cameraPitchDeg : basePitch, 0, 82)
      );
      const yawRad = THREE.MathUtils.degToRad(debugActive ? dbg.cameraYawDeg : baseYaw);

      camZ = halfH / Math.max(0.08, tanHalfFov);
      if (this.worldCamera.fov !== fovDeg) {
        this.worldCamera.fov = fovDeg;
      }
      this.worldCamera.near = 10;
      this.worldCamera.aspect = width / Math.max(1, height);
      this.worldCamera.far = Math.max(4000, camZ * 4.5);
      const orbitR = camZ * Math.sin(pitchRad);
      const orbitZ = camZ * Math.cos(pitchRad);
      this.worldCamera.position.set(
        camWorldX + Math.sin(yawRad) * orbitR,
        -camWorldY - Math.cos(yawRad) * orbitR,
        orbitZ
      );
      this.worldCamera.up.set(-Math.sin(yawRad), Math.cos(yawRad), 0);
      this.worldCamera.lookAt(camWorldX, -camWorldY, 0);
      this.worldCamera.updateProjectionMatrix();

      tiltExpand = pitchRad > 0.01 ? 1 + Math.tan(pitchRad) * 1.45 : 1;
      cullHalfW = halfW * tiltExpand;
      cullHalfH = halfH * tiltExpand;
    }

    if (this.oceanBundle && this.oceanMesh) {
      this.oceanBundle.uTime.value = timeSec;
      this.oceanMesh.position.set(camWorldX, -camWorldY, -45);
      if (isFirstPerson) {
        this.oceanMesh.scale.set(5600, 5600, 1);
      } else {
        const oceanScale = ((camZ + 45) / Math.max(1, camZ)) * Math.max(1, tiltExpand * 1.15);
        this.oceanMesh.scale.set(halfW * 2.5 * oceanScale, halfH * 2.5 * oceanScale, 1);
      }
    }

    const incomingStairId = engine.getBruteIncomingStairDestId();
    const pCur = engine.player;
    const nearDeck2ExteriorSky =
      renderDeck === 'DECK_2' &&
      (this.isExteriorPos(engine.map, 'DECK_2', pCur.x, pCur.y) ||
        Math.hypot(pCur.x - engine.map.lifeboatPos.x, pCur.y - engine.map.lifeboatPos.y) <= 780);
    const moonActive = renderDeck === 'DECK_3' || nearDeck2ExteriorSky;
    const showExteriorSky = moonActive && (isFirstPerson || ceilVis);
    const skyZ = isFirstPerson ? camZ : 0;
    if (this.skyDomeMesh) {
      this.skyDomeMesh.visible = showExteriorSky;
      this.skyDomeMesh.position.set(camWorldX, -camWorldY, skyZ);
    }

    const peekStair =
      engine.player.peekingStairId !== null &&
      engine.player.hidingSpotId === null &&
      engine.player.climbingStairId === null
        ? engine.map.stairwells.find((s) => s.id === engine.player.peekingStairId)
        : undefined;
    const peekDest = peekStair
      ? engine.map.stairwells.find((s) => s.id === peekStair.targetStairId)
      : undefined;

    // Update GPU TSL occlusion grid + lights + sight uniforms
    this.syncShipLightingUniforms(
      engine,
      renderDeck,
      renderMode,
      timeSec,
      width,
      height,
      zoom,
      isFirstPerson,
      lookDx,
      lookDy,
      lookDz,
      eyeZ,
      moonActive,
      incomingStairId
    );

    const activePeekDoorId =
      pCur.peekingDoorId && pCur.hidingSpotId === null ? pCur.peekingDoorId : null;

    const viewCull: ViewCull2D = isFirstPerson
      ? createFirstPersonCull2D(
          camWorldX,
          camWorldY,
          engine.player.angle,
          this.worldCamera.fov,
          this.worldCamera.aspect,
          moonActive
        )
      : createTopDownCull2D(camWorldX, camWorldY, cullHalfW + 140, cullHalfH + 140);

    this.structure3d?.setDebugVisualOptions(
      debugActive && dbg.wireframeStructure,
      debugActive && dbg.hideWallCaps
    );
    this.characters3d?.setDebugWireframe(debugActive && dbg.wireframeStructure);
    this.structure3d?.updateForFrame(
      engine,
      renderDeck,
      camWorldX,
      camWorldY,
      cullHalfW + 140,
      cullHalfH + 140,
      incomingStairId,
      timeSec,
      activePeekDoorId,
      ceilVis,
      isFirstPerson,
      viewCull
    );

    // Optional CPU LoS polygon ONLY when debug overlay showPlayerLos is enabled
    if (debugActive && dbg.showPlayerLos) {
      this.lastPlayerSightPolys = this.computeDebugPlayerSightPolys(
        engine,
        width,
        height,
        zoom,
        isFirstPerson
      );
    } else {
      this.lastPlayerSightPolys = [];
    }

    const tPopulateStart = performance.now();
    this.lastFrameProfile.setupMs = tPopulateStart - tRenderStart;
    this.lastFrameProfile.lightCount = Number(this.shipUniforms.uLightCount.value) || 0;

    // 1. Unified Forward World Pass -> sceneTarget
    this.populateWorldScene(
      engine,
      renderDeck,
      camWorldX,
      camWorldY,
      width,
      height,
      zoom,
      timeSec,
      incomingStairId,
      renderMode,
      moonActive,
      true,
      cullHalfW,
      cullHalfH,
      ceilVis,
      isFirstPerson,
      viewCull
    );

    const tWorldPassStart = performance.now();
    this.lastFrameProfile.populateMs = tWorldPassStart - tPopulateStart;

    renderer.autoClear = true;
    renderer.setClearColor(0x000000, 1);
    renderer.setRenderTarget(this.sceneTarget);
    renderer.render(this.worldScene, this.worldCamera);

    if (!this.isSoftwareGl && this.prewarmedMapRef !== engine.map) {
      this.prewarmedMapRef = engine.map;
      this.prewarmPipelinesAsync(renderer);
    }

    const tPostStart = performance.now();
    this.lastFrameProfile.worldPassMs = tPostStart - tWorldPassStart;

    // 2. Opaque Vignette / Danger / Steam Fog Composite (sceneTarget -> finalTarget)
    this.updateVignetteUniforms(engine, timeSec, renderMode);
    renderer.autoClear = true;
    renderer.setClearColor(0x000000, 1);
    renderer.setRenderTarget(this.finalTarget);
    renderer.render(this.vignetteScene, this.ndcCamera);

    // 3. Post-darkness Perceptual Overlays (Switch LEDs, Stair Beacons, Brute Eyes, Ripples, Halo, Debug)
    this.populatePostScene(
      engine,
      renderDeck,
      width,
      height,
      zoom,
      camWorldX,
      camWorldY,
      timeSec,
      incomingStairId,
      cullHalfW,
      cullHalfH,
      isFirstPerson,
      renderMode
    );
    renderer.autoClear = false;
    renderer.render(this.postScene, this.worldCamera);

    // 4. Optional Circular Stairwell Landing Peek Portal
    this.screenSprites?.beginFrame();
    if (this.portalQuad) this.portalQuad.visible = false;

    if (peekStair && peekDest) {
      this.renderStairPeekPortalPass(
        engine,
        peekStair,
        peekDest,
        viewCenterX,
        viewCenterY,
        zoom,
        width,
        height,
        dpr,
        timeSec,
        renderMode,
        incomingStairId
      );

      // Restore main deck scene state immediately after portal render
      this.syncShipLightingUniforms(
        engine,
        renderDeck,
        renderMode,
        timeSec,
        width,
        height,
        zoom,
        isFirstPerson,
        lookDx,
        lookDy,
        lookDz,
        eyeZ,
        moonActive,
        incomingStairId
      );
      if (this.skyDomeMesh) {
        this.skyDomeMesh.visible = showExteriorSky;
        this.skyDomeMesh.position.set(camWorldX, -camWorldY, skyZ);
      }
      this.structure3d?.updateForFrame(
        engine,
        renderDeck,
        camWorldX,
        camWorldY,
        cullHalfW + 140,
        cullHalfH + 140,
        incomingStairId,
        timeSec,
        activePeekDoorId,
        ceilVis,
        isFirstPerson,
        viewCull
      );
      this.populateWorldScene(
        engine,
        renderDeck,
        camWorldX,
        camWorldY,
        width,
        height,
        zoom,
        timeSec,
        incomingStairId,
        renderMode,
        moonActive,
        true,
        cullHalfW,
        cullHalfH,
        ceilVis,
        isFirstPerson,
        viewCull
      );
    }

    this.screenSprites?.endFrame();
    if (peekStair && peekDest) {
      this.screenCamera.left = 0;
      this.screenCamera.right = width;
      this.screenCamera.top = 0;
      this.screenCamera.bottom = -height;
      this.screenCamera.updateProjectionMatrix();
      renderer.setRenderTarget(this.finalTarget);
      renderer.autoClear = false;
      renderer.render(this.screenOverlayScene, this.screenCamera);
    }

    // 5. First-person Held Activated Glowstick Viewmodel (isolated depth)
    if (
      isFirstPerson &&
      renderMode !== 'LOS_MASK' &&
      renderMode !== 'LIGHT_MASK' &&
      engine.player.hidingSpotId === null &&
      engine.player.peekingDoorId === null &&
      engine.isSelectedGlowstickLit()
    ) {
      this.updateFirstPersonViewmodel(engine, width, height, timeSec);
      renderer.setRenderTarget(this.finalTarget);
      renderer.autoClear = false;
      renderer.clearDepth();
      renderer.render(this.viewmodelScene, this.viewmodelCamera);
    }

    // 6. Half-Float Bloom Extraction & Separable Gaussian Blur
    const bloomActive =
      renderMode === 'NORMAL' && gfx.bloomEnabled && gfx.bloomIntensity > 0.005;
    if (
      bloomActive &&
      this.bloomATarget &&
      this.bloomBTarget &&
      this.bloomExtractBundle &&
      this.bloomBlurHBundle &&
      this.bloomBlurVBundle
    ) {
      renderer.autoClear = true;
      renderer.setClearColor(0x000000, 1);
      renderer.setRenderTarget(this.bloomATarget);
      renderer.render(this.bloomExtractScene, this.ndcCamera);

      renderer.setRenderTarget(this.bloomBTarget);
      renderer.render(this.bloomBlurHScene, this.ndcCamera);

      renderer.setRenderTarget(this.bloomATarget);
      renderer.render(this.bloomBlurVScene, this.ndcCamera);
    }

    // 7. Color Grade + Tone Mapping + HDR + Film Grain -> Canvas
    const hdrActive = isHdrOutputActive(gfx, this.hdrCapabilities, this.isWebGPU);
    if (this.screenBlitBundle) {
      this.syncPostUniforms(this.screenBlitBundle, timeSec, renderMode, bloomActive, hdrActive);
    }
    if (this.readbackBlitBundle) {
      this.syncPostUniforms(this.readbackBlitBundle, timeSec, renderMode, bloomActive, false);
    }

    renderer.autoClear = true;
    renderer.setRenderTarget(null);
    renderer.render(this.blitScene, this.ndcCamera);
    this.lastFrameProfile.postBlitMs = performance.now() - tPostStart;
  }

  private setDeckChunksVisible(deck: ShipDeck): void {
    for (const ch of this.deckChunkMeshes) {
      ch.mesh.visible = ch.deck === deck;
    }
  }

  private populateWorldScene(
    engine: MonstrumGameEngine,
    renderDeck: ShipDeck,
    camX: number,
    camY: number,
    width: number,
    height: number,
    zoom: number,
    timeSec: number,
    incomingStairId: string | null,
    renderMode: DebugRenderMode,
    moonActive: boolean,
    includePlayer: boolean,
    cullHalfW?: number,
    cullHalfH?: number,
    ceilingsVisible = false,
    isFirstPerson = false,
    viewCull?: ViewCull2D
  ): void {
    const sp = this.sprites!;
    const ws = this.worldSpriteBatch!;

    ws.beginFrame();
    this.wakeLines!.beginFrame();

    this.setDeckChunksVisible(renderDeck);

    const ts = engine.map.tileSize;
    const halfW = (cullHalfW ?? width / (2 * zoom)) + 140;
    const halfH = (cullHalfH ?? height / (2 * zoom)) + 140;
    const activeCull = viewCull ?? createTopDownCull2D(camX, camY, halfW, halfH);

    // Hull-hugging sea-foam wake (LoS-gated so LineBasicMaterial never leaks through walls or masks)
    const allowWake =
      renderMode !== 'LOS_MASK' &&
      renderMode !== 'LIGHT_MASK' &&
      (renderMode === 'FULLBRIGHT' ||
        (moonActive &&
          !(engine.player.hidingSpotId !== null && engine.player.peekingSpotId === null)));
    if (this.bakedShip && allowWake) {
      const bounds = engine.map.deckBounds[renderDeck];
      const p = engine.player;
      if (
        camY + halfH >= bounds.y1 * ts - 40 &&
        camY - halfH <= (bounds.y2 + 1) * ts + 40
      ) {
        for (const we of this.bakedShip.wakeEdges) {
          if (we.deck !== renderDeck) continue;
          const minEx = Math.min(we.x1, we.x2);
          const maxEx = Math.max(we.x1, we.x2);
          const minEy = Math.min(we.y1, we.y2);
          const maxEy = Math.max(we.y1, we.y2);
          if (
            maxEx < camX - halfW ||
            minEx > camX + halfW ||
            maxEy < camY - halfH - 25 ||
            minEy > camY + halfH + 25
          ) {
            continue;
          }
          const wave = Math.sin(timeSec * 1.8 + we.phase) * 2.5;
          const midX = (we.x1 + we.x2) * 0.5 + we.nx * (we.midYOffset - wave);
          const midY = (we.y1 + we.y2) * 0.5 + we.ny * (we.midYOffset - wave);
          if (
            renderMode !== 'FULLBRIGHT' &&
            !hasLineOfSight(engine.map, engine.doorsByTile, p.x, p.y, midX, midY)
          ) {
            continue;
          }
          const sx1 = we.x1 + we.nx * wave;
          const sy1 = we.y1 + we.ny * wave;
          const sx2 = we.x2 + we.nx * wave;
          const sy2 = we.y2 + we.ny * wave;
          this.wakeLines!.addSegment(sx1, sy1, midX, midY);
          this.wakeLines!.addSegment(midX, midY, sx2, sy2);
        }
      }
    }

    // 3D Articulated Escape Routes
    this.escapes3d?.updateForFrame(
      engine,
      renderDeck,
      camX,
      camY,
      halfW,
      halfH,
      timeSec,
      activeCull
    );

    // 3D Objects
    this.objects3d?.updateForFrame(
      engine,
      renderDeck,
      camX,
      camY,
      halfW,
      halfH,
      timeSec,
      includePlayer ? engine.raycastTarget : null,
      activeCull
    );

    // Incoming Brute Stairwell warning aura in Top-Down
    if (incomingStairId && !isFirstPerson && renderMode === 'NORMAL') {
      for (const st of engine.map.stairwells) {
        if (st.deck !== renderDeck || st.id !== incomingStairId) continue;
        if (Math.abs(st.x - camX) > halfW || Math.abs(st.y - camY) > halfH) continue;
        const pulse = 0.65 + 0.35 * Math.sin(timeSec * 10);
        ws.place(sp.softDisc, st.x, st.y, {
          scaleX: 72 / sp.softDisc.w,
          scaleY: 72 / sp.softDisc.h,
          tint: 0xff7300,
          opacity: 0.65 * pulse,
          renderOrder: 6,
        });
      }
    }

    // Steam Pipe warning telegraph glow
    if (renderMode === 'NORMAL' || renderMode === 'FULLBRIGHT') {
      for (const pipe of engine.map.steamPipes) {
        if (pipe.deck !== renderDeck || pipe.warningTimer <= 0) continue;
        if (Math.abs(pipe.x - camX) > halfW + 100 || Math.abs(pipe.y - camY) > halfH + 100) {
          continue;
        }
        const wallCx = (pipe.wallTx + 0.5) * ts;
        const wallCy = (pipe.wallTy + 0.5) * ts;
        const edgeX = wallCx + pipe.dirX * (ts * 0.48);
        const edgeY = wallCy + pipe.dirY * (ts * 0.48);
        const wPulse = 0.35 + 0.25 * Math.sin(timeSec * 24);
        ws.place(sp.softDisc, edgeX + pipe.dirX * 10, edgeY + pipe.dirY * 10, {
          scaleX: 52 / sp.softDisc.w,
          scaleY: 52 / sp.softDisc.h,
          tint: 0xfde047,
          opacity: wPulse,
          renderOrder: 7,
        });
      }
    }

    // Particles (filtered to renderDeck bounds, TSL DDA-occluded)
    if (renderMode !== 'LOS_MASK' && renderMode !== 'LIGHT_MASK') {
      const bounds = engine.map.deckBounds[renderDeck];
      const deckMinY = bounds.y1 * ts;
      const deckMaxY = (bounds.y2 + 1) * ts;
      const camQ = isFirstPerson ? this.worldCamera.quaternion : undefined;
      for (const pt of engine.particles) {
        if (pt.y < deckMinY || pt.y > deckMaxY) continue;
        if (Math.abs(pt.x - camX) > halfW || Math.abs(pt.y - camY) > halfH) continue;
        const alpha = Math.max(0, pt.life / pt.maxLife);
        this.setColorFromCss(this.tmpColor, pt.color);
        ws.place(sp.softDisc, pt.x, pt.y, {
          z: isFirstPerson ? 10 : undefined,
          billboardQuaternion: camQ,
          scaleX: (pt.size * 2.2) / sp.softDisc.w,
          scaleY: (pt.size * 2.2) / sp.softDisc.h,
          tint: this.tmpColor.getHex(),
          opacity: alpha,
          renderOrder: 11,
        });
      }
    }

    // Glowing overhead fixture discs inside illuminated rooms (TSL DDA-occluded)
    if (renderMode === 'NORMAL' || renderMode === 'FULLBRIGHT') {
      const fixtureZ = ceilingsVisible ? ts * WALL_HEIGHT_RATIO - 0.12 : 38;
      const fixtureSize = isFirstPerson ? 17 : 20;
      const deckPowered = engine.poweredDecks[renderDeck];
      for (const sw of engine.map.lightSwitches) {
        if (!sw.isOn) continue;
        const swDeck = engine.map.deckGrid[sw.ty]?.[sw.tx] ?? 'DECK_2';
        if (swDeck !== renderDeck) continue;
        const bruteDist = Math.hypot(engine.brute.x - sw.x, engine.brute.y - sw.y);
        const flk = deckPowered
          ? { intensity: 1, sputterAmount: 0 }
          : getRoomLightFlicker(sw.id, timeSec, bruteDist);
        if (flk.intensity < 0.08) continue;
        const fixtures = this.roomFixturesCache.get(sw.id) ?? [{ x: sw.x, y: sw.y, range: 360 }];
        for (const fx of fixtures) {
          if (!isSphereInViewCull2D(fx.x, fx.y, 28, activeCull)) continue;
          ws.place(sp.softDisc, fx.x, fx.y, {
            z: fixtureZ,
            scaleX: fixtureSize / sp.softDisc.w,
            scaleY: fixtureSize / sp.softDisc.h,
            tint: flk.sputterAmount > 0.35 ? 0xe2e8f0 : 0xfff3d1,
            opacity: (isFirstPerson ? 0.34 : 0.42) * Math.min(1, flk.intensity),
            renderOrder: 18,
          });
        }
      }
    }

    // 3D Articulated Player & Brute Characters
    this.characters3d?.updateForFrame(engine, renderDeck, timeSec, includePlayer);

    ws.endFrame();
    this.wakeLines!.endFrame();
  }

  private computeDebugPlayerSightPolys(
    engine: MonstrumGameEngine,
    width: number,
    height: number,
    zoom: number,
    isFirstPerson: boolean
  ): VisibilityVertex[][] {
    const p = engine.player;
    const isHiding = p.hidingSpotId !== null;
    const isPeekingSpot = p.peekingSpotId !== null || engine.debugConfig.forceVentPeek;
    const polys: VisibilityVertex[][] = [];

    if (isHiding && !isPeekingSpot) {
      polys.push(
        computeVisibilityPolygon(engine.map, engine.doorsByTile, p.x, p.y, 0, Math.PI * 2, 34, 28)
      );
    } else if (isHiding && isPeekingSpot) {
      const coneWidth = ((isFirstPerson ? 112 : 60) * Math.PI) / 180;
      polys.push([
        { x: p.x, y: p.y },
        ...computeVisibilityPolygon(
          engine.map,
          engine.doorsByTile,
          p.x,
          p.y,
          p.angle - coneWidth / 2,
          coneWidth,
          460,
          64
        ),
      ]);
    } else {
      const r = isFirstPerson ? 950 : Math.hypot(width / (2 * zoom), height / (2 * zoom)) + 150;
      polys.push(
        computeVisibilityPolygon(engine.map, engine.doorsByTile, p.x, p.y, 0, Math.PI * 2, r, 144)
      );
    }

    if (!isHiding && p.peekingDoorId) {
      const door = engine.map.doors.find(
        (d) => d.id === p.peekingDoorId && !d.isOpen && !d.isBroken
      );
      if (door) {
        const ts = engine.map.tileSize;
        const dcx = (door.tx + 0.5) * ts;
        const dcy = (door.ty + 0.5) * ts;
        const peekAngle = Math.atan2(dcy - p.y, dcx - p.x);
        const crossSign =
          door.orientation === 'H' ? Math.sign(dcy - p.y) || 1 : Math.sign(dcx - p.x) || 1;
        const ox = door.orientation === 'H' ? dcx : dcx + crossSign * 11;
        const oy = door.orientation === 'H' ? dcy + crossSign * 11 : dcy;
        const isLitSide = engine.isDoorFarSideLit(door, p.x, p.y);
        if (isLitSide || p.battery > 0) {
          const coneW = ((isLitSide ? 56 : 44) * Math.PI) / 180;
          polys.push([
            { x: ox, y: oy },
            ...computeVisibilityPolygon(
              engine.map,
              engine.doorsByTile,
              ox,
              oy,
              peekAngle - coneW / 2,
              coneW,
              isLitSide ? 420 : 440,
              44,
              door.ty * engine.map.width + door.tx
            ),
          ]);
        }
      }
    }

    return polys;
  }

  private isWithinVentPeekCone(p: MonstrumGameEngine['player'], tx: number, ty: number): boolean {
    const toTarget = Math.atan2(ty - p.y, tx - p.x);
    let diff = toTarget - p.angle;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    return Math.abs(diff) <= (28 * Math.PI) / 180;
  }

  private populatePostScene(
    engine: MonstrumGameEngine,
    activeDeck: ShipDeck,
    width: number,
    height: number,
    zoom: number,
    camX: number,
    camY: number,
    timeSec: number,
    incomingStairId: string | null,
    cullHalfW: number,
    cullHalfH: number,
    isFirstPerson: boolean,
    renderMode: DebugRenderMode
  ): void {
    const sp = this.sprites!;
    const ps = this.postSprites!;
    ps.beginFrame();
    this.postLinesSlate!.beginFrame();
    this.postLinesCyan!.beginFrame();
    this.postLinesAmber!.beginFrame();
    this.postLinesRose!.beginFrame();
    this.postLinesOrange!.beginFrame();
    this.postLinesEmerald!.beginFrame();
    this.postLinesRed!.beginFrame();
    this.postLinesWhite!.beginFrame();
    this.ringBatch?.beginFrame();
    if (this.bruteFovMesh) this.bruteFovMesh.visible = false;

    const p = engine.player;
    const b = engine.brute;
    const isMaskMode = renderMode === 'LOS_MASK' || renderMode === 'LIGHT_MASK';
    const canSeeOut = !(p.hidingSpotId !== null && p.peekingSpotId === null);

    // 1. Light switch & stairwell beacons (Top-Down / FreeCam floor dots, skipped in mask inspection)
    if (canSeeOut && !isFirstPerson && !isMaskMode) {
      for (const sw of engine.map.lightSwitches) {
        const swDeck = engine.map.deckGrid[sw.ty]?.[sw.tx] ?? 'DECK_2';
        if (swDeck !== activeDeck) continue;
        const dist = Math.hypot(sw.x - p.x, sw.y - p.y);
        if (dist > 460) continue;
        if (p.peekingSpotId !== null && dist > 48 && !this.isWithinVentPeekCone(p, sw.x, sw.y)) {
          continue;
        }
        if (!hasLineOfSightToEntity(engine.map, engine.doorsByTile, p.x, p.y, sw.x, sw.y)) {
          continue;
        }
        const deckPowered = engine.poweredDecks[swDeck];
        const flk = deckPowered
          ? { intensity: 1 }
          : sw.isOn
            ? getRoomLightFlicker(sw.id, timeSec, Math.hypot(b.x - sw.x, b.y - sw.y))
            : { intensity: 1 };
        const color = deckPowered ? 0xfbbf24 : sw.isOn ? 0x34d399 : 0xf59e0b;
        const opacity = deckPowered ? 0.92 : sw.isOn ? 0.4 + 0.55 * flk.intensity : 0.72;
        ps.place(sp.softDisc, sw.x, sw.y, {
          scaleX: 5 / sp.softDisc.w,
          scaleY: 5 / sp.softDisc.h,
          tint: color,
          opacity,
          renderOrder: 0,
        });
      }

      for (const st of engine.map.stairwells) {
        if (st.deck !== activeDeck) continue;
        const dist = Math.hypot(st.x - p.x, st.y - p.y);
        if (dist > 460) continue;
        if (p.peekingSpotId !== null && dist > 48 && !this.isWithinVentPeekCone(p, st.x, st.y)) {
          continue;
        }
        if (!hasLineOfSight(engine.map, engine.doorsByTile, p.x, p.y, st.x, st.y)) continue;
        if (st.id === incomingStairId) {
          const pulse = 0.65 + 0.35 * Math.sin(timeSec * 10);
          ps.place(sp.softDisc, st.x, st.y, {
            scaleX: 64 / sp.softDisc.w,
            scaleY: 64 / sp.softDisc.h,
            tint: 0xff8214,
            opacity: 0.75 * pulse,
            renderOrder: 0,
          });
          ps.place(sp.softDisc, st.x, st.y, {
            scaleX: 8 / sp.softDisc.w,
            scaleY: 8 / sp.softDisc.h,
            tint: 0xffedd5,
            opacity: 1,
            renderOrder: 0,
          });
        } else {
          ps.place(sp.softDisc, st.x, st.y, {
            scaleX: 6 / sp.softDisc.w,
            scaleY: 6 / sp.softDisc.h,
            tint: st.direction === 'DOWN' ? 0x38bdf8 : 0xfbbf24,
            opacity: 0.75,
            renderOrder: 0,
          });
        }
      }
    }

    // 2. Stair climb ring (Top-Down / FreeCam only)
    if (p.climbingStairId && !isFirstPerson && !isMaskMode) {
      const st = engine.map.stairwells.find((s) => s.id === p.climbingStairId);
      if (st) {
        const progress = Math.max(0, Math.min(1, p.climbProgress));
        const ringBatch =
          st.direction === 'DOWN' ? this.postLinesCyan! : this.postLinesAmber!;
        const segs = 28;
        for (let i = 0; i < segs; i++) {
          const a0 = -Math.PI / 2 + (Math.PI * 2 * i) / segs;
          const a1 = -Math.PI / 2 + (Math.PI * 2 * (i + 1)) / segs;
          this.postLinesSlate!.addSegment(
            st.x + Math.cos(a0) * 30,
            st.y + Math.sin(a0) * 30,
            st.x + Math.cos(a1) * 30,
            st.y + Math.sin(a1) * 30
          );
        }
        const activeSegs = Math.max(1, Math.round(segs * progress));
        for (let i = 0; i < activeSegs; i++) {
          const t0 = i / activeSegs;
          const t1 = (i + 1) / activeSegs;
          const a0 = -Math.PI / 2 + Math.PI * 2 * progress * t0;
          const a1 = -Math.PI / 2 + Math.PI * 2 * progress * t1;
          ringBatch.addSegment(
            st.x + Math.cos(a0) * 30,
            st.y + Math.sin(a0) * 30,
            st.x + Math.cos(a1) * 30,
            st.y + Math.sin(a1) * 30
          );
        }
      }
    }

    // 3. Brute visor eyes & furnace core gleam in darkness
    if (renderMode === 'NORMAL' || renderMode === 'LOS_ONLY') {
      this.addBruteEyesPostSprites(engine, activeDeck, timeSec, ps, isFirstPerson);
    }

    // 4. Acoustic ripples (Top-Down / FreeCam only)
    if (!isFirstPerson && !isMaskMode) {
      const ringHalfThick = 0.68 / Math.max(0.75, zoom);
      const ringFeather = 0.52 / Math.max(0.75, zoom);
      for (const r of engine.ripples) {
        this.setColorFromCss(this.tmpColor, r.color);
        this.ringBatch?.addRing(
          r.x,
          r.y,
          r.radius,
          ringHalfThick,
          ringFeather,
          this.tmpColor,
          Math.max(0, r.alpha)
        );
      }
    }

    // 5. Interact halo (Top-Down explicit cursor raycast only; proximity aura has NO visuals)
    const rt = engine.raycastTarget;
    if (
      rt &&
      rt.inReach &&
      rt.hasLos &&
      rt.fromCursorRaycast !== false &&
      !isFirstPerson &&
      !isMaskMode &&
      p.peekingDoorId === null &&
      p.hidingSpotId === null
    ) {
      let tx = rt.hitX;
      let ty = rt.hitY;
      if (rt.kind === 'PICKUP') {
        const wp = engine.worldPickups.find((w) => w.id === Number(rt.targetId));
        if (wp) {
          tx = wp.x;
          ty = wp.y;
        }
      } else if (rt.kind === 'HIDING') {
        const hs = engine.map.hidingSpots.find((h) => h.id === rt.targetId);
        if (hs) {
          tx = hs.x;
          ty = hs.y;
        }
      } else if (rt.kind === 'PAPER_MAP') {
        const pm = engine.map.paperMaps.find((m) => m.id === rt.targetId);
        if (pm) {
          tx = pm.x;
          ty = pm.y;
        }
      } else if (rt.kind === 'FUSE_SOCKET') {
        const fs = engine.map.fuseSockets.find((f) => f.id === rt.targetId);
        if (fs) {
          tx = fs.x;
          ty = fs.y;
        }
      } else if (rt.kind === 'LIGHT_SWITCH') {
        const sw = engine.map.lightSwitches.find((s) => s.id === rt.targetId);
        if (sw) {
          tx = sw.x;
          ty = sw.y;
        }
      } else if (rt.kind === 'STAIRWELL') {
        const st = engine.map.stairwells.find((s) => s.id === rt.targetId);
        if (st) {
          tx = st.x;
          ty = st.y;
        }
      } else if (rt.kind === 'DOOR') {
        const door = engine.map.doors.find((d) => d.id === rt.targetId);
        if (door) {
          tx = (door.tx + 0.5) * engine.map.tileSize;
          ty = (door.ty + 0.5) * engine.map.tileSize;
        }
      } else if (rt.kind === 'ESCAPE_LIFEBOAT') {
        tx = engine.map.lifeboatPos.x;
        ty = engine.map.lifeboatPos.y;
      } else if (rt.kind === 'ESCAPE_HELI' && rt.subTarget !== 'CHAIN') {
        tx = engine.map.heliPos.x;
        ty = engine.map.heliPos.y;
      } else if (rt.kind === 'ESCAPE_SUBMARINE') {
        tx = rt.subTarget === 'LEVER' ? engine.map.submarinePos.leverX : engine.map.submarinePos.x;
        ty = rt.subTarget === 'LEVER' ? engine.map.submarinePos.leverY : engine.map.submarinePos.y;
      }
      const pulse = 16 + Math.sin(timeSec * 6) * 2.5;
      ps.place(sp.softRing, tx, ty, {
        z: 0,
        scaleX: (pulse * 2) / sp.softRing.w,
        scaleY: (pulse * 2) / sp.softRing.h,
        tint: 0xf8fafc,
        opacity: 0.72,
        renderOrder: 2,
      });
    }

    // 6. Debug Overlays
    if (engine.debugConfig.enabled) {
      this.populateDebugOverlays(
        engine,
        activeDeck,
        width,
        height,
        zoom,
        camX,
        camY,
        cullHalfW,
        cullHalfH,
        isFirstPerson
      );
    }

    ps.endFrame();
    this.postLinesSlate!.endFrame();
    this.postLinesCyan!.endFrame();
    this.postLinesAmber!.endFrame();
    this.postLinesRose!.endFrame();
    this.postLinesOrange!.endFrame();
    this.postLinesEmerald!.endFrame();
    this.postLinesRed!.endFrame();
    this.postLinesWhite!.endFrame();
    this.ringBatch?.endFrame();
  }

  private addBruteEyesPostSprites(
    engine: MonstrumGameEngine,
    activeDeck: ShipDeck,
    timeSec: number,
    ps: SpritePool,
    isFirstPerson = false
  ): void {
    const sp = this.sprites!;
    const b = engine.brute;
    const p = engine.player;
    if (b.state === 'STUNNED' || b.stairClimbTimer > 0) return;

    const bTy = Math.floor(b.y / engine.map.tileSize);
    const bounds = engine.map.deckBounds[activeDeck];
    if (bTy < bounds.y1 || bTy > bounds.y2) return;

    const dist = Math.hypot(b.x - p.x, b.y - p.y);
    if (dist > 620) return;
    if (p.hidingSpotId !== null && p.peekingSpotId === null && dist > 48) return;

    let visible = hasLineOfSight(engine.map, engine.doorsByTile, p.x, p.y, b.x, b.y);
    if (visible && p.hidingSpotId !== null && p.peekingSpotId !== null && dist > 48) {
      if (!this.isWithinVentPeekCone(p, b.x, b.y)) visible = false;
    }
    if (!visible && p.peekingDoorId) {
      const door = engine.map.doors.find(
        (d) => d.id === p.peekingDoorId && !d.isOpen && !d.isBroken
      );
      if (door) {
        const dcx = (door.tx + 0.5) * engine.map.tileSize;
        const dcy = (door.ty + 0.5) * engine.map.tileSize;
        const peekAngle = Math.atan2(dcy - p.y, dcx - p.x);
        const ox = dcx + Math.cos(peekAngle) * 14;
        const oy = dcy + Math.sin(peekAngle) * 14;
        const toBrute = Math.atan2(b.y - oy, b.x - ox);
        let angleDiff = toBrute - peekAngle;
        while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
        while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;
        if (
          Math.abs(angleDiff) <= (20 * Math.PI) / 180 &&
          Math.hypot(b.x - ox, b.y - oy) <= 430 &&
          hasLineOfSight(engine.map, engine.doorsByTile, ox, oy, b.x, b.y)
        ) {
          visible = true;
        }
      }
    }
    if (!visible) return;

    const fpOccluders = this.fpOccScratch;
    fpOccluders.length = 0;
    const ceilVis = this.isCeilingsVisible(engine);
    if (isFirstPerson) {
      if (this.structure3d) {
        const sOcc = this.structure3d.getRaycastOccluders(activeDeck, p.x, p.y, 680);
        for (let i = 0; i < sOcc.length; i++) fpOccluders.push(sOcc[i]);
      }
      if (this.objects3d) {
        const oOcc = this.objects3d.getRaycastOccluders(activeDeck, p.x, p.y, 680);
        for (let i = 0; i < oOcc.length; i++) fpOccluders.push(oOcc[i]);
      }
      if (this.escapes3d) {
        const eOcc = this.escapes3d.getRaycastOccluders(activeDeck, p.x, p.y, 680);
        for (let i = 0; i < eOcc.length; i++) fpOccluders.push(eOcc[i]);
      }
    }

    const isChasing = b.state === 'CHASE' || b.state === 'SMASH_DOOR';
    const isStalking = b.state === 'STALK' || b.state === 'CHECK_HIDING';
    const pulse = 0.78 + Math.sin(timeSec * 10) * 0.22;
    const glowR = isChasing ? 24 : isStalking ? 18 : 14;
    const eyeTint = isChasing ? 0xffedd5 : isStalking ? 0xfdba74 : 0xfb923c;
    const camQ = this.worldCamera.quaternion;
    const anchors = this.characters3d?.getBruteGleamAnchors();

    const placeGlow3d = (
      wx: number,
      wy: number,
      wz: number,
      sizeX: number,
      sizeY: number,
      tint: number,
      opacity: number,
      renderOrder: number
    ) => {
      if (isFirstPerson) {
        this.eyeTargetVec.set(wx, -wy, wz);
        this.eyeRayDir.subVectors(this.eyeTargetVec, this.worldCamera.position);
        const dist3d = this.eyeRayDir.length();
        if (dist3d > 2) {
          this.eyeRayDir.divideScalar(dist3d);
          const gridBlocked = traceGrid3DOcclusion(
            engine.map,
            activeDeck,
            ceilVis,
            this.worldCamera.position.x,
            -this.worldCamera.position.y,
            this.worldCamera.position.z,
            this.eyeRayDir.x,
            -this.eyeRayDir.y,
            this.eyeRayDir.z,
            dist3d - 1.5,
            this.upStairTileSet,
            this.gridOccScratch
          );
          if (gridBlocked) {
            return;
          }
          if (fpOccluders.length > 0) {
            this.eyeRaycaster.set(this.worldCamera.position, this.eyeRayDir);
            this.eyeRaycaster.near = 0.5;
            this.eyeRaycaster.far = dist3d - 1.5;
            this.eyeOccScratch.length = 0;
            this.eyeRaycaster.intersectObjects(fpOccluders, false, this.eyeOccScratch);
            if (this.eyeOccScratch.length > 0) {
              return;
            }
          }
        }
      }
      ps.place(sp.softDisc, wx, wy, {
        z: wz,
        billboardQuaternion: camQ,
        scaleX: sizeX / sp.softDisc.w,
        scaleY: sizeY / sp.softDisc.h,
        tint,
        opacity,
        renderOrder,
      });
    };

    if (anchors && anchors.valid) {
      placeGlow3d(
        anchors.browX,
        anchors.browY,
        anchors.browZ,
        glowR * 0.85,
        glowR * 0.65,
        isChasing ? 0xff5500 : isStalking ? 0xfb923c : 0xea580c,
        isChasing ? 0.28 * pulse : isStalking ? 0.2 * pulse : 0.14,
        1
      );
      placeGlow3d(anchors.leftEyeX, anchors.leftEyeY, anchors.leftEyeZ, 4.4, 2.0, eyeTint, 0.92, 2);
      placeGlow3d(anchors.rightEyeX, anchors.rightEyeY, anchors.rightEyeZ, 4.4, 2.0, eyeTint, 0.92, 2);

      placeGlow3d(
        anchors.chestX,
        anchors.chestY,
        anchors.chestZ,
        (isChasing ? 18 : isStalking ? 14 : 11) * (0.94 + 0.06 * pulse),
        (isChasing ? 18 : isStalking ? 14 : 11) * (0.94 + 0.06 * pulse),
        isChasing ? 0xff5500 : isStalking ? 0xea580c : 0xc2410c,
        (isChasing ? 0.28 : isStalking ? 0.19 : 0.12) * pulse,
        1
      );
      placeGlow3d(
        anchors.chestX,
        anchors.chestY,
        anchors.chestZ,
        isChasing ? 7.5 : isStalking ? 6.0 : 4.6,
        isChasing ? 6.5 : isStalking ? 5.2 : 4.0,
        isChasing ? 0xfdba74 : 0xf97316,
        (isChasing ? 0.48 : isStalking ? 0.34 : 0.22) * pulse,
        2
      );
    } else {
      const cos = Math.cos(b.angle);
      const sin = Math.sin(b.angle);
      placeGlow3d(
        b.x + 12 * cos,
        b.y + 12 * sin,
        36,
        glowR * 1.1,
        glowR * 0.9,
        isChasing ? 0xff5500 : isStalking ? 0xfb923c : 0xf97316,
        isChasing ? 0.38 * pulse : isStalking ? 0.28 * pulse : 0.2,
        1
      );
      placeGlow3d(
        b.x + 12.5 * cos - -3.5 * sin,
        b.y + 12.5 * sin + -3.5 * cos,
        36,
        4.4,
        2.0,
        eyeTint,
        0.92,
        2
      );
      placeGlow3d(
        b.x + 12.5 * cos - 3.5 * sin,
        b.y + 12.5 * sin + 3.5 * cos,
        36,
        4.4,
        2.0,
        eyeTint,
        0.92,
        2
      );
    }
  }

  private populateDebugOverlays(
    engine: MonstrumGameEngine,
    renderDeck: ShipDeck,
    _width: number,
    _height: number,
    _zoom: number,
    camX: number,
    camY: number,
    cullHalfW: number,
    cullHalfH: number,
    isFirstPerson = false
  ): void {
    const cfg = engine.debugConfig;
    const halfW = cullHalfW + 80;
    const halfH = cullHalfH + 80;
    const camQ = isFirstPerson ? this.worldCamera.quaternion : undefined;
    const fpOccluders = this.fpOccScratch;
    fpOccluders.length = 0;
    const ceilVis = this.isCeilingsVisible(engine);
    if (isFirstPerson) {
      const p = engine.player;
      const scanRange = Math.max(460, cullHalfW, cullHalfH);
      if (this.structure3d) {
        const sOcc = this.structure3d.getRaycastOccluders(renderDeck, p.x, p.y, scanRange);
        for (let i = 0; i < sOcc.length; i++) fpOccluders.push(sOcc[i]);
      }
      if (this.objects3d) {
        const oOcc = this.objects3d.getRaycastOccluders(renderDeck, p.x, p.y, scanRange);
        for (let i = 0; i < oOcc.length; i++) fpOccluders.push(oOcc[i]);
      }
      if (this.escapes3d) {
        const eOcc = this.escapes3d.getRaycastOccluders(renderDeck, p.x, p.y, scanRange);
        for (let i = 0; i < eOcc.length; i++) fpOccluders.push(eOcc[i]);
      }
    }
    const isFpPointVisible = (wx: number, wy: number, wz: number): boolean => {
      if (!isFirstPerson) return true;
      this.eyeTargetVec.set(wx, -wy, wz);
      this.eyeRayDir.subVectors(this.eyeTargetVec, this.worldCamera.position);
      const dist3d = this.eyeRayDir.length();
      if (dist3d <= 2) return true;
      this.eyeRayDir.divideScalar(dist3d);
      const gridBlocked = traceGrid3DOcclusion(
        engine.map,
        renderDeck,
        ceilVis,
        this.worldCamera.position.x,
        -this.worldCamera.position.y,
        this.worldCamera.position.z,
        this.eyeRayDir.x,
        -this.eyeRayDir.y,
        this.eyeRayDir.z,
        dist3d - 1.5,
        this.upStairTileSet,
        this.gridOccScratch
      );
      if (gridBlocked) return false;
      if (fpOccluders.length === 0) return true;
      this.eyeRaycaster.set(this.worldCamera.position, this.eyeRayDir);
      this.eyeRaycaster.near = 0.5;
      this.eyeRaycaster.far = dist3d - 1.5;
      this.eyeOccScratch.length = 0;
      this.eyeRaycaster.intersectObjects(fpOccluders, false, this.eyeOccScratch);
      return this.eyeOccScratch.length === 0;
    };

    if (cfg.showWallSegments) {
      const segs = getLocalOccluders(
        engine.map,
        engine.doorsByTile,
        camX - halfW,
        camY - halfH,
        camX + halfW,
        camY + halfH
      );
      for (const s of segs) {
        if (s.kind === 'DOOR') {
          this.postLinesAmber!.addSegment(s.x1, s.y1, s.x2, s.y2);
        } else {
          this.postLinesRose!.addSegment(s.x1, s.y1, s.x2, s.y2);
        }
      }
    }

    if (cfg.showPlayerLos) {
      for (const poly of this.lastPlayerSightPolys) {
        this.postLinesCyan!.addPolyLoop(poly);
      }
    }

    if (cfg.showBruteFov) {
      const b = engine.brute;
      const senses = getSensesProfile(engine.difficulty, engine.bruteTuning);
      const halfFovRad = (senses.halfFovDeg * Math.PI) / 180;
      const fovRange = 345 * senses.sightMult;
      const arcPts: Array<{ x: number; y: number }> = [];
      const steps = 28;
      for (let i = 0; i <= steps; i++) {
        const a = b.angle - halfFovRad + (2 * halfFovRad * i) / steps;
        arcPts.push({ x: b.x + Math.cos(a) * fovRange, y: b.y + Math.sin(a) * fovRange });
      }
      if (this.bruteFovGeom && this.bruteFovMesh) {
        let idx = 0;
        for (let i = 0; i < steps; i++) {
          const p0 = arcPts[i];
          const p1 = arcPts[i + 1];
          this.bruteFovPosArr[idx++] = b.x;
          this.bruteFovPosArr[idx++] = -b.y;
          this.bruteFovPosArr[idx++] = 0.2;
          this.bruteFovPosArr[idx++] = p0.x;
          this.bruteFovPosArr[idx++] = -p0.y;
          this.bruteFovPosArr[idx++] = 0.2;
          this.bruteFovPosArr[idx++] = p1.x;
          this.bruteFovPosArr[idx++] = -p1.y;
          this.bruteFovPosArr[idx++] = 0.2;
        }
        const posAttr = this.bruteFovGeom.getAttribute('position') as THREE.BufferAttribute;
        posAttr.needsUpdate = true;
        this.bruteFovGeom.setDrawRange(0, steps * 3);
        this.bruteFovMesh.visible = true;
      }

      this.postLinesOrange!.addSegment(b.x, b.y, arcPts[0].x, arcPts[0].y);
      this.postLinesOrange!.addSegment(b.x, b.y, arcPts[arcPts.length - 1].x, arcPts[arcPts.length - 1].y);
      for (let i = 0; i < arcPts.length - 1; i++) {
        this.postLinesOrange!.addSegment(arcPts[i].x, arcPts[i].y, arcPts[i + 1].x, arcPts[i + 1].y);
      }

      if (b.path.length > 0) {
        const ts = engine.map.tileSize;
        let px = b.x;
        let py = b.y;
        for (const wp of b.path) {
          const nx = (wp.tx + 0.5) * ts;
          const ny = (wp.ty + 0.5) * ts;
          this.postLinesOrange!.addDashedSegment(px, py, nx, ny, 5, 4);
          px = nx;
          py = ny;
        }
      }

      if (b.currentInspectSpotId) {
        const spot = engine.map.hidingSpots.find((s) => s.id === b.currentInspectSpotId);
        if (spot) {
          this.postLinesRed!.addRect(spot.x - 18, spot.y - 18, 36, 36);
        }
      }
    }

    if (cfg.showStructureGizmos) {
      const ts = engine.map.tileSize;
      const bounds = engine.map.deckBounds[renderDeck];
      for (const door of engine.map.doors) {
        if (door.ty < bounds.y1 || door.ty > bounds.y2) continue;
        const cx = (door.tx + 0.5) * ts;
        const cy = (door.ty + 0.5) * ts;
        if (Math.abs(cx - camX) > halfW || Math.abs(cy - camY) > halfH) continue;

        const tileX = door.tx * ts;
        const tileY = door.ty * ts;
        const lineBatch = door.isBroken
          ? this.postLinesRed!
          : door.isLocked
            ? this.postLinesRose!
            : door.isWatertight
              ? this.postLinesCyan!
              : this.postLinesEmerald!;
        lineBatch.addRect(tileX + 0.5, tileY + 0.5, ts - 1, ts - 1);

        if (door.orientation === 'H') {
          this.postLinesWhite!.addSegment(tileX + 4, cy, tileX + ts - 4, cy);
        } else {
          this.postLinesWhite!.addSegment(cx, tileY + 4, cx, tileY + ts - 4);
        }

        const leafW = ts - 8;
        const hingeX = door.orientation === 'H' ? cx - ts / 2 + 4 : cx;
        const hingeY = door.orientation === 'H' ? cy : cy - ts / 2 + 4;
        const closedAng = door.orientation === 'H' ? 0 : Math.PI / 2;
        const openAng = closedAng - 1.38;
        for (let s = 0; s < 10; s++) {
          const a0 = closedAng + ((openAng - closedAng) * s) / 10;
          const a1 = closedAng + ((openAng - closedAng) * (s + 1)) / 10;
          this.postLinesAmber!.addSegment(
            hingeX + Math.cos(a0) * leafW,
            hingeY + Math.sin(a0) * leafW,
            hingeX + Math.cos(a1) * leafW,
            hingeY + Math.sin(a1) * leafW
          );
        }

        const kindTag = door.isBroken
          ? 'BRK'
          : door.isLocked
            ? 'LCK'
            : door.isWatertight
              ? 'WTR'
              : 'NRM';
        const badgeText = `${door.orientation}·${kindTag}`;
        const badge = this.getTextBadge(`gizmo:d:${badgeText}`, badgeText, {
          font: '700 9px "JetBrains Mono", monospace',
          textColor: '#f8fafc',
          bgColor: 'rgba(2, 6, 23, 0.86)',
          borderColor:
            door.isBroken ? '#ef4444' : door.isLocked ? '#f43f5e' : door.isWatertight ? '#38bdf8' : '#34d399',
          padX: 4,
          height: 14,
        });
        if (!isFirstPerson || isFpPointVisible(cx, cy, 24)) {
          this.postSprites!.place(badge, cx, isFirstPerson ? cy : cy - ts * 0.5 - 8, {
            z: isFirstPerson ? 24 : undefined,
            billboardQuaternion: camQ,
            renderOrder: 6,
          });
        }
      }

      for (const st of engine.map.stairwells) {
        if (st.deck !== renderDeck) continue;
        if (Math.abs(st.x - camX) > halfW || Math.abs(st.y - camY) > halfH) continue;
        const tileX = st.tx * ts;
        const tileY = st.ty * ts;
        const stLines = st.direction === 'DOWN' ? this.postLinesCyan! : this.postLinesAmber!;
        stLines.addRect(tileX + 0.5, tileY + 0.5, ts - 1, ts - 1);

        const rotZ = this.structure3d?.getStairRotation(st.id) ?? 0;
        const inX = -Math.sin(rotZ);
        const inY = -Math.cos(rotZ);
        const startX = st.x - inX * 28;
        const startY = st.y - inY * 28;
        const endX = st.x + inX * 14;
        const endY = st.y + inY * 14;
        this.postLinesWhite!.addSegment(startX, startY, endX, endY);
        const px = -inY * 6;
        const py = inX * 6;
        this.postLinesWhite!.addSegment(endX, endY, endX - inX * 7 + px, endY - inY * 7 + py);
        this.postLinesWhite!.addSegment(endX, endY, endX - inX * 7 - px, endY - inY * 7 - py);

        const stText = st.direction === 'DOWN' ? '↓ DN' : '↑ UP';
        const stBadge = this.getTextBadge(`gizmo:st:${stText}`, stText, {
          font: '700 9px "JetBrains Mono", monospace',
          textColor: '#f8fafc',
          bgColor: 'rgba(2, 6, 23, 0.88)',
          borderColor: st.direction === 'DOWN' ? '#38bdf8' : '#fbbf24',
          padX: 4,
          height: 14,
        });
        if (!isFirstPerson || isFpPointVisible(st.x, st.y, 24)) {
          this.postSprites!.place(stBadge, st.x, isFirstPerson ? st.y : st.y - ts * 0.5 - 8, {
            z: isFirstPerson ? 24 : undefined,
            billboardQuaternion: camQ,
            renderOrder: 6,
          });
        }
      }
    }

    if (cfg.showBlackProbes && engine.debugProbePoints.length > 0) {
      for (let idx = 0; idx < engine.debugProbePoints.length; idx++) {
        const pt = engine.debugProbePoints[idx];
        if (isFirstPerson && !isFpPointVisible(pt.x, pt.y, 12)) {
          continue;
        }
        this.postLinesEmerald!.addSegment(pt.x - 9, pt.y, pt.x - 4, pt.y);
        this.postLinesEmerald!.addSegment(pt.x + 4, pt.y, pt.x + 9, pt.y);
        this.postLinesEmerald!.addSegment(pt.x, pt.y - 9, pt.x, pt.y - 4);
        this.postLinesEmerald!.addSegment(pt.x, pt.y + 4, pt.x, pt.y + 9);
        const labelOffsetY = idx % 2 === 0 ? -16 : 16;
        const badge = this.getTextBadge(`probe:${pt.label}`, pt.label, {
          font: '600 10px "JetBrains Mono", monospace',
          textColor: 'rgba(148, 163, 184, 0.95)',
          padX: 4,
          height: 14,
        });
        this.postSprites!.place(badge, pt.x, isFirstPerson ? pt.y : pt.y + labelOffsetY, {
          z: isFirstPerson ? 14 : undefined,
          billboardQuaternion: camQ,
          renderOrder: 6,
        });
      }
    }
  }

  private renderStairPeekPortalPass(
    engine: MonstrumGameEngine,
    st: MonstrumGameEngine['map']['stairwells'][number],
    dest: MonstrumGameEngine['map']['stairwells'][number],
    viewCenterX: number,
    viewCenterY: number,
    zoom: number,
    width: number,
    height: number,
    dpr: number,
    timeSec: number,
    renderMode: DebugRenderMode,
    incomingStairId: string | null
  ): void {
    const renderer = this.renderer!;
    const sp = this.sprites!;
    const rawPortalX =
      engine.viewMode === 'FIRST_PERSON' ? width * 0.5 : viewCenterX + (st.x - engine.cameraX) * zoom;
    const rawPortalY =
      engine.viewMode === 'FIRST_PERSON' ? height * 0.5 : viewCenterY + (st.y - engine.cameraY) * zoom;
    const portalRadius = Math.max(145, Math.min(280, Math.round(200 * zoom)));
    const margin = portalRadius + 16;
    const portalX = Math.max(margin, Math.min(width - margin, rawPortalX));
    const portalY = Math.max(margin, Math.min(height - margin, rawPortalY));
    const viewWorldRadius = portalRadius / zoom;
    const peekRange = Math.min(600, viewWorldRadius + 28);

    if (this.skyDomeMesh) this.skyDomeMesh.visible = false;

    this.ensurePortalTargets(portalRadius * 2 * dpr);

    // 1. Setup portalCamera for destination stairwell
    const activeFov = CAMERA_FOV_DEG;
    const portalTanHalfFov = Math.max(0.08, Math.tan(THREE.MathUtils.degToRad(activeFov * 0.5)));
    if (this.portalCamera.fov !== activeFov) {
      this.portalCamera.fov = activeFov;
    }
    const portalCamZ = viewWorldRadius / portalTanHalfFov;
    this.portalCamera.aspect = 1;
    this.portalCamera.far = Math.max(4000, portalCamZ * 4.5);
    this.portalCamera.position.set(dest.x, -dest.y, portalCamZ);
    this.portalCamera.lookAt(dest.x, -dest.y, 0);
    this.portalCamera.updateProjectionMatrix();

    // 2. Reconfigure TSL lighting & scene to destination deck/position
    const destMoon = dest.deck === 'DECK_3';
    this.syncShipLightingUniforms(
      engine,
      dest.deck,
      renderMode,
      timeSec,
      portalRadius * 2,
      portalRadius * 2,
      zoom,
      false,
      1,
      0,
      -0.15,
      34,
      destMoon,
      incomingStairId,
      { x: dest.x, y: dest.y }
    );

    this.structure3d?.updateForFrame(
      engine,
      dest.deck,
      dest.x,
      dest.y,
      viewWorldRadius + 140,
      viewWorldRadius + 140,
      incomingStairId,
      timeSec,
      null,
      false,
      false
    );

    this.populateWorldScene(
      engine,
      dest.deck,
      dest.x,
      dest.y,
      portalRadius * 2,
      portalRadius * 2,
      zoom,
      timeSec,
      incomingStairId,
      renderMode,
      destMoon,
      false,
      viewWorldRadius + 140,
      viewWorldRadius + 140,
      false,
      false
    );

    renderer.autoClear = true;
    renderer.setClearColor(0x000000, 1);
    renderer.setRenderTarget(this.portalTarget);
    renderer.render(this.worldScene, this.portalCamera);

    // 3. Configure circular portal quad in screenOverlayScene
    if (this.portalBundle && this.portalQuad) {
      this.portalBundle.uAccentColor.value.setHex(
        st.direction === 'DOWN' ? 0x38bdf8 : 0xfbbf24
      );
      this.portalBundle.uPixelSpan.value = portalRadius * 2;
      this.portalQuad.position.set(portalX, -portalY, 0);
      this.portalQuad.scale.set(portalRadius * 2, portalRadius * 2, 1);
      this.portalQuad.visible = true;
    }

    // 4. Destination Switch LEDs & Brute Eyes in screenOverlayScene
    const ss = this.screenSprites!;
    for (const sw of engine.map.lightSwitches) {
      if ((engine.map.deckGrid[sw.ty]?.[sw.tx] ?? 'DECK_2') !== dest.deck) continue;
      const sx = portalX + (sw.x - dest.x) * zoom;
      const sy = portalY + (sw.y - dest.y) * zoom;
      if (Math.hypot(sx - portalX, sy - portalY) >= portalRadius - 8) continue;
      if (
        Math.hypot(sw.x - dest.x, sw.y - dest.y) <= peekRange &&
        hasLineOfSightToEntity(engine.map, engine.doorsByTile, dest.x, dest.y, sw.x, sw.y)
      ) {
        ss.place(sp.softDisc, sx, sy, {
          scaleX: (5 * zoom) / sp.softDisc.w,
          scaleY: (5 * zoom) / sp.softDisc.h,
          tint: sw.isOn ? 0x34d399 : 0xf59e0b,
          opacity: sw.isOn ? 0.9 : 0.85,
          renderOrder: 1,
        });
      }
    }

    const b = engine.brute;
    const bDist = Math.hypot(b.x - dest.x, b.y - dest.y);
    const bInView =
      b.stairClimbTimer <= 0 &&
      bDist <= peekRange + 28 &&
      hasLineOfSight(engine.map, engine.doorsByTile, dest.x, dest.y, b.x, b.y);
    if (bInView && b.state !== 'STUNNED') {
      const isChasing = b.state === 'CHASE' || b.state === 'SMASH_DOOR';
      const isStalking = b.state === 'STALK' || b.state === 'CHECK_HIDING';
      const pulse = 0.78 + Math.sin(timeSec * 10) * 0.22;
      const anchors = this.characters3d?.getBruteGleamAnchors();
      const placePortal3d = (
        wx: number,
        wy: number,
        wz: number,
        sz: number,
        tint: number,
        op: number,
        ro = 1
      ) => {
        this.tmpVec3.set(wx, -wy, wz).project(this.portalCamera);
        const sx = portalX + this.tmpVec3.x * portalRadius;
        const sy = portalY - this.tmpVec3.y * portalRadius;
        if (Math.hypot(sx - portalX, sy - portalY) < portalRadius - 8) {
          ss.place(sp.softDisc, sx, sy, {
            scaleX: (sz * zoom) / sp.softDisc.w,
            scaleY: (sz * zoom) / sp.softDisc.h,
            tint,
            opacity: op,
            renderOrder: ro,
          });
        }
      };

      if (anchors && anchors.valid) {
        placePortal3d(
          anchors.browX,
          anchors.browY,
          anchors.browZ,
          isChasing ? 24 : isStalking ? 18 : 14,
          isChasing ? 0xff5500 : 0xf97316,
          (isChasing ? 0.28 : 0.18) * pulse,
          1
        );
        const eyeTint = isChasing ? 0xffedd5 : 0xfdba74;
        placePortal3d(anchors.leftEyeX, anchors.leftEyeY, anchors.leftEyeZ, 3.6, eyeTint, 0.92, 2);
        placePortal3d(anchors.rightEyeX, anchors.rightEyeY, anchors.rightEyeZ, 3.6, eyeTint, 0.92, 2);
        placePortal3d(
          anchors.chestX,
          anchors.chestY,
          anchors.chestZ,
          isChasing ? 14 : 10,
          isChasing ? 0xff5500 : 0xea580c,
          (isChasing ? 0.28 : 0.15) * pulse,
          1
        );
      } else {
        const cos = Math.cos(b.angle);
        const sin = Math.sin(b.angle);
        placePortal3d(
          b.x + 12 * cos,
          b.y + 12 * sin,
          38,
          isChasing ? 60 : 42,
          isChasing ? 0xff5500 : 0xf97316,
          isChasing ? 0.72 : 0.45,
          1
        );
        placePortal3d(
          b.x + 12.5 * cos - -3.5 * sin,
          b.y + 12.5 * sin + -3.5 * cos,
          38,
          5,
          isChasing ? 0xffedd5 : 0xfdba74,
          1,
          2
        );
        placePortal3d(
          b.x + 12.5 * cos - 3.5 * sin,
          b.y + 12.5 * sin + 3.5 * cos,
          38,
          5,
          isChasing ? 0xffedd5 : 0xfdba74,
          1,
          2
        );
      }
    }

    // 5. Header badge just above portal rim
    const badgeText = `${getDeckLabel(dest.deck).toUpperCase()} · ${dest.room.toUpperCase()}`;
    const accentHex = st.direction === 'DOWN' ? '#38bdf8' : '#fbbf24';
    const badge = this.getTextBadge(`portal:${badgeText}:${accentHex}`, badgeText, {
      font: '600 11px "JetBrains Mono", monospace',
      textColor: '#f8fafc',
      bgColor: 'rgba(7, 10, 15, 0.94)',
      borderColor: accentHex,
      padX: 9,
      height: 22,
    });
    const boxY = Math.max(8, portalY - portalRadius - 14);
    ss.place(badge, portalX, boxY + badge.h * 0.5, { renderOrder: 2 });
  }

  private updateVignetteUniforms(
    engine: MonstrumGameEngine,
    timeSec: number,
    renderMode: DebugRenderMode
  ): void {
    if (!this.vignetteBundle) return;
    const bruteDist = engine.getEffectiveBruteDistance();
    const isChasing = engine.brute.state === 'CHASE' || engine.brute.state === 'SMASH_DOOR';
    const ts = engine.map.tileSize;
    const bTx = Math.max(0, Math.min(engine.map.width - 1, Math.floor(engine.brute.x / ts)));
    const bTy = Math.max(0, Math.min(engine.map.height - 1, Math.floor(engine.brute.y / ts)));
    const sameDeck = (engine.map.deckGrid[bTy]?.[bTx] ?? 'DECK_2') === engine.getCurrentDeck();
    const prox = Math.max(0, 1 - bruteDist / 450);
    const chaseProx = Math.max(0, 1 - bruteDist / 840);
    const deckScale = sameDeck ? 1.0 : 0.35;
    const redBoost = isChasing
      ? chaseProx > 0.04
        ? (0.06 + 0.22 * chaseProx + Math.sin(timeSec * 10) * (0.02 + 0.05 * chaseProx)) * deckScale
        : 0
      : prox > 0.25
        ? (prox - 0.25) * 0.22 * deckScale
        : 0;

    this.vignetteBundle.uTime.value = timeSec;
    this.vignetteBundle.uSteamAlpha.value = engine.player.steamFogAlpha;
    this.vignetteBundle.uDangerAlpha.value = redBoost;
    this.vignetteBundle.uSpotFlash.value = engine.spotFlashAlpha;
    this.vignetteBundle.uEdgeIntensity.value = this.graphicsSettings.vignetteIntensity;
    this.vignetteBundle.uDarknessAlpha.value = 0.42;
    this.vignetteBundle.uBypass.value = renderMode === 'NORMAL' ? 0 : 1;
  }

  private enqueueReadback<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.readbackQueue.then(fn, fn);
    this.readbackQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  public async probePixelsAsync(engine: MonstrumGameEngine): Promise<ProbeReading[]> {
    if (
      !this.initialized ||
      !this.renderer ||
      !this.probeTarget ||
      !this.readbackBlitBundle ||
      engine.debugProbePoints.length === 0
    ) {
      return [];
    }

    return this.enqueueReadback(async () => {
      if (this.disposed || !this.initialized || !this.renderer || !this.probeTarget) {
        return [];
      }
      const renderer = this.renderer;
      renderer.autoClear = true;
      renderer.setRenderTarget(this.probeTarget);
      renderer.render(this.readbackScene, this.ndcCamera);
      renderer.setRenderTarget(null);

      const pw = this.probeTarget.width;
      const ph = this.probeTarget.height;
      const w = this.lastScreenWidth;
      const h = this.lastScreenHeight;
      const dprX = pw / Math.max(1, w);
      const dprY = ph / Math.max(1, h);
      const results: ProbeReading[] = [];

      this.worldCamera.updateMatrixWorld();
      for (const pt of engine.debugProbePoints) {
        this.tmpVec3.set(pt.x, -pt.y, 0).project(this.worldCamera);
        const sx = (this.tmpVec3.x * 0.5 + 0.5) * w;
        const sy = (-this.tmpVec3.y * 0.5 + 0.5) * h;
        const px = Math.round(sx * dprX);
        const py = Math.round(sy * dprY);
        if (px < 0 || py < 0 || px >= pw || py >= ph) continue;

        const readY = this.isWebGPU ? py : ph - 1 - py;
        const data = await renderer.readRenderTargetPixelsAsync(
          this.probeTarget,
          px,
          readY,
          1,
          1
        );
        const r = data[0] ?? 0;
        const g = data[1] ?? 0;
        const b = data[2] ?? 0;
        results.push({
          label: pt.label,
          r,
          g,
          b,
          isPureBlack: r === 0 && g === 0 && b === 0,
        });
      }

      return results;
    });
  }

  public async capturePngDataUrlAsync(): Promise<string | null> {
    if (!this.initialized || !this.renderer || !this.probeTarget || !this.readbackBlitBundle) {
      return null;
    }
    return this.enqueueReadback(async () => {
      if (this.disposed || !this.initialized || !this.renderer || !this.probeTarget) {
        return null;
      }
      const renderer = this.renderer;
      renderer.autoClear = true;
      renderer.setRenderTarget(this.probeTarget);
      renderer.render(this.readbackScene, this.ndcCamera);
      renderer.setRenderTarget(null);

      const pw = this.probeTarget.width;
      const ph = this.probeTarget.height;
      const raw = await renderer.readRenderTargetPixelsAsync(this.probeTarget, 0, 0, pw, ph);
      const bytes = new Uint8ClampedArray(pw * ph * 4);
      const src = new Uint8Array(raw.buffer, raw.byteOffset, Math.min(raw.byteLength, bytes.length));

      if (this.isWebGPU) {
        bytes.set(src);
      } else {
        const rowBytes = pw * 4;
        for (let y = 0; y < ph; y++) {
          const srcRow = (ph - 1 - y) * rowBytes;
          const dstRow = y * rowBytes;
          bytes.set(src.subarray(srcRow, srcRow + rowBytes), dstRow);
        }
      }

      const outCanvas = document.createElement('canvas');
      outCanvas.width = pw;
      outCanvas.height = ph;
      const ctx = outCanvas.getContext('2d');
      if (!ctx) return null;
      ctx.putImageData(new ImageData(bytes, pw, ph), 0, 0);
      return outCanvas.toDataURL('image/png');
    });
  }

  public dispose(): void {
    this.disposed = true;
    this.initialized = false;

    this.structure3d?.dispose();
    this.structure3d = null;
    this.characters3d?.dispose();
    this.characters3d = null;
    this.objects3d?.dispose();
    this.objects3d = null;
    this.escapes3d?.dispose();
    this.escapes3d = null;
    this.occGrid?.dispose();
    this.occGrid = null;
    this.lightPacker?.dispose();
    this.lightPacker = null;

    for (const ch of this.deckChunkMeshes) {
      this.worldScene.remove(ch.mesh);
      ch.geom.dispose();
      ch.bundle.material.dispose();
    }
    this.deckChunkMeshes = [];
    this.bakedShip?.dispose();
    this.bakedShip = null;
    this.bakedMapRef = null;

    this.sprites?.dispose();
    this.sprites = null;

    for (const entry of this.textBadgeCache.values()) {
      entry.texture.dispose();
    }
    this.textBadgeCache.clear();

    this.worldSpriteBatch?.dispose();
    this.worldSpriteBatch = null;
    this.postSprites?.dispose();
    this.screenSprites?.dispose();

    this.wakeLines?.dispose();
    this.postLinesSlate?.dispose();
    this.postLinesCyan?.dispose();
    this.postLinesAmber?.dispose();
    this.postLinesRose?.dispose();
    this.postLinesOrange?.dispose();
    this.postLinesEmerald?.dispose();
    this.postLinesRed?.dispose();
    this.postLinesWhite?.dispose();
    this.ringBatch?.dispose();
    this.ringBatch = null;

    if (this.bruteFovMesh) {
      this.postScene.remove(this.bruteFovMesh);
      this.bruteFovMesh = null;
    }
    this.bruteFovGeom?.dispose();
    this.bruteFovGeom = null;
    this.bruteFovMat?.dispose();
    this.bruteFovMat = null;

    this.sceneTarget?.dispose();
    this.finalTarget?.dispose();
    this.bloomATarget?.dispose();
    this.bloomBTarget?.dispose();
    this.probeTarget?.dispose();
    this.portalTarget?.dispose();
    this.emptyBlackTex.dispose();

    this.oceanBundle?.material.dispose();
    this.skyDomeMesh?.geometry.dispose();
    this.skyDomeMat?.dispose();
    this.vignetteBundle?.material.dispose();
    this.portalBundle?.material.dispose();
    this.bloomExtractBundle?.material.dispose();
    this.bloomBlurHBundle?.material.dispose();
    this.bloomBlurVBundle?.material.dispose();
    this.screenBlitBundle?.material.dispose();
    this.readbackBlitBundle?.material.dispose();

    this.unitQuadGeom.dispose();
    this.ndcQuadGeom.dispose();

    if (this.vmGlowstickRoot) {
      this.viewmodelScene.remove(this.vmGlowstickRoot);
      this.vmGlowstickRoot = null;
    }
    for (const g of this.vmGeoms) g.dispose();
    this.vmGeoms = [];
    for (const m of this.vmMaterials) m.dispose();
    this.vmMaterials = [];
    this.vmGlowstickAuraTex?.dispose();
    this.vmGlowstickAuraTex = null;

    this.renderer?.dispose();
    this.renderer = null;
  }
}

export function getRoomGuidanceLabel(room: RoomName): string {
  switch (room) {
    case 'Lifeboat Davit':
      return 'Deck 2 Lifeboat Davit';
    case 'Helideck':
      return 'Deck 3 Stern Helideck';
    case 'Submarine Bay':
      return 'Deck 1 Submarine Bay';
    default:
      return room;
  }
}
