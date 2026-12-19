import type { MapaGraph } from "../mapa/types";
import { MAPA_BACKGROUND } from "../mapa/palette";
import { BREATH_S, CAMERA_LOOP_S, FADE_IN_MS, HEARTBEAT_S, MAX_CAMERA_SPEED, MAX_PIXEL_RATIO, PREVIEW_PIXEL_RATIO } from "../protector/tempo";
import { buildTimeline, healthSegments, TUNEL_FIELD, TUNEL_MAX_ITEMS_PER_SLICE, TUNEL_MAX_THREADS, TUNEL_PREVIEW_ITEMS_PER_SLICE, TUNEL_PREVIEW_THREADS, TUNEL_SPIRAL_BANDS, wallParticle, type TunelTimeline } from "../protector/tunel-timeline";
import type { ProtectorScene, SceneFactory } from "./scene";

/** Overall light level of the scene (owner feedback: full brightness was too much). */
const OVERALL_GAIN = 0.55;
const BLOOM_STRENGTH = 0.35;
const BLOOM_THRESHOLD = 0.4;
/** Share of the tunnel depth where particles start / finish fading (owner: the center looked like static). */
const FAR_FADE_START = 0.07;
const FAR_FADE_END = 0.24;
/** Largest light on screen (px at 1x); bigger near-lens lights read as flashes. */
const MAX_POINT_PX = 34;
/** Memory threads: motes per logical unit of span (clamped), mote size, and the run-back period (s). */
const THREAD_DENSITY = 1.0;
const THREAD_MIN_MOTES = 10;
const THREAD_MAX_MOTES = 48;
const THREAD_MOTE_SIZE = 0.13;
const THREAD_RUN_S = BREATH_S * 2.2;
/** Comet along each thread: tail length (share of the thread) and peak gain over the resting motes. */
const THREAD_TAIL = 0.45;
const THREAD_PEAK = 0.45;

type Three = typeof import("three");
const TAU = Math.PI * 2;
const { radius: RADIUS, far: FAR, length: LENGTH, fov: FOV } = TUNEL_FIELD;
/** Nearly nineteen minutes through history; let the eye linger on individual lights. */
const PASS_S = CAMERA_LOOP_S * 8;
const SPEED = Math.min(MAX_CAMERA_SPEED * 0.5, LENGTH / PASS_S);
const CROSSFADE_S = FADE_IN_MS / 1000;
// GLSL does not implicitly promote interpolated integer literals in float arithmetic.
const glslFloat = (value: number) => Number.isInteger(value) ? value.toFixed(1) : String(value);

/** A gently breathing volume shared by the dust, chronology and diffuse wall. */
const FIELD = /* glsl */ `
uniform float uTime;
uniform float uDrift;
uniform float uFlow;
uniform float uGain;
uniform float uPulse;
uniform float uPulseGain;
uniform vec3 uHealth;
const float R = ${glslFloat(RADIUS)};
const float FAR = ${glslFloat(FAR)};
const float FAR_FADE_START = ${glslFloat(FAR_FADE_START)};
const float FAR_FADE_END = ${glslFloat(FAR_FADE_END)};
float visibility(float d) {
  // Bright near the camera; far particles fade out early so the vanishing point doesn't pile up
  // into static (only the "present" glow lives there).
  // Lights entering the lens are large and cross the frame in a blink: fade them early (owner: too many flashes).
  return smoothstep(1.5, 5.0, d) * (1.0 - smoothstep(FAR * FAR_FADE_START, FAR * FAR_FADE_END, d));
}
float wave(float d) {
  float offset = (d - uPulse) / 20.0;
  return exp(-offset * offset) * uPulseGain;
}
float spiralAngle(float d, float angle) {
  return angle + d * ${glslFloat(TUNEL_FIELD.twist)} + uDrift * 0.36
    + 0.045 * sin(d * 0.035 + angle * 2.0 + uDrift * 0.5);
}
vec2 tunnelCenter(float d) {
  return vec2(
    sin(d * 0.009 + uDrift * 0.22) - sin(uDrift * 0.22),
    sin(d * 0.012 + 1.4 + uDrift * 0.18) - sin(1.4 + uDrift * 0.18)
  ) * vec2(1.4, 0.7);
}
vec3 tunnelPos(float d, float angle, float radius) {
  float a = spiralAngle(d, angle);
  float r = R * radius * (1.0 + 0.06 * sin(angle * 3.0 + d * 0.014 + uDrift * 0.4));
  return vec3(vec2(cos(a), sin(a)) * r + tunnelCenter(d), -d);
}
vec3 auroraColor(float angle, float d) {
  float hue = 0.5 + 0.5 * sin(angle * 2.0 + d * 0.009 + uDrift * 0.45);
  vec3 blue = vec3(0.035, 0.20, 0.65);
  vec3 violet = vec3(0.38, 0.055, 0.52);
  vec3 teal = vec3(0.025, 0.48, 0.34);
  return mix(mix(blue, violet, hue), teal, 0.5 + 0.5 * sin(angle - d * 0.012 + uDrift * 0.3));
}
`;

const WALL_VERT = /* glsl */ `
${FIELD}
varying vec2 vField;
void main() {
  float angle = uv.x * 6.28318530718;
  float d = 0.8 + uv.y * uv.y * (FAR - 0.8);
  vField = vec2(angle, d);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(tunnelPos(d, angle, 1.24), 1.0);
}
`;

const WALL_FRAG = /* glsl */ `
${FIELD}
varying vec2 vField;
float hash(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}
float noise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1.0, 0.0, 0.0)), f.x),
                 mix(hash(i + vec3(0.0, 1.0, 0.0)), hash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
             mix(mix(hash(i + vec3(0.0, 0.0, 1.0)), hash(i + vec3(1.0, 0.0, 1.0)), f.x),
                 mix(hash(i + vec3(0.0, 1.0, 1.0)), hash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y), f.z);
}
void main() {
  float a = vField.x, d = vField.y;
  // Periodic angular coordinates avoid a visible join in the cylindrical wall.
  vec3 p = vec3(cos(a) * 2.0, sin(a) * 2.0, (d + uFlow) * 0.045);
  float mist = noise(p + vec3(0.0, 0.0, uDrift * 0.1));
  float veil = smoothstep(0.28, 0.82, mist * 0.7 + noise(p * 1.9) * 0.3);
  // Broken color behind the dot ribbons, never a solid grey cylinder or a drawn line.
  float ribbon = pow(0.5 + 0.5 * cos(a * ${glslFloat(TUNEL_SPIRAL_BANDS)}), 5.0);
  vec3 color = auroraColor(a, d) * veil * (0.008 + ribbon * 0.025);
  gl_FragColor = vec4(color, visibility(d) * uGain);
  #include <colorspace_fragment>
}
`;

const PRESENT_VERT = /* glsl */ `
${FIELD}
varying vec2 vUv;
void main() {
  vUv = uv;
  float d = FAR - 8.0;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(tunnelCenter(d) + position.xy, -d, 1.0);
}
`;

const PRESENT_FRAG = /* glsl */ `
${FIELD}
varying vec2 vUv;
void main() {
  float r = length(vUv - 0.5) * 2.0;
  float halo = exp(-r * r * 5.0) * 0.26;
  float core = exp(-r * r * 72.0) * 0.9;
  vec3 color = mix(auroraColor(0.0, FAR) * 1.8, vec3(1.0, 0.78, 0.52), exp(-r * r * 18.0));
  float breath = 0.94 + 0.06 * sin(uTime * ${glslFloat(TAU / (BREATH_S * 3))});
  gl_FragColor = vec4(color * 1.4, (halo + core) * (1.0 - smoothstep(0.6, 1.0, r)) * breath * uGain);
  #include <colorspace_fragment>
}
`;

const NOTE_VERT = /* glsl */ `
${FIELD}
uniform float uTravel;
uniform float uScale;
uniform float uMaxPoint;
uniform float uMix;
uniform float uAmbient;
attribute float aDepth;
attribute float aAngle;
attribute float aRadius;
attribute float aSize;
attribute float aLight;
attribute float aSeed;
attribute vec3 aColor;
varying vec3 vColor;
varying float vAlpha;
varying float vBlur;
void main() {
  float travelDepth = mod(aDepth - uTravel + ${glslFloat(LENGTH)}, ${glslFloat(LENGTH)});
  // Quadratic depth devotes thousands of particles to the sides, not just the vanishing point.
  float d = travelDepth * travelDepth * ${glslFloat(TUNEL_FIELD.depthScale)};
  vec4 mv = modelViewMatrix * vec4(tunnelPos(d, aAngle, aRadius), 1.0);
  gl_Position = projectionMatrix * mv;
  float distance = max(1.0, -mv.z);
  // Only a few very close lights become bokeh; most of the wall retains crisp, colored cores.
  vBlur = (1.0 - smoothstep(2.5, 7.0, d)) * smoothstep(0.94, 1.0, aSeed / 6.28318530718);
  gl_PointSize = clamp(aSize * uScale * (1.0 + vBlur * 0.7) / distance, 2.2, uMaxPoint);
  float breath = 0.94 + 0.06 * sin(uTime * ${glslFloat(TAU / (BREATH_S * 2))} + aSeed);
  float pulse = wave(d);
  // The wall uses TYPE_COLORS too; only its soft ambient tint responds to fleet health.
  vColor = mix(aColor, aColor * 0.88 + auroraColor(aAngle, d) * 0.12 + uHealth * pulse * 0.045, uAmbient);
  vAlpha = aLight * visibility(d) * breath * uGain * uMix * (1.0 + pulse * 0.3);
  vAlpha *= mix(1.0, 0.5, vBlur);
  // Wrapped / off-screen points need no fragment work.
  if (d >= FAR || d <= 0.8) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;

/**
 * A thread of motes between two linked notes, bowed toward the tunnel axis. A brighter light runs
 * from the newer note back to the older one: new knowledge leaning on what came before.
 */
const THREAD_VERT = /* glsl */ `
${FIELD}
uniform float uTravel;
uniform float uScale;
uniform float uMaxPoint;
uniform float uMix;
attribute vec3 aFrom;
attribute vec3 aTo;
attribute float aT;
attribute float aPhase;
attribute vec3 aColor;
varying vec3 vColor;
varying float vAlpha;
varying float vBlur;
void main() {
  float logical = mix(aFrom.x, aTo.x, aT);
  float delta = mod(aTo.y - aFrom.y + 3.14159265, 6.28318530718) - 3.14159265;
  float angle = aFrom.y + delta * aT;
  float radius = mix(aFrom.z, aTo.z, aT) * (1.0 - 0.45 * sin(3.14159265 * aT));
  float travelDepth = mod(logical - uTravel + ${glslFloat(LENGTH)}, ${glslFloat(LENGTH)});
  float d = travelDepth * travelDepth * ${glslFloat(TUNEL_FIELD.depthScale)};
  vec4 mv = modelViewMatrix * vec4(tunnelPos(d, angle, radius), 1.0);
  gl_Position = projectionMatrix * mv;
  float distance = max(1.0, -mv.z);
  // A slow comet runs from the newer note (aT = 1) to the older one, its tail trailing behind.
  float head = 1.0 - fract(uTime / ${glslFloat(THREAD_RUN_S)} + aPhase);
  float behind = aT - head;
  // Soft front and long tail: motes brighten gradually instead of popping one after another.
  float run = behind >= 0.0 ? exp(-behind / ${glslFloat(THREAD_TAIL)} * 3.0) : exp(-pow(behind * 12.0, 2.0));
  vBlur = 0.0;
  vColor = aColor;
  // Motes rushing past the lens become large, fast flashes: keep threads out of the near field.
  float nearFade = smoothstep(1.5, 5.0, d);
  vAlpha = (0.28 + ${glslFloat(THREAD_PEAK)} * run) * visibility(d) * nearFade * uGain * uMix;
  gl_PointSize = clamp(${glslFloat(THREAD_MOTE_SIZE)} * (1.0 + run * 0.4) * uScale / distance, 1.2, uMaxPoint * 0.32);
  if (d >= FAR || d <= 0.8) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;

const NOTE_FRAG = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
varying float vBlur;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  float edge = 1.0 - smoothstep(0.65, 1.0, r);
  float halo = exp(-r * r * 5.0) * 0.22;
  float core = exp(-r * r * mix(16.0, 6.0, vBlur));
  float light = halo + core * mix(1.15, 0.3, vBlur);
  // Saturate the focused core without mixing semantic hues with a white highlight.
  float peak = max(max(vColor.r, vColor.g), max(vColor.b, 0.001));
  vec3 color = mix(vColor, vColor * vColor / peak, core * (1.0 - vBlur) * 0.22);
  gl_FragColor = vec4(color * (1.5 + core * 1.4), light * edge * vAlpha);
  #include <colorspace_fragment>
}
`;

type Shared = {
  uTime: { value: number }; uDrift: { value: number }; uFlow: { value: number };
  uGain: { value: number }; uPulse: { value: number }; uPulseGain: { value: number };
  uHealth: { value: import("three").Color }; uTravel: { value: number };
  uScale: { value: number }; uMaxPoint: { value: number };
};
type Cloud = {
  points: import("three").Object3D;
  mix: { value: number };
  dispose(): void;
};

function particleAttributes(count: number) {
  return {
    aDepth: new Float32Array(count), aAngle: new Float32Array(count), aRadius: new Float32Array(count),
    aSize: new Float32Array(count), aLight: new Float32Array(count), aSeed: new Float32Array(count),
  };
}

function makeCloud(THREE: Three, timeline: TunelTimeline, shared: Shared): Cloud {
  const entries = timeline.slices.flatMap((slice) => slice.items.map((item) => ({ slice, item })));
  const attributes = particleAttributes(entries.length);
  const colors = new Float32Array(entries.length * 3);
  const color = new THREE.Color();
  const spacing = LENGTH / Math.max(1, timeline.slices.length);
  entries.forEach(({ slice, item }, i) => {
    attributes.aDepth[i] = (slice.index + item.depth) * spacing;
    attributes.aAngle[i] = item.angle;
    attributes.aRadius[i] = item.radius;
    attributes.aSize[i] = item.size * 0.36;
    attributes.aLight[i] = item.intensity * (0.65 + slice.intensity * 0.35);
    attributes.aSeed[i] = item.seed / 4294967296 * TAU;
    color.set(item.color);
    color.toArray(colors, i * 3);
  });
  const notes = makeParticles(THREE, attributes, colors, shared, false);
  try {
    const threads = makeThreads(THREE, timeline, shared, notes.mix, spacing);
    const group = new THREE.Group();
    group.add(notes.points, threads.points);
    return { points: group, mix: notes.mix, dispose() { notes.dispose(); threads.dispose(); } };
  } catch (error) {
    notes.dispose();
    throw error;
  }
}

/** Motes spaced along each relation; long spans get more motes so a thread never reads as dust. */
function makeThreads(THREE: Three, timeline: TunelTimeline, shared: Shared, mix: { value: number }, spacing: number) {
  const motes = timeline.threads.map((thread) => Math.max(THREAD_MIN_MOTES,
    Math.min(THREAD_MAX_MOTES, Math.round(Math.abs(thread.to.depth - thread.from.depth) * spacing * THREAD_DENSITY))));
  const total = motes.reduce((sum, n) => sum + n, 0);
  const from = new Float32Array(total * 3), to = new Float32Array(total * 3), colors = new Float32Array(total * 3);
  const along = new Float32Array(total), phases = new Float32Array(total);
  const start = new THREE.Color(), end = new THREE.Color(), mixed = new THREE.Color();
  let i = 0;
  timeline.threads.forEach((thread, k) => {
    start.set(thread.from.color); end.set(thread.to.color);
    for (let j = 0; j < motes[k]; j += 1, i += 1) {
      const t = (j + 0.5) / motes[k];
      from.set([thread.from.depth * spacing, thread.from.angle, thread.from.radius], i * 3);
      to.set([thread.to.depth * spacing, thread.to.angle, thread.to.radius], i * 3);
      along[i] = t; phases[i] = thread.phase;
      mixed.copy(start).lerp(end, t).toArray(colors, i * 3);
    }
  });
  const geometry = new THREE.BufferGeometry();
  const material = new THREE.ShaderMaterial({
    uniforms: { ...shared, uMix: mix }, vertexShader: THREAD_VERT, fragmentShader: NOTE_FRAG,
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
  });
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(total * 3), 3));
  geometry.setAttribute("aFrom", new THREE.BufferAttribute(from, 3));
  geometry.setAttribute("aTo", new THREE.BufferAttribute(to, 3));
  geometry.setAttribute("aT", new THREE.BufferAttribute(along, 1));
  geometry.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));
  geometry.setAttribute("aColor", new THREE.BufferAttribute(colors, 3));
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = 2;
  return { points, dispose() { geometry.dispose(); material.dispose(); } };
}

/** A fixed, quiet backdrop, independent of KB activity and never rebuilt on graph refresh. */
function makeDust(THREE: Three, shared: Shared, preview: boolean): Cloud {
  const count = preview ? TUNEL_FIELD.previewWallParticles : TUNEL_FIELD.wallParticles;
  const attributes = particleAttributes(count);
  const colors = new Float32Array(count * 3);
  const color = new THREE.Color();
  for (let i = 0; i < count; i += 1) {
    const particle = wallParticle(i, count);
    attributes.aDepth[i] = particle.depth;
    attributes.aAngle[i] = particle.angle;
    attributes.aRadius[i] = particle.radius;
    attributes.aSize[i] = particle.size;
    attributes.aLight[i] = particle.intensity;
    attributes.aSeed[i] = particle.seed;
    color.set(particle.color).toArray(colors, i * 3);
  }
  return makeParticles(THREE, attributes, colors, shared, true);
}

function makeParticles(THREE: Three, attributes: ReturnType<typeof particleAttributes>, colors: Float32Array, shared: Shared, ambient: boolean): Cloud {
  const geometry = new THREE.BufferGeometry();
  const mix = { value: 1 };
  const material = new THREE.ShaderMaterial({
    uniforms: { ...shared, uMix: mix, uAmbient: { value: ambient ? 1 : 0 } }, vertexShader: NOTE_VERT, fragmentShader: NOTE_FRAG,
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
  });
  try {
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(colors.length), 3));
    for (const [name, array] of Object.entries(attributes)) geometry.setAttribute(name, new THREE.BufferAttribute(array, 1));
    geometry.setAttribute("aColor", new THREE.BufferAttribute(colors, 3));
    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false;
    points.renderOrder = ambient ? 1 : 2;
    return { points, mix, dispose() { geometry.dispose(); material.dispose(); } };
  } catch (error) {
    geometry.dispose();
    material.dispose();
    throw error;
  }
}

function makeEnvelope(THREE: Three, shared: Shared, preview: boolean) {
  const material = (vertexShader: string, fragmentShader: string) => new THREE.ShaderMaterial({
    uniforms: shared, vertexShader, fragmentShader, transparent: true, depthWrite: false, depthTest: false,
    side: THREE.DoubleSide, forceSinglePass: true, blending: THREE.AdditiveBlending,
  });
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, preview ? 40 : 80, preview ? 80 : 160), material(WALL_VERT, WALL_FRAG));
  wall.frustumCulled = false;
  wall.renderOrder = 0;
  const present = new THREE.Mesh(new THREE.PlaneGeometry(RADIUS * 2.6, RADIUS * 2.6), material(PRESENT_VERT, PRESENT_FRAG));
  present.frustumCulled = false;
  present.renderOrder = 0;
  return {
    wall, present,
    dispose() { wall.geometry.dispose(); wall.material.dispose(); present.geometry.dispose(); present.material.dispose(); },
  };
}

export const createTunelScene: SceneFactory = async (container, graph, { preview }): Promise<ProtectorScene> => {
  const [THREE, { EffectComposer }, { RenderPass }, { UnrealBloomPass }, { OutputPass }] = await Promise.all([
    import("three"), import("three/examples/jsm/postprocessing/EffectComposer.js"),
    import("three/examples/jsm/postprocessing/RenderPass.js"), import("three/examples/jsm/postprocessing/UnrealBloomPass.js"),
    import("three/examples/jsm/postprocessing/OutputPass.js"),
  ]);
  const pace = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.5 : 1;
  const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, powerPreference: "high-performance" });
  renderer.domElement.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none";
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(MAPA_BACKGROUND).multiplyScalar(0.4);
  const camera = new THREE.PerspectiveCamera(FOV, 16 / 9, 0.1, FAR + 20);
  const shared: Shared = {
    uTime: { value: 0 }, uDrift: { value: 0 }, uFlow: { value: 0 }, uGain: { value: 0 },
    uPulse: { value: -100 }, uPulseGain: { value: 0 }, uHealth: { value: new THREE.Color(0) },
    uTravel: { value: 0 }, uScale: { value: 600 }, uMaxPoint: { value: MAX_POINT_PX },
  };
  const timelineOptions = {
    maxSlices: preview ? 180 : 360, maxItemsPerSlice: preview ? TUNEL_PREVIEW_ITEMS_PER_SLICE : TUNEL_MAX_ITEMS_PER_SLICE,
    maxThreads: preview ? TUNEL_PREVIEW_THREADS : TUNEL_MAX_THREADS,
  };
  let timeline = buildTimeline(graph, timelineOptions);
  let cloud = makeCloud(THREE, timeline, shared);
  let outgoing: Cloud | null = null;
  let pending: TunelTimeline | null = null;
  let transition = CROSSFADE_S;
  const envelope = makeEnvelope(THREE, shared, preview);
  const dust = makeDust(THREE, shared, preview);
  scene.add(envelope.wall, envelope.present, dust.points, cloud.points);

  // Four draws (five during refresh); bokeh is analytic, with no depth-of-field render target.
  // Bloom's mip chain runs at half resolution; the preview renders directly with no postprocessing.
  const composer = preview ? null : new EffectComposer(renderer);
  const renderPass = composer ? new RenderPass(scene, camera) : null;
  const bloom = composer ? new UnrealBloomPass(new THREE.Vector2(256, 256), BLOOM_STRENGTH, 0.5, BLOOM_THRESHOLD) : null;
  const output = composer ? new OutputPass() : null;
  if (composer && renderPass && bloom && output) {
    composer.addPass(renderPass);
    composer.addPass(bloom);
    composer.addPass(output);
  }
  const resize = () => {
    const width = Math.max(2, container.clientWidth), height = Math.max(2, container.clientHeight);
    // Cap full-size fill rate at 1440p; high-DPI displays must not silently quadruple bloom work.
    const ratio = Math.min(window.devicePixelRatio || 1, preview ? PREVIEW_PIXEL_RATIO : MAX_PIXEL_RATIO, Math.sqrt(2560 * 1440 / (width * height)));
    renderer.setPixelRatio(ratio);
    renderer.setSize(width, height, false);
    composer?.setPixelRatio(ratio);
    composer?.setSize(width, height);
    bloom?.setSize(Math.ceil(width * ratio * 0.5), Math.ceil(height * ratio * 0.5));
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    shared.uScale.value = height * ratio / (2 * Math.tan(FOV * Math.PI / 360));
    shared.uMaxPoint.value = Math.min(MAX_POINT_PX * ratio, renderer.getContext().getParameter(renderer.getContext().ALIASED_POINT_SIZE_RANGE)[1]);
  };
  resize();
  container.appendChild(renderer.domElement);
  const observer = new ResizeObserver(resize);
  observer.observe(container);

  const healthTarget = new THREE.Color(0);
  const healthPart = new THREE.Color();
  let fleetGain = 0;
  const refreshHealth = () => {
    const segments = healthSegments(timeline.health);
    healthTarget.setRGB(0, 0, 0);
    for (const segment of segments) healthTarget.add(healthPart.set(segment.color).multiplyScalar(segment.share));
    fleetGain = segments.length ? 1 : 0;
  };
  refreshHealth();
  shared.uHealth.value.copy(healthTarget);
  const look = new THREE.Vector3(0, 0, -80);
  const desired = new THREE.Vector3();
  let raf = 0, elapsed = 0, lived = 0;
  let last = performance.now();
  let paused = false, destroyed = false;
  const smooth = (value: number) => { const t = Math.max(0, Math.min(1, value)); return t * t * (3 - 2 * t); };

  const frame = (now: number) => {
    if (destroyed || paused) return;
    raf = requestAnimationFrame(frame);
    const dt = Math.max(0, Math.min((now - last) / 1000, 0.05));
    last = now;
    elapsed += dt * pace;
    lived += dt;
    // Keep at most two clouds alive. Rapid refreshes coalesce behind the current dissolve.
    if (pending && !outgoing) {
      try {
        const nextCloud = makeCloud(THREE, pending, shared);
        outgoing = cloud;
        cloud = nextCloud;
        cloud.mix.value = 0;
        scene.add(cloud.points);
        timeline = pending;
        transition = 0;
        refreshHealth();
      } catch { /* Preserve the current scene if a refresh cannot be allocated. */ }
      pending = null;
    }
    if (outgoing) {
      transition += dt;
      cloud.mix.value = smooth(transition / CROSSFADE_S);
      outgoing.mix.value = 1 - cloud.mix.value;
      if (transition >= CROSSFADE_S) {
        scene.remove(outgoing.points);
        outgoing.dispose();
        outgoing = null;
      }
    }
    shared.uTime.value = elapsed;
    shared.uDrift.value = elapsed * TAU / (CAMERA_LOOP_S * 2);
    shared.uFlow.value = elapsed * SPEED;
    shared.uTravel.value = (elapsed * SPEED) % LENGTH;
    shared.uGain.value = OVERALL_GAIN * smooth(lived / (FADE_IN_MS / 1000));
    shared.uHealth.value.lerp(healthTarget, 1 - Math.exp(-dt / CROSSFADE_S));
    const phase = (elapsed % HEARTBEAT_S) / HEARTBEAT_S;
    shared.uPulse.value = -70 + phase * (FAR + 140);
    shared.uPulseGain.value = Math.sin(Math.PI * phase) ** 2 * fleetGain;
    const drift = elapsed * TAU / (CAMERA_LOOP_S * 1.5);
    const ease = 1 - Math.exp(-dt / 2.5);
    desired.set(Math.sin(drift) * 0.32, Math.sin(drift * 0.5) * 0.22, 0);
    camera.position.lerp(desired, ease);
    desired.set(Math.sin(drift * 0.5) * 0.65, Math.sin(drift) * 0.35, -80);
    look.lerp(desired, ease);
    camera.lookAt(look);
    camera.rotateZ(Math.sin(drift * 0.5) * 0.018);
    if (composer) composer.render(dt);
    else renderer.render(scene, camera);
  };
  raf = requestAnimationFrame(frame);

  return {
    updateGraph(next: MapaGraph) {
      if (destroyed) return;
      try { pending = buildTimeline(next, timelineOptions); }
      catch { /* Malformed payloads cannot interrupt an already running screensaver. */ }
    },
    setPaused(value: boolean) {
      if (destroyed || value === paused) return;
      paused = value;
      cancelAnimationFrame(raf);
      if (!paused) { last = performance.now(); raf = requestAnimationFrame(frame); }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelAnimationFrame(raf);
      observer.disconnect();
      pending = null;
      cloud.dispose();
      outgoing?.dispose();
      dust.dispose();
      envelope.dispose();
      scene.clear();
      // EffectComposer does not dispose its passes for us.
      bloom?.dispose();
      output?.dispose();
      renderPass?.dispose();
      composer?.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    },
  };
};
