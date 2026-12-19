import assert from "node:assert/strict";
import test from "node:test";

import { CITY, buildCityLayout, clearance, cityCameraAt, cityArcAt, type Point3 } from "../web/src/protector/ciudad-layout";
import { CAMERA_LOOP_S, MAX_CAMERA_SPEED } from "../web/src/protector/tempo";
import { communityColor, HEALTH_COLORS } from "../web/src/mapa/palette";
import type { AgentHealth, MapaGraph, MapaNode } from "../web/src/mapa/types";

const TYPES = ["gotcha", "pattern", "decision", "runbook", "reference", "entity", "map"];
const distance = (a: Point3, b: Point3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const viewCosine = (position: Point3, target: Point3, point: Point3) =>
  ((target.x - position.x) * (point.x - position.x) + (target.y - position.y) * (point.y - position.y)
    + (target.z - position.z) * (point.z - position.z)) / (distance(position, target) * distance(position, point));

function note(i: number, community: number): MapaNode {
  return {
    id: `kb-${i}`,
    kind: "note",
    type: TYPES[i % TYPES.length],
    title: `secret title ${i}`,
    summary: "",
    aliases: [],
    domains: [],
    entities: [],
    categories: [],
    createdAt: null,
    updatedAt: null,
    recency: (i % 10) / 10,
    archived: i % 17 === 0,
    degree: (i * 7) % 40,
    usage: (i * 3) % 9,
    community,
  };
}

function makeGraph(): MapaGraph {
  const nodes: MapaNode[] = [];
  const sizes = [120, 60, 30, 14, 9, 5, 2, 1];
  let n = 0;
  sizes.forEach((size, community) => {
    for (let k = 0; k < size; k++) nodes.push(note(n++, community));
  });
  const healths: AgentHealth[] = ["ok", "fail", "paused", "idle", "unknown"];
  for (let i = 0; i < 20; i++) {
    nodes.push({ ...note(1000 + i, 0), id: `agent-${i}`, kind: "agent", type: "launchd", health: healths[i % 5], degree: i, usage: 0 });
  }
  for (let i = 0; i < 15; i++) nodes.push({ ...note(2000 + i, 0), id: `ev-${i}`, kind: "event", type: "bitacora" });
  const links = [];
  for (let i = 0; i < 400; i++) links.push({ source: `kb-${(i * 13) % n}`, target: `kb-${(i * 29 + 7) % n}`, kind: "wikilink" as const });
  for (let i = 0; i < 20; i++) links.push({ source: `agent-${i}`, target: `kb-${i * 5}`, kind: "agent" as const });
  return {
    generatedAt: "2026-10-07T00:00:00Z",
    nodes,
    links,
    communities: sizes.map((size, id) => ({ id, label: `c${id}`, size })),
    events: [],
    stats: { notes: n, archived: 0, agents: 20, events: 15, links: links.length, byType: {}, agentHealth: { ok: 0, fail: 0, paused: 0, idle: 0, unknown: 0 }, bulkUpdateDates: [] },
    warnings: [],
  };
}

test("layout is deterministic", () => {
  const graph = makeGraph();
  assert.deepEqual(buildCityLayout(graph), buildCityLayout(structuredClone(graph)));
});

test("every note is placed exactly once, agents and events too", () => {
  const graph = makeGraph();
  const layout = buildCityLayout(graph);
  const ids = layout.towers.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.length, graph.nodes.filter((x) => x.kind === "note").length);
  assert.equal(layout.beacons.length, 20);
  assert.equal(layout.markers.length, 15);
});

test("no two towers or beacons overlap", () => {
  const layout = buildCityLayout(makeGraph());
  const all = [...layout.towers, ...layout.beacons];
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const a = all[i];
      const b = all[j];
      const overlap = Math.abs(a.x - b.x) < (a.w + b.w) / 2 && Math.abs(a.z - b.z) < (a.w + b.w) / 2;
      assert.ok(!overlap, `${a.id} overlaps ${b.id}`);
    }
  }
});

test("heights are clamped, archived towers are short", () => {
  const layout = buildCityLayout(makeGraph());
  for (const t of layout.towers) {
    assert.ok(t.h >= 1.2 && t.h <= CITY.maxHeight, `${t.id} h=${t.h}`);
    if (t.archived) assert.ok(t.h <= CITY.archivedMaxHeight);
  }
  for (const b of layout.beacons) assert.ok(b.h >= CITY.agentMinHeight * 0.5 && b.h <= CITY.agentMaxHeight);
});

test("largest district sits close to the center", () => {
  const layout = buildCityLayout(makeGraph());
  const dist = (d: { x: number; z: number }) => Math.hypot(d.x, d.z);
  const biggest = layout.districts.find((d) => d.id === 0)!;
  const nearest = Math.min(...layout.districts.filter((d) => d.id !== -1).map(dist));
  assert.ok(dist(biggest) <= nearest * 1.5);
});

test("camera route is a closed loop that keeps clear of every tower", () => {
  const layout = buildCityLayout(makeGraph());
  assert.ok(layout.route.length >= 8);
  let min = Infinity;
  const r = layout.route;
  for (let i = 0; i < r.length; i++) {
    const a = r[i];
    const b = r[(i + 1) % r.length];
    for (let t = 0; t < 1; t += 0.25) min = Math.min(min, clearance(layout, { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t }));
  }
  assert.ok(min >= 4, `route clearance ${min}`);
});

test("synapses connect real graph endpoints, stay capped and arch above their tips", () => {
  const graph = makeGraph();
  const layout = buildCityLayout(graph);
  const nodes = new Map([...layout.towers, ...layout.beacons].map((n) => [n.id, n]));
  assert.ok(layout.packets.length > 0 && layout.packets.length <= CITY.maxPackets);
  for (const packet of layout.packets) {
    assert.ok(graph.links.some((l) => l.source === packet.source && l.target === packet.target || l.target === packet.source && l.source === packet.target));
    const a = nodes.get(packet.source)!;
    const b = nodes.get(packet.target)!;
    assert.deepEqual(cityArcAt(packet, 0), { x: a.x, y: a.h + 0.6, z: a.z });
    const end = cityArcAt(packet, 1);
    assert.ok(Math.hypot(end.x - b.x, end.y - b.h - 0.6, end.z - b.z) < 1e-10);
    assert.ok(cityArcAt(packet, 0.5).y > (a.h + b.h) / 2);
  }
});

test("empty and single-note graphs have a finite closed camera journey", () => {
  for (const nodes of [[], [note(0, 0)]]) {
    const layout = buildCityLayout({ ...makeGraph(), nodes, links: [] });
    assert.equal(layout.towers.length, nodes.length);
    assert.ok(layout.route.length >= 4);
    assert.equal(layout.packets.length, 0);
    assert.ok(Object.values(layout.bounds).every(Number.isFinite));
    assert.ok(Object.values(cityCameraAt(layout, 0).position).every(Number.isFinite));
  }
});

test("node and edge permutations do not change the landscape", () => {
  const graph = makeGraph();
  assert.deepEqual(buildCityLayout(graph), buildCityLayout({ ...graph, nodes: [...graph.nodes].reverse(), links: [...graph.links].reverse() }));
});

test("community colors remain diverse even when every note is a gotcha", () => {
  const graph = makeGraph();
  graph.nodes = graph.nodes.map((n) => n.kind === "note" ? { ...n, type: "gotcha" } : n);
  const layout = buildCityLayout(graph);
  for (const tower of layout.towers) assert.equal(tower.color, communityColor(tower.community));
  assert.ok(new Set(layout.towers.map((n) => n.color)).size >= 7);
  for (const beacon of layout.beacons) assert.equal(beacon.color, HEALTH_COLORS[beacon.health as AgentHealth]);
});

test("layout never reads private copy", () => {
  const graph = makeGraph();
  for (const node of graph.nodes) for (const key of ["title", "summary", "aliases", "entities", "statusLine"]) {
    Object.defineProperty(node, key, { get() { throw new Error(`private field read: ${key}`); } });
  }
  assert.doesNotThrow(() => buildCityLayout(graph));
});

test("non-finite metrics and dangling links cannot poison geometry", () => {
  const graph = makeGraph();
  graph.nodes[0].degree = NaN;
  graph.nodes[1].degree = Infinity;
  graph.nodes[2].recency = NaN;
  graph.links.push({ source: "missing", target: "kb-0", kind: "wikilink" });
  const layout = buildCityLayout(graph);
  for (const t of layout.towers) assert.ok([t.x, t.z, t.w, t.h, t.recency].every(Number.isFinite));
});

test("height increases with connectivity, independent of note type and usage", () => {
  const graph = makeGraph();
  graph.nodes = Array.from({ length: 30 }, (_, i) => ({ ...note(i, 0), degree: i, usage: 100 - i, archived: false }));
  const towers = buildCityLayout(graph).towers;
  for (let i = 1; i < 30; i++) assert.ok(towers.find((n) => n.id === `kb-${i}`)!.h > towers.find((n) => n.id === `kb-${i - 1}`)!.h);
});

test("production-scale and unbalanced districts keep full 3D flight clearance and a calm speed", () => {
  const base = makeGraph();
  for (const sizes of [[720, ...Array(26).fill(19)], [1205], Array(27).fill(45)]) {
    let id = 0;
    const notes = sizes.flatMap((count, community) => Array.from({ length: count }, () => note(id++, community)));
    const agents = Array.from({ length: 67 }, (_, i) => ({ ...note(2000 + i, 0), kind: "agent" as const, id: `agent-${i}` }));
    const layout = buildCityLayout({ ...base, nodes: [...notes, ...agents] });
    assert.equal(new Set(layout.towers.map((n) => n.id)).size, notes.length);
    const all = [...layout.towers, ...layout.beacons];
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      const a = all[i], b = all[j];
      assert.ok(Math.abs(a.x - b.x) >= (a.w + b.w) / 2 || Math.abs(a.z - b.z) >= (a.w + b.w) / 2);
    }
    const { period } = cityCameraAt(layout, 0);
    assert.ok(period >= CAMERA_LOOP_S * 2 && period <= CAMERA_LOOP_S * 2.1);
    let previousVelocity: Point3 | undefined;
    const step = period / 8192;
    for (let i = 0; i <= 8192; i++) {
      const time = step * i;
      const p = cityCameraAt(layout, time).position;
      const q = cityCameraAt(layout, time + 0.001).position;
      const velocity = { x: (q.x - p.x) / 0.001, y: (q.y - p.y) / 0.001, z: (q.z - p.z) / 0.001 };
      assert.ok(p.y >= 8, `below the flight floor at ${time}`);
      assert.ok(clearance(layout, p) >= CITY.cameraClearance, `3D clearance at ${time}`);
      assert.ok(distance(p, q) / 0.001 < MAX_CAMERA_SPEED * 0.14 + 0.01);
      if (previousVelocity) assert.ok(distance(velocity, previousVelocity) / step < 1.5, `abrupt acceleration at ${time}`);
      previousVelocity = velocity;
    }
  }
});

test("the entire flight stays within the city footprint and frames populated districts", () => {
  const base = makeGraph();
  const graphs = [base, { ...base, nodes: [note(0, 0)], links: [] }];
  for (const sizes of [[720, ...Array(26).fill(19)], [1205], Array(27).fill(45)]) {
    let id = 0;
    const notes = sizes.flatMap((count, community) => Array.from({ length: count }, () => note(id++, community)));
    graphs.push({ ...base, nodes: [...notes, ...base.nodes.filter((n) => n.kind === "agent")] });
  }
  for (const graph of graphs) {
    const layout = buildCityLayout(graph);
    const spires = [...layout.towers, ...layout.beacons];
    const clusters = layout.districts.map((d) => {
      const members = spires.filter((s) => ("community" in s ? s.community : -1) === d.id);
      return { x: d.x, z: d.z, y: members.reduce((sum, s) => sum + s.h / 2, 0) / members.length };
    });
    const { period } = cityCameraAt(layout, 0);
    for (let i = 0; i <= 4096; i++) {
      const time = i * period / 4096;
      const { position: p, target } = cityCameraAt(layout, time);
      const { minX, maxX, minZ, maxZ } = layout.bounds;
      assert.ok(p.x >= minX - CITY.cameraClearance && p.x <= maxX + CITY.cameraClearance
        && p.z >= minZ - CITY.cameraClearance && p.z <= maxZ + CITY.cameraClearance, `outside the footprint at ${time}`);
      // A populated district must be ahead; the closest district may already be behind us.
      assert.ok(clusters.some((c) => viewCosine(p, target, c) > Math.SQRT1_2), `looking away from every district at ${time}`);
      // An inscribed 30-degree cone fits inside the scene's 64-degree vertical FOV,
      // even with banking. Test real spires, not just a centroid in empty space.
      const visible = spires.filter((s) => viewCosine(p, target, { x: s.x, y: s.h / 2, z: s.z }) > Math.cos(Math.PI / 6));
      assert.ok(visible.length >= Math.min(5, spires.length), `empty skyline at ${time} (${spires.length} spires)`);
    }
  }
});

test("camera position, gaze and velocity meet seamlessly, with bounded 3D speed", () => {
  const layout = buildCityLayout(makeGraph());
  const first = cityCameraAt(layout, 0);
  assert.deepEqual(first, cityCameraAt(layout, first.period));
  const dt = 0.001;
  for (let i = 0; i <= 2048; i++) {
    const t = i * first.period / 2048;
    assert.ok(distance(cityCameraAt(layout, t).position, cityCameraAt(layout, t + dt).position) / dt < MAX_CAMERA_SPEED * 0.081);
  }
  for (const key of ["position", "target"] as const) {
    const before = cityCameraAt(layout, -dt)[key];
    const after = cityCameraAt(layout, dt)[key];
    for (const axis of ["x", "y", "z"] as const) {
      assert.ok(Math.abs((first[key][axis] - before[axis]) / dt - (after[axis] - first[key][axis]) / dt) < 0.001);
    }
  }
  assert.ok(Math.abs(cityCameraAt(layout, -dt).bank - cityCameraAt(layout, dt).bank) < 0.0001);
});

test("3D clearance includes spire tops, the rendered base offset and fleet beacons", () => {
  const layout = buildCityLayout(makeGraph());
  const tower = { ...layout.towers[0], x: 0, z: 0, w: 2, h: 50 };
  const beacon = { ...layout.beacons[0], x: 20, z: 0, w: 2, h: 70 };
  const isolated = { ...layout, towers: [tower], beacons: [beacon] };
  assert.equal(clearance(isolated, { x: 0, z: 0 }), -1);
  assert.equal(clearance(isolated, { x: 0, y: 25, z: 0 }), -1);
  assert.ok(Math.abs(clearance(isolated, { x: 0, y: 57.12, z: 0 }) - 7) < 1e-10);
  assert.ok(Math.abs(clearance(isolated, { x: 4, y: 54.12, z: 0 }) - 5) < 1e-10);
  assert.ok(clearance(isolated, { x: 20, y: 65, z: 0 }) < 0, "fleet beacon collision");
  assert.ok(Math.abs(clearance(isolated, { x: 20, y: 77.12, z: 0 }) - 7) < 1e-10);
});

test("flight weaves low, reveals the entire skyline, crosses above spires and dives back down", () => {
  const layout = buildCityLayout(makeGraph());
  const period = cityCameraAt(layout, 0).period;
  const spires = [...layout.towers, ...layout.beacons];
  const skyline = Math.max(...spires.map((s) => s.h + 0.12));
  let low = 0, overhead = false, climbed = false, descended = false, revealed = false;
  for (let i = 0; i < 8192; i++) {
    const time = i * period / 8192;
    const { position: p, target, bank } = cityCameraAt(layout, time);
    const next = cityCameraAt(layout, time + 0.01).position;
    assert.ok([p.x, p.y, p.z, target.x, target.y, target.z, bank].every(Number.isFinite));
    assert.ok(clearance(layout, p) >= CITY.cameraClearance);
    assert.ok(p.y >= 8 && distance(p, target) > 1, "finite forward gaze above the mirror plane");
    if (p.y < 18) {
      low++;
      assert.ok(Math.abs(Math.hypot(p.x, p.z) - layout.routeRadius) < 4);
      const forward = (target.x - p.x) * (next.x - p.x) + (target.z - p.z) * (next.z - p.z);
      assert.ok(forward > 0, "look ahead through the low corridor");
    }
    if (clearance(layout, { x: p.x, z: p.z }) < 0) {
      overhead = true;
      assert.ok(p.y > skyline + CITY.cameraClearance, "cross spires only after climbing");
    }
    if (p.y > 25 && p.y < skyline + 10) {
      climbed ||= next.y > p.y;
      descended ||= next.y < p.y;
    }
    if (p.y > skyline + 25) {
      const visible = spires.filter((s) => viewCosine(p, target, { x: s.x, y: s.h / 2, z: s.z }) > Math.cos(Math.PI / 6));
      revealed ||= visible.length > spires.length * 0.9;
      assert.ok(target.y < skyline * 0.2, "frame the skyline and its reflection together");
    }
  }
  assert.ok(low / 8192 > 0.2, "spend a substantial part of the tour between districts");
  assert.ok(overhead && climbed && descended && revealed, "complete low / climb / reveal / overflight / dive journey");
});

test("bank follows signed curvature and remains gentle through both left and right turns", () => {
  const layout = buildCityLayout(makeGraph());
  const period = cityCameraAt(layout, 0).period;
  let left = false, right = false;
  for (let i = 0; i < 2048; i++) {
    const t = i * period / 2048;
    const before = cityCameraAt(layout, t - 0.02).position;
    const { position: p, bank } = cityCameraAt(layout, t);
    const after = cityCameraAt(layout, t + 0.02).position;
    const turn = (p.z - before.z) * (after.x - p.x) - (p.x - before.x) * (after.z - p.z);
    assert.ok(Math.abs(bank) <= 0.14);
    if (Math.abs(turn) > 1e-7) assert.equal(Math.sign(bank), Math.sign(turn));
    left ||= bank < -0.02;
    right ||= bank > 0.02;
  }
  assert.ok(left && right, "bank into the S bends in both directions");
});

test("spotlight candidates are linked live notes whose neighbors are real linked spire tips", () => {
  const graph = makeGraph();
  const layout = buildCityLayout(graph);
  const tips = new Map([...layout.towers, ...layout.beacons].map((n) => [`${n.x}:${n.z}`, n]));
  const linked = new Set(graph.links.flatMap((l) => [`${l.source}>${l.target}`, `${l.target}>${l.source}`]));
  assert.ok(layout.focuses.length > 0);
  for (const focus of layout.focuses) {
    const self = tips.get(`${focus.x}:${focus.z}`)!;
    assert.ok(self && !("archived" in self && self.archived), "only live notes are spotlighted");
    assert.ok(focus.links >= 3 && focus.neighbors.length <= CITY.maxFocusLinks);
    assert.equal(focus.y, self.h + 0.6);
    for (const neighbor of focus.neighbors) {
      const other = tips.get(`${neighbor.x}:${neighbor.z}`)!;
      assert.ok(other, "neighbor sits on a real spire");
      assert.equal(neighbor.y, other.h + 0.6);
      assert.ok(linked.has(`${self.id}>${other.id}`), "neighbor is a real graph link");
    }
  }
});

test("bridges aggregate cross-district links, strongest first, between real district centers", () => {
  const layout = buildCityLayout(makeGraph());
  assert.ok(layout.bridges.length > 0 && layout.bridges.length <= CITY.maxBridges);
  const centers = new Set(layout.districts.map((d) => `${d.x}:${d.z}`));
  assert.equal(layout.bridges[0].weight, 1);
  layout.bridges.forEach((bridge, i) => {
    assert.ok(centers.has(`${bridge.start.x}:${bridge.start.z}`) && centers.has(`${bridge.end.x}:${bridge.end.z}`));
    assert.notDeepEqual(bridge.start, bridge.end);
    assert.ok(bridge.weight > 0 && bridge.weight <= 1);
    if (i) assert.ok(bridge.weight <= layout.bridges[i - 1].weight);
    assert.ok(cityArcAt(bridge, 0.5).y > Math.max(bridge.start.y, bridge.end.y));
  });
  assert.deepEqual(buildCityLayout({ ...makeGraph(), links: [] }).bridges, []);
});
