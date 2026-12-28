/* ============================================================================
 * Risiko Italia — caricamento e composizione degli scope territoriali
 * Dati ISTAT 2026 pre-elaborati in data/ (asset statici, zero dipendenze).
 * ========================================================================== */
(function (root) {
  'use strict';

  const cache = new Map();
  let catalog = null;
  let crossAdj = null;
  let provNeighbors = null;

  async function fetchJson(path) {
    if (cache.has(path)) return cache.get(path);
    const p = fetch(path).then(r => {
      if (!r.ok) throw new Error('Dati non trovati: ' + path);
      return r.json();
    });
    cache.set(path, p);
    return p;
  }

  async function getCatalog() {
    if (!catalog) catalog = await fetchJson('data/catalog.json');
    return catalog;
  }
  async function getCrossAdj() {
    if (!crossAdj) crossAdj = await fetchJson('data/cross_adj.json');
    return crossAdj;
  }
  async function getProvNeighbors() {
    if (!provNeighbors) provNeighbors = await fetchJson('data/prov_neighbors.json');
    return provNeighbors;
  }

  async function getRegionScope(regId) {
    return fetchJson('data/scopes/regioni.json');
  }
  async function getProvinceScope(regId) {
    return fetchJson('data/scopes/prov/' + regId + '.json');
  }
  // Inquadra il teatro sui territori presenti, mantenendo il rapporto 1000:760.
  function fitViewBox(territories) {
    const boxes = territories.map(t => t.bbox).filter(Boolean);
    if (!boxes.length) return [0, 0, 1000, 760];
    const minX = Math.min(...boxes.map(b => b[0])), minY = Math.min(...boxes.map(b => b[1]));
    const maxX = Math.max(...boxes.map(b => b[2])), maxY = Math.max(...boxes.map(b => b[3]));
    const pad = Math.max(maxX - minX, maxY - minY) * 0.06;
    let w = (maxX - minX) + pad * 2, h = (maxY - minY) + pad * 2;
    if (w / h < 1000 / 760) w = h * (1000 / 760);
    else h = w * (760 / 1000);
    return [
      +((minX + maxX) / 2 - w / 2).toFixed(1),
      +((minY + maxY) / 2 - h / 2).toFixed(1),
      +w.toFixed(1), +h.toFixed(1)
    ];
  }

  async function getComuneScope(provId) {
    const sc = await fetchJson('data/scopes/com/' + provId + '.json');
    return { ...sc, viewBox: fitViewBox(sc.territories) };
  }

  // Unisce 2 province vicine in un unico scope di comuni.
  // I confini sono già in coordinate nazionali: basta unire territori,
  // adiacenze interne, ponti fra le due province (cross_adj) e zone bonus.
  async function getComunePairScope(idA, idB) {
    const [a, b, cross] = await Promise.all([
      getComuneScope(idA), getComuneScope(idB), getCrossAdj()
    ]);
    const ids = new Set([...a.territories.map(t => t.id), ...b.territories.map(t => t.id)]);
    const territories = [...a.territories, ...b.territories];
    const adj = {};
    for (const t of territories) adj[t.id] = (a.adj[t.id] || b.adj[t.id] || []).filter(x => ids.has(x));
    const pairs = cross[idA + '_' + idB] || cross[idB + '_' + idA] || [];
    for (const [x, y] of pairs) {
      if (!ids.has(x) || !ids.has(y)) continue;
      if (!adj[x].includes(y)) adj[x].push(y);
      if (!adj[y].includes(x)) adj[y].push(x);
    }
    const short = s => s.split(' + ')[0].split(' · ')[0];
    const groups = [...a.groups, ...b.groups].map((g, i) => ({ ...g, name: short(g.name) + ' · ' + (i < a.groups.length ? short(a.label) : short(b.label)) }));
    const sea = [...new Set([...a.sea, ...b.sea].map(p => p.slice().sort().join('|')))].map(s => s.split('|'));
    const label = `${short(a.label)} + ${short(b.label)}`;
    return {
      level: 'comuni', key: idA + '_' + idB, label,
      viewBox: fitViewBox(territories), territories, adj, sea, groups,
      names: Object.fromEntries(territories.map(t => [t.id, t.name]))
    };
  }

  // Normalizza uno scope per il motore: adj simmetrico include i ponti marittimi
  function normalize(scope) {
    const adj = {};
    for (const t of scope.territories) adj[t.id] = new Set(scope.adj[t.id] || []);
    for (const [a, b] of (scope.sea || [])) {
      if (adj[a] && adj[b]) { adj[a].add(b); adj[b].add(a); }
    }
    return {
      ...scope,
      adj: Object.fromEntries(Object.entries(adj).map(([k, v]) => [k, [...v]])),
      names: Object.fromEntries(scope.territories.map(t => [t.id, t.name]))
    };
  }

  function scopeLabel(level, key, catalogData, provNeighborsData) {
    if (level === 'regioni') {
      const r = catalogData.regions.find(x => x.id === key);
      return r ? r.name : key;
    }
    if (level === 'province') {
      const p = catalogData.provinces.find(x => x.id === key);
      const r = catalogData.regions.find(x => x.id === (p && p.reg));
      return p ? `${p.name} · ${r ? r.name : ''}` : key;
    }
    if (String(key).includes('_')) {
      const [a, b] = String(key).split('_');
      const pa = catalogData.provinces.find(x => x.id === a);
      const pb = catalogData.provinces.find(x => x.id === b);
      return `${pa ? pa.name : a} + ${pb ? pb.name : b}`;
    }
    const p = catalogData.provinces.find(x => x.id === String(key));
    return p ? p.name : key;
  }

  root.RisikoScope = {
    getCatalog, getCrossAdj, getProvNeighbors,
    getRegionScope, getProvinceScope, getComuneScope, getComunePairScope,
    normalize, scopeLabel
  };
})(window);
