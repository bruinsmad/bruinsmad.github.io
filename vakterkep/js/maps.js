// Map presets, projections and the choice of data tier for a given view.
/* global d3 */

// bbox: [[west, south], [east, north]] of the area the preset must show.
export const MAPS = {
  hu: { name: 'Magyarország', group: 'Magyarország és környéke', proj: 'conic', center: 19.5, parallels: [46, 48.5], bbox: [[15.95, 45.65], [23.05, 48.7]], grat: 1 },
  kb: { name: 'Kárpát-medence', group: 'Magyarország és környéke', proj: 'conic', center: 20.3, parallels: [44.5, 49.5], bbox: [[12.6, 43.4], [27.8, 50.3]], grat: 2 },
  ke: { name: 'Közép-Európa', group: 'Magyarország és környéke', proj: 'conic', center: 19.5, parallels: [43, 53], bbox: [[8.5, 41], [31.5, 54.8]], grat: 5 },
  eu: { name: 'Európa (az Urálig)', group: 'Európa', proj: 'conic', center: 18, parallels: [40, 62], bbox: [[-23, 34.5], [61, 71]], fit: [[-24, 65.5], [-9.5, 36.2], [25, 34.6], [61, 60], [50, 38.5], [28, 71.3]], grat: 10 },
  eu2: { name: 'Európa (nyugati és középső rész)', group: 'Európa', proj: 'conic', center: 14, parallels: [40, 58], bbox: [[-11, 35], [46, 61.5]], fit: [[-10.5, 52], [-9.5, 36.5], [24, 35], [46, 48], [30, 61.5], [5, 61.5]], grat: 10 },
  med: { name: 'A Földközi-tenger térsége és a Közel-Kelet', group: 'Európa', proj: 'conic', center: 20, parallels: [28, 45], bbox: [[-10, 22], [50, 50]], fit: [[-9.5, 38], [-6, 30], [32, 22.5], [50, 28], [48, 42], [10, 49.5]], grat: 10 },
  af: { name: 'Afrika', group: 'Kontinensek', proj: 'azimuthal', rotate: [-18, -2], bbox: [[-19, -36], [53, 38.5]], grat: 10 },
  as: { name: 'Ázsia', group: 'Kontinensek', proj: 'azimuthal', rotate: [-92, -38], bbox: [[27, -11], [149, 77]], grat: 20 },
  am: { name: 'Amerika', group: 'Kontinensek', proj: 'azimuthal', rotate: [88, -8], bbox: [[-166, -56], [-32, 73]], grat: 20 },
  eam: { name: 'Észak-Amerika', group: 'Kontinensek', proj: 'azimuthal', rotate: [100, -45], bbox: [[-166, 8], [-54, 73]], grat: 20 },
  dam: { name: 'Dél-Amerika', group: 'Kontinensek', proj: 'azimuthal', rotate: [60, 20], bbox: [[-82, -56], [-34, 13]], grat: 10 },
  au: { name: 'Ausztrália és Óceánia', group: 'Kontinensek', proj: 'azimuthal', rotate: [-145, 24], bbox: [[111, -48], [179, 1]], grat: 10 },
  world: { name: 'Világtérkép', group: 'Világ', proj: 'world', grat: 30 }
};

const TIER_BOUNDS = { kb: [6.3, 39.8, 33.7, 54.7], eu: [-74.5, 5.5, 114.5, 84.5] };

function baseProjection(m) {
  if (m.proj === 'conic') return d3.geoConicConformal().parallels(m.parallels).rotate([-m.center, 0]);
  if (m.proj === 'azimuthal') return d3.geoAzimuthalEqualArea().rotate(m.rotate);
  return d3.geoEqualEarth().rotate([-11, 0]);
}

// frame: {x, y, w, h} in sheet millimetres. view: {k, dx, dy}; dx/dy are fractions of the frame size.
export function projectionFor(mapKey, frame, view) {
  const m = MAPS[mapKey];
  const p = baseProjection(m);
  const pad = Math.min(frame.w, frame.h) * 0.02;
  const target = m.fit ? { type: 'MultiPoint', coordinates: m.fit } : m.bbox ? d3.geoGraticule().extent(m.bbox).step([1, 1]).outline() : { type: 'Sphere' };
  p.fitExtent([[frame.x + pad, frame.y + pad], [frame.x + frame.w - pad, frame.y + frame.h - pad]], target);
  const k = view.k || 1;
  const cx = frame.x + frame.w / 2, cy = frame.y + frame.h / 2;
  const [tx, ty] = p.translate();
  p.scale(p.scale() * k).translate([cx + (tx - cx) * k + (view.dx || 0) * frame.w, cy + (ty - cy) * k + (view.dy || 0) * frame.h]);
  p.precision(0.04); // sheet units are millimetres, so curves need finer resampling than the pixel default
  p.clipExtent([[frame.x, frame.y], [frame.x + frame.w, frame.y + frame.h]]);
  return p;
}

// Which data tier fully covers what the frame shows.
export function tierFor(projection, frame) {
  let w = 180, s = 90, e = -180, n = -90;
  const N = 6;
  for (let i = 0; i <= N; i++) {
    for (let j = 0; j <= N; j++) {
      if (i > 0 && i < N && j > 0 && j < N) continue; // edges only
      const ll = projection.invert([frame.x + frame.w * i / N, frame.y + frame.h * j / N]);
      if (!ll || !isFinite(ll[0]) || !isFinite(ll[1])) return 'world';
      const back = projection(ll);
      if (!back || Math.abs(back[0] - (frame.x + frame.w * i / N)) > 0.5) return 'world';
      w = Math.min(w, ll[0]); e = Math.max(e, ll[0]); s = Math.min(s, ll[1]); n = Math.max(n, ll[1]);
    }
  }
  for (const t of ['kb', 'eu']) {
    const b = TIER_BOUNDS[t];
    if (w >= b[0] && s >= b[1] && e <= b[2] && n <= b[3]) return t;
  }
  return 'world';
}

// Kilometres per sheet millimetre at the middle of the frame.
export function kmPerMm(projection, frame) {
  const cx = frame.x + frame.w / 2, cy = frame.y + frame.h / 2;
  const a = projection.invert([cx - 5, cy]), b = projection.invert([cx + 5, cy]);
  if (!a || !b) return null;
  return d3.geoDistance(a, b) * 6371 / 10;
}
