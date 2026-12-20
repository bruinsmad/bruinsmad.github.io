// State, controls and the live preview.
import { MAPS } from './maps.js';
import { buildSheet, LABEL_MODES, pageSize } from './draw.js';
import { loadJSON } from './data.js';
import { svgText, pngBlob, pdfBlob, saveFile, printSheets, inClaude, shareable } from './export.js';

// structuredClone is missing from browsers older than 2022
const clone = o => (typeof structuredClone === 'function' ? structuredClone(o) : JSON.parse(JSON.stringify(o)));

const $ = id => document.getElementById(id);
const STORE = 'vakterkep-v1';
const holder = $('holder'), stage = $('stage');

const OVERLAYS = ['kingdom', 'croatia', 'y1848', 'trianon', 'hu1938', 'harom'];
const DEFAULT = {
  setId: 'f78-hu-viz', map: 'hu', period: 'ma', view: { k: 1, dx: 0, dy: 0 }, overlays: {},
  layers: { borders: true, megyek: false, rivers: 'mind', lakes: true, relief: true, reliefStrength: 70, graticule: false, parallels: false, cities: 'nincs', seaHatch: true, scalebar: false },
  items: [], offsets: {}, labelMode: 'szam', order: 'lista', seed: 7, markerSize: 'kozepes',
  paper: 'A4', orient: 'landscape', color: 'color', title: '', task: '', showName: true, showScore: false,
  listPos: 'auto', nameBank: false, keyPage: true, titleEdited: false, taskEdited: false
};
const TASKS = {
  szam: 'Nevezd meg a térképen számmal jelölt helyeket!',
  betu: 'Nevezd meg a térképen betűvel jelölt helyeket!',
  ures: 'Írd a címkékbe a megfelelő nevet!',
  kezdo: 'Egészítsd ki a neveket a kezdőbetűk alapján!',
  pont: 'Írd a pontok mellé a megfelelő nevet!',
  terkep: 'Jelöld be és nevezd meg a térképen a felsorolt helyeket!'
};

let state, DATA, last = null, preview = 'lap', pending = null, renderId = 0;

// ---------- persistence ----------
function save() {
  try { localStorage.setItem(STORE, JSON.stringify(state)); } catch (e) { /* storage can be missing; the tool works without it */ }
}
function restore(hotData) {
  let s = null;
  if (hotData && hotData.map) s = hotData;
  if (!s) { try { s = JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (e) { s = null; } }
  const out = clone(DEFAULT);
  if (s && typeof s === 'object') {
    for (const k in DEFAULT) if (k in s && typeof s[k] === typeof DEFAULT[k]) out[k] = s[k];
    out.layers = { ...DEFAULT.layers, ...(s.layers || {}) };
    out.view = { ...DEFAULT.view, ...(s.view || {}) };
    if (!Array.isArray(out.items)) out.items = [];
    out.items = out.items.filter(i => i && typeof i.name === 'string' && isFinite(i.lon) && isFinite(i.lat));
  }
  if (!MAPS[out.map]) out.map = 'hu';
  return out;
}

// ---------- small helpers ----------
let toastTimer;
function toast(msg, ms = 5200) {
  const t = $('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}
function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function slug(s) {
  return (s || 'terkep').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 48) || 'terkep';
}
function itemFrom(entry) {
  const [name, key] = Array.isArray(entry) ? entry : [entry, entry];
  const g = DATA.gaz[key];
  return { key, name, lon: g[0], lat: g[1], type: g[2], on: true };
}

// ---------- sets ----------
function groupsOf() {
  const seen = [];
  for (const s of DATA.sets) { const g = s.subj + ', ' + s.grade; if (!seen.includes(g)) seen.push(g); }
  return seen;
}
function fillGroupSelect() {
  const sel = $('sel-group');
  sel.textContent = '';
  sel.add(new Option('Saját összeállítás', ''));
  for (const g of groupsOf()) sel.add(new Option(g, g));
}
function fillSetSelect(group) {
  const sel = $('sel-set');
  sel.textContent = '';
  $('lab-set').hidden = !group;
  if (!group) return;
  for (const s of DATA.sets) if (s.subj + ', ' + s.grade === group) sel.add(new Option(`${s.topic} (${s.items.length})`, s.id));
}
function applySet(id) {
  const set = DATA.sets.find(s => s.id === id);
  if (!set) { state.setId = ''; return; }
  state.setId = id;
  state.items = set.items.map(itemFrom);
  state.map = set.map; state.period = set.period;
  state.overlays = Object.fromEntries(set.overlays.map(k => [k, true]));
  state.view = { k: 1, dx: 0, dy: 0 };
  state.offsets = {};
  if (!state.titleEdited) state.title = set.topic.replace(/ – /g, ': ');
  const waters = state.items.some(i => i.type === 'w');
  if (['hu', 'kb', 'ke'].includes(set.map)) state.layers.rivers = waters ? 'mind' : 'tobb';
  else if (state.layers.rivers === 'mind') state.layers.rivers = 'tobb';
  state.layers.megyek = id === 'alt-megyek' || id === 'alt-szekhelyek' || !!(set.layers && set.layers.megyek);
  state.layers.parallels = !!(set.layers && set.layers.parallels);
  // early-modern Hungarian topics use the historical outlines instead of today's borders
  state.layers.borders = !(set.subj === 'Történelem' && set.period === 'ma' && set.overlays.length);
}

// ---------- controls <-> state ----------
const COLOR_NAMES = { bw: 'fekete-fehér', gray: 'szürkeárnyalatos', color: 'színes' };
// One line under each closed step says what is set there, so nothing has to be opened just to check it.
function summarize() {
  const set = DATA.sets.find(s => s.id === state.setId);
  const on = state.items.filter(i => i.on).length;
  $('sum-set').textContent = (set ? set.topic : 'Saját összeállítás') + ` · ${on} hely`;
  const per = $('sel-period').selectedOptions[0];
  const ov = OVERLAYS.filter(k => state.overlays[k]).length;
  $('sum-map').textContent = [MAPS[state.map].name, state.period === 'ma' ? 'mai határok' : per ? per.textContent.split(' – ')[0] : '',
    state.layers.relief && state.color !== 'bw' ? 'domborzattal' : '', ov ? `${ov} történelmi határ` : ''].filter(Boolean).join(' · ');
  $('sum-task').textContent = [LABEL_MODES[state.labelMode], state.nameBank ? 'névtárral' : ''].filter(Boolean).join(' · ');
  $('sum-sheet').textContent = `${COLOR_NAMES[state.color]} · ${state.paper} ${state.orient === 'portrait' ? 'álló' : 'fekvő'}` + (state.keyPage ? ' · megoldókulccsal' : '');
  const L = state.layers;
  const extra = [L.megyek && state.period === 'ma', L.graticule, L.parallels, L.cities !== 'nincs', L.scalebar].filter(Boolean).length;
  $('cnt-layers').textContent = extra ? `${extra} bekapcsolva` : '';
  $('cnt-hist').textContent = ov ? `${ov} bekapcsolva` : '';
}
function syncControls() {
  const set = DATA.sets.find(s => s.id === state.setId);
  const group = set ? set.subj + ', ' + set.grade : '';
  $('sel-group').value = group;
  fillSetSelect(group);
  if (set) $('sel-set').value = set.id;
  const note = $('set-note');
  note.hidden = !(set && set.note);
  note.textContent = set && set.note ? set.note : '';
  $('sel-label').value = state.labelMode;
  $('sel-order').value = state.order;
  $('btn-shuffle').hidden = state.order !== 'veletlen';
  $('btn-offsets').hidden = !Object.keys(state.offsets).length;
  $('sel-map').value = state.map;
  $('sel-period').value = state.period;
  for (const k of OVERLAYS) $('ov-' + k).checked = !!state.overlays[k];
  const L = state.layers;
  $('l-borders').checked = L.borders; $('l-megyek').checked = L.megyek; $('sel-rivers').value = L.rivers;
  $('l-lakes').checked = L.lakes; $('l-relief').checked = L.relief; $('l-relief-strength').value = L.reliefStrength;
  $('l-graticule').checked = L.graticule; $('l-parallels').checked = !!L.parallels; $('sel-cities').value = L.cities; $('l-seahatch').checked = L.seaHatch; $('l-scalebar').checked = L.scalebar;
  document.querySelectorAll('input[name="color"]').forEach(r => { r.checked = r.value === state.color; });
  $('sel-paper').value = state.paper; $('sel-orient').value = state.orient;
  $('in-title').value = state.title;
  $('in-task').value = state.taskEdited ? state.task : TASKS[state.labelMode];
  $('sel-listpos').value = state.listPos; $('sel-size').value = state.markerSize;
  $('c-name').checked = state.showName; $('c-score').checked = state.showScore; $('c-bank').checked = state.nameBank; $('c-keypage').checked = state.keyPage;
  $('relief-hint').hidden = !(state.color === 'bw' && L.relief);
  $('l-relief-strength').disabled = !L.relief || state.color === 'bw';
  $('l-megyek').disabled = state.period !== 'ma';
  // a folded group opens by itself when something inside it is switched on, so an active option is never hidden
  if (OVERLAYS.some(k => state.overlays[k])) $('more-hist').open = true;
  if (L.parallels || L.graticule || L.scalebar || L.cities !== 'nincs') $('more-layers').open = true;
  summarize();
}

function renderItems() {
  const ul = $('items');
  ul.textContent = '';
  const off = new Set(last ? last.offmap : []);
  const labels = last ? last.labels : {};
  if (!state.items.length) {
    const s = document.createElement('span'); s.className = 'empty';
    s.textContent = 'Még nincs hely a lapon. Válassz témakört, vagy adj hozzá helyeket egyenként.';
    ul.appendChild(s);
  }
  for (const it of state.items) {
    const li = document.createElement('li');
    if (off.has(it.key) && it.on) li.className = 'offmap';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = it.on; cb.id = 'it-' + state.items.indexOf(it);
    cb.setAttribute('aria-label', it.name);
    cb.addEventListener('change', () => { it.on = cb.checked; update(); });
    const n = document.createElement('span'); n.className = 'n';
    n.textContent = it.on && labels[it.key] && (state.labelMode === 'szam' || state.labelMode === 'betu') ? labels[it.key] : '';
    const nm = document.createElement('span'); nm.className = 'nm';
    if (it.key.startsWith('sajat:')) {
      const inp = document.createElement('input'); inp.value = it.name; inp.setAttribute('aria-label', 'A hely neve');
      inp.addEventListener('change', () => { it.name = inp.value.trim() || 'Saját hely'; update(); });
      nm.appendChild(inp);
    } else nm.textContent = it.name;
    li.append(cb, n, nm);
    if (off.has(it.key) && it.on) { const o = document.createElement('span'); o.className = 'off'; o.textContent = 'kívül esik'; li.appendChild(o); }
    else if (it.type !== 'v') { const t = document.createElement('span'); t.className = 't ' + it.type; t.textContent = it.type === 'w' ? 'víz' : 'terület'; li.appendChild(t); }
    const x = document.createElement('button'); x.type = 'button'; x.textContent = '×'; x.title = 'Eltávolítás'; x.setAttribute('aria-label', it.name + ' eltávolítása');
    x.addEventListener('click', () => { state.items = state.items.filter(i => i !== it); delete state.offsets[it.key]; update(); });
    li.appendChild(x);
    ul.appendChild(li);
  }
  const on = state.items.filter(i => i.on).length;
  $('items-count').textContent = state.items.length ? `${on} kiválasztva a ${state.items.length} helyből` : '';
}

// ---------- preview ----------
const portraitPhone = window.matchMedia('(max-width: 860px) and (orientation: portrait)');
function fitHolder() {
  const [W, H] = pageSize(state);
  const aw = stage.clientWidth - 2 * parseFloat(getComputedStyle(stage).paddingLeft);
  // upright phone: as wide as the screen allows, at most half the screen tall; elsewhere: fit the free area
  const ah = portraitPhone.matches && !document.body.classList.contains('full')
    ? Math.max(170, window.innerHeight * 0.4)
    : stage.clientHeight - 2 * parseFloat(getComputedStyle(stage).paddingTop);
  if (aw <= 0 || ah <= 0) return;
  const k = Math.min(aw / W, ah / H);
  holder.style.width = Math.floor(W * k) + 'px';
  holder.style.height = Math.floor(H * k) + 'px';
  deskHeight();
}
// upright phone: the preview stays on top while the settings scroll, so headings must stop below it
function deskHeight() {
  document.documentElement.style.setProperty('--deskh', (portraitPhone.matches && !document.body.classList.contains('full') ? stage.parentElement.offsetHeight : 0) + 'px');
}

let changes = 0;   // counts update() calls, so a drawing that finishes while a newer change is waiting does not clear the busy mark
async function render() {
  const my = ++renderId, seen = changes;
  holder.classList.add('busy');
  try {
    const res = await buildSheet(state, { key: preview === 'kulcs' });
    if (my !== renderId) return;
    last = res;
    holder.replaceChildren(res.svg);
    fitHolder();
    bindSheet(res);
    const parts = [];
    const total = state.items.filter(i => i.on).length;
    if (total) parts.push(`${res.placed} hely a térképen`);
    if (res.offmap.length) parts.push(`${res.offmap.length} kívül esik a kivágaton`);
    $('status').textContent = parts.join(', ');
    $('approx-note').hidden = !res.approx;
    $('approx-note').textContent = !res.approx ? '' : res.periodMeta && res.periodMeta.source === 'AWMC' && state.period !== 'ma'
      ? 'Az ókori határok az Ancient World Mapping Center (Barrington Atlas) adataiból valók. Ókori határt csak közelítően lehet megrajzolni; a lap alján ez a megjegyzés is megjelenik.'
      : res.periodMeta && res.periodMeta.approx && state.period !== 'ma'
        ? 'Az 1886 előtti határok közösségi adatból származnak, ezért csak közelítőek; a Kárpát-medencében 1000-től mért körvonalak váltják őket. A lap alján ez a megjegyzés is megjelenik.'
        : 'A három részre szakadt ország határa a végvárak láncolata mentén, kézzel rajzolt közelítés. A lap alján ez a megjegyzés is megjelenik.';
    renderItems();
    summarize();
    $('l-megyek').disabled = state.period !== 'ma' || res.tier !== 'kb';
  } catch (e) {
    if (my === renderId) toast('A térkép most nem rajzolható ki: ' + (e && e.message ? e.message : 'ismeretlen hiba') + ' Töltsd újra az oldalt.', 0);
  } finally {
    if (my === renderId && seen === changes) holder.classList.remove('busy');
  }
}
const schedule = debounce(render, 50);
function update() {
  changes++;
  if (!state.taskEdited) state.task = TASKS[state.labelMode];
  holder.classList.add('busy');
  syncControls(); save(); schedule();
}

// ---------- pan, zoom, label dragging ----------
function zoomAt(s, k2) {
  if (!last) return;
  const f = last.frame, v = state.view, k = v.k || 1;
  k2 = clamp(k2, 0.5, 80);
  const cx = f.x + f.w / 2, cy = f.y + f.h / 2;
  v.dx = (s[0] - cx - (s[0] - cx - v.dx * f.w) * k2 / k) / f.w;
  v.dy = (s[1] - cy - (s[1] - cy - v.dy * f.h) * k2 / k) / f.h;
  v.k = k2;
  save();
}
function bindSheet(res) {
  const svg = res.svg, f = res.frame;
  const mm = ev => { const p = svg.createSVGPoint(); p.x = ev.clientX; p.y = ev.clientY; const q = p.matrixTransform(svg.getScreenCTM().inverse()); return [q.x, q.y]; };
  const layers = [svg.querySelector('g.map'), svg.querySelector('g.markers')];
  const pointers = new Map();
  let drag = null;

  svg.addEventListener('pointerdown', ev => {
    let handle = null;
    if (drag && drag.kind === 'label' && ev.pointerType === 'touch' && ev.pointerId !== drag.pid) {
      // a second finger means pinch, not a label drag
      drag.handle.removeAttribute('transform');
      pointers.set(drag.pid, drag.start);
      drag = null;
    } else if (!drag) {
      handle = ev.target.closest('.handle');
      const roomy = document.body.classList.contains('full') || svg.getBoundingClientRect().width >= 600;
      if (!handle && !pending && roomy && ev.pointerType === 'touch' && pointers.size === 0) {
        // a fingertip is wider than a label: take the nearest one within reach
        // (only on a roomy preview: on a small one every touch would be near some label and the map could not be moved)
        const p = mm(ev), reach = 20 / (svg.getBoundingClientRect().width / +svg.dataset.w);
        let best = reach;
        for (const l of svg.querySelectorAll('.lbl')) {
          const d = Math.hypot(+l.dataset.cx - p[0], +l.dataset.cy - p[1]);
          const h = l.querySelector('.handle');
          if (d < best && h && h.firstChild) { best = d; handle = h; }
        }
      }
    }
    if (handle && !pending) {
      const lbl = handle.closest('.lbl');
      drag = { kind: 'label', handle, lbl, start: mm(ev), pid: ev.pointerId };
      svg.setPointerCapture(ev.pointerId); ev.preventDefault();
      return;
    }
    if (!pointers.size && !ev.target.closest('.pan') && !ev.target.closest('.map')) return;
    const p = mm(ev);
    if (pending) {
      const ll = res.projection.invert(p);
      if (ll && isFinite(ll[0])) {
        const key = 'sajat:' + Date.now().toString(36);
        state.items.push({ key, name: pending.name, lon: +ll[0].toFixed(4), lat: +ll[1].toFixed(4), type: 'v', on: true });
        pending = null; holder.classList.remove('adding'); $('toast').hidden = true;
        update();
      }
      return;
    }
    pointers.set(ev.pointerId, p);
    svg.setPointerCapture(ev.pointerId);
    if (pointers.size === 1) drag = { kind: 'pan', start: p, d: [0, 0] };
    else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      drag = { kind: 'pinch', d0: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], s: 1 };
    }
    ev.preventDefault();
  });
  svg.addEventListener('pointermove', ev => {
    if (!drag) return;
    const p = mm(ev);
    if (drag.kind === 'label') {
      if (ev.pointerId !== drag.pid) return;
      drag.d = [p[0] - drag.start[0], p[1] - drag.start[1]];
      drag.handle.setAttribute('transform', `translate(${drag.d[0].toFixed(2)},${drag.d[1].toFixed(2)})`);
    } else if (drag.kind === 'pan' && pointers.has(ev.pointerId)) {
      drag.d = [p[0] - drag.start[0], p[1] - drag.start[1]];
      for (const g of layers) if (g) g.setAttribute('transform', `translate(${drag.d[0].toFixed(2)},${drag.d[1].toFixed(2)})`);
    } else if (drag.kind === 'pinch' && pointers.has(ev.pointerId)) {
      pointers.set(ev.pointerId, p);
      const [a, b] = [...pointers.values()];
      drag.s = (Math.hypot(a[0] - b[0], a[1] - b[1]) || 1) / drag.d0;
      const [mx, my] = drag.mid;
      for (const g of layers) if (g) g.setAttribute('transform', `translate(${mx},${my}) scale(${drag.s.toFixed(3)}) translate(${-mx},${-my})`);
    }
  });
  const end = ev => {
    if (!drag) return;
    if (drag.kind === 'label') {
      if (ev.pointerId !== drag.pid) return;
      if (drag.d && Math.hypot(drag.d[0], drag.d[1]) > 0.4) {
        const l = drag.lbl.dataset;
        state.offsets[l.key] = [+(+l.cx + drag.d[0] - +l.ax).toFixed(2), +(+l.cy + drag.d[1] - +l.ay).toFixed(2)];
        update();
      }
      drag = null; return;
    }
    pointers.delete(ev.pointerId);
    if (drag.kind === 'pan') {
      if (Math.hypot(drag.d[0], drag.d[1]) > 0.3) { state.view.dx += drag.d[0] / f.w; state.view.dy += drag.d[1] / f.h; save(); render(); }
      drag = null;
    } else if (drag.kind === 'pinch') {
      zoomAt(drag.mid, (state.view.k || 1) * drag.s);
      drag = null; pointers.clear(); render();
    }
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
  svg.addEventListener('wheel', ev => {
    if (!ev.target.closest('.map')) return;
    ev.preventDefault();
    zoomAt(mm(ev), (state.view.k || 1) * Math.pow(1.0018, -ev.deltaY));
    schedule();
  }, { passive: false });
}

// ---------- exports ----------
async function sheets(both) {
  const out = [(await buildSheet(state, { key: false })).svg];
  if (both && state.items.some(i => i.on)) out.push((await buildSheet(state, { key: true })).svg);
  return out;
}
async function busy(btn, label, fn) {
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = label;
  try { const msg = await fn(); if (msg && msg.manual) showDone(msg); else if (msg) toast(msg); }
  catch (e) { toast('Nem sikerült: ' + (e && e.message ? e.message : 'ismeretlen hiba')); }
  finally { btn.disabled = false; btn.textContent = old; }
}
// Phones: the finished file waits behind buttons the person taps (see saveFile).
let doneUrl = null;
function showDone({ url, filename, blob }) {
  if (doneUrl) URL.revokeObjectURL(doneUrl);
  doneUrl = url;
  $('toast').hidden = true;
  $('done-text').textContent = `Elkészült: ${filename}`;
  const a = $('done-save'); a.href = url; a.download = filename;
  const file = shareable(filename, blob), sh = $('done-share');
  sh.hidden = !file;
  sh.onclick = file ? () => { navigator.share({ files: [file], title: filename }).catch(() => {}); } : null;
  $('done').hidden = false;
}
const baseName = () => 'vakterkep-' + slug(state.title || MAPS[state.map].name);

// ---------- wiring ----------
function wire() {
  const on = (id, ev, fn) => $(id).addEventListener(ev, fn);
  on('sel-group', 'change', e => {
    fillSetSelect(e.target.value);
    if (e.target.value) applySet($('sel-set').value); else state.setId = '';
    update();
  });
  on('sel-set', 'change', e => { applySet(e.target.value); update(); });
  on('sel-label', 'change', e => { state.labelMode = e.target.value; state.offsets = {}; update(); });
  on('sel-order', 'change', e => { state.order = e.target.value; update(); });
  on('btn-shuffle', 'click', () => { state.seed = Math.floor(Math.random() * 1e9) + 1; update(); });
  on('btn-offsets', 'click', () => { state.offsets = {}; update(); });
  on('items-all', 'click', () => { state.items.forEach(i => { i.on = true; }); update(); });
  on('items-none', 'click', () => { state.items.forEach(i => { i.on = false; }); update(); });
  const add = () => {
    const name = $('add-name').value.trim();
    if (!name) { $('add-name').focus(); return; }
    const existing = state.items.find(i => i.name.toLocaleLowerCase('hu') === name.toLocaleLowerCase('hu'));
    if (existing) { existing.on = true; $('add-name').value = ''; update(); return; }
    const gk = Object.keys(DATA.gaz).find(k => k.toLocaleLowerCase('hu') === name.toLocaleLowerCase('hu'));
    const city = !gk && DATA.cities.find(c => c[0].toLocaleLowerCase('hu') === name.toLocaleLowerCase('hu'));
    if (gk) state.items.push(itemFrom(gk));
    else if (city) state.items.push({ key: 'varos:' + city[0], name: city[0], lon: city[1], lat: city[2], type: 'v', on: true });
    else {
      pending = { name };
      holder.classList.add('adding');
      toast(`Kattints a térképen arra a pontra, ahol „${name}” van.`, 0);
      $('add-name').value = '';
      return;
    }
    $('add-name').value = '';
    update();
  };
  on('add-btn', 'click', add);
  on('add-name', 'keydown', e => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && pending) { pending = null; holder.classList.remove('adding'); $('toast').hidden = true; } });

  on('sel-map', 'change', e => { state.map = e.target.value; state.view = { k: 1, dx: 0, dy: 0 }; state.offsets = {}; update(); });
  on('sel-period', 'change', e => { state.period = e.target.value; update(); });
  for (const k of OVERLAYS) on('ov-' + k, 'change', e => { state.overlays[k] = e.target.checked; update(); });
  const L = (id, key, prop = 'checked') => on(id, 'change', e => { state.layers[key] = prop === 'checked' ? e.target.checked : e.target.value; update(); });
  L('l-borders', 'borders'); L('l-megyek', 'megyek'); L('sel-rivers', 'rivers', 'value'); L('l-lakes', 'lakes'); L('l-relief', 'relief');
  L('l-graticule', 'graticule'); L('l-parallels', 'parallels'); L('sel-cities', 'cities', 'value'); L('l-seahatch', 'seaHatch'); L('l-scalebar', 'scalebar');
  on('l-relief-strength', 'input', e => { state.layers.reliefStrength = +e.target.value; save(); schedule(); });
  document.querySelectorAll('input[name="color"]').forEach(r => r.addEventListener('change', () => { if (r.checked) { state.color = r.value; update(); } }));
  on('sel-paper', 'change', e => { state.paper = e.target.value; state.offsets = {}; update(); });
  on('sel-orient', 'change', e => { state.orient = e.target.value; state.offsets = {}; update(); });
  on('in-title', 'input', e => { state.title = e.target.value; state.titleEdited = !!e.target.value.trim(); save(); schedule(); });
  on('in-task', 'input', e => { state.task = e.target.value; state.taskEdited = !!e.target.value.trim(); save(); schedule(); });
  on('sel-listpos', 'change', e => { state.listPos = e.target.value; update(); });
  on('sel-size', 'change', e => { state.markerSize = e.target.value; state.offsets = {}; update(); });
  on('c-name', 'change', e => { state.showName = e.target.checked; update(); });
  on('c-score', 'change', e => { state.showScore = e.target.checked; update(); });
  on('c-bank', 'change', e => { state.nameBank = e.target.checked; update(); });
  on('c-keypage', 'change', e => { state.keyPage = e.target.checked; update(); });

  const tab = which => {
    preview = which;
    $('tab-lap').setAttribute('aria-pressed', which === 'lap'); $('tab-kulcs').setAttribute('aria-pressed', which === 'kulcs');
    render();
  };
  on('tab-lap', 'click', () => tab('lap'));
  on('tab-kulcs', 'click', () => tab('kulcs'));
  const center = () => { const f = last.frame; return [f.x + f.w / 2, f.y + f.h / 2]; };
  on('z-in', 'click', () => { if (last) { zoomAt(center(), (state.view.k || 1) * 1.35); render(); } });
  on('z-out', 'click', () => { if (last) { zoomAt(center(), (state.view.k || 1) / 1.35); render(); } });
  on('z-reset', 'click', () => { state.view = { k: 1, dx: 0, dy: 0 }; update(); });

  const pdfJob = async () => saveFile(baseName() + '.pdf', await pdfBlob(await sheets(state.keyPage), 300));
  on('btn-pdf', 'click', e => busy(e.currentTarget, 'Készül…', pdfJob));
  on('btn-pdf2', 'click', e => busy(e.currentTarget, 'Készül…', pdfJob));
  // the export menu closes after a choice, on a click elsewhere and on Escape
  const menu = $('menu-export');
  document.addEventListener('click', e => { if (menu.open && !menu.contains(e.target)) menu.open = false; });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && menu.open) { menu.open = false; menu.querySelector('summary').focus(); } });
  for (const id of ['btn-png', 'btn-svg']) $(id).addEventListener('click', () => setTimeout(() => { menu.open = false; }, 0));
  // steps: opening one closes the others and brings its heading into view
  const steps = [...document.querySelectorAll('details.step')];
  for (const d of steps) d.addEventListener('toggle', () => {
    if (!d.open) return;
    for (const o of steps) if (o !== d) o.open = false;
    requestAnimationFrame(() => { deskHeight(); d.querySelector('summary').scrollIntoView({ block: portraitPhone.matches ? 'start' : 'nearest' }); });
  });
  on('btn-png', 'click', e => busy(e.currentTarget, 'Készül…', async () => {
    const s = (await buildSheet(state, { key: preview === 'kulcs' })).svg;
    return saveFile(baseName() + (preview === 'kulcs' ? '-megoldokulcs' : '') + '.png', await pngBlob(s, 200));
  }));
  on('btn-svg', 'click', e => busy(e.currentTarget, 'Készül…', async () => {
    const s = (await buildSheet(state, { key: preview === 'kulcs' })).svg;
    return saveFile(baseName() + (preview === 'kulcs' ? '-megoldokulcs' : '') + '.svg', new Blob([await svgText(s)], { type: 'image/svg+xml' }));
  }));
  on('btn-print', 'click', e => busy(e.currentTarget, 'Készül…', async () => { printSheets(await sheets(state.keyPage)); return ''; }));
  // inside Claude the frame cannot open the print dialog; the PDF is the way to print there
  if (inClaude || typeof window.print !== 'function') { $('btn-print').hidden = true; $('export-hint').textContent = 'PNG és SVG: a lap fölötti „Más formátum” gombbal.'; }
  on('done-close', 'click', () => { $('done').hidden = true; });
  on('z-full', 'click', e => {
    const full = document.body.classList.toggle('full');
    e.currentTarget.setAttribute('aria-pressed', full);
    e.currentTarget.textContent = full ? 'Vissza a beállításokhoz' : 'Nagy előnézet';
    fitHolder();
    if (full && portraitPhone.matches) toast('Fektesd el a telefont: úgy a lap nagyobb, a címkék könnyebben húzhatók.', 4200);
  });

  new ResizeObserver(() => fitHolder()).observe(stage);
  window.addEventListener('resize', fitHolder);
  if (portraitPhone.addEventListener) portraitPhone.addEventListener('change', fitHolder);
}

async function start(hotData) {
  state = restore(hotData);
  const [sets, cities, periods] = await Promise.all([loadJSON('sets.json'), loadJSON('cities.json'), loadJSON('periods.json')]);
  DATA = { gaz: sets.gaz, sets: sets.sets, cities };
  // selects
  fillGroupSelect();
  for (const [k, v] of Object.entries(LABEL_MODES)) $('sel-label').add(new Option(v, k));
  const groups = {};
  for (const [k, m] of Object.entries(MAPS)) (groups[m.group] ||= []).push([k, m.name]);
  for (const [g, list] of Object.entries(groups)) {
    const og = document.createElement('optgroup'); og.label = g;
    for (const [k, n] of list) og.appendChild(new Option(n, k));
    $('sel-map').appendChild(og);
  }
  $('sel-period').add(new Option('mai határok', 'ma'));
  const exact = periods.filter(p => !p.approx).reverse(), approx = periods.filter(p => p.approx).reverse();
  for (const [label, list] of [['1886 után, pontos adatból', exact], ['1886 előtt, közelítő', approx]]) {
    const og = document.createElement('optgroup'); og.label = label;
    for (const p of list) og.appendChild(new Option(p.label, p.key));
    $('sel-period').appendChild(og);
  }
  state.period = { '0100': '0117', '1871': '1880' }[state.period] || state.period;   // keys renamed when the sources were replaced
  if (!periods.some(p => p.key === state.period)) state.period = 'ma';
  const dl = $('gaz');
  const names = new Set([...Object.keys(DATA.gaz), ...cities.map(c => c[0])]);
  for (const n of [...names].sort((a, b) => a.localeCompare(b, 'hu'))) dl.appendChild(new Option(n));
  if (!state.items.length && state.setId) applySet(state.setId);
  if (!state.taskEdited) state.task = TASKS[state.labelMode];
  wire();
  syncControls();
  try { await Promise.race([Promise.all([document.fonts.load('400 16px "Alegreya Sans"'), document.fonts.load('700 16px "Alegreya Sans"'), document.fonts.load('500 16px "Alegreya Sans"'), document.fonts.load('italic 400 16px "Alegreya"')]), new Promise(r => setTimeout(r, 2500))]); } catch (e) { /* fall back to system fonts */ }
  await render();
  save();
}

const hot = window.claude && window.claude.hot;
if (hot && hot.snapshot) hot.snapshot(() => state);
if (hot && hot.ready) hot.ready(d => start(d || {})); else start({});
