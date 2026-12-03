import test from 'node:test';
import assert from 'node:assert/strict';
import { traceGrid3DOcclusion } from './raycastGrid3d';
import { FloorMaterial, RoomName, ShipDeck, ShipMap, TileType, WALL_HEIGHT_RATIO } from './types';

function makeGridMap(
  deck: ShipDeck = 'DECK_2',
  w = 12,
  h = 12,
  tileSize = 44
): ShipMap {
  const tiles: TileType[][] = Array.from({ length: h }, (_, ty) =>
    Array.from({ length: w }, (__, tx) =>
      tx === 0 || tx === w - 1 || ty === 0 || ty === h - 1 ? 'WALL' : 'FLOOR'
    )
  );
  const roomName: RoomName = deck === 'DECK_3' ? 'Helideck' : 'Corridor';
  const roomGrid: RoomName[][] = Array.from({ length: h }, () =>
    Array.from({ length: w }, () => roomName)
  );
  const roomIdGrid: number[][] = Array.from({ length: h }, () =>
    Array.from({ length: w }, () => 1)
  );
  const floorMaterial: FloorMaterial[][] = Array.from({ length: h }, () =>
    Array.from({ length: w }, () => 'STEEL' as FloorMaterial)
  );
  const deckGrid: ShipDeck[][] = Array.from({ length: h }, () =>
    Array.from({ length: w }, () => deck)
  );
  return {
    width: w,
    height: h,
    tileSize,
    archetype: 'CONTAINER_FREIGHTER',
    tiles,
    roomGrid,
    roomIdGrid,
    floorMaterial,
    deckGrid,
    deckBounds: {
      DECK_3: deck === 'DECK_3' ? { y1: 0, y2: h - 1, centerY: (h * tileSize) / 2 } : { y1: 0, y2: 0, centerY: 0 },
      DECK_2: deck === 'DECK_2' ? { y1: 0, y2: h - 1, centerY: (h * tileSize) / 2 } : { y1: 0, y2: 0, centerY: 0 },
      DECK_1: deck === 'DECK_1' ? { y1: 0, y2: h - 1, centerY: (h * tileSize) / 2 } : { y1: 0, y2: 0, centerY: 0 },
    },
    rooms: [],
    doors: [],
    stairwells: [],
    props: [],
    hidingSpots: [],
    containers: [],
    lightSwitches: [],
    corridorLights: [],
    steamPipes: [],
    paperMaps: [],
    fuseSockets: [],
    lockedOnlyRoomIds: [],
    bloodStreaks: [],
    deck3HullWedges: [],
    deck3Railings: [],
    playerSpawn: { x: 2.5 * tileSize, y: 2.5 * tileSize },
    bruteSpawn: { x: 8.5 * tileSize, y: 8.5 * tileSize },
    heliPos: { x: 0, y: 0, tx: 0, ty: 0 },
    lifeboatPos: { x: 0, y: 0, tx: 0, ty: 0 },
    submarinePos: { x: 0, y: 0, tx: 0, ty: 0, leverX: 0, leverY: 0, leverTx: 0, leverTy: 0 },
    seed: 100000,
  };
}

test('traceGrid3DOcclusion hits vertical wall side cleanly', () => {
  const map = makeGridMap('DECK_2');
  const ts = map.tileSize;
  map.tiles[5][6] = 'WALL';

  const hit = traceGrid3DOcclusion(
    map,
    'DECK_2',
    false,
    3.5 * ts,
    5.5 * ts,
    28,
    1,
    0,
    0,
    500
  );
  assert.ok(hit);
  assert.equal(hit.kind, 'WALL');
  assert.equal(hit.ownerKey, 'WALL:DECK_2');
  assert.ok(Math.abs(hit.t - 2.5 * ts) < 0.05);
});

test('traceGrid3DOcclusion hits wall top cap when looking down from above in Top-Down', () => {
  const map = makeGridMap('DECK_2');
  const ts = map.tileSize;
  const wallH = ts * WALL_HEIGHT_RATIO;
  map.tiles[5][6] = 'WALL';

  // Camera high above aiming downward at center of wall tile (6.5*ts, 5.5*ts, wallH)
  const ox = 4.5 * ts;
  const oy = 5.5 * ts;
  const oz = wallH + 200;
  const tx = 6.5 * ts;
  const ty = 5.5 * ts;
  const tz = wallH;
  const len = Math.hypot(tx - ox, ty - oy, tz - oz);

  const hit = traceGrid3DOcclusion(
    map,
    'DECK_2',
    false,
    ox,
    oy,
    oz,
    (tx - ox) / len,
    (ty - oy) / len,
    (tz - oz) / len,
    len + 80
  );
  assert.ok(hit);
  assert.equal(hit.kind, 'WALLCAP');
  assert.equal(hit.ownerKey, 'WALLCAP:DECK_2');
  assert.ok(Math.abs(hit.t - len) < 0.25);
});

test('traceGrid3DOcclusion respects indoor ceilings and open-sky / UP-stairwell cutouts', () => {
  const map = makeGridMap('DECK_2');
  const ts = map.tileSize;
  const wallH = ts * WALL_HEIGHT_RATIO;

  // Looking steeply upward in indoor corridor hits CEILING at z = wallH
  const dirZ = Math.SQRT1_2;
  const dirX = Math.SQRT1_2;
  const ceilHit = traceGrid3DOcclusion(
    map,
    'DECK_2',
    true,
    3.5 * ts,
    3.5 * ts,
    34,
    dirX,
    0,
    dirZ,
    500
  );
  assert.ok(ceilHit);
  assert.equal(ceilHit.kind, 'CEILING');
  const expectedT = (wallH - 34) / dirZ;
  assert.ok(Math.abs(ceilHit.t - expectedT) < 0.1);

  // When ceilingsVisible is false, looking straight up in Top-Down does not hit ceiling
  const noCeil = traceGrid3DOcclusion(
    map,
    'DECK_2',
    false,
    3.5 * ts,
    3.5 * ts,
    34,
    dirX,
    0,
    dirZ,
    500
  );
  assert.equal(noCeil, null);

  // UP stairwell tile cuts an opening in the ceiling
  map.stairwells.push({
    id: 'st_up',
    deck: 'DECK_2',
    room: 'Corridor',
    roomId: 1,
    tx: 4,
    ty: 3,
    x: 4.5 * ts,
    y: 3.5 * ts,
    direction: 'UP',
    targetDeck: 'DECK_3',
    targetRoom: 'Helideck',
    targetRoomId: 2,
    targetStairId: 'st_dn',
    label: 'Stairs Up',
  });
  const stairHoleHit = traceGrid3DOcclusion(
    map,
    'DECK_2',
    true,
    4.5 * ts,
    3.5 * ts,
    34,
    0,
    0,
    1,
    100
  );
  assert.equal(stairHoleHit, null);

  // Deck 3 Helideck is open exterior sky even with ceilingsVisible = true
  const d3Map = makeGridMap('DECK_3');
  const skyHit = traceGrid3DOcclusion(
    d3Map,
    'DECK_3',
    true,
    4.5 * ts,
    4.5 * ts,
    34,
    0,
    0,
    1,
    120
  );
  assert.equal(skyHit, null);
});
