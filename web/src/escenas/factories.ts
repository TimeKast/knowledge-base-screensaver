import type { ProtectorSceneId } from "../protector/scenes";
import type { SceneFactory } from "./scene";

/** Lazy scene loaders, shared by the screensaver host and the Mapa's view toggle. */
export const SCENE_FACTORIES: Record<ProtectorSceneId, () => Promise<SceneFactory>> = {
  mapa: () => import("./scene-mapa").then((m) => m.createMapaScene),
  ciudad: () => import("./scene-ciudad").then((m) => m.createCiudadScene),
  tunel: () => import("./scene-tunel").then((m) => m.createTunelScene),
};
