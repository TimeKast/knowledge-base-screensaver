import assert from "node:assert/strict";
import test from "node:test";

import { ACTIVITY_LIMITS, activityRef, parseActivityFeed } from "../web/src/notas/activity";
import { buildActivityFeed } from "../web/src/notas/feed-from-mapa";
import { buildMarkdownGraph, type RawNote } from "../web/src/notas/markdown-graph";
import { buildCityLayout } from "../web/src/protector/ciudad-layout";
import { buildTimeline } from "../web/src/protector/tunel-timeline";
import type { MapaGraph, MapaNode } from "../web/src/mapa/types";

const note = (path: string): RawNote => ({ path, title: path, frontmatter: { created: "2026-09-01" }, links: [], fileCreatedAt: null, fileUpdatedAt: null });

function consoleNode(id: string, kind: MapaNode["kind"], extra: Partial<MapaNode> = {}): MapaNode {
  return { id, kind, type: kind === "agent" ? "launchd" : "gotcha", title: `SECRET ${id}`, summary: "SECRET", aliases: [], domains: [],
    entities: [], categories: [], createdAt: null, updatedAt: "2026-10-09T10:00:00Z", recency: 1, archived: false, degree: 1,
    usage: 0, community: 0, ...extra };
}

function consoleGraph(): MapaGraph {
  const nodes = [consoleNode("garantias-acfin", "note"), consoleNode("vault-adopt", "note"),
    consoleNode("launchd:com.timekast.bot", "agent", { health: "fail" }), consoleNode("hermes:bob-whatsapp", "agent", { health: "ok" })];
  return {
    generatedAt: "2026-10-09T00:00:00Z", nodes, communities: [], warnings: [],
    links: [{ source: "launchd:com.timekast.bot", target: "garantias-acfin", kind: "agent" }],
    events: [
      { ts: "2026-10-08T09:00:00Z", kind: "kb-commit", label: "SECRET commit", nodeIds: ["garantias-acfin", "vault-adopt"] },
      { ts: "2026-10-09T09:00:00Z", kind: "agent-run", label: "SECRET run", nodeIds: ["hermes:bob-whatsapp"] },
    ],
    stats: { notes: 2, archived: 0, agents: 2, events: 2, links: 1, byType: {}, agentHealth: { ok: 1, fail: 1, paused: 0, idle: 0, unknown: 0 }, bulkUpdateDates: [] },
  };
}

test("activityRef is a stable 64-bit hex of the lowercased base name, folder and .md ignored", () => {
  assert.match(activityRef("garantias-acfin"), /^[0-9a-f]{16}$/);
  assert.equal(activityRef("notes/Garantias-ACFIN.md"), activityRef("garantias-acfin"));
  assert.notEqual(activityRef("a"), activityRef("b"));
});

test("the producer feed carries no names, only refs, health, times and kinds", () => {
  const feed = buildActivityFeed(consoleGraph(), Date.UTC(2026, 9, 9));
  const text = JSON.stringify(feed);
  for (const secret of ["SECRET", "garantias", "vault", "bob-whatsapp", "com.timekast"]) assert.ok(!text.includes(secret), secret);
  assert.equal(feed.agents.length, 2);
  assert.deepEqual(feed.agents.find((a) => a.health === "fail")?.notes, [activityRef("garantias-acfin")]);
  assert.equal(feed.events[0].kind, "agent-run", "newest event first");
});

test("the screensaver rebuilds agents, their links and events on top of the folder notes", () => {
  const feed = parseActivityFeed(JSON.parse(JSON.stringify(buildActivityFeed(consoleGraph()))));
  assert.ok(feed);
  const graph = buildMarkdownGraph([note("notes/garantias-acfin"), note("notes/vault-adopt"), note("notes/otra")], Date.UTC(2026, 9, 9), feed);
  const agents = graph.nodes.filter((n) => n.kind === "agent");
  assert.equal(agents.length, 2);
  assert.deepEqual(graph.stats.agentHealth, { ok: 1, fail: 1, paused: 0, idle: 0, unknown: 0 });
  assert.equal(graph.stats.notes, 3);
  const failing = agents.find((a) => a.health === "fail")!;
  assert.ok(graph.links.some((l) => l.kind === "agent" && l.source === failing.id && l.target === "notes/garantias-acfin"));
  const commit = graph.events.find((e) => e.kind === "kb-commit")!;
  assert.deepEqual(commit.nodeIds, ["notes/garantias-acfin", "notes/vault-adopt"]);
  const run = graph.events.find((e) => e.kind === "agent-run")!;
  assert.deepEqual(run.nodeIds, [agents.find((a) => a.health === "ok")!.id]);
  // The scenes accept it: fleet beacons in the Ciudad, a fleet heartbeat and events in the Túnel.
  assert.equal(buildCityLayout(graph).beacons.length, 2);
  assert.ok(buildTimeline(graph).total >= 4);
});

test("untrusted feeds are validated: wrong version, bad refs, kinds and oversized lists are dropped", () => {
  assert.equal(parseActivityFeed({ version: 2, agents: [], events: [] }), null);
  assert.equal(parseActivityFeed("nope"), null);
  const feed = parseActivityFeed({
    version: 1, generatedAt: "garbage",
    agents: [{ ref: "NOT-A-REF", health: "ok" }, { ref: "0123456789abcdef", health: "exploded", notes: ["x", "fedcba9876543210"] }],
    events: [{ ts: "nope", kind: "kb-commit", refs: [] }, { ts: "2026-10-09T00:00:00Z", kind: "rm -rf", refs: [] },
      ...Array.from({ length: ACTIVITY_LIMITS.events + 10 }, () => ({ ts: "2026-10-09T00:00:00Z", kind: "receipt", refs: [] }))],
  })!;
  assert.deepEqual(feed.agents, [{ ref: "0123456789abcdef", health: "unknown", updatedAt: null, notes: ["fedcba9876543210"] }]);
  assert.equal(feed.events.length, ACTIVITY_LIMITS.events - 2, "the two malformed entries count against the cap, then are dropped");
});

test("without a feed the folder graph is unchanged", () => {
  const notes = [note("a"), note("b")];
  assert.deepEqual(buildMarkdownGraph(notes, 0, null), buildMarkdownGraph(notes, 0));
});
