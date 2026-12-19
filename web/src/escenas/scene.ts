import type { MapaGraph } from "../mapa/types";

/**
 * Contract every Protector scene implements. A scene owns its renderer inside `container`
 * (full-bleed, no UI, no pointer interaction) and animates on its own requestAnimationFrame loop.
 *
 * Privacy: the screensaver is visible to anyone in the room. Scenes NEVER render node titles,
 * summaries, aliases or entity names. Allowed text: note types, dates, counts, short hex ids.
 */
export type SceneOptions = {
  /** Tiny System Settings thumbnail: lowest cost, still pretty. */
  preview: boolean;
};

export interface ProtectorScene {
  /** Swap in fresh data without a hard cut (rebuild is fine if it fades). */
  updateGraph(graph: MapaGraph): void;
  /** Pause/resume the render loop (page hidden, screensaver stopping). */
  setPaused(paused: boolean): void;
  destroy(): void;
}

export type SceneFactory = (container: HTMLElement, graph: MapaGraph, options: SceneOptions) => Promise<ProtectorScene>;
