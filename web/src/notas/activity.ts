/**
 * Optional "activity feed" for the Knowledge Base screensaver (folder mode): agent health and activity
 * events, served by any compatible source. It carries NO readable names: agents
 * and notes are referenced by `activityRef`, a stable hash the screensaver recomputes from its own files.
 * Shared by the producer (`feed-from-mapa.ts`) and the consumer (screensaver bundle) so both hash identically.
 */
import type { AgentHealth, MapaEvent } from "../mapa/types";

export const ACTIVITY_FEED_VERSION = 1;
/** Bounds what a feed can make the screensaver allocate, whatever the server sends. */
export const ACTIVITY_LIMITS = { agents: 500, events: 5_000, refsPerItem: 50 } as const;

const HEALTH: readonly AgentHealth[] = ["ok", "fail", "paused", "idle", "unknown"];
const EVENT_KINDS: readonly MapaEvent["kind"][] = ["kb-created", "kb-commit", "receipt", "bitacora", "agent-run"];

export type ActivityAgent = {
  /** activityRef of the agent's name. */
  ref: string;
  health: AgentHealth;
  /** ISO timestamp of the latest run, when known. */
  updatedAt: string | null;
  /** activityRefs of the notes this agent is linked to (optional). */
  notes: string[];
};
export type ActivityEvent = {
  ts: string;
  kind: MapaEvent["kind"];
  /** activityRefs of the notes (or agents, for agent-run) the event touches. */
  refs: string[];
};
export type ActivityFeed = { version: number; generatedAt: string; agents: ActivityAgent[]; events: ActivityEvent[] };

function fnv1a(text: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/**
 * Opaque reference for a note or agent name: 64 bits from two FNV-1a passes over the lowercased base name
 * (no folder, no ".md"). Not a secret — it only keeps names out of the payload and logs.
 */
export function activityRef(name: string): string {
  const key = name.trim().toLowerCase().replace(/\\/g, "/").replace(/^.*\//, "").replace(/\.md$/i, "");
  const hex = (n: number) => n.toString(16).padStart(8, "0");
  return hex(fnv1a(key, 0x811c9dc5)) + hex(fnv1a(key, 0x050c5d1f));
}

const isRef = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{16}$/.test(value);
const isoOrNull = (value: unknown): string | null =>
  typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(Date.parse(value)).toISOString() : null;
const refs = (value: unknown): string[] =>
  Array.isArray(value) ? [...new Set(value.filter(isRef))].slice(0, ACTIVITY_LIMITS.refsPerItem) : [];

/** Validates untrusted JSON into a feed, dropping anything malformed; null when it is not a v1 feed. */
export function parseActivityFeed(input: unknown): ActivityFeed | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;
  if (raw.version !== ACTIVITY_FEED_VERSION) return null;
  const agents: ActivityAgent[] = [];
  for (const item of Array.isArray(raw.agents) ? raw.agents.slice(0, ACTIVITY_LIMITS.agents) : []) {
    const a = item as Record<string, unknown>;
    if (!a || !isRef(a.ref)) continue;
    agents.push({ ref: a.ref, health: HEALTH.includes(a.health as AgentHealth) ? (a.health as AgentHealth) : "unknown",
      updatedAt: isoOrNull(a.updatedAt), notes: refs(a.notes) });
  }
  const events: ActivityEvent[] = [];
  for (const item of Array.isArray(raw.events) ? raw.events.slice(0, ACTIVITY_LIMITS.events) : []) {
    const e = item as Record<string, unknown>;
    const ts = e ? isoOrNull(e.ts) : null;
    if (!ts || !EVENT_KINDS.includes(e.kind as MapaEvent["kind"])) continue;
    events.push({ ts, kind: e.kind as MapaEvent["kind"], refs: refs(e.refs) });
  }
  return { version: ACTIVITY_FEED_VERSION, generatedAt: isoOrNull(raw.generatedAt) ?? new Date(0).toISOString(), agents, events };
}
