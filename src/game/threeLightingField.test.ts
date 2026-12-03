import test from 'node:test';
import assert from 'node:assert/strict';
import {
  collectShipLights,
  MAX_SHIP_LIGHTS,
  OCC_DOOR_H,
  OCC_DOOR_V,
  OCC_OPEN,
  OCC_WALL,
  OcclusionGridBuffer,
  ShipLightPacker,
  traceTileOcclusionCpu,
} from './threeLightingField';
import { Door, FloorMaterial, RoomName, ShipDeck, ShipMap, TileType } from './types';

function makeTestMap(w = 12, h = 12, tileSize = 44): ShipMap {
  const tiles: TileType[][] = Array.from({ length: h }, (_, ty) =>
    Array.from({ length: w }, (__, tx) =>
      tx === 0 || tx === w - 1 || ty === 0 || ty === h - 1 ? 'WALL' : 'FLOOR'
    )
  );
  const roomGrid: RoomName[][] = Array.from({ length: h }, () =>
    Array.from({ length: w }, () => 'Corridor' as RoomName)
  );
  const roomIdGrid: number[][] = Array.from({ length: h }, () =>
    Array.from({ length: w }, () => 1)
  );
  const floorMaterial: FloorMaterial[][] = Array.from({ length: h }, () =>
    Array.from({ length: w }, () => 'STEEL' as FloorMaterial)
  );
  const deckGrid: ShipDeck[][] = Array.from({ length: h }, () =>
    Array.from({ length: w }, () => 'DECK_2')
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
      DECK_3: { y1: 0, y2: 0, centerY: 0 },
      DECK_2: { y1: 0, y2: h - 1, centerY: ((h - 1) * tileSize) / 2 },
      DECK_1: { y1: h - 1, y2: h - 1, centerY: (h - 1) * tileSize },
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

function makeDoor(
  id: string,
  tx: number,
  ty: number,
  orientation: 'H' | 'V',
  openProgress = 0,
  isBroken = false
): Door {
  return {
    id,
    tx,
    ty,
    orientation,
    isOpen: openProgress > 0.35,
    openProgress,
    swingSpeed: 8,
    isLocked: false,
    isWatertight: false,
    isBroken,
  };
}

test('OcclusionGridBuffer encodes walls, closed doors, and open doors accurately', () => {
  const map = makeTestMap();
  map.tiles[5][5] = 'WALL';
  const doorH = makeDoor('dH', 4, 5, 'H', 0);
  const doorV = makeDoor('dV', 6, 5, 'V', 0);
  map.doors.push(doorH, doorV);

  const grid = new OcclusionGridBuffer(map);
  assert.equal(grid.getTileCode(5, 5), OCC_WALL);
  assert.equal(grid.getTileCode(4, 5), OCC_DOOR_H);
  assert.equal(grid.getTileCode(6, 5), OCC_DOOR_V);
  assert.equal(grid.getTileCode(2, 2), OCC_OPEN);

  // Opening doorH clears its blocker code dynamically
  doorH.openProgress = 0.8;
  doorH.isOpen = true;
  const changed = grid.updateDoors(map.doors);
  assert.equal(changed, true);
  assert.equal(grid.getTileCode(4, 5), OCC_OPEN);
  assert.equal(grid.getTileCode(6, 5), OCC_DOOR_V);

  // Breaking doorV clears its blocker code dynamically
  doorV.isBroken = true;
  assert.equal(grid.updateDoors(map.doors), true);
  assert.equal(grid.getTileCode(6, 5), OCC_OPEN);

  grid.dispose();
});

test('traceTileOcclusionCpu blocks behind walls while keeping front wall faces visible', () => {
  const map = makeTestMap();
  const ts = map.tileSize;
  // Horizontal wall partition across y = 5 except no gap
  for (let tx = 1; tx < 11; tx++) {
    map.tiles[5][tx] = 'WALL';
  }
  const grid = new OcclusionGridBuffer(map);

  const eyeX = 3.5 * ts;
  const eyeY = 3.5 * ts;

  // Same side floor is visible
  assert.equal(traceTileOcclusionCpu(grid, ts, eyeX, eyeY, 6.5 * ts, 4.2 * ts), 1);

  // North face of wall row y=5 sits at wy = 5*ts with outward normal (0, -1).
  // Biased outward by +1.25px along normal => 5*ts - 1.25 (inside open row y=4) => visible!
  assert.equal(traceTileOcclusionCpu(grid, ts, eyeX, eyeY, 5.5 * ts, 5 * ts - 1.25), 1);

  // South face of wall row y=5 sits at wy = 6*ts with outward normal (0, +1).
  // Biased outward by +1.25px => 6*ts + 1.25 (far side) => blocked!
  assert.equal(traceTileOcclusionCpu(grid, ts, eyeX, eyeY, 5.5 * ts, 6 * ts + 1.25), 0);

  // Any floor far behind wall y=5 => blocked!
  assert.equal(traceTileOcclusionCpu(grid, ts, eyeX, eyeY, 3.5 * ts, 8.5 * ts), 0);
  assert.equal(traceTileOcclusionCpu(grid, ts, eyeX, eyeY, 9.5 * ts, 7.5 * ts), 0);

  grid.dispose();
});

test('traceTileOcclusionCpu seals closed horizontal & vertical doors cleanly past centerline', () => {
  const map = makeTestMap();
  const ts = map.tileSize;
  for (let tx = 1; tx < 11; tx++) {
    map.tiles[5][tx] = 'WALL';
  }
  // Doorway at (5, 5)
  map.tiles[5][5] = 'FLOOR';
  const doorH = makeDoor('d1', 5, 5, 'H', 0);
  map.doors.push(doorH);

  const grid = new OcclusionGridBuffer(map);
  const eyeX = 5.5 * ts;
  const eyeY = 3.5 * ts;
  const doorCenterY = 5.5 * ts;

  // Near side of door leaf (doorCenterY - 2.8px) is visible
  assert.equal(traceTileOcclusionCpu(grid, ts, eyeX, eyeY, eyeX, doorCenterY - 2.8), 1);
  // Far side of closed door (even 4px past centerline, and entire far room) is blocked
  assert.equal(traceTileOcclusionCpu(grid, ts, eyeX, eyeY, eyeX, doorCenterY + 4), 0);
  assert.equal(traceTileOcclusionCpu(grid, ts, eyeX, eyeY, 5.5 * ts, 8.5 * ts), 0);

  // Opening the door lets sight pass straight into the far room
  doorH.openProgress = 1.0;
  doorH.isOpen = true;
  grid.updateDoors(map.doors);
  assert.equal(traceTileOcclusionCpu(grid, ts, eyeX, eyeY, 5.5 * ts, 8.5 * ts), 1);

  // Vertical closed door test
  map.tiles[5][5] = 'WALL';
  for (let ty = 1; ty < 11; ty++) {
    map.tiles[ty][5] = 'WALL';
  }
  map.tiles[3][5] = 'FLOOR';
  const doorV = makeDoor('dV', 5, 3, 'V', 0);
  map.doors.length = 0;
  map.doors.push(doorV);
  const gridV = new OcclusionGridBuffer(map);
  const eyeVx = 3.5 * ts;
  const eyeVy = 3.5 * ts;
  assert.equal(traceTileOcclusionCpu(gridV, ts, eyeVx, eyeVy, 5.5 * ts - 2.8, eyeVy), 1);
  assert.equal(traceTileOcclusionCpu(gridV, ts, eyeVx, eyeVy, 5.5 * ts + 4, eyeVy), 0);
  assert.equal(traceTileOcclusionCpu(gridV, ts, eyeVx, eyeVy, 8.5 * ts, eyeVy), 0);

  grid.dispose();
  gridV.dispose();
});

test('traceTileOcclusionCpu blocks diagonal corner squeeze between two touching walls', () => {
  const map = makeTestMap();
  const ts = map.tileSize;
  map.tiles[4][5] = 'WALL';
  map.tiles[5][4] = 'WALL';
  const grid = new OcclusionGridBuffer(map);

  // Ray from (4.5, 4.5) center to (5.5, 5.5) passes directly through corner (5, 5) between two walls
  assert.equal(traceTileOcclusionCpu(grid, ts, 4.5 * ts, 4.5 * ts, 5.5 * ts, 5.5 * ts), 0);

  grid.dispose();
});

test('collectShipLights and ShipLightPacker collect deck lights and respect MAX_SHIP_LIGHTS', () => {
  const map = makeTestMap(24, 24, 44);
  map.lightSwitches.push(
    { id: 'sw1', roomId: 1, room: 'Bridge', tx: 4, ty: 4, x: 4.5 * 44, y: 4.5 * 44, isOn: true },
    { id: 'sw2', roomId: 2, room: 'Crew Quarters', tx: 8, ty: 8, x: 8.5 * 44, y: 8.5 * 44, isOn: false }
  );
  const fixtures = new Map([
    ['sw1', [{ x: 4.5 * 44, y: 4.5 * 44, range: 360 }]],
    ['sw2', [{ x: 8.5 * 44, y: 8.5 * 44, range: 360 }]],
  ]);
  for (let i = 0; i < 30; i++) {
    const tx = 2 + (i % 10);
    const ty = 2 + Math.floor(i / 10);
    map.corridorLights.push({
      id: `cl:${i}`,
      deck: 'DECK_2',
      tx,
      ty,
      x: tx * 44,
      y: ty * 44,
      range: 240,
    });
  }

  const lights = collectShipLights({
    map,
    renderDeck: 'DECK_2',
    camX: 4.5 * 44,
    camY: 4.5 * 44,
    timeSec: 1.2,
    poweredDecks: { DECK_3: false, DECK_2: true, DECK_1: false },
    roomFixturesCache: fixtures,
    brute: { x: 9 * 44, y: 9 * 44, angle: 0, state: 'ROAM', stairClimbTimer: 0 },
    incomingStairId: null,
    droppedLights: [{ id: 1, x: 5 * 44, y: 5 * 44, type: 'FLARE', life: 20 }],
    escape: {
      heliState: 'IDLE',
      lifeboatState: 'IDLE',
      lifeboatParts: [],
      lifeboatActivationProgress: 0,
      submarineState: 'IDLE',
    },
    doorPeekLight: null,
  });

  // sw1 (1) + 30 corridorLights + brute searchlight + brute core + flare + lifeboat beacon
  assert.ok(lights.length > MAX_SHIP_LIGHTS);
  const packer = new ShipLightPacker();
  const packedCount = packer.pack(lights, 4.5 * 44, 4.5 * 44);
  assert.equal(packedCount, MAX_SHIP_LIGHTS);
  // First packed light has non-zero range in row 0 alpha
  assert.ok(packer.data[3] > 0);
  packer.dispose();
});
