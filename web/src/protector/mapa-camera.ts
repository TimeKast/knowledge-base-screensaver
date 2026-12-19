/**
 * Pure camera-path math of the Protector's Mapa scene: the camera floats INSIDE the cloud of dots on a
 * closed, slow Lissajous orbit, while the look-at target glides between the centroids of the biggest
 * communities. No three.js here, so it is trivially testable.
 */

export type Vec3 = { x: number; y: number; z: number };

export type CloudBounds = { center: Vec3; radius: number };

/** Fraction of each leg spent resting on a centroid before gliding to the next one. */
export const DWELL_SHARE = 0.4;
/** Orbit radius as a share of the cloud radius (the camera stays well inside the cloud). */
export const ORBIT_SHARE = 0.45;
/** Vertical drift amplitude as a share of the cloud radius. */
export const DRIFT_SHARE = 0.16;

/** Centroid + robust radius (the share-th percentile of distances) so a few outliers don't blow up the orbit. */
export function cloudBounds(points: readonly Vec3[], share = 0.92): CloudBounds | null {
  if (points.length === 0) return null;
  const center = { x: 0, y: 0, z: 0 };
  for (const p of points) {
    center.x += p.x;
    center.y += p.y;
    center.z += p.z;
  }
  center.x /= points.length;
  center.y /= points.length;
  center.z /= points.length;
  const distances = points.map((p) => Math.hypot(p.x - center.x, p.y - center.y, p.z - center.z)).sort((a, b) => a - b);
  const index = Math.min(distances.length - 1, Math.floor(distances.length * share));
  return { center, radius: Math.max(distances[index], 1) };
}

/** Centroids of the `count` most populated communities (largest first). */
export function topCommunityCentroids(items: readonly (Vec3 & { community: number })[], count: number): Vec3[] {
  const sums = new Map<number, Vec3 & { n: number }>();
  for (const item of items) {
    const sum = sums.get(item.community) || { x: 0, y: 0, z: 0, n: 0 };
    sum.x += item.x;
    sum.y += item.y;
    sum.z += item.z;
    sum.n += 1;
    sums.set(item.community, sum);
  }
  return [...sums.values()]
    .sort((a, b) => b.n - a.n)
    .slice(0, count)
    .map((sum) => ({ x: sum.x / sum.n, y: sum.y / sum.n, z: sum.z / sum.n }));
}

/** Ease-in-out with zero velocity and zero acceleration at both ends (smootherstep). */
export function ease(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return c * c * c * (c * (c * 6 - 15) + 10);
}

function mix(a: Vec3, b: Vec3, t: number): Vec3 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
}

/**
 * Look-at target at time `timeS`: rests on each centroid for DWELL_SHARE of its leg, then glides to the
 * next one (cyclic). `loopS` is the duration of the whole cycle, so each leg lasts loopS / centroids.length.
 */
export function targetAt(timeS: number, centroids: readonly Vec3[], loopS: number, fallback: Vec3): Vec3 {
  if (centroids.length === 0) return fallback;
  if (centroids.length === 1) return centroids[0];
  const leg = loopS / centroids.length;
  const position = ((timeS % loopS) + loopS) % loopS / leg;
  const index = Math.floor(position) % centroids.length;
  const local = position - Math.floor(position);
  const glide = local <= DWELL_SHARE ? 0 : (local - DWELL_SHARE) / (1 - DWELL_SHARE);
  return mix(centroids[index], centroids[(index + 1) % centroids.length], ease(glide));
}

/** Camera position at `timeS`: closed Lissajous-style orbit around the cloud center with gentle vertical drift. */
export function positionAt(timeS: number, bounds: CloudBounds, loopS: number): Vec3 {
  const phase = (2 * Math.PI * timeS) / loopS;
  const r = bounds.radius * ORBIT_SHARE;
  const breathing = 1 + 0.18 * Math.sin(2 * phase + 0.7);
  return {
    x: bounds.center.x + Math.cos(phase) * r * breathing,
    y: bounds.center.y + Math.sin(2 * phase + 1.1) * bounds.radius * DRIFT_SHARE,
    z: bounds.center.z + Math.sin(phase) * r * 0.9 * breathing,
  };
}

/** Move `from` toward `to` by at most `maxSpeed * dtS`: a hard ceiling on camera speed (units/s). */
export function clampStep(from: Vec3, to: Vec3, dtS: number, maxSpeed: number): Vec3 {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const distance = Math.hypot(dx, dy, dz);
  const limit = maxSpeed * dtS;
  if (distance <= limit || distance === 0) return to;
  const k = limit / distance;
  return { x: from.x + dx * k, y: from.y + dy * k, z: from.z + dz * k };
}
