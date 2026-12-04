import * as THREE from 'three/webgpu';
import { mergeGeometries, MergeGeometryPart } from './threeGeometryMerge';
import {
  createShadedCharacterMaterial,
  ShadedCharacterMaterialBundle,
  ShipLightingUniforms,
} from './threeTsl';
import { ItemId } from './types';

function makeBox(w: number, d: number, h: number): THREE.BoxGeometry {
  const g = new THREE.BoxGeometry(w, d, h);
  g.translate(0, 0, h * 0.5);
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

const ITEM_COLORS = {
  steelDark: 0x334155,
  steelLight: 0xcbd5e1,
  brass: 0xd97706,
  copper: 0xc2410c,
  redPaint: 0xb91c1c,
  redRubber: 0xdc2626,
  yellow: 0xfacc15,
  orange: 0xea580c,
  navy: 0x1e3a5f,
  sky: 0x38bdf8,
  teal: 0x0d9488,
  porcelain: 0xe2e8f0,
  rubberBlack: 0x0f172a,
} as const;

type GlowTone = 'amber' | 'emerald' | 'flare';

interface CachedItemGeoms {
  solidGeom: THREE.BufferGeometry;
  glowGeom?: THREE.BufferGeometry;
  glowTone?: GlowTone;
}

const ALL_ITEM_IDS: ItemId[] = [
  'BACKPACK',
  'MASTER_FUSE',
  'BOLT_CUTTERS',
  'FLARE',
  'GLOWSTICK',
  'BATTERY_PACK',
  'FIRE_EXTINGUISHER',
  'AVIATION_FUEL',
  'ROTOR_FUSE',
  'IGNITION_KEY',
  'HULL_PATCH',
  'WINCH_CRANK',
  'MARINE_BATTERY',
  'SUB_BATTERY',
  'BALLAST_PUMP',
  'DIVE_KEY',
];

export class Item3DLibrary {
  private cachedGeoms = new Map<ItemId, CachedItemGeoms>();
  private sharedMaterials: ShadedCharacterMaterialBundle[] = [];
  private disposed = false;

  // Consolidated item materials: 1 vertex-colored solid + 3 lightweight emissive accents
  private matSolidVertex: ShadedCharacterMaterialBundle;
  private matAmberGlow: ShadedCharacterMaterialBundle;
  private matEmeraldGlow: ShadedCharacterMaterialBundle;
  private matFlareGlow: ShadedCharacterMaterialBundle;

  constructor(shipUniforms?: ShipLightingUniforms) {
    const reg = (opts: Parameters<typeof createShadedCharacterMaterial>[0]) => {
      const b = createShadedCharacterMaterial({ ...opts, shipUniforms });
      this.sharedMaterials.push(b);
      return b;
    };

    this.matSolidVertex = reg({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.44,
      metalness: 0.42,
    });
    this.matAmberGlow = reg({
      color: 0xfbbf24,
      roughness: 0.22,
      metalness: 0.2,
      emissiveColor: 0xf59e0b,
      emissiveStrength: 0.55,
    });
    this.matEmeraldGlow = reg({
      color: 0x4ade80,
      roughness: 0.2,
      metalness: 0.1,
      emissiveColor: 0x22c55e,
      emissiveStrength: 0.72,
    });
    this.matFlareGlow = reg({
      color: 0xfb7185,
      roughness: 0.25,
      metalness: 0.1,
      emissiveColor: 0xf43f5e,
      emissiveStrength: 0.65,
    });

    for (const id of ALL_ITEM_IDS) {
      this.cachedGeoms.set(id, this.buildCachedItem(id));
    }
  }

  private buildCachedItem(item: ItemId): CachedItemGeoms {
    const solid: MergeGeometryPart[] = [];
    const glow: MergeGeometryPart[] = [];
    let glowTone: GlowTone | undefined;

    switch (item) {
      case 'BACKPACK': {
        solid.push(
          { geom: makeBox(11.5, 13.5, 7.5), color: ITEM_COLORS.navy },
          { geom: makeBox(9.2, 6.2, 2.2), color: ITEM_COLORS.orange, position: [0, -1.8, 7.2] },
          { geom: makeBox(10.6, 8.2, 1.4), color: ITEM_COLORS.navy, position: [0, 1.6, 7.2] },
          { geom: makeBox(2.0, 11.0, 1.2), color: ITEM_COLORS.rubberBlack, position: [-3.4, 0, 0.2] },
          { geom: makeBox(2.0, 11.0, 1.2), color: ITEM_COLORS.rubberBlack, position: [3.4, 0, 0.2] },
          { geom: makeBox(1.8, 1.8, 1.5), color: ITEM_COLORS.brass, position: [-2.9, 3.0, 7.8] },
          { geom: makeBox(1.8, 1.8, 1.5), color: ITEM_COLORS.brass, position: [2.9, 3.0, 7.8] },
          { geom: makeBox(4.8, 1.4, 1.6), color: ITEM_COLORS.orange, position: [0, -6.4, 6.6] }
        );
        break;
      }

      case 'MASTER_FUSE': {
        solid.push(
          { geom: makeCyl(3.0, 3.0, 3.4, 12, true), color: ITEM_COLORS.brass, position: [-4.8, 0, 3.4], rotation: [0, 0, Math.PI * 0.5] },
          { geom: makeCyl(3.0, 3.0, 3.4, 12, true), color: ITEM_COLORS.brass, position: [4.8, 0, 3.4], rotation: [0, 0, Math.PI * 0.5] },
          { geom: makeCyl(2.5, 2.5, 6.4, 12, true), color: ITEM_COLORS.porcelain, position: [0, 0, 3.4], rotation: [0, 0, Math.PI * 0.5] },
          { geom: makeCyl(3.15, 3.15, 1.2, 12, true), color: ITEM_COLORS.copper, position: [0, 0, 3.4], rotation: [0, 0, Math.PI * 0.5] }
        );
        glow.push({ geom: makeBox(4.4, 2.4, 2.4), position: [0, 0, 4.4] });
        glowTone = 'amber';
        break;
      }

      case 'BOLT_CUTTERS': {
        solid.push(
          { geom: makeBox(8.8, 2.0, 2.0), color: ITEM_COLORS.redRubber, position: [-2.8, -2.0, 0.2], rotation: [0, 0, 0.2] },
          { geom: makeBox(8.8, 2.0, 2.0), color: ITEM_COLORS.redRubber, position: [-2.8, 2.0, 0.2], rotation: [0, 0, -0.2] },
          { geom: makeBox(4.6, 1.3, 1.6), color: ITEM_COLORS.steelDark, position: [2.0, -1.2, 0.4], rotation: [0, 0, 0.18] },
          { geom: makeBox(4.6, 1.3, 1.6), color: ITEM_COLORS.steelDark, position: [2.0, 1.2, 0.4], rotation: [0, 0, -0.18] },
          { geom: makeBox(4.2, 4.4, 2.0), color: ITEM_COLORS.steelLight, position: [5.4, 0, 0.3] },
          { geom: makeCyl(1.4, 1.4, 2.5, 10), color: ITEM_COLORS.brass, position: [4.1, 0, 0.2] }
        );
        break;
      }

      case 'FLARE': {
        solid.push(
          { geom: makeCyl(2.0, 2.0, 11.0, 12, true), color: ITEM_COLORS.redPaint, position: [0, 0, 2.2], rotation: [0, 0, Math.PI * 0.5] },
          { geom: makeCyl(2.25, 2.25, 1.8, 12, true), color: ITEM_COLORS.rubberBlack, position: [3.4, 0, 2.2], rotation: [0, 0, Math.PI * 0.5] },
          { geom: makeCyl(2.15, 2.15, 1.5, 12, true), color: ITEM_COLORS.brass, position: [-5.2, 0, 2.2], rotation: [0, 0, Math.PI * 0.5] }
        );
        glow.push({ geom: makeCyl(1.75, 2.1, 2.2, 12, true), position: [5.6, 0, 2.2], rotation: [0, 0, Math.PI * 0.5] });
        glowTone = 'flare';
        break;
      }

      case 'GLOWSTICK': {
        solid.push(
          { geom: makeCyl(1.8, 1.8, 2.0, 8, true), color: ITEM_COLORS.rubberBlack, position: [-4.8, 0, 1.8], rotation: [0, 0, Math.PI * 0.5] },
          { geom: makeCyl(1.7, 1.7, 1.5, 8, true), color: ITEM_COLORS.steelDark, position: [5.0, 0, 1.8], rotation: [0, 0, Math.PI * 0.5] }
        );
        glow.push({ geom: makeCyl(1.5, 1.5, 10.6, 12, true), position: [0, 0, 1.8], rotation: [0, 0, Math.PI * 0.5] });
        glowTone = 'emerald';
        break;
      }

      case 'BATTERY_PACK': {
        solid.push(
          { geom: makeBox(9.0, 6.2, 5.2), color: ITEM_COLORS.rubberBlack },
          { geom: makeBox(9.2, 6.4, 2.6), color: ITEM_COLORS.yellow, position: [0, 0, 1.2] },
          { geom: makeCyl(1.1, 1.1, 1.8, 10), color: ITEM_COLORS.brass, position: [-2.2, 0, 5.1] },
          { geom: makeCyl(1.1, 1.1, 1.8, 10), color: ITEM_COLORS.copper, position: [2.2, 0, 5.1] }
        );
        break;
      }

      case 'FIRE_EXTINGUISHER': {
        solid.push(
          { geom: makeCyl(2.8, 2.8, 10.5, 14, true), color: ITEM_COLORS.redPaint, position: [-0.6, 0, 3.0], rotation: [0, 0, Math.PI * 0.5] },
          { geom: makeCyl(1.4, 1.8, 2.2, 10, true), color: ITEM_COLORS.brass, position: [5.4, 0, 3.0], rotation: [0, 0, Math.PI * 0.5] },
          { geom: makeCyl(1.6, 0.7, 3.4, 10, true), color: ITEM_COLORS.rubberBlack, position: [4.5, 2.6, 3.8], rotation: [0, 0, Math.PI * 0.2] },
          { geom: makeBox(4.8, 5.9, 2.4), color: ITEM_COLORS.porcelain, position: [-0.8, 0, 3.6] }
        );
        break;
      }

      case 'AVIATION_FUEL': {
        solid.push(
          { geom: makeBox(9.6, 6.8, 9.2), color: ITEM_COLORS.redPaint },
          { geom: makeBox(6.8, 7.2, 5.4), color: ITEM_COLORS.copper, position: [-0.4, 0, 1.8] },
          { geom: makeBox(5.6, 1.8, 1.8), color: ITEM_COLORS.steelDark, position: [-1.2, 0, 9.2] },
          { geom: makeCyl(1.1, 1.3, 3.2, 10), color: ITEM_COLORS.brass, position: [3.6, 0, 8.8], rotation: [0, 0.45, 0] }
        );
        break;
      }

      case 'ROTOR_FUSE': {
        solid.push(
          { geom: makeBox(9.4, 6.8, 4.6), color: ITEM_COLORS.steelDark },
          { geom: makeBox(2.2, 1.3, 2.2), color: ITEM_COLORS.brass, position: [-5.4, -1.8, 1.0] },
          { geom: makeBox(2.2, 1.3, 2.2), color: ITEM_COLORS.brass, position: [-5.4, 1.8, 1.0] },
          { geom: makeCyl(1.7, 1.7, 2.0, 10), color: ITEM_COLORS.copper, position: [2.2, 0, 4.8] }
        );
        glow.push({ geom: makeBox(7.4, 5.0, 1.4), position: [0, 0, 4.6] });
        glowTone = 'amber';
        break;
      }

      case 'IGNITION_KEY': {
        solid.push(
          { geom: makeCyl(2.2, 2.2, 1.2, 10), color: ITEM_COLORS.brass, position: [1.8, 0, 1.0] },
          { geom: makeBox(5.4, 1.2, 1.0), color: ITEM_COLORS.brass, position: [4.8, 0, 1.1] },
          { geom: makeBox(2.6, 1.4, 1.0), color: ITEM_COLORS.steelLight, position: [5.8, 0.9, 1.1] }
        );
        glow.push({ geom: makeBox(6.8, 3.4, 1.4), position: [-2.5, 0, 0.8] });
        glowTone = 'amber';
        break;
      }

      case 'HULL_PATCH': {
        solid.push(
          { geom: makeBox(11.6, 8.8, 1.8), color: ITEM_COLORS.sky },
          { geom: makeBox(11.8, 2.0, 2.3), color: ITEM_COLORS.rubberBlack },
          { geom: makeBox(2.0, 9.2, 2.6), color: ITEM_COLORS.steelLight, position: [-3.4, 0, 0] },
          { geom: makeBox(2.0, 9.2, 2.6), color: ITEM_COLORS.steelLight, position: [3.4, 0, 0] }
        );
        break;
      }

      case 'WINCH_CRANK': {
        solid.push(
          { geom: makeCyl(2.4, 2.4, 3.6, 12), color: ITEM_COLORS.steelDark, position: [-4.2, 0, 0] },
          { geom: makeBox(9.2, 2.2, 1.8), color: ITEM_COLORS.steelLight, position: [0.2, 0, 1.8] },
          { geom: makeCyl(1.3, 1.3, 4.6, 10), color: ITEM_COLORS.sky, position: [4.4, 0, 3.0] }
        );
        break;
      }

      case 'MARINE_BATTERY': {
        solid.push(
          { geom: makeBox(10.8, 7.6, 6.2), color: ITEM_COLORS.rubberBlack },
          { geom: makeBox(11.2, 8.0, 1.8), color: ITEM_COLORS.sky, position: [0, 0, 6.0] },
          { geom: makeCyl(1.1, 1.1, 1.8, 10), color: ITEM_COLORS.steelLight, position: [-3.0, -1.6, 7.6] },
          { geom: makeCyl(1.1, 1.1, 1.8, 10), color: ITEM_COLORS.redPaint, position: [3.0, -1.6, 7.6] },
          { geom: makeBox(7.0, 1.4, 1.2), color: ITEM_COLORS.brass, position: [0, 1.8, 7.6] }
        );
        break;
      }

      case 'SUB_BATTERY': {
        solid.push(
          { geom: makeBox(10.6, 7.4, 6.2), color: ITEM_COLORS.teal },
          { geom: makeBox(11.0, 7.8, 1.8), color: ITEM_COLORS.steelDark, position: [0, 0, 6.0] },
          { geom: makeCyl(1.1, 1.1, 1.6, 10), color: ITEM_COLORS.brass, position: [-3.5, 0, 7.6] },
          { geom: makeCyl(1.1, 1.1, 1.6, 10), color: ITEM_COLORS.copper, position: [3.5, 0, 7.6] }
        );
        glow.push({ geom: makeBox(3.4, 2.6, 0.9), position: [0, 0, 7.8] });
        glowTone = 'emerald';
        break;
      }

      case 'BALLAST_PUMP': {
        solid.push(
          { geom: makeBox(9.2, 7.6, 1.4), color: ITEM_COLORS.steelDark },
          { geom: makeCyl(4.4, 4.4, 4.4, 14), color: ITEM_COLORS.teal },
          { geom: makeCyl(2.4, 2.4, 5.6, 12, true), color: ITEM_COLORS.brass, position: [3.2, 0, 2.4], rotation: [0, 0, Math.PI * 0.5] },
          { geom: makeCyl(2.4, 2.4, 2.2, 12), color: ITEM_COLORS.steelLight, position: [-1.0, 0, 4.2] }
        );
        break;
      }

      case 'DIVE_KEY': {
        solid.push(
          { geom: makeBox(8.6, 5.4, 1.8), color: ITEM_COLORS.teal },
          { geom: makeBox(8.8, 1.8, 2.4), color: ITEM_COLORS.steelDark, position: [0, -1.6, 0] },
          { geom: makeBox(2.8, 3.6, 2.1), color: ITEM_COLORS.brass, position: [3.4, 0.5, 0] }
        );
        glow.push({ geom: makeCyl(1.0, 1.0, 2.2, 10), position: [-2.2, 0.6, 0.2] });
        glowTone = 'emerald';
        break;
      }
    }

    const solidGeom = mergeGeometries(solid, { vertexColors: true, disposeInputs: true });
    const glowGeom =
      glow.length > 0
        ? mergeGeometries(glow, { vertexColors: false, disposeInputs: true })
        : undefined;
    return { solidGeom, glowGeom, glowTone };
  }

  public createItemGroup(item: ItemId): THREE.Group {
    const root = new THREE.Group();
    root.name = `item_${item}`;
    const cached = this.cachedGeoms.get(item);
    if (!cached) return root;

    const solidMesh = new THREE.Mesh(cached.solidGeom, this.matSolidVertex.material);
    root.add(solidMesh);

    if (cached.glowGeom && cached.glowTone) {
      const glowMat =
        cached.glowTone === 'emerald'
          ? this.matEmeraldGlow.material
          : cached.glowTone === 'flare'
            ? this.matFlareGlow.material
            : this.matAmberGlow.material;
      root.add(new THREE.Mesh(cached.glowGeom, glowMat));
    }

    return root;
  }

  public getWarmupMaterials(): Array<{ material: THREE.Material; needsColor: boolean }> {
    return [
      { material: this.matSolidVertex.material, needsColor: true },
      { material: this.matAmberGlow.material, needsColor: false },
      { material: this.matEmeraldGlow.material, needsColor: false },
      { material: this.matFlareGlow.material, needsColor: false },
    ];
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const c of this.cachedGeoms.values()) {
      c.solidGeom.dispose();
      c.glowGeom?.dispose();
    }
    this.cachedGeoms.clear();
    for (const m of this.sharedMaterials) m.material.dispose();
    this.sharedMaterials = [];
  }
}
