import * as THREE from 'three/webgpu';
import { MonstrumGameEngine } from './engine';
import { isTileWalkable } from './mapGen';
import { createTopDownCull2D, isSphereInViewCull2D, ViewCull2D } from './threeCull';
import { mergeGeometries, MergeGeometryPart } from './threeGeometryMerge';
import { Item3DLibrary } from './threeItems';
import {
  createShadedCharacterMaterial,
  createShipWorldMaterial,
  ShadedCharacterMaterialBundle,
  ShipLightingUniforms,
  ShipWorldMaterialBundle,
} from './threeTsl';
import {
  Container,
  ContainerType,
  FuseSocket,
  HidingSpot,
  ItemId,
  PaperMapStand,
  RaycastInteractTarget,
  RoomLightSwitch,
  ShipDeck,
  ShipMap,
  ShipProp,
  SteamPipe,
} from './types';

const OBJ_COLORS = {
  steelDark: 0x1e293b,
  steelMid: 0x334155,
  steelLight: 0x94a3b8,
  oliveSteel: 0x4b5548,
  redPaint: 0x991b1b,
  redDark: 0x7f1d1d,
  wood: 0x6b4c32,
  woodDark: 0x453120,
  brass: 0xd97706,
  copper: 0xb45309,
  amber: 0xf59e0b,
  cyan: 0x38bdf8,
  teal: 0x0f766e,
  navy: 0x1e3a5f,
  parchment: 0xe7dcc2,
  cavityDark: 0x090d14,
  mattress: 0x264166,
  whiteCloth: 0xcbd5e1,
} as const;

function makeBox(w: number, d: number, h: number, centerZ = false): THREE.BoxGeometry {
  const g = new THREE.BoxGeometry(w, d, h);
  if (!centerZ) g.translate(0, 0, h * 0.5);
  return g;
}

function makeCyl(
  rt: number,
  rb: number,
  h: number,
  seg = 12,
  centerZ = false
): THREE.CylinderGeometry {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg);
  g.rotateX(Math.PI * 0.5);
  if (!centerZ) g.translate(0, 0, h * 0.5);
  return g;
}

function resolveTileWallFacing(map: ShipMap, tx: number, ty: number): {
  angle: number;
  wallOffsetX: number;
  wallOffsetY: number;
} {
  const dirs = [
    { dx: 0, dy: -1, ang: Math.PI * 0.5 }, // Wall is North -> face South (+Y world)
    { dx: 0, dy: 1, ang: -Math.PI * 0.5 }, // Wall is South -> face North (-Y world)
    { dx: -1, dy: 0, ang: 0 }, // Wall is West -> face East (+X world)
    { dx: 1, dy: 0, ang: Math.PI }, // Wall is East -> face West (-X world)
  ];
  for (const d of dirs) {
    if (map.tiles[ty + d.dy]?.[tx + d.dx] === 'WALL') {
      const fwdWalkable = isTileWalkable(map.tiles[ty - d.dy]?.[tx - d.dx] ?? 'VOID');
      if (fwdWalkable) {
        return {
          angle: d.ang,
          wallOffsetX: d.dx * (map.tileSize * 0.34),
          wallOffsetY: d.dy * (map.tileSize * 0.34),
        };
      }
    }
  }
  return { angle: Math.PI * 0.5, wallOffsetX: 0, wallOffsetY: 0 };
}

interface ContainerRig {
  container: Container;
  deck: ShipDeck;
  root: THREE.Group;
  movingPart: THREE.Group;
  doorLeft?: THREE.Group;
  doorRight?: THREE.Group;
  itemMount: THREE.Group;
  mountedItemId: ItemId | null;
  itemGroup: THREE.Group | null;
  containerHitMesh: THREE.Mesh;
  itemHitMesh: THREE.Mesh;
  hoverRing: THREE.Mesh;
  itemHoverRing: THREE.Mesh;
  occluderMeshes: THREE.Mesh[];
}

interface HidingSpotRig {
  spot: HidingSpot;
  deck: ShipDeck;
  root: THREE.Group;
  doorPivot?: THREE.Group;
  lockerDoorLeaf?: THREE.Mesh;
  statusLightMesh?: THREE.Mesh;
  matTargets: THREE.Mesh[];
  defaultMat: THREE.Material;
  lastMatState: 0 | 1 | 2;
  hitMesh: THREE.Mesh;
  occluderMeshes: THREE.Mesh[];
}

interface PaperMapRig {
  stand: PaperMapStand;
  deck: ShipDeck;
  root: THREE.Group;
  pinMesh: THREE.Mesh;
  hitMesh: THREE.Mesh;
}

interface FuseSocketRig {
  socket: FuseSocket;
  deck: ShipDeck;
  root: THREE.Group;
  cartridgeMesh: THREE.Mesh;
  ledMesh: THREE.Mesh;
  lastLedState: 0 | 1 | 2;
  hitMesh: THREE.Mesh;
}

interface LightSwitchRig {
  sw: RoomLightSwitch;
  deck: ShipDeck;
  root: THREE.Group;
  paddleGroup: THREE.Group;
  lockCover: THREE.Mesh;
  ledMesh: THREE.Mesh;
  lastLedState: 0 | 1 | 2;
  hitMesh: THREE.Mesh;
}

interface SteamPipeRig {
  pipe: SteamPipe;
  deck: ShipDeck;
  root: THREE.Group;
  gaugeDial: THREE.Mesh;
  lastGaugeState: 0 | 1 | 2;
  plumeGroup: THREE.Group;
  plumeOuter: THREE.Mesh;
  plumeCore: THREE.Mesh;
}

interface DynamicItemVisual {
  deck: ShipDeck;
  wx: number;
  wy: number;
  group: THREE.Group;
  halo?: THREE.Mesh;
  haloColorHex?: number;
  isMasterFuse?: boolean;
  lastHaloTier?: 0 | 1 | 2;
  ember?: THREE.Mesh;
  hitMesh?: THREE.Mesh;
}

interface StaticPropVisual {
  deck: ShipDeck;
  cx: number;
  cy: number;
  halfSpan: number;
  root: THREE.Group;
  occluderMeshes: THREE.Mesh[];
}

export class ShipObjects3D {
  private map: ShipMap;
  private worldScene: THREE.Scene;
  private shipUniforms: ShipLightingUniforms;
  private itemLib: Item3DLibrary;
  private disposed = false;

  private sharedGeoms: THREE.BufferGeometry[] = [];
  private sharedMaterials: ShadedCharacterMaterialBundle[] = [];
  private basicMaterials: THREE.Material[] = [];
  private customPropMats = new Map<number, ShadedCharacterMaterialBundle>();
  private pickupHaloMats = new Map<number, ShipWorldMaterialBundle>();

  private containerRigs: ContainerRig[] = [];
  private hidingRigs: HidingSpotRig[] = [];
  private paperMapRigs: PaperMapRig[] = [];
  private fuseRigs: FuseSocketRig[] = [];
  private switchRigs: LightSwitchRig[] = [];
  private steamRigs: SteamPipeRig[] = [];
  private staticPropVisuals: StaticPropVisual[] = [];

  private pickupVisuals = new Map<number, DynamicItemVisual>();
  private droppedLightVisuals = new Map<number, DynamicItemVisual>();
  private activePickupIdsScratch = new Set<number>();
  private activeDroppedIdsScratch = new Set<number>();

  // Raycast hit proxy material (transparent opacity=0 so Raycaster hits while keeping visual scene clean)
  private hitProxyMat: THREE.MeshBasicMaterial;
  private hoverRingBundle: ShipWorldMaterialBundle;
  private itemHoverRingBundle: ShipWorldMaterialBundle;
  private steamOuterBundle: ShipWorldMaterialBundle;
  private steamCoreBundle: ShipWorldMaterialBundle;
  private flareEmberBundle: ShipWorldMaterialBundle;

  // Shared PBR-style TSL materials
  private matVertexSolid: ShadedCharacterMaterialBundle;
  private matSteelDark: ShadedCharacterMaterialBundle;
  private matSteelMid: ShadedCharacterMaterialBundle;
  private matSteelLight: ShadedCharacterMaterialBundle;
  private matOliveSteel: ShadedCharacterMaterialBundle;
  private matRedPaint: ShadedCharacterMaterialBundle;
  private matRedDark: ShadedCharacterMaterialBundle;
  private matWood: ShadedCharacterMaterialBundle;
  private matWoodDark: ShadedCharacterMaterialBundle;
  private matBrass: ShadedCharacterMaterialBundle;
  private matCopper: ShadedCharacterMaterialBundle;
  private matAmber: ShadedCharacterMaterialBundle;
  private matCyan: ShadedCharacterMaterialBundle;
  private matTeal: ShadedCharacterMaterialBundle;
  private matNavy: ShadedCharacterMaterialBundle;
  private matParchment: ShadedCharacterMaterialBundle;
  private matCavityDark: ShadedCharacterMaterialBundle;
  private matMattress: ShadedCharacterMaterialBundle;
  private matWhiteCloth: ShadedCharacterMaterialBundle;
  private matGlassPane: ShadedCharacterMaterialBundle;

  // Shared state-swap materials (eliminates per-instance shader compiles)
  private matHideDefaultLocker: ShadedCharacterMaterialBundle;
  private matHideDefaultDesk: ShadedCharacterMaterialBundle;
  private matHideDefaultCrate: ShadedCharacterMaterialBundle;
  private matHideOccupied: ShadedCharacterMaterialBundle;
  private matHideFlashing: ShadedCharacterMaterialBundle;
  private matFuseCartridge: ShadedCharacterMaterialBundle;
  private matFuseLedGreen: ShadedCharacterMaterialBundle;
  private matFuseLedRedBright: ShadedCharacterMaterialBundle;
  private matFuseLedRedDim: ShadedCharacterMaterialBundle;
  private matSwitchLedOff: ShadedCharacterMaterialBundle;
  private matSwitchLedOn: ShadedCharacterMaterialBundle;
  private matSwitchLedPowered: ShadedCharacterMaterialBundle;
  private matGaugeIdle: ShadedCharacterMaterialBundle;
  private matGaugeWarn: ShadedCharacterMaterialBundle;
  private matGaugeActive: ShadedCharacterMaterialBundle;

  private raycastHitMeshes: THREE.Object3D[] = [];
  private raycastOccluderMeshes: THREE.Object3D[] = [];
  private pickupHaloGeom: THREE.RingGeometry;
  private flareEmberGeom: THREE.CircleGeometry;
  private pickupHitGeom: THREE.BoxGeometry;
  private hidingHitGeom: THREE.BoxGeometry;
  private paperMapHitGeom: THREE.BoxGeometry;
  private fuseHitGeom: THREE.BoxGeometry;
  private switchHitGeom: THREE.BoxGeometry;

  constructor(map: ShipMap, worldScene: THREE.Scene, shipUniforms: ShipLightingUniforms) {
    this.map = map;
    this.worldScene = worldScene;
    this.shipUniforms = shipUniforms;
    this.itemLib = new Item3DLibrary(shipUniforms);

    const regMat = (opts: Parameters<typeof createShadedCharacterMaterial>[0]) => {
      const b = createShadedCharacterMaterial({ ...opts, shipUniforms: this.shipUniforms });
      this.sharedMaterials.push(b);
      return b;
    };

    this.matVertexSolid = regMat({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.56,
      metalness: 0.42,
    });

    this.matSteelDark = regMat({ color: 0x1e293b, roughness: 0.62, metalness: 0.58 });
    this.matSteelMid = regMat({ color: 0x334155, roughness: 0.52, metalness: 0.64 });
    this.matSteelLight = regMat({ color: 0x94a3b8, roughness: 0.34, metalness: 0.78 });
    this.matOliveSteel = regMat({ color: 0x4b5548, roughness: 0.56, metalness: 0.45 });
    this.matRedPaint = regMat({ color: 0x991b1b, roughness: 0.44, metalness: 0.3 });
    this.matRedDark = regMat({ color: 0x7f1d1d, roughness: 0.55, metalness: 0.25 });
    this.matWood = regMat({ color: 0x6b4c32, roughness: 0.76, metalness: 0.05 });
    this.matWoodDark = regMat({ color: 0x453120, roughness: 0.8, metalness: 0.04 });
    this.matBrass = regMat({ color: 0xd97706, roughness: 0.28, metalness: 0.86 });
    this.matCopper = regMat({ color: 0xb45309, roughness: 0.34, metalness: 0.82 });
    this.matAmber = regMat({
      color: 0xf59e0b,
      roughness: 0.3,
      metalness: 0.35,
      emissiveColor: 0xf59e0b,
      emissiveStrength: 0.28,
    });
    this.matCyan = regMat({
      color: 0x38bdf8,
      roughness: 0.3,
      metalness: 0.35,
      emissiveColor: 0x0284c7,
      emissiveStrength: 0.35,
    });
    this.matTeal = regMat({ color: 0x0f766e, roughness: 0.42, metalness: 0.48 });
    this.matNavy = regMat({ color: 0x1e3a5f, roughness: 0.72, metalness: 0.08 });
    this.matParchment = regMat({ color: 0xe7dcc2, roughness: 0.85, metalness: 0.02 });
    this.matCavityDark = regMat({ color: 0x090d14, roughness: 0.92, metalness: 0.1 });
    this.matMattress = regMat({ color: 0x264166, roughness: 0.85, metalness: 0.02 });
    this.matWhiteCloth = regMat({ color: 0xcbd5e1, roughness: 0.85, metalness: 0.02 });
    this.matGlassPane = regMat({
      color: 0x93c5fd,
      roughness: 0.15,
      metalness: 0.1,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
    });

    this.matHideDefaultLocker = regMat({ color: 0x2b394e, roughness: 0.48, metalness: 0.55 });
    this.matHideDefaultDesk = regMat({ color: 0x334155, roughness: 0.48, metalness: 0.55 });
    this.matHideDefaultCrate = regMat({ color: 0x5c422c, roughness: 0.65, metalness: 0.15 });
    this.matHideOccupied = regMat({
      color: 0x1e3a5f,
      roughness: 0.48,
      metalness: 0.45,
      emissiveColor: 0x38bdf8,
      emissiveStrength: 0.35,
    });
    this.matHideFlashing = regMat({
      color: 0x9a3412,
      roughness: 0.48,
      metalness: 0.45,
      emissiveColor: 0xf97316,
      emissiveStrength: 0.65,
    });

    this.matFuseCartridge = regMat({
      color: 0xfbbf24,
      roughness: 0.25,
      metalness: 0.55,
      emissiveColor: 0x34d399,
      emissiveStrength: 0.75,
    });
    this.matFuseLedGreen = regMat({
      color: 0x34d399,
      roughness: 0.2,
      metalness: 0.1,
      emissiveColor: 0x34d399,
      emissiveStrength: 0.85,
    });
    this.matFuseLedRedBright = regMat({
      color: 0xef4444,
      roughness: 0.2,
      metalness: 0.1,
      emissiveColor: 0xef4444,
      emissiveStrength: 0.9,
    });
    this.matFuseLedRedDim = regMat({
      color: 0x7f1d1d,
      roughness: 0.2,
      metalness: 0.1,
      emissiveColor: 0xef4444,
      emissiveStrength: 0.15,
    });

    this.matSwitchLedOff = regMat({
      color: 0x334155,
      roughness: 0.25,
      metalness: 0.1,
      emissiveColor: 0x000000,
      emissiveStrength: 0,
    });
    this.matSwitchLedOn = regMat({
      color: 0x34d399,
      roughness: 0.25,
      metalness: 0.1,
      emissiveColor: 0x10b981,
      emissiveStrength: 0.5,
    });
    this.matSwitchLedPowered = regMat({
      color: 0xfbbf24,
      roughness: 0.25,
      metalness: 0.1,
      emissiveColor: 0xf59e0b,
      emissiveStrength: 0.6,
    });

    this.matGaugeIdle = regMat({
      color: 0x64748b,
      roughness: 0.3,
      metalness: 0.4,
      emissiveColor: 0xf59e0b,
      emissiveStrength: 0,
    });
    this.matGaugeWarn = regMat({
      color: 0xfbbf24,
      roughness: 0.3,
      metalness: 0.4,
      emissiveColor: 0xf59e0b,
      emissiveStrength: 0.65,
    });
    this.matGaugeActive = regMat({
      color: 0xef4444,
      roughness: 0.3,
      metalness: 0.4,
      emissiveColor: 0xf97316,
      emissiveStrength: 0.85,
    });

    this.hitProxyMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      colorWrite: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.pickupHaloGeom = this.g(new THREE.RingGeometry(8.5, 11.2, 20));
    this.flareEmberGeom = this.g(new THREE.CircleGeometry(7.5, 16));
    this.pickupHitGeom = this.g(makeBox(18, 18, 18));
    this.hidingHitGeom = this.g(makeBox(26, 26, 34));
    this.paperMapHitGeom = this.g(makeBox(24, 28, 30));
    this.fuseHitGeom = this.g(makeBox(18, 26, 38));
    this.switchHitGeom = this.g(makeBox(16, 18, 28));
    this.hoverRingBundle = createShipWorldMaterial(this.shipUniforms, {
      color: 0xfbbf24,
      emissiveColor: 0xfbbf24,
      emissiveStrength: 0.72,
      unlit: true,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.itemHoverRingBundle = createShipWorldMaterial(this.shipUniforms, {
      color: 0x34d399,
      emissiveColor: 0x34d399,
      emissiveStrength: 0.8,
      unlit: true,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.steamOuterBundle = createShipWorldMaterial(this.shipUniforms, {
      color: 0xe2e8f0,
      emissiveColor: 0xcbd5e1,
      emissiveStrength: 0.28,
      unlit: true,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.steamCoreBundle = createShipWorldMaterial(this.shipUniforms, {
      color: 0xffffff,
      emissiveColor: 0xffffff,
      emissiveStrength: 0.45,
      unlit: true,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.flareEmberBundle = createShipWorldMaterial(this.shipUniforms, {
      color: 0xfb7185,
      emissiveColor: 0xfb7185,
      emissiveStrength: 0.95,
      unlit: true,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.basicMaterials.push(
      this.hitProxyMat,
      this.hoverRingBundle.material,
      this.itemHoverRingBundle.material,
      this.steamOuterBundle.material,
      this.steamCoreBundle.material,
      this.flareEmberBundle.material
    );

    const haloHexes = [0xf97316, 0xfbbf24, 0x38bdf8, 0x2dd4bf, 0xa3e635];
    const haloOpacities: [number, number, number] = [0.44, 0.68, 0.92];
    for (const hex of haloHexes) {
      for (let tier = 0; tier < 3; tier++) {
        const b = createShipWorldMaterial(this.shipUniforms, {
          color: hex,
          emissiveColor: hex,
          emissiveStrength: 0.4,
          unlit: true,
          transparent: true,
          opacity: haloOpacities[tier],
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        this.pickupHaloMats.set(hex * 10 + tier, b);
        this.basicMaterials.push(b.material);
      }
    }

    this.buildContainers();
    this.buildHidingSpots();
    this.buildPaperMaps();
    this.buildFuseSockets();
    this.buildLightSwitches();
    this.buildSteamPipes();
    this.buildStaticBlockingProps();
  }

  private g<T extends THREE.BufferGeometry>(geom: T): T {
    this.sharedGeoms.push(geom);
    return geom;
  }

  private setRenderOrderRecursive(obj: THREE.Object3D, order: number): void {
    obj.traverse((child) => {
      child.renderOrder = order;
      child.frustumCulled = true;
    });
  }

  private buildContainers(): void {
    const hoverRingGeom = this.g(new THREE.RingGeometry(13.5, 16.5, 24));
    const itemRingGeom = this.g(new THREE.RingGeometry(6.8, 9.2, 20));
    const itemHitGeom = this.g(makeBox(16, 16, 16, true));

    // Pre-build and cache 1 merged geometry set per ContainerType (reused across all ~300 containers)
    interface CachedContainerGeoms {
      bodyGeom: THREE.BufferGeometry;
      movingGeom?: THREE.BufferGeometry;
      doorLeftGeom?: THREE.BufferGeometry;
      doorRightGeom?: THREE.BufferGeometry;
      hitGeom: THREE.BufferGeometry;
      itemMountPos: [number, number, number];
      movingPivot?: [number, number, number];
    }
    const cache = new Map<ContainerType, CachedContainerGeoms>();

    const getContainerGeoms = (type: ContainerType): CachedContainerGeoms => {
      const existing = cache.get(type);
      if (existing) return existing;

      let entry: CachedContainerGeoms;
      if (type === 'DRAWER') {
        const bodyGeom = this.g(
          mergeGeometries(
            [
              { geom: makeBox(22, 24, 19), color: OBJ_COLORS.oliveSteel, position: [-2, 0, 0] },
              { geom: makeBox(23, 25, 2.2), color: OBJ_COLORS.steelDark, position: [-2, 0, 18.6] },
              { geom: makeBox(17, 19, 6.2), color: OBJ_COLORS.cavityDark, position: [-1.5, 0, 12.2] },
              { geom: makeBox(22, 2.2, 19), color: OBJ_COLORS.steelDark, position: [-2, -11.4, 0] },
              { geom: makeBox(22, 2.2, 19), color: OBJ_COLORS.steelDark, position: [-2, 11.4, 0] },
              { geom: makeBox(1.6, 20.2, 4.8), color: OBJ_COLORS.steelDark, position: [9.2, 0, 6.4] },
              { geom: makeBox(1.6, 20.2, 4.8), color: OBJ_COLORS.steelDark, position: [9.2, 0, 1.0] },
            ],
            { vertexColors: true, disposeInputs: true }
          )
        );
        const movingGeom = this.g(
          mergeGeometries(
            [
              { geom: makeBox(19, 19, 1.4), color: OBJ_COLORS.steelMid, position: [0, 0, 12.6] },
              { geom: makeBox(18, 1.5, 4.4), color: OBJ_COLORS.steelMid, position: [0, -8.8, 12.8] },
              { geom: makeBox(18, 1.5, 4.4), color: OBJ_COLORS.steelMid, position: [0, 8.8, 12.8] },
              { geom: makeBox(2.2, 20.5, 5.8), color: OBJ_COLORS.steelLight, position: [9.4, 0, 12.2] },
              { geom: makeBox(1.8, 8.5, 1.8), color: OBJ_COLORS.brass, position: [11.1, 0, 14.2] },
            ],
            { vertexColors: true, disposeInputs: true }
          )
        );
        entry = {
          bodyGeom,
          movingGeom,
          hitGeom: this.g(makeBox(28, 26, 21)),
          itemMountPos: [1.5, 0, 14.1],
        };
      } else if (type === 'TOOLBOX') {
        const bodyGeom = this.g(
          mergeGeometries(
            [
              { geom: makeBox(17, 23, 9.5), color: OBJ_COLORS.redPaint },
              { geom: makeBox(18, 24, 1.4), color: OBJ_COLORS.steelDark, position: [0, 0, 9.2] },
              { geom: makeBox(14.5, 20.5, 2.2), color: OBJ_COLORS.cavityDark, position: [0, 0, 8.0] },
              { geom: makeBox(1.8, 5.0, 2.4), color: OBJ_COLORS.steelLight, position: [9.0, 0, 7.6] },
            ],
            { vertexColors: true, disposeInputs: true }
          )
        );
        const movingGeom = this.g(
          mergeGeometries(
            [
              { geom: makeBox(17.5, 23.5, 4.2), color: OBJ_COLORS.redPaint, position: [8.5, 0, 0] },
              { geom: makeBox(2.2, 10.5, 2.4), color: OBJ_COLORS.steelLight, position: [8.5, 0, 4.2] },
              { geom: makeBox(1.8, 4.2, 1.8), color: OBJ_COLORS.brass, position: [17.2, 0, 0.2] },
            ],
            { vertexColors: true, disposeInputs: true }
          )
        );
        entry = {
          bodyGeom,
          movingGeom,
          hitGeom: this.g(makeBox(23, 26, 16)),
          itemMountPos: [0.8, 0, 10.2],
          movingPivot: [-8.5, 0, 10.2],
        };
      } else if (type === 'CABINET') {
        const bodyGeom = this.g(
          mergeGeometries(
            [
              { geom: makeBox(14, 24, 25), color: OBJ_COLORS.steelMid, position: [-4, 0, 0] },
              { geom: makeBox(20, 2.2, 25), color: OBJ_COLORS.steelMid, position: [-1, -11, 0] },
              { geom: makeBox(20, 2.2, 25), color: OBJ_COLORS.steelMid, position: [-1, 11, 0] },
              { geom: makeBox(21, 24.4, 2.2), color: OBJ_COLORS.steelDark, position: [-1, 0, 23.4] },
              { geom: makeBox(17.5, 20.5, 1.6), color: OBJ_COLORS.steelLight, position: [-0.5, 0, 13.5] },
              { geom: makeBox(10, 19.5, 21), color: OBJ_COLORS.cavityDark, position: [-2.5, 0, 1.5] },
            ],
            { vertexColors: true, disposeInputs: true }
          )
        );
        const doorLeftGeom = this.g(
          mergeGeometries(
            [
              { geom: makeBox(1.8, 10.2, 21.5), color: OBJ_COLORS.steelMid, position: [0, 5.1, 0] },
              { geom: makeBox(1.5, 1.4, 4.5), color: OBJ_COLORS.brass, position: [1.2, 8.8, 9.5] },
            ],
            { vertexColors: true, disposeInputs: true }
          )
        );
        const doorRightGeom = this.g(
          mergeGeometries(
            [
              { geom: makeBox(1.8, 10.2, 21.5), color: OBJ_COLORS.steelMid, position: [0, -5.1, 0] },
              { geom: makeBox(1.5, 1.4, 4.5), color: OBJ_COLORS.brass, position: [1.2, -8.8, 9.5] },
            ],
            { vertexColors: true, disposeInputs: true }
          )
        );
        entry = {
          bodyGeom,
          doorLeftGeom,
          doorRightGeom,
          hitGeom: this.g(makeBox(24, 26, 26)),
          itemMountPos: [1.2, 0, 15.2],
        };
      } else {
        const bodyGeom = this.g(
          mergeGeometries(
            [
              { geom: makeBox(17, 6.2, 18.5), color: OBJ_COLORS.steelDark, position: [0, -10.5, 0] },
              { geom: makeBox(17, 6.2, 18.5), color: OBJ_COLORS.steelDark, position: [0, 10.5, 0] },
              { geom: makeBox(2.2, 26, 18), color: OBJ_COLORS.steelDark, position: [-7.4, 0, 0] },
              { geom: makeBox(19, 28, 2.2), color: OBJ_COLORS.wood, position: [0, 0, 18.5] },
              { geom: makeBox(11, 16, 0.7), color: OBJ_COLORS.navy, position: [0.5, -1.5, 20.6] },
              { geom: makeCyl(2.4, 2.8, 2.5, 10), color: OBJ_COLORS.brass, position: [-4.5, 8.8, 20.6] },
            ],
            { vertexColors: true, disposeInputs: true }
          )
        );
        const movingGeom = this.g(
          mergeGeometries(
            [
              { geom: makeBox(14, 13.5, 1.2), color: OBJ_COLORS.woodDark, position: [0, 0, 12.2] },
              { geom: makeBox(2.0, 14.5, 5.2), color: OBJ_COLORS.wood, position: [7.5, 0, 11.8] },
              { geom: makeBox(1.5, 4.6, 1.4), color: OBJ_COLORS.brass, position: [9.0, 0, 14.0] },
            ],
            { vertexColors: true, disposeInputs: true }
          )
        );
        entry = {
          bodyGeom,
          movingGeom,
          hitGeom: this.g(makeBox(24, 30, 22)),
          itemMountPos: [1.0, 0, 13.4],
        };
      }

      cache.set(type, entry);
      return entry;
    };

    for (const c of this.map.containers) {
      const deck = this.map.deckGrid[c.ty]?.[c.tx] ?? 'DECK_2';
      const root = new THREE.Group();
      root.position.set(c.x, -c.y, 0);
      root.rotation.z = -c.angle;

      const geoms = getContainerGeoms(c.type);
      const bodyMesh = new THREE.Mesh(geoms.bodyGeom, this.matVertexSolid.material);
      root.add(bodyMesh);

      const movingPart = new THREE.Group();
      const itemMount = new THREE.Group();
      let doorLeft: THREE.Group | undefined;
      let doorRight: THREE.Group | undefined;

      if (c.type === 'CABINET') {
        doorLeft = new THREE.Group();
        doorLeft.position.set(8.8, -10.4, 1.5);
        doorLeft.add(new THREE.Mesh(geoms.doorLeftGeom!, this.matVertexSolid.material));

        doorRight = new THREE.Group();
        doorRight.position.set(8.8, 10.4, 1.5);
        doorRight.add(new THREE.Mesh(geoms.doorRightGeom!, this.matVertexSolid.material));

        itemMount.position.set(...geoms.itemMountPos);
        root.add(doorLeft, doorRight, itemMount);
      } else if (c.type === 'TOOLBOX') {
        movingPart.position.set(...geoms.movingPivot!);
        movingPart.add(new THREE.Mesh(geoms.movingGeom!, this.matVertexSolid.material));
        itemMount.position.set(...geoms.itemMountPos);
        root.add(movingPart, itemMount);
      } else {
        movingPart.add(new THREE.Mesh(geoms.movingGeom!, this.matVertexSolid.material));
        itemMount.position.set(...geoms.itemMountPos);
        movingPart.add(itemMount);
        root.add(movingPart);
      }

      // Mount initial 3D item if present
      let itemGroup: THREE.Group | null = null;
      if (c.item) {
        itemGroup = this.itemLib.createItemGroup(c.item);
        itemMount.add(itemGroup);
      }

      const ownerKey = `CONTAINER:${c.id}`;
      const containerHitMesh = new THREE.Mesh(geoms.hitGeom, this.hitProxyMat);
      containerHitMesh.position.set(1.5, 0, 0);
      containerHitMesh.layers.set(1);
      containerHitMesh.userData = {
        pickKind: 'CONTAINER',
        targetId: c.id,
        containerId: c.id,
        ownerKey,
      };
      root.add(containerHitMesh);

      const itemHitMesh = new THREE.Mesh(itemHitGeom, this.hitProxyMat);
      itemHitMesh.position.set(0, 0, 3);
      itemHitMesh.layers.set(1);
      itemHitMesh.userData = {
        pickKind: 'CONTAINER_ITEM',
        targetId: c.id,
        containerId: c.id,
        ownerKey,
      };
      itemHitMesh.visible = false;
      itemMount.add(itemHitMesh);

      const hoverRing = new THREE.Mesh(hoverRingGeom, this.hoverRingBundle.material);
      hoverRing.position.set(2, 0, 1.4);
      hoverRing.visible = false;
      root.add(hoverRing);

      const itemHoverRing = new THREE.Mesh(itemRingGeom, this.itemHoverRingBundle.material);
      itemHoverRing.position.set(0, 0, 1.8);
      itemHoverRing.visible = false;
      itemMount.add(itemHoverRing);

      const occluderMeshes: THREE.Mesh[] = [];
      root.traverse((obj) => {
        if (
          obj instanceof THREE.Mesh &&
          obj !== containerHitMesh &&
          obj !== itemHitMesh &&
          obj !== hoverRing &&
          obj !== itemHoverRing
        ) {
          obj.userData.occluderOwnerKey = ownerKey;
          occluderMeshes.push(obj);
        }
      });

      root.visible = false;
      this.setRenderOrderRecursive(root, 6);
      hoverRing.renderOrder = 15;
      itemHoverRing.renderOrder = 15;
      containerHitMesh.renderOrder = 16;
      itemHitMesh.renderOrder = 16;
      this.worldScene.add(root);

      this.containerRigs.push({
        container: c,
        deck,
        root,
        movingPart,
        doorLeft,
        doorRight,
        itemMount,
        mountedItemId: c.item,
        itemGroup,
        containerHitMesh,
        itemHitMesh,
        hoverRing,
        itemHoverRing,
        occluderMeshes,
      });
    }
  }

  private buildHidingSpots(): void {
    const lockerBodyGeom = this.g(
      mergeGeometries(
        [
          { geom: makeBox(20, 24, 41), color: OBJ_COLORS.navy, position: [-2, 0, 0] },
          { geom: makeBox(21.5, 25.5, 2.2), color: OBJ_COLORS.steelDark, position: [-2, 0, 40.5] },
          { geom: makeBox(14, 19, 37), color: OBJ_COLORS.cavityDark, position: [-2.5, 0, 1.5] },
        ],
        { vertexColors: true, disposeInputs: true }
      )
    );
    const lockerDoorLeafGeom = this.g(makeBox(2.2, 21.0, 38));
    lockerDoorLeafGeom.translate(0, 10.5, 0);
    const lockerDoorTrimGeom = this.g(
      mergeGeometries(
        [
          { geom: makeBox(2.6, 13.0, 1.6), color: OBJ_COLORS.steelDark, position: [0.3, 10.5, 30] },
          { geom: makeBox(2.6, 13.0, 1.6), color: OBJ_COLORS.steelDark, position: [0.3, 10.5, 26] },
          { geom: makeBox(1.8, 2.2, 4.5), color: OBJ_COLORS.brass, position: [1.2, 18.5, 17] },
        ],
        { vertexColors: true, disposeInputs: true }
      )
    );

    const deskBodyGeom = this.g(
      mergeGeometries(
        [
          { geom: makeBox(2.4, 28, 22), color: OBJ_COLORS.steelDark, position: [-8.5, 0, 0] },
          { geom: makeBox(21, 30, 2.8), color: OBJ_COLORS.wood, position: [0, 0, 23] },
          { geom: makeBox(12, 18, 0.8), color: OBJ_COLORS.navy, position: [0.5, 0, 25.8] },
        ],
        { vertexColors: true, disposeInputs: true }
      )
    );
    const deskStatusGeom = this.g(
      mergeGeometries(
        [
          { geom: makeBox(19, 5.2, 23), position: [0, -12, 0] },
          { geom: makeBox(19, 5.2, 23), position: [0, 12, 0] },
          { geom: makeBox(2, 18, 1.8), position: [9.8, 0, 22.8] },
        ],
        { vertexColors: false, disposeInputs: true }
      )
    );

    const crateBodyGeom = this.g(
      mergeGeometries(
        [
          { geom: makeBox(25, 25, 29), color: OBJ_COLORS.wood },
          { geom: makeBox(26.5, 26.5, 2.5), color: OBJ_COLORS.woodDark, position: [0, 0, 27.5] },
          { geom: makeBox(26.5, 26.5, 2.5), color: OBJ_COLORS.woodDark },
        ],
        { vertexColors: true, disposeInputs: true }
      )
    );
    const crateHatchGeom = this.g(makeBox(2.2, 16, 22));
    crateHatchGeom.translate(12.2, 0, 3);

    for (const s of this.map.hidingSpots) {
      const root = new THREE.Group();
      root.position.set(s.x, -s.y, 0);
      root.rotation.z = -s.angle;

      const defaultMat =
        s.type === 'CARGO_CRATE'
          ? this.matHideDefaultCrate.material
          : s.type === 'UNDER_DESK'
            ? this.matHideDefaultDesk.material
            : this.matHideDefaultLocker.material;

      let doorPivot: THREE.Group | undefined;
      let lockerDoorLeaf: THREE.Mesh | undefined;
      let statusLightMesh: THREE.Mesh | undefined;
      const matTargets: THREE.Mesh[] = [];

      if (s.type === 'LOCKER') {
        root.add(new THREE.Mesh(lockerBodyGeom, this.matVertexSolid.material));

        doorPivot = new THREE.Group();
        doorPivot.position.set(7.6, -10.5, 1.8);
        const doorLeaf = new THREE.Mesh(lockerDoorLeafGeom, defaultMat);
        lockerDoorLeaf = doorLeaf;
        matTargets.push(doorLeaf);
        const doorTrim = new THREE.Mesh(lockerDoorTrimGeom, this.matVertexSolid.material);
        doorPivot.add(doorLeaf, doorTrim);
        root.add(doorPivot);
      } else if (s.type === 'UNDER_DESK') {
        const body = new THREE.Mesh(deskBodyGeom, this.matVertexSolid.material);
        const statusParts = new THREE.Mesh(deskStatusGeom, defaultMat);
        statusLightMesh = statusParts;
        matTargets.push(statusParts);
        root.add(body, statusParts);
      } else {
        const body = new THREE.Mesh(crateBodyGeom, this.matVertexSolid.material);
        const hatch = new THREE.Mesh(crateHatchGeom, defaultMat);
        statusLightMesh = hatch;
        matTargets.push(hatch);
        root.add(body, hatch);
      }

      const ownerKey = `HIDING:${s.id}`;
      const hitMesh = new THREE.Mesh(this.hidingHitGeom, this.hitProxyMat);
      hitMesh.layers.set(1);
      hitMesh.userData = {
        pickKind: 'HIDING',
        targetId: s.id,
        ownerKey,
      };
      root.add(hitMesh);

      const occluderMeshes: THREE.Mesh[] = [];
      root.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj !== hitMesh) {
          obj.userData.occluderOwnerKey = ownerKey;
          occluderMeshes.push(obj);
        }
      });

      root.visible = false;
      this.setRenderOrderRecursive(root, 6);
      hitMesh.renderOrder = 16;
      this.worldScene.add(root);
      this.hidingRigs.push({
        spot: s,
        deck: s.deck,
        root,
        doorPivot,
        lockerDoorLeaf,
        statusLightMesh,
        matTargets,
        defaultMat,
        lastMatState: 0,
        hitMesh,
        occluderMeshes,
      });
    }
  }

  private buildPaperMaps(): void {
    const standBaseGeom = this.g(
      mergeGeometries(
        [
          { geom: makeBox(16, 22, 2.5), color: OBJ_COLORS.steelDark },
          { geom: makeBox(5.5, 7.5, 22), color: OBJ_COLORS.steelMid, position: [-1.5, 0, 2] },
        ],
        { vertexColors: true, disposeInputs: true }
      )
    );
    const boardGeom = this.g(
      mergeGeometries(
        [
          { geom: makeBox(18, 24, 1.8), color: OBJ_COLORS.steelMid },
          { geom: makeBox(15, 20.5, 0.7), color: OBJ_COLORS.parchment, position: [0, 0, 1.8] },
          { geom: makeBox(2.0, 17, 0.8), color: OBJ_COLORS.navy, position: [-2, 0, 2.4] },
        ],
        { vertexColors: true, disposeInputs: true }
      )
    );
    const pinGeom = this.g(makeCyl(1.7, 1.7, 2.4, 10));

    for (const stand of this.map.paperMaps) {
      const facing = resolveTileWallFacing(this.map, stand.tx, stand.ty);
      const root = new THREE.Group();
      root.position.set(stand.x + facing.wallOffsetX * 0.45, -(stand.y + facing.wallOffsetY * 0.45), 0);
      root.rotation.z = -facing.angle;

      const baseMesh = new THREE.Mesh(standBaseGeom, this.matVertexSolid.material);

      const topGroup = new THREE.Group();
      topGroup.position.set(0.5, 0, 24);
      topGroup.rotation.y = 0.28; // tilted toward reader
      const boardMesh = new THREE.Mesh(boardGeom, this.matVertexSolid.material);
      const pinMesh = new THREE.Mesh(pinGeom, this.matRedPaint.material);
      pinMesh.position.set(1.5, -2.5, 2.4);
      topGroup.add(boardMesh, pinMesh);

      const hitMesh = new THREE.Mesh(this.paperMapHitGeom, this.hitProxyMat);
      hitMesh.layers.set(1);
      hitMesh.userData = {
        pickKind: 'PAPER_MAP',
        targetId: stand.id,
        ownerKey: `PAPER_MAP:${stand.id}`,
      };
      root.add(baseMesh, topGroup, hitMesh);
      root.visible = false;
      this.setRenderOrderRecursive(root, 6);
      hitMesh.renderOrder = 16;
      this.worldScene.add(root);
      this.paperMapRigs.push({ stand, deck: stand.deck, root, pinMesh, hitMesh });
    }
  }

  private buildFuseSockets(): void {
    const panelGeom = this.g(
      mergeGeometries(
        [
          { geom: makeBox(8, 12, 16), color: OBJ_COLORS.steelDark },
          { geom: makeBox(10.5, 20, 22), color: OBJ_COLORS.steelMid, position: [0, 0, 15] },
          { geom: makeBox(2.2, 2.4, 14), color: OBJ_COLORS.copper, position: [4.5, -4.5, 19] },
          { geom: makeBox(2.2, 2.4, 14), color: OBJ_COLORS.copper, position: [4.5, 4.5, 19] },
        ],
        { vertexColors: true, disposeInputs: true }
      )
    );
    const glassGeom = this.g(makeBox(1.2, 16, 17));
    const cartridgeGeom = this.g(makeCyl(2.4, 2.4, 11, 10));
    const ledGeom = this.g(makeBox(2.4, 3.6, 2.4));

    for (const fs of this.map.fuseSockets) {
      const facing = resolveTileWallFacing(this.map, fs.tx, fs.ty);
      const root = new THREE.Group();
      root.position.set(fs.x + facing.wallOffsetX * 0.85, -(fs.y + facing.wallOffsetY * 0.85), 0);
      root.rotation.z = -facing.angle;

      const body = new THREE.Mesh(panelGeom, this.matVertexSolid.material);
      const glass = new THREE.Mesh(glassGeom, this.matGlassPane.material);
      glass.position.set(5.6, 0, 17.5);

      const cartridgeMesh = new THREE.Mesh(cartridgeGeom, this.matFuseCartridge.material);
      cartridgeMesh.position.set(4.2, 0, 20.5);
      cartridgeMesh.visible = fs.hasFuse;

      const ledMesh = new THREE.Mesh(
        ledGeom,
        fs.hasFuse ? this.matFuseLedGreen.material : this.matFuseLedRedBright.material
      );
      ledMesh.position.set(4.8, 0, 35.5);

      const hitMesh = new THREE.Mesh(this.fuseHitGeom, this.hitProxyMat);
      hitMesh.position.set(1, 0, 0);
      hitMesh.layers.set(1);
      hitMesh.userData = {
        pickKind: 'FUSE_SOCKET',
        targetId: fs.id,
        ownerKey: `FUSE_SOCKET:${fs.id}`,
      };

      root.add(body, glass, cartridgeMesh, ledMesh, hitMesh);
      root.visible = false;
      this.setRenderOrderRecursive(root, 6);
      glass.renderOrder = 14;
      hitMesh.renderOrder = 16;
      this.worldScene.add(root);
      this.fuseRigs.push({
        socket: fs,
        deck: fs.deck,
        root,
        cartridgeMesh,
        ledMesh,
        lastLedState: fs.hasFuse ? 2 : 1,
        hitMesh,
      });
    }
  }

  private buildLightSwitches(): void {
    const housingGeom = this.g(
      mergeGeometries(
        [
          { geom: makeCyl(1.4, 1.4, 22, 8), color: OBJ_COLORS.steelDark, position: [-1.0, 0, 22] },
          { geom: makeBox(6.5, 11, 14), color: OBJ_COLORS.steelMid, position: [0, 0, 19] },
        ],
        { vertexColors: true, disposeInputs: true }
      )
    );
    const leverGeom = this.g(makeBox(5.2, 2.6, 2.2));
    const lockCoverGeom = this.g(makeBox(3.8, 9.6, 10.2));
    const ledGeom = this.g(makeBox(2.2, 3.0, 2.0));

    for (const sw of this.map.lightSwitches) {
      const deck = this.map.deckGrid[sw.ty]?.[sw.tx] ?? 'DECK_2';
      const facing = resolveTileWallFacing(this.map, sw.tx, sw.ty);
      const root = new THREE.Group();
      root.position.set(sw.x + facing.wallOffsetX * 0.88, -(sw.y + facing.wallOffsetY * 0.88), 0);
      root.rotation.z = -facing.angle;

      const body = new THREE.Mesh(housingGeom, this.matVertexSolid.material);

      const paddleGroup = new THREE.Group();
      paddleGroup.position.set(3.4, 0, 26);
      const lever = new THREE.Mesh(leverGeom, this.matBrass.material);
      lever.position.set(2.2, 0, 0);
      paddleGroup.add(lever);

      const lockCover = new THREE.Mesh(lockCoverGeom, this.matAmber.material);
      lockCover.position.set(3.8, 0, 20.5);
      lockCover.visible = false;

      const ledMesh = new THREE.Mesh(ledGeom, this.matSwitchLedOff.material);
      ledMesh.position.set(2.8, 0, 32.8);

      const hitMesh = new THREE.Mesh(this.switchHitGeom, this.hitProxyMat);
      hitMesh.position.set(1, 0, 12);
      hitMesh.layers.set(1);
      hitMesh.userData = {
        pickKind: 'LIGHT_SWITCH',
        targetId: sw.id,
        ownerKey: `LIGHT_SWITCH:${sw.id}`,
      };

      root.add(body, paddleGroup, lockCover, ledMesh, hitMesh);
      root.visible = false;
      this.setRenderOrderRecursive(root, 6);
      hitMesh.renderOrder = 16;
      this.worldScene.add(root);
      this.switchRigs.push({
        sw,
        deck,
        root,
        paddleGroup,
        lockCover,
        ledMesh,
        lastLedState: 0,
        hitMesh,
      });
    }
  }

  private buildSteamPipes(): void {
    const ts = this.map.tileSize;
    const pipeBodyGeom = this.g(
      mergeGeometries(
        [
          { geom: makeCyl(6.2, 6.2, 4.0, 12, true), color: OBJ_COLORS.steelDark, position: [1.2, 0, 22], rotation: [0, 0, Math.PI * 0.5] },
          { geom: makeCyl(3.8, 4.4, 9.5, 12, true), color: OBJ_COLORS.copper, position: [5.5, 0, 22], rotation: [0, 0, Math.PI * 0.5] },
          { geom: makeCyl(4.6, 4.6, 2.2, 12, true), color: OBJ_COLORS.brass, position: [9.8, 0, 22], rotation: [0, 0, Math.PI * 0.5] },
        ],
        { vertexColors: true, disposeInputs: true }
      )
    );
    const gaugeGeom = this.g(makeCyl(3.4, 3.4, 2.2, 12));
    const outerConeGeom = this.g(new THREE.ConeGeometry(13.5, 1, 14, 1, true));
    outerConeGeom.translate(0, -0.5, 0);
    outerConeGeom.rotateZ(Math.PI * 0.5);
    const coreConeGeom = this.g(new THREE.ConeGeometry(7.2, 1, 12, 1, true));
    coreConeGeom.translate(0, -0.5, 0);
    coreConeGeom.rotateZ(Math.PI * 0.5);

    for (const pipe of this.map.steamPipes) {
      const wallCx = (pipe.wallTx + 0.5) * ts;
      const wallCy = (pipe.wallTy + 0.5) * ts;
      const edgeX = wallCx + pipe.dirX * (ts * 0.48);
      const edgeY = wallCy + pipe.dirY * (ts * 0.48);
      const angle = Math.atan2(pipe.dirY, pipe.dirX);

      const root = new THREE.Group();
      root.position.set(edgeX, -edgeY, 0);
      root.rotation.z = -angle;

      const body = new THREE.Mesh(pipeBodyGeom, this.matVertexSolid.material);
      const gaugeDial = new THREE.Mesh(gaugeGeom, this.matGaugeIdle.material);
      gaugeDial.position.set(4.5, 0, 27);

      const plumeGroup = new THREE.Group();
      plumeGroup.position.set(10.5, 0, 22);
      const plumeOuter = new THREE.Mesh(outerConeGeom, this.steamOuterBundle.material);
      const plumeCore = new THREE.Mesh(coreConeGeom, this.steamCoreBundle.material);
      plumeGroup.add(plumeOuter, plumeCore);
      plumeGroup.visible = false;

      root.add(body, gaugeDial, plumeGroup);
      root.visible = false;
      this.setRenderOrderRecursive(root, 6);
      plumeOuter.renderOrder = 15;
      plumeCore.renderOrder = 15;
      this.worldScene.add(root);
      this.steamRigs.push({
        pipe,
        deck: pipe.deck,
        root,
        gaugeDial,
        lastGaugeState: 0,
        plumeGroup,
        plumeOuter,
        plumeCore,
      });
    }
  }

  private buildStaticBlockingProps(): void {
    const ts = this.map.tileSize;
    const propGeomCache = new Map<string, THREE.BufferGeometry>();

    const getMergedPropGeom = (prop: ShipProp, pw: number, ph: number): THREE.BufferGeometry => {
      const w = Math.max(14, pw - 8);
      const d = Math.max(14, ph - 8);
      const k = prop.kind;
      const colorHex = prop.color ? new THREE.Color(prop.color).getHex() : -1;
      const key = `${k}|${w}|${d}|${k === 'SHIPPING_CONTAINER' ? colorHex : 0}`;
      const cached = propGeomCache.get(key);
      if (cached) return cached;

      const parts: MergeGeometryPart[] = [];
      if (k === 'SHIPPING_CONTAINER') {
        const bodyHex = colorHex >= 0 ? colorHex : OBJ_COLORS.steelMid;
        parts.push({ geom: makeBox(w, d, 34), color: bodyHex });
        const step = 12;
        for (let x = -w * 0.42; x <= w * 0.42; x += step) {
          parts.push({
            geom: makeBox(3.5, d + 1.8, 32),
            color: OBJ_COLORS.steelDark,
            position: [x, 0, 1.0],
          });
        }
        for (const sx of [-w * 0.48, w * 0.48]) {
          for (const sy of [-d * 0.48, d * 0.48]) {
            parts.push({
              geom: makeBox(4.5, 4.5, 35.5),
              color: OBJ_COLORS.steelLight,
              position: [sx, sy, 0],
            });
          }
        }
      } else if (k === 'TURBINE') {
        parts.push(
          { geom: makeBox(w, d, 6), color: OBJ_COLORS.steelDark },
          {
            geom: makeCyl(Math.min(w, d) * 0.34, Math.min(w, d) * 0.34, w * 0.72, 14, true),
            color: OBJ_COLORS.steelMid,
            position: [0, 0, 16],
            rotation: [0, 0, Math.PI * 0.5],
          },
          { geom: makeBox(8, d * 0.85, 24), color: OBJ_COLORS.copper, position: [-w * 0.36, 0, 4] },
          { geom: makeBox(8, d * 0.85, 24), color: OBJ_COLORS.copper, position: [w * 0.36, 0, 4] }
        );
      } else if (k === 'BOILER') {
        parts.push(
          { geom: makeBox(w * 0.85, d * 0.85, 7), color: OBJ_COLORS.steelDark },
          {
            geom: makeCyl(Math.min(w, d) * 0.42, Math.min(w, d) * 0.42, 28, 16),
            color: OBJ_COLORS.woodDark,
            position: [0, 0, 6],
          },
          { geom: makeBox(10, d * 0.45, 9), color: OBJ_COLORS.amber, position: [0, -d * 0.34, 10] },
          { geom: makeCyl(6, 6, 12, 12), color: OBJ_COLORS.brass, position: [0, 0, 32] }
        );
      } else if (k === 'HELM_CONSOLE') {
        parts.push(
          { geom: makeBox(w * 0.75, d * 0.88, 22), color: OBJ_COLORS.steelDark },
          { geom: makeBox(w * 0.65, d * 0.72, 6), color: OBJ_COLORS.cyan, position: [-2, 0, 21.5] },
          {
            geom: makeCyl(7.5, 7.5, 2.2, 14, true),
            color: OBJ_COLORS.brass,
            position: [w * 0.35, 0, 20],
            rotation: [0, 0, Math.PI * 0.5],
          }
        );
      } else if (k === 'CRANE_PEDESTAL') {
        parts.push(
          { geom: makeCyl(15, 18, 24, 16), color: OBJ_COLORS.amber },
          { geom: makeBox(24, 20, 12), color: OBJ_COLORS.steelMid, position: [0, 0, 24] },
          { geom: makeBox(46, 7.5, 7.5), color: OBJ_COLORS.steelLight, position: [18, 0, 34], rotation: [0, -0.32, 0] }
        );
      } else if (k === 'BUNK') {
        parts.push(
          { geom: makeBox(w, d, 26), color: OBJ_COLORS.steelDark },
          { geom: makeBox(w - 4, d - 4, 4), color: OBJ_COLORS.mattress, position: [0, 0, 7] },
          { geom: makeBox(w - 4, d - 4, 4), color: OBJ_COLORS.mattress, position: [0, 0, 21] },
          { geom: makeBox(8, d - 8, 2.5), color: OBJ_COLORS.whiteCloth, position: [-w * 0.3, 0, 25] }
        );
      } else if (k === 'MED_BED') {
        parts.push(
          { geom: makeBox(w, d, 12), color: OBJ_COLORS.steelMid },
          { geom: makeBox(w - 3, d - 3, 4.5), color: OBJ_COLORS.steelLight, position: [0, 0, 12] },
          { geom: makeBox(9, 3, 1.0), color: OBJ_COLORS.redPaint, position: [0, 0, 16.5] },
          { geom: makeBox(3, 9, 1.0), color: OBJ_COLORS.redPaint, position: [0, 0, 16.5] }
        );
      } else if (k === 'CHART_TABLE') {
        parts.push(
          { geom: makeBox(w - 4, d - 4, 18), color: OBJ_COLORS.woodDark },
          { geom: makeBox(w, d, 3), color: OBJ_COLORS.wood, position: [0, 0, 18] },
          { geom: makeBox(w - 8, d - 8, 1), color: OBJ_COLORS.parchment, position: [0, 0, 21] }
        );
      } else if (k === 'CAPSTAN') {
        parts.push(
          { geom: makeCyl(11, 14, 18, 14), color: OBJ_COLORS.steelMid },
          { geom: makeCyl(13, 11, 4, 14), color: OBJ_COLORS.steelLight, position: [0, 0, 18] }
        );
      } else if (k === 'COMPRESSED_AIR_TANK') {
        parts.push(
          { geom: makeBox(w * 0.8, d * 0.8, 4), color: OBJ_COLORS.steelDark },
          { geom: makeCyl(11, 11, 26, 14), color: OBJ_COLORS.teal, position: [0, 0, 4] },
          { geom: makeCyl(3.2, 3.2, 5, 10), color: OBJ_COLORS.brass, position: [0, 0, 30] }
        );
      } else if (k === 'PUMP_UNIT' || k === 'GENERATOR_SKID' || k === 'SWITCHGEAR') {
        const h = k === 'SWITCHGEAR' ? 28 : 22;
        parts.push(
          { geom: makeBox(w, d, h), color: k === 'GENERATOR_SKID' ? OBJ_COLORS.redDark : OBJ_COLORS.steelDark },
          {
            geom: makeBox(w * 0.72, d * 0.72, 6),
            color: k === 'PUMP_UNIT' ? OBJ_COLORS.teal : OBJ_COLORS.steelMid,
            position: [0, 0, h],
          },
          {
            geom: makeBox(6, 6, 3),
            color: k === 'PUMP_UNIT' ? OBJ_COLORS.cyan : OBJ_COLORS.amber,
            position: [0, 0, h + 6],
          }
        );
      } else if (k === 'VALVE_MANIFOLD') {
        parts.push(
          { geom: makeBox(w, d, 14), color: OBJ_COLORS.steelMid },
          {
            geom: makeCyl(4.5, 4.5, w * 0.9, 10, true),
            color: OBJ_COLORS.copper,
            position: [0, 0, 16],
            rotation: [0, 0, Math.PI * 0.5],
          },
          { geom: makeCyl(7.5, 7.5, 2.5, 12), color: OBJ_COLORS.redPaint, position: [0, 0, 21] }
        );
      } else {
        const isWood = k === 'MESS_TABLE' || k === 'CABIN_WARDROBE';
        const isBright = k === 'GALLEY_FRIDGE' || k === 'MED_CART';
        const isRed = k === 'DINING_BOOTH' || k === 'WORKBENCH';
        const h =
          k === 'CABIN_WARDROBE' || k === 'GALLEY_FRIDGE'
            ? 34
            : k === 'CARGO_RACK'
              ? 30
              : k === 'MED_CART'
                ? 18
                : 20;
        const bodyHex = isWood
          ? OBJ_COLORS.wood
          : isBright
            ? OBJ_COLORS.steelLight
            : isRed
              ? OBJ_COLORS.redDark
              : OBJ_COLORS.steelMid;
        parts.push(
          { geom: makeBox(w, d, h), color: bodyHex },
          { geom: makeBox(w + 1.5, d + 1.5, 2.5), color: OBJ_COLORS.steelDark, position: [0, 0, h - 1.5] }
        );
      }

      const merged = this.g(mergeGeometries(parts, { vertexColors: true, disposeInputs: true }));
      propGeomCache.set(key, merged);
      return merged;
    };

    for (const prop of this.map.props) {
      if (!prop.blocking) continue;
      if (prop.kind === 'SUBMARINE_HULL' || prop.kind === 'FLOODGATE_LEVER') continue;

      const pw = prop.tw * ts;
      const ph = prop.th * ts;
      const cx = prop.tx * ts + pw * 0.5;
      const cy = prop.ty * ts + ph * 0.5;
      const root = new THREE.Group();
      root.position.set(cx, -cy, 0);

      const propMesh = new THREE.Mesh(
        getMergedPropGeom(prop, pw, ph),
        this.matVertexSolid.material
      );
      const ownerKey = `PROP:${prop.id}`;
      propMesh.userData.occluderOwnerKey = ownerKey;
      root.add(propMesh);

      root.visible = false;
      this.setRenderOrderRecursive(root, 6);
      this.worldScene.add(root);
      this.staticPropVisuals.push({
        deck: prop.deck,
        cx,
        cy,
        halfSpan: Math.max(pw, ph) * 0.65 + 24,
        root,
        occluderMeshes: [propMesh],
      });
    }
  }

  public getRaycastTargets(
    activeDeck: ShipDeck,
    nearX?: number,
    nearY?: number,
    maxRange = 320
  ): THREE.Object3D[] {
    this.raycastHitMeshes.length = 0;
    const hasFilter = nearX !== undefined && nearY !== undefined;
    for (let i = 0; i < this.containerRigs.length; i++) {
      const rig = this.containerRigs[i];
      if (rig.deck !== activeDeck || !rig.root.visible) continue;
      if (
        hasFilter &&
        (Math.abs(rig.container.x - nearX!) > maxRange || Math.abs(rig.container.y - nearY!) > maxRange)
      ) {
        continue;
      }
      if (rig.itemHitMesh.visible) {
        this.raycastHitMeshes.push(rig.itemHitMesh);
      }
      this.raycastHitMeshes.push(rig.containerHitMesh);
    }
    for (let i = 0; i < this.hidingRigs.length; i++) {
      const hr = this.hidingRigs[i];
      if (hr.deck !== activeDeck || !hr.root.visible) continue;
      if (
        hasFilter &&
        (Math.abs(hr.spot.x - nearX!) > maxRange || Math.abs(hr.spot.y - nearY!) > maxRange)
      ) {
        continue;
      }
      this.raycastHitMeshes.push(hr.hitMesh);
    }
    for (let i = 0; i < this.paperMapRigs.length; i++) {
      const pm = this.paperMapRigs[i];
      if (pm.deck !== activeDeck || !pm.root.visible) continue;
      if (
        hasFilter &&
        (Math.abs(pm.stand.x - nearX!) > maxRange || Math.abs(pm.stand.y - nearY!) > maxRange)
      ) {
        continue;
      }
      this.raycastHitMeshes.push(pm.hitMesh);
    }
    for (let i = 0; i < this.fuseRigs.length; i++) {
      const fr = this.fuseRigs[i];
      if (fr.deck !== activeDeck || !fr.root.visible) continue;
      if (
        hasFilter &&
        (Math.abs(fr.socket.x - nearX!) > maxRange || Math.abs(fr.socket.y - nearY!) > maxRange)
      ) {
        continue;
      }
      this.raycastHitMeshes.push(fr.hitMesh);
    }
    for (let i = 0; i < this.switchRigs.length; i++) {
      const sr = this.switchRigs[i];
      if (sr.deck !== activeDeck || !sr.root.visible) continue;
      if (
        hasFilter &&
        (Math.abs(sr.sw.x - nearX!) > maxRange || Math.abs(sr.sw.y - nearY!) > maxRange)
      ) {
        continue;
      }
      this.raycastHitMeshes.push(sr.hitMesh);
    }
    for (const vis of this.pickupVisuals.values()) {
      if (vis.deck !== activeDeck || !vis.group.visible || !vis.hitMesh) continue;
      if (
        hasFilter &&
        (Math.abs(vis.wx - nearX!) > maxRange || Math.abs(vis.wy - nearY!) > maxRange)
      ) {
        continue;
      }
      this.raycastHitMeshes.push(vis.hitMesh);
    }
    return this.raycastHitMeshes;
  }

  public getRaycastOccluders(
    activeDeck: ShipDeck,
    nearX?: number,
    nearY?: number,
    maxRange = 360
  ): THREE.Object3D[] {
    this.raycastOccluderMeshes.length = 0;
    const hasFilter = nearX !== undefined && nearY !== undefined;
    for (let i = 0; i < this.containerRigs.length; i++) {
      const rig = this.containerRigs[i];
      if (rig.deck !== activeDeck || !rig.root.visible) continue;
      if (
        hasFilter &&
        (Math.abs(rig.container.x - nearX!) > maxRange || Math.abs(rig.container.y - nearY!) > maxRange)
      ) {
        continue;
      }
      for (let m = 0; m < rig.occluderMeshes.length; m++) {
        this.raycastOccluderMeshes.push(rig.occluderMeshes[m]);
      }
    }
    for (let i = 0; i < this.hidingRigs.length; i++) {
      const hr = this.hidingRigs[i];
      if (hr.deck !== activeDeck || !hr.root.visible) continue;
      if (
        hasFilter &&
        (Math.abs(hr.spot.x - nearX!) > maxRange || Math.abs(hr.spot.y - nearY!) > maxRange)
      ) {
        continue;
      }
      for (let m = 0; m < hr.occluderMeshes.length; m++) {
        this.raycastOccluderMeshes.push(hr.occluderMeshes[m]);
      }
    }
    for (let i = 0; i < this.staticPropVisuals.length; i++) {
      const pv = this.staticPropVisuals[i];
      if (pv.deck !== activeDeck || !pv.root.visible) continue;
      if (
        hasFilter &&
        (Math.abs(pv.cx - nearX!) > maxRange + pv.halfSpan ||
          Math.abs(pv.cy - nearY!) > maxRange + pv.halfSpan)
      ) {
        continue;
      }
      for (let m = 0; m < pv.occluderMeshes.length; m++) {
        this.raycastOccluderMeshes.push(pv.occluderMeshes[m]);
      }
    }
    return this.raycastOccluderMeshes;
  }

  public getContainerWorldHitCenter(
    containerId: string,
    targetPart: 'CONTAINER' | 'CONTAINER_ITEM',
    outVec: THREE.Vector3
  ): boolean {
    const rig = this.containerRigs.find((r) => r.container.id === containerId);
    if (!rig || !rig.root.visible) return false;
    rig.root.updateMatrixWorld(true);
    if (targetPart === 'CONTAINER_ITEM' && rig.itemHitMesh.visible) {
      rig.itemHitMesh.getWorldPosition(outVec);
      return true;
    }
    if (rig.itemHitMesh.visible) {
      // Aim at rear/side rim of container housing clear of the 16x16 revealed item hitbox
      outVec.set(-6, -9.5, 11);
      rig.root.localToWorld(outVec);
      return true;
    }
    rig.containerHitMesh.getWorldPosition(outVec);
    return true;
  }

  public getTargetWorldHitCenter(
    kind: RaycastInteractTarget['kind'],
    targetId: string,
    outVec: THREE.Vector3
  ): boolean {
    if (kind === 'CONTAINER' || kind === 'CONTAINER_ITEM') {
      return this.getContainerWorldHitCenter(targetId, kind, outVec);
    }
    if (kind === 'HIDING') {
      const hr = this.hidingRigs.find((r) => r.spot.id === targetId);
      if (!hr || !hr.root.visible) return false;
      hr.root.updateMatrixWorld(true);
      hr.hitMesh.getWorldPosition(outVec);
      outVec.z = 16;
      return true;
    }
    if (kind === 'PAPER_MAP') {
      const pm = this.paperMapRigs.find((r) => r.stand.id === targetId);
      if (!pm || !pm.root.visible) return false;
      pm.root.updateMatrixWorld(true);
      pm.hitMesh.getWorldPosition(outVec);
      outVec.z = 18;
      return true;
    }
    if (kind === 'FUSE_SOCKET') {
      const fr = this.fuseRigs.find((r) => r.socket.id === targetId);
      if (!fr || !fr.root.visible) return false;
      fr.root.updateMatrixWorld(true);
      fr.hitMesh.getWorldPosition(outVec);
      outVec.z = 20;
      return true;
    }
    if (kind === 'LIGHT_SWITCH') {
      const sr = this.switchRigs.find((r) => r.sw.id === targetId);
      if (!sr || !sr.root.visible) return false;
      sr.root.updateMatrixWorld(true);
      sr.hitMesh.getWorldPosition(outVec);
      outVec.z = 24;
      return true;
    }
    if (kind === 'PICKUP') {
      const pv = this.pickupVisuals.get(Number(targetId));
      if (!pv || !pv.group.visible || !pv.hitMesh) return false;
      pv.group.updateMatrixWorld(true);
      pv.hitMesh.getWorldPosition(outVec);
      outVec.z = 8;
      return true;
    }
    return false;
  }

  public updateForFrame(
    engine: MonstrumGameEngine,
    renderDeck: ShipDeck,
    camX: number,
    camY: number,
    halfW: number,
    halfH: number,
    timeSec: number,
    hoveredTarget: RaycastInteractTarget | null,
    viewCull?: ViewCull2D
  ): void {
    if (this.disposed) return;

    const cull = viewCull ?? createTopDownCull2D(camX, camY, halfW + 120, halfH + 120);

    // 1. Containers (Drawers, Toolboxes, Cabinets, Desks)
    for (let i = 0; i < this.containerRigs.length; i++) {
      const rig = this.containerRigs[i];
      const c = rig.container;
      if (rig.deck !== renderDeck || !isSphereInViewCull2D(c.x, c.y, 40, cull)) {
        rig.root.visible = false;
        continue;
      }
      rig.root.visible = true;

      const prog = c.openProgress;
      if (c.type === 'DRAWER' || c.type === 'DESK') {
        rig.movingPart.position.x = prog * 11.5;
      } else if (c.type === 'TOOLBOX') {
        rig.movingPart.rotation.y = -prog * 1.72;
      } else if (c.type === 'CABINET') {
        if (rig.doorLeft) rig.doorLeft.rotation.z = -prog * 1.55;
        if (rig.doorRight) rig.doorRight.rotation.z = prog * 1.55;
      }

      // Sync item mount visibility / removal
      if (c.item !== rig.mountedItemId) {
        if (rig.itemGroup) {
          rig.itemMount.remove(rig.itemGroup);
          rig.itemGroup = null;
        }
        rig.mountedItemId = c.item;
        if (c.item) {
          rig.itemGroup = this.itemLib.createItemGroup(c.item);
          this.setRenderOrderRecursive(rig.itemGroup, 7);
          rig.itemMount.add(rig.itemGroup);
        }
      }

      const showItem = c.item !== null && prog > 0.14;
      rig.itemMount.visible = showItem;
      rig.itemHitMesh.visible = c.item !== null && prog > 0.22;

      const isHovered =
        hoveredTarget !== null &&
        hoveredTarget.fromCursorRaycast !== false &&
        (hoveredTarget.kind === 'CONTAINER' || hoveredTarget.kind === 'CONTAINER_ITEM') &&
        hoveredTarget.targetId === c.id &&
        hoveredTarget.hasLos;
      const isItemHover = isHovered && hoveredTarget.kind === 'CONTAINER_ITEM' && showItem;
      const isBoxHover = isHovered && hoveredTarget.kind === 'CONTAINER';

      rig.hoverRing.visible = isBoxHover;
      rig.itemHoverRing.visible = isItemHover;
      if (isBoxHover) {
        const ringHex = hoveredTarget.inReach ? 0xfbbf24 : 0x64748b;
        this.hoverRingBundle.uTint.value.setHex(ringHex);
        this.hoverRingBundle.uEmissive.value.setHex(ringHex);
        this.hoverRingBundle.uOpacity.value = hoveredTarget.inReach ? 0.78 : 0.42;
      }
      if (isItemHover) {
        const itemHex = hoveredTarget.inReach ? 0x34d399 : 0x64748b;
        this.itemHoverRingBundle.uTint.value.setHex(itemHex);
        this.itemHoverRingBundle.uEmissive.value.setHex(itemHex);
        this.itemHoverRingBundle.uOpacity.value = hoveredTarget.inReach ? 0.92 : 0.45;
      }
    }

    // 2. Hiding Spots
    for (let i = 0; i < this.hidingRigs.length; i++) {
      const hr = this.hidingRigs[i];
      const s = hr.spot;
      if (hr.deck !== renderDeck || !isSphereInViewCull2D(s.x, s.y, 44, cull)) {
        hr.root.visible = false;
        continue;
      }
      hr.root.visible = true;
      const isOccupied = engine.player.hidingSpotId === s.id;
      const isFlashing = s.checkedFlash > 0;
      const isFpLive =
        engine.viewMode === 'FIRST_PERSON' &&
        !(engine.debugConfig.enabled && engine.debugConfig.freeCamEnabled);

      if (hr.lockerDoorLeaf) {
        hr.lockerDoorLeaf.visible = !(isOccupied && isFpLive);
      }
      if (hr.statusLightMesh && s.type === 'CARGO_CRATE') {
        hr.statusLightMesh.visible = !(isOccupied && isFpLive);
      }
      if (hr.doorPivot) {
        hr.doorPivot.rotation.z = isFlashing ? -1.45 : isOccupied ? -0.18 : 0;
      }
      const nextHideState: 0 | 1 | 2 = isFlashing ? 2 : isOccupied ? 1 : 0;
      if (nextHideState !== hr.lastMatState) {
        const nextMat =
          nextHideState === 2
            ? this.matHideFlashing.material
            : nextHideState === 1
              ? this.matHideOccupied.material
              : hr.defaultMat;
        for (let m = 0; m < hr.matTargets.length; m++) {
          hr.matTargets[m].material = nextMat;
        }
        hr.lastMatState = nextHideState;
      }
    }

    // 3. Paper Map Stands
    for (let i = 0; i < this.paperMapRigs.length; i++) {
      const pm = this.paperMapRigs[i];
      if (pm.deck !== renderDeck || !isSphereInViewCull2D(pm.stand.x, pm.stand.y, 36, cull)) {
        pm.root.visible = false;
        continue;
      }
      pm.root.visible = true;
      pm.pinMesh.position.z = 2.4 + Math.sin(timeSec * 4.5) * 0.45;
    }

    // 4. Fuse Control Panels
    this.matFuseLedGreen.uEmissiveStrength.value = 0.7 + 0.25 * Math.sin(timeSec * 8);
    const fuseBlinkBright = Math.sin(timeSec * 4.5) > 0;
    for (let i = 0; i < this.fuseRigs.length; i++) {
      const fr = this.fuseRigs[i];
      if (fr.deck !== renderDeck || !isSphereInViewCull2D(fr.socket.x, fr.socket.y, 36, cull)) {
        fr.root.visible = false;
        continue;
      }
      fr.root.visible = true;
      const hasFuse = fr.socket.hasFuse;
      fr.cartridgeMesh.visible = hasFuse;
      const nextLedState: 0 | 1 | 2 = hasFuse ? 2 : fuseBlinkBright ? 1 : 0;
      if (nextLedState !== fr.lastLedState) {
        fr.ledMesh.material =
          nextLedState === 2
            ? this.matFuseLedGreen.material
            : nextLedState === 1
              ? this.matFuseLedRedBright.material
              : this.matFuseLedRedDim.material;
        fr.lastLedState = nextLedState;
      }
    }

    // 5. Light Switches
    for (let i = 0; i < this.switchRigs.length; i++) {
      const sr = this.switchRigs[i];
      if (sr.deck !== renderDeck || !isSphereInViewCull2D(sr.sw.x, sr.sw.y, 32, cull)) {
        sr.root.visible = false;
        continue;
      }
      sr.root.visible = true;
      const powered = engine.poweredDecks[sr.deck];
      const isOn = powered || sr.sw.isOn;
      sr.paddleGroup.rotation.y = isOn ? -0.48 : 0.48;
      sr.lockCover.visible = powered;
      const nextSwState: 0 | 1 | 2 = powered ? 2 : isOn ? 1 : 0;
      if (nextSwState !== sr.lastLedState) {
        sr.ledMesh.material =
          nextSwState === 2
            ? this.matSwitchLedPowered.material
            : nextSwState === 1
              ? this.matSwitchLedOn.material
              : this.matSwitchLedOff.material;
        sr.lastLedState = nextSwState;
      }
    }

    // 6. Steam Pipes & 3D Volumetric Jets
    const ts = engine.map.tileSize;
    this.matGaugeWarn.uEmissiveStrength.value = 0.35 + 0.55 * (0.5 + 0.5 * Math.sin(timeSec * 24));
    for (let i = 0; i < this.steamRigs.length; i++) {
      const spRig = this.steamRigs[i];
      const pipe = spRig.pipe;
      if (spRig.deck !== renderDeck || !isSphereInViewCull2D(pipe.x, pipe.y, 120, cull)) {
        spRig.root.visible = false;
        continue;
      }
      spRig.root.visible = true;
      const isWarn = pipe.warningTimer > 0;
      const isActive = pipe.activeTimer > 0;
      const nextGaugeState: 0 | 1 | 2 = isActive ? 2 : isWarn ? 1 : 0;
      if (nextGaugeState !== spRig.lastGaugeState) {
        spRig.gaugeDial.material =
          nextGaugeState === 2
            ? this.matGaugeActive.material
            : nextGaugeState === 1
              ? this.matGaugeWarn.material
              : this.matGaugeIdle.material;
        spRig.lastGaugeState = nextGaugeState;
      }
      spRig.gaugeDial.position.z = isWarn && !isActive ? 27 + Math.sin(timeSec * 42) * 0.45 : 27;

      if (isActive) {
        const clippedTiles = engine.getSteamPipeClippedRangeTiles(pipe);
        if (clippedTiles > 0) {
          const jetLen = Math.max(12, clippedTiles * ts - 10);
          const wobble = 1 + Math.sin(timeSec * 36 + pipe.wallTx) * 0.1;
          spRig.plumeGroup.visible = true;
          spRig.plumeOuter.scale.set(jetLen, wobble, wobble);
          spRig.plumeCore.scale.set(jetLen * 0.92, wobble * 0.95, wobble * 0.95);
        } else {
          spRig.plumeGroup.visible = false;
        }
      } else {
        spRig.plumeGroup.visible = false;
      }
    }

    // 7. Static 3D Blocking Ship Furniture
    for (let i = 0; i < this.staticPropVisuals.length; i++) {
      const pv = this.staticPropVisuals[i];
      if (pv.deck !== renderDeck || !isSphereInViewCull2D(pv.cx, pv.cy, pv.halfSpan, cull)) {
        pv.root.visible = false;
      } else {
        pv.root.visible = true;
      }
    }

    // 8. Loose World Pickups
    const activePickupIds = this.activePickupIdsScratch;
    activePickupIds.clear();
    for (const wp of engine.worldPickups) {
      if (wp.deck !== renderDeck) continue;
      if (!isSphereInViewCull2D(wp.x, wp.y, 28, cull)) continue;
      activePickupIds.add(wp.id);

      let vis = this.pickupVisuals.get(wp.id);
      if (!vis) {
        const group = new THREE.Group();
        const itemMesh = this.itemLib.createItemGroup(wp.item);
        const haloColor =
          wp.item === 'BACKPACK'
            ? 0xf97316
            : wp.item === 'MASTER_FUSE' ||
                wp.item === 'AVIATION_FUEL' ||
                wp.item === 'IGNITION_KEY' ||
                wp.item === 'ROTOR_FUSE'
              ? 0xfbbf24
              : wp.item === 'WINCH_CRANK' ||
                  wp.item === 'MARINE_BATTERY' ||
                  wp.item === 'HULL_PATCH'
                ? 0x38bdf8
                : wp.item === 'SUB_BATTERY' ||
                    wp.item === 'BALLAST_PUMP' ||
                    wp.item === 'DIVE_KEY'
                  ? 0x2dd4bf
                  : 0xa3e635;
        const baseTier: 0 | 1 = wp.item === 'MASTER_FUSE' ? 1 : 0;
        const haloMat = this.pickupHaloMats.get(haloColor * 10 + baseTier)!;
        const halo = new THREE.Mesh(this.pickupHaloGeom, haloMat.material);
        halo.position.z = 0.8;
        const hitMesh = new THREE.Mesh(this.pickupHitGeom, this.hitProxyMat);
        hitMesh.layers.set(1);
        hitMesh.userData = {
          pickKind: 'PICKUP',
          targetId: String(wp.id),
          ownerKey: `PICKUP:${wp.id}`,
        };
        group.add(halo, itemMesh, hitMesh);
        this.setRenderOrderRecursive(group, 7);
        halo.renderOrder = 15;
        hitMesh.renderOrder = 16;
        this.worldScene.add(group);
        vis = {
          deck: wp.deck,
          wx: wp.x,
          wy: wp.y,
          group,
          halo,
          haloColorHex: haloColor,
          isMasterFuse: wp.item === 'MASTER_FUSE',
          lastHaloTier: baseTier,
          hitMesh,
        };
        this.pickupVisuals.set(wp.id, vis);
      }
      vis.wx = wp.x;
      vis.wy = wp.y;
      const pulse = 1 + Math.sin(timeSec * 5 + wp.id) * 0.14;
      vis.group.visible = true;
      vis.group.position.set(wp.x, -wp.y, 0);
      const itemChild = vis.group.children[1];
      if (itemChild) {
        itemChild.position.z = 4.2 + Math.sin(timeSec * 3.4 + wp.id) * 1.8;
        itemChild.rotation.z = timeSec * 1.15 + wp.id;
      }
      if (vis.halo && vis.haloColorHex !== undefined) {
        const isTarget =
          hoveredTarget?.fromCursorRaycast !== false &&
          hoveredTarget?.kind === 'PICKUP' &&
          hoveredTarget.targetId === String(wp.id);
        const s = isTarget ? pulse * 1.24 : pulse;
        vis.halo.scale.set(s, s, 1);
        const nextTier: 0 | 1 | 2 = isTarget ? 2 : vis.isMasterFuse ? 1 : 0;
        if (nextTier !== vis.lastHaloTier) {
          const nextBundle = this.pickupHaloMats.get(vis.haloColorHex * 10 + nextTier);
          if (nextBundle) {
            vis.halo.material = nextBundle.material;
          }
          vis.lastHaloTier = nextTier;
        }
      }
    }
    for (const [id, vis] of this.pickupVisuals) {
      if (!activePickupIds.has(id)) {
        this.worldScene.remove(vis.group);
        this.pickupVisuals.delete(id);
      }
    }

    // 9. Dropped Lights (Flares & Glowsticks)
    const activeDroppedIds = this.activeDroppedIdsScratch;
    activeDroppedIds.clear();
    for (const dl of engine.droppedLights) {
      const lTx = Math.floor(dl.x / ts);
      const lTy = Math.floor(dl.y / ts);
      const dlDeck = engine.map.deckGrid[lTy]?.[lTx] ?? 'DECK_2';
      if (dlDeck !== renderDeck) continue;
      if (!isSphereInViewCull2D(dl.x, dl.y, 24, cull)) continue;
      activeDroppedIds.add(dl.id);

      let vis = this.droppedLightVisuals.get(dl.id);
      if (!vis) {
        const group = new THREE.Group();
        const mesh = this.itemLib.createItemGroup(dl.type === 'FLARE' ? 'FLARE' : 'GLOWSTICK');
        mesh.rotation.z = ((dl.id * 1.37) % (Math.PI * 2));
        group.add(mesh);

        let ember: THREE.Mesh | undefined;
        if (dl.type === 'FLARE') {
          ember = new THREE.Mesh(this.flareEmberGeom, this.flareEmberBundle.material);
          ember.position.set(Math.cos(mesh.rotation.z) * 6, Math.sin(mesh.rotation.z) * 6, 2.2);
          group.add(ember);
        }
        this.setRenderOrderRecursive(group, 7);
        if (ember) ember.renderOrder = 15;
        this.worldScene.add(group);
        vis = { deck: dlDeck, wx: dl.x, wy: dl.y, group, ember };
        this.droppedLightVisuals.set(dl.id, vis);
      }
      vis.wx = dl.x;
      vis.wy = dl.y;
      vis.group.visible = true;
      vis.group.position.set(dl.x, -dl.y, 0);
      if (vis.ember) {
        const s = 0.75 + 0.35 * Math.sin(timeSec * 28 + dl.id);
        vis.ember.scale.set(s, s, 1);
      }
    }
    for (const [id, vis] of this.droppedLightVisuals) {
      if (!activeDroppedIds.has(id)) {
        this.worldScene.remove(vis.group);
        this.droppedLightVisuals.delete(id);
      }
    }
  }

  public getWarmupMaterials(): Array<{ material: THREE.Material; needsColor: boolean }> {
    const out: Array<{ material: THREE.Material; needsColor: boolean }> = [
      ...this.itemLib.getWarmupMaterials(),
    ];
    for (const m of this.sharedMaterials) {
      out.push({
        material: m.material,
        needsColor: m === this.matVertexSolid,
      });
    }
    for (const m of this.basicMaterials) {
      if (m === this.hitProxyMat) continue;
      out.push({ material: m, needsColor: false });
    }
    return out;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const rig of this.containerRigs) this.worldScene.remove(rig.root);
    this.containerRigs = [];
    for (const hr of this.hidingRigs) this.worldScene.remove(hr.root);
    this.hidingRigs = [];
    for (const pm of this.paperMapRigs) this.worldScene.remove(pm.root);
    this.paperMapRigs = [];
    for (const fr of this.fuseRigs) this.worldScene.remove(fr.root);
    this.fuseRigs = [];
    for (const sr of this.switchRigs) this.worldScene.remove(sr.root);
    this.switchRigs = [];
    for (const spRig of this.steamRigs) this.worldScene.remove(spRig.root);
    this.steamRigs = [];
    for (const pv of this.staticPropVisuals) this.worldScene.remove(pv.root);
    this.staticPropVisuals = [];
    for (const vis of this.pickupVisuals.values()) {
      this.worldScene.remove(vis.group);
    }
    this.pickupVisuals.clear();
    for (const vis of this.droppedLightVisuals.values()) {
      this.worldScene.remove(vis.group);
    }
    this.droppedLightVisuals.clear();
    this.customPropMats.clear();
    this.pickupHaloMats.clear();

    for (const g of this.sharedGeoms) g.dispose();
    this.sharedGeoms = [];
    for (const m of this.sharedMaterials) m.material.dispose();
    this.sharedMaterials = [];
    for (const m of this.basicMaterials) m.dispose();
    this.basicMaterials = [];
    this.itemLib.dispose();
  }
}
