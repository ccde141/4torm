const tau = Math.PI * 2;
const glintRoutes = new Set([1, 4, 7, 10, 12]);

function smooth(value: number) {
  const u = Math.max(0, Math.min(1, value));
  return u * u * (3 - 2 * u);
}

/** Per-frame coefficients for a rail in one of the two inward-moving bands. */
export function cycloneRail(route: number, seconds: number, travelSeconds = seconds, lightSeconds = seconds) {
  const side = route < 7 ? -1 : 1;
  const lane = side < 0 ? route : 13 - route;
  const pairClock = seconds * (.19 + .017 * Math.sin(lane * 1.33)) + .42 * lane;
  const breath = seconds * (.17 + .026 * Math.cos(route)) + route * 1.73;
  const phase = pairClock + .34 * Math.sin(seconds * .135 + lane * .81)
    + side * .16 + .30 * Math.sin(breath);
  const amplitude = .062 * (1 + .08 * Math.sin(.71 * breath + .8));
  const travel = travelSeconds + side * .21 * Math.sin(tau * travelSeconds / 79 + lane * .91);
  const progress = ((travel / 32 + lane / 7) % 1 + 1) % 1;
  const distance = .628 * (1 - progress) ** 1.22 - .032 * smooth((progress - .63) / .30);
  const waveScale = .84 + .16 * smooth((1 - progress) / .23);
  const swellPhase = -.57 * pairClock + .66 * Math.sin(breath);

  return {
    fade: 1 - smooth((progress - .75) / .25),
    head: glintRoutes.has(route) ? ((lightSeconds * 15 / 64 + route * .37) % 1) * 1.44 - .09 : null,
    y(x: number) {
      const localPhase = 5.4 * x + phase + .37 * Math.sin(3.4 * x - breath);
      const wave = amplitude * Math.sin(localPhase) + .012 * Math.sin(8.1 * x + swellPhase) - .076 * (x - .5);
      return .5 + side * distance + wave * waveScale;
    },
  };
}
