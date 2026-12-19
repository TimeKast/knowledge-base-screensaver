/**
 * Pure geometry for a luminous knowledge landscape. Communities form circular groves;
 * a reserved annulus provides low corridors for a closed, three-dimensional camera flight.
 * Only opaque ids and numeric metadata are consumed. No three.js or private copy.
 */
import { HEALTH_COLORS, TYPE_COLORS, communityColor } from "../mapa/palette";
import type { MapaGraph } from "../mapa/types";
import { CAMERA_LOOP_S, MAX_CAMERA_SPEED } from "./tempo";

export const CITY = {
  pitch: 3.8,
  footprint: 1.5,
  minHeight: 5,
  maxHeight: 52,
  archivedMaxHeight: 5,
  agentWidth: 0.85,
  agentMinHeight: 12,
  agentMaxHeight: 30,
  cameraClearance: 7,
  maxPackets: 150,
  /** Links drawn per spotlighted note; the busiest notes would otherwise become a solid fan. */
  maxFocusLinks: 28,
  /** Strongest district-to-district connections drawn as permanent bridges. */
  maxBridges: 28,
} as const;
export const FLEET_ID = -1;
export type Pt = { x: number; z: number };
export type Point3 = Pt & { y: number };
export type CityTower = Pt & {
  id: string; w: number; h: number; color: string; community: number;
  archived: boolean; recency: number; phase: number;
};
export type CityBeacon = Pt & {
  id: string; w: number; h: number; health: string; color: string; phase: number;
};
export type CityMarker = Pt & { id: string; color: string; phase: number };
export type CityDistrict = Pt & { id: number; size: number; count: number; color: string };
/** A real graph edge; its control point sits above both spire tips. */
export type CityPacket = {
  source: string; target: string; start: Point3; end: Point3;
  lift: number; color: string; endColor: string; phase: number;
};
/** A note with enough links to be spotlighted; neighbors are the tips of its linked spires. */
export type CityFocus = Point3 & { color: string; links: number; neighbors: (Point3 & { color: string })[] };
/** Aggregated cross-district links between two district centers; weight is 0..1 of the strongest. */
export type CityBridge = {
  start: Point3; end: Point3; lift: number; color: string; endColor: string; weight: number; phase: number;
};
type CityFlight = {
  controls: Point3[];
  /** Integrated curvature-weighted travel time and its derivative at uniform spline parameters. */
  times: number[]; costs: number[]; duration: number; period: number;
  skyline: number; revealHeight: number; centroid: Point3;
};
export type CityLayout = {
  districts: CityDistrict[]; towers: CityTower[]; beacons: CityBeacon[]; markers: CityMarker[];
  route: Pt[]; routeRadius: number; packets: CityPacket[]; focuses: CityFocus[]; bridges: CityBridge[];
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  flight: CityFlight;
};

export function hashId(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  return h >>> 0;
}
const unit = (id: string) => hashId(id) / 0x100000000;
const cmp = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const finite = (n: number) => Number.isFinite(n) ? Math.max(0, n) : 0;
const TAU = Math.PI * 2;

/** Hexagonal packing; jitter is limited to preserve clearance between every pair. */
function cellsFor(count: number): Pt[] {
  const span = Math.ceil(Math.sqrt(count));
  const cells: Pt[] = [];
  for (let row = -span; row <= span; row++) {
    for (let col = -span; col <= span; col++) {
      cells.push({ x: (col + (Math.abs(row) % 2) / 2) * CITY.pitch, z: row * CITY.pitch * Math.sqrt(3) / 2 });
    }
  }
  return cells.sort((a, b) => a.x * a.x + a.z * a.z - b.x * b.x - b.z * b.z || a.x - b.x || a.z - b.z).slice(0, count);
}

export function buildCityLayout(graph: MapaGraph): CityLayout {
  // Sorting also makes the layout independent of API node/link ordering.
  const nodes = [...graph.nodes].sort((a, b) => cmp(a.id, b.id));
  const notes = nodes.filter((n) => n.kind === "note");
  const agents = nodes.filter((n) => n.kind === "agent");
  const groups = new Map<number, typeof nodes>();
  for (const n of notes) {
    const list = groups.get(n.community) ?? [];
    list.push(n);
    groups.set(n.community, list);
  }
  const pending = [...groups.entries()].map(([id, members]) => ({ id, members, fleet: false }));
  if (agents.length) pending.push({ id: FLEET_ID, members: agents, fleet: true });
  const groves = pending.map((g) => {
    const cells = cellsFor(g.members.length);
    return { ...g, cells, radius: Math.max(3, ...cells.map((p) => Math.hypot(p.x, p.z) + 1.8)) };
  }).sort((a, b) => b.radius - a.radius || a.id - b.id);
  const routeRadius = Math.max(38, (groves[0]?.radius ?? 18) + CITY.cameraClearance + 4);
  const placed: (Pt & { radius: number })[] = [];
  const districts: CityDistrict[] = [];
  const towers: CityTower[] = [];
  const beacons: CityBeacon[] = [];
  const maxDegree = Math.max(1, ...notes.map((n) => Math.log1p(finite(n.degree))));

  for (const [index, grove] of groves.entries()) {
    let center: Pt = { x: 0, z: 0 };
    if (index > 0) {
      // Populate both sides of the flight corridor. Outside placement always terminates:
      // beyond the sum of grove diameters there can be no occupied candidate circle.
      const angle = index * 2.399963229728653;
      let found = false;
      if (index % 3 === 0) {
        for (let r = routeRadius - grove.radius - CITY.cameraClearance; r >= 0 && !found; r -= 4) {
          for (let k = 0; k < 64 && !found; k++) {
            const a = angle + TAU * k / 64;
            const p = { x: Math.cos(a) * r, z: Math.sin(a) * r };
            if (placed.every((q) => Math.hypot(p.x - q.x, p.z - q.z) >= grove.radius + q.radius + 3)) { center = p; found = true; }
          }
        }
      }
      for (let ring = 0; !found; ring++) {
        const r = routeRadius + grove.radius + CITY.cameraClearance + ring * 4;
        for (let k = 0; k < 96 && !found; k++) {
          const a = angle + TAU * k / 96;
          const p = { x: Math.cos(a) * r, z: Math.sin(a) * r };
          if (placed.every((q) => Math.hypot(p.x - q.x, p.z - q.z) >= grove.radius + q.radius + 3)) { center = p; found = true; }
        }
      }
    }
    placed.push({ ...center, radius: grove.radius });
    const color = grove.fleet ? HEALTH_COLORS.ok : communityColor(grove.id);
    districts.push({ ...center, id: grove.id, size: grove.radius * 2, count: grove.members.length, color });
    const turn = unit(`district:${grove.id}`) * TAU;
    const members = [...grove.members].sort((a, b) => finite(b.degree) - finite(a.degree) || cmp(a.id, b.id));
    members.forEach((n, i) => {
      const cell = grove.cells[i];
      const px = cell.x + (unit(`${n.id}:x`) - 0.5) * 0.45;
      const pz = cell.z + (unit(`${n.id}:z`) - 0.5) * 0.45;
      const x = center.x + px * Math.cos(turn) - pz * Math.sin(turn);
      const z = center.z + px * Math.sin(turn) + pz * Math.cos(turn);
      const phase = unit(n.id);
      if (grove.fleet) {
        const health = n.health ?? "unknown";
        beacons.push({ id: n.id, x, z, w: CITY.agentWidth, h: CITY.agentMinHeight + (CITY.agentMaxHeight - CITY.agentMinHeight) * phase,
          health, color: HEALTH_COLORS[health as keyof typeof HEALTH_COLORS] ?? HEALTH_COLORS.unknown, phase });
      } else {
        const h = CITY.minHeight + (CITY.maxHeight - CITY.minHeight) * Math.pow(Math.log1p(finite(n.degree)) / maxDegree, 1.2);
        towers.push({ id: n.id, x, z, w: CITY.footprint * (0.72 + 0.28 * phase), h: n.archived ? Math.min(CITY.archivedMaxHeight, h * 0.3) : h,
          color, community: n.community, archived: n.archived, recency: Math.min(1, finite(n.recency)), phase });
      }
    });
  }
  const markers = nodes.filter((n) => n.kind === "event").map((n) => {
    const phase = unit(n.id);
    const r = routeRadius + (unit(`${n.id}:r`) - 0.5) * 9;
    return { id: n.id, x: r * Math.cos(phase * TAU), z: r * Math.sin(phase * TAU), color: TYPE_COLORS[n.type] ?? TYPE_COLORS.bitacora, phase };
  });
  const byId = new Map([...towers, ...beacons].map((n) => [n.id, n]));
  const community = new Map(nodes.map((n) => [n.id, n.kind === "agent" ? FLEET_ID : n.community]));
  const uniqueEdges = new Map<string, { source: string; target: string; key: string }>();
  for (const l of graph.links) {
    if (l.source === l.target || !byId.has(l.source) || !byId.has(l.target)) continue;
    const [source, target] = [l.source, l.target].sort(cmp);
    const key = JSON.stringify([source, target]);
    uniqueEdges.set(key, { source, target, key });
  }
  const edges = [...uniqueEdges.values()].sort((a, b) => hashId(a.key) - hashId(b.key) || cmp(a.key, b.key));
  const cross = edges.filter((e) => community.get(e.source) !== community.get(e.target));
  const local = edges.filter((e) => community.get(e.source) === community.get(e.target));
  // Interleave local and cross-community edges so distant links cannot hide the local neural texture.
  const chosen = [];
  for (let i = 0; chosen.length < CITY.maxPackets && (i < cross.length || i < local.length); i++) {
    if (cross[i]) chosen.push(cross[i]);
    if (local[i] && chosen.length < CITY.maxPackets) chosen.push(local[i]);
  }
  const packets = chosen.map((edge): CityPacket => {
    const a = byId.get(edge.source)!;
    const b = byId.get(edge.target)!;
    return { source: a.id, target: b.id, start: { x: a.x, y: a.h + 0.6, z: a.z }, end: { x: b.x, y: b.h + 0.6, z: b.z },
      lift: 7 + Math.hypot(a.x - b.x, a.z - b.z) * 0.22, color: a.color, endColor: b.color, phase: unit(edge.key) };
  });
  const tip = (n: CityTower | CityBeacon): Point3 => ({ x: n.x, y: n.h + 0.6, z: n.z });
  const neighbors = new Map<string, (CityTower | CityBeacon)[]>();
  for (const edge of edges) {
    const a = byId.get(edge.source)!, b = byId.get(edge.target)!;
    for (const [from, to] of [[a, b], [b, a]]) {
      const list = neighbors.get(from.id);
      if (list) list.push(to);
      else neighbors.set(from.id, [to]);
    }
  }
  // Tallest neighbors first: they are the most connected notes and the easiest tips to follow.
  const focuses = towers.filter((t) => !t.archived && (neighbors.get(t.id)?.length ?? 0) >= 3).map((t): CityFocus => {
    const linked = [...neighbors.get(t.id)!].sort((a, b) => b.h - a.h || cmp(a.id, b.id));
    return { ...tip(t), color: t.color, links: linked.length,
      neighbors: linked.slice(0, CITY.maxFocusLinks).map((n) => ({ ...tip(n), color: n.color })) };
  });
  const districtById = new Map(districts.map((d) => [d.id, d]));
  const pairs = new Map<string, { a: number; b: number; count: number }>();
  for (const edge of cross) {
    const [a, b] = [community.get(edge.source)!, community.get(edge.target)!].sort((x, y) => x - y);
    const key = `${a}:${b}`;
    const pair = pairs.get(key) ?? { a, b, count: 0 };
    pair.count += 1;
    pairs.set(key, pair);
  }
  const strongest = [...pairs.values()].filter((p) => p.count >= 2 && districtById.has(p.a) && districtById.has(p.b))
    .sort((p, q) => q.count - p.count || p.a - q.a || p.b - q.b).slice(0, CITY.maxBridges);
  const bridges = strongest.map((pair): CityBridge => {
    const a = districtById.get(pair.a)!, b = districtById.get(pair.b)!;
    return { start: { x: a.x, y: 1.5, z: a.z }, end: { x: b.x, y: 1.5, z: b.z },
      lift: 10 + Math.hypot(a.x - b.x, a.z - b.z) * 0.3, color: a.color, endColor: b.color,
      weight: pair.count / strongest[0].count, phase: unit(`bridge:${pair.a}:${pair.b}`) };
  });
  const route = Array.from({ length: 256 }, (_, i) => ({ x: routeRadius * Math.cos(TAU * i / 256), z: routeRadius * Math.sin(TAU * i / 256) }));
  const all = [...towers, ...beacons];
  const bounds = { minX: -routeRadius, maxX: routeRadius, minZ: -routeRadius, maxZ: routeRadius };
  for (const t of all) {
    bounds.minX = Math.min(bounds.minX, t.x - t.w); bounds.maxX = Math.max(bounds.maxX, t.x + t.w);
    bounds.minZ = Math.min(bounds.minZ, t.z - t.w); bounds.maxZ = Math.max(bounds.maxZ, t.z + t.w);
  }
  const flight = buildFlight(routeRadius, all, districts, bounds);
  return { districts, towers, beacons, markers, route, routeRadius, packets, focuses, bridges, bounds, flight };
}

const FLIGHT_CONTROLS = 96;
const FLIGHT_SAMPLES = 2048;
const LOW_ALTITUDE = 8;
const FLIGHT_SPEED_LIMIT = MAX_CAMERA_SPEED * 0.14;
const REVEAL_START = 0.42, REVEAL_END = 0.70;
const wrap = (u: number) => ((u % 1) + 1) % 1;
const smooth = (u: number) => { const t = Math.max(0, Math.min(1, u)); return t * t * t * (10 + t * (-15 + 6 * t)); };
const bump = (u: number, start: number, end: number) => {
  const t = (u - start) / (end - start);
  return t <= 0 || t >= 1 ? 0 : Math.sin(Math.PI * t) ** 4;
};
const distance3 = (a: Point3, b: Point3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Periodic uniform cubic B-spline: C2 at every knot, with no Catmull-Rom overshoot. */
function flightSpline(controls: Point3[], u: number) {
  const v = wrap(u) * controls.length;
  const i = Math.floor(v), t = v - i, s = 1 - t;
  const weights = [s ** 3 / 6, (3 * t ** 3 - 6 * t * t + 4) / 6, (-3 * t ** 3 + 3 * t * t + 3 * t + 1) / 6, t ** 3 / 6];
  const first = [-s * s / 2, 1.5 * t * t - 2 * t, -1.5 * t * t + t + 0.5, t * t / 2];
  const second = [s, 3 * t - 2, 1 - 3 * t, t];
  const position = { x: 0, y: 0, z: 0 }, velocity = { ...position }, acceleration = { ...position };
  for (let k = 0; k < 4; k++) {
    const p = controls[(i + k + controls.length - 1) % controls.length];
    for (const axis of ["x", "y", "z"] as const) {
      position[axis] += p[axis] * weights[k];
      velocity[axis] += p[axis] * first[k] * controls.length;
      acceleration[axis] += p[axis] * second[k] * controls.length ** 2;
    }
  }
  const speed = Math.hypot(velocity.x, velocity.y, velocity.z);
  const cross = Math.hypot(velocity.y * acceleration.z - velocity.z * acceleration.y,
    velocity.z * acceleration.x - velocity.x * acceleration.z, velocity.x * acceleration.y - velocity.y * acceleration.x);
  const curvature = cross / Math.max(speed ** 3, 1e-9);
  const turn = (velocity.z * acceleration.x - velocity.x * acceleration.z) / Math.max(Math.hypot(velocity.x, velocity.z) ** 3, 1e-9);
  return { position, speed, curvature, turn };
}

function buildFlight(radius: number, spires: (CityTower | CityBeacon)[], districts: CityDistrict[], bounds: CityLayout["bounds"]): CityFlight {
  const skyline = Math.max(CITY.agentMaxHeight, ...spires.map((t) => t.h + 0.12));
  const extent = Math.max(radius, ...spires.map((t) => Math.hypot(t.x, t.z) + t.w));
  // Gain the wide view vertically, keeping the camera over the city's footprint.
  const revealHeight = skyline + Math.max(40, extent * 1.1);
  const centroid = spires.reduce((p, s) => ({ x: p.x + s.x / spires.length, y: p.y + s.h * 0.45 / spires.length, z: p.z + s.z / spires.length }), { x: 0, y: 0, z: 0 });
  if (!spires.length) centroid.y = LOW_ALTITUDE;
  // Point the climbing leg into the widest gap between the surrounding districts.
  const angles = districts.filter((d) => Math.hypot(d.x, d.z) > radius).map((d) => wrap(Math.atan2(d.z, d.x) / TAU) * TAU).sort((a, b) => a - b);
  let heading = 0, widest = 0;
  for (let i = 0; i < angles.length; i++) {
    const gap = (angles[(i + 1) % angles.length] + (i === angles.length - 1 ? TAU : 0)) - angles[i];
    if (gap > widest) { widest = gap; heading = angles[i] + gap / 2 - TAU * (REVEAL_START + REVEAL_END) / 2; }
  }
  // Use only the slalom width the existing district gaps can accommodate.
  let weave = 3;
  for (let attempt = 0; attempt < 6; attempt++) {
    const safe = Array.from({ length: 512 }, (_, i) => heading + TAU * i / 512).every((angle) => {
      const r = radius + weave * Math.sin(3 * angle);
      const p = { x: r * Math.cos(angle), z: r * Math.sin(angle) };
      return spires.every((spire) => spireClearance(spire, p) >= CITY.cameraClearance + 0.4);
    });
    if (safe) break;
    weave = attempt === 5 ? 0 : weave / 2;
  }
  const controls = Array.from({ length: FLIGHT_CONTROLS }, (_, i): Point3 => {
    const u = i / FLIGHT_CONTROLS, angle = heading + TAU * u;
    const rise = smooth((u - 0.28) / 0.15) * (1 - smooth((u - 0.78) / 0.14));
    // A reveal at the city's edge followed by an elevated S crossing over the central grove.
    // Both radial excursions finish before the descent into the reserved low corridor.
    const r = radius + weave * Math.sin(3 * angle) + extent * 0.25 * bump(u, REVEAL_START, REVEAL_END)
      - radius * 0.65 * bump(u, 0.68, 0.84);
    // The spline is a convex combination of its controls, so these limits hold between samples too.
    const margin = CITY.cameraClearance / 2;
    return { x: Math.max(bounds.minX - margin, Math.min(bounds.maxX + margin, r * Math.cos(angle))),
      z: Math.max(bounds.minZ - margin, Math.min(bounds.maxZ + margin, r * Math.sin(angle))),
      y: LOW_ALTITUDE + 2 * (1 + Math.sin(2 * angle)) + (revealHeight - LOW_ALTITUDE) * rise };
  });
  // Certify each span with a Lipschitz clearance bound: adjacent samples are at most 0.2
  // units of arc length apart. Lift all four supporting controls above any nearby spire;
  // nonnegative B-spline weights guarantee this correction cannot lower another span.
  for (let i = 0; i < controls.length; i++) {
    const indices = [i - 1, i, i + 1, i + 2].map((k) => (k + controls.length) % controls.length);
    const speedBound = Math.max(...indices.slice(1).map((k, j) => distance3(controls[k], controls[indices[j]])));
    const steps = Math.max(8, Math.ceil(speedBound / 0.2));
    let safeHeight = 0;
    for (let j = 0; j <= steps; j++) {
      const p = flightSpline(controls, (i + j / steps) / controls.length).position;
      for (const spire of spires) {
        if (spireClearance(spire, p) >= CITY.cameraClearance + 0.12) continue;
        safeHeight = Math.max(safeHeight, spire.h + 0.12 + CITY.cameraClearance + 1);
      }
    }
    for (const k of indices) controls[k].y = Math.max(controls[k].y, safeHeight);
  }
  const samples = Array.from({ length: FLIGHT_SAMPLES }, (_, i) => flightSpline(controls, i / FLIGHT_SAMPLES));
  const costs = samples.map((sample, i) => {
    // Smooth curvature across neighboring spans so deceleration anticipates each bend.
    let curvature = 0, weight = 0;
    for (let k = -64; k <= 64; k++) {
      const w = Math.exp(-0.5 * (k / 24) ** 2);
      curvature += samples[(i + k + FLIGHT_SAMPLES) % FLIGHT_SAMPLES].curvature * w;
      weight += w;
    }
    // Ease down before tight bends in pitch or heading; no stops or linear speed jumps.
    const lowPace = 1 + 0.8 * (1 - smooth((sample.position.y - LOW_ALTITUDE) / (revealHeight - LOW_ALTITUDE)));
    return sample.speed * Math.sqrt(1 + (curvature / weight * 32) ** 2) * lowPace;
  });
  costs.push(costs[0]);
  const times = [0];
  for (let i = 1; i <= FLIGHT_SAMPLES; i++) times.push(times[i - 1] + (costs[i - 1] + costs[i]) / (2 * FLIGHT_SAMPLES));
  const duration = times[FLIGHT_SAMPLES];
  return { controls, times, costs, duration, period: Math.max(CAMERA_LOOP_S * 2, duration / FLIGHT_SPEED_LIMIT), skyline, revealHeight, centroid };
}

/** Invert the travel clock with monotone cubic Hermite interpolation (continuous speed). */
function flightParameter(flight: CityFlight, time: number): number {
  const clock = wrap(time / flight.period) * flight.duration;
  let lo = 0, hi = FLIGHT_SAMPLES;
  while (hi - lo > 1) { const mid = (lo + hi) >>> 1; if (flight.times[mid] <= clock) lo = mid; else hi = mid; }
  const span = flight.times[hi] - flight.times[lo], t = (clock - flight.times[lo]) / span;
  const m0 = span / flight.costs[lo], m1 = span / flight.costs[hi];
  return lo / FLIGHT_SAMPLES + (-2 * t ** 3 + 3 * t * t) / FLIGHT_SAMPLES
    + (t ** 3 - 2 * t * t + t) * m0 + (t ** 3 - t * t) * m1;
}

/** Position stays on the certified rail; gaze and curvature-based bank share its closed clock. */
export function cityCameraAt(layout: Pick<CityLayout, "flight">, time: number): { position: Point3; target: Point3; bank: number; period: number } {
  const flight = layout.flight;
  const u = flightParameter(flight, time);
  const sample = flightSpline(flight.controls, u);
  const target = flightSpline(flight.controls, flightParameter(flight, time + flight.period * 0.022)).position;
  const high = smooth((sample.position.y - LOW_ALTITUDE - 10) / (flight.skyline - LOW_ALTITUDE));
  const focus = { x: flight.centroid.x * (1 - high), z: flight.centroid.z * (1 - high),
    y: flight.centroid.y * (1 - high) + flight.skyline * 0.12 * high };
  // Blend horizontal directions at equal distance: a short look-ahead must not lose to a distant
  // centroid in the corridors. Aloft, keep looking into the skyline throughout the leg.
  const aheadDistance = distance3(sample.position, target);
  const cityDistance = distance3(sample.position, focus);
  const cityWeight = 0.68 + high * 0.30;
  for (const axis of ["x", "z"] as const) {
    const ahead = sample.position[axis] + (target[axis] - sample.position[axis]) * cityDistance / Math.max(aheadDistance, 1e-6);
    target[axis] = ahead * (1 - cityWeight) + focus[axis] * cityWeight;
  }
  target.y = target.y * (1 - cityWeight) + focus.y * cityWeight;
  const bank = Math.max(-0.14, Math.min(0.14, sample.turn * 3.5));
  return { position: sample.position, target, bank, period: flight.period };
}

/** The same parabola used by the GPU, available to test real graph endpoints. */
export function cityArcAt(packet: Pick<CityPacket, "start" | "end" | "lift">, t: number): Point3 {
  return { x: packet.start.x + (packet.end.x - packet.start.x) * t,
    z: packet.start.z + (packet.end.z - packet.start.z) * t,
    y: packet.start.y + (packet.end.y - packet.start.y) * t + 4 * packet.lift * t * (1 - t) };
}

function spireClearance(t: CityTower | CityBeacon, p: Pt & { y?: number }): number {
  const dx = Math.abs(p.x - t.x) - t.w / 2;
  const dz = Math.abs(p.z - t.z) - t.w / 2;
  const dy = p.y === undefined ? -Infinity : Math.abs(p.y - (t.h / 2 + 0.12)) - t.h / 2;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0), Math.max(dz, 0)) + Math.min(0, Math.max(dx, dy, dz));
}

/** Conservative crystal box clearance; supplying y includes the rendered base and spire height. */
export function clearance(layout: CityLayout, p: Pt & { y?: number }): number {
  let best = Infinity;
  for (const t of [...layout.towers, ...layout.beacons]) {
    best = Math.min(best, spireClearance(t, p));
  }
  return best;
}
