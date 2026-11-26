/* Tile pyramids for very large JPEG maps, built in the browser without ever decoding the
 * whole image at once (a 140-megapixel map needs ~560 MB decoded, more than a tablet allows).
 *
 * Many large JPEGs are baseline-encoded with a restart marker at the start of every row of
 * MCUs (8- or 16-pixel bands). Each run of bands between restart markers can be wrapped in a
 * copy of the file's headers, with the height patched, to make a small standalone JPEG.
 * The browser's own decoder handles those strips one at a time, and each strip is
 * downscaled into the coarser levels of a tile pyramid as it goes.
 */
window.HexTiler = (() => {
"use strict";
const TILE = 512;

// ---------------------------------------------------------------- JPEG structure
// Returns null unless the file is a baseline JPEG whose restart intervals fall on MCU-row
// boundaries (the only layout that can be cut into horizontal strips).
function parseJpeg(bytes) {
  const u = bytes;
  if (u[0] !== 0xff || u[1] !== 0xd8) return null;
  let i = 2, sof = null, dri = 0;
  const keep = [];             // header segments copied into every strip (APP1/APP13 dropped)
  while (i + 4 <= u.length) {
    if (u[i] !== 0xff) return null;
    const m = u[i + 1];
    if (m === 0xff) { i++; continue; }
    const len = (u[i + 2] << 8) | u[i + 3];
    const seg = [i, i + 2 + len];
    if (m === 0xc0 || m === 0xc1) {
      const nc = u[i + 9];
      let hMax = 1, vMax = 1;
      for (let k = 0; k < nc; k++) { const s = u[i + 11 + 3 * k]; hMax = Math.max(hMax, s >> 4); vMax = Math.max(vMax, s & 15); }
      sof = { at: keep.reduce((a, [s, e]) => a + e - s, 2) + 5, h: (u[i + 5] << 8) | u[i + 6], w: (u[i + 7] << 8) | u[i + 8], mcuW: 8 * hMax, mcuH: 8 * vMax };
    } else if ((m >= 0xc2 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc)) {
      return null;               // progressive / lossless / arithmetic: can't be cut
    } else if (m === 0xdd) {
      dri = (u[i + 4] << 8) | u[i + 5];
    }
    if (m === 0xda) {            // start of scan: entropy-coded data follows
      keep.push(seg);
      if (!sof || !dri) return null;
      const scanStart = seg[1];
      const mcusPerRow = Math.ceil(sof.w / sof.mcuW), mcuRows = Math.ceil(sof.h / sof.mcuH);
      if (mcusPerRow % dri !== 0) return null;
      // Entropy-coded segments, split at RSTn markers; ends at EOI.
      const segs = [];
      let s = scanStart, j = scanStart;
      for (; j < u.length - 1; j++) {
        if (u[j] !== 0xff) continue;
        const n = u[j + 1];
        if (n >= 0xd0 && n <= 0xd7) { segs.push([s, j]); s = j + 2; j++; }
        else if (n === 0xd9) { segs.push([s, j]); break; }
      }
      const perRow = mcusPerRow / dri;
      if (segs.length !== mcuRows * perRow) return null;
      return { ...sof, keep, perRow, mcuRows, segs };
    }
    if (m !== 0xe1 && m !== 0xed) keep.push(seg);   // drop EXIF (orientation!) and Photoshop blocks
    i = seg[1];
  }
  return null;
}

// A standalone JPEG holding MCU rows [r0, r1).
function stripBlob(bytes, info, r0, r1) {
  const head = [new Uint8Array([0xff, 0xd8]), ...info.keep.map(([s, e]) => bytes.subarray(s, e))];
  const headLen = head.reduce((a, b) => a + b.length, 0);
  const header = new Uint8Array(headLen);
  let o = 0; for (const h of head) { header.set(h, o); o += h.length; }
  const hPx = Math.min(info.h, r1 * info.mcuH) - r0 * info.mcuH;
  header[info.at] = hPx >> 8; header[info.at + 1] = hPx & 255;
  const parts = [header];
  const a = r0 * info.perRow, b = r1 * info.perRow;
  for (let k = a; k < b; k++) {
    parts.push(bytes.subarray(info.segs[k][0], info.segs[k][1]));
    if (k < b - 1) parts.push(new Uint8Array([0xff, 0xd0 + ((k - a) & 7)]));
  }
  parts.push(new Uint8Array([0xff, 0xd9]));
  return { blob: new Blob(parts, { type: "image/jpeg" }), h: hPx };
}

// ---------------------------------------------------------------- canvases
const makeCanvas = (w, h) => {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas"); c.width = w; c.height = h; return c;
};
const toJpeg = (c) => c.convertToBlob
  ? c.convertToBlob({ type: "image/jpeg", quality: 0.85 })
  : new Promise((res) => c.toBlob(res, "image/jpeg", 0.85));

function levelsFor(w, h) {
  let n = 0;
  while (Math.max(w, h) / 2 ** n > TILE) n++;
  return n + 1;   // level n-1... level 0 is full size; the last level fits one tile
}

// ---------------------------------------------------------------- pyramid build
// put(level, x, y, blob) stores a tile; onProgress(0..1). Returns the pyramid's metadata.
async function build(bytes, info, put, onProgress = () => {}) {
  const { w, h } = info;
  const levels = levelsFor(w, h);
  const dims = Array.from({ length: levels }, (_, k) => [Math.ceil(w / 2 ** k), Math.ceil(h / 2 ** k)]);
  const rowsPerStrip = TILE / info.mcuH;           // strip = one level-0 band of TILE pixels
  const strips = Math.ceil(info.mcuRows / rowsPerStrip);
  // pending[k]: level-k band being assembled from two level-(k-1) bands.
  const pending = Array(levels).fill(null);
  let tiles = 0;

  async function emit(k, band, bandIndex, bandH) {
    const [wk] = dims[k];
    for (let x = 0; x * TILE < wk; x++) {
      const tw = Math.min(TILE, wk - x * TILE);
      const c = makeCanvas(tw, bandH);
      c.getContext("2d").drawImage(band, x * TILE, 0, tw, bandH, 0, 0, tw, bandH);
      await put(k, x, bandIndex, await toJpeg(c));
      tiles++;
    }
    if (k + 1 < levels) await feed(k + 1, band, bandIndex, bandH);
  }
  // Downscale a finished level-(k-1) band into half of a level-k band.
  async function feed(k, src, srcIndex, srcH) {
    const [wk] = dims[k];
    const bi = srcIndex >> 1, half = srcIndex & 1;
    let p = pending[k];
    if (!p || p.index !== bi) {
      if (p) await emit(k, p.canvas, p.index, p.h);
      p = pending[k] = { index: bi, canvas: makeCanvas(wk, TILE), h: 0 };
    }
    const dh = Math.ceil(srcH / 2);
    const ctx = p.canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(src, 0, 0, dims[k - 1][0], srcH, 0, half * (TILE / 2), wk, dh);
    p.h = half * (TILE / 2) + dh;
    if (half === 1) { pending[k] = null; await emit(k, p.canvas, p.index, p.h); }
  }

  for (let sI = 0; sI < strips; sI++) {
    const r0 = sI * rowsPerStrip, r1 = Math.min(info.mcuRows, r0 + rowsPerStrip);
    const { blob, h: sh } = stripBlob(bytes, info, r0, r1);
    const bmp = await createImageBitmap(blob);
    await emit(0, bmp, sI, sh);
    bmp.close && bmp.close();
    onProgress((sI + 1) / strips);
  }
  // Flush half-filled bands (the last band of each level when its band count is odd).
  for (let k = 1; k < levels; k++) {
    const p = pending[k];
    if (p) { pending[k] = null; await emit(k, p.canvas, p.index, p.h); }
  }
  return { v: 1, w, h, tile: TILE, levels, dims, tiles };
}

return { TILE, parseJpeg, build, levelsFor };
})();
