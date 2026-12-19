import type { PerspectiveCamera } from "three";

import { BREATH_S, CAMERA_LOOP_S, FADE_IN_MS, MAX_CAMERA_SPEED, MAX_PIXEL_RATIO, PREVIEW_PIXEL_RATIO, breathe } from "../protector/tempo";
import { clampStep, cloudBounds, ease, positionAt, targetAt, topCommunityCentroids, type CloudBounds, type Vec3 } from "../protector/mapa-camera";
import { HEALTH_COLORS, MAPA_BACKGROUND, communityColor } from "../mapa/palette";
import type { MapaGraph, MapaLink, MapaNode } from "../mapa/types";
import type { ProtectorScene, SceneFactory, SceneOptions } from "./scene";

/**
 * Protector scene "Mapa": the same colored, glowing knowledge graph as /mapa, but the camera floats INSIDE the
 * cloud of dots on a slow closed orbit while the gaze glides between the biggest communities.
 * Privacy: no labels, tooltips or text of any kind are rendered.
 */

type GNode = MapaNode & { x?: number; y?: number; z?: number; __r: number; __phase: number };
type GLink = { source: string | GNode; target: string | GNode; kind: MapaLink["kind"] };
type ThreeModule = typeof import("three");

const FOV = 64;
const FOG_COLOR_HEX = MAPA_BACKGROUND;
/** Fog density so that dots ~1.3 cloud radii away fade to ~15%. */
const FOG_REACH = 1.7;
const LINK_OPACITY = 0.07;
/** Gentle arcs instead of ruler-straight filaments; each link bends around its own axis. */
const LINK_CURVATURE = 0.22;
/** Share of visible note-to-note links that carry a slow "message" mote between the two notes. */
const NOTE_FLOW_SHARE = 0.2;
const NOTE_FLOW_WIDTH = 1.1;
const NOTE_FLOW_SPEED = 0.0012;
const AGENT_FLOW_WIDTH = 1.3;
const AGENT_FLOW_SPEED = 0.0028;
/** Unlit motes: the library default (Lambert at 3x the link opacity) vanishes on the dark background. */
const NOTE_FLOW_OPACITY = 0.55;
const AGENT_FLOW_OPACITY = 0.8;
const AGENT_HALO_SCALE = 3.2;
const NODE_SIZE_BOOST = 0.95;
/** Dot sprite: solid core radius is 0.4 of its half-size, so the sprite scale is r * DOT_SCALE for a core of radius r. */
const DOT_SCALE = 3.4;
/** Nodes fade out between these distances to the camera (shares of the cloud radius). */
const NEAR_FADE_START = 0.05;
const NEAR_FADE_END = 0.22;
const BLOOM = { strength: 0.7, radius: 0.45, threshold: 0.55 };
const BLOOM_PREVIEW = { strength: 0.65, radius: 0.3, threshold: 0.58 };
const WARMUP_TICKS = 140;
const COOLDOWN_MS = 8000;
const BIG_COMMUNITIES = 5;
const STAR_COUNT = 420;
const BOUNDS_EASE_S = 2.5;
const LOOK_EASE_S = 1.8;
const REBUILD_COOLDOWN_MS = 4000;

function srgbToLinearHex(hex: string): string {
  const channel = (offset: number) => {
    const value = parseInt(hex.slice(1 + offset, 3 + offset), 16) / 255;
    const linear = value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    return Math.round(linear * 255).toString(16).padStart(2, "0");
  };
  return `#${channel(0)}${channel(2)}${channel(4)}`;
}

function endpointId(end: string | GNode): string {
  return typeof end === "string" ? end : end.id;
}

function radiusOf(node: MapaNode, maxDegree: number): number {
  if (node.kind === "agent") return 5.2 + Math.min(node.degree, 12) * 0.12;
  if (node.kind === "event") return 3 + Math.min(node.degree, 8) * 0.15;
  return 1.6 + Math.sqrt(node.degree / Math.max(maxDegree, 1)) * 6.5 + Math.min(node.usage, 6) * 0.25;
}

function colorOf(node: MapaNode): string {
  return node.kind === "agent" ? HEALTH_COLORS[node.health || "unknown"] : communityColor(node.community);
}

/** Cheap deterministic 0..1 hash so every node twinkles out of phase. */
function phaseOf(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10000) / 10000;
}

/** Louvain-style pull toward each community's live centroid, so communities read as separate galaxies. */
function communityForce(strength: number) {
  let members: GNode[] = [];
  const force = (alpha: number) => {
    const sums = new Map<number, { x: number; y: number; z: number; n: number }>();
    for (const node of members) {
      const sum = sums.get(node.community) || { x: 0, y: 0, z: 0, n: 0 };
      sum.x += node.x || 0;
      sum.y += node.y || 0;
      sum.z += node.z || 0;
      sum.n += 1;
      sums.set(node.community, sum);
    }
    const k = strength * alpha;
    for (const node of members) {
      const sum = sums.get(node.community);
      if (!sum || sum.n < 3) continue;
      const moving = node as GNode & { vx?: number; vy?: number; vz?: number };
      moving.vx = (moving.vx || 0) + (sum.x / sum.n - (node.x || 0)) * k;
      moving.vy = (moving.vy || 0) + (sum.y / sum.n - (node.y || 0)) * k;
      if (node.z !== undefined) moving.vz = (moving.vz || 0) + (sum.z / sum.n - node.z) * k;
    }
  };
  force.initialize = (nodes: GNode[]) => {
    members = nodes.filter((node) => !node.archived);
  };
  return force;
}

function makeHaloTexture(THREE: ThreeModule) {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, "rgba(255,255,255,0.9)");
  gradient.addColorStop(0.25, "rgba(255,255,255,0.35)");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function makeDotTexture(THREE: ThreeModule) {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, "rgba(255,255,255,1)");
  gradient.addColorStop(0.36, "rgba(255,255,255,1)");
  gradient.addColorStop(0.42, "rgba(255,255,255,0.55)");
  gradient.addColorStop(0.6, "rgba(255,255,255,0.18)");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export const createMapaScene: SceneFactory = async (container: HTMLElement, graph: MapaGraph, options: SceneOptions): Promise<ProtectorScene> => {
  const [{ default: ForceGraph3D }, THREE, { UnrealBloomPass }, { OutputPass }] = await Promise.all([
    import("3d-force-graph"),
    import("three"),
    import("three/examples/jsm/postprocessing/UnrealBloomPass.js"),
    import("three/examples/jsm/postprocessing/OutputPass.js"),
  ]);

  const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  /** Reduced motion keeps the scene alive but at half pace. */
  const pace = reduced ? 0.5 : 1;
  const preview = options.preview;
  const pixelRatio = Math.min(window.devicePixelRatio || 1, preview ? PREVIEW_PIXEL_RATIO : MAX_PIXEL_RATIO);

  const mount = document.createElement("div");
  mount.style.cssText = "position:absolute;inset:0;overflow:hidden;background:" + MAPA_BACKGROUND + ";pointer-events:none";
  container.appendChild(mount);
  const veil = document.createElement("div");
  veil.style.cssText = `position:absolute;inset:0;background:#000;opacity:1;pointer-events:none;transition:opacity ${FADE_IN_MS}ms ease-in-out;z-index:2`;
  mount.appendChild(veil);

  const haloTexture = makeHaloTexture(THREE);
  const dotTexture = makeDotTexture(THREE);

  const linearCache = new Map<string, string>();
  const toLinear = (hex: string) => {
    let value = linearCache.get(hex);
    if (!value) {
      value = srgbToLinearHex(hex);
      linearCache.set(hex, value);
    }
    return value;
  };

  type Twinkle = { node: GNode; material: InstanceType<typeof THREE.SpriteMaterial>; base: number; phase: number };
  type Pulse = { node: GNode; halo: InstanceType<typeof THREE.Sprite>; base: number; phase: number };
  let twinkles: Twinkle[] = [];
  let pulses: Pulse[] = [];
  let haloMaterials: InstanceType<typeof THREE.SpriteMaterial>[] = [];
  type Dot = { node: GNode; material: InstanceType<typeof THREE.SpriteMaterial>; base: number };
  let dots: Dot[] = [];

  let nodes: GNode[] = [];
  let byId = new Map<string, GNode>();

  function prepare(source: MapaGraph, previous: Map<string, GNode>) {
    const maxDegree = source.nodes.reduce((max, node) => Math.max(max, node.degree), 1);
    nodes = source.nodes.map((node) => {
      const old = previous.get(node.id);
      return { ...node, __r: Math.min(radiusOf(node, maxDegree), 6.5) * NODE_SIZE_BOOST, __phase: phaseOf(node.id), x: old?.x, y: old?.y, z: old?.z };
    });
    byId = new Map(nodes.map((node) => [node.id, node]));
    return {
      nodes,
      links: source.links.map((link): GLink => ({ source: link.source, target: link.target, kind: link.kind })),
    };
  }

  function buildObject(node: GNode) {
    const group = new THREE.Group();
    const color = colorOf(node);
    const base = node.archived ? 0.4 : 0.95;
    const material = new THREE.SpriteMaterial({ map: dotTexture, color, transparent: true, opacity: base, depthWrite: false });
    const core = new THREE.Sprite(material);
    core.scale.setScalar(node.__r * DOT_SCALE);
    group.add(core);
    haloMaterials.push(material);
    dots.push({ node, material, base });
    if (node.kind === "agent" || node.recency > 0) {
      const base = node.kind === "agent" ? 0.34 : 0.1 + node.recency * 0.16;
      const material = new THREE.SpriteMaterial({ map: haloTexture, color, transparent: true, opacity: base, depthWrite: false, blending: THREE.AdditiveBlending });
      const halo = new THREE.Sprite(material);
      halo.scale.setScalar(node.__r * (node.kind === "agent" ? AGENT_HALO_SCALE : 2.2 + node.recency * 1.2));
      group.add(halo);
      haloMaterials.push(material);
      if (node.kind === "agent") pulses.push({ node, halo, base: halo.scale.x, phase: node.__phase });
      else twinkles.push({ node, material, base, phase: node.__phase });
    }
    return group;
  }

  const isAgentLink = (link: GLink) => link.kind === "fleet" || link.kind === "agent";
  /** Stable per-link hash: the same links keep their motes across refreshes. */
  const linkPhase = (link: GLink) => phaseOf(`${endpointId(link.source)}>${endpointId(link.target)}`);

  function particlesFor(link: GLink): number {
    if (preview) return 0;
    if (!isAgentLink(link)) return linkVisible(link) && linkPhase(link) < NOTE_FLOW_SHARE ? 1 : 0;
    const source = byId.get(endpointId(link.source));
    const target = byId.get(endpointId(link.target));
    const agent = source?.kind === "agent" ? source : target?.kind === "agent" ? target : null;
    return agent?.health === "ok" && agent.recency > 0 ? 1 : 0;
  }

  /** Faint filaments only: links inside a community, plus the agent/fleet links. */
  function linkVisible(link: GLink): boolean {
    if (link.kind === "fleet" || link.kind === "agent") return true;
    const source = byId.get(endpointId(link.source));
    const target = byId.get(endpointId(link.target));
    return Boolean(source && target && source.community === target.community);
  }

  /** One shared mesh per (kind, color): the library only reads its geometry and material. */
  const flowMotes = new Map<string, InstanceType<typeof THREE.Mesh>>();
  function flowMote(link: GLink) {
    const agent = isAgentLink(link);
    const source = byId.get(endpointId(link.source));
    const color = agent ? HEALTH_COLORS.ok : source ? colorOf(source) : "#555566";
    const key = `${agent ? "agent" : "note"}|${color}`;
    let mote = flowMotes.get(key);
    if (!mote) {
      mote = new THREE.Mesh(new THREE.SphereGeometry((agent ? AGENT_FLOW_WIDTH : NOTE_FLOW_WIDTH) / 2, 8, 8),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: agent ? AGENT_FLOW_OPACITY : NOTE_FLOW_OPACITY, depthWrite: false }));
      flowMotes.set(key, mote);
    }
    return mote;
  }
  function disposeFlowMotes() {
    for (const mote of flowMotes.values()) { mote.geometry.dispose(); (mote.material as InstanceType<typeof THREE.Material>).dispose(); }
    flowMotes.clear();
  }

  function linkColor(link: GLink): string {
    const source = byId.get(endpointId(link.source));
    return toLinear(source ? colorOf(source) : "#555566");
  }

  const initial = prepare(graph, new Map());
  const size = () => ({ width: Math.max(container.clientWidth, 1), height: Math.max(container.clientHeight, 1) });
  let dims = size();

  const instance = new ForceGraph3D(mount, {
    controlType: "orbit",
    rendererConfig: { antialias: !preview, alpha: false, powerPreference: "high-performance" },
  });
  instance
    // three-render-objects clears with the unconverted color and OutputPass encodes again: hand it the linear value.
    .backgroundColor(srgbToLinearHex(MAPA_BACKGROUND))
    .showNavInfo(false)
    .width(dims.width)
    .height(dims.height)
    .enablePointerInteraction(false)
    .enableNavigationControls(false)
    .nodeId("id")
    .nodeLabel(() => "")
    .nodeThreeObject((node: object) => buildObject(node as GNode))
    .linkVisibility((link: object) => linkVisible(link as GLink))
    .linkColor((link: object) => linkColor(link as GLink))
    .linkOpacity(LINK_OPACITY)
    .linkWidth(0)
    .linkCurvature(LINK_CURVATURE)
    .linkCurveRotation((link: object) => linkPhase(link as GLink) * Math.PI * 2)
    .linkLabel(() => "")
    .linkDirectionalParticles((link: object) => particlesFor(link as GLink))
    .linkDirectionalParticleSpeed((link: object) => (isAgentLink(link as GLink) ? AGENT_FLOW_SPEED : NOTE_FLOW_SPEED) * pace)
    .linkDirectionalParticleThreeObject((link: object) => flowMote(link as GLink))
    .warmupTicks(WARMUP_TICKS)
    .cooldownTime(COOLDOWN_MS)
    .graphData(initial);

  const charge = instance.d3Force("charge") as unknown as { strength?: (value: number) => unknown; distanceMax?: (value: number) => unknown };
  charge?.strength?.(-60);
  charge?.distanceMax?.(700);
  instance.d3Force("community", communityForce(0.22) as never);

  const renderer = instance.renderer();
  renderer.setPixelRatio(pixelRatio);
  const composer = instance.postProcessingComposer();
  const bloomCfg = preview ? BLOOM_PREVIEW : BLOOM;
  const bloomScale = preview ? 0.5 : 1;
  const bloom = new UnrealBloomPass(new THREE.Vector2(dims.width * bloomScale, dims.height * bloomScale), bloomCfg.strength, bloomCfg.radius, bloomCfg.threshold);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  (composer as unknown as { setPixelRatio?: (value: number) => void }).setPixelRatio?.(pixelRatio);
  composer.setSize(dims.width, dims.height);

  const camera = instance.camera() as unknown as PerspectiveCamera;
  camera.fov = FOV;
  camera.aspect = dims.width / dims.height;
  camera.near = 4;
  camera.updateProjectionMatrix();
  const scene = instance.scene();
  scene.fog = new THREE.FogExp2(FOG_COLOR_HEX, 0.002);

  // ── Cloud geometry: recomputed while the layout cools down, eased so nothing jumps.
  function measure(): { bounds: CloudBounds; centroids: Vec3[] } | null {
    const placed = nodes.filter((node) => node.x !== undefined && !node.archived) as (GNode & Vec3 & { community: number })[];
    const bounds = cloudBounds(placed);
    if (!bounds) return null;
    return { bounds, centroids: topCommunityCentroids(placed, BIG_COMMUNITIES) };
  }
  const first = measure();
  let bounds: CloudBounds = first?.bounds ?? { center: { x: 0, y: 0, z: 0 }, radius: 400 };
  let targetBounds = bounds;
  let centroids: Vec3[] = first?.centroids ?? [];
  let starfield: InstanceType<typeof THREE.Points> | null = null;

  function applyBoundsToScene() {
    (scene.fog as InstanceType<typeof THREE.FogExp2>).density = FOG_REACH / (bounds.radius * 1.1);
    camera.far = bounds.radius * 8;
    camera.updateProjectionMatrix();
  }

  function buildStarfield() {
    if (starfield) {
      scene.remove(starfield);
      starfield.geometry.dispose();
      (starfield.material as InstanceType<typeof THREE.PointsMaterial>).dispose();
    }
    const positions = new Float32Array(STAR_COUNT * 3);
    for (let i = 0; i < STAR_COUNT; i += 1) {
      const u = Math.random() * 2 - 1;
      const theta = Math.random() * Math.PI * 2;
      const s = Math.sqrt(1 - u * u);
      const radius = bounds.radius * (2.4 + Math.random() * 1.6);
      positions[i * 3] = bounds.center.x + radius * s * Math.cos(theta);
      positions[i * 3 + 1] = bounds.center.y + radius * u;
      positions[i * 3 + 2] = bounds.center.z + radius * s * Math.sin(theta);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const material = new THREE.PointsMaterial({ color: "#aab4e8", size: 1.4, sizeAttenuation: false, transparent: true, opacity: 0.35, depthWrite: false, fog: false });
    starfield = new THREE.Points(geometry, material);
    scene.add(starfield);
  }
  applyBoundsToScene();
  buildStarfield();

  // ── Camera journey
  let journeyS = 0;
  let camPos: Vec3 = positionAt(0, bounds, CAMERA_LOOP_S);
  let look: Vec3 = targetAt(0, centroids, CAMERA_LOOP_S, bounds.center);
  const place = () => instance.cameraPosition({ x: camPos.x, y: camPos.y, z: camPos.z }, { x: look.x, y: look.y, z: look.z }, 0);
  place();

  let raf = 0;
  let paused = false;
  let destroyed = false;
  let last = performance.now();
  let frames = 0;
  let engineStopped = false;
  let remeasureUntil = performance.now() + COOLDOWN_MS + 1500;
  instance.onEngineStop(() => {
    engineStopped = true;
    retarget();
  });

  function retarget() {
    const measured = measure();
    if (!measured) return;
    targetBounds = measured.bounds;
    centroids = measured.centroids;
  }

  const tick = (now: number) => {
    raf = requestAnimationFrame(tick);
    if (paused || destroyed) return;
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    frames += 1;
    const t = now / 1000;

    if (!engineStopped && frames % 30 === 0 && now < remeasureUntil) retarget();

    // Ease the measured bounds (the layout keeps cooling for a few seconds) so the orbit never jumps.
    const k = 1 - Math.exp(-dt / BOUNDS_EASE_S);
    const next: CloudBounds = {
      center: {
        x: bounds.center.x + (targetBounds.center.x - bounds.center.x) * k,
        y: bounds.center.y + (targetBounds.center.y - bounds.center.y) * k,
        z: bounds.center.z + (targetBounds.center.z - bounds.center.z) * k,
      },
      radius: bounds.radius + (targetBounds.radius - bounds.radius) * k,
    };
    const radiusChanged = Math.abs(next.radius - bounds.radius) > 0.05;
    bounds = next;
    if (radiusChanged && frames % 20 === 0) applyBoundsToScene();

    journeyS += dt * pace;
    const desired = positionAt(journeyS, bounds, CAMERA_LOOP_S);
    camPos = clampStep(camPos, desired, dt, MAX_CAMERA_SPEED * pace);
    const wanted = targetAt(journeyS, centroids, CAMERA_LOOP_S, bounds.center);
    const lk = 1 - Math.exp(-dt / LOOK_EASE_S);
    look = { x: look.x + (wanted.x - look.x) * lk, y: look.y + (wanted.y - look.y) * lk, z: look.z + (wanted.z - look.z) * lk };
    place();

    // Nodes dissolve as the camera approaches them (no blown-out suns); far ones fade through fog.
    const fadeStart = bounds.radius * NEAR_FADE_START;
    const fadeSpan = bounds.radius * (NEAR_FADE_END - NEAR_FADE_START);
    const nearFactor = (node: GNode) => {
      const d = Math.hypot((node.x || 0) - camPos.x, (node.y || 0) - camPos.y, (node.z || 0) - camPos.z);
      return ease((d - fadeStart) / fadeSpan);
    };
    for (const dot of dots) dot.material.opacity = dot.base * nearFactor(dot.node);

    // Gentle twinkle on recently changed nodes (each out of phase) and a soft heartbeat on agent halos.
    const breath = t * pace;
    for (const twinkle of twinkles) twinkle.material.opacity = twinkle.base * nearFactor(twinkle.node) * (0.5 + 0.7 * breathe(breath + twinkle.phase * BREATH_S, BREATH_S));
    for (const pulse of pulses) pulse.halo.scale.setScalar(pulse.base * (0.88 + 0.24 * breathe(breath + pulse.phase * BREATH_S, BREATH_S * 0.66)));
  };
  raf = requestAnimationFrame(tick);

  // Fade in from black once the first frames are on screen.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (!destroyed) veil.style.opacity = "0";
  }));

  const onResize = () => {
    dims = size();
    instance.width(dims.width).height(dims.height);
    bloom.setSize(dims.width * bloomScale, dims.height * bloomScale);
    composer.setSize(dims.width, dims.height);
    camera.aspect = dims.width / dims.height;
    camera.updateProjectionMatrix();
  };
  window.addEventListener("resize", onResize);

  function disposeHalos() {
    for (const material of haloMaterials) material.dispose();
    haloMaterials = [];
    twinkles = [];
    pulses = [];
    dots = [];
  }

  return {
    updateGraph(next: MapaGraph) {
      if (destroyed) return;
      try {
        const keep = byId;
        disposeHalos();
        const data = prepare(next, keep);
        instance.warmupTicks(0).cooldownTime(REBUILD_COOLDOWN_MS).graphData(data);
        engineStopped = false;
        remeasureUntil = performance.now() + REBUILD_COOLDOWN_MS + 1500;
        retarget();
      } catch {
        /* keep the current graph on a bad payload */
      }
    },
    setPaused(value: boolean) {
      if (destroyed || value === paused) return;
      paused = value;
      if (value) {
        instance.pauseAnimation();
      } else {
        last = performance.now();
        instance.resumeAnimation();
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      instance.pauseAnimation();
      instance._destructor();
      if (starfield) {
        starfield.geometry.dispose();
        (starfield.material as InstanceType<typeof THREE.PointsMaterial>).dispose();
      }
      dotTexture.dispose();
      haloTexture.dispose();
      disposeHalos();
      disposeFlowMotes();
      mount.remove();
    },
  };
};
