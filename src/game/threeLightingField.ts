import * as THREE from 'three/webgpu';
import { getRoomLightFlicker } from './lighting';
import { Door, ShipDeck, ShipMap, WALL_HEIGHT_RATIO } from './types';

export const MAX_SHIP_LIGHTS = 16;

// Occlusion grid texel codes stored in R channel (0..4)
export const OCC_OPEN = 0;
export const OCC_WALL = 1;
export const OCC_DOOR_H = 2; // Closed horizontal door leaf at y = (ty + 0.5) * ts
export const OCC_DOOR_V = 3; // Closed vertical door leaf at x = (tx + 0.5) * ts
export const OCC_VOID = 4;

export const EXTERIOR_DECK3_ROOM_SET = new Set([
  'Helideck',
  'Weather Deck',
  'Container Bay',
  'Forecastle',
  'Catwalk',
]);

export function isMapTileExterior(map: ShipMap, deck: ShipDeck, tx: number, ty: number): boolean {
  const bounds = map.deckBounds[deck];
  if (tx < 0 || tx >= map.width || ty < bounds.y1 || ty > bounds.y2) return true;
  const tile = map.tiles[ty]?.[tx];
  if (!tile || tile === 'VOID' || tile === 'EXTERIOR_DECK') return true;
  const room = map.roomGrid[ty]?.[tx];
  if (deck === 'DECK_3') return !room || EXTERIOR_DECK3_ROOM_SET.has(room);
  if (deck === 'DECK_2') return room === 'Lifeboat Davit';
  return false;
}

/**
 * Pure grid + door occlusion buffer backed by an RGBA8 DataTexture (NearestFilter, flipY=false).
 * Channels per tile (tx, ty):
 * - R: OCC_OPEN | OCC_WALL | OCC_DOOR_H | OCC_DOOR_V | OCC_VOID
 * - G: 1 if exterior / open-sky zone (moonlit + long-range sight), 0 if indoor
 * - B: deck index (0 = DECK_3, 1 = DECK_2, 2 = DECK_1)
 * - A: 255
 */
export class OcclusionGridBuffer {
  public readonly width: number;
  public readonly height: number;
  public readonly data: Uint8Array;
  public readonly texture: THREE.DataTexture;
  private doorTileIndices: number[] = [];
  private lastDoorSig = '';

  constructor(map: ShipMap) {
    this.width = map.width;
    this.height = map.height;
    this.data = new Uint8Array(this.width * this.height * 4);

    for (let ty = 0; ty < map.height; ty++) {
      const deck = map.deckGrid[ty]?.[0] ?? 'DECK_2';
      const deckIdx = deck === 'DECK_3' ? 0 : deck === 'DECK_2' ? 1 : 2;
      for (let tx = 0; tx < map.width; tx++) {
        const idx4 = (ty * map.width + tx) * 4;
        const tile = map.tiles[ty]?.[tx] ?? 'VOID';
        const code =
          tile === 'WALL' ? OCC_WALL : tile === 'VOID' ? OCC_VOID : OCC_OPEN;
        const ext = isMapTileExterior(map, deck, tx, ty) ? 1 : 0;
        this.data[idx4] = code;
        this.data[idx4 + 1] = ext;
        this.data[idx4 + 2] = deckIdx;
        this.data[idx4 + 3] = 255;
      }
    }

    for (const d of map.doors) {
      this.doorTileIndices.push(d.ty * map.width + d.tx);
    }

    this.texture = new THREE.DataTexture(
      this.data,
      this.width,
      this.height,
      THREE.RGBAFormat,
      THREE.UnsignedByteType
    );
    this.texture.minFilter = THREE.NearestFilter;
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.generateMipmaps = false;
    this.texture.flipY = false;
    this.texture.colorSpace = THREE.NoColorSpace;
    this.texture.needsUpdate = true;

    this.updateDoors(map.doors);
  }

  public updateDoors(doors: Door[]): boolean {
    let sig = '';
    for (let i = 0; i < doors.length; i++) {
      const d = doors[i];
      const closed = !d.isBroken && d.openProgress <= 0.35;
      sig += closed ? (d.orientation === 'H' ? 'H' : 'V') : 'O';
    }
    if (sig === this.lastDoorSig) return false;
    this.lastDoorSig = sig;

    for (let i = 0; i < doors.length; i++) {
      const d = doors[i];
      const tileIdx = this.doorTileIndices[i];
      const idx4 = tileIdx * 4;
      if (!d.isBroken && d.openProgress <= 0.35) {
        this.data[idx4] = d.orientation === 'H' ? OCC_DOOR_H : OCC_DOOR_V;
      } else {
        this.data[idx4] = OCC_OPEN;
      }
    }
    this.texture.needsUpdate = true;
    return true;
  }

  public getTileCode(tx: number, ty: number): number {
    if (tx < 0 || tx >= this.width || ty < 0 || ty >= this.height) return OCC_VOID;
    return this.data[(ty * this.width + tx) * 4];
  }

  public dispose(): void {
    this.texture.dispose();
  }
}

/**
 * Deterministic CPU reference of Amanatides–Woo 2D tile-grid DDA + thin closed-door centerline test.
 * Matches the GPU TSL `traceShipTileDdaTsl` algorithm step-for-step so we can unit-test every wall,
 * corner, and closed door case in Node without spinning up WebGL.
 */
export function traceTileOcclusionCpu(
  grid: OcclusionGridBuffer,
  tileSize: number,
  ox: number,
  oy: number,
  txPos: number,
  tyPos: number,
  maxSteps = 96
): number {
  const sx = ox / tileSize;
  const sy = oy / tileSize;
  const ex = txPos / tileSize;
  const ey = tyPos / tileSize;

  const dx = ex - sx;
  const dy = ey - sy;
  const distTiles = Math.hypot(dx, dy);
  if (distTiles < 0.002) return 1;

  const dirX = dx / distTiles;
  const dirY = dy / distTiles;

  let cx = Math.floor(sx);
  let cy = Math.floor(sy);
  const endX = Math.floor(ex);
  const endY = Math.floor(ey);

  const stepX = dirX >= 0 ? 1 : -1;
  const stepY = dirY >= 0 ? 1 : -1;

  const absDx = Math.abs(dirX);
  const absDy = Math.abs(dirY);
  const tDeltaX = absDx > 1e-5 ? 1 / absDx : 1e6;
  const tDeltaY = absDy > 1e-5 ? 1 / absDy : 1e6;

  let tMaxX =
    absDx > 1e-5
      ? (stepX > 0 ? cx + 1 - sx : sx - cx) * tDeltaX
      : 1e6;
  let tMaxY =
    absDy > 1e-5
      ? (stepY > 0 ? cy + 1 - sy : sy - cy) * tDeltaY
      : 1e6;

  const checkDoorBlocked = (tileX: number, tileY: number, code: number): boolean => {
    if (code === OCC_DOOR_H) {
      const planeY = tileY + 0.5;
      if (absDy > 1e-5) {
        const tCross = (planeY - sy) / dirY;
        if (tCross > 0.015 && tCross < distTiles - 0.045) {
          const xCross = sx + dirX * tCross;
          if (xCross >= tileX - 0.01 && xCross <= tileX + 1.01) return true;
        }
      } else if (Math.abs(sy - planeY) < 0.045 && distTiles > 0.15) {
        return true;
      }
    } else if (code === OCC_DOOR_V) {
      const planeX = tileX + 0.5;
      if (absDx > 1e-5) {
        const tCross = (planeX - sx) / dirX;
        if (tCross > 0.015 && tCross < distTiles - 0.045) {
          const yCross = sy + dirY * tCross;
          if (yCross >= tileY - 0.01 && yCross <= tileY + 1.01) return true;
        }
      } else if (Math.abs(sx - planeX) < 0.045 && distTiles > 0.15) {
        return true;
      }
    }
    return false;
  };

  // Check starting tile (wall/door leaf crossing inside origin tile)
  const startCode = grid.getTileCode(cx, cy);
  if (startCode === OCC_WALL) return 0;
  if (checkDoorBlocked(cx, cy, startCode)) return 0;
  if (cx === endX && cy === endY) return 1;

  for (let i = 0; i < maxSteps; i++) {
    const stepOnX = tMaxX <= tMaxY;
    const cornerTie = Math.abs(tMaxX - tMaxY) < 1e-4;
    const tNext = stepOnX ? tMaxX : tMaxY;
    if (tNext >= distTiles - 0.002) {
      return 1;
    }

    if (cornerTie) {
      // Exact diagonal corner crossing: check both orthogonal adjacent corner tiles first
      const cA = grid.getTileCode(cx + stepX, cy);
      const cB = grid.getTileCode(cx, cy + stepY);
      if (cA === OCC_WALL && cB === OCC_WALL) return 0;
      cx += stepX;
      cy += stepY;
      tMaxX += tDeltaX;
      tMaxY += tDeltaY;
    } else if (stepOnX) {
      cx += stepX;
      tMaxX += tDeltaX;
    } else {
      cy += stepY;
      tMaxY += tDeltaY;
    }

    const code = grid.getTileCode(cx, cy);
    if (code === OCC_WALL) return 0;
    if (checkDoorBlocked(cx, cy, code)) return 0;
    if (cx === endX && cy === endY) return 1;
  }

  return 1;
}

export interface PackedShipLightInput {
  x: number;
  y: number;
  z: number;
  range: number;
  r: number;
  g: number;
  b: number;
  intensity: number;
  dirX?: number;
  dirY?: number;
  cosInner?: number;
  cosOuter?: number; // <= -1.5 means omnidirectional point light
  priority?: number;
}

export interface RoomFixtureSpec {
  x: number;
  y: number;
  range: number;
}

export interface LightCollectionSource {
  map: ShipMap;
  renderDeck: ShipDeck;
  camX: number;
  camY: number;
  timeSec: number;
  poweredDecks: Record<ShipDeck, boolean>;
  roomFixturesCache: Map<string, RoomFixtureSpec[]>;
  brute: {
    x: number;
    y: number;
    angle: number;
    state: string;
    stairClimbTimer: number;
  };
  incomingStairId: string | null;
  droppedLights: Array<{
    id: number;
    x: number;
    y: number;
    type: 'FLARE' | 'GLOWSTICK';
    life: number;
  }>;
  escape: {
    heliState: string;
    lifeboatState: string;
    lifeboatParts: string[];
    lifeboatActivationProgress: number;
    submarineState: string;
  };
  doorPeekLight?: {
    x: number;
    y: number;
    angle: number;
    range: number;
    isLitSide: boolean;
  } | null;
  overrideRadius?: number;
}

/**
 * Packs up to MAX_SHIP_LIGHTS active lights into a Float32 RGBA DataTexture (MAX_SHIP_LIGHTS x 3):
 * - Row 0: (wx, wy, wz, range)
 * - Row 1: (r, g, b, intensity)
 * - Row 2: (dirX, dirY, cosInner, cosOuter)  [cosOuter < -1.5 => omni point light]
 */
export class ShipLightPacker {
  public readonly data = new Float32Array(MAX_SHIP_LIGHTS * 3 * 4);
  public readonly texture: THREE.DataTexture;
  public activeCount = 0;

  constructor() {
    this.texture = new THREE.DataTexture(
      this.data,
      MAX_SHIP_LIGHTS,
      3,
      THREE.RGBAFormat,
      THREE.FloatType
    );
    this.texture.minFilter = THREE.NearestFilter;
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.generateMipmaps = false;
    this.texture.flipY = false;
    this.texture.colorSpace = THREE.NoColorSpace;
    this.texture.needsUpdate = true;
  }

  private scoredScratch: Array<{ light: PackedShipLightInput; score: number }> = [];

  public pack(lights: PackedShipLightInput[], camX: number, camY: number): number {
    this.scoredScratch.length = 0;
    for (let i = 0; i < lights.length; i++) {
      const l = lights[i];
      if (l.intensity <= 0.005 || l.range <= 1) continue;
      const dist = Math.hypot(l.x - camX, l.y - camY);
      const priorityBoost = l.priority ?? 0;
      this.scoredScratch.push({ light: l, score: dist - priorityBoost * 1000 });
    }
    this.scoredScratch.sort((a, b) => a.score - b.score);

    const count = Math.min(MAX_SHIP_LIGHTS, this.scoredScratch.length);
    this.activeCount = count;
    this.data.fill(0);

    const rowStride = MAX_SHIP_LIGHTS * 4;
    for (let i = 0; i < count; i++) {
      const l = this.scoredScratch[i].light;
      const base0 = i * 4;
      const base1 = rowStride + i * 4;
      const base2 = rowStride * 2 + i * 4;

      this.data[base0] = l.x;
      this.data[base0 + 1] = l.y;
      this.data[base0 + 2] = l.z;
      this.data[base0 + 3] = l.range;

      this.data[base1] = l.r;
      this.data[base1 + 1] = l.g;
      this.data[base1 + 2] = l.b;
      this.data[base1 + 3] = l.intensity;

      this.data[base2] = l.dirX ?? 1;
      this.data[base2 + 1] = l.dirY ?? 0;
      this.data[base2 + 2] = l.cosInner ?? 1;
      this.data[base2 + 3] = l.cosOuter ?? -2;
    }

    this.texture.needsUpdate = true;
    return count;
  }

  public dispose(): void {
    this.texture.dispose();
  }
}

const collectedLightsScratch: PackedShipLightInput[] = [];

export function collectShipLights(src: LightCollectionSource): PackedShipLightInput[] {
  const {
    map,
    renderDeck,
    camX,
    camY,
    timeSec,
    poweredDecks,
    roomFixturesCache,
    brute,
    incomingStairId,
    droppedLights,
    escape,
    doorPeekLight,
  } = src;

  const ts = map.tileSize;
  const wallH = ts * WALL_HEIGHT_RATIO;
  const fixtureZ = wallH - 5;
  const maxCull = src.overrideRadius ?? 2200;
  collectedLightsScratch.length = 0;
  const out = collectedLightsScratch;
  const deckPowered = poweredDecks[renderDeck];

  // 1. Turned-on Room Light Fixtures
  for (const sw of map.lightSwitches) {
    if (!sw.isOn) continue;
    const swDeck = map.deckGrid[sw.ty]?.[sw.tx] ?? 'DECK_2';
    if (swDeck !== renderDeck) continue;

    const fixtures = roomFixturesCache.get(sw.id) ?? [{ x: sw.x, y: sw.y, range: 360 }];
    const bruteDist = Math.hypot(brute.x - sw.x, brute.y - sw.y);
    const flk = deckPowered
      ? { intensity: 1, sputterAmount: 0 }
      : getRoomLightFlicker(sw.id, timeSec, bruteDist);

    const sputter = flk.sputterAmount > 0.35;
    const r = sputter ? 0.85 : 1.0;
    const g = sputter ? 0.91 : 0.92;
    const b = sputter ? 0.98 : 0.76;

    for (let i = 0; i < fixtures.length; i++) {
      const fx = fixtures[i];
      if (Math.hypot(fx.x - camX, fx.y - camY) > maxCull + fx.range) continue;
      out.push({
        x: fx.x,
        y: fx.y,
        z: fixtureZ,
        range: Math.max(fx.range, 410),
        r,
        g,
        b,
        intensity: 1.48 * flk.intensity,
        priority: 2,
      });
    }
  }

  // 2. Master-Fuse Powered Corridor Ceiling Lights
  if (deckPowered) {
    for (let i = 0; i < map.corridorLights.length; i++) {
      const cl = map.corridorLights[i];
      if (cl.deck !== renderDeck) continue;
      if (Math.hypot(cl.x - camX, cl.y - camY) > maxCull + cl.range) continue;
      out.push({
        x: cl.x,
        y: cl.y,
        z: fixtureZ,
        range: cl.range,
        r: 1.0,
        g: 0.9,
        b: 0.72,
        intensity: 1.32,
        priority: 1,
      });
    }
  }

  // 3. Brute Searchlight Cone + Molten Furnace Aura
  if (brute.stairClimbTimer <= 0) {
    const bTy = Math.floor(brute.y / ts);
    const bounds = map.deckBounds[renderDeck];
    if (bTy >= bounds.y1 && bTy <= bounds.y2) {
      const isChasing = brute.state === 'CHASE' || brute.state === 'SMASH_DOOR';
      const isStunned = brute.state === 'STUNNED';
      const ox = brute.x + Math.cos(brute.angle) * 8;
      const oy = brute.y + Math.sin(brute.angle) * 8;
      const range = isStunned ? 190 : isChasing ? 460 : 380;
      const intensity = isStunned
        ? 0.35 + 0.14 * Math.sin(timeSec * 28)
        : isChasing
          ? 1.85
          : 1.45;
      const outerHalfRad = ((isChasing ? 35 : 31) * Math.PI) / 180;
      const innerHalfRad = (11 * Math.PI) / 180;

      out.push({
        x: ox,
        y: oy,
        z: 28,
        range,
        r: 1.0,
        g: isChasing ? 0.52 : 0.66,
        b: isChasing ? 0.2 : 0.32,
        intensity,
        dirX: Math.cos(brute.angle),
        dirY: Math.sin(brute.angle),
        cosInner: Math.cos(innerHalfRad),
        cosOuter: Math.cos(outerHalfRad),
        priority: 5,
      });

      if (!isStunned) {
        out.push({
          x: brute.x + Math.cos(brute.angle) * 6,
          y: brute.y + Math.sin(brute.angle) * 6,
          z: 26,
          range: isChasing ? 125 : 95,
          r: 1.0,
          g: 0.42,
          b: 0.14,
          intensity: isChasing ? 0.95 : 0.55,
          priority: 5,
        });
      }
    }
  }

  // 4. Incoming Brute Stairwell Warning Pulse
  if (incomingStairId) {
    const st = map.stairwells.find((s) => s.id === incomingStairId);
    if (st && st.deck === renderDeck) {
      const pulse = 0.72 + 0.28 * Math.sin(timeSec * 10);
      out.push({
        x: st.x,
        y: st.y,
        z: 18,
        range: 205,
        r: 1.0,
        g: 0.5,
        b: 0.15,
        intensity: 1.05 * pulse,
        priority: 5,
      });
    }
  }

  // 5. Closed-Door Keyhole Peek Beam (only when peeking from dark side)
  if (doorPeekLight) {
    const halfCone = ((doorPeekLight.isLitSide ? 28 : 22) * Math.PI) / 180;
    out.push({
      x: doorPeekLight.x,
      y: doorPeekLight.y,
      z: 28,
      range: doorPeekLight.range,
      r: 0.96,
      g: 0.94,
      b: 0.86,
      intensity: doorPeekLight.isLitSide ? 0.45 : 1.05,
      dirX: Math.cos(doorPeekLight.angle),
      dirY: Math.sin(doorPeekLight.angle),
      cosInner: Math.cos(halfCone * 0.45),
      cosOuter: Math.cos(halfCone),
      priority: 6,
    });
  }

  // 6. Dropped Flares & Glowsticks
  for (const dl of droppedLights) {
    const lTx = Math.floor(dl.x / ts);
    const lTy = Math.floor(dl.y / ts);
    if ((map.deckGrid[lTy]?.[lTx] ?? 'DECK_2') !== renderDeck) continue;
    if (Math.hypot(dl.x - camX, dl.y - camY) > maxCull + 260) continue;
    if (dl.type === 'FLARE') {
      const flicker = 0.88 + 0.12 * Math.sin(timeSec * 24 + dl.id);
      out.push({
        x: dl.x,
        y: dl.y,
        z: 8,
        range: 235 + Math.sin(timeSec * 22) * 14,
        r: 1.0,
        g: 0.42,
        b: 0.52,
        intensity: 1.12 * flicker,
        priority: 4,
      });
    } else {
      const fade = dl.life < 8 ? 0.35 + 0.65 * (dl.life / 8) : 1.0;
      out.push({
        x: dl.x,
        y: dl.y,
        z: 8,
        range: 165,
        r: 0.25,
        g: 0.95,
        b: 0.68,
        intensity: 0.92 * fade,
        priority: 4,
      });
    }
  }

  // 7. Escape Zone Beacons
  if (renderDeck === 'DECK_3') {
    if (Math.hypot(map.heliPos.x - camX, map.heliPos.y - camY) <= maxCull + 240) {
      out.push({
        x: map.heliPos.x,
        y: map.heliPos.y,
        z: 42,
        range: escape.heliState !== 'IDLE' ? 210 : 165,
        r: 1.0,
        g: 0.78,
        b: 0.34,
        intensity: escape.heliState !== 'IDLE' ? 0.92 : 0.68,
        priority: 3,
      });
    }
  } else if (renderDeck === 'DECK_2') {
    const bTx = map.lifeboatPos.tx;
    const bTy = map.lifeboatPos.ty;
    const voidNorth = map.tiles[bTy - 1]?.[bTx] === 'VOID';
    const outSign = voidNorth ? -1 : 1;
    const boatSwing =
      escape.lifeboatState === 'READY'
        ? 1
        : escape.lifeboatState === 'ACTIVATING'
          ? escape.lifeboatActivationProgress
          : 0;
    const bx = map.lifeboatPos.x + 14;
    const by = map.lifeboatPos.y + outSign * boatSwing * 32;
    if (Math.hypot(bx - camX, by - camY) <= maxCull + 240) {
      const hasBattery = escape.lifeboatParts.includes('MARINE_BATTERY');
      out.push({
        x: bx,
        y: by,
        z: 36,
        range: hasBattery ? 215 : 175,
        r: 0.36,
        g: 0.78,
        b: 1.0,
        intensity: hasBattery ? 0.88 : 0.65,
        priority: 3,
      });
    }
  } else if (renderDeck === 'DECK_1') {
    if (Math.hypot(map.submarinePos.x - camX, map.submarinePos.y - camY) <= maxCull + 240) {
      out.push({
        x: map.submarinePos.x,
        y: map.submarinePos.y,
        z: 32,
        range: escape.submarineState !== 'IDLE' ? 220 : 175,
        r: 0.22,
        g: 0.92,
        b: 0.84,
        intensity: escape.submarineState !== 'IDLE' ? 0.92 : 0.68,
        priority: 3,
      });
    }
  }

  return out;
}
