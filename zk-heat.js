/* Shared per-camera motion-sensitivity map ("heat map").
 *
 * This is the browser mirror of zk/heat.py.  The schema is documented there
 * and in README.md:
 *
 *   {version:1, w:192, h:108, base:1.0, regions:[
 *     {label:"shelf", x:20, y:20, w:30, h:30, weight:10}
 *   ]}
 *
 * x/y/w/h are percentages of the frame; weight/base are multipliers (1 =
 * neutral, 10 = ten times as sensitive, 0 = ignore).  Regions apply in array
 * order and the last match wins.  Legacy {data:[100,...]} maps are still read
 * (values are 100x multipliers).
 *
 * tests/test_heat.py runs this module under node and checks it produces the
 * same raster as zk.heat.rasterize().
 */

export const HEAT_W = 192;
export const HEAT_H = 108;
export const HEAT_VERSION = 1;
export const HEAT_DEFAULT_BASE = 1.0;
export const HEAT_MAX_WEIGHT = 100.0;
export const HEAT_LEGACY_SCALE = 100.0;

const round6 = v => Math.round(v * 1e6) / 1e6;

function num(value, fallback) {
  const out = Number(value);
  return Number.isFinite(out) ? out : fallback;
}

export function clampWeight(value) {
  return Math.max(0, Math.min(HEAT_MAX_WEIGHT, value));
}

export function defaultHeatmap() {
  return { version: HEAT_VERSION, w: HEAT_W, h: HEAT_H,
           base: HEAT_DEFAULT_BASE, regions: [] };
}

export function isLegacyHeatmap(cfg) {
  return !!cfg && Array.isArray(cfg.data);
}

function normaliseRegion(raw) {
  if (!raw || typeof raw !== "object") return null;
  const x = Math.max(0, Math.min(100, num(raw.x, 0)));
  const y = Math.max(0, Math.min(100, num(raw.y, 0)));
  const w = Math.max(0, Math.min(100 - x, num(raw.w, 0)));
  const h = Math.max(0, Math.min(100 - y, num(raw.h, 0)));
  if (w <= 0 || h <= 0) return null;
  return {
    label: String(raw.label || "").slice(0, 80),
    x: round6(x), y: round6(y), w: round6(w), h: round6(h),
    weight: round6(clampWeight(num(raw.weight, 1))),
  };
}

export function normalizeHeatmap(cfg) {
  if (!cfg || typeof cfg !== "object") return defaultHeatmap();

  if (Array.isArray(cfg.data) && cfg.data.length === HEAT_W * HEAT_H) {
    const data = cfg.data.map(v => clampWeight(num(v, HEAT_LEGACY_SCALE)));
    return { version: HEAT_VERSION, w: HEAT_W, h: HEAT_H,
             base: HEAT_DEFAULT_BASE, regions: [], data };
  }

  const base = round6(clampWeight(num(cfg.base, HEAT_DEFAULT_BASE)));
  const regions = [];
  if (Array.isArray(cfg.regions)) {
    for (const raw of cfg.regions) {
      const region = normaliseRegion(raw);
      if (region) regions.push(region);
    }
  }
  return { version: HEAT_VERSION, w: HEAT_W, h: HEAT_H, base, regions };
}

export function rasterizeHeatmap(cfg, w = HEAT_W, h = HEAT_H) {
  cfg = normalizeHeatmap(cfg);

  if (Array.isArray(cfg.data) && cfg.data.length === w * h) {
    return cfg.data.map(v => num(v, HEAT_LEGACY_SCALE) / HEAT_LEGACY_SCALE);
  }

  const base = clampWeight(num(cfg.base, HEAT_DEFAULT_BASE));
  const out = new Array(w * h).fill(base);
  for (const region of cfg.regions || []) {
    const x0 = num(region.x, 0);
    const y0 = num(region.y, 0);
    const x1 = x0 + num(region.w, 0);
    const y1 = y0 + num(region.h, 0);
    const weight = clampWeight(num(region.weight, 1));
    const cols = [];
    for (let px = 0; px < w; px++) {
      const xc = (px + 0.5) / w * 100;
      if (xc >= x0 && xc < x1) cols.push(px);
    }
    if (!cols.length) continue;
    for (let py = 0; py < h; py++) {
      const yc = (py + 0.5) / h * 100;
      if (yc < y0 || yc >= y1) continue;
      const row = py * w;
      for (const px of cols) out[row + px] = weight;
    }
  }
  return out;
}

export function heatWeightAt(cfg, xPct, yPct, w = HEAT_W, h = HEAT_H) {
  cfg = normalizeHeatmap(cfg);
  if (Array.isArray(cfg.data) && cfg.data.length === w * h) {
    const px = Math.min(w - 1, Math.max(0, Math.trunc(num(xPct, 0) / 100 * w)));
    const py = Math.min(h - 1, Math.max(0, Math.trunc(num(yPct, 0) / 100 * h)));
    return num(cfg.data[py * w + px], HEAT_LEGACY_SCALE) / HEAT_LEGACY_SCALE;
  }

  let weight = clampWeight(num(cfg.base, HEAT_DEFAULT_BASE));
  const x = num(xPct, 0);
  const y = num(yPct, 0);
  for (const region of cfg.regions || []) {
    const x0 = num(region.x, 0);
    const y0 = num(region.y, 0);
    if (x >= x0 && x < x0 + num(region.w, 0) &&
        y >= y0 && y < y0 + num(region.h, 0)) {
      weight = clampWeight(num(region.weight, 1));
    }
  }
  return weight;
}

export function heatSummary(cfg) {
  cfg = normalizeHeatmap(cfg);
  let weights;
  let pixels = null;
  let regions;
  if (isLegacyHeatmap(cfg)) {
    weights = cfg.data.map(v => num(v, HEAT_LEGACY_SCALE) / HEAT_LEGACY_SCALE);
    pixels = weights.filter(v => Math.abs(v - HEAT_DEFAULT_BASE) > 1e-9).length;
    regions = 0;
  } else {
    const base = clampWeight(num(cfg.base, HEAT_DEFAULT_BASE));
    weights = [base, ...(cfg.regions || []).map(r => clampWeight(num(r.weight, 1)))];
    regions = (cfg.regions || []).length;
  }
  return {
    configured: true,
    legacy: isLegacyHeatmap(cfg),
    base: round6(clampWeight(num(cfg.base, HEAT_DEFAULT_BASE))),
    regions,
    pixels,
    min_weight: round6(Math.min(...weights)),
    max_weight: round6(Math.max(...weights)),
  };
}

/* Colour used by the editor's live overlay: green = more sensitive, red =
 * less sensitive, transparent = neutral.  Returned as [r,g,b,a]. */
export function heatColor(weight, base, maxWeight) {
  const neutral = Math.abs(weight - base) < 1e-9;
  if (neutral) return [0, 0, 0, 0];
  if (weight > base) {
    const span = Math.max(1e-9, maxWeight - base);
    const t = Math.max(0, Math.min(1, (weight - base) / span));
    return [40, 220, 90, Math.round(60 + 150 * t)];
  }
  const t = Math.max(0, Math.min(1, (base - weight) / Math.max(1e-9, base)));
  return [240, 70, 70, Math.round(60 + 150 * t)];
}

export function legacyLocalHeatmap(cam, w = HEAT_W, h = HEAT_H) {
  try {
    const parsed = JSON.parse(localStorage.getItem("camMap" + cam) || "null");
    if (parsed && Array.isArray(parsed.data) && parsed.data.length === w * h) {
      return normalizeHeatmap(parsed);
    }
  } catch { /* ignore */ }
  return null;
}

export async function fetchHeatmapInfo(cam) {
  const r = await fetch(`/cgi-bin/zk.cgi?a=heatmap&cam=${encodeURIComponent(cam)}`);
  if (!r.ok) throw new Error(`heatmap request failed (${r.status})`);
  const j = await r.json();
  if (!j.ok) throw new Error(j.error || "heatmap request failed");
  return {
    heatmap: j.heatmap ? normalizeHeatmap(j.heatmap) : null,
    summary: j.summary || null,
    path: j.path || "",
  };
}

export async function fetchHeatmap(cam) {
  const info = await fetchHeatmapInfo(cam);
  return info.heatmap;
}

export async function saveHeatmap(cam, cfg) {
  const r = await fetch(`/cgi-bin/zk.cgi?a=heatmap&cam=${encodeURIComponent(cam)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(normalizeHeatmap(cfg)),
  });
  const j = await r.json().catch(() => ({ ok: false, error: "invalid response" }));
  if (!r.ok || !j.ok) throw new Error(j.error || `save failed (${r.status})`);
  return {
    heatmap: normalizeHeatmap(j.heatmap),
    summary: j.summary || null,
    path: j.path || "",
  };
}
