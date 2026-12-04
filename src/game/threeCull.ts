export interface ViewCull2D {
  camX: number;
  camY: number;
  halfW: number;
  halfH: number;
  fpConeActive: boolean;
  fpMaxDist: number;
  fpCloseRadius: number;
  fpFwdX: number;
  fpFwdY: number;
  fpCosThresh: number;
}

export function createTopDownCull2D(
  camX: number,
  camY: number,
  halfW: number,
  halfH: number
): ViewCull2D {
  return {
    camX,
    camY,
    halfW,
    halfH,
    fpConeActive: false,
    fpMaxDist: Math.hypot(halfW, halfH),
    fpCloseRadius: 0,
    fpFwdX: 1,
    fpFwdY: 0,
    fpCosThresh: -1,
  };
}

export function createFirstPersonCull2D(
  camX: number,
  camY: number,
  playerAngleRad: number,
  fovDeg: number,
  aspect: number,
  moonActive: boolean
): ViewCull2D {
  const maxDist = moonActive ? 2550 : 1560;
  const vHalfRad = (Math.max(30, Math.min(110, fovDeg)) * 0.5 * Math.PI) / 180;
  const hHalfRad = Math.atan(Math.tan(vHalfRad) * Math.max(0.5, aspect));
  // Generous angular margin so screen corners, pitch-down frustum, and quick turns never pop
  const coneHalfRad = Math.min(Math.PI * 0.85, hHalfRad + 0.44);
  return {
    camX,
    camY,
    halfW: maxDist,
    halfH: maxDist,
    fpConeActive: true,
    fpMaxDist: maxDist,
    fpCloseRadius: 230,
    fpFwdX: Math.cos(playerAngleRad),
    fpFwdY: Math.sin(playerAngleRad),
    fpCosThresh: Math.cos(coneHalfRad),
  };
}

export function isSphereInViewCull2D(
  wx: number,
  wy: number,
  radius: number,
  cull: ViewCull2D
): boolean {
  const dx = wx - cull.camX;
  const dy = wy - cull.camY;
  if (!cull.fpConeActive) {
    return (
      Math.abs(dx) <= cull.halfW + radius &&
      Math.abs(dy) <= cull.halfH + radius
    );
  }
  const distSq = dx * dx + dy * dy;
  const maxR = cull.fpMaxDist + radius;
  if (distSq > maxR * maxR) return false;
  const closeR = cull.fpCloseRadius + radius;
  if (distSq <= closeR * closeR) return true;

  // Test cone with angular inflation proportional to object radius at distance `d`
  const dist = Math.sqrt(distSq);
  const proj = dx * cull.fpFwdX + dy * cull.fpFwdY;
  if (cull.fpCosThresh >= 0) {
    return proj >= dist * cull.fpCosThresh - radius;
  }
  return proj >= dist * cull.fpCosThresh - radius;
}
