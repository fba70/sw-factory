const GLOW = "░▒▓▓▒░";
const TRACK = "·";

/** A sweep frame with the glow centred, for reduced motion and the server render. */
export const sweepStill = (cells: number): number => Math.floor((cells - GLOW.length) / 2);

/** One frame of an indeterminate bar: a shaded block sweeping back and forth along a dotted track of `cells` cells. */
export function sweepFrame(frame: number, cells: number): string {
  const travel = cells - GLOW.length;
  const step = frame % (travel * 2);
  const at = step <= travel ? step : travel * 2 - step;
  return TRACK.repeat(at) + GLOW + TRACK.repeat(travel - at);
}
