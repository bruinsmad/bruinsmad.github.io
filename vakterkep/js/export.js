// Turning sheets into files: SVG, PNG, PDF, and printing on hosts that allow it.
/* global jspdf */

const LATIN = 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+2000-206F, U+20AC, U+2122, U+2212';
const EXT = 'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+1E00-1E9F, U+20A0-20AB';
const FACES = [
  ['Alegreya Sans', 400, 'normal', 'alegreya-sans', '400-normal'],
  ['Alegreya Sans', 500, 'normal', 'alegreya-sans', '500-normal'],
  ['Alegreya Sans', 700, 'normal', 'alegreya-sans', '700-normal'],
  ['Alegreya Sans', 400, 'italic', 'alegreya-sans', '400-italic'],
  ['Alegreya', 400, 'italic', 'alegreya', '400-italic']
];

export const inClaude = !!(window.claude && window.claude.use);

let fontCSS;
function dataURL(blob) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
}
// Fonts must travel inside the SVG, or the rasterised sheet falls back to a system face.
function embeddedFonts() {
  if (!fontCSS) {
    fontCSS = Promise.all(FACES.flatMap(([fam, w, st, file, tail]) => [['latin', LATIN], ['latin-ext', EXT]].map(async ([sub, range]) => {
      try {
        const b = await (await fetch(`fonts/${file}-${sub}-${tail}.woff2`)).blob();
        return `@font-face{font-family:'${fam}';font-weight:${w};font-style:${st};src:url(${await dataURL(b)}) format('woff2');unicode-range:${range};}`;
      } catch (e) { return ''; }
    }))).then(a => a.join(''));
  }
  return fontCSS;
}

export async function svgText(svg, { fonts = true } = {}) {
  const c = svg.cloneNode(true);
  c.querySelectorAll('.pan').forEach(n => n.remove());
  if (fonts) {
    const st = document.createElementNS('http://www.w3.org/2000/svg', 'style');
    st.textContent = await embeddedFonts();
    c.insertBefore(st, c.firstChild);
  }
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(c);
}

// Safari and every iOS browser (all WebKit) can paint an SVG image before its embedded fonts are ready.
const WEBKIT = /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium|Edg\/|Android/.test(navigator.userAgent);
const pause = ms => new Promise(r => setTimeout(r, ms));

async function loadImage(src) {
  const img = new Image();
  await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('A lap képpé alakítása nem sikerült.')); img.src = src; });
  if (img.decode) { try { await img.decode(); } catch (e) { /* already loaded */ } }
  return img;
}

async function paintSvg(ctx, node, pxW, pxH, css) {
  node.querySelectorAll('.pan').forEach(n => n.remove());
  node.setAttribute('width', pxW);
  node.setAttribute('height', pxH);
  const st = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  st.textContent = css;
  node.insertBefore(st, node.firstChild);
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(node)], { type: 'image/svg+xml' }));
  try {
    const img = await loadImage(url);
    if (WEBKIT) {
      const warm = document.createElement('canvas'); warm.width = warm.height = 8;
      for (let i = 0; i < 2; i++) { warm.getContext('2d').drawImage(img, 0, 0, 8, 8); await pause(140); }
    }
    ctx.drawImage(img, 0, 0, pxW, pxH);
  } finally { URL.revokeObjectURL(url); }
}

// The relief raster is painted straight onto the canvas between the layers below and above it:
// an image nested inside a rasterised SVG is the part browsers disagree on.
export async function rasterize(svg, dpi) {
  const W = +svg.dataset.w, H = +svg.dataset.h;
  let ppm = dpi / 25.4;
  const maxPx = 15.5e6; // stays under the canvas limit of phones
  if (W * H * ppm * ppm > maxPx) ppm = Math.sqrt(maxPx / (W * H));
  const pxW = Math.round(W * ppm), pxH = Math.round(H * ppm);
  const css = await embeddedFonts();
  if (document.fonts && document.fonts.ready) await document.fonts.ready;
  const canvas = document.createElement('canvas');
  canvas.width = pxW; canvas.height = pxH;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, pxW, pxH);
  const relief = svg.querySelector('g.map > image');
  if (!relief) { await paintSvg(ctx, svg.cloneNode(true), pxW, pxH, css); return canvas; }

  const lower = svg.cloneNode(true), upper = svg.cloneNode(true);
  const li = lower.querySelector('g.map > image'), lmap = li.parentNode;
  while (li.nextSibling) li.nextSibling.remove();
  li.remove();
  while (lmap.nextSibling) lmap.nextSibling.remove();
  const ui = upper.querySelector('g.map > image'), umap = ui.parentNode;
  while (ui.previousSibling) ui.previousSibling.remove();
  ui.remove();
  for (let n = umap.previousSibling; n;) { const p = n.previousSibling; if (n.nodeName !== 'defs') n.remove(); n = p; }

  await paintSvg(ctx, lower, pxW, pxH, css);
  const land = svg.querySelector('clipPath[id$="land"] path');
  const img = await loadImage(relief.getAttribute('href'));
  ctx.save();
  ctx.scale(pxW / W, pxH / H);
  if (land) ctx.clip(new Path2D(land.getAttribute('d')), 'evenodd');
  ctx.drawImage(img, +relief.getAttribute('x'), +relief.getAttribute('y'), +relief.getAttribute('width'), +relief.getAttribute('height'));
  ctx.restore();
  await paintSvg(ctx, upper, pxW, pxH, css);
  return canvas;
}

export async function pngBlob(svg, dpi = 200) {
  const canvas = await rasterize(svg, dpi);
  return new Promise(res => canvas.toBlob(res, 'image/png'));
}

export async function pdfBlob(svgs, dpi = 300) {
  const W = +svgs[0].dataset.w, H = +svgs[0].dataset.h;
  const doc = new jspdf.jsPDF({ orientation: W > H ? 'landscape' : 'portrait', unit: 'mm', format: [W, H], compress: true });
  for (let i = 0; i < svgs.length; i++) {
    if (i) doc.addPage([W, H], W > H ? 'landscape' : 'portrait');
    const canvas = await rasterize(svgs[i], dpi);
    doc.addImage(canvas.toDataURL('image/jpeg', 0.94), 'JPEG', 0, 0, W, H, undefined, 'FAST');
  }
  return doc.output('blob');
}

const MESSAGES = {
  declined: 'A letöltést megszakítottad.',
  rate_limited: 'Már nyitva van egy letöltési kérdés. Zárd be, majd próbáld újra.',
  host_unavailable: 'Ez az alkalmazás nem tud fájlt menteni. Nyisd meg a lapot böngészőben vagy számítógépen.',
  too_large: 'A fájl túl nagy ehhez a nézethez. Válassz A4-es méretet vagy PNG-t.'
};

// -> '' on success, otherwise a message for the user
export async function saveFile(filename, blob) {
  if (inClaude) {
    const cap = await Promise.race([window.claude.use('downloads'), new Promise(r => setTimeout(() => r(null), 6000))]);
    if (!cap) return 'Ebben a nézetben nem lehet fájlt menteni. Nyisd meg a lapot a saját Claude-fiókodban vagy a saját webhelyeden.';
    try { await cap.save({ filename, data: blob }); return ''; }
    catch (e) { return MESSAGES[e && e.code] || 'A mentés nem sikerült. Próbáld újra.'; }
  }
  const url = URL.createObjectURL(blob);
  // On phones a download started by script after a few seconds of work is often dropped,
  // so the finished file is handed over with buttons the person taps themselves.
  if (TOUCH) return { manual: true, url, filename, blob };
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return '';
}

export const TOUCH = (navigator.maxTouchPoints || 0) > 0 && window.matchMedia && window.matchMedia('(pointer: coarse)').matches;

const MIME = { pdf: 'application/pdf', png: 'image/png', svg: 'image/svg+xml' };
export function shareable(filename, blob) {
  try {
    const file = new File([blob], filename, { type: MIME[filename.split('.').pop()] || blob.type });
    return navigator.canShare && navigator.canShare({ files: [file] }) ? file : null;
  } catch (e) { return null; }
}

// Vector printing straight from the browser. Sheets keep their true millimetre size.
export function printSheets(svgs) {
  const box = document.getElementById('print');
  box.textContent = '';
  const W = svgs[0].dataset.w, H = svgs[0].dataset.h;
  let st = document.getElementById('page-style');
  if (!st) { st = document.createElement('style'); st.id = 'page-style'; document.head.appendChild(st); }
  st.textContent = `@page { size: ${W}mm ${H}mm; margin: 0; }`;
  for (const s of svgs) {
    const c = s.cloneNode(true);
    c.querySelectorAll('.pan').forEach(n => n.remove());
    // sized by the page, not in fixed millimetres: browsers that ignore the @page size then scale the sheet instead of cropping it
    c.removeAttribute('width'); c.removeAttribute('height');
    c.style.aspectRatio = `${W} / ${H}`;
    box.appendChild(c);
  }
  window.print();
}
