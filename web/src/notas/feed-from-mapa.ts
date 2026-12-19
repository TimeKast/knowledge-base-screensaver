import type { MapaGraph } from "../mapa/types";
import { ACTIVITY_FEED_VERSION, ACTIVITY_LIMITS, activityRef, type ActivityFeed } from "./activity";

/**
 * Reference producer: turns a Mapa graph (built wherever the agents and the notes are observable)
 * into an anonymized activity feed. A compatible source can reuse it as is.
 * Names never leave: every agent and note becomes its activityRef. Note ids are the KB file names, so
 * the screensaver can match them against its own folder.
 */
export function buildActivityFeed(graph: MapaGraph, now = Date.now()): ActivityFeed {
  const kindOf = new Map(graph.nodes.map((node) => [node.id, node.kind]));
  const notesOf = new Map<string, Set<string>>();
  for (const link of graph.links) {
    for (const [agent, other] of [[link.source, link.target], [link.target, link.source]]) {
      if (kindOf.get(agent) !== "agent" || kindOf.get(other) !== "note") continue;
      const set = notesOf.get(agent) ?? new Set<string>();
      set.add(activityRef(other));
      notesOf.set(agent, set);
    }
  }
  const agents = graph.nodes.filter((node) => node.kind === "agent").slice(0, ACTIVITY_LIMITS.agents).map((node) => ({
    ref: activityRef(node.id),
    health: node.health ?? "unknown",
    updatedAt: node.updatedAt,
    notes: [...(notesOf.get(node.id) ?? [])].slice(0, ACTIVITY_LIMITS.refsPerItem),
  }));
  // Newest events first when trimming: the timeline's recent end is what changes.
  const events = [...graph.events].sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0)).slice(0, ACTIVITY_LIMITS.events)
    .map((event) => ({
      ts: event.ts,
      kind: event.kind,
      refs: [...new Set(event.nodeIds.filter((id) => kindOf.get(id) === "note" || kindOf.get(id) === "agent").map(activityRef))]
        .slice(0, ACTIVITY_LIMITS.refsPerItem),
    }));
  return { version: ACTIVITY_FEED_VERSION, generatedAt: new Date(now).toISOString(), agents, events };
}
