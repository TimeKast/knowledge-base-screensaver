import { detectCommunities } from "../mapa/communities";
import type { AgentHealth, KbNoteType, MapaCommunity, MapaEvent, MapaGraph, MapaLink, MapaNode } from "../mapa/types";
import { activityRef, type ActivityFeed } from "./activity";

/**
 * Builds a MapaGraph from a plain folder of Markdown notes (Obsidian / LLM-wiki style).
 * Pure and deterministic: no Node APIs, same output for any input order.
 */

export type RawNote = {
  /** Path relative to the notes folder, POSIX separators, WITHOUT the .md extension, e.g. "ideas/Second Brain". Unique. */
  path: string;
  /** H1 or frontmatter title if present, else the file's base name. */
  title: string;
  frontmatter: { type?: string; created?: string; tags?: string[]; aliases?: string[] };
  /** Raw link targets exactly as written: wikilink inner text and markdown link hrefs. External URLs are ignored. */
  links: string[];
  /** ISO timestamps from the file system (birth / modification); may be null. */
  fileCreatedAt: string | null;
  fileUpdatedAt: string | null;
};

const NOTE_TYPES: readonly KbNoteType[] = ["gotcha", "pattern", "decision", "runbook", "reference", "entity", "map"];
const RECENCY_WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

const lower = (value: string) => value.trim().toLowerCase();
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

function noteType(frontmatter: RawNote["frontmatter"]): KbNoteType {
  const known = (value: unknown) => {
    if (typeof value !== "string") return null;
    const key = lower(value).replace(/^#/, "");
    return NOTE_TYPES.find((type) => type === key) ?? null;
  };
  const direct = known(frontmatter.type);
  if (direct) return direct;
  for (const tag of strings(frontmatter.tags)) {
    const match = known(tag);
    if (match) return match;
  }
  return "reference";
}

function validDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  const ok = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return ok ? text : null;
}

const timestamp = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

function recencyOf(updatedAt: string | null, now: number): number {
  if (!updatedAt) return 0;
  const time = Date.parse(updatedAt);
  if (!Number.isFinite(time)) return 0;
  const ageDays = (now - time) / DAY_MS;
  if (ageDays <= 0) return 1;
  return Math.max(0, 1 - ageDays / RECENCY_WINDOW_DAYS);
}

/** Joins `target` onto `folder` resolving ./ and ../; null if it escapes the root. */
function normalizePath(folder: string, target: string): string | null {
  const parts = folder ? folder.split("/") : [];
  for (const segment of target.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(segment);
  }
  return parts.join("/");
}

/** Cleans a raw link into a lowercase target, or null when it cannot point to a note. */
function cleanTarget(raw: unknown): { target: string; relative: boolean } | null {
  if (typeof raw !== "string") return null;
  let text = raw.trim();
  if (!text || text.startsWith("#") || URL_SCHEME.test(text)) return null;
  text = text.split("|")[0];
  text = text.split("#")[0];
  text = text.split("^")[0];
  if (text.includes("%")) {
    try {
      text = decodeURIComponent(text);
    } catch {
      /* keep the raw text */
    }
  }
  text = text.trim().replace(/\\/g, "/").replace(/\.md$/i, "").trim();
  if (!text) return null;
  return { target: text, relative: text.startsWith("./") || text.startsWith("../") };
}

type Index = {
  byPath: Map<string, string>;
  bySuffix: Map<string, string[]>;
  byAlias: Map<string, string[]>;
};

function pushTo(map: Map<string, string[]>, key: string, path: string) {
  const list = map.get(key);
  if (list) list.push(path);
  else map.set(key, [path]);
}

function buildIndex(notes: RawNote[]): Index {
  const index: Index = { byPath: new Map(), bySuffix: new Map(), byAlias: new Map() };
  for (const note of notes) {
    const path = note.path;
    index.byPath.set(lower(path), path);
    const segments = path.split("/");
    for (let i = 0; i < segments.length; i += 1) pushTo(index.bySuffix, lower(segments.slice(i).join("/")), path);
    for (const alias of strings(note.frontmatter?.aliases)) {
      if (lower(alias)) pushTo(index.byAlias, lower(alias), path);
    }
  }
  // Sort each candidate list once (shortest path, then lexicographic) so picking is a linear scan,
  // not a sort per link: vaults with thousands of `index`/`README` notes would otherwise stall.
  const byLength = (a: string, b: string) => a.length - b.length || compare(a, b);
  for (const list of index.bySuffix.values()) list.sort(byLength);
  for (const list of index.byAlias.values()) list.sort(byLength);
  return index;
}

/** Same-folder candidate first, else the shortest path; lists arrive pre-sorted by buildIndex. */
function pickBest(candidates: string[], sourceFolder: string): string {
  return candidates.find((path) => folderOf(path) === sourceFolder) ?? candidates[0];
}

function resolveLink(raw: unknown, sourcePath: string, index: Index): string | null {
  const cleaned = cleanTarget(raw);
  if (!cleaned) return null;
  const sourceFolder = folderOf(sourcePath);
  const key = lower(cleaned.target);

  if (cleaned.relative) {
    const joined = normalizePath(sourceFolder, key);
    return joined ? (index.byPath.get(lower(joined)) ?? null) : null;
  }

  const exact = index.byPath.get(key);
  if (exact) return exact;

  const relative = normalizePath(sourceFolder, key);
  // The index is lowercase; the source folder keeps its original case.
  const relativeHit = relative ? index.byPath.get(lower(relative)) : undefined;
  if (relativeHit) return relativeHit;

  const suffixed = index.bySuffix.get(key.replace(/^\/+/, ""));
  if (suffixed?.length) return pickBest(suffixed, sourceFolder);

  const aliased = index.byAlias.get(key);
  if (aliased?.length) return pickBest(aliased, sourceFolder);
  return null;
}

/** Agents from an activity feed live in their own cluster, like the console's fleet district. */
const FLEET_COMMUNITY = -1;

export function buildMarkdownGraph(notes: RawNote[], now: number = Date.now(), activity: ActivityFeed | null = null): MapaGraph {
  const clock = Number.isFinite(now) ? now : Date.now();
  const unique = new Map<string, RawNote>();
  for (const note of Array.isArray(notes) ? notes : []) {
    if (!note || typeof note.path !== "string" || !note.path) continue;
    const frontmatter = note.frontmatter && typeof note.frontmatter === "object" ? note.frontmatter : {};
    const clean: RawNote = { ...note, frontmatter, links: Array.isArray(note.links) ? note.links : [] };
    if (!unique.has(clean.path)) unique.set(clean.path, clean);
  }
  const sorted = [...unique.values()].sort((a, b) => compare(a.path, b.path));
  const index = buildIndex(sorted);

  const neighbors = new Map<string, Set<string>>(sorted.map((note) => [note.path, new Set<string>()]));
  const pairs = new Set<string>();
  const links: MapaLink[] = [];
  // Resolution depends only on the raw link and the source folder; repeated links hit the cache.
  const resolved = new Map<string, string | null>();
  for (const note of sorted) {
    const folder = folderOf(note.path);
    for (const raw of note.links) {
      const cacheKey = `${folder}\0${typeof raw === "string" ? raw : ""}`;
      let target = resolved.get(cacheKey);
      if (target === undefined) { target = resolveLink(raw, note.path, index); resolved.set(cacheKey, target); }
      if (!target || target === note.path) continue;
      const [source, other] = note.path < target ? [note.path, target] : [target, note.path];
      neighbors.get(source)?.add(other);
      neighbors.get(other)?.add(source);
      const pair = JSON.stringify([source, other]);
      if (pairs.has(pair)) continue;
      pairs.add(pair);
      links.push({ source, target: other, kind: "wikilink" });
    }
  }
  links.sort((a, b) => compare(a.source, b.source) || compare(a.target, b.target));

  const community = detectCommunities(sorted.map((note) => note.path), links);
  const byType: Record<string, number> = {};
  const nodes: MapaNode[] = sorted.map((note) => {
    const type = noteType(note.frontmatter);
    byType[type] = (byType[type] ?? 0) + 1;
    const createdAt = validDate(note.frontmatter.created) ?? timestamp(note.fileCreatedAt);
    const updatedAt = timestamp(note.fileUpdatedAt) ?? createdAt;
    return {
      id: note.path,
      kind: "note",
      type,
      title: typeof note.title === "string" && note.title ? note.title : baseName(note.path),
      summary: "",
      aliases: strings(note.frontmatter.aliases),
      domains: [],
      entities: [],
      categories: [],
      createdAt,
      updatedAt,
      recency: recencyOf(updatedAt, clock),
      archived: false,
      degree: neighbors.get(note.path)?.size ?? 0,
      usage: 0,
      community: community.get(note.path) ?? 0,
    };
  });

  const agentHealth: Record<AgentHealth, number> = { ok: 0, fail: 0, paused: 0, idle: 0, unknown: 0 };
  const events: MapaEvent[] = [];
  if (activity) {
    // Feeds reference notes by the hash of their file name; the first path (sorted) wins a collision.
    const byRef = new Map<string, string>();
    for (const note of sorted) {
      const ref = activityRef(baseName(note.path));
      if (!byRef.has(ref)) byRef.set(ref, note.path);
    }
    const agentIds = new Map<string, string>();
    for (const agent of activity.agents) {
      const id = `agent:${agent.ref}`;
      if (agentIds.has(agent.ref)) continue;
      agentIds.set(agent.ref, id);
      const linked = [...new Set(agent.notes.map((ref) => byRef.get(ref)).filter((path): path is string => !!path))];
      for (const path of linked) links.push({ source: id, target: path, kind: "agent" });
      agentHealth[agent.health] += 1;
      nodes.push({
        id, kind: "agent", type: "launchd", title: "", summary: "", aliases: [], domains: [], entities: [], categories: ["agentes"],
        createdAt: null, updatedAt: agent.updatedAt, recency: recencyOf(agent.updatedAt, clock), archived: false,
        degree: linked.length, usage: 0, community: FLEET_COMMUNITY, health: agent.health,
      });
    }
    for (const event of activity.events) {
      const nodeIds = [...new Set(event.refs.map((ref) => byRef.get(ref) ?? agentIds.get(ref)).filter((id): id is string => !!id))];
      events.push({ ts: event.ts, kind: event.kind, label: "", nodeIds });
    }
    events.sort((a, b) => compare(a.ts, b.ts) || compare(a.kind, b.kind));
  }

  const sizes = new Map<number, number>();
  for (const node of nodes) sizes.set(node.community, (sizes.get(node.community) ?? 0) + 1);
  const communities: MapaCommunity[] = [...sizes.entries()].sort((a, b) => a[0] - b[0]).map(([id, size]) => ({ id, label: "", size }));

  return {
    generatedAt: new Date(clock).toISOString(),
    nodes,
    links,
    communities,
    events,
    stats: {
      notes: sorted.length,
      archived: 0,
      agents: nodes.length - sorted.length,
      events: events.length,
      links: links.length,
      byType,
      agentHealth,
      bulkUpdateDates: [],
    },
    warnings: [],
  };
}
