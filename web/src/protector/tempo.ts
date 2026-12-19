/**
 * Shared rhythm of the three screensaver scenes ("Protector"). Every scene derives its motion from
 * these values so the three monitors breathe at the same calm pace as the Mapa's idle orbit,
 * without being synchronized frame by frame.
 */

/** Fade from black when the screensaver starts (ms). */
export const FADE_IN_MS = 3200;
/** One full slow camera loop (s). Scenes may use multiples/fractions of it, never faster than 1/4. */
export const CAMERA_LOOP_S = 140;
/** Period of the "breathing" pulse used for glow/opacity oscillations (s). */
export const BREATH_S = 9;
/** Period of the fleet heartbeat (agent health pulses) (s). */
export const HEARTBEAT_S = 6;
/** Upper bound for any camera speed, in scene units per second, to keep motion calm. */
export const MAX_CAMERA_SPEED = 60;
/** Reload the graph data this often (ms). */
export const DATA_REFRESH_MS = 30 * 60 * 1000;
/** Device-pixel-ratio cap per renderer (5K panels at 2x would otherwise cost 4x the fill rate). */
export const MAX_PIXEL_RATIO = 1.5;
/** Pixel-ratio cap in the tiny System Settings preview thumbnail. */
export const PREVIEW_PIXEL_RATIO = 1;

/** Smooth 0..1..0 oscillation for a period in seconds. */
export function breathe(timeS: number, periodS: number = BREATH_S): number {
  return 0.5 - 0.5 * Math.cos((2 * Math.PI * timeS) / periodS);
}
