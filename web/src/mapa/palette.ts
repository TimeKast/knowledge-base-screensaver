/**
 * Mapa color system (client-safe constants). The community palette is Tableau 20 — the same
 * family Graphify uses for its communities — ordered so the biggest communities get the most
 * distinct hues on the dark field.
 */

export const MAPA_BACKGROUND = "#0b0b16";

export const COMMUNITY_COLORS = [
  "#4E79A7", "#F28E2B", "#E15759", "#76B7B2", "#59A14F",
  "#EDC948", "#B07AA1", "#FF9DA7", "#9C755F", "#BAB0AC",
  "#A0CBE8", "#FFBE7D", "#FF9D9A", "#86BCB6", "#8CD17D",
  "#F1CE63", "#D4A6C8", "#FABFD2", "#D7B5A6", "#79706E",
] as const;

export const TYPE_COLORS: Record<string, string> = {
  gotcha: "#E15759",
  pattern: "#4E79A7",
  decision: "#EDC948",
  runbook: "#59A14F",
  reference: "#76B7B2",
  entity: "#F28E2B",
  map: "#E9E7F5",
  recibo: "#B07AA1",
  bitacora: "#FF9DA7",
  launchd: "#A0CBE8",
  hermes: "#8CD17D",
  cron: "#86BCB6",
  claude: "#FFBE7D",
  codex: "#D4A6C8",
};

export const TYPE_LABELS: Record<string, string> = {
  gotcha: "Gotcha",
  pattern: "Patrón",
  decision: "Decisión",
  runbook: "Runbook",
  reference: "Referencia",
  entity: "Entidad",
  map: "Mapa",
  recibo: "Recibo",
  bitacora: "Bitácora",
  launchd: "LaunchAgent",
  hermes: "Hermes",
  cron: "Cron Hermes",
  claude: "Tarea Claude",
  codex: "Codex",
};

export const HEALTH_COLORS = {
  ok: "#34D399",
  idle: "#4FB98F",
  fail: "#F43F5E",
  paused: "#6B7280",
  unknown: "#9CA3AF",
} as const;

export const HEALTH_LABELS = {
  ok: "Sano",
  idle: "En espera",
  fail: "Falla",
  paused: "En pausa",
  unknown: "Sin dato",
} as const;

export const CATEGORY_LABELS = {
  personal: "Personal",
  clientes: "Clientes",
  infra: "Infra",
  finanzas: "Finanzas",
  agentes: "Agentes",
} as const;

export function communityColor(community: number): string {
  return COMMUNITY_COLORS[((community % COMMUNITY_COLORS.length) + COMMUNITY_COLORS.length) % COMMUNITY_COLORS.length];
}

/** `#rrggbb` → `rgba(r,g,b,a)`. */
export function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace("#", "");
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}
