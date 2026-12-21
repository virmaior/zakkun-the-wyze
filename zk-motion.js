/* Pure frame-diff helpers shared by the viewer.  The server mirror is
 * zk/score.py; tests/test_heat.py runs this module under node and checks the
 * rasteriser and comparator agree.
 *
 * Frames are downscaled to 192x108, each RGB channel is quantised to 8
 * levels, and |ΔR|+|ΔG|+|ΔB| is multiplied by the pixel's heat weight.
 */

export const MOTION_W = 192;
export const MOTION_H = 108;
export const MOTION_SENSITIVITY = 10.0;
const STEP = 255 / 8;

/* Mutate an RGBA byte array in place, quantising RGB and leaving alpha.
 * The result is an integer level (0, 31, 63, ... 255), matching the
 * int(raw // STEP * STEP) used by zk/score.py.  Without the outer floor the
 * Uint8ClampedArray store would round 31.875 up to 32 and the two sides
 * would disagree. */
export function quantiseData(data) {
  for (let i = 0; i < data.length; i += 4) {
    data[i]     = Math.floor(Math.floor(data[i]     / STEP) * STEP);
    data[i + 1] = Math.floor(Math.floor(data[i + 1] / STEP) * STEP);
    data[i + 2] = Math.floor(Math.floor(data[i + 2] / STEP) * STEP);
  }
  return data;
}

export function buildNinth(W = MOTION_W, H = MOTION_H) {
  const m = new Array(W * H);
  const pw = W / 3;
  const ph = H / 3;
  for (let y = 0; y < H; y++) {
    const v = y > 2 * ph ? "b" : y > ph ? "m" : "t";
    for (let x = 0; x < W; x++) {
      const h = x > 2 * pw ? "r" : x > pw ? "c" : "l";
      m[y * W + x] = v + h;
    }
  }
  return m;
}

export function isMostlyOneColor(data, W = MOTION_W, H = MOTION_H, threshold = 0.83) {
  if (!data || data.length !== W * H * 4) return true;
  const r = data[0];
  const g = data[1];
  const b = data[2];
  let same = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] === r && data[i + 1] === g && data[i + 2] === b) same++;
  }
  return (same / (W * H)) >= threshold;
}

export function compare(a, b, heat, ninth, sensitivity = MOTION_SENSITIVITY) {
  let dsize = 0;
  const reg = { tl: 0, tc: 0, tr: 0, ml: 0, mc: 0, mr: 0,
                bl: 0, bc: 0, br: 0 };
  for (let i = 0; i < a.length; i += 4) {
    const raw = Math.abs(a[i] - b[i]) +
                Math.abs(a[i + 1] - b[i + 1]) +
                Math.abs(a[i + 2] - b[i + 2]);
    const w = heat ? heat[i >> 2] : 1.0;
    const ds = raw * w;
    if (ds > sensitivity) {
      dsize += ds;
      reg[ninth[i >> 2]] += ds;
    }
  }
  let best = "mc";
  let bv = -1;
  for (const k in reg) {
    if (reg[k] > bv) { bv = reg[k]; best = k; }
  }
  return { dsize, region: best };
}
