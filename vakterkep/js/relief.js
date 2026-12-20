// Relief: warps the bundled plate-carree rasters into the map projection.
import { loadJSON } from './data.js';

const rasters = new Map();

async function pixels(url) {
  const blob = await (await fetch(url)).blob();
  let bmp;
  try { bmp = await createImageBitmap(blob); }
  catch (e) {
    // older Safari: decode through an <img>
    const src = URL.createObjectURL(blob);
    try {
      bmp = new Image();
      await new Promise((res, rej) => { bmp.onload = res; bmp.onerror = () => rej(new Error('relief')); bmp.src = src; });
    } finally { setTimeout(() => URL.revokeObjectURL(src), 5000); }
  }
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  const out = new Uint8Array(c.width * c.height);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) out[i] = d[j];
  return { data: out, w: c.width, h: c.height };
}

export function loadRelief(tier) {
  if (!rasters.has(tier)) {
    rasters.set(tier, (async () => {
      const meta = (await loadJSON('relief.json'))[tier];
      const [hs, el] = await Promise.all([pixels(`data/relief-${tier}-hs.jpg`), pixels(`data/relief-${tier}-el.png`)]);
      return { hs, el, bounds: meta.bounds };
    })());
  }
  return rasters.get(tier);
}

// Hypsometric tints in the manner of Hungarian school atlases: [metres, r, g, b]
const TINT = [[0, 168, 206, 160], [100, 190, 219, 168], [200, 222, 233, 178], [500, 246, 232, 170], [1000, 229, 193, 132],
  [1500, 208, 162, 106], [2500, 181, 130, 92], [4000, 158, 116, 96], [5500, 222, 216, 212], [9000, 245, 245, 245]];

function tint(m, out) {
  let i = 1;
  while (i < TINT.length - 1 && TINT[i][0] < m) i++;
  const a = TINT[i - 1], b = TINT[i];
  const t = Math.max(0, Math.min(1, (m - a[0]) / (b[0] - a[0])));
  out[0] = a[1] + (b[1] - a[1]) * t; out[1] = a[2] + (b[2] - a[2]) * t; out[2] = a[3] + (b[3] - a[3]) * t;
}

// Returns a JPEG data URL covering the frame. Sea pixels are white; the caller clips to land.
// mode: 'color' | 'gray'; strength 0..1
export function warpRelief(rel, projection, frame, pxPerMm, mode, strength) {
  const W = Math.round(frame.w * pxPerMm), H = Math.round(frame.h * pxPerMm);
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(W, H);
  const px = img.data;
  const [lon0, lat0, lon1, lat1] = rel.bounds;
  const hs = rel.hs, el = rel.el;
  const sx = hs.w / (lon1 - lon0), sy = hs.h / (lat1 - lat0);
  const ex = el.w / (lon1 - lon0), ey = el.h / (lat1 - lat0);
  const STEP = 8;
  const gw = Math.ceil(W / STEP) + 1, gh = Math.ceil(H / STEP) + 1;
  const glon = new Float32Array(gw * gh), glat = new Float32Array(gw * gh);
  for (let j = 0; j < gh; j++) {
    for (let i = 0; i < gw; i++) {
      const ll = projection.invert([frame.x + i * STEP / pxPerMm, frame.y + j * STEP / pxPerMm]);
      glon[j * gw + i] = ll ? ll[0] : NaN; glat[j * gw + i] = ll ? ll[1] : NaN;
    }
  }
  const rgb = [0, 0, 0];
  const lut = new Float32Array(256);
  for (let c = 1; c < 256; c++) lut[c] = Math.pow((c - 1) / 254, 2) * 9000;
  lut[255] = 0; // ice: no elevation tone
  const put = (x, y, lon, lat) => {
    const o = (y * W + x) * 4;
    px[o] = px[o + 1] = px[o + 2] = 255; px[o + 3] = 255;
    if (!(lon >= lon0 && lon < lon1 && lat > lat0 && lat <= lat1)) return;
    const hx = Math.min(hs.w - 1, (lon - lon0) * sx | 0), hy = Math.min(hs.h - 1, (lat1 - lat) * sy | 0);
    const cx = Math.min(el.w - 1, (lon - lon0) * ex | 0), cy = Math.min(el.h - 1, (lat1 - lat) * ey | 0);
    const code = el.data[cy * el.w + cx];
    if (code === 0) return;
    const shade = hs.data[hy * hs.w + hx];
    const m = lut[code];
    if (mode === 'color') {
      if (code === 255) { rgb[0] = 244; rgb[1] = 248; rgb[2] = 251; } else tint(m, rgb);
      const f = 1 + (shade - 180) / 180 * 1.15 * strength;
      const mix = 0.35 + 0.65 * strength; // weaker setting fades the tints toward white
      px[o] = Math.max(0, Math.min(255, (255 + (rgb[0] - 255) * mix) * f));
      px[o + 1] = Math.max(0, Math.min(255, (255 + (rgb[1] - 255) * mix) * f));
      px[o + 2] = Math.max(0, Math.min(255, (255 + (rgb[2] - 255) * mix) * f));
    } else {
      const dark = Math.max(0, 180 - shade) * 1.5 + Math.min(m, 3000) / 3000 * 26;
      const light = Math.max(0, shade - 180) * 0.25;
      const v = Math.max(70, Math.min(255, 250 - (dark - light) * strength * 1.25));
      px[o] = px[o + 1] = px[o + 2] = v;
    }
  };
  for (let j = 0; j < gh - 1; j++) {
    for (let i = 0; i < gw - 1; i++) {
      const a = j * gw + i, b = a + 1, c = a + gw, d = c + 1;
      const x0 = i * STEP, y0 = j * STEP;
      const x1 = Math.min(W, x0 + STEP), y1 = Math.min(H, y0 + STEP);
      const lo = [glon[a], glon[b], glon[c], glon[d]];
      const bad = lo.some(v => v !== v) || Math.max(...lo) - Math.min(...lo) > 90;
      for (let y = y0; y < y1; y++) {
        const v = (y - y0) / STEP;
        for (let x = x0; x < x1; x++) {
          if (bad) {
            const ll = projection.invert([frame.x + x / pxPerMm, frame.y + y / pxPerMm]);
            if (ll) put(x, y, ll[0], ll[1]); else { const o = (y * W + x) * 4; px[o] = px[o + 1] = px[o + 2] = 255; px[o + 3] = 255; }
          } else {
            const u = (x - x0) / STEP;
            const lon = (glon[a] * (1 - u) + glon[b] * u) * (1 - v) + (glon[c] * (1 - u) + glon[d] * u) * v;
            const lat = (glat[a] * (1 - u) + glat[b] * u) * (1 - v) + (glat[c] * (1 - u) + glat[d] * u) * v;
            put(x, y, lon, lat);
          }
        }
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/jpeg', 0.86);
}
