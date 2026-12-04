import * as THREE from 'three/webgpu';
import {
  Break,
  Fn,
  If,
  Loop,
  Return,
  abs,
  atan,
  attribute,
  cameraPosition,
  color,
  cos,
  cross,
  dot,
  float,
  floor,
  fract,
  int,
  length,
  max,
  min,
  mix,
  normalLocal,
  normalWorld,
  positionLocal,
  positionWorld,
  pow,
  saturate,
  screenUV,
  select,
  sin,
  smoothstep,
  sqrt,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
  vertexColor,
} from 'three/tsl';
import type Node from 'three/src/nodes/core/Node.js';
import type TextureNode from 'three/src/nodes/accessors/TextureNode.js';
import type UniformNode from 'three/src/nodes/core/UniformNode.js';
import { MAX_SHIP_LIGHTS } from './threeLightingField';

type FloatNode = Node<'float'>;

type FloatUniform = UniformNode<'float', number>;
type Vec2Uniform = UniformNode<'vec2', THREE.Vector2>;
type Vec3Uniform = UniformNode<'vec3', THREE.Vector3>;
type Vec4Uniform = UniformNode<'vec4', THREE.Vector4>;
type ColorUniform = UniformNode<'color', THREE.Color>;
type TexNode = TextureNode<'vec4'>;

export interface ShipLightingUniforms {
  uRenderMode: FloatUniform; // 0=NORMAL, 1=FULLBRIGHT, 2=LOS_ONLY, 3=LOS_MASK, 4=LIGHT_MASK
  uEyeOrigin: Vec2Uniform; // 2D world pixels (x, y)
  uEyeDir3: Vec3Uniform; // Three.js 3D forward dir (dx, -dy, dz)
  uEyeZ: FloatUniform;
  uMaxSightDist: FloatUniform;
  uAmbientRadius: FloatUniform;
  uAoStrength: FloatUniform;
  uHiddenInside: FloatUniform;
  uVentConeActive: FloatUniform;
  uVentConeDir: Vec2Uniform;
  uVentConeCos: FloatUniform;
  uPeekActive: FloatUniform;
  uPeekOrigin: Vec2Uniform;
  uPeekDir: Vec2Uniform;
  uPeekCos: FloatUniform;
  uPeekRange: FloatUniform;
  uPlayerFlashOn: FloatUniform;
  uPlayerFlashRange: FloatUniform;
  uPlayerFlashCos: Vec2Uniform;
  uPlayerGlowActive: FloatUniform;
  uPlayerGlowRadius: FloatUniform;
  uMoonActive: FloatUniform;
  uMapGridSize: Vec4Uniform; // (w, h, tileSize, wallHeight)
  uDeckYBounds: Vec2Uniform; // (y1Px, y2Px)
  uTime: FloatUniform;
  uLightCount: FloatUniform;
  occTexNode: TexNode;
  lightTexNode: TexNode;
}

function makeDummyTexture(w: number, h: number, isFloat: boolean): THREE.DataTexture {
  const data = isFloat ? new Float32Array(w * h * 4) : new Uint8Array(w * h * 4);
  const tex = new THREE.DataTexture(
    data,
    w,
    h,
    THREE.RGBAFormat,
    isFloat ? THREE.FloatType : THREE.UnsignedByteType
  );
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createShipLightingUniforms(): ShipLightingUniforms {
  const dummyOcc = makeDummyTexture(4, 4, false);
  const dummyLight = makeDummyTexture(MAX_SHIP_LIGHTS, 3, true);
  return {
    uRenderMode: uniform(0),
    uEyeOrigin: uniform(new THREE.Vector2(0, 0)),
    uEyeDir3: uniform(new THREE.Vector3(1, 0, 0)),
    uEyeZ: uniform(34),
    uMaxSightDist: uniform(1200),
    uAmbientRadius: uniform(135),
    uAoStrength: uniform(1.0),
    uHiddenInside: uniform(0),
    uVentConeActive: uniform(0),
    uVentConeDir: uniform(new THREE.Vector2(1, 0)),
    uVentConeCos: uniform(Math.cos((52 * Math.PI) / 180)),
    uPeekActive: uniform(0),
    uPeekOrigin: uniform(new THREE.Vector2(0, 0)),
    uPeekDir: uniform(new THREE.Vector2(1, 0)),
    uPeekCos: uniform(Math.cos((24 * Math.PI) / 180)),
    uPeekRange: uniform(440),
    uPlayerFlashOn: uniform(0),
    uPlayerFlashRange: uniform(620),
    uPlayerFlashCos: uniform(
      new THREE.Vector2(Math.cos((13 * Math.PI) / 180), Math.cos((34 * Math.PI) / 180))
    ),
    uPlayerGlowActive: uniform(0),
    uPlayerGlowRadius: uniform(175),
    uMoonActive: uniform(0),
    uMapGridSize: uniform(new THREE.Vector4(126, 114, 44, 55)),
    uDeckYBounds: uniform(new THREE.Vector2(0, 5016)),
    uTime: uniform(0),
    uLightCount: uniform(0),
    occTexNode: texture(dummyOcc),
    lightTexNode: texture(dummyLight),
  };
}

function buildDdaFn(u: ShipLightingUniforms, maxSteps: number) {
  const sampleOcc = (tx: FloatNode, ty: FloatNode) => {
    const outOfBounds = tx
      .lessThan(0)
      .or(tx.greaterThanEqual(u.uMapGridSize.x))
      .or(ty.lessThan(0))
      .or(ty.greaterThanEqual(u.uMapGridSize.y));
    const uvCoord = vec2(
      tx.add(0.5).div(u.uMapGridSize.x).clamp(0.0001, 0.9999),
      ty.add(0.5).div(u.uMapGridSize.y).clamp(0.0001, 0.9999)
    );
    const raw = texture(u.occTexNode, uvCoord, float(0));
    const code = raw.r.mul(255.0).add(0.5).floor();
    return select(outOfBounds, float(0), code);
  };

  return Fn(
    ([ox, oy, ex, ey]: [FloatNode, FloatNode, FloatNode, FloatNode]) => {
      const ts = u.uMapGridSize.z;
      const sx = ox.div(ts);
      const sy = oy.div(ts);
      const exT = ex.div(ts);
      const eyT = ey.div(ts);

      const dx = exT.sub(sx);
      const dy = eyT.sub(sy);
      const distTiles = dx.mul(dx).add(dy.mul(dy)).sqrt();

      const vis = float(1.0).toVar();

      If(distTiles.greaterThanEqual(0.002), () => {
        const dirX = dx.div(distTiles);
        const dirY = dy.div(distTiles);
        const absDx = abs(dirX);
        const absDy = abs(dirY);

        const hasDx = absDx.greaterThan(1e-5);
        const hasDy = absDy.greaterThan(1e-5);
        const tDeltaX = select(hasDx, float(1.0).div(max(absDx, float(1e-5))), float(1e6));
        const tDeltaY = select(hasDy, float(1.0).div(max(absDy, float(1e-5))), float(1e6));

        const cx = floor(sx).toVar();
        const cy = floor(sy).toVar();
        const endX = floor(exT);
        const endY = floor(eyT);

        const stepX = select(dirX.greaterThanEqual(0), float(1.0), float(-1.0));
        const stepY = select(dirY.greaterThanEqual(0), float(1.0), float(-1.0));

        const tMaxX = select(
          hasDx,
          select(stepX.greaterThan(0), cx.add(1.0).sub(sx), sx.sub(cx)).mul(tDeltaX),
          float(1e6)
        ).toVar();
        const tMaxY = select(
          hasDy,
          select(stepY.greaterThan(0), cy.add(1.0).sub(sy), sy.sub(cy)).mul(tDeltaY),
          float(1e6)
        ).toVar();

        const isTileBlocking = (tileX: FloatNode, tileY: FloatNode) => {
          const code = sampleOcc(tileX, tileY);
          const blocked = float(0).toVar();
          If(code.equal(1), () => {
            blocked.assign(1);
          }).ElseIf(code.equal(2), () => {
            const planeY = tileY.add(0.5);
            const crossOk = select(
              hasDy,
              (() => {
                const tC = planeY.sub(sy).div(select(hasDy, dirY, float(1.0)));
                const xC = sx.add(dirX.mul(tC));
                return tC
                  .greaterThan(0.015)
                  .and(tC.lessThan(distTiles.sub(0.045)))
                  .and(xC.greaterThanEqual(tileX.sub(0.01)))
                  .and(xC.lessThanEqual(tileX.add(1.01)));
              })(),
              abs(sy.sub(planeY)).lessThan(0.045).and(distTiles.greaterThan(0.15))
            );
            If(crossOk, () => {
              blocked.assign(1);
            });
          }).ElseIf(code.equal(3), () => {
            const planeX = tileX.add(0.5);
            const crossOk = select(
              hasDx,
              (() => {
                const tC = planeX.sub(sx).div(select(hasDx, dirX, float(1.0)));
                const yC = sy.add(dirY.mul(tC));
                return tC
                  .greaterThan(0.015)
                  .and(tC.lessThan(distTiles.sub(0.045)))
                  .and(yC.greaterThanEqual(tileY.sub(0.01)))
                  .and(yC.lessThanEqual(tileY.add(1.01)));
              })(),
              abs(sx.sub(planeX)).lessThan(0.045).and(distTiles.greaterThan(0.15))
            );
            If(crossOk, () => {
              blocked.assign(1);
            });
          });
          return blocked;
        };

        If(isTileBlocking(cx, cy).greaterThan(0.5), () => {
          vis.assign(0);
        }).Else(() => {
          const atEnd0 = cx.equal(endX).and(cy.equal(endY));
          If(atEnd0.not(), () => {
            Loop(maxSteps, () => {
              const stepOnX = tMaxX.lessThanEqual(tMaxY);
              const cornerTie = abs(tMaxX.sub(tMaxY)).lessThan(1e-4);
              const tNext = select(stepOnX, tMaxX, tMaxY);
              If(tNext.greaterThanEqual(distTiles.sub(0.002)), () => {
                Break();
              });

              If(cornerTie, () => {
                const cA = sampleOcc(cx.add(stepX), cy);
                const cB = sampleOcc(cx, cy.add(stepY));
                If(cA.equal(1).and(cB.equal(1)), () => {
                  vis.assign(0);
                  Break();
                });
                cx.addAssign(stepX);
                cy.addAssign(stepY);
                tMaxX.addAssign(tDeltaX);
                tMaxY.addAssign(tDeltaY);
              }).Else(() => {
                If(stepOnX, () => {
                  cx.addAssign(stepX);
                  tMaxX.addAssign(tDeltaX);
                }).Else(() => {
                  cy.addAssign(stepY);
                  tMaxY.addAssign(tDeltaY);
                });
              });

              If(isTileBlocking(cx, cy).greaterThan(0.5), () => {
                vis.assign(0);
                Break();
              });

              If(cx.equal(endX).and(cy.equal(endY)), () => {
                Break();
              });
            });
          });
        });
      });

      return vis;
    }
  );
}

// Shared per-program cache of TSL evaluation functions per ShipLightingUniforms instance
interface CachedEvaluator {
  traceSight: ReturnType<typeof buildDdaFn>;
  traceLight: ReturnType<typeof buildDdaFn>;
}

const evaluatorCache = new WeakMap<ShipLightingUniforms, CachedEvaluator>();

function getEvaluator(u: ShipLightingUniforms): CachedEvaluator {
  let ev = evaluatorCache.get(u);
  if (!ev) {
    ev = {
      traceSight: buildDdaFn(u, 80),
      traceLight: buildDdaFn(u, 20),
    };
    evaluatorCache.set(u, ev);
  }
  return ev;
}

export interface ShipWorldMaterialOptions {
  map?: THREE.Texture | null;
  surfaceMap?: THREE.Texture | null;
  normalStrength?: number;
  color?: number;
  roughness?: number;
  metalness?: number;
  emissiveColor?: number;
  emissiveStrength?: number;
  vertexColors?: boolean;
  transparent?: boolean;
  opacity?: number;
  alphaTest?: number;
  side?: THREE.Side;
  depthWrite?: boolean;
  depthTest?: boolean;
  isBlackCap?: boolean;
  unlit?: boolean;
}

export interface ShipWorldMaterialBundle {
  material: THREE.MeshBasicNodeMaterial;
  uTint: ColorUniform;
  uEmissive: ColorUniform;
  uEmissiveStrength: FloatUniform;
  uOpacity: FloatUniform;
  uRoughness: FloatUniform;
  uMetalness: FloatUniform;
  uNormalStrength: FloatUniform;
}

export function createShipWorldMaterial(
  shipUniforms: ShipLightingUniforms,
  opts: ShipWorldMaterialOptions = {}
): ShipWorldMaterialBundle {
  const {
    map = null,
    surfaceMap = null,
    normalStrength = 1.0,
    color: baseHex = 0xffffff,
    roughness = 0.55,
    metalness = 0.25,
    emissiveColor = 0x000000,
    emissiveStrength = 0,
    vertexColors = false,
    transparent = false,
    opacity = 1,
    alphaTest = 0,
    side = THREE.FrontSide,
    depthWrite = true,
    depthTest = true,
    isBlackCap = false,
    unlit = false,
  } = opts;

  const uTint = uniform(new THREE.Color(baseHex));
  const uEmissive = uniform(new THREE.Color(emissiveColor));
  const uEmissiveStrength = uniform(emissiveStrength);
  const uOpacity = uniform(opacity);
  const uRoughness = uniform(THREE.MathUtils.clamp(roughness, 0.08, 0.98));
  const uMetalness = uniform(THREE.MathUtils.clamp(metalness, 0.0, 1.0));
  const uNormalStrength = uniform(normalStrength);
  const ev = getEvaluator(shipUniforms);

  const colorNodeFn = Fn(() => {
    const mode = shipUniforms.uRenderMode;
    const isFullbright = mode.equal(1);

    // Base albedo + optional packed tangent normal / roughness / metalness surface map
    const fragUv = uv();
    const baseTex = map ? texture(map, fragUv) : vec4(1.0, 1.0, 1.0, 1.0);
    const surfSample = surfaceMap ? texture(surfaceMap, fragUv) : null;
    const vCol = vertexColors ? vertexColor().rgb : vec3(1.0, 1.0, 1.0);
    const albedo = baseTex.rgb.mul(uTint).mul(vCol);
    const emissiveCol = uEmissive.mul(uEmissiveStrength);
    const n3 = normalWorld.normalize();

    if (isBlackCap) {
      return select(isFullbright, vec3(0.08, 0.11, 0.16), vec3(0.0, 0.0, 0.0));
    }

    // Fine world-space steel grain breakup so untextured surfaces also avoid plastic uniformity
    const grainCell = floor(positionWorld.mul(0.85));
    const grainNoise = fract(
      sin(dot(grainCell, vec3(12.9898, 78.233, 37.719))).mul(43758.5453)
    ).sub(0.5);

    const effRoughness = (surfSample
      ? saturate(surfSample.b.add(grainNoise.mul(0.035)))
      : saturate(uRoughness.add(grainNoise.mul(0.045)))
    ).clamp(0.08, 0.98);
    const effMetalness = (surfSample ? surfSample.a : uMetalness).clamp(0.0, 1.0);

    // Build exact tangent frame (T along +U, B along +V, N = n3) for micro-relief shading ONLY
    // while keeping flat `n3` for testPos / AO / backface skip so #000000 edges stay razor-locked.
    let nShade = n3;
    if (surfSample) {
      const isVerticalSurf = abs(n3.z).lessThan(0.5);
      const horizNLen = max(length(vec2(n3.x, n3.y)), float(0.0001));
      const vertT = vec3(n3.y.negate(), n3.x, float(0.0)).div(horizNLen);
      const tVec = select(isVerticalSurf, vertT, vec3(1.0, 0.0, 0.0));
      const bVec = select(isVerticalSurf, vec3(0.0, 0.0, 1.0), cross(n3, tVec).normalize());

      const nxT = surfSample.r.mul(2.0).sub(1.0).mul(uNormalStrength);
      const nyT = surfSample.g.mul(2.0).sub(1.0).mul(uNormalStrength);
      const nzT = sqrt(max(float(0.12), float(1.0).sub(nxT.mul(nxT)).sub(nyT.mul(nyT))));
      nShade = tVec.mul(nxT).add(bVec.mul(nyT)).add(n3.mul(nzT)).normalize();
    }

    // 2D game world point biased +1.25px along horizontal outward normal so wall/door front faces
    // sit inside their adjacent open tile while back faces sit behind the wall tile.
    const pos2 = vec2(positionWorld.x, positionWorld.y.negate());
    const n2 = vec2(n3.x, n3.y.negate());
    const n2Len = length(n2);
    const n2Dir = select(n2Len.greaterThan(0.15), n2.div(max(n2Len, float(0.001))), vec2(0, 0));
    const testPos = pos2.add(n2Dir.mul(1.25));

    // Sample surface tile metadata (R = occ code, G = isExterior)
    const ts = shipUniforms.uMapGridSize.z;
    const tileX = floor(testPos.x.div(ts));
    const tileY = floor(testPos.y.div(ts));
    const gridUv = vec2(
      tileX.add(0.5).div(shipUniforms.uMapGridSize.x).clamp(0.0001, 0.9999),
      tileY.add(0.5).div(shipUniforms.uMapGridSize.y).clamp(0.0001, 0.9999)
    );
    const tileSample = texture(shipUniforms.occTexNode, gridUv, float(0));
    const isExteriorTile = tileSample.g.greaterThan(0.5);

    // Effective max sight range (extended outdoors so distant moonlit Deck 3 hull/heli stay visible)
    const effMaxSight = select(
      shipUniforms.uMoonActive.greaterThan(0.5).and(isExteriorTile),
      max(shipUniforms.uMaxSightDist, float(2550)),
      shipUniforms.uMaxSightDist
    );

    const toFrag2 = testPos.sub(shipUniforms.uEyeOrigin);
    const dist2 = length(toFrag2);

    // Evaluate Primary Line of Sight
    const primaryLos = float(0).toVar();
    If(dist2.lessThanEqual(effMaxSight), () => {
      const rangeFade = smoothstep(effMaxSight, effMaxSight.mul(0.84), dist2);
      const ddaVis = ev.traceSight(
        shipUniforms.uEyeOrigin.x,
        shipUniforms.uEyeOrigin.y,
        testPos.x,
        testPos.y
      );

      const gate = float(1.0).toVar();
      If(shipUniforms.uHiddenInside.greaterThan(0.5), () => {
        gate.assign(smoothstep(float(44.0), float(22.0), dist2));
      }).ElseIf(shipUniforms.uVentConeActive.greaterThan(0.5), () => {
        const dirToFrag = toFrag2.div(max(dist2, float(0.001)));
        const cosA = dot(dirToFrag, shipUniforms.uVentConeDir);
        const cone = smoothstep(
          shipUniforms.uVentConeCos.sub(0.06),
          shipUniforms.uVentConeCos.add(0.04),
          cosA
        );
        const closeBox = smoothstep(float(46.0), float(24.0), dist2);
        gate.assign(max(cone, closeBox));
      });

      primaryLos.assign(ddaVis.mul(rangeFade).mul(gate));
    });

    // Optional Secondary Keyhole Door-Peek Origin
    const peekLos = float(0).toVar();
    If(shipUniforms.uPeekActive.greaterThan(0.5), () => {
      const pVec = testPos.sub(shipUniforms.uPeekOrigin);
      const pDist = length(pVec);
      If(pDist.lessThanEqual(shipUniforms.uPeekRange), () => {
        const pDir = pVec.div(max(pDist, float(0.001)));
        const pCos = dot(pDir, shipUniforms.uPeekDir);
        const pCone = smoothstep(
          shipUniforms.uPeekCos.sub(0.05),
          shipUniforms.uPeekCos.add(0.04),
          pCos
        );
        If(pCone.greaterThan(0.001), () => {
          const pDda = ev.traceSight(
            shipUniforms.uPeekOrigin.x,
            shipUniforms.uPeekOrigin.y,
            testPos.x,
            testPos.y
          );
          const pFade = smoothstep(shipUniforms.uPeekRange, shipUniforms.uPeekRange.mul(0.65), pDist);
          peekLos.assign(pDda.mul(pCone).mul(pFade));
        });
      });
    });

    const los = max(primaryLos, peekLos);

    // Fullbright bypass output (retains gentle relief contrast when surfaceMap is present)
    const fbVert = mix(float(0.74), float(1.05), saturate(n3.z.mul(0.5).add(0.5)));
    const fbRelief = surfSample ? mix(float(0.84), float(1.12), saturate(dot(nShade, vec3(0.28, 0.35, 0.89)))) : float(1.0);
    const fullbrightCol = albedo.mul(fbVert).mul(fbRelief).add(emissiveCol);

    const outCol = vec3(0, 0, 0).toVar();
    If(isFullbright, () => {
      outCol.assign(fullbrightCol);
    }).ElseIf(mode.equal(2), () => {
      // LOS_ONLY: unobstructed world without darkness/lighting falloff
      outCol.assign(fullbrightCol.mul(los));
    }).ElseIf(mode.equal(3), () => {
      // LOS_MASK: crisp pure black/white visibility silhouette
      outCol.assign(vec3(los, los, los));
    }).Else(() => {
      // Mode 0 (NORMAL) or Mode 4 (LIGHT_MASK) — only evaluate lighting when visible
      If(los.greaterThan(0.001), () => {
        const viewDir = cameraPosition.sub(positionWorld).normalize();
        // Physically plausible metallic/roughness Fresnel specular (matte painted walls have ~0 plastic glare)
        const roughSq = effRoughness.mul(effRoughness);
        const specPow = mix(float(8.0), float(96.0), saturate(float(1.0).sub(roughSq)));
        const matteGate = smoothstep(float(0.92), float(0.46), effRoughness);
        const specWeight = matteGate.mul(mix(float(0.03), float(0.44), effMetalness));
        const specTint = mix(vec3(1.0, 1.0, 1.0), albedo.add(0.18).saturate(), effMetalness);
        const nDotV = saturate(dot(nShade, viewDir));
        const fresnel = specWeight.add(
          saturate(float(0.28).mul(effMetalness).sub(specWeight)).mul(pow(float(1.0).sub(nDotV), 4.0))
        );
        const specNorm = specPow.add(8.0).div(28.0);
        const vertAmbientMix = mix(float(0.86), float(1.06), saturate(nShade.z.mul(0.5).add(0.5)));

        const totalLight = vec3(0.0, 0.0, 0.0).toVar();
        const totalSpec = vec3(0.0, 0.0, 0.0).toVar();

        // 1. Soft Close Personal Ambient (fades smoothly to 0 so dark corridors never slice)
        const ambRange = shipUniforms.uAmbientRadius.max(165);
        const ambClose = pow(saturate(float(1.0).sub(dist2.div(ambRange))), 1.65);
        const ambSoft = pow(saturate(float(1.0).sub(dist2.div(380.0))), 2.2).mul(0.32);
        totalLight.addAssign(vec3(0.24, 0.30, 0.42).mul(ambClose.mul(1.05).add(ambSoft)).mul(vertAmbientMix));

        // 2. Player Flashlight 3D Cone (origin = player eye, already LoS-guaranteed!)
        If(shipUniforms.uPlayerFlashOn.greaterThan(0.005), () => {
          const eye3 = vec3(
            shipUniforms.uEyeOrigin.x,
            shipUniforms.uEyeOrigin.y.negate(),
            shipUniforms.uEyeZ.sub(5.0)
          );
          const toLight3 = eye3.sub(positionWorld);
          const d3 = length(toLight3);
          const fRange = shipUniforms.uPlayerFlashRange;
          If(d3.lessThan(fRange), () => {
            const L = toLight3.div(max(d3, float(0.001)));
            const toFrag3 = L.negate();
            const spotCos = dot(toFrag3, shipUniforms.uEyeDir3.normalize());
            const coneWide = smoothstep(
              shipUniforms.uPlayerFlashCos.y,
              shipUniforms.uPlayerFlashCos.x,
              spotCos
            );
            const coneHot = pow(
              smoothstep(shipUniforms.uPlayerFlashCos.x.sub(0.04), float(0.996), spotCos),
              1.5
            );
            const atten = pow(saturate(float(1.0).sub(d3.div(fRange))), 1.25);
            const closeBounce = pow(saturate(float(1.0).sub(d3.div(135.0))), 1.85).mul(0.38);
            const nDotL = saturate(dot(nShade, L));
            const wrapN = mix(float(0.18), float(1.0), nDotL);
            const flashPower = shipUniforms.uPlayerFlashOn.mul(
              atten.mul(coneWide.mul(1.85).add(coneHot.mul(1.15))).add(closeBounce)
            );
            const flashCol = vec3(1.0, 0.96, 0.88).mul(flashPower).mul(wrapN);
            totalLight.addAssign(flashCol);

            If(specWeight.greaterThan(0.015), () => {
              const halfVec = L.add(viewDir).normalize();
              const spec = pow(saturate(dot(nShade, halfVec)), specPow).mul(fresnel).mul(specNorm).mul(nDotL);
              totalSpec.addAssign(vec3(1.0, 0.96, 0.88).mul(specTint).mul(spec).mul(flashPower).mul(0.45));
            });
          });
        });

        // 3. Held Activated Glowstick (origin = player, already LoS-guaranteed)
        If(shipUniforms.uPlayerGlowActive.greaterThan(0.005), () => {
          const glow3 = vec3(
            shipUniforms.uEyeOrigin.x,
            shipUniforms.uEyeOrigin.y.negate(),
            shipUniforms.uEyeZ.sub(9.0)
          );
          const toGlow3 = glow3.sub(positionWorld);
          const dg = length(toGlow3);
          const gRange = shipUniforms.uPlayerGlowRadius;
          If(dg.lessThan(gRange), () => {
            const Lg = toGlow3.div(max(dg, float(0.001)));
            const gAtten = pow(saturate(float(1.0).sub(dg.div(gRange))), 1.35);
            const wrapG = mix(float(0.24), float(1.0), saturate(dot(nShade, Lg)));
            totalLight.addAssign(
              vec3(0.26, 0.96, 0.66)
                .mul(shipUniforms.uPlayerGlowActive)
                .mul(gAtten)
                .mul(wrapG)
                .mul(1.75)
            );
          });
        });

        // 4. Exterior Moonlight (Deck 3 open weather decks & Lifeboat exterior)
        If(shipUniforms.uMoonActive.greaterThan(0.5).and(isExteriorTile), () => {
          const moonDir = vec3(0.45, 0.55, 0.72).normalize();
          const mNdotL = mix(float(0.26), float(1.0), saturate(dot(nShade, moonDir)));
          totalLight.addAssign(vec3(0.32, 0.44, 0.64).mul(mNdotL));
        });

        // 5. Dynamic Occluded Ship Lights (Room overhead fixtures, corridor lights, Brute searchlight, flares, etc.)
        const isVerticalWall = abs(n3.z).lessThan(0.5);
        Loop(MAX_SHIP_LIGHTS, ({ i }) => {
          If(float(i).greaterThanEqual(shipUniforms.uLightCount), () => {
            Break();
          });

          const uLight = float(i).add(0.5).div(float(MAX_SHIP_LIGHTS));
          const r0 = texture(shipUniforms.lightTexNode, vec2(uLight, float(0.5 / 3.0)), float(0));
          const r1 = texture(shipUniforms.lightTexNode, vec2(uLight, float(1.5 / 3.0)), float(0));
          const r2 = texture(shipUniforms.lightTexNode, vec2(uLight, float(2.5 / 3.0)), float(0));

          const lx = r0.x;
          const ly = r0.y;
          const lz = r0.z;
          const lRange = r0.w;

          const toL2 = vec2(testPos.x.sub(lx), testPos.y.sub(ly));
          const dL2 = length(toL2);

          If(dL2.lessThan(lRange), () => {
            const toLight3 = vec3(lx, ly.negate(), lz).sub(positionWorld);
            const d3 = length(toLight3);
            If(d3.lessThan(lRange), () => {
              const Ldir = toLight3.div(max(d3, float(0.001)));
              const facesAway = isVerticalWall.and(dot(n3, Ldir).lessThanEqual(-0.15));
              If(facesAway.not(), () => {
                const lAtten = pow(saturate(float(1.0).sub(d3.div(lRange))), 1.25);

                const cosIn = r2.z;
                const cosOut = r2.w;
                const spot = select(
                  cosOut.greaterThan(-1.5),
                  (() => {
                    const lDir2 = toL2.div(max(dL2, float(0.001)));
                    const c = dot(lDir2, vec2(r2.x, r2.y));
                    return smoothstep(cosOut, cosIn, c);
                  })(),
                  float(1.0)
                );

                const power = r1.w.mul(lAtten).mul(spot).mul(1.95);
                If(power.greaterThan(0.012), () => {
                  const shadowVis = ev.traceLight(lx, ly, testPos.x, testPos.y);
                  If(shadowVis.greaterThan(0.001), () => {
                    const nDotL = saturate(dot(nShade, Ldir));
                    const wrapL = mix(float(0.24), float(1.0), nDotL);
                    const lCol = vec3(r1.x, r1.y, r1.z).mul(power).mul(wrapL).mul(shadowVis);
                    totalLight.addAssign(lCol);

                    If(specWeight.greaterThan(0.015), () => {
                      const halfV = Ldir.add(viewDir).normalize();
                      const specL = pow(saturate(dot(nShade, halfV)), specPow).mul(fresnel).mul(specNorm).mul(nDotL);
                      totalSpec.addAssign(
                        vec3(r1.x, r1.y, r1.z).mul(specTint).mul(specL).mul(power).mul(shadowVis).mul(0.28)
                      );
                    });
                  });
                });
              });
            });
          });
        });

        // 6. Crisp Floor-to-Wall Contact AO (sub-tile neighbor check along floor edges)
        const aoFactor = float(1.0).toVar();
        If(
          shipUniforms.uAoStrength
            .greaterThan(0.01)
            .and(abs(n3.z).greaterThan(0.8))
            .and(positionWorld.z.lessThan(1.5)),
          () => {
            const fTile = fract(testPos.div(ts));
            const checkWall = (dxOff: number, dyOff: number) => {
              const nUv = vec2(
                tileX.add(dxOff).add(0.5).div(shipUniforms.uMapGridSize.x).clamp(0.0001, 0.9999),
                tileY.add(dyOff).add(0.5).div(shipUniforms.uMapGridSize.y).clamp(0.0001, 0.9999)
              );
              const nCode = texture(shipUniforms.occTexNode, nUv, float(0))
                .r.mul(255.0)
                .add(0.5)
                .floor();
              return nCode.equal(1);
            };
            const occ = float(0.0).toVar();
            If(checkWall(-1, 0), () => {
              occ.addAssign(smoothstep(float(0.32), float(0.0), fTile.x));
            });
            If(checkWall(1, 0), () => {
              occ.addAssign(smoothstep(float(0.68), float(1.0), fTile.x));
            });
            If(checkWall(0, -1), () => {
              occ.addAssign(smoothstep(float(0.32), float(0.0), fTile.y));
            });
            If(checkWall(0, 1), () => {
              occ.addAssign(smoothstep(float(0.68), float(1.0), fTile.y));
            });
            aoFactor.assign(float(1.0).sub(saturate(occ).mul(0.38).mul(shipUniforms.uAoStrength)));
          }
        );

        // Height bevel darkening along bottom of bulkheads
        const wallBaseAo = select(
          abs(n3.z).lessThan(0.35),
          mix(float(1.0).sub(shipUniforms.uAoStrength.mul(0.24)), float(1.0), smoothstep(0.0, 14.0, positionWorld.z)),
          float(1.0)
        );
        const combinedAo = aoFactor.mul(wallBaseAo);

        If(mode.equal(4), () => {
          // LIGHT_MASK inspection output
          outCol.assign(saturate(totalLight).mul(los));
        }).Else(() => {
          const litBase = unlit
            ? albedo.mul(max(totalLight, vec3(0.08, 0.08, 0.08)))
            : albedo.mul(totalLight).mul(combinedAo).add(totalSpec);
          outCol.assign(litBase.add(emissiveCol).mul(los));
        });
      });
    });

    return outCol;
  });

  const material = new THREE.MeshBasicNodeMaterial({
    transparent,
    side,
    depthWrite,
    depthTest,
    toneMapped: false,
  });
  if (alphaTest > 0) {
    material.alphaTest = alphaTest;
  }
  if (map) {
    material.opacityNode = texture(map, uv()).a.mul(uOpacity);
  } else if (transparent) {
    material.opacityNode = uOpacity;
  }
  material.colorNode = colorNodeFn();

  return {
    material,
    uTint,
    uEmissive,
    uEmissiveStrength,
    uOpacity,
    uRoughness,
    uMetalness,
    uNormalStrength,
  };
}

// Backward-compatible wrapper so threeObjects/threeCharacters/threeItems/threeEscapes
// all automatically integrate with ShipLightingUniforms when supplied!
export interface ShadedCharacterMaterialOptions {
  color: number;
  map?: THREE.Texture | null;
  roughness?: number;
  metalness?: number;
  emissiveColor?: number;
  emissiveStrength?: number;
  vertexColors?: boolean;
  side?: THREE.Side;
  transparent?: boolean;
  opacity?: number;
  depthWrite?: boolean;
  shipUniforms?: ShipLightingUniforms;
}

export interface ShadedCharacterMaterialBundle {
  material: THREE.MeshBasicNodeMaterial;
  uTint: ColorUniform;
  uEmissive: ColorUniform;
  uEmissiveStrength: FloatUniform;
}

export function createShadedCharacterMaterial(
  opts: ShadedCharacterMaterialOptions
): ShadedCharacterMaterialBundle {
  if (opts.shipUniforms) {
    const bundle = createShipWorldMaterial(opts.shipUniforms, {
      color: opts.color,
      map: opts.map ?? null,
      roughness: opts.roughness ?? 0.48,
      metalness: opts.metalness ?? 0.25,
      emissiveColor: opts.emissiveColor ?? 0x000000,
      emissiveStrength: opts.emissiveStrength ?? 0,
      vertexColors: opts.vertexColors ?? false,
      side: opts.side ?? THREE.FrontSide,
      transparent: opts.transparent ?? false,
      opacity: opts.opacity ?? 1,
      depthWrite: opts.depthWrite ?? true,
    });
    return {
      material: bundle.material,
      uTint: bundle.uTint,
      uEmissive: bundle.uEmissive,
      uEmissiveStrength: bundle.uEmissiveStrength,
    };
  }

  // Standalone shaded viewmodel / fallback material lit cleanly by local emerald hand-held glow
  const uTint = uniform(new THREE.Color(opts.color));
  const uEmissive = uniform(new THREE.Color(opts.emissiveColor ?? 0x000000));
  const uEmissiveStrength = uniform(opts.emissiveStrength ?? 0);
  const roughness = THREE.MathUtils.clamp(opts.roughness ?? 0.5, 0.1, 0.96);
  const metalness = THREE.MathUtils.clamp(opts.metalness ?? 0.25, 0.0, 1.0);

  const shadingFn = Fn(() => {
    const n = normalLocal.normalize();
    // Held glowstick sits at local hand/tube around (0, 1.0, 0.4) — soft directional + emerald fill
    const keyDir = vec3(0.32, 0.65, 0.72).normalize();
    const nDotKey = max(dot(n, keyDir), 0.0);
    const viewDir = vec3(0.0, 0.0, 1.0);
    const halfVec = keyDir.add(viewDir).normalize();
    const specPow = mix(float(10.0), float(46.0), float(1.0 - roughness));
    const specStrength = (1.0 - roughness) * (0.2 + 0.65 * metalness);
    const spec = pow(max(dot(n, halfVec), 0.0), specPow).mul(specStrength);

    const baseCol = opts.map ? texture(opts.map, uv()).rgb : vec3(1.0, 1.0, 1.0);
    const tinted = baseCol.mul(uTint);
    const lit = tinted
      .mul(vec3(0.14, 0.24, 0.2).add(vec3(0.28, 0.72, 0.52).mul(nDotKey)))
      .add(vec3(0.32, 0.85, 0.62).mul(spec))
      .add(uEmissive.mul(uEmissiveStrength));
    return lit;
  });

  const material = new THREE.MeshBasicNodeMaterial({
    side: opts.side ?? THREE.FrontSide,
    transparent: opts.transparent ?? false,
    opacity: opts.opacity ?? 1,
    depthWrite: opts.depthWrite ?? true,
    toneMapped: false,
  });
  material.colorNode = shadingFn();

  return {
    material,
    uTint,
    uEmissive,
    uEmissiveStrength,
  };
}

export interface OceanMaterialBundle {
  material: THREE.MeshBasicNodeMaterial;
  uTime: FloatUniform;
}

export function createOceanMaterial(shipUniforms: ShipLightingUniforms): OceanMaterialBundle {
  const uTime = uniform(0);
  const ev = getEvaluator(shipUniforms);

  const oceanNode = Fn(() => {
    const mode = shipUniforms.uRenderMode;
    const p2 = vec2(positionWorld.x, positionWorld.y.negate());
    const p = positionWorld.xy.mul(0.0085);
    const t = uTime;

    const w1 = sin(p.x.mul(1.8).add(t.mul(0.95)).add(cos(p.y.mul(1.3).sub(t.mul(0.6)))));
    const w2 = cos(p.y.mul(2.4).sub(t.mul(0.8)).add(sin(p.x.mul(1.5).add(t.mul(0.5)))));
    const w3 = sin(p.x.add(p.y).mul(3.1).add(t.mul(1.25)));
    const swell = w1.mul(0.45).add(w2.mul(0.35)).add(w3.mul(0.2));

    const crest = smoothstep(0.45, 0.95, swell);
    const deep = vec3(0.003, 0.007, 0.016);
    const mid = vec3(0.007, 0.015, 0.028);
    const foam = vec3(0.016, 0.034, 0.056);

    const waterBase = mix(deep, mid, swell.mul(0.5).add(0.5));
    const waveCol = mix(waterBase, foam, crest.mul(0.45));

    const outCol = vec3(0, 0, 0).toVar();
    If(mode.equal(1), () => {
      outCol.assign(waveCol.mul(2.1));
    }).Else(() => {
      const dist2 = length(p2.sub(shipUniforms.uEyeOrigin));
      const maxD = select(
        shipUniforms.uMoonActive.greaterThan(0.5),
        max(shipUniforms.uMaxSightDist, float(2550)),
        shipUniforms.uMaxSightDist
      );
      const los = float(0).toVar();
      If(dist2.lessThanEqual(maxD).and(shipUniforms.uHiddenInside.lessThan(0.5)), () => {
        const dda = ev.traceSight(
          shipUniforms.uEyeOrigin.x,
          shipUniforms.uEyeOrigin.y,
          p2.x,
          p2.y
        );
        los.assign(dda.mul(smoothstep(maxD, maxD.mul(0.72), dist2)));
      });

      const seaFade = smoothstep(maxD, maxD.mul(0.28), dist2);
      If(mode.equal(3), () => {
        outCol.assign(vec3(los, los, los));
      }).ElseIf(mode.equal(2), () => {
        outCol.assign(waveCol.mul(los).mul(1.6));
      }).Else(() => {
        const moonBoost = select(shipUniforms.uMoonActive.greaterThan(0.5), float(0.62), float(0.25));
        const ambNear = pow(saturate(float(1.0).sub(dist2.div(360.0))), 1.8).mul(0.45);
        const lit = waveCol.mul(max(moonBoost, ambNear)).mul(los).mul(seaFade);
        outCol.assign(select(mode.equal(4), vec3(moonBoost.mul(0.16).mul(los).mul(seaFade)), lit));
      });
    });

    return outCol;
  });

  const material = new THREE.MeshBasicNodeMaterial({
    toneMapped: false,
    depthWrite: true,
    depthTest: true,
  });
  material.colorNode = oceanNode();
  return { material, uTime };
}

export function createShipSkyDomeMaterial(
  shipUniforms: ShipLightingUniforms
): THREE.MeshBasicNodeMaterial {
  const skyNode = Fn(() => {
    const mode = shipUniforms.uRenderMode;
    const dir = positionLocal.normalize();
    const elev = saturate(dir.z);
    const az = atan(dir.y, dir.x);

    const cloudA = sin(az.mul(4.0).add(shipUniforms.uTime.mul(0.03)).add(dir.z.mul(5.0)));
    const cloudB = cos(az.mul(7.0).sub(shipUniforms.uTime.mul(0.02)).add(dir.z.mul(9.0)));
    const cloud = cloudA.mul(0.5).add(cloudB.mul(0.5)).mul(0.5).add(0.5);

    const horizonCol = vec3(0.024, 0.042, 0.072);
    const zenithCol = vec3(0.007, 0.013, 0.026);
    const baseSky = mix(horizonCol, zenithCol, smoothstep(0.0, 0.58, elev));
    const overcast = mix(baseSky, vec3(0.034, 0.058, 0.095), cloud.mul(0.34).mul(smoothstep(0.02, 0.45, elev)));

    // Cold moon glow behind clouds
    const moonDir = vec3(0.45, 0.55, 0.72).normalize();
    const moonDot = saturate(dot(dir, moonDir));
    const moonHalo = pow(moonDot, 16.0).mul(vec3(0.18, 0.28, 0.42));
    const moonDisc = smoothstep(0.9965, 0.9985, moonDot).mul(vec3(0.45, 0.58, 0.75));
    const skyFinal = overcast.add(moonHalo).add(moonDisc);

    const outCol = vec3(0, 0, 0).toVar();
    If(mode.equal(1), () => {
      outCol.assign(skyFinal.mul(1.8));
    }).ElseIf(
      shipUniforms.uHiddenInside.greaterThan(0.5).or(shipUniforms.uMoonActive.lessThan(0.5)),
      () => {
        outCol.assign(vec3(0, 0, 0));
      }
    ).ElseIf(mode.equal(3), () => {
      outCol.assign(vec3(1.0, 1.0, 1.0));
    }).ElseIf(mode.equal(4), () => {
      outCol.assign(vec3(0.24, 0.3, 0.38));
    }).Else(() => {
      outCol.assign(skyFinal);
    });
    return outCol;
  });

  const material = new THREE.MeshBasicNodeMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
  });
  material.colorNode = skyNode();
  return material;
}

export interface ThinRingBatchMaterialBundle {
  material: THREE.MeshBasicNodeMaterial;
}

export function createThinRingBatchMaterial(): THREE.MeshBasicNodeMaterial {
  const ringOffset = attribute('aRingOffset', 'vec2');
  const ringParams = attribute('aRingParams', 'vec3'); // radius, halfThickness, feather
  const ringColor = attribute('aRingColor', 'vec4');

  const d = ringOffset.length();
  const distFromRing = d.sub(ringParams.x).abs();
  const alpha = smoothstep(
    ringParams.y.add(ringParams.z),
    ringParams.y,
    distFromRing
  ).mul(ringColor.w);

  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  material.colorNode = ringColor.xyz;
  material.opacityNode = alpha;
  return material;
}

export function createWorldSpriteBatchMaterial(
  shipUniforms: ShipLightingUniforms,
  map: THREE.Texture
): THREE.MeshBasicNodeMaterial {
  const spriteColor = attribute('aSpriteColor', 'vec4');
  const ev = getEvaluator(shipUniforms);

  const texSample = texture(map, uv());
  const colorNode = Fn(() => {
    const mode = shipUniforms.uRenderMode;
    const baseRgb = texSample.rgb.mul(spriteColor.rgb);

    // Pure LoS gate (unlit sprites visible within line of sight + keyhole peeks)
    const pos2 = vec2(positionWorld.x, positionWorld.y.negate());
    const toFrag2 = pos2.sub(shipUniforms.uEyeOrigin);
    const dist2 = length(toFrag2);
    const ts = shipUniforms.uMapGridSize.z;
    const tileX = floor(pos2.x.div(ts));
    const tileY = floor(pos2.y.div(ts));
    const gridUv = vec2(
      tileX.add(0.5).div(shipUniforms.uMapGridSize.x).clamp(0.0001, 0.9999),
      tileY.add(0.5).div(shipUniforms.uMapGridSize.y).clamp(0.0001, 0.9999)
    );
    const isExt = texture(shipUniforms.occTexNode, gridUv, float(0)).g.greaterThan(0.5);
    const effMaxSight = select(
      shipUniforms.uMoonActive.greaterThan(0.5).and(isExt),
      max(shipUniforms.uMaxSightDist, float(2550)),
      shipUniforms.uMaxSightDist
    );

    const primaryLos = float(0).toVar();
    If(dist2.lessThanEqual(effMaxSight), () => {
      const ddaVis = ev.traceSight(
        shipUniforms.uEyeOrigin.x,
        shipUniforms.uEyeOrigin.y,
        pos2.x,
        pos2.y
      );
      const gate = float(1.0).toVar();
      If(shipUniforms.uHiddenInside.greaterThan(0.5), () => {
        gate.assign(smoothstep(float(44.0), float(22.0), dist2));
      }).ElseIf(shipUniforms.uVentConeActive.greaterThan(0.5), () => {
        const dirToFrag = toFrag2.div(max(dist2, float(0.001)));
        const cosA = dot(dirToFrag, shipUniforms.uVentConeDir);
        const cone = smoothstep(
          shipUniforms.uVentConeCos.sub(0.06),
          shipUniforms.uVentConeCos.add(0.04),
          cosA
        );
        const closeBox = smoothstep(float(46.0), float(24.0), dist2);
        gate.assign(max(cone, closeBox));
      });
      primaryLos.assign(
        ddaVis.mul(smoothstep(effMaxSight, effMaxSight.mul(0.84), dist2)).mul(gate)
      );
    });

    const peekLos = float(0).toVar();
    If(shipUniforms.uPeekActive.greaterThan(0.5), () => {
      const pVec = pos2.sub(shipUniforms.uPeekOrigin);
      const pDist = length(pVec);
      If(pDist.lessThanEqual(shipUniforms.uPeekRange), () => {
        const pDir = pVec.div(max(pDist, float(0.001)));
        const pCos = dot(pDir, shipUniforms.uPeekDir);
        const pCone = smoothstep(
          shipUniforms.uPeekCos.sub(0.05),
          shipUniforms.uPeekCos.add(0.04),
          pCos
        );
        If(pCone.greaterThan(0.001), () => {
          const pDda = ev.traceSight(
            shipUniforms.uPeekOrigin.x,
            shipUniforms.uPeekOrigin.y,
            pos2.x,
            pos2.y
          );
          const pFade = smoothstep(shipUniforms.uPeekRange, shipUniforms.uPeekRange.mul(0.65), pDist);
          peekLos.assign(pDda.mul(pCone).mul(pFade));
        });
      });
    });

    const los = max(primaryLos, peekLos);
    const outCol = vec3(0, 0, 0).toVar();
    If(mode.equal(1), () => {
      outCol.assign(baseRgb.mul(1.72));
    }).ElseIf(mode.equal(3).or(mode.equal(4)), () => {
      outCol.assign(vec3(0, 0, 0));
    }).Else(() => {
      outCol.assign(baseRgb.mul(1.72).mul(los));
    });
    return outCol;
  });

  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  material.colorNode = colorNode();
  material.opacityNode = texSample.a.mul(spriteColor.a);
  return material;
}

export interface StairPortalMaterialBundle {
  material: THREE.MeshBasicNodeMaterial;
  uAccentColor: ColorUniform;
  uPixelSpan: FloatUniform;
  portalTexNode: TexNode;
}

export function createStairPortalMaterial(initialPortalTex: THREE.Texture): StairPortalMaterialBundle {
  const uAccentColor = uniform(new THREE.Color(0x38bdf8));
  const uPixelSpan = uniform(400);
  const portalTexNode = texture(initialPortalTex);

  const portalNode = Fn(() => {
    const pUv = uv();
    const centered = pUv.sub(0.5);
    const r = length(centered).mul(2.0); // 0 center .. 1 rim
    const sampleCol = texture(portalTexNode, pUv).rgb;

    // Subtle circular edge darkening & crisp neon accent bezel
    const edgeVignette = smoothstep(1.0, 0.72, r);
    const aaWidth = float(2.4).div(max(uPixelSpan, float(64.0)));
    const innerRing = smoothstep(float(0.96).sub(aaWidth), float(0.96), r).mul(
      smoothstep(1.0, float(0.985), r)
    );
    const outerBg = select(r.greaterThan(1.0), vec3(0, 0, 0), sampleCol.mul(mix(float(0.35), float(1.0), edgeVignette)));
    return mix(outerBg, uAccentColor, innerRing);
  });

  const portalAlpha = Fn(() => {
    const r = length(uv().sub(0.5)).mul(2.0);
    const aa = float(2.5).div(max(uPixelSpan, float(64.0)));
    return smoothstep(float(1.0).add(aa), float(1.0).sub(aa), r);
  });

  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  material.colorNode = portalNode();
  material.opacityNode = portalAlpha();

  return {
    material,
    uAccentColor,
    uPixelSpan,
    portalTexNode,
  };
}

export interface VignetteDangerMaterialBundle {
  material: THREE.MeshBasicNodeMaterial;
  uSceneTex: TexNode;
  uDarknessAlpha: FloatUniform;
  uEdgeIntensity: FloatUniform;
  uDangerAlpha: FloatUniform;
  uSteamAlpha: FloatUniform;
  uSpotFlash: FloatUniform;
  uBypass: FloatUniform;
  uTime: FloatUniform;
}

export function createVignetteAndDangerMaterial(
  sceneTex: THREE.Texture
): VignetteDangerMaterialBundle {
  const uSceneTex = texture(sceneTex);
  const uDarknessAlpha = uniform(0.65);
  const uEdgeIntensity = uniform(1.0);
  const uDangerAlpha = uniform(0.0);
  const uSteamAlpha = uniform(0.0);
  const uSpotFlash = uniform(0.0);
  const uBypass = uniform(0.0);
  const uTime = uniform(0);

  const colorNode = Fn(() => {
    const uvCoord = screenUV;
    const sceneSample = texture(uSceneTex, uvCoord).rgb;

    const dist = length(uvCoord.sub(0.5)).mul(1.4142);
    const edge = smoothstep(0.38, 1.05, dist).mul(uEdgeIntensity);

    const vigAlpha = edge.mul(uDarknessAlpha.mul(0.88).add(0.14)).saturate();
    const dangerTint = vec3(0.62, 0.04, 0.06).mul(uDangerAlpha).mul(edge.mul(0.85).add(0.15));

    const steamWave = sin(uvCoord.x.mul(14.0).add(uTime.mul(3.2)))
      .mul(cos(uvCoord.y.mul(11.0).sub(uTime.mul(2.6))))
      .mul(0.5)
      .add(0.5);
    const steamTint = vec3(0.78, 0.86, 0.94).mul(uSteamAlpha).mul(edge.mul(0.7).add(steamWave.mul(0.25)));

    // Only apply red danger / steam haze / spot flash over non-pure-black visible pixels
    const visMask = smoothstep(0.002, 0.015, max(sceneSample.r, max(sceneSample.g, sceneSample.b)));
    const fogged = dangerTint
      .add(steamTint)
      .add(vec3(uSpotFlash, uSpotFlash, uSpotFlash).mul(0.85))
      .mul(visMask);
    const graded = sceneSample.mul(float(1.0).sub(vigAlpha)).add(fogged);

    return select(uBypass.greaterThan(0.5), sceneSample, graded);
  });

  const material = new THREE.MeshBasicNodeMaterial({
    transparent: false,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  material.colorNode = colorNode();

  return {
    material,
    uSceneTex,
    uDarknessAlpha,
    uEdgeIntensity,
    uDangerAlpha,
    uSteamAlpha,
    uSpotFlash,
    uBypass,
    uTime,
  };
}

export interface BloomExtractMaterialBundle {
  material: THREE.MeshBasicNodeMaterial;
  sceneTexNode: TexNode;
  uThreshold: FloatUniform;
}

export function createBloomExtractMaterial(sceneTex: THREE.Texture): BloomExtractMaterialBundle {
  const sceneTexNode = texture(sceneTex);
  const uThreshold = uniform(0.76);

  const extractNode = Fn(() => {
    const col = texture(sceneTexNode, screenUV).rgb;
    const lum = max(col.r, max(col.g, col.b));
    const soft = smoothstep(uThreshold, uThreshold.add(0.42), lum);
    return col.mul(soft);
  });

  const material = new THREE.MeshBasicNodeMaterial({
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  material.colorNode = extractNode();
  return { material, sceneTexNode, uThreshold };
}

export interface BloomBlurMaterialBundle {
  material: THREE.MeshBasicNodeMaterial;
  texNode: TexNode;
  uTexelOffset: Vec2Uniform;
}

export function createBloomBlurMaterial(srcTex: THREE.Texture): BloomBlurMaterialBundle {
  const texNode = texture(srcTex);
  const uTexelOffset = uniform(new THREE.Vector2(1 / 256, 0));

  const blurNode = Fn(() => {
    const uv0 = screenUV;
    const off = uTexelOffset;
    const c0 = texture(texNode, uv0).rgb.mul(0.227027);
    const c1 = texture(texNode, uv0.add(off.mul(1.384615))).rgb.mul(0.316216);
    const c2 = texture(texNode, uv0.sub(off.mul(1.384615))).rgb.mul(0.316216);
    const c3 = texture(texNode, uv0.add(off.mul(3.230769))).rgb.mul(0.07027);
    const c4 = texture(texNode, uv0.sub(off.mul(3.230769))).rgb.mul(0.07027);
    return c0.add(c1).add(c2).add(c3).add(c4);
  });

  const material = new THREE.MeshBasicNodeMaterial({
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  material.colorNode = blurNode();
  return { material, texNode, uTexelOffset };
}

export interface ScreenBlitMaterialBundle {
  material: THREE.MeshBasicNodeMaterial;
  texNode: TexNode;
  bloomTexNode: TexNode;
  uBloomIntensity: FloatUniform;
  uExposure: FloatUniform;
  uToneMappingMode: FloatUniform; // 0=ACES, 1=NEUTRAL, 2=REINHARD
  uColorGradeMode: FloatUniform; // 0=COLD_HORROR, 1=AMBER_RUST, 2=NOIR_CONTRAST, 3=NEUTRAL
  uFilmGrain: FloatUniform;
  uTime: FloatUniform;
  uHdrActive: FloatUniform;
  uPaperWhiteScale: FloatUniform;
  uHdrPeakRatio: FloatUniform;
  uBypassMask: FloatUniform;
}

function buildPostBlitNode(
  texNode: TexNode,
  bloomTexNode: TexNode,
  uBloomIntensity: FloatUniform,
  uExposure: FloatUniform,
  uToneMappingMode: FloatUniform,
  uColorGradeMode: FloatUniform,
  uFilmGrain: FloatUniform,
  uTime: FloatUniform,
  uHdrActive: FloatUniform,
  uPaperWhiteScale: FloatUniform,
  uHdrPeakRatio: FloatUniform,
  uBypassMask: FloatUniform,
  encodeSrgbOut: boolean
) {
  return Fn(() => {
    const uvCoord = screenUV;
    const rawCol = texture(texNode, uvCoord).rgb;
    const rawLum = max(rawCol.r, max(rawCol.g, rawCol.b));
    // Pure #000000 pixels NEVER get bloom or film grain added on top!
    const nonBlackGate = select(
      uBypassMask.greaterThan(0.5),
      float(1.0),
      smoothstep(0.001, 0.008, rawLum)
    );

    const bloomCol = texture(bloomTexNode, uvCoord).rgb.mul(uBloomIntensity).mul(nonBlackGate);
    const hdrCol = rawCol.add(bloomCol).mul(uExposure);

    // Tone mapping
    const tmCol = vec3(0).toVar();
    If(uToneMappingMode.equal(1), () => {
      // Neutral PBR-like shoulder
      tmCol.assign(hdrCol.div(hdrCol.add(0.45)).mul(1.22));
    }).ElseIf(uToneMappingMode.equal(2), () => {
      // Extended Reinhard
      const l = dot(hdrCol, vec3(0.2126, 0.7152, 0.0722));
      const scale = float(1.0).add(l.div(4.0)).div(max(l.add(1.0), float(0.001)));
      tmCol.assign(hdrCol.mul(scale));
    }).Else(() => {
      // ACES Filmic approximation (preserved crisp darks)
      const a = float(2.51);
      const b = float(0.03);
      const c = float(2.43);
      const d = float(0.59);
      const e = float(0.14);
      const num = hdrCol.mul(hdrCol.mul(a).add(b));
      const den = hdrCol.mul(hdrCol.mul(c).add(d)).add(e);
      tmCol.assign(num.div(max(den, vec3(0.001))));
    });

    // Color grading
    const graded = tmCol.toVar();
    If(uColorGradeMode.equal(0), () => {
      // Cold horror: cool shadow lift tint, crisp highlights
      graded.assign(
        vec3(
          tmCol.r.mul(0.95),
          tmCol.g.mul(0.99),
          tmCol.b.mul(1.06)
        )
      );
    }).ElseIf(uColorGradeMode.equal(1), () => {
      // Amber rust
      graded.assign(vec3(tmCol.r.mul(1.07), tmCol.g.mul(0.97), tmCol.b.mul(0.88)));
    }).ElseIf(uColorGradeMode.equal(2), () => {
      // Noir contrast
      const lum = dot(tmCol, vec3(0.2126, 0.7152, 0.0722));
      const mono = mix(vec3(lum, lum, lum), tmCol, 0.35);
      graded.assign(pow(saturate(mono), vec3(1.12)).mul(1.08));
    });

    // Subtle film grain gated strictly > near-black so dark corridors stay smooth
    const grainMask = select(
      uBypassMask.greaterThan(0.5),
      float(0.0),
      smoothstep(0.008, 0.065, rawLum)
    );
    const seed = uvCoord.mul(vec2(1283.4, 731.8)).add(fract(uTime.mul(17.3)).mul(41.7));
    const grainNoise = fract(sin(dot(seed, vec2(12.9898, 78.233))).mul(43758.5453)).sub(0.5);
    const grained = max(
      vec3(0),
      graded.add(grainNoise.mul(uFilmGrain).mul(0.016).mul(grainMask))
    );

    const finalLinear = select(
      uHdrActive.greaterThan(0.5),
      grained.mul(uPaperWhiteScale).min(vec3(uHdrPeakRatio)),
      saturate(grained)
    );

    if (encodeSrgbOut) {
      return pow(saturate(finalLinear), vec3(1.0 / 2.2));
    }
    return finalLinear;
  });
}

export function createScreenBlitMaterial(
  finalTex: THREE.Texture,
  bloomTex: THREE.Texture
): ScreenBlitMaterialBundle {
  const texNode = texture(finalTex);
  const bloomTexNode = texture(bloomTex);
  const uBloomIntensity = uniform(0.72);
  const uExposure = uniform(1.06);
  const uToneMappingMode = uniform(0);
  const uColorGradeMode = uniform(0);
  const uFilmGrain = uniform(0.24);
  const uTime = uniform(0);
  const uHdrActive = uniform(0);
  const uPaperWhiteScale = uniform(1.0);
  const uHdrPeakRatio = uniform(1.0);
  const uBypassMask = uniform(0);

  const material = new THREE.MeshBasicNodeMaterial({
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  material.colorNode = buildPostBlitNode(
    texNode,
    bloomTexNode,
    uBloomIntensity,
    uExposure,
    uToneMappingMode,
    uColorGradeMode,
    uFilmGrain,
    uTime,
    uHdrActive,
    uPaperWhiteScale,
    uHdrPeakRatio,
    uBypassMask,
    false
  )();

  return {
    material,
    texNode,
    bloomTexNode,
    uBloomIntensity,
    uExposure,
    uToneMappingMode,
    uColorGradeMode,
    uFilmGrain,
    uTime,
    uHdrActive,
    uPaperWhiteScale,
    uHdrPeakRatio,
    uBypassMask,
  };
}

export function createSrgbReadbackBlitMaterial(
  finalTex: THREE.Texture,
  bloomTex: THREE.Texture
): ScreenBlitMaterialBundle {
  const texNode = texture(finalTex);
  const bloomTexNode = texture(bloomTex);
  const uBloomIntensity = uniform(0.72);
  const uExposure = uniform(1.06);
  const uToneMappingMode = uniform(0);
  const uColorGradeMode = uniform(0);
  const uFilmGrain = uniform(0.24);
  const uTime = uniform(0);
  const uHdrActive = uniform(0);
  const uPaperWhiteScale = uniform(1.0);
  const uHdrPeakRatio = uniform(1.0);
  const uBypassMask = uniform(0);

  const material = new THREE.MeshBasicNodeMaterial({
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  material.colorNode = buildPostBlitNode(
    texNode,
    bloomTexNode,
    uBloomIntensity,
    uExposure,
    uToneMappingMode,
    uColorGradeMode,
    uFilmGrain,
    uTime,
    uHdrActive,
    uPaperWhiteScale,
    uHdrPeakRatio,
    uBypassMask,
    true
  )();

  return {
    material,
    texNode,
    bloomTexNode,
    uBloomIntensity,
    uExposure,
    uToneMappingMode,
    uColorGradeMode,
    uFilmGrain,
    uTime,
    uHdrActive,
    uPaperWhiteScale,
    uHdrPeakRatio,
    uBypassMask,
  };
}
