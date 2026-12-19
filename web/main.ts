/**
 * Standalone entry of the Knowledge Base screensaver ("folder" mode). Loaded from the .saver bundle
 * over file://; the Swift host scans the user's notes folder and calls `window.kbSetNotes`. Everything
 * stays on this Mac: notes are turned into a graph in memory and the scenes draw no text.
 */
import { SCENE_FACTORIES } from "./src/escenas/factories";
import type { ProtectorScene } from "./src/escenas/scene";
import { parseActivityFeed } from "./src/notas/activity";
import { buildMarkdownGraph, type RawNote } from "./src/notas/markdown-graph";
import { MAPA_BACKGROUND } from "./src/mapa/palette";
import { FADE_IN_MS } from "./src/protector/tempo";
import { parseScene } from "./src/protector/scenes";

type HostMessage = "no-folder" | "no-access" | "empty";

declare global {
  interface Window {
    kbSetNotes(notes: RawNote[], activity?: unknown): Promise<void>;
    kbShowMessage(kind: HostMessage): void;
  }
}

const MESSAGES: Record<HostMessage, string> = {
  "no-folder": "Elige tu carpeta de notas en Ajustes del Sistema → Protector de pantalla → Opciones…",
  "no-access": "No pude abrir tu carpeta de notas. Vuelve a elegirla en Opciones…",
  empty: "Tu carpeta no tiene notas en Markdown (.md) todavía.",
};

const params = new URLSearchParams(location.search);
const sceneId = parseScene(params.get("escena"));
const preview = params.get("preview") === "1";

document.documentElement.style.cssText = `background:${MAPA_BACKGROUND};height:100%`;
document.body.style.cssText = "margin:0;height:100%;overflow:hidden;cursor:none";
const container = document.createElement("div");
container.style.cssText = "position:fixed;inset:0";
const veil = document.createElement("div");
veil.style.cssText = `position:fixed;inset:0;background:#000;pointer-events:none;transition:opacity ${FADE_IN_MS}ms ease`;
const message = document.createElement("p");
message.style.cssText = "position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);margin:0;max-width:32em;"
  + "font:15px/1.5 -apple-system,system-ui,sans-serif;color:rgba(255,255,255,.55);text-align:center;"
  + "opacity:0;transition:opacity 1200ms ease";
document.body.append(container, veil, message);

let scene: ProtectorScene | null = null;
let mounting: Promise<void> | null = null;

window.kbShowMessage = (kind) => {
  // The thumbnail in System Settings is tiny: keep it dark rather than shrinking the copy.
  if (preview) return;
  message.textContent = MESSAGES[kind] ?? "";
  message.style.opacity = "1";
};

window.kbSetNotes = async (notes, activity) => {
  // The feed is optional and untrusted: parseActivityFeed drops anything malformed.
  const graph = buildMarkdownGraph(Array.isArray(notes) ? notes : [], Date.now(), parseActivityFeed(activity));
  if (!graph.nodes.length) { window.kbShowMessage("empty"); return; }
  message.style.opacity = "0";
  if (scene) { scene.updateGraph(graph); return; }
  if (mounting) {
    await mounting;
    // `scene` was set by the mount we awaited; TS cannot see that across the await.
    (scene as ProtectorScene | null)?.updateGraph(graph);
    return;
  }
  mounting = (async () => {
    const factory = await SCENE_FACTORIES[sceneId]();
    scene = await factory(container, graph, { preview });
    // Not requestAnimationFrame: hosts that report the page as hidden may never run it.
    setTimeout(() => { veil.style.opacity = "0"; }, 50);
    document.documentElement.dataset.protectorState = "ready";
  })();
  try { await mounting; } catch (error) {
    // Let the next refresh try again instead of awaiting a rejected promise forever.
    mounting = null;
    document.documentElement.dataset.protectorState = `scene-error: ${error instanceof Error ? error.message : String(error)}`;
  }
};

document.documentElement.dataset.protectorState = "waiting-notes";
