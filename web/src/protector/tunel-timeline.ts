/**
 * Pure, deterministic chronology for the tunnel. Only numeric geometry, numeric timestamps and
 * palette colors leave this boundary: no labels, dates as strings, note IDs or arbitrary types.
 * Active days occupy equal spans; activity controls particle density, never playback speed.
 */
import { HEALTH_COLORS, TYPE_COLORS } from "../mapa/palette";
import type { AgentHealth, MapaGraph } from "../mapa/types";

const DAY_MS = 86_400_000;
const TAU = Math.PI * 2;
export const TUNEL_PARTICLES_PER_ITEM = 2;
export const TUNEL_MAX_ITEMS_PER_SLICE = 512;
export const TUNEL_PREVIEW_ITEMS_PER_SLICE = 128;
export const TUNEL_SPIRAL_BANDS = 7;
/** Memory threads drawn between linked notes (full scene / System Settings preview). */
export const TUNEL_MAX_THREADS = 700;
export const TUNEL_PREVIEW_THREADS = 300;
/** Logical travel remains 640 units / nineteen minutes; projection brings the wall close. */
export const TUNEL_FIELD = {
  radius: 5.4, far: 160, length: 640, fov: 64, depthScale: 1 / 640,
  twist: 0.16, wallParticles: 64_000, previewWallParticles: 10_000,
} as const;
const WALL_COLORS = Object.values(TYPE_COLORS);

export type TunelItem = {
  seed: number;
  time: number;
  color: string;
  angle: number;
  radius: number;
  size: number;
  intensity: number;
  /** Chronological position within this bucket, in [0, 1). */
  depth: number;
};

export type TunelSlice = {
  startTime: number;
  endTime: number;
  index: number;
  /** Uncapped activity; busy days stay brighter even when sampling is necessary. */
  count: number;
  intensity: number;
  items: TunelItem[];
};

/** Where a note's light sits in the tunnel: depth in slice units (slice index + in-slice depth). */
export type TunelAnchor = { depth: number; angle: number; radius: number; color: string };
/** A link between two notes, drawn from the older note (`from`) to the newer one (`to`). */
export type TunelThread = { from: TunelAnchor; to: TunelAnchor; phase: number };

export type TunelTimeline = {
  slices: TunelSlice[];
  threads: TunelThread[];
  total: number;
  firstTime: number | null;
  lastTime: number | null;
  health: Record<AgentHealth, number>;
};

export type TunelOptions = {
  maxSlices?: number;
  /** Rendered particles per slice; activity counts always refer to source notes/events. */
  maxItemsPerSlice?: number;
  maxThreads?: number;
};

const EVENT_COLOR_KEYS: Record<string, string> = {
  "kb-created": "reference", "kb-commit": "launchd", receipt: "recibo", bitacora: "bitacora", "agent-run": "hermes",
};

export function hash32(input: string, salt = 0): number {
  let h = (2166136261 ^ salt) >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h ^= h >>> 15;
  h = Math.imul(h, 2246822519) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 3266489917) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

export function unit(id: string, salt: number): number {
  return hash32(id, salt) / 4294967296;
}

/** Dense ribbons with finite width, separated by a little loose inter-band dust. */
export function wallAngle(id: string): number {
  const around = unit(id, 1);
  if (unit(id, 8) < 0.16) return around * TAU;
  const band = Math.floor(around * TUNEL_SPIRAL_BANDS) * TAU / TUNEL_SPIRAL_BANDS;
  const scatter = (unit(id, 9) + unit(id, 10) - 1) * 0.22;
  return (band + scatter + TAU) % TAU;
}

/** Static wall substrate, independent of activity counts; uploaded once, animated on the GPU. */
export function wallParticle(index: number, count: number) {
  const id = `dust:${index}`;
  const angle = wallAngle(id);
  const band = (0.5 + 0.5 * Math.cos(angle * TUNEL_SPIRAL_BANDS)) ** 6;
  return {
    depth: (index + unit(id, 11)) / count * TUNEL_FIELD.length,
    angle,
    radius: 0.78 + unit(id, 3) * 0.46,
    size: 0.065 + unit(id, 4) ** 2 * 0.16,
    intensity: (0.42 + unit(id, 5) * 0.3) * (0.38 + band * 0.9),
    seed: unit(id, 6) * TAU,
    color: WALL_COLORS[Math.floor(unit(id, 12) * WALL_COLORS.length)],
  };
}

/** Reject invalid calendar dates instead of silently moving February 30 into March. */
function timestamp(value: string | null | undefined): number | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(value)) return null;
  const day = value.slice(0, 10);
  const midnight = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day) return null;
  // An offset-free ISO timestamp is interpreted as UTC, independent of the host timezone.
  const normalized = value.length > 10 && !/(Z|[+-]\d{2}:?\d{2})$/i.test(value) ? `${value}Z` : value;
  const time = Date.parse(normalized);
  return Number.isFinite(time) ? time : null;
}

function limit(value: number | undefined, fallback: number, max: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.min(max, Math.floor(value!))) : fallback;
}

function count(value: number | undefined): number {
  return Number.isFinite(value) ? Math.max(0, value!) : 0;
}

type Raw = { id: string; time: number; color: string; recency: number };
const compare = (a: Raw, b: Raw) => a.time - b.time || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const colorFor = (key: string) => Object.hasOwn(TYPE_COLORS, key) ? TYPE_COLORS[key] : TYPE_COLORS.reference;

export function buildTimeline(graph: MapaGraph | null | undefined, options: TunelOptions = {}): TunelTimeline {
  const maxSlices = limit(options.maxSlices, 360, 360);
  const maxItems = limit(options.maxItemsPerSlice, TUNEL_MAX_ITEMS_PER_SLICE, TUNEL_MAX_ITEMS_PER_SLICE * 2);
  const sourceHealth = graph?.stats?.agentHealth;
  const health: Record<AgentHealth, number> = {
    ok: count(sourceHealth?.ok), fail: count(sourceHealth?.fail), paused: count(sourceHealth?.paused),
    idle: count(sourceHealth?.idle), unknown: count(sourceHealth?.unknown),
  };
  const empty: TunelTimeline = { slices: [], threads: [], total: 0, firstTime: null, lastTime: null, health };
  if (!graph) return empty;

  const perDay = new Map<number, Raw[]>();
  const noteDays = new Map<string, number>();
  const push = (raw: Raw) => {
    const day = Math.floor(raw.time / DAY_MS) * DAY_MS;
    const list = perDay.get(day);
    if (list) list.push(raw);
    else perDay.set(day, [raw]);
  };

  for (const node of graph.nodes ?? []) {
    if (node.kind !== "note") continue;
    const time = timestamp(node.createdAt);
    if (time === null) continue;
    noteDays.set(node.id, Math.floor(time / DAY_MS));
    push({ id: `note:${node.id}`, time, color: colorFor(node.type), recency: Math.min(1, count(node.recency)) });
  }
  for (const event of graph.events ?? []) {
    const time = timestamp(event.ts);
    if (time === null) continue;
    const ids = [...(event.nodeIds ?? [])].sort();
    // Suppress only creations already represented by a note on this day; orphan events still count.
    if (event.kind === "kb-created" && ids.some((id) => noteDays.get(id) === Math.floor(time / DAY_MS))) continue;
    const key = Object.hasOwn(EVENT_COLOR_KEYS, event.kind) ? EVENT_COLOR_KEYS[event.kind] : "reference";
    push({ id: JSON.stringify([event.kind, time, ids]), time, color: colorFor(key), recency: 0 });
  }

  const days = [...perDay.keys()].sort((a, b) => a - b);
  if (!days.length) return empty;
  const bucketSize = Math.max(1, Math.ceil(days.length / maxSlices));
  const buckets: { startTime: number; endTime: number; raws: Raw[] }[] = [];
  for (let i = 0; i < days.length; i += bucketSize) {
    const chunk = days.slice(i, i + bucketSize);
    buckets.push({
      startTime: chunk[0], endTime: chunk[chunk.length - 1] + DAY_MS,
      raws: chunk.flatMap((day) => perDay.get(day) ?? []).sort(compare),
    });
  }
  const maxCount = Math.max(...buckets.map((bucket) => bucket.raws.length));
  // Internal only: note ids never leave this function; threads carry geometry and colors.
  const anchors = new Map<string, TunelAnchor>();
  const slices = buckets.map((bucket, index): TunelSlice => {
    const count = bucket.raws.length;
    // Tiny explicit budgets prioritize chronological endpoints over the second light.
    const copies = count > 1 && maxItems < TUNEL_PARTICLES_PER_ITEM * 2 ? 1 : Math.min(TUNEL_PARTICLES_PER_ITEM, maxItems);
    const sampled = Math.min(count, Math.floor(maxItems / copies));
    const kept = sampled * copies;
    const items = Array.from({ length: kept }, (_, i): TunelItem => {
      // Stratified chronological sampling preserves both ends of a merged bucket.
      const sample = Math.floor(i / copies);
      const rank = sampled === 1 ? 0 : Math.floor(sample * (count - 1) / (sampled - 1));
      const raw = bucket.raws[rank];
      const copy = i % copies;
      const seedId = `${raw.id}:${rank}:${copy}`;
      const angle = wallAngle(seedId);
      const radius = 0.86 + unit(seedId, 2) * 0.32;
      const depth = 0.08 + 0.84 * (0.45 * (raw.time - bucket.startTime) / (bucket.endTime - bucket.startTime) + 0.55 * (rank + (copy + 0.5) / copies) / count);
      if (copy === 0 && raw.id.startsWith("note:")) anchors.set(raw.id.slice(5), { depth: index + depth, angle, radius, color: raw.color });
      return {
        seed: hash32(seedId, 7), time: raw.time, color: raw.color,
        angle,
        radius,
        // Bias toward smaller motes so doubled density does not double giant foreground blobs.
        size: 0.45 + unit(seedId, 3) ** 2 * 0.6,
        intensity: 0.55 + unit(seedId, 4) * 0.25 + raw.recency * 0.2,
        // Mostly clock time, with a monotone rank term so date-only notes form a cloud, not a ring.
        depth,
      };
    });
    return { startTime: bucket.startTime, endTime: bucket.endTime, index, count, intensity: Math.sqrt(count / maxCount), items };
  });
  return {
    slices, threads: buildThreads(graph, anchors, limit(options.maxThreads, TUNEL_MAX_THREADS, TUNEL_MAX_THREADS)),
    total: slices.reduce((sum, slice) => sum + slice.count, 0),
    firstTime: buckets[0].raws[0].time, lastTime: buckets[buckets.length - 1].raws.at(-1)!.time, health,
  };
}

/**
 * Note-to-note relations between notes that have a light in the tunnel. Deduplicated, oriented
 * older → newer, and sampled by a stable hash so a refresh keeps the same threads.
 */
function buildThreads(graph: MapaGraph, anchors: Map<string, TunelAnchor>, max: number): TunelThread[] {
  const seen = new Map<string, TunelThread & { order: number }>();
  for (const link of graph.links ?? []) {
    if (link.kind !== "wikilink" && link.kind !== "entity") continue;
    const a = anchors.get(link.source), b = anchors.get(link.target);
    if (!a || !b || link.source === link.target) continue;
    const key = link.source < link.target ? `${link.source}|${link.target}` : `${link.target}|${link.source}`;
    if (seen.has(key)) continue;
    const [from, to] = a.depth <= b.depth ? [a, b] : [b, a];
    seen.set(key, { from, to, phase: unit(key, 13), order: hash32(key, 14) });
  }
  return [...seen.values()].sort((x, y) => x.order - y.order).slice(0, max).map(({ from, to, phase }) => ({ from, to, phase }));
}

/** Weighted health colors for a diffuse fleet wave; an empty fleet emits no heartbeat. */
export function healthSegments(health: Record<AgentHealth, number>): { color: string; share: number }[] {
  const groups = [
    { color: HEALTH_COLORS.ok, n: count(health.ok) }, { color: HEALTH_COLORS.idle, n: count(health.idle) },
    { color: HEALTH_COLORS.paused, n: count(health.paused) + count(health.unknown) }, { color: HEALTH_COLORS.fail, n: count(health.fail) },
  ];
  const sum = groups.reduce((acc, group) => acc + group.n, 0);
  return sum > 0 ? groups.filter((group) => group.n > 0).map((group) => ({ color: group.color, share: group.n / sum })) : [];
}
