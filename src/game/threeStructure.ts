import * as THREE from 'three/webgpu';
import { MonstrumGameEngine } from './engine';
import { isTileWalkable } from './mapGen';
import {
  DOOR_HEIGHT_PX,
  Door,
  SHIP_DECK_ORDER,
  ShipDeck,
  ShipMap,
  WALL_HEIGHT_RATIO,
} from './types';
import {
  createShipWorldMaterial,
  ShipLightingUniforms,
  ShipWorldMaterialBundle,
} from './threeTsl';
import { createTopDownCull2D, isSphereInViewCull2D, ViewCull2D } from './threeCull';
import { mergeGeometries, MergeGeometryPart } from './threeGeometryMerge';

function composePartMatrix(
  px: number,
  py: number,
  pz: number,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1
): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz));
  m.compose(new THREE.Vector3(px, py, pz), q, new THREE.Vector3(sx, sy, sz));
  return m;
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('Unable to create offscreen structural canvas');
  return [c, ctx];
}

interface SteelSurfacePack {
  albedoMap: THREE.CanvasTexture;
  surfaceMap: THREE.DataTexture;
}

function buildSurfaceNormalDataTexture(
  w: number,
  h: number,
  heightField: Float32Array,
  roughField: Float32Array,
  metalField: Float32Array,
  slopeScale: number,
  wrapS: THREE.Wrapping,
  wrapT: THREE.Wrapping,
  anisotropy: number
): THREE.DataTexture {
  const rgba = new Uint8Array(w * h * 4);
  const sampleH = (x: number, y: number): number => {
    const sx =
      wrapS === THREE.RepeatWrapping
        ? ((x % w) + w) % w
        : Math.max(0, Math.min(w - 1, x));
    const sy =
      wrapT === THREE.RepeatWrapping
        ? ((y % h) + h) % h
        : Math.max(0, Math.min(h - 1, y));
    return heightField[sy * w + sx];
  };

  for (let y = 0; y < h; y++) {
    // Match CanvasTexture UV convention (flipY=true => canvas y=0 maps to v=1, canvas y=h-1 maps to v=0)
    const dstRow = (h - 1 - y) * w;
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const dhdu = (sampleH(x + 1, y) - sampleH(x - 1, y)) * 0.5;
      // Since +v goes toward decreasing canvas y, dh/dv = (h[y-1] - h[y+1]) * 0.5
      const dhdv = (sampleH(x, y - 1) - sampleH(x, y + 1)) * 0.5;

      let nx = -dhdu * slopeScale;
      let ny = -dhdv * slopeScale;
      let nz = 1.0;
      const invLen = 1.0 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const out4 = (dstRow + x) * 4;
      rgba[out4] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
      rgba[out4 + 1] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
      rgba[out4 + 2] = Math.max(0, Math.min(255, Math.round(THREE.MathUtils.clamp(roughField[idx], 0.08, 0.98) * 255)));
      rgba[out4 + 3] = Math.max(0, Math.min(255, Math.round(THREE.MathUtils.clamp(metalField[idx], 0.0, 1.0) * 255)));
    }
  }

  const surfTex = new THREE.DataTexture(rgba, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  surfTex.colorSpace = THREE.NoColorSpace;
  surfTex.wrapS = wrapS;
  surfTex.wrapT = wrapT;
  surfTex.minFilter = THREE.LinearMipmapLinearFilter;
  surfTex.magFilter = THREE.LinearFilter;
  surfTex.generateMipmaps = true;
  surfTex.flipY = false;
  surfTex.anisotropy = anisotropy;
  surfTex.needsUpdate = true;
  return surfTex;
}

function hash2d(x: number, y: number, seed: number): number {
  let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
  h = ((h ^ (h >> 13)) * 1274126177) | 0;
  return ((h ^ (h >> 16)) >>> 0) / 4294967296;
}

function valueNoise2d(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const n00 = hash2d(ix, iy, seed);
  const n10 = hash2d(ix + 1, iy, seed);
  const n01 = hash2d(ix, iy + 1, seed);
  const n11 = hash2d(ix + 1, iy + 1, seed);
  return (n00 * (1 - ux) + n10 * ux) * (1 - uy) + (n01 * (1 - ux) + n11 * ux) * uy;
}

function fbm2d(x: number, y: number, seed: number): number {
  return (
    valueNoise2d(x, y, seed) * 0.56 +
    valueNoise2d(x * 2.13, y * 2.13, seed + 17) * 0.29 +
    valueNoise2d(x * 4.41, y * 4.41, seed + 53) * 0.15
  );
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smooth01(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

function makeWallTexture(anisotropy: number): SteelSurfacePack {
  const w = 512;
  const h = 640;
  const [c, ctx] = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const px = img.data;
  const hField = new Float32Array(w * h);
  const rField = new Float32Array(w * h);
  const mField = new Float32Array(w * h);

  const rivetCenters: Array<[number, number, number]> = [];
  for (let rx = 40; rx < w; rx += 88) {
    rivetCenters.push([rx, 30, 5.2]);
    rivetCenters.push([rx, h - 56, 5.2]);
  }
  for (let ry = 82; ry < h - 104; ry += 88) {
    rivetCenters.push([w * 0.5 - 20, ry, 4.6]);
    rivetCenters.push([w * 0.5 + 20, ry, 4.6]);
  }

  for (let y = 0; y < h; y++) {
    const vTopDown = y / (h - 1); // 0 = ceiling top, 1 = deck floor
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const u = x / w;

      // Industrial matte painted freighter slate with fine mineral stipple + cold vertical brush
      const grain = fbm2d(x * 0.045, y * 0.045, 11);
      const streak = valueNoise2d(x * 0.09, y * 0.36, 29);
      const macroWear = fbm2d(x * 0.016, y * 0.016, 71);

      let elev = 0.34 + (grain - 0.5) * 0.05 + (streak - 0.5) * 0.025;
      // Matte marine paint baseline: zero plastic glare!
      let rough = 0.85 + (grain - 0.5) * 0.09;
      let metal = 0.08 + grain * 0.05;

      // Base marine bulkhead slate palette (vertical darkening near kickplate)
      const grad = 0.84 + 0.24 * (1 - Math.pow(Math.abs(vTopDown - 0.34) * 1.15, 1.35));
      let r = 34 * grad + (grain - 0.5) * 14;
      let g = 46 * grad + (grain - 0.5) * 16;
      let b = 62 * grad + (grain - 0.5) * 18;

      // Trapezoidal vertical corrugation ribs (4 bays per tile)
      const inMidZone = y > 52 && y < h - 100;
      if (inMidZone) {
        const bayPos = (u * 4.0) % 1.0;
        const ribUp = smooth01(0.14, 0.24, bayPos) * (1 - smooth01(0.72, 0.82, bayPos));
        const ribSlope =
          (bayPos > 0.12 && bayPos < 0.26) || (bayPos > 0.70 && bayPos < 0.84);
        elev += ribUp * 0.22;
        if (ribSlope) {
          // Chipped paint along exposed folded steel rib shoulders
          const chipMask = smooth01(0.54, 0.72, fbm2d(x * 0.14, y * 0.14, 103));
          rough = rough * (1 - chipMask * 0.45) + 0.48 * (chipMask * 0.45);
          metal = metal * (1 - chipMask * 0.65) + 0.68 * (chipMask * 0.65);
          r += ribUp * 5 + chipMask * 28;
          g += ribUp * 7 + chipMask * 32;
          b += ribUp * 10 + chipMask * 36;
        } else {
          r += (ribUp - 0.3) * 8;
          g += (ribUp - 0.3) * 10;
          b += (ribUp - 0.3) * 12;
        }
      }

      // Recessed vertical plate weld seam at x = w * 0.5
      const seamDist = Math.abs(x - w * 0.5);
      if (seamDist < 8) {
        const groove = smooth01(8, 1.5, seamDist);
        elev -= groove * 0.24;
        const weldBead = smooth01(4.2, 0.5, seamDist) * (0.65 + 0.35 * Math.sin(y * 0.55));
        elev += weldBead * 0.16;
        r = r * (1 - groove * 0.42) + weldBead * 48;
        g = g * (1 - groove * 0.42) + weldBead * 54;
        b = b * (1 - groove * 0.42) + weldBead * 62;
        rough = Math.max(0.46, rough - weldBead * 0.28);
        metal = Math.max(metal, weldBead * 0.66);
      }

      // Top girder cap flange (y = 0..48)
      if (y < 52) {
        const flange = 1 - smooth01(44, 52, y);
        elev += flange * 0.2;
        r = r * (1 - flange * 0.32) + 20 * flange;
        g = g * (1 - flange * 0.32) + 27 * flange;
        b = b * (1 - flange * 0.32) + 37 * flange;
        rough = Math.max(0.74, rough);
      }

      // Upper cylindrical horizontal conduit pipe + forged clamp brackets
      const pipeDy = y - 114;
      if (Math.abs(pipeDy) <= 18) {
        const pNorm = pipeDy / 18;
        const cylH = Math.sqrt(Math.max(0, 1 - pNorm * pNorm));
        elev = 0.56 + cylH * 0.42;
        const isBracket = Math.abs((x % 192) - 64) < 11;
        if (isBracket) {
          elev += 0.14;
          r = 78 + (grain - 0.5) * 18;
          g = 90 + (grain - 0.5) * 20;
          b = 104 + (grain - 0.5) * 22;
          rough = 0.42;
          metal = 0.80;
        } else {
          const pipeTone = 62 + cylH * 30;
          r = pipeTone * 0.88;
          g = pipeTone * 0.96;
          b = pipeTone * 1.06;
          rough = 0.48 + (grain - 0.5) * 0.08;
          metal = 0.72;
        }
      }

      // Mid-wall recessed structural stiffener channel
      if (y >= 380 && y <= 406) {
        const chan = Math.sin(((y - 380) / 26) * Math.PI);
        elev += chan * 0.16;
        rough = 0.76;
        metal = 0.24;
        r += chan * 12;
        g += chan * 14;
        b += chan * 16;
      }

      // Heavy bottom kickplate bumper (y = h - 96..h)
      if (y >= h - 98) {
        const kick = smooth01(h - 98, h - 90, y);
        elev += kick * 0.18;
        r = r * (1 - kick) + (22 + grain * 12) * kick;
        g = g * (1 - kick) + (29 + grain * 14) * kick;
        b = b * (1 - kick) + (40 + grain * 16) * kick;
        rough = 0.88;
        metal = 0.18;
        if (y > h - 18) {
          const soot = (y - (h - 18)) / 18;
          r *= 1 - soot * 0.55;
          g *= 1 - soot * 0.55;
          b *= 1 - soot * 0.55;
          rough = 0.95;
          metal = 0.04;
        }
      }

      // Organic rust & oil corrosion near seams, floor moisture & scratches
      const lowerBias = smooth01(0.55, 0.96, vTopDown) * 0.65;
      const rustDensity = macroWear + lowerBias * 0.45 + Math.max(0, 1 - seamDist / 48) * 0.22;
      const rustMask = smooth01(0.74, 0.98, rustDensity);
      if (rustMask > 0.01) {
        const rr = 92 + grain * 36;
        const rg = 40 + grain * 20;
        const rb = 20 + grain * 12;
        r = r * (1 - rustMask * 0.75) + rr * (rustMask * 0.75);
        g = g * (1 - rustMask * 0.75) + rg * (rustMask * 0.75);
        b = b * (1 - rustMask * 0.75) + rb * (rustMask * 0.75);
        rough = rough * (1 - rustMask) + 0.96 * rustMask;
        metal = metal * (1 - rustMask);
      }

      // Hemispherical stamped steel rivets
      for (let ri = 0; ri < rivetCenters.length; ri++) {
        const [rx, ry, rad] = rivetCenters[ri];
        const dx = x - rx;
        const dy = y - ry;
        const d2 = dx * dx + dy * dy;
        if (d2 < (rad + 2) * (rad + 2)) {
          const dist = Math.sqrt(d2);
          if (dist < rad) {
            const dome = Math.sqrt(Math.max(0, 1 - (dist / rad) * (dist / rad)));
            elev = Math.max(elev, 0.72 + dome * 0.28);
            r = 84 + dome * 34;
            g = 94 + dome * 38;
            b = 108 + dome * 42;
            rough = 0.46;
            metal = 0.76;
          } else {
            elev -= 0.08 * (1 - (dist - rad) / 2);
          }
        }
      }

      const o = idx * 4;
      px[o] = Math.max(0, Math.min(255, Math.round(r)));
      px[o + 1] = Math.max(0, Math.min(255, Math.round(g)));
      px[o + 2] = Math.max(0, Math.min(255, Math.round(b)));
      px[o + 3] = 255;
      hField[idx] = elev;
      rField[idx] = rough;
      mField[idx] = metal;
    }
  }

  ctx.putImageData(img, 0, 0);

  const albedoMap = new THREE.CanvasTexture(c);
  albedoMap.colorSpace = THREE.SRGBColorSpace;
  albedoMap.wrapS = THREE.RepeatWrapping;
  albedoMap.wrapT = THREE.ClampToEdgeWrapping;
  albedoMap.minFilter = THREE.LinearMipmapLinearFilter;
  albedoMap.magFilter = THREE.LinearFilter;
  albedoMap.generateMipmaps = true;
  albedoMap.anisotropy = anisotropy;
  albedoMap.needsUpdate = true;

  const surfaceMap = buildSurfaceNormalDataTexture(
    w,
    h,
    hField,
    rField,
    mField,
    5.8,
    THREE.RepeatWrapping,
    THREE.ClampToEdgeWrapping,
    anisotropy
  );

  return { albedoMap, surfaceMap };
}

function makeDoorLeafTexture(
  kind: 'normal' | 'locked' | 'watertight',
  anisotropy: number
): SteelSurfacePack {
  const w = 256;
  const h = 320;
  const [c, ctx] = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const px = img.data;
  const hField = new Float32Array(w * h);
  const rField = new Float32Array(w * h);
  const mField = new Float32Array(w * h);

  const [topR, topG, topB, botR, botG, botB] =
    kind === 'locked'
      ? [78, 30, 38, 46, 17, 22]
      : kind === 'watertight'
        ? [36, 62, 80, 22, 38, 52]
        : [56, 72, 94, 34, 45, 62];

  for (let y = 0; y < h; y++) {
    const v = y / (h - 1);
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const grain = fbm2d(x * 0.06, y * 0.06, 211);
      let elev = 0.42 + (grain - 0.5) * 0.04;
      let rough = 0.78 + (grain - 0.5) * 0.1;
      let metal = 0.24 + grain * 0.08;

      let r = topR + (botR - topR) * v + (grain - 0.5) * 14;
      let g = topG + (botG - topG) * v + (grain - 0.5) * 14;
      let b = topB + (botB - topB) * v + (grain - 0.5) * 16;

      // Perimeter bevel rim
      const edgeDist = Math.min(x, w - 1 - x, y, h - 1 - y);
      if (edgeDist < 12) {
        elev += 0.24 * smooth01(12, 4, edgeDist);
        if (edgeDist >= 4 && edgeDist <= 10) {
          if (kind === 'watertight') {
            r = 52;
            g = 175;
            b = 232;
          } else if (kind === 'locked') {
            r = 225;
            g = 96;
            b = 96;
          } else {
            r = 104;
            g = 118;
            b = 138;
          }
          rough = 0.46;
          metal = 0.65;
        }
      }

      if (kind === 'normal') {
        // Upper recessed vision window slit + lower stamped louver slats
        const inWin = x >= 72 && x <= 184 && y >= 40 && y <= 96;
        if (inWin) {
          const border = x < 77 || x > 179 || y < 45 || y > 91;
          if (border) {
            elev += 0.18;
            r = 122;
            g = 136;
            b = 156;
            rough = 0.42;
            metal = 0.78;
          } else {
            elev -= 0.22;
            r = 18;
            g = 38;
            b = 58;
            rough = 0.24;
            metal = 0.1;
          }
        }
        if (x >= 40 && x <= w - 40 && y >= 126 && y <= h - 42) {
          elev -= 0.12;
          if (y >= 196 && y <= h - 48 && (y - 196) % 14 < 6) {
            const louverT = ((y - 196) % 14) / 6;
            elev += (1 - louverT) * 0.24 - 0.12;
            r *= 0.62 + 0.35 * louverT;
            g *= 0.62 + 0.35 * louverT;
            b *= 0.62 + 0.35 * louverT;
            metal = 0.45;
          }
        }
      } else if (kind === 'locked') {
        // Recessed vault plate + crisp diagonal hazard warning stripe band
        if (x >= 28 && x <= w - 28 && y >= 36 && y <= h - 40) {
          const border = x < 34 || x > w - 34 || y < 42 || y > h - 46;
          elev += border ? 0.16 : -0.1;
          if (border) {
            r = 186;
            g = 76;
            b = 76;
            rough = 0.48;
            metal = 0.56;
          }
        }
        if (x >= 24 && x <= w - 24 && y >= 184 && y <= 220) {
          elev += 0.12;
          const stripe = ((x + y) >> 4) & 1;
          if (stripe === 0) {
            r = 224;
            g = 152;
            b = 16;
          } else {
            r = 108;
            g = 24;
            b = 24;
          }
          rough = 0.72;
          metal = 0.12;
        }
      } else {
        // Watertight bulkhead coaming inset & dogging rim
        const dFrame = Math.min(x - 32, w - 32 - x, y - 32, h - 32 - y);
        if (dFrame >= 0 && dFrame < 20) {
          elev += dFrame < 8 ? 0.22 : -0.08;
          if (dFrame < 6) {
            r = 56;
            g = 180;
            b = 236;
            rough = 0.42;
            metal = 0.58;
          }
        }
      }

      if (y >= h - 36 && x >= 8 && x <= w - 8) {
        elev += 0.16;
        r *= 0.58;
        g *= 0.58;
        b *= 0.58;
        rough = 0.88;
        metal = 0.22;
      }

      const o = idx * 4;
      px[o] = Math.max(0, Math.min(255, Math.round(r)));
      px[o + 1] = Math.max(0, Math.min(255, Math.round(g)));
      px[o + 2] = Math.max(0, Math.min(255, Math.round(b)));
      px[o + 3] = 255;
      hField[idx] = elev;
      rField[idx] = rough;
      mField[idx] = metal;
    }
  }

  ctx.putImageData(img, 0, 0);

  const albedoMap = new THREE.CanvasTexture(c);
  albedoMap.colorSpace = THREE.SRGBColorSpace;
  albedoMap.minFilter = THREE.LinearMipmapLinearFilter;
  albedoMap.magFilter = THREE.LinearFilter;
  albedoMap.generateMipmaps = true;
  albedoMap.anisotropy = anisotropy;
  albedoMap.needsUpdate = true;

  const surfaceMap = buildSurfaceNormalDataTexture(
    w,
    h,
    hField,
    rField,
    mField,
    4.8,
    THREE.ClampToEdgeWrapping,
    THREE.ClampToEdgeWrapping,
    anisotropy
  );

  return { albedoMap, surfaceMap };
}

export const EXTERIOR_DECK3_ROOMS = new Set([
  'Helideck',
  'Weather Deck',
  'Container Bay',
  'Forecastle',
  'Catwalk',
]);

function makeCeilingTexture(anisotropy: number): SteelSurfacePack {
  const s = 256;
  const [c, ctx] = makeCanvas(s, s);
  const img = ctx.createImageData(s, s);
  const px = img.data;
  const hField = new Float32Array(s * s);
  const rField = new Float32Array(s * s);
  const mField = new Float32Array(s * s);

  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const idx = y * s + x;
      const grain = fbm2d(x * 0.055, y * 0.055, 313);
      let elev = 0.42 + (grain - 0.5) * 0.04;
      let rough = 0.89 + (grain - 0.5) * 0.06;
      let metal = 0.1 + grain * 0.05;

      let r = 20 + (grain - 0.5) * 8;
      let g = 28 + (grain - 0.5) * 10;
      let b = 39 + (grain - 0.5) * 12;

      const panX = x % 64;
      if (panX >= 58) {
        elev -= 0.16;
        r *= 0.6;
        g *= 0.6;
        b *= 0.6;
      }

      // Overhead structural cross-girder flanges
      if (y < 16 || Math.abs(y - 128) < 8) {
        elev += 0.24;
        r = 14 + grain * 8;
        g = 20 + grain * 10;
        b = 29 + grain * 12;
        rough = 0.84;
        metal = 0.22;
      }

      // Cable tray conduit track
      if (x >= 110 && x <= 134) {
        elev += 0.18;
        r = 28 + grain * 10;
        g = 38 + grain * 12;
        b = 52 + grain * 14;
        rough = 0.62;
        metal = 0.48;
      }

      const o = idx * 4;
      px[o] = Math.max(0, Math.min(255, Math.round(r)));
      px[o + 1] = Math.max(0, Math.min(255, Math.round(g)));
      px[o + 2] = Math.max(0, Math.min(255, Math.round(b)));
      px[o + 3] = 255;
      hField[idx] = elev;
      rField[idx] = rough;
      mField[idx] = metal;
    }
  }

  ctx.putImageData(img, 0, 0);

  const albedoMap = new THREE.CanvasTexture(c);
  albedoMap.colorSpace = THREE.SRGBColorSpace;
  albedoMap.wrapS = THREE.RepeatWrapping;
  albedoMap.wrapT = THREE.RepeatWrapping;
  albedoMap.minFilter = THREE.LinearMipmapLinearFilter;
  albedoMap.magFilter = THREE.LinearFilter;
  albedoMap.generateMipmaps = true;
  albedoMap.anisotropy = anisotropy;
  albedoMap.needsUpdate = true;

  const surfaceMap = buildSurfaceNormalDataTexture(
    s,
    s,
    hField,
    rField,
    mField,
    4.6,
    THREE.RepeatWrapping,
    THREE.RepeatWrapping,
    anisotropy
  );

  return { albedoMap, surfaceMap };
}

interface DeckWallMeshes {
  deck: ShipDeck;
  sidesGeom: THREE.BufferGeometry;
  capsGeom: THREE.BufferGeometry;
  ceilingGeom: THREE.BufferGeometry;
  ceilingTileCount: number;
  worldSides: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicNodeMaterial>;
  worldCaps: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicNodeMaterial>;
  worldCeilings: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicNodeMaterial>;
}

function buildDeckWallMeshes(
  map: ShipMap,
  deck: ShipDeck,
  wallHeight: number,
  sidesMat: THREE.MeshBasicNodeMaterial,
  capMat: THREE.MeshBasicNodeMaterial,
  ceilingMat: THREE.MeshBasicNodeMaterial
): DeckWallMeshes {
  const { width, tileSize: ts, tiles } = map;
  const bounds = map.deckBounds[deck];
  const yStart = bounds.y1;
  const yEnd = bounds.y2;

  const capPos: number[] = [];
  const capNorm: number[] = [];

  for (let ty = yStart; ty <= yEnd; ty++) {
    let runStart = -1;
    const flushCap = (endTx: number) => {
      if (runStart < 0 || endTx <= runStart) return;
      const x0 = runStart * ts;
      const x1 = endTx * ts;
      const yTop = -(ty * ts);
      const yBot = -((ty + 1) * ts);
      // CCW facing +Z: (x0,yBot) -> (x1,yBot) -> (x1,yTop) and (x0,yBot) -> (x1,yTop) -> (x0,yTop)
      capPos.push(
        x0, yBot, wallHeight,
        x1, yBot, wallHeight,
        x1, yTop, wallHeight,
        x0, yBot, wallHeight,
        x1, yTop, wallHeight,
        x0, yTop, wallHeight
      );
      for (let i = 0; i < 6; i++) capNorm.push(0, 0, 1);
      runStart = -1;
    };

    for (let tx = 0; tx < width; tx++) {
      if (tiles[ty][tx] === 'WALL') {
        if (runStart < 0) runStart = tx;
      } else {
        flushCap(tx);
      }
    }
    flushCap(width);
  }

  const capsGeom = new THREE.BufferGeometry();
  capsGeom.setAttribute('position', new THREE.Float32BufferAttribute(capPos, 3));
  capsGeom.setAttribute('normal', new THREE.Float32BufferAttribute(capNorm, 3));

  const sidePos: number[] = [];
  const sideNorm: number[] = [];
  const sideUv: number[] = [];
  const sideCol: number[] = [];

  const getTile = (tx: number, ty: number) => {
    if (tx < 0 || tx >= width || ty < yStart || ty > yEnd) return 'VOID';
    return tiles[ty][tx];
  };

  const pushWallQuad = (
    ax2d: number,
    ay2d: number,
    bx2d: number,
    by2d: number,
    nx2d: number,
    ny2d: number,
    lenTiles: number,
    isOuterHull: boolean
  ) => {
    // Outward 3D normal = (nx2d, -ny2d, 0)
    const dirShade = ny2d > 0 ? 1.0 : nx2d > 0 ? 0.86 : nx2d < 0 ? 0.82 : 0.74;
    const hullR = isOuterHull ? 0.92 : 1.0;
    const hullG = isOuterHull ? 0.96 : 1.0;
    const hullB = isOuterHull ? 1.04 : 1.0;
    const botMult = 0.58 * dirShade;
    const topMult = 1.04 * dirShade;

    const br = hullR * botMult;
    const bg = hullG * botMult;
    const bb = hullB * botMult;
    const tr = hullR * topMult;
    const tg = hullG * topMult;
    const tb = hullB * topMult;

    const ax = ax2d;
    const ay = -ay2d;
    const bx = bx2d;
    const by = -by2d;
    const threeNx = nx2d;
    const threeNy = -ny2d;

    // A0 -> B0 -> B1, A0 -> B1 -> A1 (verified outward CCW)
    sidePos.push(
      ax, ay, 0,
      bx, by, 0,
      bx, by, wallHeight,
      ax, ay, 0,
      bx, by, wallHeight,
      ax, ay, wallHeight
    );
    for (let i = 0; i < 6; i++) sideNorm.push(threeNx, threeNy, 0);
    sideUv.push(
      0, 0,
      lenTiles, 0,
      lenTiles, 1,
      0, 0,
      lenTiles, 1,
      0, 1
    );
    sideCol.push(
      br, bg, bb,
      br, bg, bb,
      tr, tg, tb,
      br, bg, bb,
      tr, tg, tb,
      tr, tg, tb
    );
  };

  // Horizontal boundaries y = yStart .. yEnd + 1 (merged per facing & interior/exterior run)
  for (let y = yStart; y <= yEnd + 1; y++) {
    const wy = y * ts;
    let runStart = -1;
    let runMode = 0; // 1: South-facing (wall above, open below), 2: North-facing (open above, wall below)
    let runOuter = false;

    const flush = (endX: number) => {
      if (runStart >= 0 && endX > runStart) {
        const lenTiles = endX - runStart;
        if (runMode === 1) {
          // South-facing (nx=0, ny=+1): A = left -> B = right
          pushWallQuad(runStart * ts, wy, endX * ts, wy, 0, 1, lenTiles, runOuter);
        } else {
          // North-facing (nx=0, ny=-1): A = right -> B = left
          pushWallQuad(endX * ts, wy, runStart * ts, wy, 0, -1, lenTiles, runOuter);
        }
      }
      runStart = -1;
      runMode = 0;
    };

    for (let x = 0; x < width; x++) {
      const above = getTile(x, y - 1);
      const below = getTile(x, y);
      const aboveWall = above === 'WALL';
      const belowWall = below === 'WALL';
      const mode = aboveWall && !belowWall ? 1 : !aboveWall && belowWall ? 2 : 0;
      const isOuter = mode === 1 ? below === 'VOID' : mode === 2 ? above === 'VOID' : false;
      if (mode !== runMode || isOuter !== runOuter) {
        flush(x);
        if (mode !== 0) {
          runStart = x;
          runMode = mode;
          runOuter = isOuter;
        }
      }
    }
    flush(width);
  }

  // Vertical boundaries x = 0 .. width
  for (let x = 0; x <= width; x++) {
    const wx = x * ts;
    let runStart = -1;
    let runMode = 0; // 1: East-facing (wall left, open right), 2: West-facing (open left, wall right)
    let runOuter = false;

    const flush = (endY: number) => {
      if (runStart >= 0 && endY > runStart) {
        const lenTiles = endY - runStart;
        if (runMode === 1) {
          // East-facing (nx=+1, ny=0): A = south (endY) -> B = north (runStart)
          pushWallQuad(wx, endY * ts, wx, runStart * ts, 1, 0, lenTiles, runOuter);
        } else {
          // West-facing (nx=-1, ny=0): A = north (runStart) -> B = south (endY)
          pushWallQuad(wx, runStart * ts, wx, endY * ts, -1, 0, lenTiles, runOuter);
        }
      }
      runStart = -1;
      runMode = 0;
    };

    for (let y = yStart; y <= yEnd; y++) {
      const left = getTile(x - 1, y);
      const right = getTile(x, y);
      const leftWall = left === 'WALL';
      const rightWall = right === 'WALL';
      const mode = leftWall && !rightWall ? 1 : !leftWall && rightWall ? 2 : 0;
      const isOuter = mode === 1 ? right === 'VOID' : mode === 2 ? left === 'VOID' : false;
      if (mode !== runMode || isOuter !== runOuter) {
        flush(y);
        if (mode !== 0) {
          runStart = y;
          runMode = mode;
          runOuter = isOuter;
        }
      }
    }
    flush(yEnd + 1);
  }

  const sidesGeom = new THREE.BufferGeometry();
  sidesGeom.setAttribute('position', new THREE.Float32BufferAttribute(sidePos, 3));
  sidesGeom.setAttribute('normal', new THREE.Float32BufferAttribute(sideNorm, 3));
  sidesGeom.setAttribute('uv', new THREE.Float32BufferAttribute(sideUv, 2));
  sidesGeom.setAttribute('color', new THREE.Float32BufferAttribute(sideCol, 3));

  const worldSides = new THREE.Mesh(sidesGeom, sidesMat);
  worldSides.frustumCulled = false;
  worldSides.renderOrder = 2;

  const worldCaps = new THREE.Mesh(capsGeom, capMat);
  worldCaps.frustumCulled = false;
  worldCaps.renderOrder = 3;

  // Per-deck ceilings: Deck 1 & 2 full interior (excluding UP stair openings); Deck 3 indoor compartments only
  const stairSet = new Set<number>();
  for (const st of map.stairwells) {
    if (st.deck === deck && st.direction === 'UP') {
      stairSet.add(st.ty * width + st.tx);
    }
  }
  const ceilPos: number[] = [];
  const ceilNorm: number[] = [];
  const ceilUv: number[] = [];
  let ceilingTileCount = 0;
  const cz = wallHeight;

  const isIndoorTile = (tx: number, ty: number): boolean => {
    const t = tiles[ty]?.[tx];
    if (!t || t === 'VOID' || t === 'EXTERIOR_DECK') return false;
    const room = map.roomGrid[ty]?.[tx];
    if (deck === 'DECK_3') return !EXTERIOR_DECK3_ROOMS.has(room);
    if (deck === 'DECK_2') return room !== 'Lifeboat Davit';
    return true;
  };

  for (let ty = yStart; ty <= yEnd; ty++) {
    for (let tx = 0; tx < width; tx++) {
      const t = tiles[ty][tx];
      if (t === 'VOID') continue;
      if (stairSet.has(ty * width + tx)) continue;

      let cover = false;
      if (t !== 'WALL') {
        cover = isIndoorTile(tx, ty);
      } else {
        for (let dy = -1; dy <= 1 && !cover; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = tx + dx;
            const ny = ty + dy;
            if (ny < yStart || ny > yEnd || nx < 0 || nx >= width) continue;
            const nt = tiles[ny][nx];
            if (nt !== 'VOID' && nt !== 'WALL' && isIndoorTile(nx, ny)) {
              cover = true;
              break;
            }
          }
        }
      }

      if (!cover) continue;
      ceilingTileCount++;

      const x0 = tx * ts;
      const x1 = (tx + 1) * ts;
      const threeY0 = -(ty + 1) * ts;
      const threeY1 = -ty * ts;

      // Downward-facing (-Z) world ceiling quad
      ceilPos.push(
        x0, threeY0, cz,
        x1, threeY1, cz,
        x1, threeY0, cz,
        x0, threeY0, cz,
        x0, threeY1, cz,
        x1, threeY1, cz
      );
      ceilNorm.push(
        0, 0, -1,
        0, 0, -1,
        0, 0, -1,
        0, 0, -1,
        0, 0, -1,
        0, 0, -1
      );
      ceilUv.push(
        0, 0,
        1, 1,
        1, 0,
        0, 0,
        0, 1,
        1, 1
      );
    }
  }

  const ceilingGeom = new THREE.BufferGeometry();
  ceilingGeom.setAttribute('position', new THREE.Float32BufferAttribute(ceilPos, 3));
  ceilingGeom.setAttribute('normal', new THREE.Float32BufferAttribute(ceilNorm, 3));
  ceilingGeom.setAttribute('uv', new THREE.Float32BufferAttribute(ceilUv, 2));

  const worldCeilings = new THREE.Mesh(ceilingGeom, ceilingMat);
  worldCeilings.frustumCulled = false;
  worldCeilings.renderOrder = 3;
  worldCeilings.visible = false;
  worldCeilings.userData.occluderOwnerKey = `CEILING:${deck}`;

  worldSides.userData.occluderOwnerKey = `WALL:${deck}`;
  worldCaps.userData.occluderOwnerKey = `WALLCAP:${deck}`;

  return {
    deck,
    sidesGeom,
    capsGeom,
    ceilingGeom,
    ceilingTileCount,
    worldSides,
    worldCaps,
    worldCeilings,
  };
}



interface DoorRig3D {
  door: Door;
  deck: ShipDeck;
  cx: number;
  cy: number;
  root: THREE.Group;
  transomMesh: THREE.Mesh;
  hingePivot: THREE.Group;
  leafMesh: THREE.Mesh;
  leafTopMesh: THREE.Mesh;
  hitMesh: THREE.Mesh;
  normalHandles: THREE.Mesh;
  lockedAttach: THREE.Mesh;
  watertightAttach: THREE.Mesh;
  padlockDebris: THREE.Mesh;
  brokenGroup: THREE.Mesh;
  lastKind: 'normal' | 'locked' | 'watertight';
}

interface StairRig3D {
  id: string;
  deck: ShipDeck;
  x: number;
  y: number;
  direction: 'UP' | 'DOWN';
  root: THREE.Group;
  upHatchGroup?: THREE.Group;
  hitMesh: THREE.Mesh;
  trimMeshes: THREE.Mesh[];
  accentMeshes: THREE.Mesh[];
  baseTrimMat: THREE.MeshBasicNodeMaterial;
  baseAccentMat: THREE.MeshBasicNodeMaterial;
  wasComing: boolean;
}

export class ShipStructure3D {
  private map: ShipMap;
  private wallHeight: number;
  private disposed = false;

  // Shared procedural textures
  private wallTex: THREE.CanvasTexture;
  private wallSurfTex: THREE.DataTexture;
  private ceilingTex: THREE.CanvasTexture;
  private ceilingSurfTex: THREE.DataTexture;
  private doorPacks: Record<'normal' | 'locked' | 'watertight', SteelSurfacePack>;

  // Shared TSL materials
  private wallSidesMat: THREE.MeshBasicNodeMaterial;
  private ceilingMat: THREE.MeshBasicNodeMaterial;
  private blackCapMat: THREE.MeshBasicNodeMaterial;
  private hitProxyMat: THREE.MeshBasicMaterial;
  private matVertexSolid: THREE.MeshBasicNodeMaterial;
  private doorLeafMaterials: Record<'normal' | 'locked' | 'watertight', THREE.MeshBasicNodeMaterial>;
  private doorTopCapMaterials: Record<'normal' | 'locked' | 'watertight', THREE.MeshBasicNodeMaterial>;
  private doorTransomMat: THREE.MeshBasicNodeMaterial;
  private stairIncomingTrimBundle!: ShipWorldMaterialBundle;
  private stairIncomingAccentBundle!: ShipWorldMaterialBundle;

  // Disposable structural geometries
  private sharedGeoms: THREE.BufferGeometry[] = [];
  private deckWalls: Map<ShipDeck, DeckWallMeshes> = new Map();
  private doorRigs: DoorRig3D[] = [];
  private stairRigs: StairRig3D[] = [];
  private raycastHitMeshes: THREE.Object3D[] = [];
  private raycastOccluderMeshes: THREE.Object3D[] = [];
  private stairMaterials: THREE.MeshBasicNodeMaterial[] = [];
  private debugWireMaterials: THREE.MeshBasicNodeMaterial[] = [];
  private deck3ExteriorGroup = new THREE.Group();
  private deck3HullMat: THREE.MeshBasicNodeMaterial;
  private deck3RailMat: THREE.MeshBasicNodeMaterial;
  private debugWireframe = false;
  private debugHideWallCaps = false;

  private incomingWarmCol = new THREE.Color(0xffedd5);
  private incomingWhiteCol = new THREE.Color(0xffffff);

  constructor(
    map: ShipMap,
    anisotropy: number,
    private worldScene: THREE.Scene,
    private shipUniforms: ShipLightingUniforms
  ) {
    this.map = map;
    this.wallHeight = map.tileSize * WALL_HEIGHT_RATIO;

    const wallPack = makeWallTexture(anisotropy);
    this.wallTex = wallPack.albedoMap;
    this.wallSurfTex = wallPack.surfaceMap;
    const ceilingPack = makeCeilingTexture(anisotropy);
    this.ceilingTex = ceilingPack.albedoMap;
    this.ceilingSurfTex = ceilingPack.surfaceMap;
    this.doorPacks = {
      normal: makeDoorLeafTexture('normal', anisotropy),
      locked: makeDoorLeafTexture('locked', anisotropy),
      watertight: makeDoorLeafTexture('watertight', anisotropy),
    };

    const makeWorldMat = (opts: Parameters<typeof createShipWorldMaterial>[1]) =>
      createShipWorldMaterial(this.shipUniforms, opts).material;

    this.wallSidesMat = makeWorldMat({
      map: this.wallTex,
      surfaceMap: this.wallSurfTex,
      normalStrength: 1.35,
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.12,
    });
    this.ceilingMat = makeWorldMat({
      map: this.ceilingTex,
      surfaceMap: this.ceilingSurfTex,
      normalStrength: 1.15,
      roughness: 0.9,
      metalness: 0.1,
    });
    this.blackCapMat = makeWorldMat({
      color: 0x000000,
      isBlackCap: true,
    });
    this.hitProxyMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      colorWrite: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const makeLeafMat = (pack: SteelSurfacePack) =>
      makeWorldMat({
        map: pack.albedoMap,
        surfaceMap: pack.surfaceMap,
        normalStrength: 1.25,
        side: THREE.DoubleSide,
        roughness: 0.78,
        metalness: 0.24,
      });

    this.doorLeafMaterials = {
      normal: makeLeafMat(this.doorPacks.normal),
      locked: makeLeafMat(this.doorPacks.locked),
      watertight: makeLeafMat(this.doorPacks.watertight),
    };
    this.doorTopCapMaterials = {
      normal: makeWorldMat({ color: 0x64748b, roughness: 0.65, metalness: 0.45 }),
      locked: makeWorldMat({ color: 0xef4444, roughness: 0.58, metalness: 0.25 }),
      watertight: makeWorldMat({ color: 0x38bdf8, roughness: 0.58, metalness: 0.38 }),
    };
    this.doorTransomMat = makeWorldMat({
      map: this.wallTex,
      surfaceMap: this.wallSurfTex,
      normalStrength: 1.15,
      color: 0xb8c5d6,
      roughness: 0.88,
      metalness: 0.12,
    });
    this.matVertexSolid = makeWorldMat({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.62,
      metalness: 0.36,
    });

    this.deck3HullMat = makeWorldMat({
      vertexColors: true,
      side: THREE.DoubleSide,
      roughness: 0.84,
      metalness: 0.16,
    });
    this.deck3RailMat = makeWorldMat({
      vertexColors: true,
      side: THREE.FrontSide,
      roughness: 0.42,
      metalness: 0.65,
    });

    this.debugWireMaterials.push(
      this.wallSidesMat,
      this.ceilingMat,
      this.blackCapMat,
      this.matVertexSolid,
      this.doorLeafMaterials.normal,
      this.doorLeafMaterials.locked,
      this.doorLeafMaterials.watertight,
      this.doorTopCapMaterials.normal,
      this.doorTopCapMaterials.locked,
      this.doorTopCapMaterials.watertight,
      this.doorTransomMat,
      this.deck3HullMat,
      this.deck3RailMat
    );

    // Build per-deck wall & ceiling meshes
    for (const deck of SHIP_DECK_ORDER) {
      const dw = buildDeckWallMeshes(
        map,
        deck,
        this.wallHeight,
        this.wallSidesMat,
        this.blackCapMat,
        this.ceilingMat
      );
      this.deckWalls.set(deck, dw);
      this.worldScene.add(dw.worldSides);
      this.worldScene.add(dw.worldCaps);
      this.worldScene.add(dw.worldCeilings);
    }

    this.buildDoors();
    this.buildStairwells();
    this.buildDeck3ExteriorHullAndRailings();
  }

  public setDebugVisualOptions(wireframe: boolean, hideWallCaps: boolean): void {
    this.debugHideWallCaps = hideWallCaps;
    if (this.debugWireframe !== wireframe) {
      this.debugWireframe = wireframe;
      for (const m of this.debugWireMaterials) {
        m.wireframe = wireframe;
        m.needsUpdate = true;
      }
      for (const m of this.stairMaterials) {
        m.wireframe = wireframe;
        m.needsUpdate = true;
      }
    }
  }

  public getStairRotation(id: string): number {
    return this.stairRigs.find((s) => s.id === id)?.root.rotation.z ?? 0;
  }

  private trackGeom<T extends THREE.BufferGeometry>(g: T): T {
    this.sharedGeoms.push(g);
    return g;
  }

  private setRenderOrderRecursive(obj: THREE.Object3D, order: number): void {
    obj.traverse((child) => {
      child.renderOrder = order;
    });
  }

  private buildDoors(): void {
    const ts = this.map.tileSize;
    const dh = DOOR_HEIGHT_PX;
    const wh = this.wallHeight;
    const jambH = wh - 0.15;
    const jambW = 4.6;
    const jambD = 16.4;
    const lintelH = Math.max(4, jambH - (dh - 0.6));
    const leafW = ts - 8;
    const leafBodyH = dh - 0.8;

    const threshGeom = new THREE.BoxGeometry(ts, 12, 1.4);
    const jambGeom = new THREE.BoxGeometry(jambW, jambD, jambH);
    const lintelRailGeom = new THREE.BoxGeometry(ts - jambW * 1.4, 2.0, 1.4);
    const transomGeom = this.trackGeom(new THREE.BoxGeometry(ts - jambW * 1.4, 15.2, lintelH + 0.2));
    // Remap transom ±Y UVs to match the upper bulkhead steel slice instead of squashing full wall height
    const transPosAttr = transomGeom.getAttribute('position') as THREE.BufferAttribute;
    const transNormAttr = transomGeom.getAttribute('normal') as THREE.BufferAttribute;
    const transUvAttr = transomGeom.getAttribute('uv') as THREE.BufferAttribute;
    const transHalfW = (ts - jambW * 1.4) * 0.5;
    const transHalfH = (lintelH + 0.2) * 0.5;
    for (let i = 0; i < transPosAttr.count; i++) {
      const ny = transNormAttr.getY(i);
      if (Math.abs(ny) > 0.5) {
        const px = transPosAttr.getX(i);
        const pz = transPosAttr.getZ(i);
        const u = ny < 0 ? px / (transHalfW * 2) + 0.5 : 0.5 - px / (transHalfW * 2);
        const tNorm = pz / (transHalfH * 2) + 0.5;
        const v = 0.74 + tNorm * 0.22;
        transUvAttr.setXY(i, u, v);
      }
    }
    transUvAttr.needsUpdate = true;

    const hingeKnuckleGeom = new THREE.CylinderGeometry(1.75, 1.75, 4.2, 8);
    hingeKnuckleGeom.rotateX(Math.PI / 2);

    // Cached merged frame geometry (threshold + jambs + lintels + 3 knuckles -> 1 mesh per door)
    const frameParts: MergeGeometryPart[] = [
      { geom: threshGeom, matrix: composePartMatrix(0, 0, 0.7), color: 0x161f2b },
      { geom: jambGeom, matrix: composePartMatrix(-ts / 2 + jambW * 0.5, 0, jambH * 0.5), color: 0x1e2836 },
      { geom: jambGeom, matrix: composePartMatrix(ts / 2 - jambW * 0.5, 0, jambH * 0.5), color: 0x1e2836 },
      { geom: lintelRailGeom, matrix: composePartMatrix(0, -7.2, dh + 0.1), color: 0x263447 },
      { geom: lintelRailGeom, matrix: composePartMatrix(0, 7.2, dh + 0.1), color: 0x263447 },
    ];
    for (const hz of [10, dh * 0.5, dh - 8]) {
      frameParts.push({
        geom: hingeKnuckleGeom,
        matrix: composePartMatrix(-ts / 2 + 4.0, 0, hz),
        color: 0x94a3b8,
      });
    }
    const doorFrameGeom = this.trackGeom(mergeGeometries(frameParts, { vertexColors: true, disposeInputs: true }));

    const leafGeom = this.trackGeom(new THREE.BoxGeometry(leafW, 5.2, leafBodyH));
    // Remap BoxGeometry UVs so +/-Y faces are upright (+Z -> v=1 canvas top, -Z -> v=0 canvas bottom)
    const leafPosAttr = leafGeom.getAttribute('position') as THREE.BufferAttribute;
    const leafNormAttr = leafGeom.getAttribute('normal') as THREE.BufferAttribute;
    const leafUvAttr = leafGeom.getAttribute('uv') as THREE.BufferAttribute;
    for (let i = 0; i < leafPosAttr.count; i++) {
      const ny = leafNormAttr.getY(i);
      if (Math.abs(ny) > 0.5) {
        const px = leafPosAttr.getX(i);
        const pz = leafPosAttr.getZ(i);
        const u = ny < 0 ? px / leafW + 0.5 : 0.5 - px / leafW;
        const v = pz / leafBodyH + 0.5;
        leafUvAttr.setXY(i, u, v);
      }
    }
    leafUvAttr.needsUpdate = true;

    const leafTopGeom = this.trackGeom(new THREE.BoxGeometry(leafW, 5.8, 1.4));
    const doorHitGeom = this.trackGeom(new THREE.BoxGeometry(leafW + 4, 15, dh + 2));

    // Merged attachment geometries shared across all doors
    const normalHandlesGeom = this.trackGeom(
      mergeGeometries(
        [
          {
            geom: new THREE.BoxGeometry(3.4, 7.6, 6.2),
            matrix: composePartMatrix(leafW - 6.0, 0, dh * 0.62),
            color: 0x1e2836,
          },
          {
            geom: new THREE.BoxGeometry(6.8, 9.4, 1.8),
            matrix: composePartMatrix(leafW - 7.8, 0, dh * 0.62),
            color: 0x94a3b8,
          },
        ],
        { vertexColors: true, disposeInputs: true }
      )
    );

    const padlockShackleGeom = new THREE.TorusGeometry(2.6, 0.85, 6, 12, Math.PI);
    padlockShackleGeom.rotateX(Math.PI / 2);
    const lockedAttachGeom = this.trackGeom(
      mergeGeometries(
        [
          {
            geom: new THREE.BoxGeometry(20, 8.2, 4.0),
            matrix: composePartMatrix(leafW * 0.52, 0, dh * 0.72),
            color: 0x7f1d1d,
          },
          {
            geom: new THREE.BoxGeometry(8.2, 10.2, 7.8),
            matrix: composePartMatrix(leafW * 0.72, 0, dh * 0.72),
            color: 0xef4444,
          },
          {
            geom: new THREE.BoxGeometry(2.4, 10.8, 2.6),
            matrix: composePartMatrix(leafW * 0.72, 0, dh * 0.72 - 1.1),
            color: 0xf59e0b,
          },
          {
            geom: padlockShackleGeom,
            matrix: composePartMatrix(leafW * 0.72, -3.5, dh * 0.72 + 3.8),
            color: 0x94a3b8,
          },
          {
            geom: padlockShackleGeom,
            matrix: composePartMatrix(leafW * 0.72, 3.5, dh * 0.72 + 3.8),
            color: 0x94a3b8,
          },
        ],
        { vertexColors: true, disposeInputs: true }
      )
    );

    const wheelRimGeom = new THREE.TorusGeometry(6.6, 1.15, 6, 14);
    wheelRimGeom.rotateX(Math.PI / 2);
    const wheelSpokeHGeom = new THREE.BoxGeometry(12.8, 1.5, 1.5);
    const wheelSpokeVGeom = new THREE.BoxGeometry(1.5, 1.5, 12.8);
    const wheelHubGeom = new THREE.CylinderGeometry(2.0, 2.0, 10.8, 8);
    wheelHubGeom.rotateX(Math.PI / 2);
    const gasketBarGeom = new THREE.BoxGeometry(2.6, 6.6, dh - 3.5);
    const watertightAttachGeom = this.trackGeom(
      mergeGeometries(
        [
          { geom: gasketBarGeom, matrix: composePartMatrix(2.2, 0, dh * 0.5), color: 0x38bdf8 },
          { geom: gasketBarGeom, matrix: composePartMatrix(leafW - 2.2, 0, dh * 0.5), color: 0x38bdf8 },
          { geom: new THREE.BoxGeometry(leafW - 2, 6.4, 2.0), matrix: composePartMatrix(leafW * 0.5, 0, dh - 2.5), color: 0x38bdf8 },
          { geom: wheelRimGeom, matrix: composePartMatrix(leafW * 0.5, -4.6, dh * 0.64), color: 0xf59e0b },
          { geom: wheelRimGeom, matrix: composePartMatrix(leafW * 0.5, 4.6, dh * 0.64), color: 0xf59e0b },
          { geom: wheelSpokeHGeom, matrix: composePartMatrix(leafW * 0.5, -4.6, dh * 0.64), color: 0xf59e0b },
          { geom: wheelSpokeHGeom, matrix: composePartMatrix(leafW * 0.5, 4.6, dh * 0.64), color: 0xf59e0b },
          { geom: wheelSpokeVGeom, matrix: composePartMatrix(leafW * 0.5, -4.6, dh * 0.64), color: 0xf59e0b },
          { geom: wheelSpokeVGeom, matrix: composePartMatrix(leafW * 0.5, 4.6, dh * 0.64), color: 0xf59e0b },
          { geom: wheelHubGeom, matrix: composePartMatrix(leafW * 0.5, 0, dh * 0.64), color: 0xf59e0b },
        ],
        { vertexColors: true, disposeInputs: true }
      )
    );

    const padlockDebrisGeom = this.trackGeom(
      mergeGeometries(
        [
          {
            geom: new THREE.BoxGeometry(6, 5, 3),
            matrix: composePartMatrix(-5, 9, 1.5, 0, 0, 0.4),
            color: 0xef4444,
          },
          {
            geom: new THREE.BoxGeometry(4, 2, 1.5),
            matrix: composePartMatrix(2, -9, 1.0, 0, 0, -0.6),
            color: 0x94a3b8,
          },
        ],
        { vertexColors: true, disposeInputs: true }
      )
    );

    const shearedHingeGeom = new THREE.BoxGeometry(5.5, 4.5, 4);
    const splinterBarGeom = new THREE.BoxGeometry(14, 4.2, 2.2);
    const brokenDoorGeom = this.trackGeom(
      mergeGeometries(
        [
          { geom: shearedHingeGeom, matrix: composePartMatrix(-ts / 2 + 5.5, 1, 10, 0, 0, -0.25), color: 0x94a3b8 },
          { geom: shearedHingeGeom, matrix: composePartMatrix(-ts / 2 + 5.5, -1.5, dh - 10, 0, 0, 0.3), color: 0x94a3b8 },
          { geom: new THREE.BoxGeometry(ts - 11, 20, 3.2), matrix: composePartMatrix(2, 11, 1.6, 0, 0, 0.22), color: 0x475569 },
          { geom: splinterBarGeom, matrix: composePartMatrix(-6, -12, 1.4, 0, 0, -0.45), color: 0x1e2836 },
          { geom: splinterBarGeom, matrix: composePartMatrix(9, 17, 1.2, 0, 0, 0.72), color: 0xef4444 },
        ],
        { vertexColors: true, disposeInputs: true }
      )
    );

    const lintelZ = dh - 0.6 + lintelH * 0.5;

    for (const door of this.map.doors) {
      const deck = this.map.deckGrid[door.ty]?.[door.tx] ?? 'DECK_2';
      const cx = (door.tx + 0.5) * ts;
      const cy = (door.ty + 0.5) * ts;

      const root = new THREE.Group();
      root.position.set(cx, -cy, 0);
      root.rotation.z = door.orientation === 'V' ? -Math.PI / 2 : 0;

      const frameMesh = new THREE.Mesh(doorFrameGeom, this.matVertexSolid);
      root.add(frameMesh);

      const transomMesh = new THREE.Mesh(transomGeom, this.doorTransomMat);
      transomMesh.position.set(0, 0, lintelZ);
      transomMesh.userData.occluderOwnerKey = `DOOR:${door.id}:TRANSOM`;
      transomMesh.visible = false;
      root.add(transomMesh);

      // Hinge pivot
      const hingePivot = new THREE.Group();
      hingePivot.position.set(-ts / 2 + 4, 0, 0);
      root.add(hingePivot);

      const kind: 'normal' | 'locked' | 'watertight' = door.isLocked
        ? 'locked'
        : door.isWatertight
          ? 'watertight'
          : 'normal';

      const leafMesh = new THREE.Mesh(leafGeom, this.doorLeafMaterials[kind]);
      leafMesh.position.set(leafW * 0.5, 0, leafBodyH * 0.5);
      leafMesh.userData.occluderOwnerKey = `DOOR:${door.id}`;
      hingePivot.add(leafMesh);

      const leafTopMesh = new THREE.Mesh(leafTopGeom, this.doorTopCapMaterials[kind]);
      leafTopMesh.position.set(leafW * 0.5, 0, dh - 0.6);
      hingePivot.add(leafTopMesh);

      const hitMesh = new THREE.Mesh(doorHitGeom, this.hitProxyMat);
      hitMesh.position.set(leafW * 0.5, 0, dh * 0.5);
      hitMesh.layers.set(1);
      hitMesh.userData = {
        pickKind: 'DOOR',
        targetId: door.id,
        ownerKey: `DOOR:${door.id}`,
      };
      hingePivot.add(hitMesh);

      const normalHandles = new THREE.Mesh(normalHandlesGeom, this.matVertexSolid);
      hingePivot.add(normalHandles);

      const lockedAttach = new THREE.Mesh(lockedAttachGeom, this.matVertexSolid);
      hingePivot.add(lockedAttach);

      const watertightAttach = new THREE.Mesh(watertightAttachGeom, this.matVertexSolid);
      hingePivot.add(watertightAttach);

      const padlockDebris = new THREE.Mesh(padlockDebrisGeom, this.matVertexSolid);
      root.add(padlockDebris);

      const brokenGroup = new THREE.Mesh(brokenDoorGeom, this.matVertexSolid);
      root.add(brokenGroup);

      // CRITICAL: WebGPURenderer sets groupOrder from any traversed Group.renderOrder;
      // enforce renderOrder = 5 on every child Group & Mesh so doors always draw after oceanMesh (0) & floor/walls (2/4).
      this.setRenderOrderRecursive(root, 5);
      transomMesh.visible = false;
      root.visible = false;
      this.worldScene.add(root);

      this.doorRigs.push({
        door,
        deck,
        cx,
        cy,
        root,
        transomMesh,
        hingePivot,
        leafMesh,
        leafTopMesh,
        hitMesh,
        normalHandles,
        lockedAttach,
        watertightAttach,
        padlockDebris,
        brokenGroup,
        lastKind: kind,
      });
    }
  }

  private getStairApproachRotation(st: ShipMap['stairwells'][number]): number {
    // Local entrance is (0, -1) in Three = South (+Y in 2D).
    // Score each walkable cardinal direction so stairs cleanly face open landing clearance and back onto bulkheads when possible.
    const candidates = [
      { dx: 0, dy: 1, rotZ: 0 },
      { dx: 1, dy: 0, rotZ: Math.PI / 2 },
      { dx: 0, dy: -1, rotZ: Math.PI },
      { dx: -1, dy: 0, rotZ: -Math.PI / 2 },
    ];
    const doorSet = new Set<number>();
    for (const d of this.map.doors) {
      doorSet.add(d.ty * this.map.width + d.tx);
    }

    let bestScore = -Infinity;
    let bestRot = 0;

    for (const c of candidates) {
      const nx = st.tx + c.dx;
      const ny = st.ty + c.dy;
      if (nx < 0 || nx >= this.map.width || ny < 0 || ny >= this.map.height) continue;
      if (!isTileWalkable(this.map.tiles[ny][nx])) continue;

      let score = 0;
      if (!doorSet.has(ny * this.map.width + nx)) score += 4;

      // Measure unobstructed forward clearance along approach vector
      for (let step = 1; step <= 3; step++) {
        const fx = st.tx + c.dx * step;
        const fy = st.ty + c.dy * step;
        if (
          fx < 0 ||
          fx >= this.map.width ||
          fy < 0 ||
          fy >= this.map.height ||
          !isTileWalkable(this.map.tiles[fy][fx])
        ) {
          break;
        }
        score += 2;
      }

      // Bonus if opposite side is a solid bulkhead or hull boundary
      const bx = st.tx - c.dx;
      const by = st.ty - c.dy;
      const backTile = this.map.tiles[by]?.[bx] ?? 'VOID';
      if (backTile === 'WALL' || backTile === 'VOID') {
        score += 3;
      }

      // Mild tie-breaker preferring South (+Y 2D) entrance for natural top-down readability
      if (c.dy === 1) score += 0.5;

      if (score > bestScore) {
        bestScore = score;
        bestRot = c.rotZ;
      }
    }
    return bestRot;
  }

  private buildStairwells(): void {
    // Strictly <= 43.6 x 43.6px footprint (within 44x44 tile bounds) so collars never clip adjacent walls/doors
    const collarFBGeom = new THREE.BoxGeometry(43.6, 2.8, 1.8);
    const collarLRGeom = new THREE.BoxGeometry(2.8, 38.0, 1.8);
    const trimRingFBGeom = new THREE.BoxGeometry(43.0, 1.2, 0.6);
    const trimRingLRGeom = new THREE.BoxGeometry(1.2, 41.0, 0.6);

    const shaftWallFBGeom = new THREE.BoxGeometry(39.6, 1.4, 34.4);
    const shaftWallLRGeom = new THREE.BoxGeometry(1.4, 39.6, 34.4);
    const shaftRibGeom = new THREE.BoxGeometry(1.6, 1.6, 32.0);
    const shaftBottomGeom = new THREE.PlaneGeometry(40, 40);

    const stepTreadGeom = new THREE.BoxGeometry(31.6, 4.5, 2.2);
    const stepRiserGeom = new THREE.BoxGeometry(31.6, 1.1, 5.2);
    const stepNosingGeom = new THREE.BoxGeometry(31.6, 1.2, 0.65);
    const lipWarningGeom = new THREE.BoxGeometry(31.6, 1.9, 1.0);
    const stringerGeom = new THREE.BoxGeometry(2.0, 34.0, 3.0);

    const railPostGeom = new THREE.CylinderGeometry(0.95, 0.95, 7.6, 6);
    railPostGeom.rotateX(Math.PI / 2);
    const sideRailGeom = new THREE.CylinderGeometry(1.05, 1.05, 37.5, 6);
    const backRailGeom = new THREE.CylinderGeometry(1.05, 1.05, 37.2, 6);
    backRailGeom.rotateZ(Math.PI / 2);

    const upApronGeom = new THREE.PlaneGeometry(38.0, 38.0);
    const upPortalJambGeom = new THREE.BoxGeometry(3.2, 6.0, 28.5);
    const upPortalBeamGeom = new THREE.BoxGeometry(38.4, 6.0, 3.2);
    const upPortalThroatGeom = new THREE.PlaneGeometry(32.0, 24.0);
    const upSideRailGeom = new THREE.CylinderGeometry(1.05, 1.05, 36.0, 6);

    const upHatchRimH = 1.4;
    const hatchRimZ = this.wallHeight - upHatchRimH * 0.5;
    const upHatchWallsGeom = this.trackGeom(
      mergeGeometries(
        [
          { geom: new THREE.BoxGeometry(43.6, 1.4, upHatchRimH), matrix: composePartMatrix(0, -21.2, hatchRimZ) },
          { geom: new THREE.BoxGeometry(43.6, 1.4, upHatchRimH), matrix: composePartMatrix(0, 21.2, hatchRimZ) },
          { geom: new THREE.BoxGeometry(1.4, 43.6, upHatchRimH), matrix: composePartMatrix(-21.2, 0, hatchRimZ) },
          { geom: new THREE.BoxGeometry(1.4, 43.6, upHatchRimH), matrix: composePartMatrix(21.2, 0, hatchRimZ) },
        ],
        { vertexColors: false, disposeInputs: true }
      )
    );
    const upHatchCapGeom = this.trackGeom(new THREE.PlaneGeometry(44.0, 44.0));
    upHatchCapGeom.rotateX(Math.PI);

    // Clean flat beveled chevron arrow (points toward +Y in local stair frame)
    const arrowShape = new THREE.Shape();
    arrowShape.moveTo(0, 3.4);
    arrowShape.lineTo(4.2, -1.2);
    arrowShape.lineTo(1.7, -1.2);
    arrowShape.lineTo(1.7, -3.4);
    arrowShape.lineTo(-1.7, -3.4);
    arrowShape.lineTo(-1.7, -1.2);
    arrowShape.lineTo(-4.2, -1.2);
    arrowShape.closePath();
    const chevronGeom = new THREE.ExtrudeGeometry(arrowShape, {
      depth: 0.7,
      bevelEnabled: false,
    });

    const downStepHexes = [0x5e728b, 0x4f6178, 0x415064, 0x344153, 0x273241, 0x1c2532];
    const upStepHexes = [0x334256, 0x3e5068, 0x495e79, 0x556c8a, 0x617b9c, 0x6f8bae];

    const downTrimMat = createShipWorldMaterial(this.shipUniforms, {
      color: 0x38bdf8,
      emissiveColor: 0x38bdf8,
      emissiveStrength: 0.28,
      roughness: 0.45,
      metalness: 0.35,
    }).material;
    const upTrimMat = createShipWorldMaterial(this.shipUniforms, {
      color: 0xfbbf24,
      emissiveColor: 0xfbbf24,
      emissiveStrength: 0.28,
      roughness: 0.45,
      metalness: 0.35,
    }).material;
    const downAccentMat = createShipWorldMaterial(this.shipUniforms, {
      color: 0xf59e0b,
      emissiveColor: 0xf59e0b,
      emissiveStrength: 0.3,
      roughness: 0.45,
      metalness: 0.35,
    }).material;
    const upAccentMat = createShipWorldMaterial(this.shipUniforms, {
      color: 0xfbbf24,
      emissiveColor: 0xfbbf24,
      emissiveStrength: 0.3,
      roughness: 0.45,
      metalness: 0.35,
    }).material;
    this.stairIncomingTrimBundle = createShipWorldMaterial(this.shipUniforms, {
      color: 0xff7314,
      emissiveColor: 0xff7314,
      emissiveStrength: 0.72,
      roughness: 0.45,
      metalness: 0.35,
    });
    this.stairIncomingAccentBundle = createShipWorldMaterial(this.shipUniforms, {
      color: 0xff8c1e,
      emissiveColor: 0xff8c1e,
      emissiveStrength: 0.8,
      roughness: 0.45,
      metalness: 0.35,
    });

    this.stairMaterials.push(
      downTrimMat,
      upTrimMat,
      downAccentMat,
      upAccentMat,
      this.stairIncomingTrimBundle.material,
      this.stairIncomingAccentBundle.material
    );

    const collarParts = (): MergeGeometryPart[] => [
      { geom: collarFBGeom, matrix: composePartMatrix(0, 20.4, 0.9), color: 0x1e2836 },
      { geom: collarFBGeom, matrix: composePartMatrix(0, -20.4, 0.9), color: 0x1e2836 },
      { geom: collarLRGeom, matrix: composePartMatrix(-20.4, 0, 0.9), color: 0x1e2836 },
      { geom: collarLRGeom, matrix: composePartMatrix(20.4, 0, 0.9), color: 0x1e2836 },
    ];
    const trimRingParts = (): MergeGeometryPart[] => [
      { geom: trimRingFBGeom, matrix: composePartMatrix(0, 21.1, 1.9) },
      { geom: trimRingFBGeom, matrix: composePartMatrix(0, -21.1, 1.9) },
      { geom: trimRingLRGeom, matrix: composePartMatrix(-21.1, 0, 1.9) },
      { geom: trimRingLRGeom, matrix: composePartMatrix(21.1, 0, 1.9) },
    ];

    // Pre-build 1 cached DOWN shaft body + trim + accent geometry shared across all DOWN stairwells
    const downBodyParts: MergeGeometryPart[] = [
      ...collarParts(),
      { geom: shaftWallFBGeom, matrix: composePartMatrix(0, 19.5, -17), color: 0x0b121c },
      { geom: shaftWallFBGeom, matrix: composePartMatrix(0, -19.5, -17), color: 0x0b121c },
      { geom: shaftWallLRGeom, matrix: composePartMatrix(-19.5, 0, -17), color: 0x0b121c },
      { geom: shaftWallLRGeom, matrix: composePartMatrix(19.5, 0, -17), color: 0x0b121c },
      { geom: shaftBottomGeom, matrix: composePartMatrix(0, 0, -34.0), color: 0x030508 },
      { geom: stringerGeom, matrix: composePartMatrix(-16.8, 0.5, -17.0, -0.78, 0, 0), color: 0x233041 },
      { geom: stringerGeom, matrix: composePartMatrix(16.8, 0.5, -17.0, -0.78, 0, 0), color: 0x233041 },
      { geom: sideRailGeom, matrix: composePartMatrix(-18.6, 0.4, 7.6), color: 0x94a3b8 },
      { geom: sideRailGeom, matrix: composePartMatrix(18.6, 0.4, 7.6), color: 0x94a3b8 },
      { geom: backRailGeom, matrix: composePartMatrix(0, 19.1, 7.6), color: 0x94a3b8 },
    ];
    for (const [rx, ry] of [[-18.2, -18.2], [18.2, -18.2], [-18.2, 18.2], [18.2, 18.2]]) {
      downBodyParts.push({ geom: shaftRibGeom, matrix: composePartMatrix(rx, ry, -16.5), color: 0x1e2836 });
    }
    for (const [px, py] of [[-18.6, -17.5], [-18.6, 0.5], [-18.6, 19.1], [18.6, -17.5], [18.6, 0.5], [18.6, 19.1]]) {
      downBodyParts.push({ geom: railPostGeom, matrix: composePartMatrix(px, py, 4.1), color: 0x94a3b8 });
    }
    const downTrimParts: MergeGeometryPart[] = [
      ...trimRingParts(),
      { geom: chevronGeom, matrix: composePartMatrix(0, -19.8, 1.9, 0, 0, 0, 0.72, 0.68, 1) },
    ];
    const downAccentParts: MergeGeometryPart[] = [
      { geom: lipWarningGeom, matrix: composePartMatrix(0, -17.4, 1.35) },
    ];
    for (let i = 0; i < 6; i++) {
      const sy = -13.5 + i * 5.4;
      const sz = -3.8 - i * 5.2;
      downBodyParts.push({ geom: stepTreadGeom, matrix: composePartMatrix(0, sy, sz), color: downStepHexes[i] });
      downBodyParts.push({ geom: stepRiserGeom, matrix: composePartMatrix(0, sy - 2.0, sz - 2.6), color: 0x0e1520 });
      if (i === 0) {
        downAccentParts.push({ geom: stepNosingGeom, matrix: composePartMatrix(0, sy - 1.65, sz + 1.15) });
      } else {
        downTrimParts.push({ geom: stepNosingGeom, matrix: composePartMatrix(0, sy - 1.65, sz + 1.15) });
      }
    }

    const downBodyGeom = this.trackGeom(mergeGeometries(downBodyParts, { vertexColors: true }));
    const downTrimGeom = this.trackGeom(mergeGeometries(downTrimParts, { vertexColors: false }));
    const downAccentGeom = this.trackGeom(mergeGeometries(downAccentParts, { vertexColors: false }));

    // Pre-build 1 cached UP shaft body + trim + accent geometry shared across all UP stairwells
    const upBodyParts: MergeGeometryPart[] = [
      ...collarParts(),
      { geom: upApronGeom, matrix: composePartMatrix(0, 0, 0.25), color: 0x18212f },
      { geom: stringerGeom, matrix: composePartMatrix(-16.8, -0.5, 13.0, 0.65, 0, 0), color: 0x233041 },
      { geom: stringerGeom, matrix: composePartMatrix(16.8, -0.5, 13.0, 0.65, 0, 0), color: 0x233041 },
      { geom: upPortalJambGeom, matrix: composePartMatrix(-17.6, 18.2, 14.25), color: 0x1e2836 },
      { geom: upPortalJambGeom, matrix: composePartMatrix(17.6, 18.2, 14.25), color: 0x1e2836 },
      { geom: upPortalBeamGeom, matrix: composePartMatrix(0, 18.2, 27.2), color: 0x1e2836 },
      { geom: upPortalThroatGeom, matrix: composePartMatrix(0, 20.6, 14.5, Math.PI / 2, 0, 0), color: 0x030508 },
      { geom: upPortalThroatGeom, matrix: composePartMatrix(0, 21.1, 14.5, -Math.PI / 2, 0, 0), color: 0x1e2836 },
      { geom: upSideRailGeom, matrix: composePartMatrix(-18.8, -1.5, 14.5, 0.64, 0, 0), color: 0x94a3b8 },
      { geom: upSideRailGeom, matrix: composePartMatrix(18.8, -1.5, 14.5, 0.64, 0, 0), color: 0x94a3b8 },
    ];
    for (const [px, py, pz] of [[-18.8, -16.5, 4.4], [18.8, -16.5, 4.4], [-18.8, 12.0, 22.0], [18.8, 12.0, 22.0]]) {
      upBodyParts.push({ geom: railPostGeom, matrix: composePartMatrix(px, py, pz), color: 0x94a3b8 });
    }
    const upTrimParts: MergeGeometryPart[] = [
      ...trimRingParts(),
      { geom: chevronGeom, matrix: composePartMatrix(0, 18.2, 28.85, 0, 0, 0, 0.78, 0.72, 1) },
    ];
    const upAccentParts: MergeGeometryPart[] = [];
    for (let i = 0; i < 6; i++) {
      const sy = -14.0 + i * 5.2;
      const sz = 2.4 + i * 4.0;
      upBodyParts.push({ geom: stepTreadGeom, matrix: composePartMatrix(0, sy, sz), color: upStepHexes[i] });
      upBodyParts.push({ geom: stepRiserGeom, matrix: composePartMatrix(0, sy - 2.0, sz - 1.6), color: 0x0e1520 });
      upAccentParts.push({ geom: stepNosingGeom, matrix: composePartMatrix(0, sy - 1.65, sz + 1.15) });
    }

    const upBodyGeom = this.trackGeom(mergeGeometries(upBodyParts, { vertexColors: true }));
    const upTrimGeom = this.trackGeom(mergeGeometries(upTrimParts, { vertexColors: false }));
    const upAccentGeom = this.trackGeom(mergeGeometries(upAccentParts, { vertexColors: false }));

    // Dispose shared primitive templates now that both DOWN & UP cached geometries are built
    for (const g of [
      collarFBGeom,
      collarLRGeom,
      trimRingFBGeom,
      trimRingLRGeom,
      shaftWallFBGeom,
      shaftWallLRGeom,
      shaftRibGeom,
      shaftBottomGeom,
      stepTreadGeom,
      stepRiserGeom,
      stepNosingGeom,
      lipWarningGeom,
      stringerGeom,
      railPostGeom,
      sideRailGeom,
      backRailGeom,
      upApronGeom,
      upPortalJambGeom,
      upPortalBeamGeom,
      upPortalThroatGeom,
      upSideRailGeom,
      chevronGeom,
    ]) {
      g.dispose();
    }

    const downHitGeom = this.trackGeom(new THREE.BoxGeometry(40, 40, 40));
    const upHitGeom = this.trackGeom(new THREE.BoxGeometry(40, 40, 48));

    for (const st of this.map.stairwells) {
      const root = new THREE.Group();
      root.position.set(st.x, -st.y, 0);
      root.rotation.z = this.getStairApproachRotation(st);
      root.renderOrder = 3;

      const isDown = st.direction === 'DOWN';
      const trimMat = isDown ? downTrimMat : upTrimMat;
      const accentMat = isDown ? downAccentMat : upAccentMat;

      const bodyMesh = new THREE.Mesh(isDown ? downBodyGeom : upBodyGeom, this.matVertexSolid);
      const trimMesh = new THREE.Mesh(isDown ? downTrimGeom : upTrimGeom, trimMat);
      const accentMesh = new THREE.Mesh(isDown ? downAccentGeom : upAccentGeom, accentMat);
      root.add(bodyMesh, trimMesh, accentMesh);

      let upHatchGroup: THREE.Group | undefined;
      if (!isDown) {
        upHatchGroup = new THREE.Group();
        const hatchWalls = new THREE.Mesh(upHatchWallsGeom, this.doorTransomMat);
        const hatchCap = new THREE.Mesh(upHatchCapGeom, this.ceilingMat);
        hatchCap.position.set(0, 0, this.wallHeight);
        upHatchGroup.add(hatchWalls, hatchCap);
        root.add(upHatchGroup);
      }

      const hitMesh = new THREE.Mesh(isDown ? downHitGeom : upHitGeom, this.hitProxyMat);
      hitMesh.position.set(0, 0, isDown ? 10 : 24);
      hitMesh.layers.set(1);
      hitMesh.userData = {
        pickKind: 'STAIRWELL',
        targetId: st.id,
        ownerKey: `STAIRWELL:${st.id}`,
      };
      root.add(hitMesh);

      this.setRenderOrderRecursive(root, 4);
      if (upHatchGroup) {
        upHatchGroup.visible = false;
      }
      root.visible = false;
      this.worldScene.add(root);

      this.stairRigs.push({
        id: st.id,
        deck: st.deck,
        x: st.x,
        y: st.y,
        direction: st.direction,
        root,
        upHatchGroup,
        hitMesh,
        trimMeshes: [trimMesh],
        accentMeshes: [accentMesh],
        baseTrimMat: trimMat,
        baseAccentMat: accentMat,
        wasComing: false,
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
    const filterDist = nearX !== undefined && nearY !== undefined;
    for (let i = 0; i < this.doorRigs.length; i++) {
      const rig = this.doorRigs[i];
      if (rig.deck !== activeDeck || !rig.root.visible || rig.door.isBroken) continue;
      if (
        filterDist &&
        (Math.abs(rig.cx - nearX!) > maxRange || Math.abs(rig.cy - nearY!) > maxRange)
      ) {
        continue;
      }
      this.raycastHitMeshes.push(rig.hitMesh);
    }
    for (let i = 0; i < this.stairRigs.length; i++) {
      const sr = this.stairRigs[i];
      if (sr.deck !== activeDeck || !sr.root.visible) continue;
      if (
        filterDist &&
        (Math.abs(sr.x - nearX!) > maxRange || Math.abs(sr.y - nearY!) > maxRange)
      ) {
        continue;
      }
      this.raycastHitMeshes.push(sr.hitMesh);
    }
    return this.raycastHitMeshes;
  }

  /**
   * Returns only dynamic door leaf/transom occluders (static walls, caps, and ceilings are handled
   * via `traceGrid3DOcclusion` in ~1us instead of traversing ~7k triangles on the CPU).
   */
  public getRaycastOccluders(
    activeDeck: ShipDeck,
    nearX?: number,
    nearY?: number,
    maxRange = 360
  ): THREE.Object3D[] {
    this.raycastOccluderMeshes.length = 0;
    const filterDist = nearX !== undefined && nearY !== undefined;
    for (let i = 0; i < this.doorRigs.length; i++) {
      const rig = this.doorRigs[i];
      if (rig.deck !== activeDeck || !rig.root.visible) continue;
      if (
        filterDist &&
        (Math.abs(rig.cx - nearX!) > maxRange || Math.abs(rig.cy - nearY!) > maxRange)
      ) {
        continue;
      }
      if (rig.transomMesh.visible) {
        this.raycastOccluderMeshes.push(rig.transomMesh);
      }
      if (!rig.door.isBroken && rig.hingePivot.visible) {
        this.raycastOccluderMeshes.push(rig.leafMesh);
      }
    }
    return this.raycastOccluderMeshes;
  }

  public getCeilingStats(): Record<ShipDeck, { tiles: number; visible: boolean }> {
    const out = {} as Record<ShipDeck, { tiles: number; visible: boolean }>;
    for (const deck of SHIP_DECK_ORDER) {
      const dw = this.deckWalls.get(deck);
      out[deck] = {
        tiles: dw?.ceilingTileCount ?? 0,
        visible: Boolean(dw?.worldCeilings.visible),
      };
    }
    return out;
  }

  public updateForFrame(
    _engine: MonstrumGameEngine,
    renderDeck: ShipDeck,
    camX: number,
    camY: number,
    halfW: number,
    halfH: number,
    incomingStairId: string | null,
    timeSec: number,
    peekOpenDoorId?: string | null,
    ceilingsVisible = false,
    isFirstPerson = false,
    viewCull?: ViewCull2D
  ): void {
    if (this.disposed) return;

    const cull = viewCull ?? createTopDownCull2D(camX, camY, halfW + 48, halfH + 48);

    // 1. Toggle per-deck walls, ceilings & Deck 3 exterior wedges/railings
    for (const [deck, dw] of this.deckWalls) {
      const vis = deck === renderDeck;
      dw.worldSides.visible = vis;
      dw.worldCaps.visible = vis && !this.debugHideWallCaps;
      dw.worldCeilings.visible = vis && ceilingsVisible;
    }
    this.deck3ExteriorGroup.visible = renderDeck === 'DECK_3';

    // 2. Synchronize 3D door rigs
    for (let i = 0; i < this.doorRigs.length; i++) {
      const rig = this.doorRigs[i];
      if (rig.deck !== renderDeck || !isSphereInViewCull2D(rig.cx, rig.cy, 52, cull)) {
        rig.root.visible = false;
        continue;
      }

      rig.root.visible = true;
      rig.transomMesh.visible = ceilingsVisible;
      const d = rig.door;

      if (d.isBroken) {
        rig.hingePivot.visible = false;
        rig.padlockDebris.visible = false;
        rig.brokenGroup.visible = true;
      } else {
        const hidePeekedLeaf =
          isFirstPerson && Boolean(peekOpenDoorId) && d.id === peekOpenDoorId;
        rig.hingePivot.visible = !hidePeekedLeaf;
        rig.brokenGroup.visible = false;
        rig.padlockDebris.visible = Boolean(d.lockCut);
        rig.hingePivot.rotation.z = d.openProgress * 1.38;

        const kind: 'normal' | 'locked' | 'watertight' = d.isLocked
          ? 'locked'
          : d.isWatertight
            ? 'watertight'
            : 'normal';
        if (kind !== rig.lastKind) {
          rig.leafMesh.material = this.doorLeafMaterials[kind];
          rig.leafTopMesh.material = this.doorTopCapMaterials[kind];
          rig.lastKind = kind;
        }
        rig.normalHandles.visible = kind === 'normal';
        rig.lockedAttach.visible = d.isLocked;
        rig.watertightAttach.visible = kind === 'watertight';
      }
    }

    // 3. Synchronize 3D stairwells + incoming Brute pulse
    const pulse = 0.6 + 0.4 * Math.sin(timeSec * 10);
    if (incomingStairId) {
      this.stairIncomingTrimBundle.uTint.value
        .setHex(0xff7314)
        .lerp(this.incomingWarmCol, pulse * 0.45);
      this.stairIncomingAccentBundle.uTint.value
        .setHex(0xff8c1e)
        .lerp(this.incomingWhiteCol, pulse * 0.35);
    }
    for (let i = 0; i < this.stairRigs.length; i++) {
      const sr = this.stairRigs[i];
      if (sr.deck !== renderDeck || !isSphereInViewCull2D(sr.x, sr.y, 52, cull)) {
        sr.root.visible = false;
        continue;
      }

      sr.root.visible = true;
      if (sr.upHatchGroup) {
        sr.upHatchGroup.visible = ceilingsVisible;
      }
      const isComing = sr.id === incomingStairId;
      if (isComing && !sr.wasComing) {
        for (let m = 0; m < sr.trimMeshes.length; m++) {
          sr.trimMeshes[m].material = this.stairIncomingTrimBundle.material;
        }
        for (let m = 0; m < sr.accentMeshes.length; m++) {
          sr.accentMeshes[m].material = this.stairIncomingAccentBundle.material;
        }
        sr.wasComing = true;
      } else if (!isComing && sr.wasComing) {
        for (let m = 0; m < sr.trimMeshes.length; m++) {
          sr.trimMeshes[m].material = sr.baseTrimMat;
        }
        for (let m = 0; m < sr.accentMeshes.length; m++) {
          sr.accentMeshes[m].material = sr.baseAccentMat;
        }
        sr.wasComing = false;
      }
    }
  }

  public getWarmupMaterials(): Array<{ material: THREE.Material; needsColor: boolean }> {
    const out: Array<{ material: THREE.Material; needsColor: boolean }> = [
      { material: this.wallSidesMat, needsColor: true },
      { material: this.ceilingMat, needsColor: false },
      { material: this.blackCapMat, needsColor: false },
      { material: this.matVertexSolid, needsColor: true },
      { material: this.doorLeafMaterials.normal, needsColor: false },
      { material: this.doorLeafMaterials.locked, needsColor: false },
      { material: this.doorLeafMaterials.watertight, needsColor: false },
      { material: this.doorTopCapMaterials.normal, needsColor: false },
      { material: this.doorTopCapMaterials.locked, needsColor: false },
      { material: this.doorTopCapMaterials.watertight, needsColor: false },
      { material: this.doorTransomMat, needsColor: false },
      { material: this.deck3HullMat, needsColor: true },
      { material: this.deck3RailMat, needsColor: true },
    ];
    for (const m of this.stairMaterials) {
      out.push({ material: m, needsColor: false });
    }
    return out;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const dw of this.deckWalls.values()) {
      this.worldScene.remove(dw.worldSides);
      this.worldScene.remove(dw.worldCaps);
      this.worldScene.remove(dw.worldCeilings);
      dw.sidesGeom.dispose();
      dw.capsGeom.dispose();
      dw.ceilingGeom.dispose();
    }
    this.deckWalls.clear();

    for (const rig of this.doorRigs) {
      this.worldScene.remove(rig.root);
    }
    this.doorRigs = [];

    for (const sr of this.stairRigs) {
      this.worldScene.remove(sr.root);
    }
    this.stairRigs = [];
    this.raycastHitMeshes = [];
    this.raycastOccluderMeshes = [];

    this.worldScene.remove(this.deck3ExteriorGroup);

    for (const g of this.sharedGeoms) {
      g.dispose();
    }
    this.sharedGeoms = [];

    for (const m of this.stairMaterials) {
      m.dispose();
    }
    this.stairMaterials = [];

    this.wallTex.dispose();
    this.wallSurfTex.dispose();
    this.ceilingTex.dispose();
    this.ceilingSurfTex.dispose();
    this.doorPacks.normal.albedoMap.dispose();
    this.doorPacks.normal.surfaceMap.dispose();
    this.doorPacks.locked.albedoMap.dispose();
    this.doorPacks.locked.surfaceMap.dispose();
    this.doorPacks.watertight.albedoMap.dispose();
    this.doorPacks.watertight.surfaceMap.dispose();

    this.wallSidesMat.dispose();
    this.ceilingMat.dispose();
    this.blackCapMat.dispose();
    this.hitProxyMat.dispose();
    this.matVertexSolid.dispose();
    this.doorLeafMaterials.normal.dispose();
    this.doorLeafMaterials.locked.dispose();
    this.doorLeafMaterials.watertight.dispose();
    this.doorTopCapMaterials.normal.dispose();
    this.doorTopCapMaterials.locked.dispose();
    this.doorTopCapMaterials.watertight.dispose();
    this.doorTransomMat.dispose();
    this.deck3HullMat.dispose();
    this.deck3RailMat.dispose();
  }

  private buildDeck3ExteriorHullAndRailings(): void {
    const wedges = this.map.deck3HullWedges;
    const railings = this.map.deck3Railings;
    if (wedges.length === 0 && railings.length === 0) return;

    this.deck3ExteriorGroup.visible = false;
    this.worldScene.add(this.deck3ExteriorGroup);

    const hullPos: number[] = [];
    const hullNorm: number[] = [];
    const hullCol: number[] = [];

    const cDeckBase = new THREE.Color(0x101822);
    const cDeckMid = new THREE.Color(0x141e2b);
    const cDeckEdge = new THREE.Color(0x1a2636);
    const cFreeboardTop = new THREE.Color(0x283648);
    const cFreeboardMid = new THREE.Color(0x182230);
    const cBootTop = new THREE.Color(0x471d20);
    const cWaterline = new THREE.Color(0x220c0e);
    const cRib = new THREE.Color(0x1c2633);

    const pushHullTri = (
      x0: number,
      y0: number,
      z0: number,
      c0: THREE.Color,
      x1: number,
      y1: number,
      z1: number,
      c1: THREE.Color,
      x2: number,
      y2: number,
      z2: number,
      c2: THREE.Color,
      nx: number,
      ny: number,
      nz: number
    ) => {
      hullPos.push(x0, y0, z0, x1, y1, z1, x2, y2, z2);
      hullNorm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
      hullCol.push(c0.r, c0.g, c0.b, c1.r, c1.g, c1.b, c2.r, c2.g, c2.b);
    };

    // 1. Deck 3 outer hull apron & bow/stern wedges (flush with WEATHER deck tiles at z = 0.015)
    for (const w of wedges) {
      let ax0 = w.x0;
      let ay0 = -w.y0;
      let ax1 = w.x1;
      let ay1 = -w.y1;
      let ax2 = w.x2;
      let ay2 = -w.y2;
      const crossZ = (ax1 - ax0) * (ay2 - ay0) - (ay1 - ay0) * (ax2 - ax0);
      if (crossZ < 0) {
        [ax1, ax2] = [ax2, ax1];
        [ay1, ay2] = [ay2, ay1];
      }
      const cA = w.kind === 'BOW' ? cDeckMid : cDeckBase;
      const cB = w.kind === 'CHAMFER' ? cDeckEdge : cDeckMid;
      const cC = cDeckEdge;
      pushHullTri(ax0, ay0, 0.02, cA, ax1, ay1, 0.02, cB, ax2, ay2, 0.02, cC, 0, 0, 1);
    }

    // 2. Below-deck vertical freeboard hull skirt + anti-fouling boot stripe down into sea (z = 0..-38)
    for (const r of railings) {
      const dx = r.x2 - r.x1;
      const dy = r.y2 - r.y1;
      const len = Math.hypot(dx, dy);
      if (len < 1) continue;

      const ax = r.x1;
      const ay = -r.y1;
      const bx = r.x2;
      const by = -r.y2;
      const nx = r.nx;
      const ny = -r.ny;
      // Ensure (B - A) x (0,0,1) matches outward (nx, ny)
      const crossEdgeZ = (bx - ax) * ny - (by - ay) * nx;
      const p1x = crossEdgeZ >= 0 ? ax : bx;
      const p1y = crossEdgeZ >= 0 ? ay : by;
      const p2x = crossEdgeZ >= 0 ? bx : ax;
      const p2y = crossEdgeZ >= 0 ? by : ay;

      const shade = ny < 0 ? 1.0 : nx > 0 ? 0.92 : nx < 0 ? 0.88 : 0.82;
      const cTop = cFreeboardTop.clone().multiplyScalar(shade);
      const cMid = cFreeboardMid.clone().multiplyScalar(shade);
      const cBoot = cBootTop.clone().multiplyScalar(shade);
      const cBot = cWaterline.clone().multiplyScalar(shade);

      // Upper freeboard band (z: 0 -> -21)
      pushHullTri(p1x, p1y, -21, cMid, p2x, p2y, -21, cMid, p2x, p2y, 0.02, cTop, nx, ny, 0);
      pushHullTri(p1x, p1y, -21, cMid, p2x, p2y, 0.02, cTop, p1x, p1y, 0.02, cTop, nx, ny, 0);

      // Lower waterline boot-stripe band (z: -21 -> -38)
      pushHullTri(p1x, p1y, -38, cBot, p2x, p2y, -38, cBot, p2x, p2y, -21, cBoot, nx, ny, 0);
      pushHullTri(p1x, p1y, -38, cBot, p2x, p2y, -21, cBoot, p1x, p1y, -21, cBoot, nx, ny, 0);

      // Exterior hull rib stiffeners every ~132px
      const ribCount = Math.floor(len / 132);
      for (let ri = 1; ri <= ribCount; ri++) {
        const t = ri / (ribCount + 1);
        const rx = p1x + (p2x - p1x) * t;
        const ry = p1y + (p2y - p1y) * t;
        const ux = (p2x - p1x) / len;
        const uy = (p2y - p1y) / len;
        const rxA = rx - ux * 1.4 + nx * 1.3;
        const ryA = ry - uy * 1.4 + ny * 1.3;
        const rxB = rx + ux * 1.4 + nx * 1.3;
        const ryB = ry + uy * 1.4 + ny * 1.3;
        pushHullTri(rxA, ryA, -34, cRib, rxB, ryB, -34, cRib, rxB, ryB, 0, cRib, nx, ny, 0);
        pushHullTri(rxA, ryA, -34, cRib, rxB, ryB, 0, cRib, rxA, ryA, 0, cRib, nx, ny, 0);
      }
    }

    if (hullPos.length > 0) {
      const hullGeom = this.trackGeom(new THREE.BufferGeometry());
      hullGeom.setAttribute('position', new THREE.Float32BufferAttribute(hullPos, 3));
      hullGeom.setAttribute('normal', new THREE.Float32BufferAttribute(hullNorm, 3));
      hullGeom.setAttribute('color', new THREE.Float32BufferAttribute(hullCol, 3));
      const hullMesh = new THREE.Mesh(hullGeom, this.deck3HullMat);
      hullMesh.frustumCulled = false;
      hullMesh.renderOrder = 2;
      this.deck3ExteriorGroup.add(hullMesh);
    }

    // 3. 3D Stanchion & Triple-Pipe Railings + Coaming Curb along Deck 3 outer edges
    const railPos: number[] = [];
    const railNorm: number[] = [];
    const railCol: number[] = [];

    const cCoamingTop = new THREE.Color(0x3b495c);
    const cCoamingSide = new THREE.Color(0x1f2836);
    const cPost = new THREE.Color(0x7c8ea3);
    const cMidPipe = new THREE.Color(0x64748b);
    const cTopPipe = new THREE.Color(0xa8b8cc);
    const cTopPipeHighlight = new THREE.Color(0xcbd5e1);

    const pushOrientedBox = (
      cx: number,
      cy: number,
      z0: number,
      z1: number,
      ux: number,
      uy: number,
      vx: number,
      vy: number,
      halfU: number,
      halfV: number,
      colSide: THREE.Color,
      colTop: THREE.Color
    ) => {
      const p00x = cx - ux * halfU - vx * halfV;
      const p00y = cy - uy * halfU - vy * halfV;
      const p10x = cx + ux * halfU - vx * halfV;
      const p10y = cy + uy * halfU - vy * halfV;
      const p11x = cx + ux * halfU + vx * halfV;
      const p11y = cy + uy * halfU + vy * halfV;
      const p01x = cx - ux * halfU + vx * halfV;
      const p01y = cy - uy * halfU + vy * halfV;

      const pushSide = (
        ax: number,
        ay: number,
        bx: number,
        by: number,
        nx: number,
        ny: number,
        cSide: THREE.Color
      ) => {
        railPos.push(
          ax, ay, z0,
          bx, by, z0,
          bx, by, z1,
          ax, ay, z0,
          bx, by, z1,
          ax, ay, z1
        );
        for (let k = 0; k < 6; k++) {
          railNorm.push(nx, ny, 0);
          railCol.push(cSide.r, cSide.g, cSide.b);
        }
      };

      // Top face (+Z)
      railPos.push(
        p00x, p00y, z1,
        p10x, p10y, z1,
        p11x, p11y, z1,
        p00x, p00y, z1,
        p11x, p11y, z1,
        p01x, p01y, z1
      );
      for (let k = 0; k < 6; k++) {
        railNorm.push(0, 0, 1);
        railCol.push(colTop.r, colTop.g, colTop.b);
      }

      pushSide(p00x, p00y, p10x, p10y, -vx, -vy, colSide);
      pushSide(p10x, p10y, p11x, p11y, ux, uy, colSide);
      pushSide(p11x, p11y, p01x, p01y, vx, vy, colSide);
      pushSide(p01x, p01y, p00x, p00y, -ux, -uy, colSide);
    };

    const placedPosts = new Set<string>();
    const addPost = (px2d: number, py2d: number) => {
      const k = `${Math.round(px2d * 0.5)},${Math.round(py2d * 0.5)}`;
      if (placedPosts.has(k)) return;
      placedPosts.add(k);
      // Stanchion base plate + vertical steel post (0..15.8)
      pushOrientedBox(px2d, -py2d, 0.02, 2.2, 1, 0, 0, 1, 1.8, 1.8, cCoamingSide, cPost);
      pushOrientedBox(px2d, -py2d, 2.2, 15.8, 1, 0, 0, 1, 1.05, 1.05, cPost, cTopPipeHighlight);
    };

    for (const r of railings) {
      const dx = r.x2 - r.x1;
      const dy = r.y2 - r.y1;
      const len = Math.hypot(dx, dy);
      if (len < 2) continue;

      // Inset 1.6px inward from outer edge so stanchions & coaming sit cleanly on steel rim
      const inX = -r.nx * 1.6;
      const inY = -r.ny * 1.6;
      const sx1 = r.x1 + inX;
      const sy1 = r.y1 + inY;
      const sx2 = r.x2 + inX;
      const sy2 = r.y2 + inY;
      const mx = (sx1 + sx2) * 0.5;
      const my = -(sy1 + sy2) * 0.5;

      // Tangent (u) and inward/outward normal (v) in Three coords
      const ux = (sx2 - sx1) / len;
      const uy = -(sy2 - sy1) / len;
      const vx = -uy;
      const vy = ux;
      const halfLen = len * 0.5;

      // Raised steel gunwale toe-kick coaming curb (z: 0.02 -> 2.4)
      pushOrientedBox(mx, my, 0.02, 2.4, ux, uy, vx, vy, halfLen, 1.35, cCoamingSide, cCoamingTop);
      // Lower & middle horizontal steel pipe bars (z = 5.4, z = 10.2)
      pushOrientedBox(mx, my, 4.7, 6.1, ux, uy, vx, vy, halfLen, 0.72, cMidPipe, cPost);
      pushOrientedBox(mx, my, 9.5, 10.9, ux, uy, vx, vy, halfLen, 0.72, cMidPipe, cPost);
      // Top brushed-steel handrail bar (z = 14.3 -> 16.0)
      pushOrientedBox(
        mx,
        my,
        14.3,
        16.0,
        ux,
        uy,
        vx,
        vy,
        halfLen,
        1.05,
        cTopPipe,
        cTopPipeHighlight
      );

      // End stanchions & intermediate stanchions every ~44px
      if (r.hasStartPost) addPost(sx1, sy1);
      if (r.hasEndPost) addPost(sx2, sy2);
      const spans = Math.max(1, Math.round(len / 44));
      for (let i = 1; i < spans; i++) {
        const t = i / spans;
        addPost(sx1 + (sx2 - sx1) * t, sy1 + (sy2 - sy1) * t);
      }
    }

    if (railPos.length > 0) {
      const railGeom = this.trackGeom(new THREE.BufferGeometry());
      railGeom.setAttribute('position', new THREE.Float32BufferAttribute(railPos, 3));
      railGeom.setAttribute('normal', new THREE.Float32BufferAttribute(railNorm, 3));
      railGeom.setAttribute('color', new THREE.Float32BufferAttribute(railCol, 3));
      const railMesh = new THREE.Mesh(railGeom, this.deck3RailMat);
      railMesh.frustumCulled = false;
      railMesh.renderOrder = 3;
      this.deck3ExteriorGroup.add(railMesh);
    }
  }
}
