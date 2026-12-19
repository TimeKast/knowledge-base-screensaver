/**
 * Scene catalogue of the Protector (screensaver). Pure and client-safe: the native .saver asks for
 * `/protector?escena=<id>` per monitor, ordered left → right.
 */

export const PROTECTOR_SCENES = ["ciudad", "mapa", "tunel"] as const;
export type ProtectorSceneId = (typeof PROTECTOR_SCENES)[number];

export const DEFAULT_SCENE: ProtectorSceneId = "mapa";

export function parseScene(value: string | string[] | undefined | null): ProtectorSceneId {
  const raw = Array.isArray(value) ? value[0] : value;
  return (PROTECTOR_SCENES as readonly string[]).includes(raw ?? "") ? (raw as ProtectorSceneId) : DEFAULT_SCENE;
}

/** Scene for the monitor at `index` (0 = leftmost) of `count` monitors. One monitor → the Mapa. */
export function sceneForScreen(index: number, count: number): ProtectorSceneId {
  if (count <= 1) return DEFAULT_SCENE;
  if (count === 2) return index === 0 ? "mapa" : "tunel";
  return PROTECTOR_SCENES[((index % PROTECTOR_SCENES.length) + PROTECTOR_SCENES.length) % PROTECTOR_SCENES.length];
}
