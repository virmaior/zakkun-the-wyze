"""Tests for the region heat map and its JS/Python parity.

Run from the repository root:

    python3 -m unittest discover -s tests -v
"""

from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from zk import heat, score

ROOT = Path(__file__).resolve().parent.parent


class HeatRasterTests(unittest.TestCase):
    def test_default_is_neutral(self):
        raster = heat.rasterize(None)
        self.assertEqual(len(raster), heat.W * heat.H)
        self.assertTrue(all(v == 1.0 for v in raster))

    def test_region_weight_and_pixel_centres(self):
        cfg = {"regions": [{"label": "hot", "x": 20, "y": 20,
                            "w": 30, "h": 30, "weight": 10}]}
        raster = heat.rasterize(cfg)

        def at(x, y):
            return raster[y * heat.W + x]

        self.assertEqual(at(60, 32), 10.0)
        self.assertEqual(at(10, 100), 1.0)   # bottom-left corner
        self.assertEqual(at(0, 0), 1.0)
        # membership is decided by pixel centres, matching zk-heat.js
        self.assertEqual(at(38, 22), 10.0)   # 20.05%, 20.83%
        self.assertEqual(at(37, 22), 1.0)    # 19.53%
        self.assertEqual(at(95, 22), 10.0)   # 49.74%
        self.assertEqual(at(96, 22), 1.0)    # 50.26%
        self.assertEqual(at(38, 21), 1.0)    # 19.9%
        self.assertEqual(at(38, 54), 1.0)    # 50.46%
        self.assertEqual(sum(1 for v in raster if v == 10.0), 58 * 32)

    def test_later_region_wins(self):
        cfg = {"regions": [
            {"x": 0, "y": 0, "w": 50, "h": 50, "weight": 10},
            {"x": 20, "y": 20, "w": 10, "h": 10, "weight": 0},
        ]}
        raster = heat.rasterize(cfg)
        self.assertEqual(raster[27 * heat.W + 48], 0.0)  # later 0 wins
        self.assertEqual(raster[10 * heat.W + 10], 10.0)  # only the first

    def test_base_and_clamping(self):
        cfg = {"base": 2.5,
               "regions": [{"x": 90, "y": 90, "w": 50, "h": 50, "weight": 999}]}
        clean = heat.normalize(cfg)
        self.assertEqual(clean["base"], 2.5)
        self.assertEqual(clean["regions"][0]["w"], 10.0)
        self.assertEqual(clean["regions"][0]["h"], 10.0)
        self.assertEqual(clean["regions"][0]["weight"], 100.0)
        self.assertEqual(heat.rasterize(cfg)[0], 2.5)

    def test_legacy_pixel_map(self):
        data = [100] * (heat.W * heat.H)
        data[5] = 1000
        cfg = {"w": heat.W, "h": heat.H, "data": data}
        raster = heat.rasterize(cfg)
        self.assertEqual(raster[0], 1.0)
        self.assertEqual(raster[5], 10.0)
        summary = heat.summary(cfg)
        self.assertTrue(summary["legacy"])
        self.assertEqual(summary["max_weight"], 10.0)

    def test_weight_at(self):
        cfg = {"base": 1.5,
               "regions": [{"x": 20, "y": 20, "w": 30, "h": 30, "weight": 10}]}
        self.assertEqual(heat.weight_at(cfg, 30, 30), 10.0)
        self.assertEqual(heat.weight_at(cfg, 5, 5), 1.5)

    def test_save_load_roundtrip(self):
        cfg = {"base": 1.0,
               "regions": [{"label": "shelf", "x": 20, "y": 20,
                            "w": 30, "h": 30, "weight": 10}]}
        with tempfile.TemporaryDirectory() as td:
            target = Path(td) / "8.json"
            with mock.patch("zk.heat.path", return_value=target):
                heat.save("8", cfg)
                self.assertEqual(heat.load_config("8"), heat.normalize(cfg))
                self.assertEqual(heat.load_raster("8"), heat.rasterize(cfg))
            self.assertIn('"regions"', target.read_text())


class CompareTests(unittest.TestCase):
    def _frames(self):
        a = bytearray(heat.W * heat.H * 3)
        return a, bytearray(a)

    def test_heat_multiplies_dsize(self):
        pixel = 10 * heat.W + 10  # top-left ninth
        a, b = self._frames()
        b[pixel * 3:pixel * 3 + 3] = b"\xff\xff\xff"

        cold = heat.rasterize(None)
        hot = list(cold)
        hot[pixel] = 10.0
        d1 = score._compare(bytes(a), bytes(b), cold)
        d2 = score._compare(bytes(a), bytes(b), hot)
        self.assertGreater(d1["dsize"], 0)
        self.assertAlmostEqual(d2["dsize"], d1["dsize"] * 10.0)
        self.assertEqual(d1["region"], "tl")
        self.assertEqual(d2["region"], "tl")

    def test_zero_weight_ignores_pixel(self):
        pixel = 10 * heat.W + 10
        a, b = self._frames()
        b[pixel * 3:pixel * 3 + 3] = b"\xff\xff\xff"
        raster = heat.rasterize(None)
        raster[pixel] = 0.0
        self.assertEqual(score._compare(bytes(a), bytes(b), raster)["dsize"], 0)


@unittest.skipUnless(shutil.which("node"), "node is not installed")
class JsPythonParityTests(unittest.TestCase):
    """The browser mirror must produce exactly the same numbers."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        d = Path(cls.tmp.name)
        shutil.copy(ROOT / "zk-heat.js", d / "zk-heat.mjs")
        shutil.copy(ROOT / "zk-motion.js", d / "zk-motion.mjs")
        runner = d / "run.mjs"
        runner.write_text(r'''
import fs from "node:fs";
import { rasterizeHeatmap, heatWeightAt } from "./zk-heat.mjs";
import { compare, buildNinth, quantiseData } from "./zk-motion.mjs";

const req = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const out = {};
if (req.raster) out.raster = req.raster.map(cfg => rasterizeHeatmap(cfg));
if (req.weightAt) {
  out.weightAt = req.weightAt.map(q => heatWeightAt(q.cfg, q.x, q.y));
}
if (req.quantise) {
  const rgba = new Uint8ClampedArray(req.quantise.length * 4);
  for (let i = 0; i < req.quantise.length; i++) {
    rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = req.quantise[i];
    rgba[i * 4 + 3] = 255;
  }
  quantiseData(rgba);
  out.quantise = [];
  for (let i = 0; i < req.quantise.length; i++) {
    out.quantise.push([rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]]);
  }
}
if (req.compare) {
  const toRGBA = arr => {
    const rgba = new Uint8ClampedArray(arr.length / 3 * 4);
    for (let p = 0, i = 0; p < arr.length; p += 3, i += 4) {
      rgba[i] = arr[p]; rgba[i + 1] = arr[p + 1];
      rgba[i + 2] = arr[p + 2]; rgba[i + 3] = 255;
    }
    return rgba;
  };
  const { a, b, heat } = req.compare;
  out.compare = compare(toRGBA(a), toRGBA(b), heat, buildNinth());
}
process.stdout.write(JSON.stringify(out));
''')
        cls.runner = runner

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def _run(self, request):
        req_file = Path(self.tmp.name) / "request.json"
        req_file.write_text(json.dumps(request))
        proc = subprocess.run(
            ["node", str(self.runner), str(req_file)],
            check=True, capture_output=True, text=True,
        )
        return json.loads(proc.stdout)

    def test_weight_at_parity(self):
        cfg = {"base": 1.5,
               "regions": [{"x": 20, "y": 20, "w": 30, "h": 30, "weight": 10}]}
        points = [(30, 30), (5, 5), (50, 50), (0, 0), (100, 100),
                  (19.9, 20.1), (49.9, 49.9), (50.0, 50.0)]
        req = [{"cfg": cfg, "x": x, "y": y} for x, y in points]
        js = self._run({"weightAt": req})["weightAt"]
        py = [heat.weight_at(cfg, x, y) for x, y in points]
        self.assertEqual(py, js)

    def test_quantise_parity(self):
        values = list(range(256))
        js = self._run({"quantise": values})["quantise"]
        py = [int(v // score.STEP * score.STEP) for v in values]
        self.assertEqual(py, [row[0] for row in js])
        # all three channels quantise identically
        self.assertTrue(all(row[0] == row[1] == row[2] for row in js))

    def test_raster_parity(self):
        configs = [
            None,
            {"base": 2.5, "regions": []},
            {"regions": [{"label": "hot", "x": 20, "y": 20,
                          "w": 30, "h": 30, "weight": 10}]},
            {"regions": [
                {"x": 0, "y": 0, "w": 50, "h": 50, "weight": 10},
                {"x": 20, "y": 20, "w": 10, "h": 10, "weight": 0},
            ]},
            {"regions": [{"x": 12.5, "y": 33.3, "w": 7.7,
                          "h": 9.9, "weight": 3.3}]},
        ]
        out = self._run({"raster": configs})
        for cfg, js in zip(configs, out["raster"]):
            self.assertEqual(heat.rasterize(cfg), js)

    def test_compare_parity(self):
        cfg = {"regions": [{"x": 20, "y": 20, "w": 30,
                            "h": 30, "weight": 10}]}
        raster = heat.rasterize(cfg)
        a = [0] * (heat.W * heat.H * 3)
        b = list(a)
        for pixel in (10 * heat.W + 10, 32 * heat.W + 60, 100 * heat.W + 180):
            b[pixel * 3:pixel * 3 + 3] = [255, 255, 255]

        # quantise exactly as score.py does before comparing
        qa = bytes(int(v // score.STEP * score.STEP) for v in a)
        qb = bytes(int(v // score.STEP * score.STEP) for v in b)
        py = score._compare(qa, qb, raster)
        js = self._run({"compare": {"a": list(qa), "b": list(qb),
                                    "heat": raster}})["compare"]
        self.assertAlmostEqual(py["dsize"], js["dsize"], places=6)
        self.assertEqual(py["region"], js["region"])


if __name__ == "__main__":
    unittest.main()
