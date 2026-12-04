import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createFirstPersonCull2D,
  createTopDownCull2D,
  isSphereInViewCull2D,
} from './threeCull';

test('Top-Down cull tests rectangular bounds with radius padding', () => {
  const cull = createTopDownCull2D(500, 600, 300, 200);
  assert.equal(isSphereInViewCull2D(500, 600, 20, cull), true);
  assert.equal(isSphereInViewCull2D(815, 600, 20, cull), true);
  assert.equal(isSphereInViewCull2D(830, 600, 20, cull), false);
});

test('First-Person cone cull keeps close rear bubble and forward cone, culls far behind camera', () => {
  const cull = createFirstPersonCull2D(1000, 1000, 0, 75, 16 / 9, false);
  // Straight ahead at 900px -> visible
  assert.equal(isSphereInViewCull2D(1900, 1000, 24, cull), true);
  // Close behind at 150px -> kept inside close bubble
  assert.equal(isSphereInViewCull2D(850, 1000, 24, cull), true);
  // Far behind at 500px -> culled
  assert.equal(isSphereInViewCull2D(500, 1000, 24, cull), false);
  // Beyond indoor max sight (1750px ahead) -> culled
  assert.equal(isSphereInViewCull2D(2750, 1000, 24, cull), false);
});

test('First-Person moonActive extends cone distance for exterior Deck 3 props/helicopter', () => {
  const cull = createFirstPersonCull2D(1000, 1000, Math.PI * 0.5, 75, 16 / 9, true);
  // Facing +Y (South), 2100px ahead outdoors -> kept
  assert.equal(isSphereInViewCull2D(1000, 3100, 40, cull), true);
  // Behind by 600px -> culled even outdoors
  assert.equal(isSphereInViewCull2D(1000, 400, 40, cull), false);
});
