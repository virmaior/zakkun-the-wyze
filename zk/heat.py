"""Per-camera motion-sensitivity map ("heat map").

The heat map answers one question: when two frames differ at pixel (x, y), how
much should that difference count toward the motion score?  A weight of 1.0 is
neutral, 10.0 means "ten times as important", and 0.0 ignores the area.

Canonical on-disk format (``<heatmap_dir>/<cam>.json``)::

    {
      "version": 1,
      "w": 192, "h": 108,
      "base": 1.0,
      "regions": [
        {"label": "squirrel shelf", "x": 20, "y": 20, "w": 30, "h": 30,
         "weight": 10.0}
      ]
    }

* ``x``, ``y``, ``w``, ``h`` are **percentages** of the frame (0-100), so a
  region means the same thing at any capture resolution.
* ``weight`` and ``base`` are **multipliers** (0-100).  ``base`` applies to
  pixels no region covers.
* Regions are applied in array order and the **last match wins**.  That makes
  it possible to carve a low-weight "ignore" hole inside a high-weight region.

Legacy maps written by the old ``za-miru.js`` editor are still accepted::

    {"w": 192, "h": 108, "data": [100, 100, 160, ...]}

``data`` holds 100x multipliers (so 100 == 1.0, 160 == 1.6).  They are read
once and rasterised to the same multiplier grid as regions.

The scoring code multiplies each pixel's raw RGB difference by the rasterised
weight.  A pixel is counted when ``raw_diff * weight > SENSITIVITY`` (10).
"""

from __future__ import annotations

import json
import math
import os
from pathlib import Path
from typing import Any, Dict, List, Optional, Union

from . import config

W = 192
H = 108
VERSION = 1
DEFAULT_BASE = 1.0
MAX_WEIGHT = 100.0
LEGACY_SCALE = 100.0  # old pixel maps stored 100 * multiplier


def _num(value: Any, default: float) -> float:
    try:
        out = float(value)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(out):
        return default
    return out


def _clamp(value: float, lo: float = 0.0, hi: float = MAX_WEIGHT) -> float:
    return max(lo, min(hi, value))


def default_config() -> Dict[str, Any]:
    return {"version": VERSION, "w": W, "h": H, "base": DEFAULT_BASE,
            "regions": []}


def path(cam: str | int) -> Path:
    return config.heatmap_dir() / f"{cam}.json"


def _normalise_region(raw: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(raw, dict):
        return None
    x = _clamp(_num(raw.get("x"), 0.0), 0.0, 100.0)
    y = _clamp(_num(raw.get("y"), 0.0), 0.0, 100.0)
    w = _clamp(_num(raw.get("w"), 0.0), 0.0, 100.0 - x)
    h = _clamp(_num(raw.get("h"), 0.0), 0.0, 100.0 - y)
    if w <= 0.0 or h <= 0.0:
        return None
    return {
        "label": str(raw.get("label") or "")[:80],
        "x": round(x, 6),
        "y": round(y, 6),
        "w": round(w, 6),
        "h": round(h, 6),
        "weight": round(_clamp(_num(raw.get("weight"), 1.0)), 6),
    }


def normalize(cfg: Any) -> Dict[str, Any]:
    """Return a validated copy of ``cfg``.

    Unknown keys are dropped.  ``None`` / malformed input becomes the neutral
    default.  A legacy ``data`` array is preserved verbatim when its length
    matches the 192x108 grid; otherwise it is ignored.
    """
    if not isinstance(cfg, dict):
        return default_config()

    data = cfg.get("data")
    if isinstance(data, list) and len(data) == W * H:
        clean: List[float] = []
        for value in data:
            clean.append(_clamp(_num(value, LEGACY_SCALE), 0.0, MAX_WEIGHT * LEGACY_SCALE))
        return {"version": VERSION, "w": W, "h": H, "base": DEFAULT_BASE,
                "regions": [], "data": clean}

    base = _clamp(_num(cfg.get("base"), DEFAULT_BASE))
    regions: List[Dict[str, Any]] = []
    raw_regions = cfg.get("regions")
    if isinstance(raw_regions, list):
        for raw in raw_regions:
            region = _normalise_region(raw)
            if region is not None:
                regions.append(region)
    return {"version": VERSION, "w": W, "h": H, "base": round(base, 6),
            "regions": regions}


def is_legacy(cfg: Any) -> bool:
    return isinstance(cfg, dict) and isinstance(cfg.get("data"), list)


def rasterize(cfg: Any, w: int = W, h: int = H) -> List[float]:
    """Flatten a heat map config into one multiplier per pixel.

    Region membership uses each pixel's **centre** (``(px + 0.5) / w * 100``).
    The JS mirror in ``zk-heat.js`` uses the same rule; the parity test in
    ``tests/test_heat.py`` keeps the two from drifting.
    """
    cfg = normalize(cfg)
    data = cfg.get("data")
    if isinstance(data, list) and len(data) == w * h:
        return [_num(v, LEGACY_SCALE) / LEGACY_SCALE for v in data]

    base = _clamp(_num(cfg.get("base"), DEFAULT_BASE))
    out = [base] * (w * h)
    for region in cfg.get("regions", []):
        x0 = _num(region.get("x"), 0.0)
        y0 = _num(region.get("y"), 0.0)
        x1 = x0 + _num(region.get("w"), 0.0)
        y1 = y0 + _num(region.get("h"), 0.0)
        weight = _clamp(_num(region.get("weight"), 1.0))
        cols = [px for px in range(w) if x0 <= (px + 0.5) / w * 100.0 < x1]
        if not cols:
            continue
        for py in range(h):
            yc = (py + 0.5) / h * 100.0
            if yc < y0 or yc >= y1:
                continue
            row = py * w
            for px in cols:
                out[row + px] = weight
    return out


def weight_at(cfg: Any, x_pct: float, y_pct: float,
              w: int = W, h: int = H) -> float:
    """Effective multiplier at a point, for editor read-outs."""
    cfg = normalize(cfg)
    data = cfg.get("data")
    if isinstance(data, list) and len(data) == w * h:
        px = min(w - 1, max(0, int(_num(x_pct, 0.0) / 100.0 * w)))
        py = min(h - 1, max(0, int(_num(y_pct, 0.0) / 100.0 * h)))
        return _num(data[py * w + px], LEGACY_SCALE) / LEGACY_SCALE

    weight = _clamp(_num(cfg.get("base"), DEFAULT_BASE))
    x_pct = _num(x_pct, 0.0)
    y_pct = _num(y_pct, 0.0)
    for region in cfg.get("regions", []):
        x0 = _num(region.get("x"), 0.0)
        y0 = _num(region.get("y"), 0.0)
        if (x0 <= x_pct < x0 + _num(region.get("w"), 0.0)
                and y0 <= y_pct < y0 + _num(region.get("h"), 0.0)):
            weight = _clamp(_num(region.get("weight"), 1.0))
    return weight


def summary(cfg: Any) -> Dict[str, Any]:
    """Compact description safe to ship in a manifest."""
    cfg = normalize(cfg)
    legacy = is_legacy(cfg)
    pixels = None
    if legacy:
        values = [_num(v, LEGACY_SCALE) / LEGACY_SCALE for v in cfg["data"]]
        weights = [min(values), max(values)]
        pixels = sum(1 for v in values if abs(v - DEFAULT_BASE) > 1e-9)
        regions = 0
    else:
        base = _clamp(_num(cfg.get("base"), DEFAULT_BASE))
        weights = [base] + [_clamp(_num(r.get("weight"), 1.0))
                            for r in cfg.get("regions", [])]
        regions = len(cfg.get("regions", []))
    return {
        "configured": True,
        "legacy": legacy,
        "base": round(_clamp(_num(cfg.get("base"), DEFAULT_BASE)), 6),
        "regions": regions,
        "pixels": pixels,
        "min_weight": round(min(weights), 6),
        "max_weight": round(max(weights), 6),
    }


def load_config(cam: str | int) -> Optional[Dict[str, Any]]:
    """Load the saved heat map for a camera, or an inline config override.

    Returns ``None`` when the camera has no heat map, so callers can keep the
    neutral fast path (and the viewer can fall back to a legacy browser map).
    """
    p = path(cam)
    if p.is_file():
        try:
            return normalize(json.loads(p.read_text()))
        except Exception:
            pass  # corrupt file: fall through to an inline config if present
    inline = config.camera(cam).get("heatmap")
    if isinstance(inline, dict):
        return normalize(inline)
    return None


def load_raster(cam: str | int) -> Optional[List[float]]:
    cfg = load_config(cam)
    return rasterize(cfg) if cfg is not None else None


def load_file(filename: str | os.PathLike[str]) -> Dict[str, Any]:
    return normalize(json.loads(Path(filename).read_text()))


def save(cam: str | int, cfg: Any) -> Path:
    """Validate and atomically write ``<heatmap_dir>/<cam>.json``."""
    clean = normalize(cfg)
    p = path(cam)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(f".{p.name}.{os.getpid()}.tmp")
    if is_legacy(clean):
        text = json.dumps(clean, separators=(",", ":"))
    else:
        text = json.dumps(clean, indent=2) + "\n"
    tmp.write_text(text)
    tmp.replace(p)
    return p
