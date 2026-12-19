import assert from "node:assert/strict";
import test from "node:test";

import { buildMarkdownGraph, type RawNote } from "../web/src/notas/markdown-graph";
import { buildCityLayout } from "../web/src/protector/ciudad-layout";
import { buildTimeline } from "../web/src/protector/tunel-timeline";

const NOW = Date.parse("2026-10-08T12:00:00Z");

function raw(path: string, links: string[] = [], extra: Partial<RawNote> = {}): RawNote {
  return {
    path, title: path.split("/").pop() ?? path, frontmatter: {}, links,
    fileCreatedAt: "2026-09-01T00:00:00Z", fileUpdatedAt: "2026-10-01T00:00:00Z", ...extra,
  };
}

const pairs = (notes: RawNote[]) => buildMarkdownGraph(notes, NOW).links.map((l) => `${l.source}>${l.target}`);

test("exact full path, case-insensitive and trimmed", () => {
  assert.deepEqual(pairs([raw("a", ["  IDEAS/second brain "]), raw("ideas/Second Brain")]), ["a>ideas/Second Brain"]);
});

test("path relative to the source folder wins over a distant base name", () => {
  const notes = [raw("x/src", ["sub/target"]), raw("x/sub/target"), raw("other/target")];
  assert.deepEqual(pairs(notes), ["x/src>x/sub/target"]);
});

test("unique base-name match", () => {
  assert.deepEqual(pairs([raw("a/src", ["Deep"]), raw("b/c/deep")]), ["a/src>b/c/deep"]);
});

test("ambiguous base name: same folder first, then shortest path, then lexicographic", () => {
  assert.deepEqual(pairs([raw("a/src", ["N"]), raw("a/N"), raw("b/N")]), ["a/N>a/src"]);
  assert.deepEqual(pairs([raw("src", ["N"]), raw("z/N"), raw("a/b/N")]), ["src>z/N"]);
  assert.deepEqual(pairs([raw("src", ["N"]), raw("b/N"), raw("a/N")]), ["a/N>src"]);
});

test("frontmatter alias match, after path and base-name matches", () => {
  const notes = [raw("src", ["Brain"]), raw("ideas/Second", [], { frontmatter: { aliases: ["Brain"] } })];
  assert.deepEqual(pairs(notes), ["ideas/Second>src"]);
  const withName = [...notes, raw("Brain")];
  assert.deepEqual(pairs(withName), ["Brain>src"]);
});

test("alias and heading/block parts are stripped", () => {
  const notes = [raw("a", ["T|shown", "T#Heading", "T^block", "T#H|x"]), raw("T")];
  const graph = buildMarkdownGraph(notes, NOW);
  assert.equal(graph.links.length, 1);
  assert.equal(graph.nodes.find((n) => n.id === "T")?.degree, 1);
});

test("markdown hrefs: relative, decoded, .md dropped", () => {
  const notes = [raw("a/b/src", ["../x/Other.md", "./Sib%20Note.md", "../../top.md", "../../../up.md"]), raw("a/x/Other"), raw("a/b/Sib Note"), raw("top")];
  assert.deepEqual(pairs(notes), ["a/b/Sib Note>a/b/src", "a/b/src>a/x/Other", "a/b/src>top"]);
});

test("URLs, anchors, unresolved and self links are ignored", () => {
  const notes = [raw("a", ["https://x.com/a", "mailto:a@b.c", "#local", "Missing", "a", "A.md", "", "   "]), raw("b")];
  const graph = buildMarkdownGraph(notes, NOW);
  assert.deepEqual(graph.links, []);
  assert.ok(graph.nodes.every((n) => n.degree === 0));
});

test("pairs are deduplicated across directions and sorted source < target", () => {
  const graph = buildMarkdownGraph([raw("b", ["a", "a|x", "a.md"]), raw("a", ["b"])], NOW);
  assert.deepEqual(graph.links, [{ source: "a", target: "b", kind: "wikilink" }]);
  assert.equal(graph.stats.links, 1);
});

test("degree counts distinct neighbors undirected", () => {
  const graph = buildMarkdownGraph([raw("hub", ["a", "b"]), raw("a", ["hub"]), raw("b"), raw("c", ["hub"])], NOW);
  const degree = (id: string) => graph.nodes.find((n) => n.id === id)?.degree;
  assert.equal(degree("hub"), 3);
  assert.equal(degree("a"), 1);
  assert.equal(degree("c"), 1);
});

test("node fields", () => {
  const graph = buildMarkdownGraph([raw("a/Note", [], { title: "My Note", frontmatter: { aliases: ["N"] } })], NOW);
  assert.deepEqual(graph.nodes[0], {
    id: "a/Note", kind: "note", type: "reference", title: "My Note", summary: "", aliases: ["N"], domains: [], entities: [], categories: [],
    createdAt: "2026-09-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z", recency: graph.nodes[0].recency, archived: false, degree: 0, usage: 0, community: 0,
  });
  assert.equal(graph.generatedAt, "2026-10-08T12:00:00.000Z");
  assert.deepEqual(graph.events, []);
  assert.deepEqual(graph.warnings, []);
  assert.deepEqual(graph.stats.agentHealth, { ok: 0, fail: 0, paused: 0, idle: 0, unknown: 0 });
});

test("type rules: frontmatter type, then first matching tag, else reference", () => {
  const type = (frontmatter: RawNote["frontmatter"]) => buildMarkdownGraph([raw("a", [], { frontmatter })], NOW).nodes[0].type;
  assert.equal(type({ type: "Decision" }), "decision");
  assert.equal(type({ type: "bogus", tags: ["x", "#Runbook", "gotcha"] }), "runbook");
  assert.equal(type({ tags: ["pattern", "map"] }), "pattern");
  assert.equal(type({ type: "note", tags: ["misc"] }), "reference");
  assert.equal(type({}), "reference");
  const graph = buildMarkdownGraph([raw("a", [], { frontmatter: { type: "map" } }), raw("b"), raw("c")], NOW);
  assert.deepEqual(graph.stats.byType, { map: 1, reference: 2 });
});

test("createdAt / updatedAt / recency", () => {
  const one = (extra: Partial<RawNote>) => buildMarkdownGraph([raw("a", [], extra)], NOW).nodes[0];
  assert.equal(one({ frontmatter: { created: "2026-05-04" } }).createdAt, "2026-05-04");
  assert.equal(one({ frontmatter: { created: "2026-05-04T10:00:00Z" } }).createdAt, "2026-05-04T10:00:00Z");
  assert.equal(one({ frontmatter: { created: "2026-13-45" } }).createdAt, "2026-09-01T00:00:00Z");
  assert.equal(one({ frontmatter: { created: "yesterday" }, fileCreatedAt: null }).createdAt, null);
  assert.equal(one({ fileUpdatedAt: null }).updatedAt, "2026-09-01T00:00:00Z");
  assert.equal(one({ fileUpdatedAt: null, fileCreatedAt: null }).updatedAt, null);
  assert.equal(one({ fileUpdatedAt: null, fileCreatedAt: null }).recency, 0);
  assert.equal(one({ fileUpdatedAt: "2026-10-08T12:00:00Z" }).recency, 1);
  assert.equal(one({ fileUpdatedAt: "2026-10-23T12:00:00Z" }).recency, 1);
  assert.ok(Math.abs(one({ fileUpdatedAt: "2026-09-23T12:00:00Z" }).recency - 0.5) < 1e-9);
  assert.equal(one({ fileUpdatedAt: "2026-08-01T00:00:00Z" }).recency, 0);
  assert.equal(one({ fileUpdatedAt: "garbage" }).recency, 0);
});

function generated(count: number): RawNote[] {
  const types = ["gotcha", "pattern", "decision", "runbook", "reference", "entity", "map"];
  return Array.from({ length: count }, (_, i) => {
    const group = i % 6;
    const links = [`g${group}/n${(i + 6) % count}`, `n${(i * 7) % count}`, `g${group}/n${(i + 12) % count}.md`, "https://example.com"];
    const day = String((i % 28) + 1).padStart(2, "0");
    return raw(`g${group}/n${i}`, links, {
      frontmatter: { type: types[i % types.length], created: `2026-0${(i % 9) + 1}-${day}` },
      fileUpdatedAt: new Date(NOW - i * 3 * 86_400_000).toISOString(),
    });
  });
}

test("deterministic under shuffled input", () => {
  const notes = generated(60);
  const shuffled = [...notes].reverse().sort((a, b) => (a.path.length % 5) - (b.path.length % 5));
  assert.deepEqual(buildMarkdownGraph(notes, NOW), buildMarkdownGraph(shuffled, NOW));
});

test("every note gets a community and community sizes add up", () => {
  const graph = buildMarkdownGraph(generated(80), NOW);
  const ids = new Set(graph.communities.map((c) => c.id));
  assert.ok(graph.nodes.every((n) => Number.isInteger(n.community) && ids.has(n.community)));
  assert.equal(graph.communities.reduce((sum, c) => sum + c.size, 0), 80);
  assert.ok(graph.communities.every((c) => c.label === ""));
  assert.equal(buildMarkdownGraph([raw("solo")], NOW).nodes[0].community, 0);
});

test("does not throw on garbage input", () => {
  assert.equal(buildMarkdownGraph([], NOW).nodes.length, 0);
  const garbage = [
    { path: "g1" }, { path: "g2", links: "nope", frontmatter: null }, null, { path: "" },
    { path: "g3", title: 5, links: [null, 3, "%E0%A4%A", "../../../x", "//", "|"], frontmatter: { aliases: [1, "ok"], tags: "x", created: 7 }, fileCreatedAt: 3 },
    raw("g1"),
  ] as unknown as RawNote[];
  const graph = buildMarkdownGraph(garbage, Number.NaN);
  assert.deepEqual(graph.nodes.map((n) => n.id), ["g1", "g2", "g3"]);
  assert.equal(graph.nodes[2].title, "g3");
});

test("city layout and tunnel timeline run on a ~150-note graph", () => {
  const graph = buildMarkdownGraph(generated(150), NOW);
  assert.equal(graph.nodes.length, 150);
  assert.ok(graph.links.length > 100);
  const city = buildCityLayout(graph);
  assert.ok(city.towers.length > 0);
  const timeline = buildTimeline(graph);
  assert.ok(timeline.threads.length > 0);
  assert.ok(timeline.slices.length > 0);
});

test("relative links resolve inside folders whose names have capitals", () => {
  const notes = [
    { path: "Ideas/Second Brain", title: "", frontmatter: {}, links: ["./Zettel.md", "Sub/Deep"], fileCreatedAt: null, fileUpdatedAt: null },
    { path: "Ideas/Zettel", title: "", frontmatter: {}, links: [], fileCreatedAt: null, fileUpdatedAt: null },
    { path: "Ideas/Sub/Deep", title: "", frontmatter: {}, links: [], fileCreatedAt: null, fileUpdatedAt: null },
    { path: "Other/Sub/Deep", title: "", frontmatter: {}, links: [], fileCreatedAt: null, fileUpdatedAt: null },
  ];
  const graph = buildMarkdownGraph(notes, Date.UTC(2026, 9, 8));
  assert.deepEqual(graph.links.map((l) => [l.source, l.target]),
    [["Ideas/Second Brain", "Ideas/Sub/Deep"], ["Ideas/Second Brain", "Ideas/Zettel"]]);
});
