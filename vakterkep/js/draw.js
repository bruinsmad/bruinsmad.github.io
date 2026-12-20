// Builds one sheet (student page or answer key) as an SVG whose user unit is one millimetre.
/* global d3 */
import { MAPS, projectionFor, tierFor, kmPerMm } from './maps.js';
import { loadTier, loadPeriod, loadOverlays, loadJSON } from './data.js';
import { loadRelief, warpRelief } from './relief.js';

const NS = 'http://www.w3.org/2000/svg';
let uid = 0;

function el(name, attrs, parent, text) {
  const n = document.createElementNS(NS, name);
  if (attrs) for (const k in attrs) if (attrs[k] != null) n.setAttribute(k, attrs[k]);
  if (text != null) n.textContent = text;
  if (parent) parent.appendChild(n);
  return n;
}

export const PAPER = { A4: [210, 297], A3: [297, 420] };
export const FONT = "'Alegreya Sans', 'Trebuchet MS', sans-serif";
export const FONT_WATER = "'Alegreya', Georgia, serif";

export function pageSize(state) {
  const [a, b] = PAPER[state.paper] || PAPER.A4;
  return state.orient === 'portrait' ? [a, b] : [b, a];
}

// ---------- text measuring (mm) ----------
const mctx = document.createElement('canvas').getContext('2d');
export function textWidth(text, size, weight = 400, italic = false) {
  mctx.font = `${italic ? 'italic ' : ''}${weight} 100px ${FONT}`;
  return mctx.measureText(text).width / 100 * size;
}
function wrap(text, maxW, size, weight = 400) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      const t = line ? line + ' ' + word : word;
      if (line && textWidth(t, size, weight) > maxW) { out.push(line); line = word; } else line = t;
    }
    out.push(line);
  }
  return out;
}

// ---------- palettes ----------
const PAL = {
  color: { sea: '#d3e6f0', land: '#fffefa', coast: '#3d6f8e', river: '#3b7cab', lake: '#bfdcec', border: '#7d2440', admin: '#8c8f92',
    grat: '#8fb0c2', ink: '#1b2a33', overlay: '#c8325a', water: '#1f5f8b', hist: '#7d2440' },
  gray: { sea: '#ededed', land: '#ffffff', coast: '#3a3a3a', river: '#7a7a7a', lake: '#dedede', border: '#111111', admin: '#7a7a7a',
    grat: '#b5b5b5', ink: '#111111', overlay: '#000000', water: '#111111', hist: '#111111' },
  bw: { sea: '#ffffff', land: '#ffffff', coast: '#000000', river: '#000000', lake: '#ffffff', border: '#000000', admin: '#000000',
    grat: '#000000', ink: '#000000', overlay: '#000000', water: '#000000', hist: '#000000' }
};

const RIVER_RANKS = { kb: [7, 10, 12], eu: [6, 8, 10], world: [4, 6, 7] };
const RIVER_MAJOR = { kb: 6, eu: 4, world: 2 };
const LAKE_RANKS = { kb: [12, 12, 12], eu: [5, 7, 9], world: [1, 2, 4] };

export const LABEL_MODES = {
  szam: 'Számok (1, 2, 3…)',
  betu: 'Betűk (A, B, C…)',
  ures: 'Üres címkék a nevek beírásához',
  kezdo: 'Kezdőbetűk',
  pont: 'Csak pontok',
  terkep: 'Jelölés nélkül (a tanuló jelöli be)'
};
const NUMBERED = { szam: 1, betu: 1 };

function letterLabel(i) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  return i < 26 ? A[i] : A[Math.floor(i / 26) - 1] + A[i % 26];
}
function seeded(seed) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

// Items that are switched on, in numbering order. item: {key, name, lon, lat, type, on}
export function orderItems(state) {
  let list = state.items.filter(i => i.on);
  if (state.order === 'abc') list = [...list].sort((a, b) => a.name.localeCompare(b.name, 'hu'));
  if (state.order === 'veletlen') {
    const r = seeded(state.seed || 7);
    list = list.map(i => [r(), i]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
  }
  return list;
}

const reliefCache = { key: '', url: '' };

function niceKm(km) {
  const p = Math.pow(10, Math.floor(Math.log10(km)));
  const f = km / p;
  return (f >= 5 ? 5 : f >= 2 ? 2 : 1) * p;
}

// ---------- the sheet ----------
export async function buildSheet(state, { key = false } = {}) {
  const id = 'v' + (++uid);
  const [W, H] = pageSize(state);
  const pal = PAL[state.color] || PAL.bw;
  const bw = state.color === 'bw';
  const M = 9;
  const svg = el('svg', { xmlns: NS, viewBox: `0 0 ${W} ${H}`, width: W + 'mm', height: H + 'mm', 'font-family': FONT, class: 'sheet' });
  svg.dataset.w = W; svg.dataset.h = H;
  el('rect', { x: 0, y: 0, width: W, height: H, fill: '#ffffff' }, svg);
  const defs = el('defs', null, svg);

  const ordered = orderItems(state);
  const numbered = !!NUMBERED[state.labelMode];
  const usableW = W - 2 * M;

  // ----- header -----
  let y = M;
  const title = (state.title || '').trim();
  const fieldsW = 148;
  let fieldsInline = false;
  if (title || key) {
    const t = key ? (title ? title + ' – megoldókulcs' : 'Megoldókulcs') : title;
    el('text', { x: M, y: y + 5.2, 'font-size': 5.6, 'font-weight': 700, fill: pal.ink }, svg, t);
    const tW = textWidth(t, 5.6, 700);
    if (state.showName && !key && tW + fieldsW + 8 < usableW) fieldsInline = true;
    if (!fieldsInline && state.showScore && !key && ordered.length) {
      const s = `Pontszám: ______ / ${ordered.length}`;
      el('text', { x: W - M, y: y + 5.2, 'font-size': 3.7, 'text-anchor': 'end', fill: pal.ink }, svg, s);
    }
    if (!fieldsInline) y += 8.5;
  }
  if (state.showName && !key) {
    const fy = y + 5.2;
    let fx = fieldsInline ? W - M - fieldsW : M;
    for (const [lab, len] of [['Név:', 62], ['Osztály:', 17], ['Dátum:', 30]]) {
      el('text', { x: fx, y: fy, 'font-size': 3.7, fill: pal.ink }, svg, lab);
      const lw = textWidth(lab, 3.7) + 1.2;
      el('line', { x1: fx + lw, y1: fy + 0.6, x2: fx + lw + len, y2: fy + 0.6, stroke: pal.ink, 'stroke-width': 0.18 }, svg);
      fx += lw + len + 4;
    }
    if (!fieldsInline && state.showScore && !title && ordered.length) {
      el('text', { x: W - M, y: fy, 'font-size': 3.7, 'text-anchor': 'end', fill: pal.ink }, svg, `Pontszám: ______ / ${ordered.length}`);
    }
    y += 8.5;
  }
  const task = (state.task || '').trim();
  if (task && !key) {
    for (const line of wrap(task, usableW, 3.9)) {
      el('text', { x: M, y: y + 3.6, 'font-size': 3.9, fill: pal.ink }, svg, line);
      y += 4.9;
    }
    y += 1;
  }
  y += 1;

  // ----- list block geometry -----
  const footerH = 4.2;
  const areaBottom = H - M - footerH;
  const areaH = areaBottom - y;
  const names = ordered.map(i => i.name);
  const bank = [...names].sort((a, b) => a.localeCompare(b, 'hu'));
  const showBank = !key && (state.nameBank || state.labelMode === 'terkep');
  const entries = numbered ? ordered.length : (key || showBank ? ordered.length : 0);
  const colW = W > 300 ? 56 : 48;
  const map = MAPS[state.map] ? state.map : 'hu';
  function layout(pos) {
    if (pos === 'right') {
      const cap = Math.floor((areaH - (showBank && numbered ? 22 : 0)) / 5.2);
      const cols = entries > cap ? 2 : 1;
      const lw = cols * colW;
      return { pos, listBox: { x: W - M - lw, y, w: lw, h: areaH, cols }, frame: { x: M, y, w: usableW - lw - 4, h: areaH } };
    }
    if (pos === 'bottom') {
      const cols = Math.max(1, Math.floor(usableW / colW));
      const rows = Math.ceil(entries / cols);
      let bankH = 0;
      if (showBank && numbered) bankH = wrap('Névtár: ' + bank.join(', '), usableW, 3.5).length * 4.4 + 2;
      const lh = Math.min(areaH * 0.42, rows * 6 + bankH + 2);
      return { pos, listBox: { x: M, y: areaBottom - lh, w: usableW, h: lh, cols, bankH }, frame: { x: M, y, w: usableW, h: areaH - lh - 3 } };
    }
    return { pos: 'none', listBox: null, frame: { x: M, y, w: usableW, h: areaH } };
  }
  let lay;
  if (!ordered.length || (!entries && !showBank) || state.listPos === 'none') lay = layout('none');
  else if (state.listPos === 'auto') {
    // whichever side leaves the map larger
    const a = layout('right'), b = layout('bottom');
    const sc = l => projectionFor(map, l.frame, {}).scale();
    lay = sc(a) >= sc(b) * 0.97 && W > H ? a : (sc(b) > sc(a) ? b : a);
  } else lay = layout(state.listPos);
  const { frame, listBox } = lay;
  const listPos = lay.pos;

  // ----- map -----
  const projection = projectionFor(map, frame, state.view || {});
  const path = d3.geoPath(projection).digits(2);
  const tierKey = tierFor(projection, frame);
  const L = state.layers;
  const period = state.period || 'ma';
  const wantOverlays = Object.keys(state.overlays || {}).filter(k => state.overlays[k]);
  const [tier, hist, overlays, cities, periods] = await Promise.all([
    loadTier(tierKey),
    period !== 'ma' && L.borders ? loadPeriod(period) : null,
    wantOverlays.length ? loadOverlays() : null,
    L.cities && L.cities !== 'nincs' ? loadJSON('cities.json') : null,
    loadJSON('periods.json')
  ]);
  const periodMeta = periods.find(p => p.key === period);
  const g = el('g', { class: 'map' }, svg);
  const landD = path(tier.land) || '';

  // sea
  if (bw && L.seaHatch) {
    const pat = el('pattern', { id: id + 'sea', width: 4, height: 1.1, patternUnits: 'userSpaceOnUse' }, defs);
    el('line', { x1: 0, y1: 0.55, x2: 4, y2: 0.55, stroke: '#000', 'stroke-width': 0.07 }, pat);
    el('rect', { x: frame.x, y: frame.y, width: frame.w, height: frame.h, fill: `url(#${id}sea)` }, g);
  } else {
    el('rect', { x: frame.x, y: frame.y, width: frame.w, height: frame.h, fill: pal.sea }, g);
  }
  if (map === 'world') {
    // outside the globe outline stays white
    const sphere = path({ type: 'Sphere' });
    const cp = el('clipPath', { id: id + 'sph' }, defs); el('path', { d: sphere }, cp);
    g.setAttribute('clip-path', `url(#${id}sph)`);
    el('path', { d: sphere, fill: 'none', stroke: pal.coast, 'stroke-width': 0.3 }, svg);
  }
  el('path', { d: landD, fill: pal.land, 'fill-rule': 'evenodd' }, g);

  // relief
  let reliefNote = '';
  if (L.relief && !bw) {
    const rk = [tierKey, map, JSON.stringify(state.view || {}), frame.x, frame.y, frame.w, frame.h, state.color, L.reliefStrength].join('|');
    try {
      if (reliefCache.key !== rk) {
        const rel = await loadRelief(tierKey);
        // phones get a lighter raster: same look on a sheet, a third fewer pixels to compute
        const ppm = (navigator.deviceMemory && navigator.deviceMemory <= 4) || Math.min(screen.width, screen.height) < 500 ? 5 : 6;
        reliefCache.url = warpRelief(rel, projection, frame, ppm, state.color === 'color' ? 'color' : 'gray', (L.reliefStrength ?? 70) / 100);
        reliefCache.key = rk;
      }
      const cp = el('clipPath', { id: id + 'land' }, defs); el('path', { d: landD, 'clip-rule': 'evenodd' }, cp);
      el('image', { href: reliefCache.url, x: frame.x, y: frame.y, width: frame.w, height: frame.h, preserveAspectRatio: 'none', 'clip-path': `url(#${id}land)` }, g);
    } catch (e) {
      reliefNote = 'fail'; // a device short on memory still gets the map, without relief
    }
  } else if (L.relief && bw) {
    reliefNote = 'bw';
  }

  // graticule
  const kpm = kmPerMm(projection, frame);
  if (L.graticule) {
    let step = MAPS[map].grat;
    if (kpm) for (const s of [30, 20, 10, 5, 2, 1, 0.5]) { if (s * 111 / kpm >= 22) step = s; }
    const gr = d3.geoGraticule().step([step, step]).extent([[-180, -80.001], [180, 80.001]])();
    el('path', { d: path(gr), fill: 'none', stroke: pal.grat, 'stroke-width': bw ? 0.07 : 0.12, 'stroke-dasharray': bw ? '0.5 0.7' : null }, g);
  }

  // named parallels and the prime meridian (for the fifth-grade "nevezetes szélességi körök" sheet)
  if (L.parallels) {
    const T = 23.4364, ring = lat => ({ type: 'LineString', coordinates: d3.range(-180, 180.01, 2).map(l => [l, lat]) });
    const lines = [[0, 0.34, null], [T, 0.26, '1.8 0.8'], [-T, 0.26, '1.8 0.8'], [90 - T, 0.24, '0.5 0.8'], [T - 90, 0.24, '0.5 0.8']];
    for (const [lat, w, dash] of lines) el('path', { d: path(ring(lat)), fill: 'none', stroke: pal.ink, 'stroke-opacity': bw ? 1 : 0.8, 'stroke-width': w, 'stroke-dasharray': dash }, g);
    el('path', { d: path({ type: 'LineString', coordinates: d3.range(-88, 88.01, 2).map(l => [0, l]) }), fill: 'none', stroke: pal.ink, 'stroke-opacity': bw ? 1 : 0.8,
      'stroke-width': 0.26, 'stroke-dasharray': '2.6 0.8 0.5 0.8' }, g);
  }

  // waters
  const dens = { nincs: -1, fo: 0, tobb: 1, mind: 2 }[L.rivers ?? 'tobb'];
  if (dens >= 0) {
    const maxR = RIVER_RANKS[tierKey][dens], maj = RIVER_MAJOR[tierKey];
    el('path', { d: path(tier.rivers(maj, maxR)), fill: 'none', stroke: pal.river, 'stroke-width': bw ? 0.13 : 0.17, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, g);
    el('path', { d: path(tier.rivers(-1, maj)), fill: 'none', stroke: pal.river, 'stroke-width': bw ? 0.24 : 0.32, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, g);
  }

  if (L.lakes) {
    const lk = tier.lakes(LAKE_RANKS[tierKey][Math.max(0, dens)]);
    el('path', { d: path(lk), fill: pal.lake, stroke: bw ? '#000' : pal.river, 'stroke-width': bw ? 0.15 : 0.1, 'fill-rule': 'evenodd' }, g);
  }
  // borders
  if (L.megyek && tier.megyek && period === 'ma') {
    el('path', { d: path(tier.megyek), fill: 'none', stroke: pal.admin, 'stroke-width': 0.2, 'stroke-dasharray': '0.9 0.7' }, g);
  }
  if (L.borders) {
    const geo = period === 'ma' ? tier.borders : hist;
    el('path', { d: path(geo), fill: 'none', stroke: period === 'ma' ? pal.border : pal.hist, 'stroke-width': bw ? 0.32 : 0.3,
      'stroke-dasharray': bw ? '2.4 0.7 0.35 0.7' : null, 'stroke-linejoin': 'round' }, g);
  }
  if (overlays) {
    const OV = {
      kingdom: { w: 0.62, dash: null, color: pal.overlay },
      trianon: { w: 0.45, dash: '2.6 0.9', color: pal.overlay },
      hu1938: { w: 0.4, dash: '0.5 0.9', color: pal.overlay },
      croatia: { w: 0.36, dash: '1.6 0.6 0.4 0.6', color: pal.overlay, thin: true },
      y1848: { w: 0.5, dash: null, color: pal.overlay },
      harom: { w: 0.45, dash: '1.5 0.7', color: bw ? '#000' : '#9a5a00', thin: true }
    };
    for (const k of wantOverlays) {
      if (!overlays[k]) continue;
      const s = OV[k];
      if (!bw && !s.thin) el('path', { d: path(overlays[k]), fill: 'none', stroke: s.color, 'stroke-opacity': 0.16, 'stroke-width': s.w * 3.4, 'stroke-linejoin': 'round' }, g);
      el('path', { d: path(overlays[k]), fill: 'none', stroke: s.color, 'stroke-width': s.w, 'stroke-dasharray': s.dash, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, g);
    }
  }
  // coast: outline of the land
  el('path', { d: landD, fill: 'none', stroke: pal.coast, 'stroke-width': bw ? 0.28 : 0.22, 'stroke-linejoin': 'round' }, g);

  // unlabelled towns
  if (cities) {
    const maxRank = { kb: 6, eu: 4, world: 2 }[tierKey];
    for (const [, lon, lat, cap, rank] of cities) {
      if (L.cities === 'fovaros' ? !cap : !(cap || rank <= maxRank)) continue;
      const p = projection([lon, lat]);
      if (!p || p[0] < frame.x + 1 || p[0] > frame.x + frame.w - 1 || p[1] < frame.y + 1 || p[1] > frame.y + frame.h - 1) continue;
      el('circle', { cx: p[0].toFixed(2), cy: p[1].toFixed(2), r: cap ? 0.75 : 0.55, fill: '#fff', stroke: pal.ink, 'stroke-width': cap ? 0.28 : 0.2 }, g);
    }
  }

  // ----- markers -----
  const scale = { kicsi: 0.82, kozepes: 1, nagy: 1.22 }[state.markerSize] || 1;
  const R = 2.35 * scale, dotR = 0.85 * scale, fs = 3.05 * scale;
  const occupied = [];
  const hit = (r) => occupied.some(o => r.x < o.x + o.w && r.x + r.w > o.x && r.y < o.y + o.h && r.y + r.h > o.y);
  const inFrame = (r, pad = 0.6) => r.x >= frame.x + pad && r.y >= frame.y + pad && r.x + r.w <= frame.x + frame.w - pad && r.y + r.h <= frame.y + frame.h - pad;
  const placed = [], offmap = [];
  for (const it of ordered) {
    const p = projection([it.lon, it.lat]);
    if (!p || p[0] < frame.x + 2 || p[0] > frame.x + frame.w - 2 || p[1] < frame.y + 2 || p[1] > frame.y + frame.h - 2) { offmap.push(it.key); continue; }
    placed.push({ it, x: p[0], y: p[1] });
  }
  placed.forEach((m, i) => { m.label = state.labelMode === 'betu' ? letterLabel(i) : String(i + 1); });
  for (const m of placed) if (m.it.type === 'v') occupied.push({ x: m.x - dotR, y: m.y - dotR, w: 2 * dotR, h: 2 * dotR });

  const mode = state.labelMode;
  const mk = el('g', { class: 'markers' }, svg);
  const DIRS = [[1, -1], [1, 1], [-1, -1], [-1, 1], [1, 0], [-1, 0], [0, -1], [0, 1]];
  const nfs = 3.1 * scale;
  for (const m of placed) {
    const it = m.it, isPoint = it.type === 'v';
    if (mode === 'terkep' && !key) continue; // blank map: the pupil marks the places
    // what stands at the place: a numbered circle, an empty box, an initial, the name itself (key), or nothing
    let kind = 'none', w = 0, h = 0;
    if (numbered) { kind = 'circle'; w = h = 2 * R; }
    else if (key) { kind = 'text'; w = textWidth(it.name, nfs, 500) + 0.6; h = nfs * 1.15; }
    else if (mode === 'ures') { kind = 'box'; w = Math.max(15, Math.min(36, textWidth(it.name, 3.2) + 6)) * scale; h = 5 * scale; }
    else if (mode === 'kezdo') { kind = 'initial'; w = Math.max(13, Math.min(32, textWidth(it.name, 3.2) + 4)) * scale; h = 5 * scale; }
    const nameW = 0; // names on the key are placed afterwards, so numbers sit exactly where the pupil's sheet has them
    const rectFor = (px, py, sd) => kind === 'circle'
      ? { x: sd > 0 ? px - R : px - R - nameW, y: py - R, w: 2 * R + nameW, h: 2 * R }
      : { x: px - w / 2, y: py - h / 2, w, h };
    let cx = m.x, cy = m.y, side = 1, leader = false;
    const manual = state.offsets && state.offsets[it.key];
    if (kind !== 'none') {
      if (manual) {
        cx = m.x + manual[0]; cy = m.y + manual[1];
        side = cx + R + nameW < frame.x + frame.w - 1 ? 1 : -1;
      } else {
        let found = false;
        const tries = isPoint ? [1, 2.1, 3.4, 5] : [0, 1.15, 2.2, 3.4, 4.8];
        search: for (const mult of tries) {
          for (const [dx, dy] of (mult === 0 ? [[0, 0]] : DIRS)) {
            let px, py;
            if (kind === 'circle') {
              const n = Math.hypot(dx, dy) || 1, d = isPoint ? (dotR + 0.6 + R) * mult : 2.1 * R * mult;
              px = m.x + dx / n * d; py = m.y + dy / n * d;
            } else {
              const gx = isPoint ? (dotR + 0.7) * mult : 0, mm = isPoint ? 1 : mult;
              px = m.x + dx * (gx + w / 2 * mm); py = m.y + dy * (gx + h / 2 * (isPoint ? 1 : mm * 1.6));
            }
            for (const sd of (nameW ? (dx < 0 ? [-1, 1] : [1, -1]) : [1])) {
              const r0 = rectFor(px, py, sd);
              const r = { x: r0.x - 0.3, y: r0.y - 0.3, w: r0.w + 0.6, h: r0.h + 0.6 };
              if (!hit(r) && inFrame(r)) { cx = px; cy = py; side = sd; found = true; leader = mult > 1.5; break search; }
            }
          }
        }
        if (!found) {
          cx = m.x + (isPoint ? dotR + 0.6 + w / 2 : 0); cy = m.y - (isPoint ? dotR + 0.6 + h / 2 : 0);
          side = cx + R + nameW < frame.x + frame.w - 1 ? 1 : -1;
        }
      }
      occupied.push(rectFor(cx, cy, side));
    }
    const col = it.type === 'w' ? pal.water : pal.ink;
    const gi = el('g', { class: 'lbl', 'data-key': it.key, 'data-ax': m.x.toFixed(2), 'data-ay': m.y.toFixed(2), 'data-cx': cx.toFixed(2), 'data-cy': cy.toFixed(2) }, mk);
    const far = Math.hypot(cx - m.x, cy - m.y) > (kind === 'circle' ? R : h / 2) + dotR + 1.2;
    if (isPoint) {
      if ((leader || manual) && kind !== 'none' && far) el('line', { x1: m.x, y1: m.y, x2: cx, y2: cy, stroke: pal.ink, 'stroke-width': 0.16 }, gi);
      el('circle', { cx: m.x.toFixed(2), cy: m.y.toFixed(2), r: dotR, fill: pal.ink, stroke: '#fff', 'stroke-width': 0.18 }, gi);
    } else if (kind === 'none') {
      el('circle', { cx: m.x.toFixed(2), cy: m.y.toFixed(2), r: dotR * 1.25, fill: '#fff', stroke: col, 'stroke-width': 0.28 }, gi);
    } else if ((manual || leader) && far) {
      el('line', { x1: m.x, y1: m.y, x2: cx, y2: cy, stroke: col, 'stroke-width': 0.16 }, gi);
      el('circle', { cx: m.x.toFixed(2), cy: m.y.toFixed(2), r: 0.45, fill: col }, gi);
    }
    const handle = el('g', { class: 'handle' }, gi);
    const nameAttrs = { 'font-size': nfs, 'font-weight': 500, fill: col, stroke: '#fff', 'stroke-width': 0.9, 'paint-order': 'stroke', 'stroke-linejoin': 'round',
      'font-style': it.type === 'w' ? 'italic' : null, 'font-family': it.type === 'w' ? FONT_WATER : null };
    if (kind === 'circle') {
      el('circle', { cx: cx.toFixed(2), cy: cy.toFixed(2), r: R, fill: '#fff', stroke: col, 'stroke-width': 0.28 }, handle);
      el('text', { x: cx.toFixed(2), y: (cy + fs * 0.34).toFixed(2), 'font-size': m.label.length > 2 ? fs * 0.72 : m.label.length > 1 ? fs * 0.88 : fs,
        'font-weight': 700, 'text-anchor': 'middle', fill: col, 'font-style': it.type === 'w' ? 'italic' : null }, handle, m.label);
      if (key) { m.cx = cx; m.cy = cy; m.handle = handle; m.nameAttrs = nameAttrs; }
    } else if (kind === 'text') {
      el('text', { ...nameAttrs, x: cx.toFixed(2), y: (cy + nfs * 0.33).toFixed(2), 'text-anchor': 'middle' }, handle, it.name);
    } else if (kind === 'box' || kind === 'initial') {
      el('rect', { x: (cx - w / 2).toFixed(2), y: (cy - h / 2).toFixed(2), width: w.toFixed(2), height: h.toFixed(2), rx: 0.6, fill: '#fff', stroke: col, 'stroke-width': 0.22 }, handle);
      if (kind === 'initial') {
        el('text', { x: (cx - w / 2 + 1).toFixed(2), y: (cy + 1.2 * scale).toFixed(2), 'font-size': 3.5 * scale, 'font-weight': 700, fill: col }, handle, it.name.trim()[0].toLocaleUpperCase('hu'));
        el('line', { x1: cx - w / 2 + 4 * scale, y1: cy + 1.4 * scale, x2: cx + w / 2 - 1, y2: cy + 1.4 * scale, stroke: col, 'stroke-width': 0.14, 'stroke-dasharray': '0.3 0.6' }, handle);
      }
    }
  }

  // answer key: write each name beside its number where there is room; the list carries every name anyway
  if (key && numbered) {
    for (const m of placed) {
      if (!m.handle) continue;
      const nw = textWidth(m.it.name, nfs, 500) + 0.6, nh = nfs * 1.1;
      const opts = [
        { x: m.cx + R + 0.9, y: m.cy, a: 'start', r: { x: m.cx + R + 0.6, y: m.cy - nh / 2, w: nw + 0.5, h: nh } },
        { x: m.cx - R - 0.9, y: m.cy, a: 'end', r: { x: m.cx - R - 0.9 - nw, y: m.cy - nh / 2, w: nw + 0.5, h: nh } },
        { x: m.cx, y: m.cy + R + nh / 2 + 0.3, a: 'middle', r: { x: m.cx - nw / 2, y: m.cy + R + 0.2, w: nw, h: nh } },
        { x: m.cx, y: m.cy - R - nh / 2 - 0.3, a: 'middle', r: { x: m.cx - nw / 2, y: m.cy - R - nh - 0.2, w: nw, h: nh } }
      ];
      const o = opts.find(c => !hit(c.r) && inFrame(c.r, 0.3));
      if (!o) continue;
      occupied.push(o.r);
      el('text', { ...m.nameAttrs, x: o.x.toFixed(2), y: (o.y + nfs * 0.33).toFixed(2), 'text-anchor': o.a }, m.handle, m.it.name);
    }
  }

  // scale bar
  if (L.scalebar && kpm && map !== 'world') {
    const km = niceKm(kpm * Math.min(34, frame.w * 0.2));
    const len = km / kpm;
    const bx = frame.x + 3, by = frame.y + frame.h - 4;
    el('rect', { x: bx - 1.5, y: by - 5.2, width: len + 3 + textWidth(' km', 2.8) + 4, height: 7.6, fill: '#fff', 'fill-opacity': 0.88 }, svg);
    el('path', { d: `M${bx},${by - 1.2}V${by}H${bx + len}V${by - 1.2}M${bx + len / 2},${by - 0.8}V${by}`, fill: 'none', stroke: pal.ink, 'stroke-width': 0.25 }, svg);
    el('text', { x: bx, y: by - 2, 'font-size': 2.8, 'text-anchor': 'middle', fill: pal.ink }, svg, '0');
    el('text', { x: bx + len, y: by - 2, 'font-size': 2.8, 'text-anchor': 'middle', fill: pal.ink }, svg, km.toLocaleString('hu') + ' km');
  }
  // neatline
  if (map !== 'world') el('rect', { x: frame.x, y: frame.y, width: frame.w, height: frame.h, fill: 'none', stroke: pal.ink, 'stroke-width': 0.4 }, svg);
  el('rect', { class: 'pan', x: frame.x, y: frame.y, width: frame.w, height: frame.h, fill: 'none', 'pointer-events': 'all' }, g);

  // ----- list -----
  if (listBox) {
    const lg = el('g', { class: 'list' }, svg);
    let ly = listBox.y, lx = listBox.x, lw = listBox.w;
    const list = placed;
    if (listBox.cols && listPos === 'right') {
      if (showBank && numbered) {
        el('text', { x: lx, y: ly + 3.4, 'font-size': 3.5, 'font-weight': 700, fill: pal.ink }, lg, 'Névtár');
        ly += 5;
        for (const line of wrap(bank.join(', '), lw, 3.3)) { el('text', { x: lx, y: ly + 3, 'font-size': 3.3, fill: pal.ink }, lg, line); ly += 4.1; }
        ly += 2.5;
      }
      const n = list.length, cols = listBox.cols, rows = Math.ceil(n / cols) || 1;
      const rowH = Math.max(3.9, Math.min(6.6, (listBox.y + listBox.h - ly) / rows));
      const cw = lw / cols;
      list.forEach((m, i) => drawEntry(lg, m, lx + Math.floor(i / rows) * cw, ly + (i % rows) * rowH, cw - 3, rowH));
    } else {
      if (showBank && numbered) {
        for (const line of wrap('Névtár: ' + bank.join(', '), lw, 3.5)) { el('text', { x: lx, y: ly + 3.2, 'font-size': 3.5, fill: pal.ink }, lg, line); ly += 4.4; }
        ly += 2;
      }
      const n = list.length, cols = listBox.cols, rows = Math.ceil(n / cols) || 1;
      const rowH = Math.max(3.9, Math.min(6.2, (listBox.y + listBox.h - ly) / rows));
      const cw = lw / cols;
      list.forEach((m, i) => drawEntry(lg, m, lx + Math.floor(i / rows) * cw, ly + (i % rows) * rowH, cw - 4, rowH));
    }
  }
  // long names shrink to stay inside their column
  function fitSize(text, size, avail) {
    const tw = textWidth(text, size);
    return tw > avail ? Math.max(1.9, size * avail / tw) : size;
  }
  function drawEntry(parent, m, x, yTop, w, rowH) {
    const size = Math.min(3.6, rowH * 0.72);
    const base = yTop + rowH * 0.74;
    if (numbered) {
      const lab = m.label + '.';
      el('text', { x: x + 5.2, y: base, 'font-size': size, 'font-weight': 700, 'text-anchor': 'end', fill: pal.ink }, parent, lab);
      if (key) el('text', { x: x + 6.4, y: base, 'font-size': fitSize(m.it.name, size, w - 6.4), fill: pal.ink }, parent, m.it.name);
      else el('line', { x1: x + 6.4, y1: base + 0.5, x2: x + w, y2: base + 0.5, stroke: pal.ink, 'stroke-width': 0.15, 'stroke-dasharray': '0.25 0.65' }, parent);
    } else {
      el('rect', { x: x + 0.6, y: base - size * 0.72, width: size * 0.72, height: size * 0.72, fill: 'none', stroke: pal.ink, 'stroke-width': 0.18 }, parent);
      el('text', { x: x + 0.6 + size * 0.72 + 1.6, y: base, 'font-size': fitSize(m.it.name, size, w - size * 0.72 - 2.2), fill: pal.ink }, parent, m.it.name);
    }
  }

  // ----- footer -----
  const fy = H - M - 0.6;
  const mapName = MAPS[map].name + (period !== 'ma' && L.borders && periodMeta ? ', ' + periodMeta.label : '');
  el('text', { x: M, y: fy, 'font-size': 2.5, fill: '#555' }, svg, mapName);
  const notes = [];
  const approx = (period !== 'ma' && L.borders && periodMeta && periodMeta.approx) || wantOverlays.includes('harom');
  if (approx) notes.push('A történelmi határok közelítő jellegűek.');
  const src = ['Natural Earth', '© OpenStreetMap közreműködői'];
  if (period !== 'ma' && L.borders && periodMeta) src.push(periodMeta.source);
  if (wantOverlays.some(k => ['kingdom', 'croatia', 'y1848'].includes(k))) src.push('HistoGIS');
  if (wantOverlays.some(k => ['trianon', 'hu1938'].includes(k))) src.push('CShapes 2.0');
  if (L.relief && !bw) src.push('SRTM30');
  notes.push('Adatok: ' + [...new Set(src)].join(', '));
  el('text', { x: W - M, y: fy, 'font-size': 2.5, 'text-anchor': 'end', fill: '#555' }, svg, notes.join('  '));

  return { svg, frame, projection, offmap, labels: Object.fromEntries(placed.map(m => [m.it.key, m.label])), placed: placed.length, tier: tierKey, approx: !!approx, reliefNote, periodMeta };
}
