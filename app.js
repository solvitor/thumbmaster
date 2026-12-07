/* ThumbMaster — on-device thumbnail maker. No dependencies, no network after first load. */
'use strict';

const FONT_FAMILY = '"TM Montserrat"';
const FONT_WEIGHT = 900;
const LINE_HEIGHT = 1.12;

const EXPORT_SIZES = {
  '16:9': [[1280, 720, 'YouTube 1280×720'], [1920, 1080, '1920×1080'], [3840, 2160, '3840×2160 (4K)']],
  '9:16': [[1080, 1920, '1080×1920'], [720, 1280, '720×1280']],
  '1:1': [[1080, 1080, '1080×1080'], [2048, 2048, '2048×2048']],
  '4:5': [[1080, 1350, '1080×1350']],
};

const PRESETS = [
  { name: 'Yellow', fill: '#ffee00', stroke: '#000000', strokeW: 22, shadow: true },
  { name: 'White', fill: '#ffffff', stroke: '#000000', strokeW: 22, shadow: true },
  { name: 'Black', fill: '#000000', stroke: '#ffffff', strokeW: 14, shadow: false },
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
};

/* ---------- persistence (best effort) ---------- */
function saveLocal() {
  try {
    localStorage.setItem('tm.v1', JSON.stringify({
      aspect: state.aspect, style: state.style,
      blocks: state.blocks.map(({ bbox, ...b }) => b),
    }));
  } catch (_) { /* storage unavailable */ }
}
function loadLocal() {
  try {
    const d = JSON.parse(localStorage.getItem('tm.v1') || 'null');
    if (!d) return false;
    if (d.aspect && EXPORT_SIZES[d.aspect]) state.aspect = d.aspect;
    if (d.style) state.style = { ...state.style, ...d.style };
    if (Array.isArray(d.blocks) && d.blocks.length) state.blocks = d.blocks;
    return true;
  } catch (_) { return false; }
}

function newBlock(text, x, y, size) {
  const s = state.style;
  return { text, x, y, size, align: 'center', fill: s.fill, stroke: s.stroke, strokeW: s.strokeW, shadow: s.shadow };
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
  c.font = `${FONT_WEIGHT} ${px}px ${FONT_FAMILY}`;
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
  const lw = px * (b.strokeW / 100);   // stroke is centered, so visible outline ≈ lw/2

  const shadow = () => {
    c.shadowColor = 'rgba(0,0,0,0.55)';
    c.shadowBlur = px * 0.12;
    c.shadowOffsetX = px * 0.03;
    c.shadowOffsetY = px * 0.05;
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
  state.blocks.forEach((b) => {
    const bbox = drawBlock(c, b, W, H);
    if (ui) b.bbox = bbox;
  });
  if (ui && state.sel >= 0 && state.blocks[state.sel]) {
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
    if (pendingSeek !== null) { const t = pendingSeek; pendingSeek = null; v.currentTime = t; }
  });

  state.bg = v;
  state.bgW = v.videoWidth;
  state.bgH = v.videoHeight;
  $('videoPanel').hidden = false;
  $('scrub').value = 0;
  seekTo(Math.min(0.05, v.duration || 0));
}

$('file').addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    if (file.type.startsWith('video/') || /\.(mov|mp4|m4v|insv)$/i.test(file.name)) await loadVideo(file);
    else await loadImage(file);
    state.zoom = 1; state.panX = 0; state.panY = 0;
    $('emptyHint').hidden = true;
    draw();
  } catch (err) {
    alert(err.message || String(err));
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

/* ---------- pointer interaction ---------- */
const pointers = new Map();
let gesture = null;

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
    gesture = { mode: 'resize', d0: Math.max(1, Math.hypot(p.x - cx, p.y - cy)), size0: b.size };
    return;
  }
  const i = hitBlock(p);
  if (i >= 0) {
    select(i);
    const b = state.blocks[i];
    gesture = { mode: 'move', dx: b.x - p.x / canvas.width, dy: b.y - p.y / canvas.height };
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
    case 'move':
      b.x = Math.min(1, Math.max(0, p.x / W + gesture.dx));
      b.y = Math.min(1, Math.max(0, p.y / H + gesture.dy));
      break;
    case 'resize': {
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
  if (pointers.size === 0) { gesture = null; saveLocal(); }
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
}, { passive: false });

canvas.addEventListener('dblclick', () => { if (state.sel >= 0) $('textInput').focus(); });

/* ---------- editing panel ---------- */
function select(i) {
  state.sel = i;
  syncPanel();
  draw();
}

function syncPanel() {
  const b = state.blocks[state.sel];
  const has = !!b;
  $('textInput').disabled = !has;
  $('delText').disabled = !has;
  $('textInput').value = has ? b.text : '';
  const src = b || state.style;
  $('fillColor').value = src.fill;
  $('strokeColor').value = src.stroke;
  $('strokeWidth').value = src.strokeW;
  $('shadow').checked = !!src.shadow;
  document.querySelectorAll('#alignSeg button').forEach((btn) => {
    btn.classList.toggle('on', has && btn.dataset.align === b.align);
  });
}

function applyStyle(patch) {
  Object.assign(state.style, patch);
  const b = state.blocks[state.sel];
  if (b) Object.assign(b, patch);
  syncPanel();
  draw();
  saveLocal();
}

$('textInput').addEventListener('input', (e) => {
  const b = state.blocks[state.sel];
  if (!b) return;
  b.text = e.target.value;
  draw();
  saveLocal();
});
$('fillColor').addEventListener('input', (e) => applyStyle({ fill: e.target.value }));
$('strokeColor').addEventListener('input', (e) => applyStyle({ stroke: e.target.value }));
$('strokeWidth').addEventListener('input', (e) => applyStyle({ strokeW: Number(e.target.value) }));
$('shadow').addEventListener('change', (e) => applyStyle({ shadow: e.target.checked }));

document.querySelectorAll('#alignSeg button').forEach((btn) => btn.addEventListener('click', () => {
  const b = state.blocks[state.sel];
  if (!b) return;
  b.align = btn.dataset.align;
  syncPanel();
  draw();
  saveLocal();
}));

$('addText').addEventListener('click', () => {
  state.blocks.push(newBlock('Text', 0.5, 0.5, 0.12));
  select(state.blocks.length - 1);
  $('textInput').select();
  saveLocal();
});
$('delText').addEventListener('click', () => {
  if (state.sel < 0) return;
  state.blocks.splice(state.sel, 1);
  select(-1);
  saveLocal();
});

PRESETS.forEach((p) => {
  const btn = document.createElement('button');
  btn.textContent = p.name;
  btn.style.color = p.fill;
  btn.style.webkitTextStroke = `1px ${p.stroke}`;
  btn.addEventListener('click', () => applyStyle({ fill: p.fill, stroke: p.stroke, strokeW: p.strokeW, shadow: p.shadow }));
  $('presets').appendChild(btn);
});

/* ---------- aspect / export ---------- */
function fillExportSizes() {
  const sel = $('exportSize');
  sel.innerHTML = '';
  EXPORT_SIZES[state.aspect].forEach(([w, h, label], i) => {
    const o = document.createElement('option');
    o.value = `${w}x${h}`;
    o.textContent = label;
    if (i === 0) o.selected = true;
    sel.appendChild(o);
  });
}

$('aspect').addEventListener('change', (e) => {
  state.aspect = e.target.value;
  fillExportSizes();
  resizeStage();
  saveLocal();
});

let lastExport = null;

async function doExport() {
  await document.fonts.load(`${FONT_WEIGHT} 100px ${FONT_FAMILY}`);
  const [W, H] = $('exportSize').value.split('x').map(Number);
  const type = $('exportFormat').value;
  const out = document.createElement('canvas');
  out.width = W;
  out.height = H;
  const c = out.getContext('2d');
  render(c, W, H, false);
  const blob = await new Promise((res) => out.toBlob(res, type, 0.92));
  if (!blob) throw new Error('Export failed (canvas too large for this device?).');

  const ext = type === 'image/png' ? 'png' : 'jpg';
  const ts = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const name = `thumb-${ts}.${ext}`;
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
  if (!loadLocal()) {
    state.blocks = [
      newBlock('Title', 0.5, 0.18, 0.15),
      newBlock('Subtitle', 0.5, 0.82, 0.12),
    ];
  }
  $('aspect').value = state.aspect;
  fillExportSizes();
  syncPanel();
  resizeStage();
  window.addEventListener('resize', resizeStage);
  document.fonts.load(`${FONT_WEIGHT} 100px ${FONT_FAMILY}`).then(draw, draw);

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

init();

// Test hook (used by automated checks only).
window.__tm = { state, render, draw, doExport };
