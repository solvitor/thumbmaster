/* ThumbMaster — on-device thumbnail maker. No dependencies, no network after first load. */
'use strict';

const FONT_FAMILY = '"TM Montserrat"';
const FONT_WEIGHTS = [700, 900];
const LINE_HEIGHT = 1.12;
const EDGE_MARGIN = 0.04;   // fraction of canvas width used for left/right position alignment
const SNAP = 0.012;         // snap threshold, fraction of canvas width/height
const fontsReady = () => Promise.all(FONT_WEIGHTS.map((w) => document.fonts.load(`${w} 100px ${FONT_FAMILY}`)));

const EXPORT_SIZES = {
  '16:9': [[1280, 720, 'YouTube 1280×720'], [1920, 1080, '1920×1080'], [3840, 2160, '3840×2160 (4K)']],
  '9:16': [[1080, 1920, '1080×1920'], [720, 1280, '720×1280']],
  '1:1': [[1080, 1080, '1080×1080'], [2048, 2048, '2048×2048']],
  '4:5': [[1080, 1350, '1080×1350']],
};

const PRESETS = [
  // strokeW = visible outline thickness in px at a 720-px short side (scales with canvas, NOT with text size)
  { name: 'Heavy', fill: '#fff200', stroke: '#000000', strokeW: 6, weight: 900, shadow: false },
  { name: 'Bold', fill: '#fff200', stroke: '#000000', strokeW: 5, weight: 700, shadow: false },
  { name: 'White', fill: '#ffffff', stroke: '#000000', strokeW: 5, weight: 700, shadow: false },
  { name: 'Black', fill: '#000000', stroke: '#ffffff', strokeW: 4, weight: 700, shadow: false },
];

const $ = (id) => document.getElementById(id);
const canvas = $('stage');
const ctx = canvas.getContext('2d');

const state = {
  aspect: '16:9',
  bg: null,            // ImageBitmap | HTMLImageElement | HTMLVideoElement
  bgW: 0, bgH: 0,
  video: null, videoURL: null,
  zoom: 1, panX: 0, panY: 0,   // pan as fraction of canvas W / H
  blocks: [],
  sel: -1,
  style: { ...PRESETS[0] },    // default style for new blocks
  guides: [],                  // snap guides shown while dragging: {axis:'x'|'y', v}
  customTheme: { fill: '#ff9500', stroke: '#000000' },  // the one user-editable color theme
  selected: new Set(),         // indices of selected blocks (multi-select); state.sel = primary (edited/resized)
};

/* ---------- persistence (best effort) ---------- */
/* ---------- undo / redo ----------
   Snapshots of the editable scene (text elements, styles, custom theme, aspect, background pan/zoom).
   The background image itself and the selection are not part of history.
   Every edit already ends in saveLocal(), so that is where snapshots are taken: discrete actions
   (tap, drag, align, theme, delete…) commit immediately = one step each; continuous input (typing,
   outline slider, mouse wheel) calls saveLocal('soon') and is grouped until it pauses or loses focus. */
const HISTORY_MAX = 50;
let hist = [], histIdx = -1, histTimer = null;

function snapshot() {
  return JSON.stringify({
    aspect: state.aspect, style: state.style, customTheme: state.customTheme,
    blocks: state.blocks.map(({ bbox, ...b }) => b),
    zoom: state.zoom, panX: state.panX, panY: state.panY,
  });
}
function commitNow() {
  clearTimeout(histTimer); histTimer = null;
  const snap = snapshot();
  if (hist[histIdx] === snap) return;
  hist = hist.slice(0, histIdx + 1);
  hist.push(snap);
  if (hist.length > HISTORY_MAX) hist.shift();
  histIdx = hist.length - 1;
  syncUndoButtons();
}
function commitSoon() {
  clearTimeout(histTimer);
  histTimer = setTimeout(commitNow, 500);
}
function restoreSnapshot(snap) {
  const d = JSON.parse(snap);
  const aspectChanged = d.aspect !== state.aspect;
  Object.assign(state, { aspect: d.aspect, style: d.style, customTheme: d.customTheme, blocks: d.blocks,
    zoom: d.zoom, panX: d.panX, panY: d.panY });
  state.selected = new Set([...state.selected].filter((i) => i < state.blocks.length));
  if (!state.selected.has(state.sel)) state.sel = state.selected.size ? [...state.selected].pop() : -1;
  $('aspect').value = state.aspect;
  const chip = document.querySelector('.theme.custom canvas');
  if (chip) drawThemeChip(chip, state.customTheme.fill, state.customTheme.stroke);
  if (aspectChanged) resizeStage();
  syncPanel();
  draw();
  saveLocal('history');
}
function undo() {
  if (histTimer) commitNow();
  if (histIdx <= 0) return;
  histIdx--;
  restoreSnapshot(hist[histIdx]);
  syncUndoButtons();
}
function redo() {
  if (histTimer) commitNow();
  if (histIdx >= hist.length - 1) return;
  histIdx++;
  restoreSnapshot(hist[histIdx]);
  syncUndoButtons();
}
function syncUndoButtons() {
  const u = $('undoBtn'), r = $('redoBtn');
  if (!u) return;
  u.disabled = histIdx <= 0 && !histTimer;
  r.disabled = histIdx >= hist.length - 1;
}

function saveLocal(mode) {
  if (mode !== 'history' && histIdx >= 0) {
    if (mode === 'soon') commitSoon(); else commitNow();
    syncUndoButtons();
  }
  try {
    localStorage.setItem('tm.v3', JSON.stringify({
      aspect: state.aspect, style: state.style,
      blocks: state.blocks.map(({ bbox, ...b }) => b),
      zoom: state.zoom, panX: state.panX, panY: state.panY, customTheme: state.customTheme,
    }));
  } catch (_) { /* storage unavailable */ }
}
function loadLocal() {
  try {
    const d = JSON.parse(localStorage.getItem('tm.v3') || 'null');
    if (!d) return false;
    if (d.aspect && EXPORT_SIZES[d.aspect]) state.aspect = d.aspect;
    if (d.style) state.style = { ...state.style, ...d.style };
    if (Array.isArray(d.blocks)) state.blocks = d.blocks;
    if (d.customTheme && d.customTheme.fill) state.customTheme = d.customTheme;
    if (typeof d.zoom === 'number') { state.zoom = d.zoom; state.panX = d.panX || 0; state.panY = d.panY || 0; }
    return true;
  } catch (_) { return false; }
}

/* ---------- background persistence (IndexedDB) ----------
   The background survives reloads/updates: photos are stored as the original file;
   for video, the current frame is stored as a still (the video itself is too big to keep). */
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('thumbmaster', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbSet(key, val) {
  try {
    const db = await idb();
    await new Promise((res, rej) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(val, key);
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
    db.close();
  } catch (_) { /* storage unavailable or full */ }
}
async function idbGet(key) {
  try {
    const db = await idb();
    const v = await new Promise((res, rej) => {
      const r = db.transaction('kv').objectStore('kv').get(key);
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
    db.close();
    return v;
  } catch (_) { return null; }
}

let frameSaveTimer = null;
function saveVideoFrameSoon() {
  clearTimeout(frameSaveTimer);
  frameSaveTimer = setTimeout(() => {
    const v = state.video;
    if (!v || !v.videoWidth) return;
    const c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    c.toBlob((blob) => { if (blob && state.video === v) idbSet('bg', blob); }, 'image/jpeg', 0.95);
  }, 700);
}

// With no photo yet, only the "open" prompt is shown; editing controls appear once there is a background.
function syncPhotoState() {
  const has = !!state.bg;
  document.body.classList.toggle('no-photo', !has);
  $('emptyHint').hidden = has;
  $('fileLabel').textContent = has ? 'New photo / video' : 'Open photo / video';
  $('exportBtn').disabled = !has;
}

async function restoreBackground() {
  const blob = await idbGet('bg');
  if (!blob) return;
  try {
    const img = await createImageBitmap(blob);
    if (state.bg) return; // user already opened something
    state.bg = img; state.bgW = img.width; state.bgH = img.height;
    syncPhotoState();
    draw();
  } catch (_) { /* unreadable; ignore */ }
}

function newBlock(text, x, y, size) {
  const s = state.style;
  return { text, x, y, size, align: 'center', fill: s.fill, stroke: s.stroke, strokeW: s.strokeW, weight: s.weight || 700, shadow: s.shadow };
}

/* ---------- geometry ---------- */
function aspectRatio() {
  const [a, b] = state.aspect.split(':').map(Number);
  return a / b;
}

function bgRect(W, H) {
  const base = Math.max(W / state.bgW, H / state.bgH);
  const s = base * state.zoom;
  const dw = state.bgW * s, dh = state.bgH * s;
  const maxX = Math.max(0, (dw - W) / 2 / W);
  const maxY = Math.max(0, (dh - H) / 2 / H);
  state.panX = Math.min(maxX, Math.max(-maxX, state.panX));
  state.panY = Math.min(maxY, Math.max(-maxY, state.panY));
  return { x: (W - dw) / 2 + state.panX * W, y: (H - dh) / 2 + state.panY * H, w: dw, h: dh };
}

/* ---------- rendering (shared by preview and export) ---------- */
function drawBlock(c, b, W, H) {
  const px = b.size * Math.min(W, H);
  c.font = `${b.weight || 700} ${px}px ${FONT_FAMILY}`;
  c.textBaseline = 'middle';
  c.textAlign = b.align;
  const lines = (b.text || ' ').split('\n');
  const widths = lines.map((l) => c.measureText(l).width);
  const lh = px * LINE_HEIGHT;
  const boxW = Math.max(...widths, px * 0.5);
  const boxH = lines.length * lh;
  const cx = b.x * W, cy = b.y * H;
  const left = cx - boxW / 2, top = cy - boxH / 2;
  const lx = b.align === 'left' ? left : b.align === 'right' ? left + boxW : cx;
  // Outline and shadow are fixed relative to the canvas (u = 1 px at a 720-px short side), so they
  // do not get heavier as text gets bigger. Stroke is centered: lineWidth = 2 × visible outline.
  const u = Math.min(W, H) / 720;
  const lw = 2 * b.strokeW * u;

  const shadow = () => {
    // Tight drop shadow: small offset, little blur (no halo).
    c.shadowColor = 'rgba(0,0,0,0.6)';
    c.shadowBlur = 3 * u;
    c.shadowOffsetX = 2 * u;
    c.shadowOffsetY = 3 * u;
  };
  const noShadow = () => { c.shadowColor = 'transparent'; c.shadowBlur = 0; c.shadowOffsetX = 0; c.shadowOffsetY = 0; };

  c.save();
  c.lineJoin = 'round';
  c.miterLimit = 2;
  // Pass 1: outlines for all lines (with shadow), so outlines never cover another line's fill.
  if (lw > 0) {
    if (b.shadow) shadow(); else noShadow();
    c.strokeStyle = b.stroke;
    c.lineWidth = lw;
    lines.forEach((l, i) => c.strokeText(l, lx, top + lh * (i + 0.5)));
  }
  // Pass 2: fills.
  if (b.shadow && lw <= 0) shadow(); else noShadow();
  c.fillStyle = b.fill;
  lines.forEach((l, i) => c.fillText(l, lx, top + lh * (i + 0.5)));
  c.restore();

  const pad = lw / 2;
  return { x: left - pad, y: top - pad, w: boxW + 2 * pad, h: boxH + 2 * pad };
}

function render(c, W, H, ui) {
  c.save();
  c.fillStyle = '#000';
  c.fillRect(0, 0, W, H);
  if (state.bg && state.bgW) {
    const r = bgRect(W, H);
    c.imageSmoothingQuality = 'high';
    c.drawImage(state.bg, r.x, r.y, r.w, r.h);
  }
  if (ui && !state.bg) { c.restore(); return; } // empty state: canvas shows only the "open a photo" prompt
  state.blocks.forEach((b) => {
    const bbox = drawBlock(c, b, W, H);
    if (ui) b.bbox = bbox;
  });
  if (ui && state.guides.length) {
    const d = window.devicePixelRatio || 1;
    c.strokeStyle = '#ff2d95';
    c.lineWidth = 1.5 * d;
    c.beginPath();
    state.guides.forEach((g) => {
      if (g.axis === 'x') { c.moveTo(g.v * W, 0); c.lineTo(g.v * W, H); }
      else { c.moveTo(0, g.v * H); c.lineTo(W, g.v * H); }
    });
    c.stroke();
  }
  if (ui && state.selected.size > 1) {
    const d = window.devicePixelRatio || 1;
    c.setLineDash([6 * d, 4 * d]);
    c.lineWidth = 2 * d;
    c.strokeStyle = '#ffd60a';
    selectedBlocks().forEach((b) => { if (b.bbox) c.strokeRect(b.bbox.x, b.bbox.y, b.bbox.w, b.bbox.h); });
    c.setLineDash([]);
  }
  if (ui && state.selected.size === 1 && state.sel >= 0 && state.blocks[state.sel]) {
    const { x, y, w, h } = state.blocks[state.sel].bbox;
    const d = window.devicePixelRatio || 1;
    c.setLineDash([6 * d, 4 * d]);
    c.lineWidth = 2 * d;
    c.strokeStyle = '#ffd60a';
    c.strokeRect(x, y, w, h);
    c.setLineDash([]);
    c.beginPath();
    c.arc(x + w, y + h, 11 * d, 0, Math.PI * 2);
    c.fillStyle = '#ffd60a';
    c.fill();
    c.lineWidth = 2 * d;
    c.strokeStyle = '#000';
    c.stroke();
  }
  c.restore();
}

let rafPending = false;
function draw() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    render(ctx, canvas.width, canvas.height, true);
  });
}

function resizeStage() {
  const wrap = $('stageWrap');
  const ar = aspectRatio();
  let cssW = wrap.clientWidth;
  let cssH = cssW / ar;
  const maxH = Math.max(240, window.innerHeight * 0.6);
  if (cssH > maxH) { cssH = maxH; cssW = cssH * ar; }
  const d = window.devicePixelRatio || 1;
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  canvas.style.margin = '0 auto';
  canvas.width = Math.round(cssW * d);
  canvas.height = Math.round(cssH * d);
  draw();
}

/* ---------- loading media ---------- */
function clearVideo() {
  if (state.video) {
    state.video.pause();
    state.video.removeAttribute('src');
    state.video.load();
    state.video.remove();
  }
  if (state.videoURL) URL.revokeObjectURL(state.videoURL);
  state.video = null;
  state.videoURL = null;
  $('videoPanel').hidden = true;
}

async function loadImage(file) {
  let img;
  try {
    img = await createImageBitmap(file);
  } catch (_) {
    // Fallback (e.g. HEIC on browsers where createImageBitmap rejects it).
    const url = URL.createObjectURL(file);
    img = new Image();
    img.src = url;
    try { await img.decode(); } catch (e) { URL.revokeObjectURL(url); throw new Error('This browser cannot decode that image.'); }
  }
  clearVideo();
  state.bg = img;
  state.bgW = img.width || img.naturalWidth;
  state.bgH = img.height || img.naturalHeight;
  idbSet('bg', file);
}

let pendingSeek = null;
function seekTo(t) {
  const v = state.video;
  if (!v) return;
  t = Math.max(0, Math.min(v.duration || 0, t));
  if (v.seeking) { pendingSeek = t; return; }
  v.currentTime = t;
}

function fmtTime(t) {
  const m = Math.floor(t / 60);
  const s = (t - m * 60).toFixed(2).padStart(5, '0');
  return `${m}:${s}`;
}

async function loadVideo(file) {
  clearVideo();
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.setAttribute('playsinline', '');
  v.setAttribute('muted', '');
  v.preload = 'auto';
  // Keep it in the DOM (invisible): iOS Safari is more reliable decoding attached videos.
  Object.assign(v.style, { position: 'fixed', left: '0', top: '0', width: '2px', height: '2px', opacity: '0', pointerEvents: 'none' });
  document.body.appendChild(v);
  const url = URL.createObjectURL(file);
  state.videoURL = url;
  state.video = v;
  v.src = url;

  await new Promise((res, rej) => {
    v.addEventListener('loadedmetadata', res, { once: true });
    v.addEventListener('error', () => rej(new Error('This browser cannot play that video (codec?).')), { once: true });
  });
  // iOS often will not render a seeked frame until the video has played once.
  try { await v.play(); v.pause(); } catch (_) { /* autoplay blocked; seeking usually still works */ }

  v.addEventListener('seeked', () => {
    $('timeLabel').textContent = `${fmtTime(v.currentTime)} / ${fmtTime(v.duration)}`;
    draw();
    saveVideoFrameSoon();
    if (pendingSeek !== null) { const t = pendingSeek; pendingSeek = null; v.currentTime = t; }
  });

  state.bg = v;
  state.bgW = v.videoWidth;
  state.bgH = v.videoHeight;
  $('videoPanel').hidden = false;
  $('scrub').value = 0;
  seekTo(Math.min(0.05, v.duration || 0));
}

async function openFile(file) {
  try {
    if (file.type.startsWith('video/') || /\.(mov|mp4|m4v|insv)$/i.test(file.name)) await loadVideo(file);
    else await loadImage(file);
    state.zoom = 1; state.panX = 0; state.panY = 0;
    saveLocal();
    syncPhotoState();
    resizeStage();
    draw();
  } catch (err) {
    alert(err.message || String(err));
  }
}
$('file').addEventListener('change', (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (file) openFile(file);
});
// Sample photo served from the site itself (samples/ in the repo).
$('trySample').addEventListener('click', async () => {
  const btn = $('trySample');
  btn.textContent = 'Loading sample…';
  try {
    const res = await fetch('samples/IMG_2536.JPEG');
    if (!res.ok) throw new Error('Sample not available (offline?)');
    const blob = await res.blob();
    await openFile(new File([blob], 'sample.jpg', { type: 'image/jpeg' }));
  } catch (err) {
    alert(err.message || String(err));
  } finally {
    btn.textContent = 'or try a sample photo';
  }
});

$('scrub').addEventListener('input', (e) => {
  const v = state.video;
  if (v && v.duration) seekTo((e.target.value / 1000) * v.duration);
});
document.querySelectorAll('[data-step]').forEach((btn) => btn.addEventListener('click', () => {
  const v = state.video;
  if (!v) return;
  seekTo(v.currentTime + Number(btn.dataset.step) / 30);
  $('scrub').value = Math.round((v.currentTime / v.duration) * 1000);
}));

/* ---------- alignment helpers ---------- */
// Half-width/height of a block's box, normalized to canvas size (from last preview render).
function halfSize(b, W, H) {
  return b.bbox ? { hw: b.bbox.w / W / 2, hh: b.bbox.h / H / 2 } : { hw: 0, hh: 0 };
}

// Snap a moving block's left/center/right (x) and top/middle/bottom (y) to canvas guides and other blocks.
function snapMove(i, x, y, W, H) {
  const b = state.blocks[i];
  const { hw, hh } = halfSize(b, W, H);
  const tx = [0.5, EDGE_MARGIN, 1 - EDGE_MARGIN];
  const ty = [0.5];
  state.blocks.forEach((o, j) => {
    if (j === i || !o.bbox) return;
    const h = halfSize(o, W, H);
    tx.push(o.x - h.hw, o.x, o.x + h.hw);
    ty.push(o.y - h.hh, o.y, o.y + h.hh);
  });
  const guides = [];
  const best = (offsets, targets, v) => {
    let r = null;
    offsets.forEach((off) => targets.forEach((t) => {
      const d = Math.abs(v + off - t);
      if (d < SNAP && (!r || d < r.d)) r = { d, v: t - off, g: t };
    }));
    return r;
  };
  const sx = best([-hw, 0, hw], tx, x);
  const sy = best([-hh, 0, hh], ty, y);
  if (sx) { x = sx.v; guides.push({ axis: 'x', v: sx.g }); }
  if (sy) { y = sy.v; guides.push({ axis: 'y', v: sy.g }); }
  return { x, y, guides };
}

// Normalized bounding box of all blocks (from last preview render).
function groupBox() {
  const W = canvas.width, H = canvas.height;
  let l = 1, t = 1, r = 0, b = 0;
  selectedBlocks().forEach((o) => {
    if (!o.bbox) return;
    l = Math.min(l, o.bbox.x / W); t = Math.min(t, o.bbox.y / H);
    r = Math.max(r, (o.bbox.x + o.bbox.w) / W); b = Math.max(b, (o.bbox.y + o.bbox.h) / H);
  });
  return { l, t, r, b };
}

// Snap the whole group's edges/center to canvas center and margins.
function snapGroup(g, dx, dy) {
  const guides = [];
  const W = canvas.width, H = canvas.height;
  const my = EDGE_MARGIN * (W / H);
  const pick = (vals, targets) => {
    let r = null;
    vals.forEach((v) => targets.forEach((t) => {
      const d = Math.abs(v - t);
      if (d < SNAP && (!r || d < r.d)) r = { d, delta: t - v, g: t };
    }));
    return r;
  };
  const sx = pick([g.l + dx, (g.l + g.r) / 2 + dx, g.r + dx], [EDGE_MARGIN, 0.5, 1 - EDGE_MARGIN]);
  const sy = pick([g.t + dy, (g.t + g.b) / 2 + dy, g.b + dy], [my, 0.5, 1 - my]);
  if (sx) { dx += sx.delta; guides.push({ axis: 'x', v: sx.g }); }
  if (sy) { dy += sy.delta; guides.push({ axis: 'y', v: sy.g }); }
  return { dx, dy, guides };
}

// Place block(s) against canvas edges/center. Horizontal also sets line alignment to match.
function positionAlign(where) {
  const W = canvas.width, H = canvas.height;
  const targets = selectedBlocks();
  const my = EDGE_MARGIN * (W / H);
  // Horizontal: each element is aligned (left edges / centers / right edges line up).
  // Vertical: with several selected, the group moves as a unit, so spacing between elements is kept.
  if (['top', 'vcenter', 'bottom'].includes(where) && targets.length > 1) {
    const g = groupBox();
    const dy = where === 'top' ? my - g.t
      : where === 'bottom' ? (1 - my) - g.b
      : 0.5 - (g.t + g.b) / 2;
    targets.forEach((b) => { b.y += dy; });
  } else {
    targets.forEach((b) => {
      const { hw, hh } = halfSize(b, W, H);
      if (where === 'left') { b.x = EDGE_MARGIN + hw; b.align = 'left'; }
      if (where === 'hcenter') { b.x = 0.5; b.align = 'center'; }
      if (where === 'right') { b.x = 1 - EDGE_MARGIN - hw; b.align = 'right'; }
      if (where === 'top') b.y = my + hh;
      if (where === 'vcenter') b.y = 0.5;
      if (where === 'bottom') b.y = 1 - my - hh;
    });
  }
  syncPanel();
  draw();
  saveLocal();
}

/* ---------- pointer interaction ---------- */
const pointers = new Map();
let gesture = null;

// A press that moves less than this (CSS px) is a tap, not a drag. Fingers jitter; 8 px was too tight.
const TAP_SLOP = 12;
function isTapMove(p0, p) { return Math.hypot(p.x - p0.x, p.y - p0.y) < TAP_SLOP * (canvas.width / canvas.getBoundingClientRect().width); }

function toCanvas(e) {
  const r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) * (canvas.width / r.width), y: (e.clientY - r.top) * (canvas.height / r.height) };
}
function hitBlock(p) {
  for (let i = state.blocks.length - 1; i >= 0; i--) {
    const bb = state.blocks[i].bbox;
    if (bb && p.x >= bb.x && p.x <= bb.x + bb.w && p.y >= bb.y && p.y <= bb.y + bb.h) return i;
  }
  return -1;
}
function hitHandle(p) {
  const b = state.blocks[state.sel];
  if (!b || !b.bbox) return false;
  const d = window.devicePixelRatio || 1;
  const hx = b.bbox.x + b.bbox.w, hy = b.bbox.y + b.bbox.h;
  return Math.hypot(p.x - hx, p.y - hy) < 24 * d;
}
function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

canvas.addEventListener('pointerdown', (e) => {
  // Any touch on the picture ends text editing (closes the keyboard); a second tap re-opens it on touchend.
  if (document.activeElement === $('textInput')) $('textInput').blur();
  canvas.setPointerCapture(e.pointerId);
  const p = toCanvas(e);
  pointers.set(e.pointerId, p);

  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const onBlock = gesture && (gesture.mode === 'move' || gesture.mode === 'resize');
    gesture = onBlock
      ? { mode: 'pinchText', d0: dist(a, b), size0: state.blocks[state.sel].size }
      : { mode: 'pinchBg', d0: dist(a, b), zoom0: state.zoom };
    return;
  }
  if (pointers.size > 2) return;

  if (hitHandle(p)) {
    const b = state.blocks[state.sel];
    const cx = b.x * canvas.width, cy = b.y * canvas.height;
    // The handle overlaps the end of short text, so a tap here (no drag) is treated as a tap on the text.
    gesture = { mode: 'resize', p0: p, moved: false, wasOnly: state.selected.size === 1, d0: Math.max(1, Math.hypot(p.x - cx, p.y - cy)), size0: b.size };
    return;
  }
  const i = hitBlock(p);
  if (i >= 0 && state.selected.has(i) && state.selected.size > 1) {
    // Dragging any selected element moves all selected elements together.
    state.sel = i;
    syncPanel();
    const idx = [...state.selected];
    gesture = { mode: 'moveAll', p0: p, tap: i, moved: false, idx, start: idx.map((k) => ({ x: state.blocks[k].x, y: state.blocks[k].y })), box: groupBox() };
  } else if (i >= 0) {
    const wasOnly = state.selected.size === 1 && state.selected.has(i);
    select(i);
    const b = state.blocks[i];
    gesture = { mode: 'move', p0: p, tap: i, wasOnly, moved: false, dx: b.x - p.x / canvas.width, dy: b.y - p.y / canvas.height };
  } else {
    select(-1);
    gesture = { mode: 'pan', last: p };
  }
});

canvas.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId) || !gesture) return;
  const p = toCanvas(e);
  pointers.set(e.pointerId, p);
  const W = canvas.width, H = canvas.height;
  const b = state.blocks[state.sel];

  switch (gesture.mode) {
    case 'moveAll': {
      // Ignore tiny movement so a tap stays a tap (see endPointer).
      if (!gesture.moved && isTapMove(gesture.p0, p)) return;
      gesture.moved = true;
      let dx = (p.x - gesture.p0.x) / W, dy = (p.y - gesture.p0.y) / H;
      const g = gesture.box;
      // keep the group on canvas
      dx = Math.min(1 - g.r, Math.max(-g.l, dx));
      dy = Math.min(1 - g.b, Math.max(-g.t, dy));
      const s = snapGroup(g, dx, dy);
      state.guides = s.guides;
      gesture.idx.forEach((k, n) => { state.blocks[k].x = gesture.start[n].x + s.dx; state.blocks[k].y = gesture.start[n].y + s.dy; });
      break;
    }
    case 'move': {
      if (!gesture.moved && isTapMove(gesture.p0, p)) return;
      gesture.moved = true;
      const nx = Math.min(1, Math.max(0, p.x / W + gesture.dx));
      const ny = Math.min(1, Math.max(0, p.y / H + gesture.dy));
      const s = snapMove(state.sel, nx, ny, W, H);
      b.x = s.x; b.y = s.y; state.guides = s.guides;
      break;
    }
    case 'resize': {
      if (!gesture.moved && isTapMove(gesture.p0, p)) return;
      gesture.moved = true;
      const d = Math.hypot(p.x - b.x * W, p.y - b.y * H);
      b.size = Math.min(0.6, Math.max(0.02, gesture.size0 * (d / gesture.d0)));
      break;
    }
    case 'pan':
      state.panX += (p.x - gesture.last.x) / W;
      state.panY += (p.y - gesture.last.y) / H;
      gesture.last = p;
      break;
    case 'pinchText':
    case 'pinchBg': {
      if (pointers.size < 2) return;
      const [a, c] = [...pointers.values()];
      const k = dist(a, c) / gesture.d0;
      if (gesture.mode === 'pinchText' && b) b.size = Math.min(0.6, Math.max(0.02, gesture.size0 * k));
      else state.zoom = Math.min(6, Math.max(1, gesture.zoom0 * k));
      break;
    }
  }
  draw();
});

function endPointer(e) {
  pointers.delete(e.pointerId);
  // Tap (no drag) on an element of a multi-selection: select just that one so its text can be edited.
  if (pointers.size === 0 && gesture && gesture.mode === 'moveAll' && !gesture.moved) select(gesture.tap);
  // Tap (no drag) on the element that was already the only selection (or on its resize dot): edit its text.
  if (pointers.size === 0 && gesture && (gesture.mode === 'move' || gesture.mode === 'resize') && !gesture.moved && gesture.wasOnly) editPending = true;
  if (pointers.size === 0) { gesture = null; state.guides = []; draw(); saveLocal(); }
  else if (gesture && gesture.mode.startsWith('pinch')) gesture = null; // avoid jump when one finger lifts
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

// Desktop: wheel zooms background (or resizes selected text with Shift/Alt).
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const k = Math.exp(-e.deltaY * 0.0015);
  const b = state.blocks[state.sel];
  if (b && (e.shiftKey || e.altKey)) b.size = Math.min(0.6, Math.max(0.02, b.size * k));
  else state.zoom = Math.min(6, Math.max(1, state.zoom * k));
  draw();
  saveLocal('soon');
}, { passive: false });

let editPending = false;
function editSelectedText() {
  if (state.selected.size !== 1) return;
  const ta = $('textInput');
  ta.focus();
  ta.setSelectionRange(0, ta.value.length); // typing replaces; tap inside to place the cursor instead
}
// iOS only opens the keyboard when focus() runs inside the user's touch/click handler, so focus happens in touchend
// (right after pointerup). preventDefault there is essential: otherwise the browser's emulated mousedown for the same
// tap lands on the canvas and immediately takes focus back off the text box. click is the fallback for mouse input.
canvas.addEventListener('touchend', (e) => {
  if (!editPending) return;
  e.preventDefault(); // suppress emulated mousedown/click for this tap
  editPending = false;
  editSelectedText();
}, { passive: false });
canvas.addEventListener('click', () => { if (editPending) { editPending = false; editSelectedText(); } });
// Desktop: Enter edits the selected element, Esc leaves the text box.
document.addEventListener('keydown', (e) => {
  const t = e.target;
  if (e.key === 'Enter' && state.selected.size === 1 && !(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t instanceof HTMLButtonElement)) {
    e.preventDefault(); editSelectedText();
  }
  if (e.key === 'Escape' && t === $('textInput')) t.blur();
});

/* ---------- editing panel ---------- */
function selectedBlocks() {
  return [...state.selected].sort((a, b) => a - b).map((i) => state.blocks[i]).filter(Boolean);
}

// Select only block i (or nothing for -1).
function select(i) {
  state.sel = i;
  state.selected = new Set(i >= 0 ? [i] : []);
  syncPanel();
  draw();
}

// Chip tap: checkbox behavior.
function toggleSelect(i) {
  if (state.selected.has(i)) {
    state.selected.delete(i);
    if (state.sel === i) state.sel = state.selected.size ? [...state.selected].pop() : -1;
  } else {
    state.selected.add(i);
    state.sel = i;
  }
  syncPanel();
  draw();
}

function syncPanel() {
  const n = state.selected.size;
  const b = state.blocks[state.sel];
  const has = !!b && n > 0;
  // Text editing only with exactly one selected; multi-select edits style/align/position.
  const ta = $('textInput');
  ta.disabled = n !== 1;
  ta.value = n === 1 && b ? b.text : '';
  $('textPanel').hidden = n !== 1;
  $('editHint').style.visibility = document.activeElement === ta ? 'hidden' : 'visible';
  $('clearText').hidden = ta.disabled || !ta.value;
  $('delText').disabled = n === 0;
  $('dupText').disabled = n === 0;
  $('delText').textContent = n > 1 ? `Delete (${n})` : 'Delete';
  const src = b || state.style;
  $('fillColor').value = src.fill;
  $('strokeColor').value = src.stroke;
  $('strokeWidth').value = src.strokeW;
  $('strokeVal').textContent = `${src.strokeW} px`;
  syncThemes(src);
  document.querySelectorAll('#alignSeg button').forEach((btn) => {
    btn.classList.toggle('on', has && btn.dataset.align === b.align);
  });
  document.querySelectorAll('#weightSeg button').forEach((btn) => {
    btn.classList.toggle('on', Number(btn.dataset.weight) === (src.weight || 700));
  });
  renderLayers();
}

function renderLayers() {
  const box = $('layers');
  box.innerHTML = '';
  state.blocks.forEach((b, i) => {
    const btn = document.createElement('button');
    btn.className = 'layer' + (state.selected.has(i) ? ' on' : '') + (i === state.sel ? ' primary' : '');
    btn.setAttribute('aria-pressed', state.selected.has(i));
    btn.textContent = (b.text || '').split('\n')[0].trim() || '(empty)';
    btn.addEventListener('click', () => toggleSelect(i));
    box.appendChild(btn);
  });
}

function applyStyle(patch, mode) {
  Object.assign(state.style, patch);
  const targets = selectedBlocks();
  targets.forEach((b) => Object.assign(b, patch));
  syncPanel();
  draw();
  saveLocal(mode);
}

$('textInput').addEventListener('input', (e) => {
  const b = state.blocks[state.sel];
  if (!b || state.selected.size !== 1) return;
  b.text = e.target.value;
  $('clearText').hidden = !b.text;
  renderLayers();
  draw();
  saveLocal('soon');
});
// Leaving the text box with it empty (iOS keyboard Done, or tapping elsewhere) removes that element.
$('textInput').addEventListener('focus', () => { $('editHint').style.visibility = 'hidden'; });
$('textInput').addEventListener('blur', () => {
  $('editHint').style.visibility = 'visible';
  if (histTimer) commitNow(); // typing ends as its own undo step
  const i = state.sel;
  const b = state.blocks[i];
  if (state.selected.size !== 1 || !b || b.text.trim() !== '') return;
  state.blocks.splice(i, 1);
  select(-1);
  saveLocal();
});
$('clearText').addEventListener('pointerdown', (e) => e.preventDefault()); // keep keyboard focus
$('clearText').addEventListener('click', () => {
  const ta = $('textInput');
  ta.value = '';
  ta.dispatchEvent(new Event('input'));
  ta.focus();
});
// Color themes: 3 fixed fill/outline pairs + 1 Custom slot. Custom reveals swatch rows (and the
// system picker via the rainbow swatch); edits there update the Custom theme and the selection.
const THEMES = [
  { id: 'yellow', fill: '#fff200', stroke: '#000000' },
  { id: 'white', fill: '#ffffff', stroke: '#000000' },
  { id: 'black', fill: '#000000', stroke: '#ffffff' },
];
const SWATCHES = ['#fff200', '#ffffff', '#000000', '#ff3b30', '#ff9500', '#34c759', '#00c7ff', '#1e3a8a'];
let customOpen = false;

function themeOf(src) {
  const f = (src.fill || '').toLowerCase(), k = (src.stroke || '').toLowerCase();
  const t = THEMES.find((x) => x.fill === f && x.stroke === k);
  return t ? t.id : 'custom';
}

function drawThemeChip(cv, fill, stroke) {
  const d = window.devicePixelRatio || 1;
  const w = 56, h = 36;
  cv.width = w * d; cv.height = h * d;
  cv.style.width = `${w}px`; cv.style.height = `${h}px`;
  const c = cv.getContext('2d');
  c.scale(d, d);
  c.clearRect(0, 0, w, h);
  c.font = `900 22px ${FONT_FAMILY}`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.lineJoin = 'round';
  c.lineWidth = 4;
  c.strokeStyle = stroke;
  c.strokeText('Aa', w / 2, h / 2 + 1);
  c.fillStyle = fill;
  c.fillText('Aa', w / 2, h / 2 + 1);
}

function buildThemes() {
  const box = $('themes');
  box.innerHTML = '';
  [...THEMES, { id: 'custom', ...state.customTheme }].forEach((t) => {
    const b = document.createElement('button');
    b.className = 'theme' + (t.id === 'custom' ? ' custom' : '');
    b.dataset.theme = t.id;
    b.setAttribute('aria-label', t.id === 'custom' ? 'Custom colors' : `${t.id} theme`);
    const cv = document.createElement('canvas');
    drawThemeChip(cv, t.fill, t.stroke);
    b.appendChild(cv);
    b.addEventListener('click', () => {
      if (t.id === 'custom') {
        customOpen = true;
        applyStyle({ fill: state.customTheme.fill, stroke: state.customTheme.stroke });
      } else {
        customOpen = false;
        applyStyle({ fill: t.fill, stroke: t.stroke });
      }
    });
    box.appendChild(b);
  });
}

function buildSwatches(boxId, prop) {
  const box = $(boxId);
  SWATCHES.forEach((col) => {
    const b = document.createElement('button');
    b.className = 'swatch';
    b.style.background = col;
    b.dataset.color = col;
    b.setAttribute('aria-label', col);
    b.addEventListener('click', () => setCustom(prop, col));
    box.appendChild(b);
  });
}

function setCustom(prop, col) {
  state.customTheme = { ...state.customTheme, [prop]: col };
  customOpen = true;
  const chip = document.querySelector('.theme.custom canvas');
  if (chip) drawThemeChip(chip, state.customTheme.fill, state.customTheme.stroke);
  applyStyle({ [prop]: col });
}

function syncThemes(src) {
  const active = themeOf(src);
  if (active === 'custom' && !customOpen) customOpen = true;
  document.querySelectorAll('#themes .theme').forEach((b) => b.classList.toggle('on', b.dataset.theme === active));
  // Custom color rows only while something is selected and the Custom theme is active.
  $('customRows').hidden = !(state.selected.size > 0 && customOpen && active === 'custom');
  [['fillSwatches', 'fillColor', src.fill], ['strokeSwatches', 'strokeColor', src.stroke]].forEach(([boxId, inputId, val]) => {
    const v = (val || '').toLowerCase();
    let hit = false;
    $(boxId).querySelectorAll('.swatch').forEach((b) => {
      const on = b.dataset.color === v;
      b.classList.toggle('on', on);
      hit = hit || on;
    });
    $(inputId).classList.toggle('on', !hit);
    $(inputId).value = val;
  });
}

buildThemes();
buildSwatches('fillSwatches', 'fill');
buildSwatches('strokeSwatches', 'stroke');
fontsReady().then(buildThemes).then(() => syncPanel());

$('fillColor').addEventListener('input', (e) => setCustom('fill', e.target.value));
$('strokeColor').addEventListener('input', (e) => setCustom('stroke', e.target.value));
// Back to the default look (yellow fill, black 6 px outline, Heavy, no shadow) for the selected element(s).
$('resetStyle').addEventListener('click', () => {
  const d = PRESETS[0];
  customOpen = false;
  applyStyle({ fill: d.fill, stroke: d.stroke, strokeW: d.strokeW, weight: d.weight, shadow: d.shadow });
});
$('strokeWidth').addEventListener('input', (e) => {
  $('strokeVal').textContent = `${e.target.value} px`;
  applyStyle({ strokeW: Number(e.target.value) }, 'soon');
});
$('strokeWidth').addEventListener('change', () => { if (histTimer) commitNow(); });

// L/C/R: align lines AND move the element to the canvas left margin / center / right margin.
document.querySelectorAll('#alignSeg button').forEach((btn) => btn.addEventListener('click', () => {
  positionAlign({ left: 'left', center: 'hcenter', right: 'right' }[btn.dataset.align]);
}));

$('addText').addEventListener('click', () => {
  state.blocks.push(newBlock('Text', 0.5, 0.5, 0.12));
  select(state.blocks.length - 1);
  $('textInput').select();
  saveLocal();
});
// Duplicate: copy the selected element(s), offset slightly down-right, and select the copies.
$('dupText').addEventListener('click', () => {
  const idx = [...state.selected].sort((a, b) => a - b);
  if (!idx.length) return;
  const start = state.blocks.length;
  idx.forEach((i) => {
    const { bbox, ...b } = state.blocks[i];
    state.blocks.push({ ...b, x: Math.min(1, b.x + 0.02), y: Math.min(1, b.y + 0.06) });
  });
  state.selected = new Set(idx.map((_, k) => start + k));
  state.sel = start + idx.length - 1;
  syncPanel();
  draw();
  saveLocal();
});
$('delText').addEventListener('click', () => {
  if (!state.selected.size) return;
  if (state.selected.size > 1 && !confirm(`Delete ${state.selected.size} text elements?`)) return;
  state.blocks = state.blocks.filter((_, i) => !state.selected.has(i));
  select(-1);
  saveLocal();
});

document.querySelectorAll('#weightSeg button').forEach((btn) => btn.addEventListener('click', () => {
  applyStyle({ weight: Number(btn.dataset.weight) });
}));
// Nudge: tap = 1 px at 1280-wide export; hold repeats and speeds up. Respects "Apply to all".
const NUDGE_STEP = 1 / 1280;
function nudge(dx, dy, mult) {
  const W = canvas.width, H = canvas.height;
  const targets = selectedBlocks();
  targets.forEach((b) => {
    b.x = Math.min(1, Math.max(0, b.x + dx * NUDGE_STEP * mult));
    b.y = Math.min(1, Math.max(0, b.y + dy * NUDGE_STEP * mult * (W / H)));
  });
  draw();
}
document.querySelectorAll('[data-nudge]').forEach((btn) => {
  const [dx, dy] = btn.dataset.nudge.split(',').map(Number);
  let timer = null, n = 0;
  const stop = () => { if (timer) { clearTimeout(timer); timer = null; saveLocal(); } };
  const tick = () => {
    n++;
    nudge(dx, dy, n > 20 ? 4 : 1);
    timer = setTimeout(tick, n === 1 ? 400 : 50);
  };
  btn.addEventListener('pointerdown', (e) => { e.preventDefault(); stop(); n = 0; tick(); });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => btn.addEventListener(ev, stop));
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
});

document.querySelectorAll('[data-pos]').forEach((btn) => btn.addEventListener('click', () => positionAlign(btn.dataset.pos)));
$('selectAll').addEventListener('click', () => {
  if (state.selected.size === state.blocks.length) select(-1);
  else {
    state.selected = new Set(state.blocks.map((_, i) => i));
    if (state.sel < 0) state.sel = 0;
    syncPanel();
    draw();
  }
});


/* ---------- aspect / export ---------- */
$('aspect').addEventListener('change', (e) => {
  state.aspect = e.target.value;
  resizeStage();
  saveLocal();
});

let lastExport = null;

// File name from the text elements, keeping letters/digits of any script (Größe, 東京, Αθήνα stay as typed);
// everything else (spaces, punctuation, characters illegal in file names) becomes "-". Max 60 characters.
function exportBaseName() {
  const raw = state.blocks.map((b) => b.text || '').join(' ').normalize('NFC').toLocaleLowerCase();
  const slug = Array.from(raw.replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-+|-+$/g, ''))
    .slice(0, 60).join('').replace(/-+$/, '');
  if (slug) return slug;
  return 'thumb-' + new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
}

async function doExport() {
  await fontsReady();
  // YouTube-ready: fixed size per aspect, JPEG, kept under YouTube's 2 MB thumbnail limit.
  const [W, H] = EXPORT_SIZES[state.aspect][0];
  const type = 'image/jpeg';
  const MAX_BYTES = 2 * 1024 * 1024 - 16 * 1024;
  const out = document.createElement('canvas');
  out.width = W;
  out.height = H;
  const c = out.getContext('2d');
  render(c, W, H, false);
  let q = 0.92, blob = null;
  for (;;) {
    blob = await new Promise((res) => out.toBlob(res, type, q));
    if (!blob) throw new Error('Export failed (canvas too large for this device?).');
    if (blob.size <= MAX_BYTES || q <= 0.5) break;
    q -= 0.07;
  }

  const ext = 'jpg';
  const name = `${exportBaseName()}.${ext}`;
  if (lastExport) URL.revokeObjectURL(lastExport.url);
  const url = URL.createObjectURL(blob);
  lastExport = { blob, url, name, file: new File([blob], name, { type }) };

  $('exportPreview').src = url;
  $('downloadLink').href = url;
  $('downloadLink').download = name;
  $('exportInfo').textContent = `${W}×${H} · ${ext.toUpperCase()} · ${(blob.size / 1024).toFixed(0)} KB`;
  $('shareBtn').hidden = !(navigator.canShare && navigator.canShare({ files: [lastExport.file] }));
  $('exportDialog').showModal();
}

$('exportBtn').addEventListener('click', () => doExport().catch((err) => alert(err.message || String(err))));
$('shareBtn').addEventListener('click', async () => {
  if (!lastExport) return;
  try {
    await navigator.share({ files: [lastExport.file] });
  } catch (err) {
    if (err && err.name !== 'AbortError') alert(err.message || String(err));
  }
});
$('closeExport').addEventListener('click', () => $('exportDialog').close());

/* ---------- init ---------- */
function init() {
  if (!loadLocal() || !state.blocks.length) {
    state.blocks = [
      newBlock('Title', 0.5, 0.18, 0.15),
      newBlock('Subtitle', 0.5, 0.82, 0.12),
    ];
  }
  $('aspect').value = state.aspect;
  syncPhotoState();
  syncPanel();
  resizeStage();
  window.addEventListener('resize', resizeStage);
  fontsReady().then(draw, draw);

  setupUpdates();
  restoreBackground();
  commitNow(); // initial history state
  $('startOver').addEventListener('click', startOver);
  $('undoBtn').addEventListener('click', undo);
  $('redoBtn').addEventListener('click', redo);
  // Desktop: Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z or Ctrl+Y. Inside the text box the browser's own text undo applies.
  document.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.target === $('textInput')) return;
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); redo(); }
  });
}

/* ---------- feedback ---------- */
// Only links (mailto / GitHub): nothing is sent unless the person chooses to write.
$('feedbackBtn').addEventListener('click', () => {
  const v = $('versionLabel').textContent.trim();
  $('feedbackEmail').href = 'mailto:tm@solvitor.com?subject=' + encodeURIComponent(`ThumbMaster feedback (${v})`);
  $('feedbackDialog').showModal();
});
$('closeFeedback').addEventListener('click', () => $('feedbackDialog').close());

/* ---------- start over ---------- */
// Back to a fresh app: no photo, default Title/Subtitle, default styles, 16:9. Not undoable, so it asks first.
function startOver() {
  if (!confirm('Start over? This clears the photo and all text.')) return;
  clearVideo();
  state.bg = null; state.bgW = 0; state.bgH = 0;
  idbSet('bg', null);
  state.style = { ...PRESETS[0] };
  state.customTheme = { fill: '#ff9500', stroke: '#000000' };
  state.blocks = [newBlock('Title', 0.5, 0.18, 0.15), newBlock('Subtitle', 0.5, 0.82, 0.12)];
  state.aspect = '16:9';
  state.zoom = 1; state.panX = 0; state.panY = 0;
  state.selected = new Set(); state.sel = -1;
  $('aspect').value = state.aspect;
  const chip = document.querySelector('.theme.custom canvas');
  if (chip) drawThemeChip(chip, state.customTheme.fill, state.customTheme.stroke);
  hist = []; histIdx = -1;
  saveLocal('history');
  commitNow();
  syncPhotoState();
  resizeStage();
  syncPanel();
  draw();
  window.scrollTo(0, 0);
}

/* ---------- updates ---------- */
// Network-first SW means an online launch already gets new code. This adds a visible version
// and an "Update" button that forces a check + reload (installed PWAs have no reload button).
function setupUpdates() {
  const label = $('versionLabel');
  if (!('serviceWorker' in navigator) || !(location.protocol === 'https:' || location.hostname === 'localhost')) { label.textContent = 'dev'; return; }
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloading) { reloading = true; location.reload(); }
  });
  // Ask the active SW for its version over a MessageChannel. (Plain SW→page messages can sit queued on
  // iOS Safari unless startMessages() is called, which left the label stuck on "…".)
  const showVersion = async () => {
    const reg = await navigator.serviceWorker.ready;
    const w = reg.active;
    if (!w) return;
    const ch = new MessageChannel();
    ch.port1.onmessage = (e) => { if (e.data && e.data.version) label.textContent = e.data.version; };
    w.postMessage('version', [ch.port2]);
  };
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
    showVersion().catch(() => {});
    reg.update().catch(() => {});
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
    // Update: check for a new SW, wait until it is active (it takes over the cache), then reload.
    // Reloading before activation left the old SW in control, so the footer still showed the old version.
    $('updateBtn').addEventListener('click', async () => {
      const btn = $('updateBtn');
      btn.disabled = true;
      btn.textContent = 'Checking…';
      try { await reg.update(); } catch (_) {
        btn.textContent = 'Offline';
        setTimeout(() => { btn.textContent = 'Update'; btn.disabled = false; }, 2000);
        return;
      }
      const w = reg.installing || reg.waiting;
      if (!w) {
        btn.textContent = 'Up to date';
        setTimeout(() => { btn.textContent = 'Update'; btn.disabled = false; }, 2000);
        return;
      }
      btn.textContent = 'Updating…';
      reloading = true;
      await new Promise((res) => {
        if (w.state === 'activated') return res();
        w.addEventListener('statechange', () => { if (w.state === 'activated') res(); });
        setTimeout(res, 10000);
      });
      location.reload();
    });
  }).catch(() => { label.textContent = 'no SW'; });
}

init();

// Test hook (used by automated checks only).
window.__tm = { state, render, draw, doExport };
