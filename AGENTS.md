# AGENTS.md

## Layout

- `za-*.sh` — capture/archive shell scripts. `za-settings.sh` is the single
  source for camera lists, paths, and IPs.
- `zk/` — Python package: `config`, `sources`, `store`, `manifest`, `score`,
  `heat`, `legacy`, `daemon`, and the `python3 -m zk` CLI.
- `cgi-bin/zk.cgi` — JSON API for the viewer and heat-map editor.
- `zk-viewer.{html,js,css}` — browser archive viewer.
- `zk-heat.{html,css,js}` + `zk-heat-editor.js` — heat-map editor and the
  browser rasteriser.
- `zk-motion.js` — browser motion helpers (quantise, compare, ninth grid).
- `tests/` — unittest suite, including Node parity checks.

## Commands

```sh
python3 -m unittest discover -s tests -v
node --check zk-viewer.js && node --check zk-heat.js && \
  node --check zk-motion.js && node --check zk-heat-editor.js
python3 -m py_compile zk/*.py cgi-bin/zk.cgi
python3 -m json.tool zk.config.json.example >/dev/null
```

## Heat-map invariants

- Canonical config is `heatmap_dir/<cam>.json`; an inline
  `cameras.<id>.heatmap` is only a fallback when that file is absent.
- `x/y/w/h` are percentages. `weight` and `base` are multipliers
  (`1` neutral, `10` ten times as sensitive, `0` ignore). Regions apply in
  order; the last match wins.
- `zk/heat.py` is the source of truth for rasterising to 192×108 multipliers.
  `zk-heat.js` must stay numerically identical; `tests/test_heat.py` enforces
  this under Node.
- Server scoring (`zk/score.py`) and the browser (`zk-viewer.js`) must use the
  same quantisation (`int(raw // STEP * STEP)` / the floored JS equivalent) and
  the same comparator threshold (`raw_diff * weight > 10`).
- Saving a heat map does not rewrite existing `zk-score-HH.json`; old hours
  need `python3 -m zk score` again.
- The CGI writes to `heatmap_dir`; the web user needs write access there.

## Viewer motion invariants

- `renderBar()` runs before `renderRows()`: cached images can complete inside
  `renderRows()`, and the diff writes into the already-created `.hist` cells.
- `renderRows()` bumps `diffGen`; image callbacks from an older render are
  ignored so a source switch cannot decrement the new counters.
- Server scores are applied only when `manifest.scores.source` equals the
  displayed source. Otherwise the browser recomputes motion for that source.
- `clearMotion()` removes overlays, `data-reg`, histogram `--d`, and pending
  diffs before a new source is rendered.
