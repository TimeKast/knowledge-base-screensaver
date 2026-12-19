/**
 * Knowledge as an archipelago of light: sliced crystals, reflected groves and living synapses.
 * All graph geometry is instanced or batched. No private text is read, drawn or uploaded.
 */
import { COMMUNITY_COLORS, MAPA_BACKGROUND } from "../mapa/palette";
import type { MapaGraph } from "../mapa/types";
import { buildCityLayout, cityArcAt, cityCameraAt, hashId, type CityFocus, type CityLayout } from "../protector/ciudad-layout";
import { BREATH_S, CAMERA_LOOP_S, FADE_IN_MS, HEARTBEAT_S, MAX_PIXEL_RATIO, PREVIEW_PIXEL_RATIO } from "../protector/tempo";
import type { ProtectorScene, SceneFactory } from "./scene";

/** JS number → GLSL float literal (`54` would be an int and break `uTime / 54`). */
function glslFloat(value: number): string {
  return Number.isInteger(value) ? `${value}.0` : String(value);
}

/** Unit vector → GLSL `x, y, z` float literals. */
function glslDirection(x: number, y: number, z: number): string {
  const length = Math.hypot(x, y, z);
  return [x, y, z].map((v) => glslFloat(Number((v / length).toFixed(4)))).join(", ");
}

const FOG_DENSITY = 0.006;
const SWAP_FADE_MS = 900;
const LOOK_EASE_S = 1.8;
const BANK_EASE_S = 1.4;
const TAU = Math.PI * 2;
const SKY_UPDATE_S = 1 / 10;
/** Nebula brightness: visible behind the spires, always well below crystal/bloom brightness. */
const SKY_GAIN = 0.8;
/** One spotlighted note per cycle (s); its links take FOCUS_GROW_S to reach their spires. */
const FOCUS_S = 11;
const FOCUS_GROW_S = 1.6;
const FOCUS_STEPS = 40;
/** Spotlight candidates must sit ahead of the camera, within this distance band (scene units). */
const FOCUS_NEAR = 18;
const FOCUS_FAR = 150;
const FOCUS_VIEW_COS = 0.82;
type Disposable = { dispose(): void };
type City = { group: import("three").Group; dispose(): void };

// Bodies surround the floating city on every side: a ringed giant above, a larger one below and
// a moon. Shared by the low-res bake (soft copy for the mirror) and the dome (sharp copy).
// Premultiplied: composite as `c * (1 - a) + rgb`.
const SKY_BODIES = /* glsl */ `
  const vec3 UPPER_DIR = vec3(${glslDirection(-0.6, 0.34, -0.72)});
  const vec3 LOWER_DIR = vec3(${glslDirection(0.42, -0.62, 0.66)});
  const vec3 MOON_DIR = vec3(${glslDirection(0.7, 0.16, -0.62)});
  const float MOON_R = 0.032;
  const vec3 SUN_LOCAL = vec3(0.72, 0.42, 0.55);
  vec2 bodyPlane(vec3 d, vec3 center, float radius) {
    vec3 right = normalize(cross(center, vec3(0.0, 1.0, 0.0)));
    vec3 up = cross(center, right);
    return vec2(dot(d, right), dot(d, up)) / (max(dot(d, center), 1e-3) * radius);
  }
  vec4 planet(vec4 result, vec3 d, vec3 center, float radius, float tilt, float ringTilt, float time,
              vec3 bandA, vec3 bandB) {
    if (dot(d, center) <= 0.0) return result;
    vec3 sun = normalize(SUN_LOCAL);
    vec2 p = bodyPlane(d, center, radius);
    float r = length(p);
    float aa = max(fwidth(r), 0.003);
    float disk = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, r);
    float nz = sqrt(max(0.0, 1.0 - r * r));
    float light = smoothstep(-0.2, 0.7, dot(vec3(p, nz), sun));
    vec2 q = mat2(cos(tilt), sin(tilt), -sin(tilt), cos(tilt)) * p;
    // Slowly drifting storm bands: latitude stripes warped by longitude, rotating with time.
    float lon = atan(q.x, max(nz, 1e-3)) + time * 0.012;
    float swirl = sin(lon * 3.0 + q.y * 9.0) + 0.5 * sin(lon * 7.0 - q.y * 17.0 + time * 0.02);
    float bands = 0.5 + 0.5 * sin(q.y * 16.0 + swirl * 0.7 + sin(q.y * 43.0) * 0.5);
    bands = mix(bands, 0.5, smoothstep(0.3, 1.0, fwidth(q.y * 16.0)));
    vec3 body = mix(bandA, bandB, 0.2 + 0.6 * bands) * (0.012 + 0.085 * light);
    body += bandB * pow(1.0 - nz, 3.0) * 0.12 * light;
    result = vec4(result.rgb * (1.0 - disk) + body * disk, max(result.a, disk));
    // Lit-side atmospheric halo just outside the limb.
    float side = smoothstep(-0.4, 0.9, dot(p / max(r, 1e-3), normalize(sun.xy)));
    result.rgb += bandB * exp(-max(r - 1.0, 0.0) * 11.0) * (1.0 - disk) * side * 0.06;
    // Ring: thin ellipse in the tilted frame; its far half hides behind the planet.
    float rr = length(vec2(q.x, q.y / ringTilt));
    float raa = max(fwidth(rr), 0.004);
    float ring = smoothstep(1.5 - raa, 1.5 + raa, rr) * (1.0 - smoothstep(2.1 - raa, 2.1 + raa, rr));
    float grooves = mix(0.55 + 0.45 * sin(rr * 55.0), 0.55, smoothstep(0.2, 0.8, raa * 55.0));
    ring *= grooves * (0.3 + 0.7 * smoothstep(1.5, 1.75, rr)) * (q.y < 0.0 ? 1.0 : 1.0 - disk);
    // The planet shades the ring behind its night side.
    float shadow = 1.0 - 0.75 * (1.0 - smoothstep(0.9, 1.1, length(p + sun.xy * 0.9))) * step(0.0, q.y);
    float ringAlpha = ring * 0.22;
    return vec4(result.rgb * (1.0 - ringAlpha) + mix(bandA, vec3(0.7, 0.72, 0.8), 0.5) * ring * 0.07 * shadow,
                max(result.a, ringAlpha));
  }
  vec4 skyBodies(vec3 d, float time, vec3 bandA, vec3 bandB, vec3 bandC) {
    vec4 result = planet(vec4(0.0), d, UPPER_DIR, 0.24, 0.36, 0.2, time, bandA, bandB);
    result = planet(result, d, LOWER_DIR, 0.34, -0.5, 0.28, time * 0.7 + 40.0, bandC, bandA);
    if (dot(d, MOON_DIR) > 0.0) {
      vec2 m = bodyPlane(d, MOON_DIR, MOON_R);
      float r = length(m);
      float aa = max(fwidth(r), 0.02);
      float disk = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, r);
      float nz = sqrt(max(0.0, 1.0 - r * r));
      float light = smoothstep(-0.05, 0.5, dot(vec3(m, nz), normalize(vec3(-0.6, 0.3, 0.5))));
      vec3 moon = vec3(0.5, 0.56, 0.68) * (0.07 + 0.3 * light) * (0.85 + 0.15 * sin(m.x * 9.0 + m.y * 5.0));
      vec3 glow = vec3(0.3, 0.36, 0.5) * exp(-max(r - 1.0, 0.0) * 2.2) * (1.0 - disk) * 0.05;
      result = vec4(result.rgb * (1.0 - disk) + moon * disk + glow, max(result.a, disk));
    }
    return result;
  }
`;

// Occasional meteors on the dome only: a few independent slots, each live ~1.3 s per cycle.
const METEORS = /* glsl */ `
  float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
  float meteors(vec3 d, float time, float footprint) {
    float sum = 0.0;
    for (int k = 0; k < 3; k++) {
      float fk = float(k);
      float period = 13.0 + fk * 5.3;
      float cycle = time / period + fk * 0.37;
      float slot = floor(cycle);
      float u = fract(cycle) / (1.3 / period);
      if (u > 1.0) continue;
      float az = hash11(slot * 1.7 + fk * 11.0) * 6.2831853;
      float el = 0.2 + hash11(slot * 3.1 + fk * 7.0) * 0.45;
      vec3 start = vec3(cos(el) * cos(az), sin(el), cos(el) * sin(az));
      vec3 east = normalize(vec3(-sin(az), 0.0, cos(az)));
      vec3 north = cross(start, east);
      float heading = -0.35 - hash11(slot * 5.3 + fk * 13.0) * 0.7;
      vec3 dir = east * cos(heading) * sign(hash11(slot * 2.9 + fk) - 0.5) + north * sin(heading);
      vec3 axis = normalize(cross(start, dir));
      float along = atan(dot(d, dir), dot(d, start));
      float off = abs(dot(d, axis));
      float head = u * 0.32;
      float trail = clamp((along - head + 0.1) / 0.1, 0.0, 1.0) * step(along, head);
      float w = 0.0009 + footprint;
      sum += exp(-off * off / (w * w)) * (0.0009 / w) * trail * trail * sin(u * 3.14159) * step(0.0, dot(d, start));
    }
    return sum;
  }
`;

// Bake the expensive, seamless spherical noise at low resolution; the 5K scene only samples it.
const NEBULA_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform vec3 uPalette[3];
  varying vec2 vUv;
  const float SKY_GAIN = ${glslFloat(SKY_GAIN)};
  ${SKY_BODIES}
  float hash31(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }
  float valueNoise(vec3 p) {
    vec3 cell = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash31(cell), hash31(cell + vec3(1.0, 0.0, 0.0)), f.x),
                   mix(hash31(cell + vec3(0.0, 1.0, 0.0)), hash31(cell + vec3(1.0, 1.0, 0.0)), f.x), f.y),
               mix(mix(hash31(cell + vec3(0.0, 0.0, 1.0)), hash31(cell + vec3(1.0, 0.0, 1.0)), f.x),
                   mix(hash31(cell + vec3(0.0, 1.0, 1.0)), hash31(cell + vec3(1.0, 1.0, 1.0)), f.x), f.y), f.z);
  }
  float fbm(vec3 p) {
    float sum = 0.0, amplitude = 0.5;
    for (int i = 0; i < SKY_OCTAVES; i++) {
      sum += amplitude * valueNoise(p);
      p = p.yzx * 2.03 + vec3(13.1, 7.7, 5.3);
      amplitude *= 0.5;
    }
    return sum;
  }
  void main() {
    float longitude = (vUv.x - 0.5) * 6.2831853;
    float latitude = (vUv.y - 0.5) * 3.1415927;
    vec3 d = vec3(cos(latitude) * cos(longitude), sin(latitude), cos(latitude) * sin(longitude));
    float drift = uTime * ${glslFloat(TAU / (CAMERA_LOOP_S * 6))};
    vec3 p = d * 2.6 + vec3(drift * 0.28, -drift * 0.16, drift * 0.22);
    vec3 warp = vec3(fbm(p + 7.3), fbm(p.zxy + 19.1), fbm(p.yzx - 11.7));
    float cloud = fbm(p + warp * 2.7);
    float veil = smoothstep(0.22, 0.8, cloud);
    float curtain = 0.5 + 0.5 * sin(d.y * 6.0 + warp.x * 8.0 + cloud * 5.0 + drift);
    curtain = pow(curtain, 3.0) * (0.35 + 0.65 * veil);
    vec3 tint = mix(uPalette[0], uPalette[1], smoothstep(0.2, 0.8, warp.y));
    tint = mix(tint, uPalette[2], curtain * 0.45);
    tint = mix(tint, tint.brg, 0.09 + 0.07 * sin(drift + cloud * 4.0));
    float horizon = exp(-abs(d.y) * 4.0);
    // A blue-black floor keeps even the zenith alive, well below crystal/bloom brightness.
    vec3 c = vec3(0.012, 0.016, 0.034) + tint * SKY_GAIN * (0.03 + veil * 0.3 + curtain * 0.14);
    c += mix(vec3(0.02, 0.03, 0.05), tint * 0.16, 0.5) * horizon * SKY_GAIN;
    vec4 bodies = skyBodies(d, uTime, mix(uPalette[1], vec3(0.36, 0.4, 0.52), 0.65), mix(uPalette[2], vec3(0.55, 0.62, 0.8), 0.5),
          mix(uPalette[0], vec3(0.3, 0.36, 0.5), 0.6));
    c = c * (1.0 - bodies.a) + bodies.rgb;
    gl_FragColor = vec4(c, 1.0);
  }
`;
const SKY_SAMPLE = /* glsl */ `
  uniform sampler2D uSky;
  vec2 skyUv(vec3 d) {
    return vec2(atan(d.z, d.x) / 6.2831853 + 0.5, asin(clamp(d.y, -1.0, 1.0)) / 3.1415927 + 0.5);
  }
  vec3 reflectedSky(vec3 d) {
    // An explicit mip level softens the mirror without extra scene renders or blur passes.
    return textureLod(uSky, skyUv(vec3(d.x, abs(d.y), d.z)), 2.0).rgb * 0.48;
  }
`;

const ATMOSPHERE = /* glsl */ `
  uniform float uTime;
  uniform float uFogDensity;
  float visibility(float depth) { return exp(-pow(depth * uFogDensity, 2.0)); }
  vec3 iridescence(vec3 c, float y, float phase) {
    float drift = 0.22 + 0.17 * sin(uTime * ${glslFloat(TAU / (CAMERA_LOOP_S * 2))} + y * 3.4 + phase * 6.2831853);
    return mix(c, c.brg, drift);
  }
`;
const CRYSTAL_VERTEX = /* glsl */ `
  attribute vec3 aColor;
  attribute vec4 aInfo;
  varying vec3 vColor;
  varying vec4 vInfo;
  varying float vY;
  varying float vFacet;
  varying float vDepth;
  varying vec3 vWorld;
  void main() {
    vY = position.y + 0.5;
    vColor = aColor;
    vInfo = aInfo;
    vec3 p = position;
    // Pinched ends and a slight helical turn give slices an optical, non-architectural silhouette.
    float envelope = (0.6 + 0.4 * smoothstep(0.0, 0.16, vY)) * (1.0 - 0.94 * pow(vY, 7.0));
    float angle = vY * 0.65 + aInfo.x * 6.2831853;
    p.xz = mat2(cos(angle), -sin(angle), sin(angle), cos(angle)) * p.xz * envelope;
    p.y = vY;
    vec4 world = modelMatrix * instanceMatrix * vec4(p, 1.0);
    vWorld = world.xyz;
    vec4 mv = viewMatrix * world;
    vDepth = -mv.z;
    vFacet = 0.5 + 0.5 * sin(atan(normal.z, normal.x) * 2.0 + angle);
    gl_Position = projectionMatrix * mv;
  }
`;
const CRYSTAL_FRAGMENT = /* glsl */ `
  ${ATMOSPHERE}
  uniform float uReflection;
  varying vec3 vColor;
  varying vec4 vInfo;
  varying float vY;
  varying float vFacet;
  varying float vDepth;
  varying vec3 vWorld;
  void main() {
    float phase = vInfo.x;
    float h = vInfo.w;
    float breath = 0.5 - 0.5 * cos(6.2831853 * (uTime / ${BREATH_S.toFixed(1)} + phase));
    float f = vY * h * 0.82 + phase;
    float width = max(fwidth(f), 0.012);
    float d = abs(fract(f) - 0.5);
    float slices = 1.0 - smoothstep(0.055, 0.055 + width, d);
    // Fade subpixel slice patterns to their average, preventing distant moire and shimmer.
    slices = mix(slices, 0.14, smoothstep(0.2, 0.9, width));
    float scan = exp(-pow((vY - fract(uTime / ${glslFloat(BREATH_S * 3)} + phase)) * 16.0, 2.0));
    float beacon = step(1.5, vInfo.z);
    float beat = 0.5 - 0.5 * cos(6.2831853 * (uTime / ${HEARTBEAT_S.toFixed(1)} + phase));
    float dim = mix(vInfo.z, 0.85 + 0.35 * beat, beacon);
    vec3 color = mix(iridescence(vColor, vY, phase), vColor, beacon);
    float light = 0.045 + 0.1 * vFacet + slices * (0.58 + 0.3 * vY + 0.16 * breath);
    light += vInfo.y * scan * 0.4 + pow(vY, 24.0) * 1.6;
    float reflectFade = mix(1.0, 0.3 * exp(-vY * h / 18.0), uReflection);
    float nearFade = smoothstep(1.5, 6.0, vDepth);
    gl_FragColor = vec4(color * light * dim * reflectFade * visibility(vDepth) * nearFade, 0.86);
  }
`;
const LINE_VERTEX = /* glsl */ `
  attribute vec3 aColor;
  attribute vec2 aFlow;
  varying vec3 vColor;
  varying vec2 vFlow;
  varying float vDepth;
  void main() {
    vColor = aColor; vFlow = aFlow;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;
const LINE_FRAGMENT = /* glsl */ `
  ${ATMOSPHERE}
  varying vec3 vColor;
  varying vec2 vFlow;
  varying float vDepth;
  void main() {
    float head = fract(uTime / ${glslFloat(BREATH_S * 6)} + vFlow.y);
    float tail = fract(head - vFlow.x);
    float pulse = exp(-tail * 75.0) * smoothstep(0.0, 0.035, head) * smoothstep(0.0, 0.06, 1.0 - head);
    vec3 c = iridescence(vColor, vFlow.x, vFlow.y);
    gl_FragColor = vec4(c * (0.12 + 2.8 * pulse) * visibility(vDepth), 0.65);
  }
`;
const POINT_VERTEX = /* glsl */ `
  uniform float uTime;
  uniform float uPixels;
  attribute vec3 aColor;
  attribute vec3 aEnd;
  attribute vec4 aInfo;
  varying vec3 vColor;
  varying float vDepth;
  varying float vAlpha;
  void main() {
    vec3 p = position;
    float phase = aInfo.x;
    float breath = 0.5 - 0.5 * cos(6.2831853 * (uTime / ${HEARTBEAT_S.toFixed(1)} + phase));
    vAlpha = 0.65 + 0.35 * breath;
    if (aInfo.z > 0.0) {
      float t = fract(uTime / ${glslFloat(BREATH_S * 6)} + phase);
      p = mix(position, aEnd, t);
      p.y += 4.0 * aInfo.z * t * (1.0 - t);
      vAlpha *= smoothstep(0.0, 0.035, t) * smoothstep(0.0, 0.06, 1.0 - t);
    } else if (aInfo.z < 0.0) {
      p.y += 0.7 * sin(uTime * ${glslFloat(TAU / (BREATH_S * 4))} + phase * 6.2831853);
    }
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vDepth = -mv.z;
    vColor = aColor;
    gl_PointSize = clamp(aInfo.y * uPixels / max(1.0, -mv.z), 1.0, 90.0);
    gl_Position = projectionMatrix * mv;
  }
`;
const POINT_FRAGMENT = /* glsl */ `
  ${ATMOSPHERE}
  varying vec3 vColor;
  varying float vDepth;
  varying float vAlpha;
  void main() {
    float r = length(gl_PointCoord - 0.5) * 2.0;
    float halo = exp(-r * r * 5.0) * 0.22 + exp(-r * r * 40.0) * 1.2;
    halo *= 1.0 - smoothstep(0.75, 1.0, r);
    gl_FragColor = vec4(vColor * halo * vAlpha * visibility(vDepth), 1.0);
  }
`;

// Distant air traffic circling the island above and below its plane, plus sparks falling off its rim.
const TRAFFIC_VERTEX = /* glsl */ `
  uniform float uTime;
  uniform float uPixels;
  attribute vec4 aLane;
  attribute vec4 aSeed;
  attribute vec3 aColor;
  varying vec3 vColor;
  varying float vDepth;
  varying float vAlpha;
  void main() {
    // Vehicles — aLane: radius, altitude, wave amplitude, angular speed; aSeed: angle, trail alpha, size, blink.
    // Sparks (aSeed.w = 2) — aLane: radius, fall depth, -, rate; aSeed: angle, phase, size.
    vec3 p;
    float alpha;
    if (aSeed.w > 1.5) {
      float t = fract(uTime * aLane.w + aSeed.y);
      p = vec3(cos(aSeed.x) * aLane.x, -t * t * aLane.y, sin(aSeed.x) * aLane.x);
      alpha = smoothstep(0.0, 0.06, t) * (1.0 - t);
    } else {
      float theta = aSeed.x + uTime * aLane.w;
      p = vec3(cos(theta) * aLane.x, aLane.y + aLane.z * sin(theta * 2.0 + aLane.x * 0.37), sin(theta) * aLane.x);
      alpha = aSeed.y * mix(1.0, 0.12 + 0.88 * step(0.82, fract(uTime * 0.8 + aSeed.x)), aSeed.w);
    }
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vDepth = -mv.z;
    vAlpha = alpha * smoothstep(6.0, 18.0, vDepth);
    vColor = aColor;
    gl_PointSize = clamp(aSeed.z * uPixels / max(1.0, vDepth), 1.0, 12.0);
    gl_Position = projectionMatrix * mv;
  }
`;
const TRAFFIC_FRAGMENT = /* glsl */ `
  uniform float uFogDensity;
  varying vec3 vColor;
  varying float vDepth;
  varying float vAlpha;
  void main() {
    float r = length(gl_PointCoord - 0.5) * 2.0;
    float halo = (exp(-r * r * 6.0) * 0.25 + exp(-r * r * 36.0)) * (1.0 - smoothstep(0.75, 1.0, r));
    // Lighter extinction than the crystals so the far lanes read through the haze.
    float fog = exp(-pow(vDepth * uFogDensity * 0.33, 2.0));
    gl_FragColor = vec4(vColor * halo * vAlpha * fog, 1.0);
  }
`;

// Bridges: the strongest district-to-district relations as thick tubes with light flowing across.
const BRIDGE_VERTEX = /* glsl */ `
  attribute vec3 aColor;
  attribute vec2 aBridge;
  varying vec3 vColor;
  varying vec2 vBridge;
  varying float vT;
  varying float vDepth;
  void main() {
    vColor = aColor; vBridge = aBridge; vT = uv.x;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;
const BRIDGE_FRAGMENT = /* glsl */ `
  ${ATMOSPHERE}
  varying vec3 vColor;
  varying vec2 vBridge;
  varying float vT;
  varying float vDepth;
  void main() {
    // aBridge: phase, weight. More shared links → brighter tube and more frequent light beads.
    float beads = 2.0 + floor(vBridge.y * 4.0);
    float bead = pow(0.5 + 0.5 * cos(6.2831853 * (vT * beads - uTime / ${glslFloat(BREATH_S * 1.4)} - vBridge.x)), 22.0);
    float ends = smoothstep(0.0, 0.05, vT) * smoothstep(0.0, 0.05, 1.0 - vT);
    float light = (0.018 + 0.035 * vBridge.y + bead * (0.55 + 0.6 * vBridge.y)) * ends;
    // Close tubes fill the frame; fade them early so they never curtain the spires.
    gl_FragColor = vec4(vColor * light * visibility(vDepth) * smoothstep(12.0, 45.0, vDepth), 1.0);
  }
`;

// Spotlight: one note at a time lights up with all its links sprouting toward the linked spires.
const FOCUS_LINE_VERTEX = /* glsl */ `
  attribute vec3 aColor;
  attribute vec2 aFlow;
  varying vec3 vColor;
  varying vec2 vFlow;
  varying float vDepth;
  void main() {
    vColor = aColor; vFlow = aFlow;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;
const FOCUS_ENVELOPE = /* glsl */ `
  uniform float uFocusAge;
  uniform float uFocusLife;
  float focusEnvelope() {
    return smoothstep(0.0, 1.0, uFocusAge) * (1.0 - smoothstep(uFocusLife - 1.8, uFocusLife, uFocusAge));
  }
  /** 0..1 share of a link already drawn, from the focus outward, after its stagger delay. */
  float focusGrowth(float delay) { return clamp((uFocusAge - delay) / ${glslFloat(FOCUS_GROW_S)}, 0.0, 1.0); }
`;
const FOCUS_LINE_FRAGMENT = /* glsl */ `
  ${ATMOSPHERE}
  ${FOCUS_ENVELOPE}
  varying vec3 vColor;
  varying vec2 vFlow;
  varying float vDepth;
  void main() {
    // aFlow: position along the link (0 = focus), stagger delay.
    float grow = focusGrowth(vFlow.y);
    float drawn = 1.0 - smoothstep(grow - 0.02, grow, vFlow.x);
    float tip = exp(-pow((vFlow.x - grow) * 28.0, 2.0)) * (1.0 - step(1.0, grow));
    float settled = step(1.0, grow);
    float pulse = pow(0.5 + 0.5 * cos(6.2831853 * (vFlow.x * 1.5 - (uFocusAge - vFlow.y) * 0.5)), 24.0) * settled;
    float light = (0.32 + 1.6 * pulse) * drawn + tip * 2.4;
    gl_FragColor = vec4(vColor * light * focusEnvelope() * visibility(vDepth) * smoothstep(2.0, 8.0, vDepth), 1.0);
  }
`;
const FOCUS_POINT_VERTEX = /* glsl */ `
  ${FOCUS_ENVELOPE}
  uniform float uTime;
  uniform float uPixels;
  attribute vec3 aColor;
  attribute vec3 aInfo;
  varying vec3 vColor;
  varying float vDepth;
  varying float vAlpha;
  void main() {
    // aInfo: size, delay, 1 for the focus itself. Linked tips light up when their link arrives.
    float arrive = aInfo.z > 0.5 ? smoothstep(0.0, 0.8, uFocusAge) : smoothstep(0.85, 1.0, focusGrowth(aInfo.y));
    float breath = aInfo.z > 0.5 ? 0.85 + 0.15 * sin(uTime * 2.4) : 1.0;
    vAlpha = arrive * focusEnvelope() * breath;
    vColor = aColor;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vDepth = -mv.z;
    gl_PointSize = clamp(aInfo.x * uPixels / max(1.0, vDepth), 1.0, 120.0) * (0.7 + 0.3 * arrive);
    gl_Position = projectionMatrix * mv;
  }
`;

export const createCiudadScene: SceneFactory = async (container, graph, options) => {
  const [THREE, { EffectComposer }, { RenderPass }, { UnrealBloomPass }, { OutputPass }, { mergeGeometries }] = await Promise.all([
    import("three"), import("three/examples/jsm/postprocessing/EffectComposer.js"),
    import("three/examples/jsm/postprocessing/RenderPass.js"), import("three/examples/jsm/postprocessing/UnrealBloomPass.js"),
    import("three/examples/jsm/postprocessing/OutputPass.js"), import("three/examples/jsm/utils/BufferGeometryUtils.js"),
  ]);
  const preview = options.preview;
  const pace = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.5 : 1;
  const pixelRatio = () => Math.min(window.devicePixelRatio || 1, preview ? PREVIEW_PIXEL_RATIO : MAX_PIXEL_RATIO);
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance" });
  const background = new THREE.Color(MAPA_BACKGROUND);
  renderer.setPixelRatio(pixelRatio());
  renderer.setClearColor(background);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.92;
  const canvas = renderer.domElement;
  canvas.style.cssText = `position:absolute;inset:0;width:100%;height:100%;display:block;opacity:0;transition:opacity ${FADE_IN_MS}ms ease-in-out;pointer-events:none`;
  container.appendChild(canvas);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(64, 16 / 9, 0.25, 1600);
  const uniforms = { uTime: { value: 0 }, uFogDensity: { value: FOG_DENSITY }, uPixels: { value: 720 } };
  const persistent: Disposable[] = [];
  const own = <T extends Disposable>(resource: T): T => { persistent.push(resource); return resource; };

  const skyTarget = own(new THREE.WebGLRenderTarget(preview ? 256 : 768, preview ? 128 : 384, {
    type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping,
  }));
  const skyUniforms = { uSky: { value: skyTarget.texture } };
  const palette = [0, 3, 6].map((i) => new THREE.Color(COMMUNITY_COLORS[i]));
  const nebulaMaterial = own(new THREE.ShaderMaterial({
    defines: { SKY_OCTAVES: preview ? 2 : 4 },
    uniforms: { uTime: uniforms.uTime, uPalette: { value: palette } },
    depthTest: false, depthWrite: false,
    vertexShader: `varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.0,1.0);}`,
    fragmentShader: NEBULA_FRAGMENT,
  }));
  const nebulaScene = new THREE.Scene();
  nebulaScene.add(new THREE.Mesh(own(new THREE.PlaneGeometry(2, 2)), nebulaMaterial));
  const nebulaCamera = new THREE.Camera();
  let skyUpdatedAt = -Infinity;
  const updateSky = (force = false) => {
    if (!force && uniforms.uTime.value - skyUpdatedAt < SKY_UPDATE_S * (preview ? 2 : 1)) return;
    const previousTarget = renderer.getRenderTarget();
    try {
      renderer.setRenderTarget(skyTarget);
      renderer.render(nebulaScene, nebulaCamera);
      skyUpdatedAt = uniforms.uTime.value;
    } finally { renderer.setRenderTarget(previousTarget); }
  };
  const setSkyPalette = (cityLayout: CityLayout) => {
    const colors = [...new Set(cityLayout.districts.map((d) => d.color))];
    palette.forEach((c, i) => c.set(colors.length ? colors[Math.floor(i * colors.length / palette.length)] : COMMUNITY_COLORS[i * 3]));
    updateSky(true);
  };
  const skyGeometry = own(new THREE.SphereGeometry(1300, 24, 16));
  const skyMaterial = own(new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false,
    uniforms: { ...skyUniforms, uTime: uniforms.uTime, uPalette: { value: palette } },
    vertexShader: `varying vec3 vDir; void main(){vDir=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`,
    fragmentShader: /* glsl */ `
      ${SKY_SAMPLE}
      ${SKY_BODIES}
      ${METEORS}
      uniform float uTime;
      uniform vec3 uPalette[3];
      varying vec3 vDir;
      float hash21(vec2 p) {
        vec3 q = fract(vec3(p.xyx) * 0.1031);
        q += dot(q, q.yzx + 33.33);
        return fract((q.x + q.y) * q.z);
      }
      void main() {
        vec3 d = normalize(vDir);
        vec2 uv = skyUv(d);
        vec3 c = textureLod(uSky, uv, 0.0).rgb;
        // Stable, sparse subpixel stars are evaluated only on the dome, never in its blurred mirror.
        vec2 cell = uv * vec2(${glslFloat(preview ? 320 : 640)}, ${glslFloat(preview ? 160 : 320)});
        vec2 id = floor(cell);
        float seed = hash21(id);
        vec2 offset = 0.25 + 0.5 * vec2(hash21(id + 13.7), hash21(id + 31.3));
        vec2 delta = fract(cell) - offset;
        float footprint = max(length(fwidth(d)) * ${glslFloat((preview ? 320 : 640) / TAU)}, 0.025);
        float radius = 0.065 + 0.025 * seed;
        float star = exp(-dot(delta, delta) / (radius * radius + footprint * footprint));
        star *= radius * radius / (radius * radius + footprint * footprint);
        star *= step(0.997, seed) * (1.0 - smoothstep(0.8, 0.98, abs(d.y)));
        // The baked sky already holds a soft planet; the sharp copy replaces it on the dome.
        vec4 bodies = skyBodies(d, uTime, mix(uPalette[1], vec3(0.36, 0.4, 0.52), 0.65), mix(uPalette[2], vec3(0.55, 0.62, 0.8), 0.5),
          mix(uPalette[0], vec3(0.3, 0.36, 0.5), 0.6));
        c = c * (1.0 - bodies.a) + bodies.rgb;
        c += vec3(0.36, 0.43, 0.55) * star * (1.0 - bodies.a);
        float meteor = meteors(d, uTime, length(fwidth(d)) * 1.2) * (1.0 - bodies.a);
        c += vec3(0.78, 0.86, 1.0) * meteor * 1.6;
        gl_FragColor = vec4(c, 1.0);
      }`,
  }));
  const sky = new THREE.Mesh(skyGeometry, skyMaterial);
  sky.renderOrder = -10;
  sky.frustumCulled = false;
  scene.add(sky);

  // One HDR scene render, a half-resolution bloom chain; no second reflective scene render or MSAA.
  const target = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, depthBuffer: true });
  const composer = own(new EffectComposer(renderer, target));
  const renderPass = own(new RenderPass(scene, camera));
  const bloom = own(new UnrealBloomPass(new THREE.Vector2(2, 2), 0.55, 0.5, 0.72));
  const output = own(new OutputPass());
  composer.addPass(renderPass); composer.addPass(bloom); composer.addPass(output);

  function buildCity(layout: CityLayout): City {
    const group = new THREE.Group();
    const local: Disposable[] = [];
    const keep = <T extends Disposable>(resource: T): T => { local.push(resource); return resource; };
    const dispose = () => { group.removeFromParent(); group.clear(); for (const resource of local) resource.dispose(); };
    try {
      const color = new THREE.Color();
      const nodes = [...layout.towers.map((t) => ({ ...t, dim: t.archived ? 0.27 : 1 })),
        ...layout.beacons.map((b) => ({ ...b, dim: 2, recency: 0 }))];
      const geometry = keep(new THREE.CylinderGeometry(0.5, 0.5, 1, 6, 24, true));
      const colors = new Float32Array(nodes.length * 3);
      const info = new Float32Array(nodes.length * 4);
      nodes.forEach((n, i) => {
        color.set(n.color); colors.set([color.r, color.g, color.b], i * 3);
        info.set([n.phase, n.recency, n.dim, n.h], i * 4);
      });
      geometry.setAttribute("aColor", new THREE.InstancedBufferAttribute(colors, 3));
      geometry.setAttribute("aInfo", new THREE.InstancedBufferAttribute(info, 4));
      const crystalMaterial = (reflection: number) => keep(new THREE.ShaderMaterial({
        uniforms: { ...uniforms, uReflection: { value: reflection } }, vertexShader: CRYSTAL_VERTEX, fragmentShader: CRYSTAL_FRAGMENT,
        transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
      }));
      const crystals = keep(new THREE.InstancedMesh(geometry, crystalMaterial(0), nodes.length));
      const reflections = keep(new THREE.InstancedMesh(geometry, crystalMaterial(1), nodes.length));
      reflections.scale.y = -1;
      reflections.renderOrder = -2;
      const matrix = new THREE.Matrix4();
      nodes.forEach((n, i) => {
        matrix.makeScale(n.w, n.h, n.w); matrix.setPosition(n.x, 0.12, n.z);
        crystals.setMatrixAt(i, matrix); reflections.setMatrixAt(i, matrix);
      });
      crystals.instanceMatrix.needsUpdate = true; reflections.instanceMatrix.needsUpdate = true;
      crystals.frustumCulled = false; reflections.frustumCulled = false;
      group.add(crystals, reflections);

      // Tinted pools and faint contour rings locate communities without a literal street grid.
      const poolGeometry = keep(new THREE.PlaneGeometry(1, 1));
      poolGeometry.rotateX(-Math.PI / 2);
      const poolColors = new Float32Array(layout.districts.length * 3);
      layout.districts.forEach((d, i) => { color.set(d.color); poolColors.set([color.r, color.g, color.b], i * 3); });
      poolGeometry.setAttribute("aColor", new THREE.InstancedBufferAttribute(poolColors, 3));
      const poolMaterial = keep(new THREE.ShaderMaterial({
        uniforms, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
        vertexShader: `attribute vec3 aColor; varying vec3 vColor; varying vec2 vUv; varying float vDepth;
          void main(){vColor=aColor;vUv=uv;vec4 mv=modelViewMatrix*instanceMatrix*vec4(position,1.0);vDepth=-mv.z;gl_Position=projectionMatrix*mv;}`,
        fragmentShader: `${ATMOSPHERE} varying vec3 vColor; varying vec2 vUv; varying float vDepth;
          void main(){float r=length(vUv-0.5)*2.0;float edge=1.0-smoothstep(0.6,1.0,r);
          float rings=pow(0.5+0.5*cos(r*48.0),24.0)*0.02;
          gl_FragColor=vec4(vColor*(exp(-r*r*4.0)*0.045+rings)*edge*visibility(vDepth),1.0);}`,
      }));
      const pools = keep(new THREE.InstancedMesh(poolGeometry, poolMaterial, layout.districts.length));
      layout.districts.forEach((d, i) => { matrix.makeScale(d.size * 1.35, 1, d.size * 1.35); matrix.setPosition(d.x, 0.025, d.z); pools.setMatrixAt(i, matrix); });
      pools.instanceMatrix.needsUpdate = true; pools.frustumCulled = false; group.add(pools);

      // The city floats in open space: a finite glass island, mirror inside, light at its edge.
      const reach = Math.max(layout.routeRadius, Math.hypot(Math.max(Math.abs(layout.bounds.minX), Math.abs(layout.bounds.maxX)),
        Math.max(Math.abs(layout.bounds.minZ), Math.abs(layout.bounds.maxZ))));
      const islandRadius = reach * 1.12;
      const groundGeometry = keep(new THREE.CircleGeometry(islandRadius * 1.03, preview ? 96 : 192));
      groundGeometry.rotateX(-Math.PI / 2);
      const groundMaterial = keep(new THREE.ShaderMaterial({
        uniforms: { ...uniforms, ...skyUniforms, uExtent: { value: reach }, uIsland: { value: islandRadius } },
        transparent: true, depthWrite: false,
        vertexShader: `varying vec3 vWorld;void main(){vWorld=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`,
        fragmentShader: `${ATMOSPHERE} ${SKY_SAMPLE}
          uniform float uExtent; uniform float uIsland; varying vec3 vWorld;
          void main() {
            vec3 incident = normalize(vWorld - cameraPosition);
            vec3 c = reflectedSky(reflect(incident, vec3(0.0, 1.0, 0.0)));
            float r = length(vWorld.xz);
            float phase = r * 0.075 - uTime * ${glslFloat(TAU / (BREATH_S * 8))};
            float width = fwidth(phase);
            float rings = pow(0.5 + 0.5 * cos(phase), 12.0) * (1.0 - smoothstep(0.3, 1.5, width));
            float outskirts = smoothstep(uExtent * 0.3, uExtent * 1.2, r);
            vec3 tint = textureLod(uSky, skyUv(normalize(vec3(vWorld.x * 0.002, 0.7, vWorld.z * 0.002))), 3.0).rgb;
            c += tint * (0.12 + rings * 0.5) * outskirts;
            float edge = r / uIsland;
            float rim = exp(-pow((edge - 0.985) / (0.006 + max(fwidth(edge), 0.002)), 2.0));
            c += mix(tint * 3.0, vec3(0.5, 0.65, 0.9), 0.4) * rim * 0.5;
            // Glassy: the space below shows faintly through the floor and fully past the rim.
            float body = 0.5 * (1.0 - smoothstep(0.9, 0.985, edge));
            gl_FragColor = vec4(c, max(body, rim * 0.8) * (1.0 - step(1.02, edge)));
          }`,
      }));
      const ground = new THREE.Mesh(groundGeometry, groundMaterial);
      ground.position.y = -0.02; ground.renderOrder = -1; group.add(ground);

      const links = preview ? layout.packets.slice(0, 65) : layout.packets;
      const linePositions: number[] = [], lineColors: number[] = [], flow: number[] = [];
      const endColor = new THREE.Color();
      const steps = preview ? 32 : 56;
      for (const packet of links) {
        const startColor = new THREE.Color(packet.color); endColor.set(packet.endColor);
        for (let j = 0; j < steps; j++) for (const t of [j / steps, (j + 1) / steps]) {
          const p = cityArcAt(packet, t); linePositions.push(p.x, p.y, p.z);
          color.copy(startColor).lerp(endColor, t); lineColors.push(color.r, color.g, color.b); flow.push(t, packet.phase);
        }
      }
      const lineGeometry = keep(new THREE.BufferGeometry());
      lineGeometry.setAttribute("position", new THREE.Float32BufferAttribute(linePositions, 3));
      lineGeometry.setAttribute("aColor", new THREE.Float32BufferAttribute(lineColors, 3));
      lineGeometry.setAttribute("aFlow", new THREE.Float32BufferAttribute(flow, 2));
      const lineMaterial = keep(new THREE.ShaderMaterial({ uniforms, vertexShader: LINE_VERTEX, fragmentShader: LINE_FRAGMENT,
        transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
      group.add(new THREE.LineSegments(lineGeometry, lineMaterial));

      if (layout.bridges.length) {
        const tubes = layout.bridges.map((bridge) => {
          const curve = new THREE.CatmullRomCurve3(Array.from({ length: 25 }, (_, i) => {
            const p = cityArcAt(bridge, i / 24); return new THREE.Vector3(p.x, p.y, p.z);
          }));
          const tube = new THREE.TubeGeometry(curve, preview ? 48 : 96, 0.1 + 0.26 * bridge.weight, 6, false);
          const uv = tube.getAttribute("uv");
          const tint = new Float32Array(uv.count * 3), info = new Float32Array(uv.count * 2);
          const startColor = new THREE.Color(bridge.color); endColor.set(bridge.endColor);
          for (let i = 0; i < uv.count; i++) {
            color.copy(startColor).lerp(endColor, uv.getX(i)).toArray(tint, i * 3);
            info.set([bridge.phase, bridge.weight], i * 2);
          }
          tube.setAttribute("aColor", new THREE.BufferAttribute(tint, 3));
          tube.setAttribute("aBridge", new THREE.BufferAttribute(info, 2));
          return tube;
        });
        const bridgeGeometry = keep(mergeGeometries(tubes));
        for (const tube of tubes) tube.dispose();
        const bridgeMaterial = keep(new THREE.ShaderMaterial({ uniforms, vertexShader: BRIDGE_VERTEX, fragmentShader: BRIDGE_FRAGMENT,
          transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
        const bridgeMesh = new THREE.Mesh(bridgeGeometry, bridgeMaterial); bridgeMesh.frustumCulled = false; group.add(bridgeMesh);
      }

      // Tips, agent halos, event embers and traveling synapses share one GPU particle draw.
      const points: number[] = [], pointColors: number[] = [], ends: number[] = [], pointInfo: number[] = [];
      const addPoint = (x: number, y: number, z: number, hex: string, phase: number, size: number, lift = 0, end = { x, y, z }, energy = 1) => {
        points.push(x, y, z); ends.push(end.x, end.y, end.z); color.set(hex).multiplyScalar(energy);
        pointColors.push(color.r, color.g, color.b); pointInfo.push(phase, size, lift, 0);
      };
      for (const t of layout.towers) addPoint(t.x, t.h + 0.12, t.z, t.color, t.phase, 1.2 + t.recency * 1.5, 0, undefined, t.archived ? 0.25 : 1.3);
      for (const b of layout.beacons) addPoint(b.x, b.h + 0.4, b.z, b.color, b.phase, 5, 0, undefined, 2);
      for (const m of layout.markers) addPoint(m.x, 0.3, m.z, m.color, m.phase, 1.6);
      for (const p of links) addPoint(p.start.x, p.start.y, p.start.z, p.color, p.phase, 2.7, p.lift, p.end, 2.8);
      const dustCount = preview ? 170 : 620;
      const extent = Math.max(120, layout.routeRadius * 2.2);
      for (let i = 0; i < dustCount; i++) {
        const random = (axis: string) => hashId(`dust:${i}:${axis}`) / 0x100000000;
        addPoint((random("x") - 0.5) * extent * 2, -75 + random("y") * 180, (random("z") - 0.5) * extent * 2,
          i % 3 ? "#779ed0" : "#bba5e8", random("phase"), 0.5 + random("size") * 0.7, -1, undefined, 0.38);
      }
      const pointGeometry = keep(new THREE.BufferGeometry());
      pointGeometry.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
      pointGeometry.setAttribute("aColor", new THREE.Float32BufferAttribute(pointColors, 3));
      pointGeometry.setAttribute("aEnd", new THREE.Float32BufferAttribute(ends, 3));
      pointGeometry.setAttribute("aInfo", new THREE.Float32BufferAttribute(pointInfo, 4));
      const pointMaterial = keep(new THREE.ShaderMaterial({ uniforms, vertexShader: POINT_VERTEX, fragmentShader: POINT_FRAGMENT,
        transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
      const particles = new THREE.Points(pointGeometry, pointMaterial); particles.frustumCulled = false; group.add(particles);

      // Lanes ring the island above and below its plane; sparks drip off its rim. Deterministic per id.
      const lanes: number[] = [], seeds: number[] = [], trafficColors: number[] = [];
      const laneCount = preview ? 4 : 9, perLane = preview ? 8 : 16, TRAIL = 4;
      for (let lane = 0; lane < laneCount; lane++) {
        const random = (axis: string) => hashId(`lane:${lane}:${axis}`) / 0x100000000;
        const radius = islandRadius + 25 + random("r") * 130;
        const direction = random("dir") < 0.5 ? -1 : 1;
        const omega = direction * (6 + random("v") * 8) / radius;
        const lane4 = [radius, (random("y") - 0.45) * 150, 3 + random("a") * 9, omega];
        for (let v = 0; v < perLane; v++) {
          const pick = (axis: string) => hashId(`car:${lane}:${v}:${axis}`) / 0x100000000;
          // Convoys: vehicles cluster around three anchors per lane instead of spreading evenly.
          const angle = (Math.floor(pick("c") * 3) / 3 + pick("o") * 0.08 + random("o")) * TAU;
          const kind = pick("k");
          const blink = kind > 0.9 ? 1 : 0;
          color.set(blink ? "#ff5a5a" : kind > 0.68 ? "#9fd6ff" : "#ffd6a0").multiplyScalar(blink ? 1.4 : 1.1);
          for (let j = 0; j < TRAIL; j++) {
            lanes.push(...lane4);
            seeds.push(angle - direction * j * 1.1 / radius, blink && j ? 0 : (1 - j / TRAIL) ** 1.6, j ? 0.55 : 0.85, blink);
            trafficColors.push(color.r, color.g, color.b);
          }
        }
      }
      const sparkCount = preview ? 60 : 260;
      color.set("#9cc8ff");
      for (let i = 0; i < sparkCount; i++) {
        const pick = (axis: string) => hashId(`spark:${i}:${axis}`) / 0x100000000;
        lanes.push(islandRadius * (0.97 + pick("r") * 0.04), 50 + pick("d") * 90, 0, 1 / (9 + pick("t") * 9));
        seeds.push(pick("a") * TAU, pick("p"), 0.45 + pick("s") * 0.3, 2);
        trafficColors.push(color.r, color.g, color.b);
      }
      const trafficGeometry = keep(new THREE.BufferGeometry());
      trafficGeometry.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(lanes.length / 4 * 3), 3));
      trafficGeometry.setAttribute("aLane", new THREE.Float32BufferAttribute(lanes, 4));
      trafficGeometry.setAttribute("aSeed", new THREE.Float32BufferAttribute(seeds, 4));
      trafficGeometry.setAttribute("aColor", new THREE.Float32BufferAttribute(trafficColors, 3));
      const trafficMaterial = keep(new THREE.ShaderMaterial({ uniforms, vertexShader: TRAFFIC_VERTEX, fragmentShader: TRAFFIC_FRAGMENT,
        transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
      const traffic = new THREE.Points(trafficGeometry, trafficMaterial); traffic.frustumCulled = false; group.add(traffic);
      return { group, dispose };
    } catch (error) { dispose(); throw error; }
  }

  const MAX_FOCUS = 28;
  const focusUniforms = { ...uniforms, uFocusAge: { value: 0 }, uFocusLife: { value: FOCUS_S } };
  const focusLineGeometry = own(new THREE.BufferGeometry());
  const focusLinePositions = new Float32Array(MAX_FOCUS * FOCUS_STEPS * 2 * 3);
  const focusLineColors = new Float32Array(focusLinePositions.length);
  const focusLineFlow = new Float32Array(MAX_FOCUS * FOCUS_STEPS * 2 * 2);
  focusLineGeometry.setAttribute("position", new THREE.BufferAttribute(focusLinePositions, 3).setUsage(THREE.DynamicDrawUsage));
  focusLineGeometry.setAttribute("aColor", new THREE.BufferAttribute(focusLineColors, 3).setUsage(THREE.DynamicDrawUsage));
  focusLineGeometry.setAttribute("aFlow", new THREE.BufferAttribute(focusLineFlow, 2).setUsage(THREE.DynamicDrawUsage));
  focusLineGeometry.setDrawRange(0, 0);
  const focusLines = new THREE.LineSegments(focusLineGeometry, own(new THREE.ShaderMaterial({ uniforms: focusUniforms,
    vertexShader: FOCUS_LINE_VERTEX, fragmentShader: FOCUS_LINE_FRAGMENT, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })));
  const focusPointGeometry = own(new THREE.BufferGeometry());
  const focusPointPositions = new Float32Array((MAX_FOCUS + 1) * 3);
  const focusPointColors = new Float32Array(focusPointPositions.length);
  const focusPointInfo = new Float32Array(focusPointPositions.length);
  focusPointGeometry.setAttribute("position", new THREE.BufferAttribute(focusPointPositions, 3).setUsage(THREE.DynamicDrawUsage));
  focusPointGeometry.setAttribute("aColor", new THREE.BufferAttribute(focusPointColors, 3).setUsage(THREE.DynamicDrawUsage));
  focusPointGeometry.setAttribute("aInfo", new THREE.BufferAttribute(focusPointInfo, 3).setUsage(THREE.DynamicDrawUsage));
  focusPointGeometry.setDrawRange(0, 0);
  const focusPoints = new THREE.Points(focusPointGeometry, own(new THREE.ShaderMaterial({ uniforms: focusUniforms,
    vertexShader: FOCUS_POINT_VERTEX, fragmentShader: POINT_FRAGMENT, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })));
  focusLines.frustumCulled = false; focusPoints.frustumCulled = false;
  scene.add(focusLines, focusPoints);
  const recentFocus: CityFocus[] = [];
  const toFocus = new THREE.Vector3(), forward = new THREE.Vector3();
  /** Spotlight the best-linked note ahead of the camera, avoiding the last few. */
  const pickFocus = (): CityFocus | null => {
    camera.getWorldDirection(forward);
    let best: CityFocus | null = null, bestScore = 0;
    for (const focus of layout.focuses) {
      if (recentFocus.includes(focus)) continue;
      toFocus.set(focus.x, focus.y * 0.6, focus.z).sub(camera.position);
      const distance = toFocus.length();
      if (distance < FOCUS_NEAR || distance > FOCUS_FAR) continue;
      const facing = toFocus.dot(forward) / distance;
      if (facing < FOCUS_VIEW_COS) continue;
      const score = Math.log1p(focus.links) * (0.6 + Math.random()) * facing;
      if (score > bestScore) { best = focus; bestScore = score; }
    }
    // Nothing ahead (e.g. a climb): fall back to any well-linked note so the cycle never stalls.
    return best ?? layout.focuses[Math.floor(Math.random() * Math.min(40, layout.focuses.length))] ?? null;
  };
  const showFocus = (focus: CityFocus | null) => {
    focusUniforms.uFocusAge.value = 0;
    if (!focus) { focusLineGeometry.setDrawRange(0, 0); focusPointGeometry.setDrawRange(0, 0); return; }
    recentFocus.push(focus); if (recentFocus.length > 6) recentFocus.shift();
    const start = new THREE.Color(focus.color), end = new THREE.Color(), mixed = new THREE.Color();
    const links = focus.neighbors.slice(0, MAX_FOCUS);
    focusPointPositions.set([focus.x, focus.y, focus.z], 0);
    focusPointColors.set([start.r * 1.6, start.g * 1.6, start.b * 1.6], 0);
    focusPointInfo.set([9, 0, 1], 0);
    let v = 0;
    links.forEach((neighbor, i) => {
      // Stagger the sprouting so the links fan out one after another instead of all at once.
      const delay = 0.4 + 1.4 * i / Math.max(1, links.length);
      const arc = { start: { x: focus.x, y: focus.y, z: focus.z }, end: neighbor,
        lift: 4 + Math.hypot(neighbor.x - focus.x, neighbor.z - focus.z) * 0.28 };
      end.set(neighbor.color);
      for (let j = 0; j < FOCUS_STEPS; j++) for (const t of [j / FOCUS_STEPS, (j + 1) / FOCUS_STEPS]) {
        const p = cityArcAt(arc, t);
        focusLinePositions.set([p.x, p.y, p.z], v * 3);
        mixed.copy(start).lerp(end, t).toArray(focusLineColors, v * 3);
        focusLineFlow.set([t, delay], v * 2);
        v++;
      }
      focusPointPositions.set([neighbor.x, neighbor.y, neighbor.z], (i + 1) * 3);
      end.toArray(focusPointColors, (i + 1) * 3);
      focusPointInfo.set([3.2, delay, 0], (i + 1) * 3);
    });
    focusLineGeometry.setDrawRange(0, v);
    focusPointGeometry.setDrawRange(0, links.length + 1);
    for (const geometry of [focusLineGeometry, focusPointGeometry]) {
      for (const attribute of Object.values(geometry.attributes)) attribute.needsUpdate = true;
    }
  };

  let layout: CityLayout;
  let city: City;
  try { layout = buildCityLayout(graph); setSkyPalette(layout); city = buildCity(layout); }
  catch (error) { for (const resource of persistent) resource.dispose(); renderer.dispose(); renderer.forceContextLoss(); canvas.remove(); throw error; }
  scene.add(city.group);
  const look = new THREE.Vector3();
  const aim = new THREE.Matrix4();
  const aimQuaternion = new THREE.Quaternion();
  const rollQuaternion = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const forwardAxis = new THREE.Vector3(0, 0, 1);
  let bank = 0;
  let elapsed = 0, last = 0, raf = 0;
  let paused = false, destroyed = false;
  let swapTimer: ReturnType<typeof setTimeout> | null = null;
  let cameraReset = true;
  const updateCamera = (delta: number) => {
    const pose = cityCameraAt(layout, elapsed);
    // Timing already limits 3D speed. Position smoothing would cut across protected corridors.
    camera.position.set(pose.position.x, pose.position.y, pose.position.z);
    look.set(pose.target.x, pose.target.y, pose.target.z);
    aim.lookAt(camera.position, look, up);
    aimQuaternion.setFromRotationMatrix(aim);
    bank = cameraReset ? pose.bank : bank + (pose.bank - bank) * (1 - Math.exp(-delta * pace / BANK_EASE_S));
    aimQuaternion.multiply(rollQuaternion.setFromAxisAngle(forwardAxis, bank));
    if (cameraReset) camera.quaternion.copy(aimQuaternion);
    else camera.quaternion.slerp(aimQuaternion, 1 - Math.exp(-delta * pace / LOOK_EASE_S));
    cameraReset = false;
    sky.position.copy(camera.position);
  };
  function resize() {
    if (destroyed) return;
    const width = Math.max(2, container.clientWidth || window.innerWidth);
    const height = Math.max(2, container.clientHeight || window.innerHeight);
    const pr = pixelRatio();
    renderer.setPixelRatio(pr); renderer.setSize(width, height, false);
    composer.setPixelRatio(pr); composer.setSize(width, height);
    bloom.setSize(width * pr * (preview ? 0.4 : 0.5), height * pr * (preview ? 0.4 : 0.5));
    uniforms.uPixels.value = height * pr;
    camera.aspect = width / height; camera.updateProjectionMatrix();
  }
  resize(); updateCamera(0); showFocus(pickFocus());
  const observer = new ResizeObserver(resize); observer.observe(container);
  window.addEventListener("resize", resize);
  const frame = (now: number) => {
    if (paused || destroyed) return;
    raf = requestAnimationFrame(frame);
    const delta = last ? Math.min(0.05, (now - last) / 1000) : 0;
    last = now; elapsed += delta * pace; uniforms.uTime.value = elapsed;
    updateCamera(delta); updateSky();
    focusUniforms.uFocusAge.value += delta * pace;
    if (focusUniforms.uFocusAge.value >= FOCUS_S) showFocus(pickFocus());
    composer.render(delta);
    if (canvas.style.opacity === "0" && swapTimer === null) canvas.style.opacity = "1";
  };
  raf = requestAnimationFrame(frame);
  const api: ProtectorScene = {
    updateGraph(next) {
      if (destroyed) return;
      canvas.style.transitionDuration = `${SWAP_FADE_MS}ms`;
      canvas.style.opacity = "0";
      if (swapTimer !== null) clearTimeout(swapTimer);
      swapTimer = setTimeout(() => {
        swapTimer = null;
        if (destroyed) return;
        try {
          const nextLayout = buildCityLayout(next);
          const nextCity = buildCity(nextLayout);
          city.dispose(); city = nextCity; layout = nextLayout;
          scene.add(city.group); cameraReset = true;
          setSkyPalette(layout);
          recentFocus.length = 0;
          // Render while fully veiled, including when paused, before fading the new graph in.
          updateCamera(0); showFocus(pickFocus()); composer.render(0);
        } catch { /* Keep the previous scene when incoming data cannot be laid out. */ }
        canvas.style.opacity = "1";
      }, SWAP_FADE_MS + 30);
    },
    setPaused(value) {
      if (destroyed || value === paused) return;
      paused = value;
      if (paused) cancelAnimationFrame(raf);
      else { last = 0; raf = requestAnimationFrame(frame); }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true; cancelAnimationFrame(raf);
      if (swapTimer !== null) clearTimeout(swapTimer);
      observer.disconnect(); window.removeEventListener("resize", resize);
      city.dispose(); scene.clear(); nebulaScene.clear();
      for (const resource of persistent) resource.dispose();
      renderer.dispose(); renderer.forceContextLoss(); canvas.remove();
    },
  };
  return api;
};
