/* zk heat-map editor.
 *
 * Loads a real screenshot for a camera/hour, lets you draw rectangles on it,
 * and saves the region list that both the browser and server use to weight
 * motion.  See zk/heat.py for the schema and zk-heat.js for the rasteriser.
 */

import {
  HEAT_W, HEAT_H, defaultHeatmap, normalizeHeatmap, rasterizeHeatmap,
  heatWeightAt, heatColor, fetchHeatmapInfo, saveHeatmap, legacyLocalHeatmap,
} from "./zk-heat.js";

const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const Q = new URLSearchParams(location.search);
const MIN_SIZE = 1;

const state = {
  cam: Q.get("cam") || "1",
  date: Q.get("d") || today(),
  hour: (Q.get("h") || "00").padStart(2, "0"),
  cfg: defaultHeatmap(),
  selected: -1,
  frames: [],
  frameIdx: -1,
  path: "",
  dirty: false,
  legacy: false,
  drag: null,
  localUrl: null,
};

const el = {};
let overlayTimer = null;

function today() {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}` +
         `${String(d.getDate()).padStart(2, "0")}`;
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round1 = v => Math.round(v * 10) / 10;
const fmt = v => (Number.isFinite(v) ? String(round1(v)) : "—");
const escapeHtml = s => String(s).replace(/[&<>"']/g,
  c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function cacheEls() {
  const id = x => document.getElementById(x);
  el.cam = id("hk_cam");
  el.date = id("hk_date");
  el.hour = id("hk_hour");
  el.frameBtn = id("hk_frame");
  el.prev = id("hk_prev");
  el.next = id("hk_next");
  el.frameInfo = id("hk_frame_info");
  el.save = id("hk_save");
  el.reload = id("hk_reload");
  el.reset = id("hk_reset");
  el.export = id("hk_export");
  el.importFile = id("hk_import");
  el.localFile = id("hk_local");
  el.viewer = id("hk_viewer");
  el.stage = id("hk_stage");
  el.img = id("hk_img");
  el.heat = id("hk_heat");
  el.grid = id("hk_grid");
  el.draw = id("hk_draw");
  el.regions = id("hk_regions");
  el.hint = id("hk_hint");
  el.showHeat = id("hk_show_heat");
  el.showGrid = id("hk_show_grid");
  el.showBoxes = id("hk_show_boxes");
  el.cursor = id("hk_cursor");
  el.msg = id("hk_msg");
  el.banner = id("hk_banner");
  el.count = id("hk_count");
  el.add = id("hk_add");
  el.list = id("hk_list");
  el.editTitle = id("hk_edit_title");
  el.delete = id("hk_delete");
  el.edit = id("hk_edit");
  el.label = id("hk_label");
  el.x = id("hk_x");
  el.y = id("hk_y");
  el.w = id("hk_w");
  el.h = id("hk_h");
  el.weight = id("hk_weight");
  el.up = id("hk_up");
  el.down = id("hk_down");
  el.base = id("hk_base");
  el.path = id("hk_path");
}

// ---- messages -------------------------------------------------------------

function setMsg(text, cls) {
  el.msg.textContent = text || "";
  el.msg.className = cls || "";
}
function setFrameInfo(text) { el.frameInfo.textContent = text || ""; }
function showBanner(text) { el.banner.textContent = text; el.banner.hidden = false; }
function hideBanner() { el.banner.hidden = true; el.banner.textContent = ""; }
function markDirty() {
  if (!state.dirty) {
    state.dirty = true;
    setMsg("unsaved changes", "err");
  }
}

// ---- loading --------------------------------------------------------------

async function loadCameras() {
  let ids = [];
  try {
    const r = await fetch("/cgi-bin/zk.cgi?a=config");
    const j = await r.json();
    if (j.ok && j.config && j.config.cameras) ids = Object.keys(j.config.cameras);
  } catch { /* offline: fall back to 1..9 */ }
  if (!ids.length) ids = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];
  ids = ids.filter(x => /^\d+$/.test(x)).sort((a, b) => +a - +b);
  if (!ids.includes(state.cam)) ids.push(state.cam);
  el.cam.innerHTML = ids.map(x => `<option value="${x}">${x}</option>`).join("");
  el.cam.value = state.cam;
}

async function loadHeatmap() {
  hideBanner();
  let info = null;
  try {
    info = await fetchHeatmapInfo(state.cam);
  } catch {
    const legacy = legacyLocalHeatmap(state.cam, HEAT_W, HEAT_H);
    if (legacy) {
      state.cfg = legacy;
      state.legacy = true;
      state.path = `legacy browser map (camMap${state.cam})`;
      showBanner(`Using the old browser-only map. Save to write heatmap_dir/${state.cam}.json.`);
    } else {
      state.cfg = defaultHeatmap();
      state.legacy = false;
      state.path = "";
      showBanner(`Heat-map API unavailable; editing locally. Export the JSON and put it in heatmap_dir/${state.cam}.json.`);
    }
    state.selected = -1;
    state.dirty = false;
    return;
  }

  if (info.heatmap) {
    state.cfg = info.heatmap;
    state.legacy = !!info.heatmap.data;
    state.path = info.path || "";
    if (state.legacy) {
      showBanner("This camera uses a legacy pixel map. Add a region to replace it, or Reset to start clean.");
    }
  } else {
    state.cfg = defaultHeatmap();
    state.legacy = false;
    state.path = info.path || "";
  }
  state.selected = (!state.legacy && state.cfg.regions.length) ? 0 : -1;
  state.dirty = false;
}

async function loadFrames(useDirect = true) {
  state.frames = [];
  state.frameIdx = -1;

  // ?img=/path/to/frame.jpg uses an explicit frame (handy for editing a
  // heat map when the archive/CGI is not reachable).  Only the first load
  // uses it; "Load frame" / changing camera should hit the archive.
  const direct = useDirect ? Q.get("img") : null;
  if (direct) {
    state.frames = [{ url: direct, mm: "--", idx: 1, source: "url" }];
    state.frameIdx = 0;
    showFrame(0);
    return;
  }

  try {
    const url = `/cgi-bin/zk.cgi?a=manifest&d=${encodeURIComponent(state.date)}` +
                `&cam=${encodeURIComponent(state.cam)}&h=${encodeURIComponent(state.hour)}`;
    const r = await fetch(url);
    const j = await r.json();
    if (j.ok && j.manifest) {
      const m = j.manifest;
      for (const sid of m.source_order) {
        const src = m.sources?.[sid];
        if (!src?.hour_dir) continue;
        const frames = [];
        for (const min of m.minutes || []) {
          const sc = min.sources?.[sid];
          for (let i = 0; i < (sc?.screens || []).length; i++) {
            frames.push({
              url: `/${src.hour_dir}/${sc.screens[i]}`,
              mm: min.minute, idx: i + 1, source: sid,
            });
          }
        }
        if (frames.length) { state.frames = frames; break; }
      }
    }
  } catch { /* offline; a local image can still be used */ }

  if (state.frames.length) {
    showFrame(0);
  } else {
    el.stage.classList.add("empty");
    el.img.removeAttribute("src");
    setFrameInfo("no screenshots for this hour");
  }
}

function showFrame(idx) {
  const f = state.frames[idx];
  if (!f) return;
  state.frameIdx = idx;
  el.stage.classList.remove("empty");
  el.img.onload = () => { renderOverlay(); renderRegions(); };
  el.img.onerror = () => setFrameInfo(`frame failed to load: ${f.url}`);
  el.img.src = f.url;
  setFrameInfo(`${f.source} · ${f.mm}:${String(f.idx).padStart(2, "0")} · ${idx + 1}/${state.frames.length}`);
}

function stepFrame(d) {
  if (!state.frames.length) return;
  const n = state.frames.length;
  showFrame((state.frameIdx + d + n) % n);
}

// ---- rendering ------------------------------------------------------------

function maxWeight() {
  let m = Number(state.cfg.base) || 0;
  for (const r of state.cfg.regions || []) {
    const w = Number(r.weight);
    if (Number.isFinite(w) && w > m) m = w;
  }
  return m;
}

function swatchColor(weight) {
  const [r, g, b] = heatColor(weight, Number(state.cfg.base) || 0, maxWeight());
  if (r === 0 && g === 0 && b === 0) return "#555";
  return `rgb(${r},${g},${b})`;
}

function renderAll() {
  renderCount();
  renderList();
  renderEditor();
  renderRegions();
  renderBase();
  renderOverlay();
  el.regions.style.display = el.showBoxes.checked ? "" : "none";
  el.path.textContent = state.path ? `file: ${state.path}` : "";
  updateViewerLink();
}

function renderCount() {
  el.count.textContent = state.legacy ? "(legacy)" : `(${state.cfg.regions.length})`;
}

function renderBase() {
  el.base.value = fmt(state.cfg.base ?? 1);
  el.base.disabled = state.legacy;
}

function renderList() {
  if (state.legacy) {
    el.list.innerHTML = `<div class="hk_empty">Legacy pixel map — add a region to replace it.</div>`;
    return;
  }
  if (!state.cfg.regions.length) {
    el.list.innerHTML = `<div class="hk_empty">No regions yet. Drag on the image or press Add.</div>`;
    return;
  }
  el.list.innerHTML = state.cfg.regions.map((r, i) => `
    <div class="hk_item ${i === state.selected ? "sel" : ""}" data-i="${i}">
      <span class="hk_swatch" style="background:${swatchColor(r.weight)}"></span>
      <span class="hk_name">${escapeHtml(r.label || `region ${i + 1}`)}</span>
      <span class="hk_w">${fmt(r.weight)}×</span>
      <span class="hk_order">${i + 1}</span>
    </div>`).join("");
}

function renderEditor() {
  const r = state.cfg.regions[state.selected];
  const disabled = !r || state.legacy;
  el.edit.classList.toggle("disabled", disabled);
  for (const input of [el.label, el.x, el.y, el.w, el.h, el.weight]) {
    input.disabled = disabled;
  }
  el.delete.disabled = !r;
  el.up.disabled = !r || state.selected <= 0;
  el.down.disabled = !r || state.selected >= state.cfg.regions.length - 1;
  el.editTitle.textContent = state.legacy
    ? "Legacy pixel map"
    : (r ? `Region ${state.selected + 1}` : "No region selected");

  if (!r) {
    el.label.value = "";
    for (const input of [el.x, el.y, el.w, el.h, el.weight]) input.value = "";
    return;
  }
  el.label.value = r.label || "";
  el.x.value = fmt(r.x);
  el.y.value = fmt(r.y);
  el.w.value = fmt(r.w);
  el.h.value = fmt(r.h);
  el.weight.value = fmt(r.weight);
}

function renderRegions() {
  if (state.legacy) { el.regions.innerHTML = ""; return; }
  const base = Number(state.cfg.base) || 0;
  const maxW = maxWeight();
  const handles = ["nw", "n", "ne", "w", "e", "sw", "s", "se"]
    .map(h => `<i class="hk_h ${h}" data-h="${h}"></i>`).join("");
  el.regions.innerHTML = state.cfg.regions.map((r, i) => {
    const sel = i === state.selected;
    const [cr, cg, cb] = heatColor(r.weight, base, maxW);
    const neutral = cr === 0 && cg === 0 && cb === 0;
    const color = sel ? "#ffd54a" : (neutral ? "#78c8ff" : `rgb(${cr},${cg},${cb})`);
    const bg = neutral ? "rgba(80,140,255,.10)" : `rgba(${cr},${cg},${cb},.14)`;
    return `<div class="hk_region${sel ? " sel" : ""}" data-i="${i}"
      style="left:${r.x}%;top:${r.y}%;width:${r.w}%;height:${r.h}%;z-index:${sel ? 9999 : i + 1};border-color:${color};background:${bg}">
      <span class="hk_tag">${escapeHtml(r.label || `region ${i + 1}`)} · ${fmt(r.weight)}×</span>
      ${handles}
    </div>`;
  }).join("");
}

function renderOverlay() {
  if (!el.showHeat.checked) { el.heat.style.display = "none"; return; }
  el.heat.style.display = "";
  const ctx = el.heat.getContext("2d");
  const raster = rasterizeHeatmap(state.cfg, HEAT_W, HEAT_H);
  const base = Number(state.cfg.base) || 0;
  let maxW = base;
  for (const w of raster) if (w > maxW) maxW = w;
  const img = ctx.createImageData(HEAT_W, HEAT_H);
  const data = img.data;
  for (let p = 0; p < raster.length; p++) {
    const [r, g, b, a] = heatColor(raster[p], base, maxW);
    const i = p * 4;
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
  }
  ctx.putImageData(img, 0, 0);
}

function scheduleOverlay() {
  if (overlayTimer) return;
  overlayTimer = setTimeout(() => { overlayTimer = null; renderOverlay(); }, 60);
}

function updateViewerLink() {
  const p = new URLSearchParams({ d: state.date, cam: state.cam, h: state.hour });
  el.viewer.href = `zk-viewer.html?${p.toString()}`;
}

// ---- pointer helpers ------------------------------------------------------

function pctFromEvent(e) {
  const rect = el.stage.getBoundingClientRect();
  if (!rect.width || !rect.height) return { x: 0, y: 0 };
  return {
    x: clamp((e.clientX - rect.left) / rect.width * 100, 0, 100),
    y: clamp((e.clientY - rect.top) / rect.height * 100, 0, 100),
  };
}

function styleRect(node, r) {
  node.style.left = `${r.x}%`;
  node.style.top = `${r.y}%`;
  node.style.width = `${r.w}%`;
  node.style.height = `${r.h}%`;
}

function rectFromPoints(a, b) {
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function applyDrag(drag, p) {
  const o = drag.orig;
  const dx = p.x - drag.start.x;
  const dy = p.y - drag.start.y;
  const r = { ...o };
  if (drag.kind === "move") {
    r.x = clamp(o.x + dx, 0, 100 - o.w);
    r.y = clamp(o.y + dy, 0, 100 - o.h);
    return r;
  }
  const h = drag.handle || "";
  if (h.includes("w")) {
    const right = o.x + o.w;
    r.x = clamp(o.x + dx, 0, right - MIN_SIZE);
    r.w = right - r.x;
  }
  if (h.includes("e")) {
    r.w = clamp(o.w + dx, MIN_SIZE, 100 - o.x);
  }
  if (h.includes("n")) {
    const bottom = o.y + o.h;
    r.y = clamp(o.y + dy, 0, bottom - MIN_SIZE);
    r.h = bottom - r.y;
  }
  if (h.includes("s")) {
    r.h = clamp(o.h + dy, MIN_SIZE, 100 - o.y);
  }
  return r;
}

function renderCursor(e) {
  const p = pctFromEvent(e);
  const w = heatWeightAt(state.cfg, p.x, p.y);
  el.cursor.textContent = `x ${p.x.toFixed(1)}% · y ${p.y.toFixed(1)}% · weight ${fmt(w)}×`;
}

// ---- edits ----------------------------------------------------------------

function selectRegion(i, full = true) {
  state.selected = i;
  if (full) { renderAll(); return; }
  $$(".hk_region", el.regions).forEach(node => {
    node.classList.toggle("sel", +node.dataset.i === i);
    node.style.zIndex = +node.dataset.i === i ? 9999 : +node.dataset.i + 1;
  });
  renderList();
  renderEditor();
}

function addRegion(rect, doRender = true) {
  if (state.cfg.data) {
    delete state.cfg.data;
    state.legacy = false;
    hideBanner();
  }
  const n = state.cfg.regions.length;
  state.cfg.regions.push({
    label: `region ${n + 1}`,
    x: round1(rect.x), y: round1(rect.y),
    w: round1(rect.w), h: round1(rect.h),
    weight: 1,
  });
  state.selected = state.cfg.regions.length - 1;
  if (doRender) { markDirty(); renderAll(); }
}

function deleteSelected() {
  const i = state.selected;
  if (i < 0 || !state.cfg.regions[i]) return;
  state.cfg.regions.splice(i, 1);
  state.selected = Math.min(i, state.cfg.regions.length - 1);
  markDirty();
  renderAll();
}

function moveSelected(dir) {
  const i = state.selected;
  const j = i + dir;
  if (i < 0 || j < 0 || j >= state.cfg.regions.length) return;
  const [r] = state.cfg.regions.splice(i, 1);
  state.cfg.regions.splice(j, 0, r);
  state.selected = j;
  markDirty();
  renderAll();
}

function numberOr(old, raw) {
  const n = Number(raw);
  return Number.isFinite(n) ? n : old;
}

function applyRegionInputs() {
  const r = state.cfg.regions[state.selected];
  if (!r) return;
  const x = clamp(numberOr(r.x, el.x.value), 0, 100);
  const y = clamp(numberOr(r.y, el.y.value), 0, 100);
  r.x = round1(x);
  r.y = round1(y);
  r.w = round1(clamp(numberOr(r.w, el.w.value), MIN_SIZE, 100 - r.x));
  r.h = round1(clamp(numberOr(r.h, el.h.value), MIN_SIZE, 100 - r.y));
  r.weight = round1(clamp(numberOr(r.weight, el.weight.value), 0, 100));
  markDirty();
  renderAll();
}

// ---- actions --------------------------------------------------------------

async function doSave() {
  try {
    const res = await saveHeatmap(state.cam, state.cfg);
    state.cfg = res.heatmap;
    state.legacy = !!res.heatmap.data;
    state.path = res.path || state.path;
    if (state.selected >= state.cfg.regions.length) {
      state.selected = state.cfg.regions.length - 1;
    }
    state.dirty = false;
    renderAll();
    setMsg(`saved → ${state.path} (rescore hours to apply)`, "ok");
    hideBanner();
  } catch (e) {
    setMsg(`save failed: ${e.message}`, "err");
  }
}

async function doReload() {
  if (state.dirty && !confirm("Discard unsaved changes?")) return;
  await loadHeatmap();
  renderAll();
  setMsg("reloaded", "ok");
}

function doReset() {
  if (!confirm("Reset this camera's heat map to neutral?")) return;
  state.cfg = defaultHeatmap();
  state.selected = -1;
  state.legacy = false;
  hideBanner();
  markDirty();
  renderAll();
}

function doExport() {
  const blob = new Blob([JSON.stringify(normalizeHeatmap(state.cfg), null, 2)],
                        { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `heatmap-cam${state.cam}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---- bindings -------------------------------------------------------------

function bind() {
  el.add.addEventListener("click", () => addRegion({ x: 35, y: 35, w: 30, h: 30 }));
  el.delete.addEventListener("click", deleteSelected);
  el.up.addEventListener("click", () => moveSelected(-1));
  el.down.addEventListener("click", () => moveSelected(1));

  el.list.addEventListener("click", e => {
    const item = e.target.closest(".hk_item");
    if (item) selectRegion(+item.dataset.i);
  });

  $$(".hk_presets button", el.edit).forEach(btn => {
    btn.addEventListener("click", () => {
      const r = state.cfg.regions[state.selected];
      if (!r) return;
      r.weight = Number(btn.dataset.weight);
      markDirty();
      renderAll();
    });
  });

  el.label.addEventListener("input", () => {
    const r = state.cfg.regions[state.selected];
    if (!r) return;
    r.label = el.label.value.slice(0, 80);
    markDirty();
    renderList();
    renderRegions();
  });

  for (const input of [el.x, el.y, el.w, el.h, el.weight]) {
    input.addEventListener("change", applyRegionInputs);
  }

  el.base.addEventListener("change", () => {
    if (state.legacy) return;
    state.cfg.base = round1(clamp(Number(el.base.value), 0, 100));
    markDirty();
    renderAll();
  });

  el.showHeat.addEventListener("change", renderOverlay);
  el.showGrid.addEventListener("change", () => {
    el.grid.classList.toggle("on", el.showGrid.checked);
  });
  el.showBoxes.addEventListener("change", () => {
    el.regions.style.display = el.showBoxes.checked ? "" : "none";
  });

  el.frameBtn.addEventListener("click", async () => {
    const d = el.date.value.trim();
    const h = el.hour.value.trim().padStart(2, "0");
    if (!/^\d{8}$/.test(d)) { setMsg("date must be YYYYMMDD", "err"); return; }
    if (!/^\d{1,2}$/.test(h) || +h > 23) { setMsg("hour must be 0-23", "err"); return; }
    state.date = d;
    state.hour = h;
    el.hour.value = h;
    updateViewerLink();
    await loadFrames(false);
    renderAll();
    setMsg("", "");
  });

  el.prev.addEventListener("click", () => stepFrame(-1));
  el.next.addEventListener("click", () => stepFrame(1));

  el.cam.addEventListener("change", async () => {
    if (state.dirty && !confirm("Discard unsaved changes?")) {
      el.cam.value = state.cam;
      return;
    }
    state.cam = el.cam.value;
    state.dirty = false;
    await loadHeatmap();
    await loadFrames(false);
    renderAll();
    setMsg("", "");
  });

  el.save.addEventListener("click", doSave);
  el.reload.addEventListener("click", doReload);
  el.reset.addEventListener("click", doReset);
  el.export.addEventListener("click", doExport);

  el.importFile.addEventListener("change", async () => {
    const f = el.importFile.files?.[0];
    if (!f) return;
    try {
      const cfg = normalizeHeatmap(JSON.parse(await f.text()));
      state.cfg = cfg;
      state.legacy = !!cfg.data;
      state.selected = (!state.legacy && cfg.regions.length) ? 0 : -1;
      markDirty();
      renderAll();
      setMsg(`imported ${f.name}`, "ok");
    } catch (e) {
      setMsg(`import failed: ${e.message}`, "err");
    }
    el.importFile.value = "";
  });

  el.localFile.addEventListener("change", () => {
    const f = el.localFile.files?.[0];
    if (!f) return;
    if (state.localUrl) URL.revokeObjectURL(state.localUrl);
    state.localUrl = URL.createObjectURL(f);
    state.frames = [{ url: state.localUrl, mm: "--", idx: 1, source: "local" }];
    state.frameIdx = 0;
    showFrame(0);
    el.localFile.value = "";
  });

  // Draw a new region on empty canvas.
  el.draw.addEventListener("pointerdown", e => {
    if (e.button !== 0) return;
    const start = pctFromEvent(e);
    if (!el.showBoxes.checked) el.regions.style.display = "";
    const preview = document.createElement("div");
    preview.className = "hk_region preview";
    styleRect(preview, { x: start.x, y: start.y, w: 0, h: 0 });
    el.regions.appendChild(preview);
    state.drag = { kind: "new", start, preview, rect: null };
    el.draw.setPointerCapture(e.pointerId);
    e.preventDefault();
  });

  el.draw.addEventListener("pointermove", e => {
    if (state.drag?.kind === "new") {
      const r = rectFromPoints(state.drag.start, pctFromEvent(e));
      state.drag.rect = r;
      styleRect(state.drag.preview, r);
    } else {
      renderCursor(e);
    }
  });

  const finishNew = e => {
    if (state.drag?.kind !== "new") return;
    const r = state.drag.rect;
    state.drag.preview.remove();
    state.drag = null;
    if (r && r.w >= MIN_SIZE && r.h >= MIN_SIZE) {
      addRegion(r);
    } else {
      el.regions.style.display = el.showBoxes.checked ? "" : "none";
    }
  };
  el.draw.addEventListener("pointerup", finishNew);
  el.draw.addEventListener("pointercancel", finishNew);
  el.draw.addEventListener("pointerleave", () => {
    if (!state.drag) el.cursor.textContent = "";
  });

  // Move / resize an existing region.
  el.regions.addEventListener("pointerdown", e => {
    const node = e.target.closest(".hk_region");
    if (!node || node.classList.contains("preview")) return;
    const i = +node.dataset.i;
    const region = state.cfg.regions[i];
    if (!region) return;
    const handle = e.target.closest(".hk_h")?.dataset.h || null;
    selectRegion(i, false);
    state.drag = {
      kind: handle ? "resize" : "move",
      handle,
      i,
      orig: { ...region },
      start: pctFromEvent(e),
      el: node,
    };
    node.setPointerCapture(e.pointerId);
    e.preventDefault();
    e.stopPropagation();
  });

  el.regions.addEventListener("pointermove", e => {
    const drag = state.drag;
    if (!drag || drag.kind === "new") {
      if (!drag) renderCursor(e);
      return;
    }
    const r = applyDrag(drag, pctFromEvent(e));
    const region = state.cfg.regions[drag.i];
    if (!region) return;
    Object.assign(region, r);
    styleRect(drag.el, r);
    const tag = drag.el.querySelector(".hk_tag");
    if (tag) tag.textContent = `${region.label || `region ${drag.i + 1}`} · ${fmt(region.weight)}×`;
    if (state.selected === drag.i) {
      el.x.value = fmt(r.x);
      el.y.value = fmt(r.y);
      el.w.value = fmt(r.w);
      el.h.value = fmt(r.h);
    }
    scheduleOverlay();
  });

  const finishDrag = () => {
    if (!state.drag || state.drag.kind === "new") return;
    state.drag = null;
    markDirty();
    renderAll();
  };
  el.regions.addEventListener("pointerup", finishDrag);
  el.regions.addEventListener("pointercancel", finishDrag);

  document.addEventListener("keydown", e => {
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      deleteSelected();
    } else if (e.key === "Escape") {
      state.selected = -1;
      renderAll();
    } else if (e.key.startsWith("Arrow") && state.selected >= 0) {
      const r = state.cfg.regions[state.selected];
      if (!r) return;
      e.preventDefault();
      const step = e.shiftKey ? 2 : 0.5;
      if (e.key === "ArrowLeft") r.x = clamp(r.x - step, 0, 100 - r.w);
      if (e.key === "ArrowRight") r.x = clamp(r.x + step, 0, 100 - r.w);
      if (e.key === "ArrowUp") r.y = clamp(r.y - step, 0, 100 - r.h);
      if (e.key === "ArrowDown") r.y = clamp(r.y + step, 0, 100 - r.h);
      markDirty();
      renderAll();
    }
  });

  window.addEventListener("beforeunload", e => {
    if (!state.dirty) return;
    e.preventDefault();
    e.returnValue = "";
  });
}

// ---- boot -----------------------------------------------------------------

function setInputs() {
  el.cam.value = state.cam;
  el.date.value = state.date;
  el.hour.value = state.hour;
  updateViewerLink();
}

async function init() {
  cacheEls();
  bind();
  setInputs();
  await loadCameras();
  await loadHeatmap();
  await loadFrames();
  renderAll();
  setMsg("", "");
}

document.addEventListener("DOMContentLoaded", init);
