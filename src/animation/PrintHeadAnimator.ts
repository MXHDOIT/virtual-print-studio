import { BED_Y, CARD_WIDTH, CROWN_BUILD_HEIGHT, STANDEE_SCALE, SCAN_START, SCAN_END } from '../scene/PrinterModel';

export const SCAN_PASSES = 32;
export const HOME_X = -1.9;
export const HOME_Y = 3.3;
export const ease = (t: number) => { const p = Math.max(0, Math.min(1, t)); return p * p * (3 - 2 * p); };
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const homeHeight = (scale = 1, crowned = false) => Math.max(HOME_Y, BED_Y + (crowned ? CROWN_BUILD_HEIGHT : 1.85) * STANDEE_SCALE * scale + .28);

/** Horizontal sweeps and vertical build height share the controller's progress. */
export function scanPosition(progress: number, scale = 1, crowned = false) {
  const p = Math.max(0, Math.min(0.999999, progress)) * SCAN_PASSES;
  const row = Math.floor(p);
  const fraction = p - row;
  const coverage = (1 - Math.cos(fraction * Math.PI)) / 2;
  const across = row % 2 === 0 ? coverage : 1 - coverage;
  return {
    x: (across - 0.5) * CARD_WIDTH * STANDEE_SCALE * scale,
    y: BED_Y + (lerp(SCAN_START, crowned ? BED_Y + CROWN_BUILD_HEIGHT * STANDEE_SCALE : SCAN_END, progress) - BED_Y) * scale,
  };
}
