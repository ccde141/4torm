/** Fourteen ordered harmonic strata with calm upper air and denser lower tidal swells. */
export const TIDE_ATMOSPHERE = {
  intensity: 1.04,
  trailSpeed: 0.135,
} as const;

export function tideAtmosphereY(route: number, x: number, phase: number): number {
  const u = route / 13;
  const base = 0.20 + Math.pow(u, 1.16) * 0.70;
  const depthWeight = 0.45 + 0.55 * u;
  const primarySwell = 0.017 * depthWeight * Math.sin(3.2 * x + phase * 0.42 + route * 0.18);
  const secondarySwell = 0.006 * depthWeight * Math.sin(6.4 * x - phase * 0.26 + route * 0.09);
  return base + primarySwell + secondarySwell;
}
