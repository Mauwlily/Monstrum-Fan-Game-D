import { EXTERIOR_DECK3_ROOM_SET } from './threeLightingField';
import { ShipDeck, ShipMap, WALL_HEIGHT_RATIO } from './types';

export type Grid3DOccluderKind = 'WALL' | 'WALLCAP' | 'CEILING';

export interface Grid3DOcclusionHit {
  t: number;
  kind: Grid3DOccluderKind;
  ownerKey: string;
}

/**
 * Checks whether a tile on `deck` has an overhead ceiling mesh matching `ShipStructure3D`
 * (`buildDeckWallMeshes` in `threeStructure.ts`).
 */
export function tileHasDeckCeiling(
  map: ShipMap,
  deck: ShipDeck,
  tx: number,
  ty: number,
  upStairTileSet?: ReadonlySet<number>
): boolean {
  const bounds = map.deckBounds[deck];
  if (tx < 0 || tx >= map.width || ty < bounds.y1 || ty > bounds.y2) return false;
  const tile = map.tiles[ty]?.[tx];
  if (!tile || tile === 'VOID') return false;

  if (upStairTileSet) {
    if (upStairTileSet.has(ty * map.width + tx)) return false;
  } else {
    for (let i = 0; i < map.stairwells.length; i++) {
      const st = map.stairwells[i];
      if (st.deck === deck && st.direction === 'UP' && st.tx === tx && st.ty === ty) {
        return false;
      }
    }
  }

  const isIndoor = (cx: number, cy: number): boolean => {
    const ct = map.tiles[cy]?.[cx];
    if (!ct || ct === 'VOID' || ct === 'EXTERIOR_DECK') return false;
    const room = map.roomGrid[cy]?.[cx];
    if (deck === 'DECK_3') return !EXTERIOR_DECK3_ROOM_SET.has(room);
    if (deck === 'DECK_2') return room !== 'Lifeboat Davit';
    return true;
  };

  if (tile !== 'WALL') {
    return isIndoor(tx, ty);
  }

  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const nx = tx + dx;
      const ny = ty + dy;
      if (ny < bounds.y1 || ny > bounds.y2 || nx < 0 || nx >= map.width) continue;
      const nt = map.tiles[ny]?.[nx];
      if (nt && nt !== 'VOID' && nt !== 'WALL' && isIndoor(nx, ny)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Fast exact 3D Amanatides-Woo DDA raycast against active-deck walls (`worldSides`),
 * wall top caps (`worldCaps`), and indoor ceilings (`worldCeilings`), replacing
 * full-deck ~7,000-triangle CPU `Raycaster.intersectObjects` sweeps.
 *
 * Coordinates are in 2D map-space pixels (x right, y south, z up) with normalized
 * direction `(dx, dy, dz)` so parametric `t` equals Euclidean 3D world distance.
 */
export function traceGrid3DOcclusion(
  map: ShipMap,
  deck: ShipDeck,
  ceilingsVisible: boolean,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDist: number,
  upStairTileSet?: ReadonlySet<number>,
  outHit?: Grid3DOcclusionHit
): Grid3DOcclusionHit | null {
  if (maxDist <= 0.01) return null;

  const ts = map.tileSize;
  const wallH = ts * WALL_HEIGHT_RATIO;
  const bounds = map.deckBounds[deck];
  const wallKey = `WALL:${deck}`;
  const capKey = `WALLCAP:${deck}`;
  const ceilKey = `CEILING:${deck}`;

  let bestT = maxDist;
  let bestKind: Grid3DOccluderKind | null = null;

  // 1. Check horizontal ceiling plane at z = wallH (both looking up from below and down from above)
  if (ceilingsVisible && Math.abs(dz) > 1e-6) {
    const tCeil = (wallH - oz) / dz;
    if (tCeil > 0.05 && tCeil < bestT) {
      const hx = ox + dx * tCeil;
      const hy = oy + dy * tCeil;
      const ctx = Math.floor(hx / ts);
      const cty = Math.floor(hy / ts);
      if (tileHasDeckCeiling(map, deck, ctx, cty, upStairTileSet)) {
        bestT = tCeil;
        bestKind = 'CEILING';
      }
    }
  }

  // 2. Skip 2D DDA if the entire segment stays strictly above wallH
  const endZ = oz + dz * bestT;
  if (oz > wallH && endZ > wallH) {
    if (!bestKind) return null;
    if (outHit) {
      outHit.t = bestT;
      outHit.kind = bestKind;
      outHit.ownerKey = ceilKey;
      return outHit;
    }
    return { t: bestT, kind: bestKind, ownerKey: ceilKey };
  }

  // Clamp ray start forward onto bounding deck X/Y/Z if ray begins outside or far above
  const sx = ox / ts;
  const sy = oy / ts;
  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);
  const hasDx = absDx > 1e-6;
  const hasDy = absDy > 1e-6;

  let cx = Math.floor(sx);
  let cy = Math.floor(sy);
  const stepX = dx >= 0 ? 1 : -1;
  const stepY = dy >= 0 ? 1 : -1;
  const tDeltaX = hasDx ? ts / absDx : 1e12;
  const tDeltaY = hasDy ? ts / absDy : 1e12;

  let tMaxX = hasDx
    ? (stepX > 0 ? cx + 1 - sx : sx - cx) * tDeltaX
    : 1e12;
  let tMaxY = hasDy
    ? (stepY > 0 ? cy + 1 - sy : sy - cy) * tDeltaY
    : 1e12;

  let tCurrent = 0;
  const maxSteps = Math.ceil(bestT / ts) * 2 + 8;

  for (let step = 0; step < maxSteps; step++) {
    const tNext = tMaxX < tMaxY ? tMaxX : tMaxY;
    const tExit = tNext < bestT ? tNext : bestT;

    if (
      cx >= 0 &&
      cx < map.width &&
      cy >= bounds.y1 &&
      cy <= bounds.y2 &&
      map.tiles[cy][cx] === 'WALL'
    ) {
      const zAtEntry = oz + dz * tCurrent;
      const zAtExit = oz + dz * tExit;
      if (zAtEntry >= -0.05 && zAtEntry <= wallH + 0.05) {
        bestT = tCurrent;
        bestKind = 'WALL';
        break;
      }
      if (zAtEntry > wallH && zAtExit <= wallH && dz < -1e-6) {
        const tCap = (wallH - oz) / dz;
        if (tCap >= tCurrent - 0.01 && tCap <= tExit + 0.01 && tCap < bestT) {
          bestT = tCap;
          bestKind = 'WALLCAP';
          break;
        }
      }
      if (zAtEntry < 0 && zAtExit >= 0 && dz > 1e-6) {
        const tBot = -oz / dz;
        if (tBot >= tCurrent - 0.01 && tBot <= tExit + 0.01 && tBot < bestT) {
          bestT = tBot;
          bestKind = 'WALL';
          break;
        }
      }
    }

    if (tNext >= bestT) break;
    tCurrent = tNext;

    if (Math.abs(tMaxX - tMaxY) < 1e-5) {
      cx += stepX;
      cy += stepY;
      tMaxX += tDeltaX;
      tMaxY += tDeltaY;
    } else if (tMaxX < tMaxY) {
      cx += stepX;
      tMaxX += tDeltaX;
    } else {
      cy += stepY;
      tMaxY += tDeltaY;
    }

    // Early out if we have moved completely outside the map & moving away
    if (
      (cx < 0 && stepX < 0) ||
      (cx >= map.width && stepX > 0) ||
      (cy < bounds.y1 && stepY < 0) ||
      (cy > bounds.y2 && stepY > 0)
    ) {
      break;
    }
  }

  if (!bestKind) return null;
  const ownerKey =
    bestKind === 'WALL' ? wallKey : bestKind === 'WALLCAP' ? capKey : ceilKey;
  if (outHit) {
    outHit.t = bestT;
    outHit.kind = bestKind;
    outHit.ownerKey = ownerKey;
    return outHit;
  }
  return { t: bestT, kind: bestKind, ownerKey };
}
