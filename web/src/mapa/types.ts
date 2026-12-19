/**
 * Shared shapes of the local "Mapa" graph (KB personal + agents + recent work).
 * Only plain JSON crosses the API boundary: no secrets, no note bodies, no prompts.
 */

export type KbNoteType = "gotcha" | "pattern" | "decision" | "runbook" | "reference" | "entity" | "map";
export type MapaNodeKind = "note" | "agent" | "event";
export type AgentHealth = "ok" | "fail" | "paused" | "idle" | "unknown";
export type MapaCategory = "personal" | "clientes" | "infra" | "finanzas" | "agentes";

export type AgentSource =
  | "launchd"
  | "hermes-gateway"
  | "hermes-profile"
  | "hermes-cron"
  | "claude-scheduled"
  | "codex-automation";

export type MapaNode = {
  id: string;
  kind: MapaNodeKind;
  /** KB note type, agent source family, or event family. Drives "color by type". */
  type: string;
  title: string;
  summary: string;
  aliases: string[];
  domains: string[];
  entities: string[];
  categories: MapaCategory[];
  /** ISO date (YYYY-MM-DD) or timestamp of the first time this node existed, when known. */
  createdAt: string | null;
  /** ISO date or timestamp of the latest meaningful change/run. */
  updatedAt: string | null;
  /** 0..1, 1 = changed today. 0 when outside the recency window. */
  recency: number;
  archived: boolean;
  degree: number;
  usage: number;
  community: number;
  /** Agents only. */
  health?: AgentHealth;
  /** Agents only: short human status ("corriendo · pid 123", "último exit 1"). */
  statusLine?: string;
  source?: AgentSource;
};

export type MapaLink = { source: string; target: string; kind: "wikilink" | "entity" | "agent" | "event" | "fleet" };

export type MapaCommunity = { id: number; label: string; size: number };

export type MapaEvent = {
  /** ISO timestamp. */
  ts: string;
  kind: "kb-created" | "kb-commit" | "receipt" | "bitacora" | "agent-run";
  label: string;
  nodeIds: string[];
};

export type MapaGraph = {
  generatedAt: string;
  nodes: MapaNode[];
  links: MapaLink[];
  communities: MapaCommunity[];
  events: MapaEvent[];
  stats: {
    notes: number;
    archived: number;
    agents: number;
    events: number;
    links: number;
    byType: Record<string, number>;
    agentHealth: Record<AgentHealth, number>;
    bulkUpdateDates: string[];
  };
  warnings: string[];
};

export type MapaAgentStatus = Pick<MapaNode, "id" | "health" | "statusLine" | "updatedAt">;

export type MapaNodeDetail = {
  id: string;
  kind: MapaNodeKind;
  title: string;
  /** Repo/home-relative paths only (never absolute secrets paths). */
  paths: string[];
  facts: { label: string; value: string }[];
  /** Sanitized last lines of the relevant logs (secret-shaped content redacted). */
  logs: { path: string; modifiedAt: string | null; lines: string[] }[];
  /** Wikilink targets that point to notes not present in the graph. */
  danglingLinks: string[];
};
