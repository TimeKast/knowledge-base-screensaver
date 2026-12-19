import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildTimeline, healthSegments, TUNEL_FIELD, TUNEL_MAX_THREADS, TUNEL_PREVIEW_THREADS, TUNEL_MAX_ITEMS_PER_SLICE, TUNEL_PARTICLES_PER_ITEM, TUNEL_PREVIEW_ITEMS_PER_SLICE, TUNEL_SPIRAL_BANDS, wallAngle, wallParticle } from "../web/src/protector/tunel-timeline";
import { HEALTH_COLORS, TYPE_COLORS } from "../web/src/mapa/palette";
import type { MapaGraph, MapaNode } from "../web/src/mapa/types";

function note(id: string, createdAt: string | null, type = "gotcha"): MapaNode {
  return {
    id, kind: "note", type, title: `SECRET TITLE ${id}`, summary: "SECRET SUMMARY", aliases: ["SECRET ALIAS"], domains: [],
    entities: ["SECRET ENTITY"], categories: [], createdAt, updatedAt: createdAt, recency: 0, archived: false, degree: 0, usage: 0, community: 0,
  };
}

function graph(): MapaGraph {
  const nodes = [note("a", "2026-01-03"), note("b", "2026-01-01T10:00:00Z", "runbook"), note("c", "2026-01-03", "decision"), note("d", null), note("e", "garbage")];
  return {
    generatedAt: "2026-10-07T00:00:00Z", nodes, links: [], communities: [],
    events: [
      { ts: "2026-01-02T09:00:00Z", kind: "receipt", label: "SECRET LABEL Juan Perez", nodeIds: ["a"] },
      { ts: "2026-01-05T09:00:00Z", kind: "agent-run", label: "SECRET LABEL 2", nodeIds: [] },
      { ts: "2026-01-03T09:00:00Z", kind: "kb-created", label: "dup", nodeIds: ["a"] },
    ],
    stats: { notes: 5, archived: 0, agents: 3, events: 3, links: 0, byType: {}, agentHealth: { ok: 2, fail: 1, paused: 0, idle: 0, unknown: 0 }, bulkUpdateDates: [] },
    warnings: [],
  };
}

const items = (g: MapaGraph) => buildTimeline(g).slices.flatMap((slice) => slice.items);

test("active days run oldest to newest; busy days are denser and brighter", () => {
  const t = buildTimeline(graph());
  assert.deepEqual(t.slices.map((s) => s.startTime), ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-05"].map(Date.parse));
  assert.equal(t.slices[2].count, 2);
  assert.equal(t.firstTime, Date.parse("2026-01-01T10:00:00Z"));
  assert.equal(t.lastTime, Date.parse("2026-01-05T09:00:00Z"));
  assert.equal(t.total, 5);
  assert.ok(t.slices[2].intensity > t.slices[0].intensity);
  assert.ok(t.slices[2].items.length > t.slices[0].items.length);
});

test("deterministic across calls and permutations of nodes, events and event references", () => {
  const original = graph();
  original.events.push({ ts: "2026-01-02T11:00:00Z", kind: "kb-commit", label: "private", nodeIds: ["c", "b", "a"] });
  const reordered = structuredClone(original);
  reordered.nodes.reverse();
  reordered.events.reverse().forEach((event) => event.nodeIds.reverse());
  assert.deepEqual(buildTimeline(original), buildTimeline(original));
  assert.deepEqual(buildTimeline(original), buildTimeline(reordered));
});

test("only palette strings cross the rendering boundary: no labels, dates, IDs or unknown types", () => {
  const input = graph();
  input.nodes.push(note("0xBAD_SECRET_ID", "2026-01-04", "SECRET UNKNOWN TYPE"));
  const t = buildTimeline(input);
  const palette = new Set(Object.values(TYPE_COLORS));
  const visit = (value: unknown): void => {
    if (typeof value === "string") assert.ok(palette.has(value), `Unexpected rendering string: ${value}`);
    else if (typeof value === "number") assert.ok(Number.isFinite(value));
    else if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) {
        assert.ok(!["hex", "id", "day", "label", "title", "summary", "marker", "markerAngle", "type"].includes(key));
        visit(child);
      }
    }
  };
  visit(t);
  assert.ok(!JSON.stringify(t).includes("SECRET"));
  const sceneSource = readFileSync(new URL("../web/src/escenas/scene-tunel.ts", import.meta.url), "utf8");
  assert.doesNotMatch(sceneSource, /\b(?:fillText|strokeText|TextGeometry|CanvasTexture|SpriteMaterial|textTexture|innerHTML|textContent)\b/);
  assert.doesNotMatch(sceneSource, /\b(?:Line|LineLoop|LineSegments|LineBasicMaterial|LineDashedMaterial)\b/);
  const pureSource = readFileSync(new URL("../web/src/protector/tunel-timeline.ts", import.meta.url), "utf8");
  assert.doesNotMatch(pureSource, /(?:from\s*|import\s*\()["']three/);
});

test("type and event colors retain their exact palette meaning", () => {
  const colors = items(graph()).map((item) => item.color);
  assert.deepEqual(colors, [TYPE_COLORS.runbook, TYPE_COLORS.recibo, TYPE_COLORS.gotcha, TYPE_COLORS.decision, TYPE_COLORS.hermes].flatMap((color) => [color, color]));
  const unknown = { ...graph(), nodes: [note("unknown", "2026-02-01", "constructor")], events: [] };
  assert.equal(items(unknown)[0].color, TYPE_COLORS.reference);
});

test("empty, undefined and null graphs are safe and emit no synthetic healthy fleet", () => {
  for (const g of [null, undefined, { ...graph(), nodes: [], events: [] }]) {
    const t = buildTimeline(g);
    assert.deepEqual(t.slices, []);
    assert.equal(t.total, 0);
    assert.equal(t.firstTime, null);
    assert.equal(t.lastTime, null);
  }
  assert.deepEqual(healthSegments(buildTimeline(null).health), []);
});

test("caps preserve counts, chronological endpoints and bounded slice count", () => {
  const nodes = Array.from({ length: 200 }, (_, i) => note(`n${i}`, new Date(Date.UTC(2026, 1, 1, 0, i)).toISOString()));
  const g = { ...graph(), nodes, events: [] };
  const capped = buildTimeline(g, { maxItemsPerSlice: 30 }).slices[0];
  assert.equal(capped.items.length, 30);
  assert.equal(capped.count, 200);
  assert.equal(capped.items[0].time, Date.parse(nodes[0].createdAt!));
  assert.equal(capped.items.at(-1)!.time, Date.parse(nodes.at(-1)!.createdAt!));
  for (const maxItemsPerSlice of [2, 3]) {
    const small = buildTimeline(g, { maxItemsPerSlice }).slices[0].items;
    assert.equal(small.length, maxItemsPerSlice);
    assert.equal(small[0].time, capped.items[0].time);
    assert.equal(small.at(-1)!.time, capped.items.at(-1)!.time);
  }
  const many = Array.from({ length: 50 }, (_, i) => note(`m${i}`, new Date(Date.UTC(2026, 0, i + 1)).toISOString()));
  const merged = buildTimeline({ ...g, nodes: many }, { maxSlices: 5, maxItemsPerSlice: 4 });
  assert.ok(merged.slices.length <= 5);
  assert.equal(merged.total, 50);
  assert.equal(merged.lastTime, Date.parse(many.at(-1)!.createdAt!));
  const ordered = merged.slices.flatMap((s) => s.items.map((item) => item.time));
  assert.deepEqual(ordered, [...ordered].sort((a, b) => a - b));
});

test("two independent wall lights represent each item without inflating activity or changing time", () => {
  const timeline = buildTimeline(graph());
  assert.equal(TUNEL_PARTICLES_PER_ITEM, 2);
  assert.equal(timeline.total, 5);
  assert.equal(timeline.slices.flatMap((slice) => slice.items).length, 10);
  for (const slice of timeline.slices) {
    assert.equal(slice.items.length, slice.count * 2);
    for (let i = 0; i < slice.items.length; i += 2) {
      const [a, b] = slice.items.slice(i, i + 2);
      assert.equal(a.time, b.time);
      assert.equal(a.color, b.color);
      assert.notEqual(a.seed, b.seed);
      assert.notEqual(a.angle, b.angle);
      assert.ok(a.depth < b.depth);
    }
  }
});

test("full and preview double particle budgets while retaining bounded chronological sampling", () => {
  assert.equal(TUNEL_MAX_ITEMS_PER_SLICE, 512);
  assert.equal(TUNEL_PREVIEW_ITEMS_PER_SLICE, 128);
  const nodes = Array.from({ length: 1200 }, (_, i) => note(`dense-${i}`, new Date(Date.UTC(2026, 1, 1, 0, i)).toISOString()));
  const input = { ...graph(), nodes, events: [] };
  for (const cap of [TUNEL_MAX_ITEMS_PER_SLICE, TUNEL_PREVIEW_ITEMS_PER_SLICE]) {
    const slice = buildTimeline(input, { maxItemsPerSlice: cap }).slices[0];
    assert.equal(slice.items.length, cap);
    assert.equal(slice.count, nodes.length);
    assert.equal(new Set(slice.items.map((item) => item.time)).size, cap / 2);
    assert.equal(slice.items[0].time, Date.parse(nodes[0].createdAt!));
    assert.equal(slice.items.at(-1)!.time, Date.parse(nodes.at(-1)!.createdAt!));
    for (let i = 1; i < slice.items.length; i += 1) assert.ok(slice.items[i].depth > slice.items[i - 1].depth);
  }
  assert.equal(buildTimeline(input).slices[0].items.length, TUNEL_MAX_ITEMS_PER_SLICE);
  assert.equal(buildTimeline(input, { maxItemsPerSlice: Number.MAX_SAFE_INTEGER }).slices[0].items.length, 1024);
});

test("depth stays chronological inside a day and across merged days, including timezone offsets", () => {
  const input = { ...graph(), events: [], nodes: [
    note("z", "2026-01-03T01:00:00+02:00"), note("a", "2026-01-02T22:59:00Z"),
    note("b", "2026-01-02T23:01:00"), note("c", "2026-01-05"),
  ] };
  const merged = buildTimeline(input, { maxSlices: 1 }).slices[0].items;
  assert.equal(merged[0].time, Date.parse("2026-01-02T22:59:00Z"));
  assert.equal(merged[2].time, Date.parse("2026-01-02T23:00:00Z"));
  for (let i = 1; i < merged.length; i += 1) {
    assert.ok(merged[i].time >= merged[i - 1].time);
    assert.ok(merged[i].depth > merged[i - 1].depth);
  }
});

test("invalid calendar dates are excluded, leap dates accepted, and agents are not history particles", () => {
  const nodes = ["2026-02-30", "2026-13-01", "2026-02-29", "2024-02-29", "2026-01-02junk"].map((day, i) => note(`n${i}`, day));
  nodes.push({ ...note("agent", "2026-01-01"), kind: "agent", health: "ok" });
  const t = buildTimeline({ ...graph(), nodes, events: [] });
  assert.equal(t.total, 1);
  assert.equal(t.firstTime, Date.parse("2024-02-29"));
});

test("creation events are deduplicated only when a matching note represents the same day", () => {
  const input = graph();
  input.events.push({ ts: "2026-01-06T09:00:00Z", kind: "kb-created", label: "orphan", nodeIds: ["missing"] });
  assert.equal(buildTimeline(input).total, 6);
});

test("duplicate event occurrences stay distinct without depending on their labels", () => {
  const input = graph();
  input.events = [input.events[0], { ...input.events[0], label: "different secret label" }];
  input.nodes = [];
  const t = buildTimeline(input);
  assert.equal(t.total, 2);
  assert.notEqual(t.slices[0].items[0].seed, t.slices[0].items[2].seed);
  assert.deepEqual(t, buildTimeline({ ...input, events: [...input.events].reverse() }));
});

test("geometry stays finite within a thick tunnel wall and does not mutate the input", () => {
  const input = graph();
  const before = structuredClone(input);
  for (const item of items(input)) {
    assert.ok(item.angle >= 0 && item.angle < Math.PI * 2);
    assert.ok(item.radius >= 0.86 && item.radius < 1.18);
    assert.ok(item.size >= 0.45 && item.size < 1.05);
    assert.ok(item.depth > 0 && item.depth < 1);
    assert.ok(item.intensity > 0 && item.intensity <= 1);
  }
  assert.deepEqual(input, before);
});

test("busy-day lights fill the circumference and wall thickness with fewer large motes", () => {
  const input = { ...graph(), events: [], nodes: Array.from({ length: 512 }, (_, i) => note(`cloud-${i}`, "2026-01-03")) };
  const cloud = buildTimeline(input, { maxItemsPerSlice: 512 }).slices[0].items;
  assert.equal(new Set(cloud.map((item) => item.angle)).size, 512);
  const sectors = Array.from({ length: 8 }, () => 0);
  const layers = Array.from({ length: 4 }, () => 0);
  for (const item of cloud) {
    sectors[Math.floor(item.angle / (Math.PI * 2) * sectors.length)] += 1;
    layers[Math.floor((item.radius - 0.86) / 0.32 * layers.length)] += 1;
  }
  assert.ok(sectors.every((n) => n > 30), "Each sector should contain a cloud of lights");
  assert.ok(layers.every((n) => n > 80), "Particles should occupy the full wall thickness");
  assert.ok(cloud.filter((item) => item.size > 0.9).length < cloud.length * 0.2, "Large bokeh motes should be a minority");
  for (let i = 1; i < cloud.length; i += 1) assert.ok(cloud[i].depth > cloud[i - 1].depth);
});

test("seven distinct wall bands retain width, inter-band scatter and balanced density", () => {
  const angles = Array.from({ length: 5000 }, (_, i) => wallAngle(`band-${i}`));
  assert.equal(TUNEL_SPIRAL_BANDS, 7);
  const spacing = Math.PI * 2 / TUNEL_SPIRAL_BANDS;
  const offsets = angles.map((angle) => Math.abs((angle + spacing / 2) % spacing - spacing / 2));
  assert.ok(angles.every((angle) => Number.isFinite(angle) && angle >= 0 && angle < Math.PI * 2));
  assert.equal(new Set(angles).size, angles.length, "The volume must not collapse into fiber lanes");
  assert.ok(offsets.filter((offset) => offset < 0.18).length > angles.length * 0.85, "Separated ribbons should dominate the cylinder");
  assert.ok(offsets.filter((offset) => offset > 0.3).length > angles.length * 0.04, "Keep inter-band scatter");
  for (let band = 0; band < TUNEL_SPIRAL_BANDS; band += 1) {
    assert.ok(angles.filter((angle) => Math.floor((angle + spacing / 2) / spacing) % TUNEL_SPIRAL_BANDS === band).length > 600);
  }
  assert.deepEqual(angles, Array.from({ length: 5000 }, (_, i) => wallAngle(`band-${i}`)));
});

test("wall substrate has saturated palette colors, bright ribbons and a bounded preview budget", () => {
  const palette = new Set(Object.values(TYPE_COLORS));
  const spacing = Math.PI * 2 / TUNEL_SPIRAL_BANDS;
  assert.equal(TUNEL_FIELD.wallParticles, 64_000);
  assert.equal(TUNEL_FIELD.previewWallParticles, 10_000);
  for (const count of [TUNEL_FIELD.wallParticles, TUNEL_FIELD.previewWallParticles]) {
    let bandLight = 0, bandCount = 0, gapLight = 0, gapCount = 0;
    let previousDepth = -1;
    for (let i = 0; i < count; i += 1) {
      const p = wallParticle(i, count);
      assert.ok(palette.has(p.color));
      assert.ok(p.depth > previousDepth && p.depth < TUNEL_FIELD.length);
      assert.ok(p.radius >= 0.78 && p.radius < 1.24);
      assert.ok(p.size >= 0.065 && p.size < 0.225);
      assert.ok(p.intensity > 0 && p.intensity < 1);
      previousDepth = p.depth;
      const offset = Math.abs((p.angle + spacing / 2) % spacing - spacing / 2);
      if (offset < 0.1) { bandLight += p.intensity; bandCount += 1; }
      if (offset > 0.3) { gapLight += p.intensity; gapCount += 1; }
    }
    assert.ok(bandCount > count * 0.55 && gapCount > count * 0.04);
    assert.ok(bandLight / bandCount > gapLight / gapCount * 2, "Bands must differ in brightness as well as particle count");
    assert.deepEqual(wallParticle(317, count), wallParticle(317, count));
  }
});

test("1440p projection keeps thousands of wall lights visible and fills the outer frame throughout travel", () => {
  const f = TUNEL_FIELD;
  const wall = Array.from({ length: f.wallParticles }, (_, i) => wallParticle(i, f.wallParticles));
  const tan = Math.tan(f.fov * Math.PI / 360);
  // Measure the cylinder at 16:9, before the small camera/breathing offsets. The central
  // rectangle is 40% of the frame; the remaining 60% must contain a continuous wall.
  for (const travel of [0, f.length / 4, f.length / 2, f.length - 0.01, f.length]) {
    let visible = 0, outer = 0, edges = 0, bokeh = 0;
    const cells = new Set<number>();
    for (const p of wall) {
      const wrapped = (p.depth - travel + f.length) % f.length;
      const d = wrapped * wrapped * f.depthScale;
      if (d < 2.5 || d > f.far * 0.72) continue;
      const angle = p.angle + d * f.twist;
      const radius = f.radius * p.radius;
      const x = Math.cos(angle) * radius / (d * tan * (2560 / 1440));
      const y = Math.sin(angle) * radius / (d * tan);
      const extent = Math.max(Math.abs(x), Math.abs(y));
      if (extent > 1) continue;
      visible += 1;
      if (d < 7 && p.seed / (Math.PI * 2) > 0.94) bokeh += 1;
      if (extent > Math.sqrt(0.4)) {
        outer += 1;
        cells.add(Math.floor((y + 1) * 6) * 20 + Math.floor((x + 1) * 10));
      }
      if (extent > 0.9) edges += 1;
    }
    assert.ok(visible > 18_000, `Insufficient visible wall at travel ${travel}: ${visible}`);
    assert.ok(outer > 1400 && cells.size > 140, `Sparse outer wall at travel ${travel}: ${outer} lights / ${cells.size} cells`);
    assert.ok(edges > 300, "Lights must stream all the way to the screen edges");
    assert.ok(bokeh < visible * 0.005, "Defocus must not turn the wall into large blobs");
  }
});

test("GLSL numeric interpolations always pass through the float-literal boundary", () => {
  const source = readFileSync(new URL("../web/src/escenas/scene-tunel.ts", import.meta.url), "utf8");
  const shaders = [...source.matchAll(/\/\* glsl \*\/\s*`([^`]+)`/g)];
  assert.ok(shaders.length > 0);
  let numericInterpolations = 0;
  for (const [, shader] of shaders) {
    for (const [, expression] of shader.matchAll(/\$\{([^}]+)\}/g)) {
      if (expression === "FIELD") continue;
      assert.match(expression, /^glslFloat\(.+\)$/);
      numericInterpolations += 1;
    }
    // Bare integer tokens can silently reintroduce float/int overload errors in these shaders.
    const literalSource = shader.replace(/\/\/[^\n]*/g, "").replace(/\$\{[^}]+\}/g, "");
    const literals = literalSource.match(/\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b/gi) ?? [];
    assert.ok(literals.every((literal) => /[.e]/i.test(literal)));
  }
  assert.ok(numericInterpolations > 0);
});

test("invalid sampling limits cannot loop forever or erase a nonempty chronology", () => {
  for (const value of [0, -5, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    const t = buildTimeline(graph(), { maxSlices: value, maxItemsPerSlice: value });
    assert.ok(t.slices.length > 0 && t.slices.length <= 360);
    assert.equal(t.total, 5);
    assert.ok(t.slices.every((slice) => slice.items.length > 0 && slice.items.length <= 1024));
  }
});

test("fleet colors are weighted by health; malformed counts cannot poison shader uniforms", () => {
  const segments = healthSegments(buildTimeline(graph()).health);
  assert.deepEqual(segments, [{ color: HEALTH_COLORS.ok, share: 2 / 3 }, { color: HEALTH_COLORS.fail, share: 1 / 3 }]);
  assert.ok(Math.abs(segments.reduce((sum, s) => sum + s.share, 0) - 1) < 1e-9);
  assert.deepEqual(healthSegments({ ok: Number.NaN, fail: -4, paused: Infinity, idle: 0, unknown: 0 }), []);
});

test("memory threads join linked notes older → newer at their own lights, without identifiers", () => {
  const input = { ...graph(), events: [], links: [
    { source: "a", target: "b", kind: "wikilink" as const }, { source: "b", target: "a", kind: "wikilink" as const },
    { source: "c", target: "b", kind: "entity" as const }, { source: "a", target: "d", kind: "wikilink" as const },
    { source: "a", target: "c", kind: "agent" as const }, { source: "a", target: "a", kind: "wikilink" as const },
  ] };
  const t = buildTimeline(input);
  // a–b deduplicated, c–b kept; d has no date (no light), agent links and self-links are not relations.
  assert.equal(t.threads.length, 2);
  const lights = t.slices.flatMap((slice) => slice.items.map((item) => `${slice.index + item.depth}:${item.angle}`));
  for (const thread of t.threads) {
    assert.ok(thread.from.depth < thread.to.depth, "threads run from the older note to the newer one");
    for (const end of [thread.from, thread.to]) assert.ok(lights.includes(`${end.depth}:${end.angle}`), "ends sit on a note light");
    assert.ok(thread.phase >= 0 && thread.phase < 1);
  }
  assert.ok(!JSON.stringify(t.threads).includes("SECRET"));
  const reordered = { ...input, links: [...input.links].reverse() };
  assert.deepEqual(buildTimeline(reordered).threads, t.threads);
  assert.equal(buildTimeline(input, { maxThreads: 1 }).threads.length, 1);
  assert.ok(TUNEL_MAX_THREADS > TUNEL_PREVIEW_THREADS, "the full scene draws more relations than the thumbnail");
});
