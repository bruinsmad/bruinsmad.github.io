// Loads the bundled data files and prepares drawable geometry per tier.
/* global topojson */

const cache = new Map();

export function loadJSON(name) {
  if (!cache.has(name)) {
    cache.set(name, fetch('data/' + name).then(r => {
      if (!r.ok) throw new Error('Nem tölthető be: ' + name);
      return r.json();
    }));
  }
  return cache.get(name);
}

const tiers = new Map();

// -> { land, borders, coast, megyek, riversByRank(maxRank), lakes(maxRank), countries }
export async function loadTier(key) {
  if (tiers.has(key)) return tiers.get(key);
  const p = loadJSON(`geo-${key}.json`).then(topo => {
    const o = topo.objects;
    const riverGeoms = o.rivers.geometries, lakeGeoms = o.lakes.geometries;
    const riverCache = new Map(), lakeCache = new Map();
    return {
      key,
      land: topojson.merge(topo, o.countries.geometries),
      borders: topojson.mesh(topo, o.countries, (a, b) => a !== b),
      megyek: o.megyek ? topojson.mesh(topo, o.megyek, (a, b) => a !== b) : null,
      countries: topojson.feature(topo, o.countries).features,
      rivers(minRank, maxRank) {
        const k = minRank + ':' + maxRank;
        if (!riverCache.has(k)) {
          const sel = riverGeoms.filter(g => g.properties.rank > minRank && g.properties.rank <= maxRank);
          riverCache.set(k, topojson.mesh(topo, { type: 'GeometryCollection', geometries: sel }));
        }
        return riverCache.get(k);
      },
      lakes(maxRank) {
        if (!lakeCache.has(maxRank)) {
          const sel = lakeGeoms.filter(g => g.properties.rank <= maxRank);
          lakeCache.set(maxRank, topojson.merge(topo, sel));
        }
        return lakeCache.get(maxRank);
      }
    };
  });
  tiers.set(key, p);
  return p;
}

const hist = new Map();
export function loadPeriod(key) {
  if (!hist.has(key)) {
    hist.set(key, loadJSON(`hist-${key}.json`).then(topo => topojson.feature(topo, topo.objects.borders)));
  }
  return hist.get(key);
}

let overlays;
export function loadOverlays() {
  if (!overlays) {
    overlays = loadJSON('hist-hu.json').then(topo => {
      const out = {};
      for (const g of topo.objects.overlays.geometries) {
        out[g.properties.key] = topojson.mesh(topo, { type: 'GeometryCollection', geometries: [g] });
      }
      out.harom = topojson.feature(topo, topo.objects.harom);
      return out;
    });
  }
  return overlays;
}
