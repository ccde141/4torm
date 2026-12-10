/** Single-cut, left-rise/right-fall geometry relative to the main conversation pane. */
export const CONVECTION_ATMOSPHERE = {
  shear: .85,
  cutWidth: .20,
  intensity: 1.6,
  trailSpeed: .21,
  cutCenters: [.44, .56],
} as const;

function integratedSmooth(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return value - .5;
  return value ** 3 - .5 * value ** 4;
}

function softRamp(x: number, center: number, width: number): number {
  const corner = .012;
  const integrated = (edge: number) => 2 * corner * integratedSmooth((x - edge + corner) / (2 * corner));
  const displacement = (integrated(center - width / 2) - integrated(center + width / 2)) / width;
  return Math.min(1, Math.max(0, displacement));
}

/** Fourteen ordered lanes, two seven-lane bands, zero stagger and zero drift. */
export function convectionAtmosphereY(route: number, x: number): number {
  const upper = route < 7;
  const lane = upper ? route : route - 7;
  const base = (upper ? .148 : .610) + lane * .045;
  const center = CONVECTION_ATMOSPHERE.cutCenters[upper ? 0 : 1] + (lane - 3) * .004;
  const amount = .104 * CONVECTION_ATMOSPHERE.shear * (1 + .022 * Math.sin(lane * 1.2));
  const ramp = softRamp(x, center, CONVECTION_ATMOSPHERE.cutWidth);
  return base + (upper ? -1 : 1) * amount * (upper ? 1 : .85) * ramp;
}
