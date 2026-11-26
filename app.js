/* Hexmap Linker: click a hex on a map image, read its entry in a PDF.
 * Runs entirely in the browser, including from file:// (no server needed).
 */
(() => {
"use strict";

// ---------------------------------------------------------------- pdf.js setup
// file:// pages can't start a Worker from a sibling file, so the worker source is
// shipped as a string (vendor/pdf.worker.embed.js) and started from a blob: URL.
const pdfjsLib = window.pdfjsLib;
if (window.PDFJS_WORKER_CODE) {
  const src = URL.createObjectURL(new Blob([window.PDFJS_WORKER_CODE], { type: "text/javascript" }));
  pdfjsLib.GlobalWorkerOptions.workerSrc = src;
  // Hand pdf.js a ready-made Worker: its own same-origin check rejects blob: URLs under file://.
  try { pdfjsLib.GlobalWorkerOptions.workerPort = new Worker(src); } catch (e) { console.warn("PDF worker unavailable; rendering on the main thread", e); }
}

// ---------------------------------------------------------------- helpers
const $ = (s) => document.querySelector(s);
const SVGNS = "http://www.w3.org/2000/svg";
const pad2 = (n) => String(n).padStart(2, "0");
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const store = {
  get(k, d) { try { const v = localStorage.getItem("hexmap." + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("hexmap." + k, JSON.stringify(v)); } catch {} },
};
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Hex ids: column*100 + row. Column 0 is written with a leading zero ("043").
const hexNum = (c, r) => c * 100 + r;
const hexCR = (n) => [Math.floor(n / 100), n % 100];
const fmtHex = (n, prefix = "") => { const [c, r] = hexCR(n); return prefix + (c === 0 ? "0" + pad2(r) : c + pad2(r)); };
const parseHex = (s) => {
  const m = String(s).trim().match(/^[A-Za-z]?\s*(\d{1,5})$/);
  return m ? parseInt(m[1], 10) : null;
};

// ---------------------------------------------------------------- grid math
const Grid = {
  shifted(g, i) { return g.shiftOdd ? (i & 1) === 1 : (i & 1) === 0; },
  center(g, c, r) {
    if (g.orientation === "pointy")
      return [g.ox + (c + (this.shifted(g, r) ? 0.5 : 0)) * g.dx, g.oy + r * g.dy];
    return [g.ox + c * g.dx, g.oy + (r + (this.shifted(g, c) ? 0.5 : 0)) * g.dy];
  },
  // Nearest hex center to an image-space point.
  locate(g, x, y) {
    let best = null, bd = Infinity;
    if (g.orientation === "pointy") {
      const r0 = Math.round((y - g.oy) / g.dy);
      for (let r = r0 - 1; r <= r0 + 1; r++) {
        if (r < 0) continue;
        const c0 = Math.round((x - g.ox) / g.dx - (this.shifted(g, r) ? 0.5 : 0));
        for (let c = c0 - 1; c <= c0 + 1; c++) {
          if (c < 0) continue;
          const [cx, cy] = this.center(g, c, r), d = (cx - x) ** 2 + (cy - y) ** 2;
          if (d < bd) { bd = d; best = [c, r]; }
        }
      }
    } else {
      const c0 = Math.round((x - g.ox) / g.dx);
      for (let c = c0 - 1; c <= c0 + 1; c++) {
        if (c < 0) continue;
        const r0 = Math.round((y - g.oy) / g.dy - (this.shifted(g, c) ? 0.5 : 0));
        for (let r = r0 - 1; r <= r0 + 1; r++) {
          if (r < 0) continue;
          const [cx, cy] = this.center(g, c, r), d = (cx - x) ** 2 + (cy - y) ** 2;
          if (d < bd) { bd = d; best = [c, r]; }
        }
      }
    }
    return best;
  },
  points(g, c, r) {
    const [x, y] = this.center(g, c, r);
    let pts;
    if (g.orientation === "pointy") {
      const w = g.dx, h = g.dy * 4 / 3;
      pts = [[x, y - h / 2], [x + w / 2, y - h / 4], [x + w / 2, y + h / 4], [x, y + h / 2], [x - w / 2, y + h / 4], [x - w / 2, y - h / 4]];
    } else {
      const w = g.dx * 4 / 3, h = g.dy;
      pts = [[x - w / 2, y], [x - w / 4, y - h / 2], [x + w / 4, y - h / 2], [x + w / 2, y], [x + w / 4, y + h / 2], [x - w / 4, y + h / 2]];
    }
    return pts.map((p) => p[0].toFixed(1) + "," + p[1].toFixed(1)).join(" ");
  },
  cube(g, c, r) {
    if (g.orientation === "pointy") {
      const q = g.shiftOdd ? c - (r - (r & 1)) / 2 : c - (r + (r & 1)) / 2;
      return [q, r, -q - r];
    }
    const z = g.shiftOdd ? r - (c - (c & 1)) / 2 : r - (c + (c & 1)) / 2;
    return [c, z, -c - z];
  },
  distance(g, a, b) {
    const A = this.cube(g, ...hexCR(a)), B = this.cube(g, ...hexCR(b));
    return Math.max(Math.abs(A[0] - B[0]), Math.abs(A[1] - B[1]), Math.abs(A[2] - B[2]));
  },
  // Two reference hexes -> grid parameters. Returns null if they don't constrain both axes.
  solve(points, orientation, shiftOdd, prefix) {
    const [a, b] = points;
    const g = { orientation, shiftOdd, prefix };
    if (orientation === "pointy") {
      if (a.r === b.r) return null;
      g.dy = (b.y - a.y) / (b.r - a.r); g.oy = a.y - a.r * g.dy;
      const ua = a.c + (this.shifted(g, a.r) ? 0.5 : 0), ub = b.c + (this.shifted(g, b.r) ? 0.5 : 0);
      if (ua === ub) return null;
      g.dx = (b.x - a.x) / (ub - ua); g.ox = a.x - ua * g.dx;
    } else {
      if (a.c === b.c) return null;
      g.dx = (b.x - a.x) / (b.c - a.c); g.ox = a.x - a.c * g.dx;
      const ua = a.r + (this.shifted(g, a.c) ? 0.5 : 0), ub = b.r + (this.shifted(g, b.c) ? 0.5 : 0);
      if (ua === ub) return null;
      g.dy = (b.y - a.y) / (ub - ua); g.oy = a.y - ua * g.dy;
    }
    return g.dx > 0 && g.dy > 0 ? g : null;
  },
};

// ---------------------------------------------------------------- state
const S = {
  imgFile: null, pdfFile: null,
  imgHandle: null, pdfHandle: null,
  img: { w: 0, h: 0, url: null },
  mapKey: null,
  grid: null,
  pdf: null, pdfUrl: null, pageLabels: null,
  entries: new Map(),       // hex number -> entry (for the grid's prefix)
  entryList: [],            // all entries for this map, sorted
  allEntryCount: 0,
  view: { s: 1, tx: 0, ty: 0 },
  hover: null,
  sel: null,
  doc: { start: null, zoom: store.get("docZoom", 1), entry: null, seq: 0 },
  calib: null,
};

const el = {
  viewport: $("#viewport"), stage: $("#stage"), img: $("#map-img"), svg: $("#overlay"),
  gGrid: $("#g-grid"), gKeyed: $("#g-keyed"), gCalib: $("#g-calib"),
  hover: $("#hover-hex"), sel: $("#sel-hex"), selHalo: $("#sel-halo"), selG: $("#sel"), tooltip: $("#tooltip"),
  head: $("#entry-head"), toolbar: $("#doc-toolbar"), pages: $("#doc-pages"), scroll: $("#doc-scroll"),
  pgLabel: $("#pg-label"), openNative: $("#open-native"), status: $("#status"),
  search: $("#search"), results: $("#search-results"),
};
const setStatus = (t) => { el.status.textContent = t || ""; };

// ---------------------------------------------------------------- persistence of file handles (Chromium only)
const idb = {
  db: null,
  async open() {
    if (this.db || !window.indexedDB) return this.db;
    this.db = await new Promise((res) => {
      const rq = indexedDB.open("hexmap-linker", 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore("kv");
      rq.onsuccess = () => res(rq.result);
      rq.onerror = () => res(null);
    });
    return this.db;
  },
  async del(k) {
    const db = await this.open(); if (!db) return;
    return new Promise((res) => { try { const tx = db.transaction("kv", "readwrite"); tx.objectStore("kv").delete(k); tx.oncomplete = res; tx.onerror = res; } catch { res(); } });
  },
  async delPrefix(prefix) {
    const db = await this.open(); if (!db) return;
    return new Promise((res) => { try { const tx = db.transaction("kv", "readwrite"); tx.objectStore("kv").delete(IDBKeyRange.bound(prefix, prefix + "\uffff")); tx.oncomplete = res; tx.onerror = res; } catch { res(); } });
  },
  async get(k) {
    const db = await this.open(); if (!db) return null;
    return new Promise((res) => { const rq = db.transaction("kv").objectStore("kv").get(k); rq.onsuccess = () => res(rq.result); rq.onerror = () => res(null); });
  },
  async set(k, v) {
    const db = await this.open(); if (!db) return;
    return new Promise((res) => {
      try { const tx = db.transaction("kv", "readwrite"); tx.objectStore("kv").put(v, k); tx.oncomplete = res; tx.onerror = res; }
      catch (e) { console.warn("Couldn't remember files", e); res(); }
    });
  },
};
const hasFSA = "showOpenFilePicker" in window;

// ---------------------------------------------------------------- welcome / file choosing
const drops = { img: $("#drop-img"), pdf: $("#drop-pdf") };

function setPicked(kind, file, handle) {
  S.fromCache = false;
  if (kind === "img") { S.imgFile = file; S.imgHandle = handle || null; }
  else { S.pdfFile = file; S.pdfHandle = handle || null; }
  const d = drops[kind];
  d.classList.add("ok");
  d.querySelector(".drop-name").textContent = file.name;
  $("#btn-go").disabled = !(S.imgFile && S.pdfFile);
}

function kindOf(file) {
  if (/pdf$/i.test(file.type) || /\.pdf$/i.test(file.name)) return "pdf";
  if (/^image\//.test(file.type) || /\.(jpe?g|png|webp|gif|avif)$/i.test(file.name)) return "img";
  return null;
}

for (const kind of ["img", "pdf"]) {
  const d = drops[kind], input = d.querySelector("input");
  input.addEventListener("change", () => { if (input.files[0]) setPicked(kind, input.files[0]); });
  if (hasFSA) {
    d.addEventListener("click", async (e) => {
      e.preventDefault();
      try {
        const [h] = await window.showOpenFilePicker({
          types: kind === "pdf"
            ? [{ description: "PDF", accept: { "application/pdf": [".pdf"] } }]
            : [{ description: "Images", accept: { "image/*": [".jpg", ".jpeg", ".png", ".webp"] } }],
        });
        setPicked(kind, await h.getFile(), h);
      } catch (err) { if (err.name !== "AbortError") input.click(); }
    });
  }
}

// Drop anywhere on the welcome dialog; files are sorted by type.
const welcome = $("#welcome");
welcome.addEventListener("dragover", (e) => { e.preventDefault(); welcome.classList.add("over"); });
welcome.addEventListener("drop", async (e) => {
  e.preventDefault();
  for (const item of [...e.dataTransfer.items]) {
    if (item.kind !== "file") continue;
    const handle = item.getAsFileSystemHandle ? item.getAsFileSystemHandle() : null;
    const file = item.getAsFile();
    const kind = file && kindOf(file);
    if (!kind) continue;
    let h = null; try { h = handle ? await handle : null; } catch {}
    setPicked(kind, file, h && h.kind === "file" ? h : null);
  }
});

const loadMsg = (t, isErr) => {
  const m = $("#load-msg");
  m.hidden = !t; m.textContent = t || ""; m.classList.toggle("err", !!isErr);
};

// "Reopen" loads a copy of the files kept in the browser's own storage (IndexedDB).
// Reading it needs no permission prompt; Chrome's prompts for file:// pages are unreliable.
async function initWelcome() {
  idb.del("last");  // file handles saved by older versions
  const cached = await idb.get("files");
  if (!(cached && cached.img && cached.pdf)) return;
  const b = $("#btn-reopen");
  const label = `Reopen ${cached.img.name} + ${cached.pdf.name}`;
  b.textContent = label;
  $("#reopen-wrap").hidden = false;
  b.onclick = async () => {
    b.disabled = true;
    try {
      loadMsg("Opening saved copy…");
      setPicked("img", cached.img); setPicked("pdf", cached.pdf);
      S.fromCache = true;
      await openMap();
    } catch (err) {
      console.warn("Reopen failed", err);
      loadMsg(`Couldn't open the saved copy (${err && err.message || err}). Choose the files below.`, true);
    } finally {
      b.disabled = false; b.textContent = label;
    }
  };
}

$("#btn-forget").addEventListener("click", async () => {
  await idb.del("files"); await idb.del("last");
  await idb.delPrefix("tile:"); await idb.delPrefix("tilemeta:");
  $("#reopen-wrap").hidden = true;
  loadMsg("Saved copy removed.");
});

// Keep a copy of freshly chosen files for next time (runs after the map is showing).
async function rememberFiles() {
  if (S.fromCache || !S.imgFile || !S.pdfFile) return;
  try {
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    await idb.set("files", { img: S.imgFile, pdf: S.pdfFile, saved: Date.now() });
    await idb.del("last");
  } catch (e) { console.warn("Couldn't keep a copy of the files", e); }
}

$("#btn-go").addEventListener("click", openMap);
$("#btn-files").addEventListener("click", () => { welcome.hidden = false; $("#btn-welcome-close").hidden = !S.pdf; });
$("#btn-welcome-close").addEventListener("click", () => { welcome.hidden = true; });

async function openMap() {
  const go = $("#btn-go");
  go.disabled = true; go.textContent = "Loading…";
  const prog = { map: "loading", pdf: "reading" };
  const show = () => loadMsg(`Map: ${prog.map} · PDF: ${prog.pdf}`);
  const step = (k, v) => { prog[k] = v; show(); };
  show();
  try {
    await Promise.all([
      loadImage(S.imgFile, (v) => step("map", v)).then(() => step("map", "ready")),
      loadPdf(S.pdfFile, (v) => step("pdf", v)).then(() => step("pdf", "ready")),
    ]);
    loadMsg("");
    welcome.hidden = true;
    setupMap();
    reconcileInBackground();
    rememberFiles().finally(() => { S.fromCache = false; });
  } catch (err) {
    console.error(err);
    loadMsg("Couldn't open those files: " + err.message, true);
  } finally {
    go.textContent = "Open map"; go.disabled = !(S.imgFile && S.pdfFile);
  }
}

// ---------------------------------------------------------------- loading
async function loadImage(file, progress = () => {}) {
  if (S.img.url) URL.revokeObjectURL(S.img.url);
  Tiles.reset();
  const old = document.querySelector("#map-low"); if (old) old.remove();
  const tiled = await loadTiled(file, progress);
  if (tiled) {
    S.img = { w: tiled.w, h: tiled.h, url: null, tiles: tiled };
    el.img.removeAttribute("src"); el.img.hidden = true;
  } else {
    const url = URL.createObjectURL(file);
    // onload rather than img.decode(): decode() rejects very large images that still display fine.
    await new Promise((res, rej) => {
      el.img.onload = res;
      el.img.onerror = () => rej(new Error("the map image could not be loaded"));
      el.img.src = url;
    });
    el.img.hidden = false;
    S.img = { w: el.img.naturalWidth, h: el.img.naturalHeight, url };
    el.img.width = S.img.w; el.img.height = S.img.h;
    await buildLowRes(file);
  }
  S.mapKey = `${S.img.w}x${S.img.h}`;
  el.stage.style.width = S.img.w + "px"; el.stage.style.height = S.img.h + "px";
  if (tiled) await Tiles.setup(tiled);
  el.svg.setAttribute("width", S.img.w); el.svg.setAttribute("height", S.img.h);
  el.svg.setAttribute("viewBox", `0 0 ${S.img.w} ${S.img.h}`);
  // A saved calibration wins unless the matching preset was updated after it was saved
  // (e.g. a calibration made before a preset existed, or against an older preset).
  let saved = store.get("grid." + S.mapKey, null);
  const preset = (window.HEXMAP_PRESETS || []).find((p) => p.width === S.img.w && p.height === S.img.h) || null;
  if (saved && preset && (saved.savedAt || 0) < Date.parse(preset.updated || 0)) {
    localStorage.removeItem("hexmap.grid." + S.mapKey);
    saved = null;
  }
  S.preset = preset;
  S.gridCustom = !!saved;
  S.grid = saved || (preset && { ...preset.grid }) || null;
}

// A quarter-size copy shown while zoomed out, so panning the whole map doesn't make the
// browser resample a 100+ megapixel image every frame.
const LOD_SCALE = 0.25;
// ---------------------------------------------------------------- tiled maps
// Very large JPEG maps (over ~20 MP) are cut into a tile pyramid once (tiler.js) and kept in
// IndexedDB. Only the tiles on screen are decoded, so a 140 MP map costs tens of MB rather
// than ~600 MB, which is what lets it open on a tablet.
const TILE_MIN_PIXELS = 20e6;

async function loadTiled(file, progress) {
  if (!window.HexTiler || !window.createImageBitmap || file.size < 2e6) return null;
  if (!/jpe?g$/i.test(file.type) && !/\.jpe?g$/i.test(file.name)) return null;
  const key = `${file.name}|${file.size}|${file.lastModified}`;
  const meta = await idb.get("tilemeta:" + key);
  if (meta && meta.v === 1) return { ...meta, key };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const info = HexTiler.parseJpeg(bytes);
  if (!info || info.w * info.h < TILE_MIN_PIXELS) return null;
  // Only one tiled map is kept, matching the one saved copy of the files.
  await idb.delPrefix("tile:"); await idb.delPrefix("tilemeta:");
  progress("preparing tiles (first time only) 0%");
  const built = await HexTiler.build(bytes, info,
    (k, x, y, blob) => idb.set(`tile:${key}/${k}/${x}/${y}`, blob),
    (f) => progress(`preparing tiles (first time only) ${Math.round(f * 100)}%`));
  await idb.set("tilemeta:" + key, built);
  return { ...built, key };
}

const Tiles = {
  t: null, layer: null, bg: null, bgLevel: 0, imgs: new Map(), urls: new Map(), raf: 0, gen: 0,
  reset() {
    this.gen++;
    if (this.layer) this.layer.remove();
    if (this.bg) this.bg.remove();
    for (const u of this.urls.values()) URL.revokeObjectURL(u);
    Object.assign(this, { t: null, layer: null, bg: null, imgs: new Map(), urls: new Map() });
  },
  async setup(t) {
    this.t = t;
    const gen = this.gen;
    // Backdrop: the finest level that is at most ~4 MP, drawn into one canvas.
    let k = 0;
    while (k < t.levels - 1 && t.dims[k][0] * t.dims[k][1] > 4e6) k++;
    this.bgLevel = k;
    const [bw, bh] = t.dims[k];
    const c = document.createElement("canvas");
    c.width = bw; c.height = bh; c.id = "map-bg";
    Object.assign(c.style, { width: t.w + "px", height: t.h + "px" });
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, bw, bh);
    const jobs = [];
    for (let y = 0; y * t.tile < bh; y++) for (let x = 0; x * t.tile < bw; x++) {
      jobs.push(idb.get(`tile:${t.key}/${k}/${x}/${y}`).then(async (b) => {
        if (!b) return;
        const bmp = await createImageBitmap(b);
        ctx.drawImage(bmp, x * t.tile, y * t.tile); bmp.close && bmp.close();
      }));
    }
    await Promise.all(jobs);
    if (gen !== this.gen) return;
    this.bg = c;
    this.layer = document.createElement("div"); this.layer.id = "map-tiles";
    el.stage.insertBefore(this.layer, el.img);
    el.stage.insertBefore(c, this.layer);
  },
  schedule() {
    if (!this.t || this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.update(); });
  },
  // Show the tiles of the level whose pixels best match the screen's, for the visible area.
  update() {
    const t = this.t; if (!t || !this.layer) return;
    const { s, tx, ty } = S.view;
    const dpr = window.devicePixelRatio || 1;
    const k = clamp(Math.floor(Math.log2(1 / (s * dpr))), 0, t.levels - 1);
    const want = new Set();
    if (k < this.bgLevel) {
      const r = el.viewport.getBoundingClientRect();
      const span = t.tile * 2 ** k;                       // image pixels per tile
      const x0 = Math.max(0, Math.floor((-tx / s) / span) - 1), x1 = Math.min(Math.ceil(t.dims[k][0] / t.tile) - 1, Math.floor(((r.width - tx) / s) / span) + 1);
      const y0 = Math.max(0, Math.floor((-ty / s) / span) - 1), y1 = Math.min(Math.ceil(t.dims[k][1] / t.tile) - 1, Math.floor(((r.height - ty) / s) / span) + 1);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) want.add(`${k}/${x}/${y}`);
    }
    for (const [id, img] of this.imgs) if (!want.has(id)) { img.remove(); this.imgs.delete(id); }
    for (const id of want) if (!this.imgs.has(id)) this.add(id);
    this.trim(want);
  },
  add(id) {
    const t = this.t;
    const [k, x, y] = id.split("/").map(Number);
    const f = 2 ** k;
    const tw = Math.min(t.tile, t.dims[k][0] - x * t.tile), th = Math.min(t.tile, t.dims[k][1] - y * t.tile);
    const img = new Image();
    img.className = "tile"; img.alt = ""; img.draggable = false;
    // Half a source pixel of overlap hides hairline seams between neighbours.
    Object.assign(img.style, { left: x * t.tile * f + "px", top: y * t.tile * f + "px", width: (tw + 0.5) * f + "px", height: (th + 0.5) * f + "px" });
    img.hidden = true;
    img.onload = () => { img.hidden = false; };
    this.imgs.set(id, img);
    this.layer.appendChild(img);
    const gen = this.gen;
    this.url(id).then((u) => { if (u && gen === this.gen && this.imgs.get(id) === img) img.src = u; });
  },
  async url(id) {
    if (this.urls.has(id)) { const u = this.urls.get(id); this.urls.delete(id); this.urls.set(id, u); return u; }
    const b = await idb.get(`tile:${this.t.key}/${id}`);
    if (!b) return null;
    const u = URL.createObjectURL(b);
    this.urls.set(id, u);
    return u;
  },
  // Keep a few hundred recent tile URLs (blobs are small); drop the oldest unused ones.
  trim(want) {
    if (this.urls.size <= 400) return;
    for (const [id, u] of this.urls) {
      if (this.urls.size <= 300) break;
      if (want.has(id)) continue;
      URL.revokeObjectURL(u); this.urls.delete(id);
    }
  },
};
window.addEventListener("resize", () => Tiles.schedule());

async function buildLowRes(file) {
  const old = document.querySelector("#map-low"); if (old) old.remove();
  if (S.img.w * S.img.h < 20e6 || !window.createImageBitmap) return;
  try {
    const bm = await createImageBitmap(file, { resizeWidth: Math.round(S.img.w * LOD_SCALE), resizeHeight: Math.round(S.img.h * LOD_SCALE), resizeQuality: "high" });
    const c = document.createElement("canvas");
    c.id = "map-low"; c.width = bm.width; c.height = bm.height;
    c.style.width = S.img.w + "px"; c.style.height = S.img.h + "px";
    c.getContext("2d").drawImage(bm, 0, 0); bm.close();
    el.stage.insertBefore(c, el.img);
  } catch (e) { console.warn("No low-res map copy", e); }
}

async function loadPdf(file, progress = () => {}) {
  if (S.pdf) { S.pdf.destroy(); S.pdf = null; }
  if (S.pdfUrl) URL.revokeObjectURL(S.pdfUrl);
  S.pdfUrl = URL.createObjectURL(file);
  progress(`reading ${Math.round(file.size / 1e6)} MB…`);
  const data = new Uint8Array(await file.arrayBuffer());
  progress("opening…");
  S.pdf = await pdfjsLib.getDocument({ data, isEvalSupported: false }).promise;
  progress("reading bookmarks…");
  try { S.pageLabels = await S.pdf.getPageLabels(); } catch { S.pageLabels = null; }
  const { entries, sections } = await parseOutline(S.pdf);
  S.rawEntries = entries;
  S.sections = sections;
}

async function resolveDest(doc, dest) {
  try {
    const d = typeof dest === "string" ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(d)) return null;
    const ref = d[0];
    const pageIndex = typeof ref === "number" ? ref : await doc.getPageIndex(ref);
    const kind = d[1] && d[1].name;
    let top = null;
    if (kind === "XYZ") top = d[3];
    else if (kind === "FitH" || kind === "FitBH") top = d[2];
    return { pageIndex, top: typeof top === "number" ? top : null };
  } catch { return null; }
}

const regionName = (t) => t.replace(/^(.*), (The|A)$/, "$2 $1");

// Hex entries are bookmarks titled "643. Rock Eaters" under a "Hex Key" bookmark.
// The bookmark above "Hex Key" names the region. If a PDF has no "Hex Key" bookmarks,
// fall back to every numbered bookmark.
async function parseOutline(doc) {
  const outline = (await doc.getOutline()) || [];
  const re = /^([A-Za-z]?)(\d{1,5})\s*[.:)\-–]\s*(.+)$/;
  const found = [], secs = [];
  const regionOf = (anc) => anc.length ? anc[anc.length - 1] : null;
  (function walk(items, anc) {
    (items || []).forEach((it, idx) => {
      if (/^\s*hex\s*key\s*$/i.test(it.title)) {
        secs.push({ item: it, next: items[idx + 1] || null, regionItem: regionOf(anc) });
        for (const ch of it.items || []) {
          const m = ch.title.trim().match(re);
          if (m) found.push({ prefix: m[1].toUpperCase(), num: +m[2], name: m[3].trim(), dest: ch.dest, regionItem: regionOf(anc) });
        }
      } else walk(it.items, [...anc, it]);
    });
  })(outline, []);
  if (!found.length) {
    (function walk(items, anc) {
      for (const it of items || []) {
        const m = it.title.trim().match(re);
        if (m && !(it.items && it.items.length)) found.push({ prefix: m[1].toUpperCase(), num: +m[2], name: m[3].trim(), dest: it.dest, regionItem: regionOf(anc) });
        walk(it.items, [...anc, it]);
      }
    })(outline, []);
  }
  const destCache = new Map();
  const resolveItem = (it) => {
    if (!it) return Promise.resolve(null);
    if (!destCache.has(it)) destCache.set(it, resolveDest(doc, it.dest));
    return destCache.get(it);
  };
  await Promise.all(found.map(async (f) => {
    Object.assign(f, (await resolveDest(doc, f.dest)) || { pageIndex: null, top: null });
    const ri = f.regionItem;
    f.region = ri ? regionName(ri.title) : "";
    const r = await resolveItem(ri);
    f.regionPage = r ? r.pageIndex : null;
    delete f.dest; delete f.regionItem;
  }));
  const sections = (await Promise.all(secs.map(async (sc) => {
    const [st, nx, rg] = await Promise.all([resolveItem(sc.item), resolveItem(sc.next), resolveItem(sc.regionItem)]);
    if (!st) return null;
    const end = nx && nx.pageIndex >= st.pageIndex ? Math.max(st.pageIndex, nx.pageIndex - 1) : st.pageIndex + 6;
    return { start: st.pageIndex, end: Math.min(end, st.pageIndex + 12, doc.numPages - 1),
             region: sc.regionItem ? regionName(sc.regionItem.title) : "", regionPage: rg ? rg.pageIndex : null };
  }))).filter(Boolean);
  return { entries: found.filter((f) => f.pageIndex != null), sections };
}

// Bookmarks are made by hand and drift from the book: some carry the wrong number (a
// "2236. Clay Jars" bookmark for the entry headed "2336. CLAY JARS"), some entries have no
// bookmark at all. Read the headings printed in each Hex Key section, trust those, and
// return true if anything changed. Runs in the background after the map is shown.
async function reconcileWithHeadings(doc, entries, sections) {
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const same = (a, b) => { const n = Math.min(a.length, b.length, 10); return n >= 3 && a.slice(0, n) === b.slice(0, n); };
  const titleCase = (s) => s.toLowerCase().replace(/(^|[\s\-(])([a-z])/g, (m, p, c) => p + c.toUpperCase());
  const cache = new Map();
  // A heading is "<num>. <NAME>" at the start of a text item, in capitals or a larger font.
  const headings = (i) => {
    if (i < 0 || i >= doc.numPages) return Promise.resolve([]);
    if (!cache.has(i)) cache.set(i, doc.getPage(i + 1).then((pg) => pg.getTextContent()).then((tc) => {
      const items = tc.items.filter((t) => t.str && t.str.trim());
      const hs = items.map((t) => t.height || 0).sort((a, b) => a - b);
      const median = hs[Math.floor(hs.length / 2)] || 0;
      const out = [];
      items.forEach((t, k) => {
        const str = t.str.trim();
        const m = str.match(/^([A-Za-z]?)(\d{1,5})\.\s*(.*)$/);
        if (!m) return;
        // Drop trailing footnote marks such as "*", "†" or a superscript "2".
        const raw = (m[3] || (items[k + 1] ? items[k + 1].str.trim() : "")).trim().replace(/[\s*†‡§\d]+$/, "");
        if (!/[A-Za-z]{2}/.test(raw)) return;
        const caps = raw === raw.toUpperCase();
        out.push({ prefix: m[1].toUpperCase(), num: +m[2], raw, name: norm(raw), strong: caps || (t.height || 0) > median * 1.15, page: i });
      });
      return out;
    }).catch(() => []));
    return cache.get(i);
  };
  let changed = false;
  await Promise.all(entries.map(async (e) => {
    const hs = [...(await headings(e.pageIndex)), ...(await headings(e.pageIndex + 1))];
    if (hs.some((h) => h.num === e.num && h.prefix === e.prefix)) return;
    const name = norm(e.name);
    const h = hs.find((h) => h.prefix === e.prefix && same(h.name, name));
    if (h) { e.bookmarkNum = e.num; e.num = h.num; changed = true; }
  }));
  const known = new Set(entries.map((e) => e.prefix + e.num));
  const knownNames = new Set(entries.map((e) => norm(e.name)));
  for (const sec of sections) {
    for (let i = sec.start; i <= sec.end; i++) {
      for (const h of await headings(i)) {
        if (!h.strong || known.has(h.prefix + h.num) || knownNames.has(h.name)) continue;
        known.add(h.prefix + h.num);
        entries.push({ prefix: h.prefix, num: h.num, name: titleCase(h.raw), region: sec.region, regionPage: sec.regionPage,
                       pageIndex: i, top: null, unbookmarked: true });
        changed = true;
      }
    }
  }
  return changed;
}

function buildEntries() {
  S.entries = new Map();
  const prefix = (S.grid && S.grid.prefix || "").toUpperCase();
  for (const f of S.rawEntries) {
    if (f.prefix !== prefix) continue;
    if (!S.entries.has(f.num)) S.entries.set(f.num, { ...f, label: fmtHex(f.num, prefix) });
  }
  S.entryList = [...S.entries.values()].sort((a, b) => a.num - b.num);
}

// ---------------------------------------------------------------- map setup
function setupMap() {
  buildEntries();
  el.search.disabled = false;
  $("#btn-calibrate").disabled = false;
  // Maps with a preset start hex open there; others resume the last view.
  const start = S.grid && S.preset && S.preset.start;
  const v = start ? null : store.get("view." + S.mapKey, null);
  if (start) startView(start);
  else if (v) { S.view = v.view; applyView(); } else fitView();
  drawKeyed();
  setHover(null);
  S.sel = null; setSelPoints("");
  clearDoc();
  updateStatus();
  if (!S.grid) startCalibration();
  else if (v && v.sel != null) selectHex(v.sel, { center: false });
}

async function reconcileInBackground() {
  const doc = S.pdf;
  S.reconciled = false; updateStatus();
  let changed = false;
  try { changed = await reconcileWithHeadings(doc, S.rawEntries, S.sections || []); } catch (e) { console.warn(e); }
  if (doc !== S.pdf) return;  // a different PDF was opened meanwhile
  if (changed) {
    buildEntries(); drawKeyed();
    if (S.sel != null && !S.calib) selectHex(S.sel, { center: false });
  }
  S.reconciled = true;
  updateStatus();
  startTextIndex(doc);
}

function updateStatus() {
  if (!S.grid) return setStatus("Grid not calibrated");
  const prefix = (S.grid.prefix || "").toUpperCase();
  const other = (S.rawEntries || []).filter((e) => e.prefix !== prefix);
  const maps = new Set(other.map((e) => e.prefix)).size;
  const T = S.text;
  const textNote = !S.reconciled ? " · checking headings…"
    : T && T.doc === S.pdf && !T.ready ? ` · indexing text ${Math.round((T.progress || 0) * 100)}%` : "";
  setStatus((S.gridCustom && S.preset ? "Custom grid · " : "") + `${S.entries.size} keyed hexes` + (other.length ? ` · ${other.length} more on ${maps > 1 ? "other maps" : "another map"}` : "") + textNote);
}

function drawKeyed() {
  el.gKeyed.replaceChildren();
  if (!S.grid) return;
  const frag = document.createDocumentFragment();
  for (const e of S.entryList) {
    const [c, r] = hexCR(e.num);
    const p = document.createElementNS(SVGNS, "polygon");
    p.setAttribute("points", Grid.points(S.grid, c, r));
    frag.appendChild(p);
  }
  el.gKeyed.appendChild(frag);
}
const showKeyed = $("#show-keyed");
showKeyed.checked = store.get("showKeyed", true);
const applyShowKeyed = () => { document.body.classList.toggle("hide-keyed", !showKeyed.checked); store.set("showKeyed", showKeyed.checked); };
showKeyed.addEventListener("change", applyShowKeyed); applyShowKeyed();

// ---------------------------------------------------------------- view (pan / zoom)
let movingT = 0;
function markMoving() {
  el.stage.classList.add("moving");
  clearTimeout(movingT);
  movingT = setTimeout(() => el.stage.classList.remove("moving"), 250);
}
const saveView = debounce(() => { if (S.mapKey) store.set("view." + S.mapKey, { view: S.view, sel: S.sel }); }, 400);
function applyView() {
  const { s, tx, ty } = S.view;
  el.stage.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
  markMoving();
  el.stage.classList.toggle("lod-low", s < LOD_SCALE * 1.2 && !!document.querySelector("#map-low"));
  Tiles.schedule();
  if (S.calib) drawCalibGrid();
  saveView();
}
function fitScale() {
  const r = el.viewport.getBoundingClientRect();
  return Math.min(r.width / S.img.w, r.height / S.img.h) * 0.97;
}
// Center a hex with about `across` hexes visible across the map pane.
function startView({ hex, across = 12 }) {
  const r = el.viewport.getBoundingClientRect();
  const [x, y] = Grid.center(S.grid, ...hexCR(hex));
  const s = clamp(r.width / (across * S.grid.dx), fitScale(), 3);
  // Center the hex, but don't pull a map edge into the pane (e.g. a hex on the top row).
  const fit = (pane, img, c) => img * s <= pane ? (pane - img * s) / 2 : clamp(pane / 2 - c * s, pane - img * s, 0);
  S.view = { s, tx: fit(r.width, S.img.w, x), ty: fit(r.height, S.img.h, y) };
  applyView();
}
function fitView() {
  const r = el.viewport.getBoundingClientRect(), s = fitScale();
  S.view = { s, tx: (r.width - S.img.w * s) / 2, ty: (r.height - S.img.h * s) / 2 };
  applyView();
}
function zoomAt(factor, sx, sy) {
  const v = S.view, ns = clamp(v.s * factor, fitScale() * 0.5, 3);
  const k = ns / v.s;
  S.view = { s: ns, tx: sx - (sx - v.tx) * k, ty: sy - (sy - v.ty) * k };
  applyView();
}
function zoomCenter(f) { const r = el.viewport.getBoundingClientRect(); zoomAt(f, r.width / 2, r.height / 2); }
let anim = null;
function animateTo(target, ms = 280) {
  cancelAnimationFrame(anim);
  const from = { ...S.view }, t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / ms), e = 1 - (1 - k) ** 3;
    S.view = { s: from.s + (target.s - from.s) * e, tx: from.tx + (target.tx - from.tx) * e, ty: from.ty + (target.ty - from.ty) * e };
    applyView();
    if (k < 1) anim = requestAnimationFrame(step);
  };
  anim = requestAnimationFrame(step);
}
function centerOnHex(num) {
  el.tooltip.hidden = true; setHover(null);
  const [c, r] = hexCR(num), [x, y] = Grid.center(S.grid, c, r);
  const rect = el.viewport.getBoundingClientRect();
  const s = Math.max(S.view.s, Math.min(0.45, 3));
  animateTo({ s, tx: rect.width / 2 - x * s, ty: rect.height / 2 - y * s });
}
const toImage = (sx, sy) => [(sx - S.view.tx) / S.view.s, (sy - S.view.ty) / S.view.s];
const localXY = (e) => { const r = el.viewport.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

const ptrs = new Map();
let pan = null, pinch = null;
el.viewport.addEventListener("pointerdown", (e) => {
  if (!S.img.w) return;
  el.viewport.setPointerCapture(e.pointerId);
  const [x, y] = localXY(e);
  ptrs.set(e.pointerId, { x, y });
  if (ptrs.size === 1) pan = { x, y, tx: S.view.tx, ty: S.view.ty, moved: false };
  else if (ptrs.size === 2) {
    const [a, b] = [...ptrs.values()];
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, view: { ...S.view } };
    pan = null;
  }
});
el.viewport.addEventListener("pointermove", (e) => {
  const [x, y] = localXY(e);
  if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, { x, y });
  if (pinch && ptrs.size === 2) {
    const [a, b] = [...ptrs.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    const v = pinch.view, ns = clamp(v.s * d / pinch.d, fitScale() * 0.5, 3), k = ns / v.s;
    S.view = { s: ns, tx: mx - (pinch.mx - v.tx) * k, ty: my - (pinch.my - v.ty) * k };
    applyView();
    return;
  }
  if (pan) {
    const dx = x - pan.x, dy = y - pan.y;
    if (!pan.moved && Math.hypot(dx, dy) > 4) { pan.moved = true; el.viewport.classList.add("panning"); setHover(null); }
    if (pan.moved) { S.view.tx = pan.tx + dx; S.view.ty = pan.ty + dy; applyView(); return; }
  }
  if (e.pointerType === "mouse") queueHover(x, y, e.clientX, e.clientY);
});
const endPtr = (e) => {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.delete(e.pointerId);
  if (pan && !pan.moved && e.type === "pointerup") {
    const [x, y] = localXY(e);
    onMapClick(...toImage(x, y));
  }
  if (ptrs.size < 2) pinch = null;
  if (ptrs.size === 0) { pan = null; el.viewport.classList.remove("panning"); }
};
el.viewport.addEventListener("pointerup", endPtr);
el.viewport.addEventListener("pointercancel", endPtr);
el.viewport.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse" && !pan) setHover(null); });
el.viewport.addEventListener("wheel", (e) => {
  if (!S.img.w) return;
  e.preventDefault();
  const [x, y] = localXY(e);
  const dy = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
  zoomAt(Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0015)), x, y);
}, { passive: false });
el.viewport.addEventListener("dblclick", (e) => { const [x, y] = localXY(e); zoomAt(2, x, y); });
$("#zoom-in").onclick = () => zoomCenter(1.5);
$("#zoom-out").onclick = () => zoomCenter(1 / 1.5);
$("#zoom-fit").onclick = () => fitView();
window.addEventListener("resize", debounce(() => { if (S.pdf && S.doc.start != null) renderDoc(false); }, 200));

// ---------------------------------------------------------------- hover + click
let hoverQ = null;
function queueHover(x, y, cx, cy) {
  const first = !hoverQ;
  hoverQ = { x, y, cx, cy };
  if (first) requestAnimationFrame(() => { const q = hoverQ; hoverQ = null; doHover(q); });
}
function hexAt(ix, iy) {
  if (!S.grid || ix < 0 || iy < 0 || ix > S.img.w || iy > S.img.h) return null;
  const cr = Grid.locate(S.grid, ix, iy);
  return cr ? hexNum(...cr) : null;
}
function doHover(q) {
  const [ix, iy] = toImage(q.x, q.y);
  const n = hexAt(ix, iy);
  setHover(n);
  if (n == null || S.calib) { el.tooltip.hidden = true; return; }
  const e = S.entries.get(n);
  el.tooltip.innerHTML = `<b>${esc(fmtHex(n, S.grid.prefix))}</b>${e ? esc(e.name) : '<span style="color:var(--muted)">no entry</span>'}`;
  el.tooltip.hidden = false;
  const r = el.viewport.getBoundingClientRect();
  el.tooltip.style.left = (q.x + 16) + "px";
  el.tooltip.style.top = (q.y + 18) + "px";
  if (q.x + 16 + el.tooltip.offsetWidth > r.width) el.tooltip.style.left = (q.x - 12 - el.tooltip.offsetWidth) + "px";
}
function setHover(n) {
  if (n === S.hover) return;
  S.hover = n;
  el.hover.setAttribute("points", n == null ? "" : Grid.points(S.grid, ...hexCR(n)));
  if (n == null) el.tooltip.hidden = true;
}
function onMapClick(ix, iy) {
  if (S.calib) return calibClick(ix, iy);
  const n = hexAt(ix, iy);
  if (n != null) selectHex(n, { center: false });
}

// ---------------------------------------------------------------- selection + doc pane
function nearbyEntries(n, radius = 3, limit = 8) {
  return S.entryList
    .filter((e) => e.num !== n)
    .map((e) => ({ e, d: Grid.distance(S.grid, n, e.num) }))
    .filter((x) => x.d <= radius)
    .sort((a, b) => a.d - b.d || a.e.num - b.e.num)
    .slice(0, limit);
}

function setSelPoints(pts) { el.sel.setAttribute("points", pts); el.selHalo.setAttribute("points", pts); }

function selectHex(n, { center = true, find = null } = {}) {
  if (!S.grid) return;
  S.doc.find = find;
  S.sel = n;
  setSelPoints(Grid.points(S.grid, ...hexCR(n)));
  // Replay the pulse so each new selection catches the eye.
  el.selG.classList.remove("pulse"); void el.selG.getBBox(); el.selG.classList.add("pulse");
  if (center) centerOnHex(n);
  saveView();
  const e = S.entries.get(n) || null;
  const label = fmtHex(n, S.grid.prefix);
  const near = nearbyEntries(n, e ? 2 : 4);
  const nearHtml = near.length
    ? `<div class="nearby">${e ? "Nearby" : "Nearest keyed hexes"}: ${near.map(({ e: x, d }) =>
        `<a data-hex="${x.num}">${esc(x.label)} ${esc(x.name)}<span class="d">${d}</span></a>`).join("")}</div>`
    : "";
  if (e) {
    el.head.innerHTML = `<div class="entry-title"><span class="hx">${esc(label)}</span><h2>${esc(e.name)}</h2></div>
      <div class="entry-meta">${e.region ? `<a data-page="${e.regionPage ?? ""}">${esc(e.region)}</a> · ` : ""}page ${esc(pageName(e.pageIndex))}${e.unbookmarked ? ` · <span title="Found by its heading; the PDF has no bookmark for it">no bookmark</span>` : ""}${e.bookmarkNum != null ? ` · <span title="The PDF bookmark has a different number than the printed heading">bookmark says ${esc(fmtHex(e.bookmarkNum, S.grid.prefix))}</span>` : ""}</div>${nearHtml}`;
    if (find) el.head.insertAdjacentHTML("beforeend", findMeta(find));
    S.doc.entry = e;
    // Show the entry's first page unless the match is further on.
    S.doc.start = find && (find.page < e.pageIndex || find.page > e.pageIndex + 1) ? find.page : e.pageIndex;
    renderDoc(true);
  } else {
    el.head.innerHTML = `<div class="entry-title"><span class="hx">${esc(label)}</span><h2 style="color:var(--muted);font-weight:400">No keyed entry</h2></div>${nearHtml}`;
    S.doc.entry = null;
    if (!near.length) clearDocPages();
  }
}
el.head.addEventListener("click", (ev) => {
  const a = ev.target.closest("a"); if (!a) return;
  if (a.dataset.hex) selectHex(+a.dataset.hex, { center: true });
  else if (a.dataset.page !== "" && a.dataset.page != null) { S.doc.entry = null; S.doc.find = null; S.doc.start = +a.dataset.page; renderDoc(true); }
});

const pageName = (i) => (S.pageLabels && S.pageLabels[i]) || String(i + 1);
function clearDoc() {
  el.head.innerHTML = `<div class="entry-empty">Click a hex on the map${S.entries.size ? ` (${S.entries.size} hexes have entries)` : ""}.</div>`;
  clearDocPages();
}
function clearDocPages() { el.pages.replaceChildren(); el.toolbar.hidden = true; S.doc.seq++; S.doc.start = null; }

// Renders two consecutive pages (entries often run over) and scrolls to the entry.
async function renderDoc(scrollToEntry) {
  if (!S.pdf || S.doc.start == null) return;
  const seq = ++S.doc.seq;
  const n = S.pdf.numPages;
  const start = clamp(S.doc.start, 0, n - 1);
  S.doc.start = start;
  const idxs = [start, start + 1].filter((i) => i < n);
  el.toolbar.hidden = false;
  el.pgLabel.textContent = `p. ${pageName(start)}${idxs.length > 1 ? "–" + pageName(idxs[1]) : ""} / ${n}`;
  el.openNative.href = `${S.pdfUrl}#page=${start + 1}`;
  const prevScroll = el.scroll.scrollTop;
  const avail = el.scroll.clientWidth - 24 - 14;
  const dpr = window.devicePixelRatio || 1;
  const nodes = [];
  let markerY = null, markerNode = null, findY = null, findNode = null;
  for (const i of idxs) {
    const page = await S.pdf.getPage(i + 1);
    if (seq !== S.doc.seq) return;
    const base = page.getViewport({ scale: 1 });
    const cssScale = (Math.min(avail, 1100) / base.width) * S.doc.zoom;
    const vp = page.getViewport({ scale: cssScale * dpr });
    const wrap = document.createElement("div");
    wrap.className = "page";
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
    canvas.style.width = Math.floor(vp.width / dpr) + "px"; canvas.style.height = Math.floor(vp.height / dpr) + "px";
    wrap.appendChild(canvas);
    nodes.push({ wrap, page, vp, canvas });
    const e = S.doc.entry;
    if (e && markerNode == null && (e.pageIndex === i || e.pageIndex === i - 1)) {
      // Bookmarks often point at the page top, so look for the entry's heading in the text.
      const cssVp = page.getViewport({ scale: cssScale });
      const hit = await findHeading(page, e);
      if (seq !== S.doc.seq) return;
      if (hit) {
        const [x0, y0] = cssVp.convertToViewportPoint(hit.x, hit.y + hit.h);
        const [x1, y1] = cssVp.convertToViewportPoint(hit.x + hit.w, hit.y - hit.h * 0.3);
        const box = document.createElement("div"); box.className = "hit";
        Object.assign(box.style, { left: (x0 - 6) + "px", top: (y0 - 4) + "px", width: (x1 - x0 + 12) + "px", height: (y1 - y0 + 8) + "px" });
        const m = document.createElement("div"); m.className = "marker"; m.style.top = (y0 - 4) + "px";
        wrap.append(box, m);
        markerY = y0; markerNode = wrap;
      } else if (e.pageIndex === i && e.top != null) {
        const [, y] = cssVp.convertToViewportPoint(0, e.top);
        markerY = Math.max(0, y); markerNode = wrap;
      }
    }
    const f = S.doc.find;
    if (f) {
      const cssVp = page.getViewport({ scale: cssScale });
      const boxes = await findText(page, f);
      if (seq !== S.doc.seq) return;
      for (const b of boxes) {
        const [x0, y0] = cssVp.convertToViewportPoint(b.x, b.y + b.h * 0.95);
        const [x1, y1] = cssVp.convertToViewportPoint(b.x + b.w, b.y - b.h * 0.25);
        const box = document.createElement("div"); box.className = "hit find";
        Object.assign(box.style, { left: (x0 - 2) + "px", top: (y0 - 1) + "px", width: (x1 - x0 + 4) + "px", height: (y1 - y0 + 2) + "px" });
        wrap.appendChild(box);
        if (findNode == null && i === f.page) { findY = y0; findNode = wrap; }
      }
    }
  }
  el.pages.replaceChildren(...nodes.map((x) => x.wrap));
  if (scrollToEntry) {
    if (findNode) el.scroll.scrollTop = findNode.offsetTop + findY - el.scroll.clientHeight * 0.3;
    else el.scroll.scrollTop = markerNode ? markerNode.offsetTop + markerY - 20 : 0;
  }
  else el.scroll.scrollTop = prevScroll;
  for (const x of nodes) {
    if (seq !== S.doc.seq) return;
    await x.page.render({ canvasContext: x.canvas.getContext("2d"), viewport: x.vp }).promise.catch(() => {});
  }
}
// Find "1041. Wyvern Roost" (any case) among a page's text items. Returns PDF-space box.
async function findHeading(page, e) {
  let tc; try { tc = await page.getTextContent(); } catch { return null; }
  const items = tc.items.filter((t) => t.str && t.str.trim());
  const num = e.label.replace(/^[A-Z]/, "");
  
  const lead = "^" + (e.prefix ? e.prefix + "?" : "") + "0?" + num.replace(/^0/, "");
  const name = e.name.toLowerCase().slice(0, 12);
  let best = null;
  items.forEach((t, k) => {
    const str = t.str.trim();
    let joined = str;
    if (!new RegExp(lead + "\\s*[.:]", "i").test(str)) {
      // heading split into "1041." + "WYVERN ROOST"
      if (!new RegExp(lead + "\\.?$", "i").test(str)) return;
      joined = str + " " + (items[k + 1] ? items[k + 1].str : "");
    }
    const score = joined.toLowerCase().includes(name) ? 2 : 1;
    if (!best || score > best.score) best = { score, x: t.transform[4], y: t.transform[5], w: Math.max(t.width, 40), h: t.height || Math.abs(t.transform[3]) };
  });
  return best;
}
$("#pg-prev").onclick = () => { S.doc.start--; renderDoc(true); };
$("#pg-next").onclick = () => { S.doc.start++; renderDoc(true); };
const setDocZoom = (z) => { S.doc.zoom = clamp(z, 0.5, 3); store.set("docZoom", S.doc.zoom); renderDoc(false); };
$("#doc-zoom-in").onclick = () => setDocZoom(S.doc.zoom * 1.2);
$("#doc-zoom-out").onclick = () => setDocZoom(S.doc.zoom / 1.2);

// ---------------------------------------------------------------- splitter
const splitter = $("#splitter");
const docW = store.get("docW", null); if (docW) document.documentElement.style.setProperty("--doc-w", docW);
splitter.addEventListener("pointerdown", (e) => {
  splitter.setPointerCapture(e.pointerId); splitter.classList.add("dragging");
  const move = (ev) => {
    const pct = clamp((1 - ev.clientX / window.innerWidth) * 100, 18, 75).toFixed(1) + "%";
    document.documentElement.style.setProperty("--doc-w", pct); store.set("docW", pct);
  };
  const up = () => { splitter.classList.remove("dragging"); splitter.removeEventListener("pointermove", move); splitter.removeEventListener("pointerup", up); if (S.doc.start != null && S.pdf) renderDoc(false); };
  splitter.addEventListener("pointermove", move); splitter.addEventListener("pointerup", up);
});

// ---------------------------------------------------------------- full-text index
// Plain text of every page (whitespace collapsed) plus a lowercase copy: ~1-3 MB for a
// 300-page book. Cached in IndexedDB per PDF fingerprint so Reopen skips extraction.
const TEXT_VERSION = 1;
const HEAD_RE = /^([A-Za-z]?)(\d{1,5})\.(\s|$)/;

async function flattenOutline(doc) {
  const out = [], jobs = [];
  (function walk(items, depth, underHexKey) {
    for (const it of items || []) {
      const hk = /^\s*hex\s*key\s*$/i.test(it.title);
      if (!underHexKey) jobs.push(resolveDest(doc, it.dest).then((d) => { if (d) out.push({ title: it.title.trim(), page: d.pageIndex, depth }); }));
      walk(it.items, depth + 1, underHexKey || hk);
    }
  })((await doc.getOutline()) || [], 0, false);
  await Promise.all(jobs);
  return out.sort((a, b) => a.page - b.page || a.depth - b.depth);
}

async function extractText(doc, onProgress) {
  const pages = [], heads = [];
  for (let i = 0; i < doc.numPages; i++) {
    if (doc !== S.pdf) return null;
    let s = "";
    const hs = [];
    try {
      const page = await doc.getPage(i + 1);
      const tc = await page.getTextContent();
      for (const t of tc.items) {
        if (t.str == null) continue;
        const str = t.str.replace(/\s+/g, " ");
        const m = str.trim().match(HEAD_RE);
        if (m) { if (s && !s.endsWith(" ")) s += " "; hs.push([s.length, m[1].toUpperCase(), +m[2]]); }
        s += s.endsWith(" ") && str.startsWith(" ") ? str.slice(1) : str;
        if (t.hasEOL && !s.endsWith(" ")) s += " ";
      }
      page.cleanup();
    } catch (e) { console.warn("No text for page", i + 1, e); }
    pages.push(s); heads.push(hs);
    if (i % 8 === 7) onProgress((i + 1) / doc.numPages);
  }
  return { v: TEXT_VERSION, pages, heads, outline: await flattenOutline(doc) };
}

async function startTextIndex(doc) {
  const T = S.text = { doc, ready: false, progress: 0 };
  updateStatus();
  try {
    const fp = (doc.fingerprints && doc.fingerprints[0]) || doc.fingerprint || null;
    const key = fp ? "text:" + fp : null;
    let data = key ? await idb.get(key) : null;
    if (!data || data.v !== TEXT_VERSION || data.pages.length !== doc.numPages) {
      data = await extractText(doc, (f) => { T.progress = f; updateStatus(); });
      if (!data) return;
      if (key) idb.set(key, data);
    }
    if (S.text !== T) return;
    Object.assign(T, data);
    T.lower = data.pages.map((t) => t.toLowerCase());
    indexHeadings(T);
    T.ready = true;
  } catch (e) { console.warn("Text index failed", e); }
  updateStatus();
  if (document.activeElement === el.search && el.search.value.trim()) runSearch();
}

// Map heading positions in the text to entries, so a match can say which hex it's in.
function indexHeadings(T) {
  const byKey = new Map(S.rawEntries.map((e) => [e.prefix + e.num, e]));
  T.marks = T.heads.map((hs, i) => hs
    .map(([off, p, n]) => ({ off, e: byKey.get(p + n) }))
    .filter((m) => m.e && (m.e.pageIndex === i || m.e.pageIndex === i - 1)));
}

// Which entry (or, failing that, which bookmarked section) a text position belongs to.
function locateText(p, off) {
  const T = S.text;
  let m = null;
  for (const x of T.marks[p]) if (x.off <= off) m = x;
  if (!m) {
    const sec = (S.sections || []).find((s) => p >= s.start && p <= s.end);
    if (sec) for (let i = p - 1; i >= sec.start && !m; i--) { const ms = T.marks[i]; if (ms.length) m = ms[ms.length - 1]; }
  }
  if (m) return { where: "entry", e: m.e, key: "e:" + m.e.prefix + m.e.num };
  let o = null;
  for (const it of T.outline) { if (it.page <= p) o = it; else break; }
  return o ? { where: "section", title: o.title, key: "o:" + o.page + o.title }
           : { where: "section", title: "Page " + pageName(p), key: "p:" + p };
}

function snippet(p, off, len) {
  const t = S.text.pages[p];
  let a = Math.max(0, off - 55), b = Math.min(t.length, off + len + 75);
  if (a > 0) { const k = t.indexOf(" ", a); if (k >= 0 && k < off) a = k + 1; }
  if (b < t.length) { const k = t.lastIndexOf(" ", b); if (k > off + len) b = k; }
  return (a > 0 ? "…" : "") + esc(t.slice(a, off)) + "<mark>" + esc(t.slice(off, off + len)) + "</mark>" + esc(t.slice(off + len, b)) + (b < t.length ? "…" : "");
}

// Substring search over the page texts, grouped by entry/section in book order.
// wholeNumber: "134" must not match inside "1341".
function bodySearch(q, { exclude = new Set(), wholeNumber = false } = {}) {
  const T = S.text;
  const ql = q.toLowerCase().replace(/\s+/g, " ").trim();
  const groups = new Map();
  let total = 0;
  for (let p = 0; p < T.lower.length && total < 3000; p++) {
    const L = T.lower[p];
    for (let k = L.indexOf(ql); k >= 0 && total < 3000; k = L.indexOf(ql, k + ql.length)) {
      if (wholeNumber && (/\d/.test(L[k - 1] || "") || /\d/.test(L[k + ql.length] || ""))) continue;
      total++;
      const loc = locateText(p, k);
      if (loc.where === "entry" && exclude.has(loc.e.prefix + loc.e.num)) continue;
      let g = groups.get(loc.key);
      if (!g) groups.set(loc.key, g = { ...loc, hits: [] });
      g.hits.push({ page: p, off: k });
    }
  }
  return { groups: [...groups.values()], len: ql.length, ql };
}

const findMeta = (f) => `<div class="entry-meta find-meta">Highlighting “${esc(f.q)}” · ${f.count} match${f.count === 1 ? "" : "es"} here</div>`;

// Boxes (PDF space) for the query on one page. A match that spans several text items is
// marked at the item holding its first word.
async function findText(page, f) {
  let tc; try { tc = await page.getTextContent(); } catch { return []; }
  const ql = f.q.toLowerCase().replace(/\s+/g, " ").trim();
  const out = [];
  const scan = (needle) => {
    for (const t of tc.items) {
      if (!t.str) continue;
      const L = t.str.toLowerCase().replace(/\s/g, " "), n = L.length || 1, h = t.height || Math.abs(t.transform[3]);
      for (let k = L.indexOf(needle); k >= 0; k = L.indexOf(needle, k + needle.length)) {
        if (f.wholeNumber && (/\d/.test(L[k - 1] || "") || /\d/.test(L[k + needle.length] || ""))) continue;
        out.push({ x: t.transform[4] + t.width * k / n, y: t.transform[5], w: Math.max(t.width * needle.length / n, 6), h });
      }
    }
  };
  scan(ql);
  if (!out.length && ql.includes(" ")) scan(ql.split(" ").sort((a, b) => b.length - a.length)[0]);
  return out;
}

// ---------------------------------------------------------------- search
let results = [], active = 0;
const BODY_MAX = 12;
function runSearch() {
  const q = el.search.value.trim();
  results = [];
  if (q && S.grid) {
    const n = parseHex(q);
    let names, bodyQ = null, wholeNumber = false, sepLabel = "Mentioned in the text";
    if (n != null) {
      const digits = q.replace(/^[A-Za-z]\s*/, "");
      names = S.entryList.filter((e) => String(e.num).startsWith(String(+digits)) || e.label.replace(/^[A-Z]/, "").startsWith(digits));
      if (!S.entries.has(n)) names.unshift({ num: n, label: fmtHex(n, S.grid.prefix), name: "Go to hex", region: "", plain: true });
      if (digits.length >= 3) { bodyQ = digits.replace(/^0+(?=\d{3})/, ""); wholeNumber = true; sepLabel = `Text that mentions ${fmtHex(n, S.grid.prefix)}`; }
    } else {
      const ql = q.toLowerCase();
      names = S.entryList
        .map((e) => ({ e, i: e.name.toLowerCase().indexOf(ql), ri: e.region.toLowerCase().indexOf(ql) }))
        .filter((x) => x.i >= 0 || x.ri >= 0)
        .sort((a, b) => (a.i < 0) - (b.i < 0) || (a.i === 0 ? -1 : 0) - (b.i === 0 ? -1 : 0) || a.e.num - b.e.num)
        .map((x) => x.e);
      if (q.length >= 3) bodyQ = q;
    }
    names = names.map((e) => ({ kind: "hex", ...e, e }));
    if (bodyQ == null) results = names.slice(0, 14);
    else {
      results = names.slice(0, 8);
      if (S.text && S.text.ready) {
        // Skip text inside entries already listed by name (or the hex itself).
        const exclude = new Set(results.filter((r) => !r.plain).map((r) => r.prefix + r.num));
        if (n != null && S.entries.has(n)) exclude.add(S.entries.get(n).prefix + n);
        const { groups, len } = bodySearch(bodyQ, { exclude, wholeNumber });
        if (groups.length) {
          const more = groups.length - BODY_MAX;
          results.push({ kind: "sep", label: sepLabel + (more > 0 ? ` · first ${BODY_MAX} of ${groups.length} places` : "") });
          for (const g of groups.slice(0, BODY_MAX)) results.push({ kind: "body", g, len, q: bodyQ, wholeNumber });
        }
      } else if (S.text) {
        results.push({ kind: "sep", label: `Indexing the book's text… ${Math.round((S.text.progress || 0) * 100)}%` });
      }
    }
  }
  active = results.findIndex((r) => r.kind !== "sep");
  renderResults();
}
function renderResults() {
  el.results.hidden = !results.length;
  el.results.innerHTML = results.map((r, i) => {
    const cls = i === active ? "active" : "";
    if (r.kind === "sep") return `<li class="sep">${esc(r.label)}</li>`;
    if (r.kind === "body") {
      const g = r.g, h = g.hits[0];
      const head = g.where === "entry"
        ? `<span class="hx">${esc(fmtHex(g.e.num, g.e.prefix))}</span><span>${esc(g.e.name)}</span>`
        : `<span class="hx pg">p.${esc(pageName(h.page))}</span><span>${esc(g.title)}</span>`;
      return `<li data-i="${i}" class="body ${cls}"><div class="bh">${head}<span class="rg">${g.hits.length > 1 ? g.hits.length + " matches" : ""}</span></div><div class="snip">${snippet(h.page, h.off, r.len)}</div></li>`;
    }
    return `<li data-i="${i}" class="${cls}"><span class="hx">${esc(r.label)}</span><span>${esc(r.name)}</span><span class="rg">${esc(r.region || "")}</span></li>`;
  }).join("");
  const a = el.results.querySelector("li.active");
  if (a) a.scrollIntoView({ block: "nearest" });
}
function moveActive(d) {
  for (let i = active + d; i >= 0 && i < results.length; i += d) if (results[i].kind !== "sep") { active = i; break; }
  renderResults();
}
function pickResult(i) {
  const r = results[i]; if (!r || r.kind === "sep") return;
  el.search.value = ""; results = []; renderResults(); el.search.blur();
  if (r.kind !== "body") return selectHex(r.num, { center: true });
  const g = r.g, h = g.hits[0];
  const find = { q: r.q, page: h.page, count: g.hits.length, wholeNumber: r.wholeNumber };
  const onMap = g.where === "entry" && S.entries.has(g.e.num) && S.entries.get(g.e.num).prefix === g.e.prefix;
  if (onMap) return selectHex(g.e.num, { center: true, find });
  // A match outside this map's hexes: show the page itself.
  const title = g.where === "entry" ? `${fmtHex(g.e.num, g.e.prefix)} ${g.e.name}` : g.title;
  el.head.innerHTML = `<div class="entry-title"><span class="hx">p. ${esc(pageName(h.page))}</span><h2>${esc(title)}</h2></div>${findMeta(find)}`;
  S.doc.entry = null; S.doc.find = find; S.doc.start = h.page;
  renderDoc(true);
}
el.search.addEventListener("input", runSearch);
el.search.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown") { moveActive(1); e.preventDefault(); }
  else if (e.key === "ArrowUp") { moveActive(-1); e.preventDefault(); }
  else if (e.key === "Enter") pickResult(active);
  else if (e.key === "Escape") { el.search.value = ""; results = []; renderResults(); el.search.blur(); }
});
el.results.addEventListener("mousedown", (e) => { const li = e.target.closest("li"); if (li) { e.preventDefault(); if (li.dataset.i != null) pickResult(+li.dataset.i); } });
el.search.addEventListener("blur", () => setTimeout(() => { el.results.hidden = true; }, 100));
el.search.addEventListener("focus", () => { if (results.length) el.results.hidden = false; });

// ---------------------------------------------------------------- calibration
const cal = { a: $("#cal-a"), b: $("#cal-b"), orient: $("#cal-orient"), shift: $("#cal-shift"), prefix: $("#cal-prefix"), save: $("#cal-save") };
function startCalibration() {
  const g = S.grid;
  S.calib = { points: [], prev: g ? { ...g } : null };
  cal.orient.value = g ? g.orientation : "flat";
  cal.shift.value = g && !g.shiftOdd ? "even" : "odd";
  cal.prefix.value = g ? g.prefix || "" : "";
  updateCalibUI();
  $("#cal-preset").hidden = !(S.preset && S.gridCustom);
  $("#calib").hidden = false;
  el.viewport.classList.add("calibrating");
  setStatus("Calibrating: click the center of a hex");
}
function endCalibration(saveIt) {
  if (saveIt && S.grid) { S.grid = { ...S.grid, savedAt: Date.now() }; store.set("grid." + S.mapKey, S.grid); S.gridCustom = true; }
  else S.grid = S.calib && S.calib.prev;
  S.calib = null;
  $("#calib").hidden = true;
  el.viewport.classList.remove("calibrating");
  el.gGrid.replaceChildren(); el.gCalib.replaceChildren();
  buildEntries(); drawKeyed(); updateStatus();
  if (S.sel != null && S.grid) selectHex(S.sel, { center: false });
}
function calibClick(ix, iy) {
  const pts = S.calib.points;
  if (pts.length >= 2) pts.length = 0;
  const ans = prompt(`Hex number at this point (${pts.length ? "second" : "first"} reference)?`);
  const n = ans == null ? null : parseHex(ans);
  if (n == null) return;
  const [c, r] = hexCR(n);
  pts.push({ x: ix, y: iy, c, r, n });
  updateCalibUI();
}
function updateCalibUI() {
  const pts = S.calib.points;
  cal.a.textContent = pts[0] ? fmtHex(pts[0].n) : "—";
  cal.b.textContent = pts[1] ? fmtHex(pts[1].n) : "—";
  el.gCalib.replaceChildren(...pts.map((p) => {
    const c = document.createElementNS(SVGNS, "circle");
    c.setAttribute("cx", p.x); c.setAttribute("cy", p.y); c.setAttribute("r", 6 / S.view.s);
    return c;
  }));
  if (pts.length === 2) {
    const g = Grid.solve(pts, cal.orient.value, cal.shift.value === "odd", cal.prefix.value.trim().toUpperCase());
    if (g) { S.grid = g; setStatus("Check the red grid against the map"); }
    else setStatus("Those two hexes need to differ in both row and column");
    cal.save.disabled = !g;
  } else {
    cal.save.disabled = !(S.grid && pts.length === 0 && S.calib.prev);
    if (S.grid) S.grid = { ...S.grid, orientation: cal.orient.value, shiftOdd: cal.shift.value === "odd", prefix: cal.prefix.value.trim().toUpperCase() };
  }
  drawCalibGrid();
}
// Draw the grid over whatever is visible (capped) so a bad calibration is obvious.
function drawCalibGrid() {
  const g = S.grid;
  el.gGrid.replaceChildren();
  for (const c of el.gCalib.children) c.setAttribute("r", 6 / S.view.s);
  if (!g) return;
  const r = el.viewport.getBoundingClientRect();
  const [x0, y0] = toImage(0, 0), [x1, y1] = toImage(r.width, r.height);
  const c0 = Math.max(0, Math.floor((Math.max(0, x0) - g.ox) / g.dx) - 1), c1 = Math.ceil((Math.min(S.img.w, x1) - g.ox) / g.dx) + 1;
  const r0 = Math.max(0, Math.floor((Math.max(0, y0) - g.oy) / g.dy) - 1), r1 = Math.ceil((Math.min(S.img.h, y1) - g.oy) / g.dy) + 1;
  if ((c1 - c0) * (r1 - r0) > 2500 || c1 < c0 || r1 < r0) return;
  const frag = document.createDocumentFragment();
  for (let c = c0; c <= c1; c++) for (let rr = r0; rr <= r1; rr++) {
    const p = document.createElementNS(SVGNS, "polygon");
    p.setAttribute("points", Grid.points(g, c, rr));
    frag.appendChild(p);
  }
  el.gGrid.appendChild(frag);
}
for (const k of ["orient", "shift"]) cal[k].addEventListener("change", updateCalibUI);
cal.prefix.addEventListener("input", updateCalibUI);
$("#cal-reset").onclick = () => { S.calib.points = []; updateCalibUI(); };
$("#cal-cancel").onclick = () => endCalibration(false);
$("#cal-preset").onclick = () => {
  localStorage.removeItem("hexmap.grid." + S.mapKey);
  S.gridCustom = false;
  S.calib.prev = { ...S.preset.grid };
  endCalibration(false);
};
cal.save.onclick = () => endCalibration(true);
$("#btn-calibrate").onclick = () => { if (!S.calib) startCalibration(); };

// ---------------------------------------------------------------- keyboard
window.addEventListener("keydown", (e) => {
  if (e.target.matches("input, select, textarea") || e.metaKey || e.ctrlKey || e.altKey) return;
  if (!welcome.hidden) return;
  if (e.key === "/") { el.search.focus(); e.preventDefault(); }
  else if (e.key === "+" || e.key === "=") zoomCenter(1.5);
  else if (e.key === "-") zoomCenter(1 / 1.5);
  else if (e.key === "0") fitView();
  else if (e.key === "[") $("#pg-prev").click();
  else if (e.key === "]") $("#pg-next").click();
  else if (e.key === "Escape" && S.calib) endCalibration(false);
});

// Exposed for automated tests.
window.__hexmap = { Tiles, runSearch, bodySearch, S, Grid, fmtHex, selectHex, setPicked, openMap, findHeading, idb, initWelcome, rememberFiles };

initWelcome();
})();
