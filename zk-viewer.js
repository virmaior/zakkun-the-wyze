/* zk-viewer — manifest-driven replacement for the screensHH.html pages.
 *
 * One static page for every (date, cam, hour). All data comes from
 *   /cgi-bin/zk.cgi?a=manifest&d=YYYYMMDD&cam=N&h=HH
 * which merges every configured *source* (sd / rtsp) for that hour. The
 * viewer lets you flip the displayed source without reloading, mark ranges,
 * and POST them back as JSON; the server writes the legacy tmp/*.tmp so
 * za-harau.sh keeps working.
 *
 * State that must survive page navigation (in-progress selections across
 * cams/hours) lives in localStorage under "zkday", kept separate from the
 * old "zaday" key so the two viewers do not corrupt each other.
 */

import { HEAT_W, HEAT_H, fetchHeatmap, legacyLocalHeatmap,
         rasterizeHeatmap, heatSummary } from "./zk-heat.js";
import { MOTION_W, MOTION_H, quantiseData, buildNinth,
         isMostlyOneColor, compare } from "./zk-motion.js";

const STATES = ["za_nothing", "za_start", "za_end"];
const LS_KEY = "zkday";
const CAM_PALETTE = ["darkorange", "darkgoldenrod", "olive", "orange",
                     "purple", "violet", "magenta", "teal", "crimson", "steelblue"];

// Camera colors come from zk-config; keep them from breaking out of a style attribute.
const safeColor = v => String(v ?? "").replace(/[^#a-zA-Z0-9(),.%\s-]/g, "");

const qs = new URLSearchParams(location.search);
const Q = {
  d: qs.get("d"),
  cam: qs.get("cam") || "1",
  h: (qs.get("h") || "00").padStart(2, "0"),
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const App = {
  openImage : false,
  manifest: null,
  source: null,          // currently displayed source id
  imgGap: 15,
  histCount: 4,
  diffs: [],             // [{mm, idx, dsize, region}]
  diffGen: 0,            // bumped by renderRows; stale image callbacks are ignored
  _serverApplied: null,  // source whose server scores are currently shown
  heat: null,            // normalized heat-map config, or null
  heatRaster: undefined, // undefined = loading, null = neutral, else multipliers
  _pendingDiff: null,
  clipIt(x) {
    if (navigator.clipboard) { navigator.clipboard.writeText(x); }
    else { 
        const ta = document.createElement('textarea');
        ta.value = x;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');   
        document.body.removeChild(ta);
    }
  },
  hourKey() { return `${Q.d}:${Q.h}:${Q.cam}`; },

  camColor(cam) {
    const color = this.manifest.colors?.[cam];
    if (color) return safeColor(color);
    const n = parseInt(cam, 10);
    return CAM_PALETTE[(Number.isFinite(n) ? n : 0) % CAM_PALETTE.length];
  },
  camOrder(cam) {
    return this.manifest.orders?.[cam] ?? (100000 + (parseInt(cam, 10) || 0));
  },

  // ----- localStorage ----------------------------------------------------
  loadAll() {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || "{}"); }
    catch { return {}; }
  },
  saveAll(obj) { localStorage.setItem(LS_KEY, JSON.stringify(obj)); },
  saveHour(ranges) {
    const all = this.loadAll();
    if (ranges.length) all[this.hourKey()] = ranges;
    else delete all[this.hourKey()];
    this.saveAll(all);
  },

  // ----- bootstrap -------------------------------------------------------
  async init() {
    this.zkBar = $("#zk_bar");

    if (!Q.d) { $("#zk_title").textContent = "missing ?d=YYYYMMDD"; return; }
    const r = await fetch(`/cgi-bin/zk.cgi?a=manifest&d=${Q.d}&cam=${Q.cam}&h=${Q.h}`);
    const j = await r.json();
    if (!j.ok) { $("#zk_title").textContent = j.error || "manifest error"; return; }
    this.manifest = j.manifest;
    this.source = this.manifest.source_order.find(s => this.manifest.sources[s].present)
               || this.manifest.source_order[0];
    this.imgGap = Math.floor(60 / (this.manifest.capture.caps_per_minute || 4));

    this.renderHead();
    // The bar must exist before rows: cached images can finish inside
    // renderRows and runDiff needs the .hist cells.
    this.renderBar();
    this.renderRows();
    this.renderRanges();
    this.bind();
    this.restoreSelf();
    this.observeRows();
    this.loadHeatmap();  // async; runDiff waits for it
    if (this.manifest.scores?.source === this.source
        && this._serverApplied !== this.source) {
      this.applyServerScores(this.manifest.scores);
    }
  },

  async loadHeatmap() {
    try {
      let cfg = null;
      try {
        // Don't let a slow/unreachable CGI hold the browser diff forever.
        cfg = await Promise.race([
          fetchHeatmap(Q.cam),
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error("heatmap timeout")), 4000)),
        ]);
      } catch (e) {
        // CGI unavailable or no heat map; legacy browser map is still honoured
      }
      if (!cfg) cfg = legacyLocalHeatmap(Q.cam, HEAT_W, HEAT_H);
      this.heat = cfg;
      this.heatRaster = cfg ? rasterizeHeatmap(cfg, MOTION_W, MOTION_H) : null;
    } catch (e) {
      this.heat = null;
      this.heatRaster = null;
    }
    this.renderHeatBadge();
    if (this._pendingDiff) {
      const pending = this._pendingDiff;
      this._pendingDiff = null;
      this.runDiff(pending);
    }
  },

  renderHeatBadge() {
    const el = $("#zk_heat");
    if (!el) return;
    const sum = this.heat ? heatSummary(this.heat) : null;
    if (!sum) {
      el.textContent = "off";
      el.classList.remove("on");
    } else {
      const kind = sum.legacy ? "o" : `${sum.regions} region${sum.regions === 1 ? "" : "s"}`;
      const range = sum.min_weight === sum.max_weight
        ? `${sum.max_weight}×`
        : `${sum.min_weight}–${sum.max_weight}×`;
      el.textContent = `${kind} · ${range}`;
      el.classList.add("on");
    }
    const p = new URLSearchParams({ cam: Q.cam, d: Q.d || "", h: Q.h || "" });
    el.href = `zk-heat.html?${p.toString()}`;
  },

  applyServerScores(sc) {
    // shape from zk/score.py: {maxd, per_minute:{mm:dsize}, top:[{mm,idx,region,dsize}]}
    if (!sc || !Array.isArray(sc.shots)) return;
    this.diffs = sc.shots;
    this._serverApplied = this.source;
    this.applyDiff();
    this.msg(`motion: server (${sc.source})`, "ok");
  },

  clearMotion() {
    this._pendingDiff = null;
    $$(".zk_shot[data-reg]").forEach(el => {
      el.removeAttribute("data-reg");
      el.classList.remove("motion");
    });
    $$(".zk_cell .hist").forEach(el => el.style.removeProperty("--d"));
    this.zkBar?.style.removeProperty("--maxd");
  },

  // ----- header ----------------------------------------------------------
  renderHead() {
    const m = this.manifest;
    const zkt = $("#zk_title");
    zkt.innerHTML = `<div class="zktDate">${m.date}</div><div class="zktCam">Cam ${m.cam}</div><div class="zktHour">${m.hour}h</div>`;
    zkt.setAttribute('cam',m.cam);
    zkt.style.setProperty('--camColor', this.camColor(m.cam));
    $("#zk_sources").innerHTML = m.source_order.map(id => {
      const s = m.sources[id];
      const dis = s.present ? "" : "disabled";
      const chk = id === this.source ? "checked" : "";
      return `<div class="zkSrc" value="${id}" ${chk} ${dis}>
              ${s.label}</div>`;
    }).join("");
    // nav buttons
    const n = m.neighbors;
    const map = { prev_hour: n.prev_hour, next_hour: n.next_hour,
                  prev_cam: n.prev_cam, next_cam: n.next_cam };
    $$("#zk_nav button").forEach(b => {
      const nav = b.dataset.nav;
      if (nav == 'new_hour') {
        b.disabled = false; 
        return; 
      }

      const v = map[nav];
      
      b.disabled = (v === null || v === undefined);
      b.dataset.target = v ?? "";
    });
  },

  // ----- minute rows -----------------------------------------------------
  renderRows() {
    const m = this.manifest;
    const srcInfo = m.sources[this.source];
    const rows = m.minutes.map(min => {
      const mm = min.minute;
      const badges = m.source_order.map(id => {
        const has = min.sources[id]?.video;
        return `<span class="${has ? "src_ok" : "src_miss"}">${id}</span>`;
      }).join("");
      const cur = min.sources[this.source] || {};
      const videoHref = cur.video && srcInfo.hour_dir
        ? `/${srcInfo.hour_dir}/${mm}.mp4` : null;
      const minLink = videoHref
        ? `<a href="${videoHref}" target="_blank">${mm}</a>` : mm;
      const shots = (cur.screens || []).map((fn, i) => {
        const url = `/${srcInfo.hour_dir}/${fn}`;
        return `<div class="zk_shot" data-mm="${mm}" data-idx="${i + 1}">
                  <img loading="lazy" src="${url}" data-mm="${mm}" data-idx="${i + 1}">
                  <span class="zk_png">PNG</span>
                </div>`;
      }).join("");
      return `<div class="zk_row za_nothing" data-mm="${mm}">
                <div class="zk_marker">
                  <div class="minLink">${minLink}</div>
                  <div class="src_badges">${badges}</div>
                  <div class="zk_other" data-mm="${mm}"></div>
                </div>
                <div class="zk_shots">${shots}</div>
              </div>`;
    }).join("");
    $("#zk_rows").innerHTML = rows;
    const gen = ++this.diffGen;
    this._serverApplied = null;
    this.imgs = $$('.zk_shot > IMG');
    this.imagesLeft = this.imgs.length;
    this.imagesTotal = this.imagesLeft;
    this.imagesDone = 0;
    if (this.imagesLeft > 0) {
      this.zkBar.classList.add('loading');
    }
    this.imgs.forEach( r => {
      r.loading = "eager";
      const done = () => { if (gen === this.diffGen) this.imgDone(); };
      if (r.complete) done();
      else {
        r.addEventListener("load", done, { once: true });
        r.addEventListener("error", done, { once: true });
      }
      r.addEventListener('mouseover',(e) => {
        const t= e.currentTarget;
        const shot = t.closest(".zk_shot");
        const rect = t.getBoundingClientRect();
        if (this.openImage) {
          this.openImage.dispatchEvent(new CustomEvent('mouseleave'));
        }
        const y = copyImage(t);
        const z = document.createElement('div');
        z.classList.add('openImage');
        z.innerHTML =  '<span class="zk_png">PNG</span>';
        z.append(y);
        document.body.append(z);

        z.style.top =  rect.top + window.scrollY + 'px';
        let desiredLeft = rect.left + window.scrollX;
        if ((desiredLeft + y.offsetWidth) > window.innerWidth) {
          desiredLeft = window.innerWidth - y.offsetWidth;
        }

        z.style.left = desiredLeft + 'px';
        this.openImage = z;
        z.addEventListener('click',(e2) => {
            e2.currentTarget.click();
            if (this.openImage) {
              this.openImage.dispatchEvent(new CustomEvent('mouseleave'));
            }
        });
        z.addEventListener('mouseleave',(e2) => {
            z.remove();
            this.openImage = false;
        });
        z.querySelector('.zk_png').addEventListener('click',(e3)=> {
              const png = e3.currentTarget;  
              e3.stopPropagation();
              e3.preventDefault();
              this.clipIt(this.pngCmd(shot.dataset.mm, +shot.dataset.idx));
              return;
        }); 
    }); });
  },

  // ----- timeline bar ----------------------------------------------------
  renderBar() {
    const hists = '<div class="hist"></div>'.repeat(this.histCount);
    const mMin = this.manifest.minutes.map( min => min.minute);

    const cells = [...Array(60).keys()].map(min => {
      const minF = min.toString().padStart(2,"0");
      let iClass = "za_missing"
      if (mMin.includes(minF)) { 
          iClass = 'za_nothing';
      } 
      return `<div class="zk_cell ${iClass}" data-mm="${minF}">
        ${hists}</span><span class="mm">${minF}</span>
       </div>` }).join("");
    $("#zk_bar").innerHTML = cells;
  },

  // ----- cross-cam range strip ------------------------------------------
  renderRanges() {
    const all = this.loadAll();
    $$(".zk_other").forEach(el => { el.innerHTML = ""; });
    const rows = [];
    for (const [key, ranges] of Object.entries(all)) {
      const [d, h, cam] = key.split(":");
      if (d !== Q.d || h !== Q.h) continue;
      const segs = ranges.map(r => {
        const span = (r.end - r.start + 1);
        return `<div class="zk_range_seg camColor" cam="${cam}" style="grid-column:${+r.start + 1}/span ${span};--camColor:${this.camColor(cam)}"
                 title="${r.label || ""}">${r.label || ""}</div>`;
      }).join("");
      
      rows.push(`<div class="zk_range_row" style="order:${this.camOrder(cam)};--camColor:${this.camColor(cam)}" cam="${cam}">${segs}</div>`);
      if (cam !== Q.cam) {
        ranges.forEach(r => this.paintOther(r, cam));
      }
    }
    $("#zk_ranges").innerHTML = rows.join("");
    $("#zk_cmd").textContent = this.legacyCmd(all);
  },

  paintOther(r, cam) {
    for (let i = r.start; i <= r.end; i++) {
      const mm = String(i).padStart(2, "0");
      const el = $(`.zk_other[data-mm="${mm}"]`);
      if (el) {
        el.querySelector(`.otherLabel[cam="${cam}"]`)?.remove();

         el.insertAdjacentHTML("beforeend",
        `<div class="camColor otherLabel" cam="${cam}" style="--camColor:${this.camColor(cam)}">${r.label || ""}</div>`);
      }
    }
  },

  legacyCmd(all) {
    const flat = [];
    for (const ranges of Object.values(all)) flat.push(...ranges);
    if (!flat.length) return "";
    return `sudo zsh za-horu.sh i="${encodeLegacy(flat)}"`;
  },

  // ----- selection state machine ----------------------------------------
  setState(mm, cls) {
    [`.zk_row[data-mm="${mm}"]`, `.zk_cell[data-mm="${mm}"]`].forEach(sel => {
      const el = $(sel);
      if (!el) return;
      el.classList.remove(...STATES,['za_single']);
      if (cls === 'za_single') {
        el.classList.add(...['za_start','za_end','za_single']);
      } else { 
        el.classList.add(cls);
      }
    });
    const marker = $(`.zk_row[data-mm="${mm}"] .zk_marker`);
    if (!marker) return;
    delete marker.dataset.clipEnd;
    marker.querySelectorAll(".zk_label_wrap").forEach(e => e.remove());
    if ((cls === "za_start") || (cls === 'za_single')) {
      const prev = marker.dataset.label || "";
      marker.insertAdjacentHTML("beforeend",
        `<div class="zk_label_wrap">
           <input class="zk_label_in" value="${prev}">
           <span class="zk_shift">
             <button data-dir="-1">↑</button><button data-dir="1">↓</button>
           </span>
         </div>`);
    } else if (cls === "za_end") {
      marker.insertAdjacentHTML("beforeend",
        `<div class="zk_label_wrap"><span class="zk_shift">
           <button data-dir="-1">↑</button><button data-dir="1">↓</button>
         </span></div>`);
    }   },

  /**
   * 
   * @param {minute} mm 
   * @returns {string} ['za_single','za_start','za_end','za_nothing']
   */
  stateOf(mm) {
    const el = $(`.zk_row[data-mm="${mm}"]`);
    if (el) {
      if (el.classList.contains('za_single')) { return 'za_single'; }
    }
    return STATES.find(s => el?.classList.contains(s)) || "za_nothing";
  },

  /**
   * this function figures out what the prior state was restrospectively across the data. 
   * i.e. if it's 05 right now, should we make this a za_start or za_end ?
   * if there is a za_start then return that so we can build a segment ; if there was most recently a za_end, then it's time to be a za_start
   * @param {number} mm 
   * @returns {string}
   */
  priorState(mm) {
    for (let i = +mm - 1; i >= 0; i--) {
      const s = this.stateOf(String(i).padStart(2, "0"));
      if (s === "za_start" || s === "za_end") return s;
    }
    return "za_end";
  },
  /**
   * this saves the label for a start item
   * @param {number} mm 
   */
  saveLabel(mm)
  {
      const inp = $(`.zk_row[data-mm="${mm}"] .zk_label_in`);
      if (inp) $(`.zk_row[data-mm="${mm}"] .zk_marker`).dataset.label = inp.value;
  },
    /**
   * this retrieves a label
   * @param {number} mm 
   * @returns {string}
   */
  getLabel(mm) 
  {
    return $(`.zk_row[data-mm="${mm}"] .zk_label_in`)?.value ||  $(`.zk_row[data-mm="${mm}"] .zk_marker`)?.dataset.label || "";
  },
  /**
   * this toggles back and forth
   * @param {numbe} mm 
   */
  toggle(mm) {
    const cur = this.stateOf(mm);
    if (cur === "za_start") {
          this.saveLabel(mm);
  }
    let idx = STATES.indexOf(cur);
    let next = STATES[(idx + 1) % STATES.length];
    if (next === this.priorState(mm)) next = STATES[(idx + 2) % STATES.length];
    this.setState(mm, next);
  },

  /**
   * this uses the up/down to shift
   * @param {number} mm 
   * @param {number} dir 
   */
  shift(mm, dir) {
    const mins = this.manifest.minutes.map(m => m.minute);
    const i = mins.indexOf(mm);
    const dest = mins[i + dir];
    if (!dest) return;
    const cls = this.stateOf(mm);
    const marker = $(`.zk_row[data-mm="${mm}"] .zk_marker`);
    const label = this.getLabel(mm);
    this.setState(mm, "za_nothing");
    $(`.zk_row[data-mm="${dest}"] .zk_marker`).dataset.label = label;
    if ( (this.stateOf(dest) === 'za_start') && (cls === 'za_end') ) 
    {
        this.saveLabel(dest);
        this.setState(dest, 'za_single');
        return;
    }
    this.setState(dest, cls);
  },

  collect() {
    const out = [];
    let open = null;
    for (const m of this.manifest.minutes) {
      const mm = m.minute;
      const s = this.stateOf(mm);
      if (s === 'za_single') {
          const lbl =  this.getLabel(mm);
          out.push({ date: Q.d, hour: Q.h, cam: Q.cam, source: this.source,
                        start: +mm, end: +mm, label: lbl });
      }
      else if (s === "za_start") {
        if (open) out.push(open);
        const lbl =  this.getLabel(mm);
        open = { date: Q.d, hour: Q.h, cam: Q.cam, source: this.source,
                 start: +mm, end: +mm, label: lbl };
        const clipEnd = $(`.zk_row[data-mm="${mm}"] .zk_marker`)?.dataset.clipEnd;
        if (clipEnd !== undefined) open.clipEnd = +clipEnd;
      } else if (s === "za_end") {
        if (open) { open.end = +mm; delete open.clipEnd; out.push(open); open = null; }
        else out.push({ date: Q.d, hour: Q.h, cam: Q.cam, source: this.source,
                        start: +mm, end: +mm, label: "" });
      }
    }
    if (open) {
      // an end that had no row to sit on (e.g. clipped past the last recorded
      // minute) is carried on the start marker instead of defaulting to :59
      open.end = open.clipEnd ?? 59;
      delete open.clipEnd;
      out.push(open);
    }
    // merge adjacent with same label
    const merged = [];
    for (const r of out) {
      const last = merged[merged.length - 1];
      if (last && r.start === last.end + 1 && r.label === last.label) last.end = r.end;
      else merged.push(r);
    }
    return merged;
  },

  applyRanges(ranges) {
    this.manifest.minutes.forEach(m => this.setState(m.minute, "za_nothing"));
    for (const r of ranges) {
      const s = String(r.start).padStart(2, "0");
      const e = String(r.end).padStart(2, "0");
      const startMarker = $(`.zk_row[data-mm="${s}"] .zk_marker`);
      if (!startMarker) continue;
      startMarker.dataset.label = r.label || "";
      if (r.end > r.start) {
        this.setState(s, "za_start");
        if ($(`.zk_row[data-mm="${e}"]`)) this.setState(e, "za_end");
        else startMarker.dataset.clipEnd = r.end;
      } else {
        this.setState(s, "za_single");
      }
    }
  },

  restoreSelf() {
    this.applyRanges(this.loadAll()[this.hourKey()] || []);
  },

  // ----- actions ---------------------------------------------------------
  clipMinute() {
    const raw = $("#zk_clip_min").value.trim();
    return raw === "" ? NaN : Number(raw);
  },

  clipAt(cut) {
    document.querySelectorAll(`.zk_cell`).forEach( zc =>  zc.classList.remove('clipMark') );

    if (!Number.isInteger(cut) || cut < 0 || cut > 59) {
      this.msg("clip minute must be 0-59", "err");
      return;
    }
    const all = this.loadAll();
    const key = this.hourKey();
    const mine = this.collect();
    if (mine.length) all[key] = mine;

    let clipped = 0, dropped = 0;
    for (const [k, ranges] of Object.entries(all)) {
      const [d, h] = k.split(":");
      if (d !== Q.d || h !== Q.h) continue;
      const kept = [];
      for (const r of ranges) {
        if (r.start > cut) { dropped++; continue; }
        if (r.end > cut) { r.end = cut; delete r.pe; clipped++; }
        kept.push(r);
      }
      if (kept.length) all[k] = kept;
      else delete all[k];
    }
    this.saveAll(all);
    this.applyRanges(all[key] || []);
    this.renderRanges();

    const mm = String(cut).padStart(2, "0");
    if (!clipped && !dropped) this.msg(`nothing ends after :${mm}`, "ok");
    else {
      let msg = `clipped ${clipped} segment(s) to :${mm}`;
      if (dropped) msg += `, dropped ${dropped} starting after :${mm}`;
      this.msg(msg, "ok");
    }
    document.querySelector(`.zk_cell[data-mm="${mm}"]`).classList.add('clipMark');
  },

  generate() {
    const ranges = this.collect();
    if (!ranges.length) { this.msg("no ranges marked", "err"); return null; }
    this.saveHour(ranges);
    this.renderRanges();
    this.msg(`saved ${ranges.length} range(s)`, "ok");
    return ranges;
  },

  async send() {
    const all = this.loadAll();
    const flat = [];
    for (const ranges of Object.values(all)) flat.push(...ranges);
    if (!flat.length) { this.msg("nothing to send", "err"); return; }
    const r = await fetch("/cgi-bin/zk.cgi?a=submit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ranges: flat }),
    });
    const j = await r.json();
    if (j.ok) this.msg(`queued → ${j.tmp_file}`, "ok");
    else this.msg(j.error || "submit failed", "err");
  },

  msg(t, cls) { const m = $("#zk_msg"); m.textContent = t; m.className = cls || ""; },

  /**
   * this generates a PNG command
   * @param {number} mm 
   * @param {number} idx 
   * @returns {string}
   */
  pngCmd(mm, idx) {
    const sec = (idx - 1) * this.imgGap;
    const sep = this.manifest.sources[this.source].sep;
    return `sudo zsh za-png.sh d=${Q.d} cam=${Q.cam} h=${Q.h} ` +
           `min=${mm} sec=${sec} spt=${sep}`;
  },

  // ----- bindings --------------------------------------------------------
  bind() {
    $$(".zkSrc").forEach(src=> src.addEventListener("click", e => {
        const t = e.target;
        this.source = t.getAttribute('value');
        t.setAttribute('checked',1);
        t.setAttribute('disabled',1);
        t.parentElement.querySelectorAll('.zkSrc').forEach(srz => {
            if (srz.getAttribute('value') !== this.source) {
                srz.removeAttribute('checked');
                srz.removeAttribute('disabled');
            }
        });
        const keep = this.collect();           // preserve marks across re-render
        this.diffs = [];
        // Clear first: cached images can re-run the diff inside renderRows.
        this.clearMotion();
        this.renderRows();
        this.applyRanges(keep);
        this.renderRanges();
        this.observeRows();
        if (this.manifest.scores?.source === this.source
            && this._serverApplied !== this.source) {
          this.applyServerScores(this.manifest.scores);
        }
    }));

    $("#zk_rows").addEventListener("click", e => {
      const minLink = e.target.closest('.minLink');
      if (minLink) {
          e.stopPropagation();
          return;
      }
      const png = e.target.closest(".zk_png");
      if (png) {
        e.stopPropagation();
        const shot = png.closest(".zk_shot");
        this.clipIt(
          this.pngCmd(shot.dataset.mm, +shot.dataset.idx));
        this.msg("png cmd copied", "ok");
        return;
      }
      const sh = e.target.closest(".zk_shift button");
      if (sh) {
        e.stopPropagation();
        const mm = sh.closest(".zk_row").dataset.mm;
        this.shift(mm, +sh.dataset.dir);
        return;
      }
      if (e.target.closest(".zk_label_in")) return;
      const row = e.target.closest(".zk_marker, .zk_shot");
      if (row) this.toggle(row.closest(".zk_row").dataset.mm);
    });

    $("#zk_bar").addEventListener("click", e => {
      const c = e.target.closest(".zk_cell");
      if (!c) return;
      $(`.zk_row[data-mm="${c.dataset.mm}"]`)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    });

    $("#zk_nav").addEventListener("click", e => {
      const b = e.target.closest("button");
      if (!b || b.disabled) return;
      this.generate();
      const nav_it = b.dataset.nav;
      const p = new URLSearchParams(location.search);

      if (nav_it === 'new_hour') {
          const thour = $('#zk_nav BUTTON[data-nav="next_hour"]').dataset.target.padStart(2,"0");
          p.set('h',thour);
          if (thour == '00') { 
             const cd = new Date(p.get('d').replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3'));
             cd.setDate(cd.getDate() + 1);
             p.set('d',cd.toISOString().slice(0,10).replace(/-/g,"")); 
          }
          p.set("cam", 1)
      } else {
        const t = b.dataset.target;
        if (b.dataset.nav.endsWith("cam")) p.set("cam", t);
        else p.set("h", String(t).padStart(2, "0"));
      }
      location.search = p.toString();
    });

    $("#zk_generate").onclick = () => this.generate();
    $("#zk_clip").onclick = () => this.clipAt(this.clipMinute());
    $("#zk_clip_min").addEventListener("keydown", e => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      this.clipAt(this.clipMinute());
    });
    $("#zk_send").onclick = () => { this.generate(); this.send(); };
    $("#zk_clear1").onclick = () => {
      this.saveHour([]);
      this.manifest.minutes.forEach(m => this.setState(m.minute, "za_nothing"));
      this.renderRanges();
    };
    $("#zk_clearall").onclick = () => { this.saveAll({}); location.reload(); };
    $("#zk_copy").onclick = () => {
      this.clipIt($("#zk_cmd").textContent);
      this.msg("command copied", "ok");
    };
  },

  observeRows() {
    this._obs?.disconnect();
    this._obs = new IntersectionObserver(entries => {
      for (const en of entries) {
        const mm = en.target.dataset.mm;
        $(`.zk_cell[data-mm="${mm}"]`)
          ?.classList.toggle("inview", en.isIntersecting);
      }
    }, { threshold: 0.1 });
    $$(".zk_row").forEach(r => this._obs.observe(r));
  },
  imgDone()
  {
      const percent = Math.round(++this.imagesDone / this.imagesTotal * 100);
      this.zkBar.style.setProperty('--progress', `${percent}%`);
      this.zkBar.setAttribute('progress',percent);
      if (--this.imagesLeft === 0)  {
        this.zkBar.classList.remove('loading');
        this.runDiffForSource();
      }
  },
  runDiffForSource() {
    const sc = this.manifest.scores;
    if (sc?.source === this.source && Array.isArray(sc.shots)) {
      if (this._serverApplied !== this.source) this.applyServerScores(sc);
    } else {
      this.runDiff(this.imgs);
    }
  },
  runDiff(imgs) {
    if (this.heatRaster === undefined) { this._pendingDiff = imgs; return; }
    const W = MOTION_W, H = MOTION_H;
    const canvas = document.createElement("canvas");
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const heat = this.heatRaster;
    const ninth = buildNinth(W, H);
    let prev = null;
    const out = [];
    for (const img of imgs) {
      if (!img.naturalWidth) continue;
      ctx.drawImage(img, 0, 0, W, H);
      const data = ctx.getImageData(0, 0, W, H).data;
      quantiseData(data);
      if (isMostlyOneColor(data, W, H)) {
        console.log('empty image');
        continue;
      }
      if (prev !== null) {
        const d = compare(prev, data, heat, ninth);
        d.mm = img.dataset.mm; d.idx = +img.dataset.idx;
        out.push(d);
      }
      prev = data;
    }
    this.diffs = out;
    this.applyDiff();
    this.msg("motion: browser", "ok");
  },

  applyDiff() {
    this.clearMotion();
    if (!this.diffs?.length) return;
    const perMin = {};
    let max1 = 0, max2 = 0;
    let a= 0;
    let curMin =  false;
    let hists = false;
    for (const d of this.diffs) {
        a++;
        if (d.mm !== curMin ) {
          curMin = d.mm;
          a =0;
          hists = $$(`.zk_cell[data-mm="${curMin}"] .hist`);
        }
      hists[a]?.style.setProperty("--d", d.dsize);
      perMin[d.mm] = Math.max(perMin[d.mm] || 0, d.dsize);
      if (d.dsize > max1) { max2 = max1; max1 = d.dsize; }
      else if (d.dsize > max2) max2 = d.dsize;
    }
    $("#zk_bar").style.setProperty("--maxd", max2 || max1 || 1);
    // top-10 motion overlays
    [...this.diffs].sort((a, b) => b.dsize - a.dsize).slice(0, 10).forEach(d => {
      const el = $(`.zk_shot[data-mm="${d.mm}"][data-idx="${d.idx}"]`);
      if (el) { el.classList.add("motion"); el.dataset.reg = d.region; }
    });
  },
};

// ---- pure helpers (kept outside App so they're easy to move server-side) ---

function encodeLegacy(ranges) {
  // Mirror of zk/legacy.py — kept client-side only for the "Copy cmd" button.
  const groups = new Map();
  for (const r of ranges) {
    const k = `${String(r.hour).padStart(2, "0")}|${r.cam}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const seg = r => {
    const lbl = (r.label || "blank").replaceAll(" ", "_").replace(/[;,>:V]/g, "-");
    return `d:${r.date};h:${String(r.hour).padStart(2, "0")};c:${r.cam};` +
           `s:${String(r.start).padStart(2, "0")};e:${String(r.end).padStart(2, "0")};l:${lbl}`;
  };
  let out = "";
  for (const [k, segs] of groups) {
    const [hh, cam] = k.split("|");
    out += `h:${hh};c:${cam}>` + segs.map(seg).join(",") + "V";
  }
  return out;
}

function copyImage(imgElement) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  canvas.width = imgElement.naturalWidth || imgElement.width;
  canvas.height = imgElement.naturalHeight || imgElement.height;
  ctx.drawImage(imgElement, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL('image/png'); // or 'image/jpeg', 'image/webp'

  const newImg = document.createElement('img');
  newImg.src = dataUrl;
  return newImg; 
}

document.addEventListener("DOMContentLoaded", () => App.init());