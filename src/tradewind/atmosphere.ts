/** Fourteen ordered laminar streamlines converging gently across a mid-viewport handoff channel. */
export const TRADEWIND_ATMOSPHERE = {
  intensity: 1.08,
  trailSpeed: 0.245,
} as const;

export function tradewindAtmosphereY(route: number, x: number, phase: number): number {
  const normalized = route / 13;
  const centered = normalized - 0.5;
  const dx = (x - 0.52) / 0.28;
  const channel = Math.exp(-dx * dx);
  const spread = 0.82 * (1 - 0.28 * channel);
  const glide = -0.048 * (x - 0.5) + 0.014 * Math.sin(Math.PI * x);
  const laminar = 0.011 * Math.sin(4.2 * x - phase * 0.72 + route * 0.24);
  return 0.5 + centered * spread + glide + laminar;
}
