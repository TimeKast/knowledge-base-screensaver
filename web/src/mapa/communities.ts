import Graph from "graphology";
import louvain from "graphology-communities-louvain";

/**
 * Community detection (Louvain) over the undirected Mapa graph, deterministic thanks to a seeded
 * RNG so colors do not reshuffle on every refresh. Communities are renumbered by size (0 = the
 * biggest), which is how the palette assigns its most distinct colors.
 */

/** Tuned on the real KB (2026-10-04): ~20 communities of ≥5 nodes, modularity ≈ 0.41. */
export const MAPA_LOUVAIN_RESOLUTION = 2;
const LOUVAIN_SEED = 20261004;

/** mulberry32 — tiny deterministic PRNG. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function detectCommunities(nodeIds: string[], links: { source: string; target: string }[]): Map<string, number> {
  const graph = new Graph({ type: "undirected", multi: false, allowSelfLoops: false });
  for (const id of nodeIds) graph.mergeNode(id);
  for (const link of links) {
    if (link.source === link.target || !graph.hasNode(link.source) || !graph.hasNode(link.target)) continue;
    if (graph.hasEdge(link.source, link.target)) {
      graph.updateEdgeAttribute(link.source, link.target, "weight", (weight: number | undefined) => (weight || 1) + 1);
    } else {
      graph.addEdge(link.source, link.target, { weight: 1 });
    }
  }
  const raw = graph.size
    ? louvain(graph, { resolution: MAPA_LOUVAIN_RESOLUTION, rng: seededRandom(LOUVAIN_SEED), getEdgeWeight: "weight" })
    : Object.fromEntries(nodeIds.map((id, index) => [id, index]));

  const sizes = new Map<number, number>();
  for (const community of Object.values(raw)) sizes.set(community, (sizes.get(community) || 0) + 1);
  const order = [...sizes.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([community]) => community);
  const renumber = new Map(order.map((community, index) => [community, index]));
  return new Map(Object.entries(raw).map(([id, community]) => [id, renumber.get(community) ?? 0]));
}
