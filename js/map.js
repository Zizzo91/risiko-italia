/* ============================================================================
 * Risiko Italia — mappa SVG interattiva (zoom, pan, selezione, armate, ponti)
 * ========================================================================== */
(function (root) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';

  function el(tag, attrs = {}) {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  }
  const FREE_HEX = '#3b5573';
  const FREE_ZONES = ['#3b5573', '#435f7e', '#36506b', '#466382', '#3d5976', '#405c78'];
  const measureCtx = document.createElement('canvas').getContext('2d');
  function textWidthPx(text, px) {
    measureCtx.font = `700 ${px}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    return measureCtx.measureText(text).width;
  }

  function colorOf(state, owner) {
    if (owner === null || owner === undefined) return FREE_HEX;
    const p = state.players[owner];
    return (root.RisikoEngine.PLAYER_COLORS.find(c => c.id === (p && p.color)) || { hex: '#94a3b8' }).hex;
  }

  function createMap(svg, onTerrClick) {
    let scope = null;
    let state = null;
    let base = [0, 0, 1000, 800];
    let vb = base.slice();
    let hl = { sel: null, targets: [], friends: [], dim: [] };
    let nodeById = new Map();
    let labelNodes = new Map();
    let badgeNodes = new Map();
    let seaIcons = [];
    let freeTint = new Map();
    let unit = 1;

    const gSea = el('g', { class: 'layer-sea' });
    const gTerr = el('g', { class: 'layer-terr' });
    const gLabel = el('g', { class: 'layer-label' });
    const gBadge = el('g', { class: 'layer-badge' });
    svg.append(gSea, gTerr, gLabel, gBadge);

    function applyViewBox() {
      svg.setAttribute('viewBox', vb.map(n => n.toFixed(2)).join(' '));
      const w = Math.max(1, svg.clientWidth || 1000);
      const h = Math.max(1, svg.clientHeight || 760);
      const scale = Math.min(w / vb[2], h / vb[3]);
      unit = 1 / scale;
      const offX = (w - vb[2] * scale) / 2, offY = (h - vb[3] * scale) / 2;
      for (const ic of seaIcons) ic.setAttribute('font-size', (10 * unit).toFixed(2));
      const dense = scope && scope.level === 'comuni';
      const compact = w < 500;
      const badgePx = dense ? (compact ? 7.5 : 9.5) : 11;
      const fontPx = dense ? (compact ? 8.5 : 9.5) : 11;
      const fontData = fontPx * unit;
      const overlap = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
      const occupied = [];
      const badgeBoxes = [];

      // Badge delle armate: dimensione costante in pixel, posti sopra l'etichetta
      for (const t of scope ? scope.territories : []) {
        const b = badgeNodes.get(t.id);
        if (!b) continue;
        const r = badgePx * unit;
        const shown = !!state && state.owner[t.id] != null && (state.armies[t.id] || 0) > 0;
        b.g.style.display = shown ? '' : 'none';
        b.circle.setAttribute('r', r.toFixed(2));
        b.text.setAttribute('font-size', (r * 1.05).toFixed(2));
        const dy = shown ? -badgePx * 1.95 * unit : 0;
        b.circle.setAttribute('cx', t.label[0]);
        b.circle.setAttribute('cy', t.label[1] + dy);
        b.text.setAttribute('x', t.label[0]);
        b.text.setAttribute('y', t.label[1] + dy);
        b.text.setAttribute('dominant-baseline', 'central');
        if (shown) {
          const sx = offX + (t.label[0] - vb[0]) * scale;
          const sy = offY + (t.label[1] - vb[1]) * scale;
          // Include anche lo spazio dell'etichetta sottostante: nessun'altra
          // etichetta deve finire sopra il badge di questo territorio.
          badgeBoxes.push({ id: t.id, box: [sx - badgePx - 1, sy - badgePx * 2.95, sx + badgePx + 1, sy + fontPx / 2 + 2] });
        }
      }

      // Etichette anti-sovrapposizione: i territori più grandi (e il selezionato) per primi
      const order = (scope ? scope.territories : []).slice().sort((a, b) => {
        if (hl.sel === a.id) return -1;
        if (hl.sel === b.id) return 1;
        return b.area - a.area;
      });
      for (const t of order) {
        const lb = labelNodes.get(t.id);
        if (!lb) continue;
        lb.setAttribute('font-size', fontData.toFixed(2));
        const sx = offX + (t.label[0] - vb[0]) * scale;
        const sy = offY + (t.label[1] - vb[1]) * scale;
        const tw = textWidthPx(t.name, fontPx) + 5;
        const th = fontPx + 4;
        const box = [sx - tw / 2, sy - th / 2, sx + tw / 2, sy + th / 2];
        const show = sx > -20 && sx < w + 20 && sy > -10 && sy < h + 10 &&
          (hl.sel === t.id || (
            !occupied.some(o => overlap(box, o)) &&
            !badgeBoxes.some(bb => bb.id !== t.id && overlap(box, bb.box))
          ));
        lb.style.display = show ? '' : 'none';
        if (show && hl.sel !== t.id) occupied.push(box);
      }
    }

    // Adatta il viewBox base al rapporto del palco: niente fasce vuote ai lati
    // e scala identica sui due assi.
    function fitBase() {
      if (!scope) return;
      const ratio = (svg.clientWidth || 1000) / Math.max(1, svg.clientHeight || 760);
      let [x, y, w, h] = scope.viewBox;
      if (w / h < ratio) { const nw = h * ratio; x -= (nw - w) / 2; w = nw; }
      else { const nh = w / ratio; y -= (nh - h) / 2; h = nh; }
      base = [x, y, w, h];
      vb = base.slice();
    }

    function setScope(sc) {
      scope = sc;
      base = sc.viewBox.slice();
      vb = base.slice();
      gSea.replaceChildren(); gTerr.replaceChildren(); gLabel.replaceChildren(); gBadge.replaceChildren();
      nodeById = new Map(); labelNodes = new Map(); badgeNodes = new Map(); seaIcons = [];
      freeTint = new Map();
      (sc.groups || []).forEach((g, i) => g.members.forEach(m => freeTint.set(m, FREE_ZONES[i % FREE_ZONES.length])));

      // Ponti marittimi
      for (const [a, b] of (sc.sea || [])) {
        const ta = sc.territories.find(t => t.id === a), tb = sc.territories.find(t => t.id === b);
        if (!ta || !tb) continue;
        const x1 = ta.label[0], y1 = ta.label[1], x2 = tb.label[0], y2 = tb.label[1];
        gSea.append(el('line', { x1, y1, x2, y2, class: 'sea-link' }));
        const icon = el('text', { x: (x1 + x2) / 2, y: (y1 + y2) / 2, class: 'sea-icon', fill: '#e2b765' });
        icon.textContent = '⛵';
        gSea.append(icon);
        seaIcons.push(icon);
      }

      for (const t of sc.territories) {
        const path = el('path', {
          d: t.d, class: 'terr', 'data-id': t.id,
          fill: FREE_HEX,
          stroke: sc.level === 'comuni' ? 'rgba(235,196,124,.62)' : 'rgba(235,196,124,.36)',
          'stroke-linejoin': 'round'
        });
        const tip = el('title', {});
        tip.textContent = t.name;
        path.append(tip);
        gTerr.append(path);
        nodeById.set(t.id, path);

        const label = el('text', { x: t.label[0], y: t.label[1], class: 'terr-label', 'data-id': t.id });
        label.textContent = sc.level === 'comuni' ? t.name : t.name;
        gLabel.append(label);
        labelNodes.set(t.id, label);

        const g = el('g', { class: 'army-badge', style: 'display:none' });
        const circle = el('circle', { r: 10, fill: '#0b1322' });
        const text = el('text', {});
        g.append(circle, text);
        gBadge.append(g);
        badgeNodes.set(t.id, { g, circle, text });
      }
      // Z-order: piccoli territori sopra i grandi per essere cliccabili
      const sorted = sc.territories.slice().sort((a, b) => b.area - a.area);
      for (const t of sorted) gTerr.append(nodeById.get(t.id));
      fitBase();
      applyViewBox();
    }

    function setState(st, highlights) {
      state = st;
      if (highlights) hl = highlights;
      if (!scope || !state) return;
      const targets = new Set(hl.targets || []);
      const friends = new Set(hl.friends || []);
      const dim = new Set(hl.dim || []);
      for (const t of scope.territories) {
        const owner = state.owner[t.id];
        const path = nodeById.get(t.id);
        path.setAttribute('fill', owner === null ? (freeTint.get(t.id) || FREE_HEX) : colorOf(state, owner));
        path.setAttribute('fill-opacity', owner === null ? '.95' : '.92');
        path.classList.toggle('sel', hl.sel === t.id);
        path.classList.toggle('target', targets.has(t.id));
        path.classList.toggle('friend', friends.has(t.id));
        path.classList.toggle('dim', dim.has(t.id));

        const badge = badgeNodes.get(t.id);
        const n = state.armies[t.id] || 0;
        if (owner !== null && n > 0) {
          badge.g.style.display = '';
          badge.circle.setAttribute('fill', '#0b1322');
          badge.circle.setAttribute('stroke', colorOf(state, owner));
          badge.text.textContent = n > 999 ? (n / 1000).toFixed(1) + 'k' : String(n);
        } else {
          badge.g.style.display = 'none';
        }
      }
      applyViewBox();
    }

    function zoomBy(factor, cx, cy) {
      const c = cx === undefined ? vb[0] + vb[2] / 2 : cx;
      const d = cy === undefined ? vb[1] + vb[3] / 2 : cy;
      const maxW = base[2] * 1.35, minW = base[2] / 9;
      const newW = Math.min(maxW, Math.max(minW, vb[2] / factor));
      const ratio = newW / vb[2];
      const nx = c - (c - vb[0]) * ratio;
      const ny = d - (d - vb[1]) * ratio;
      vb = [nx, ny, newW, vb[3] * ratio];
      clamp();
      applyViewBox();
    }
    function clamp() {
      const padX = base[2] * 0.3, padY = base[3] * 0.3;
      vb[0] = Math.min(base[0] + base[2] - vb[2] * 0.12, Math.max(base[0] - vb[2] * 0.12, vb[0]));
      vb[1] = Math.min(base[1] + base[3] - vb[3] * 0.12, Math.max(base[1] - vb[3] * 0.12, vb[1]));
      if (vb[2] > base[2] + padX) vb[0] = base[0] - (vb[2] - base[2]) / 2;
      if (vb[3] > base[3] + padY) vb[1] = base[1] - (vb[3] - base[3]) / 2;
    }
    function fit() { fitBase(); applyViewBox(); }
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => {
        if (!scope) return;
        const atFit = Math.abs(vb[2] - base[2]) < base[2] * 0.002;
        if (atFit) { fitBase(); applyViewBox(); }
      }).observe(svg);
    }
    function focus(id) {
      const t = scope && scope.territories.find(x => x.id === id);
      if (!t) return;
      vb[0] = t.label[0] - vb[2] / 2;
      vb[1] = t.label[1] - vb[3] / 2;
      clamp(); applyViewBox();
    }

    // Interazione mouse / touch
    let dragging = false, dragMoved = false, lastX = 0, lastY = 0, downAt = 0;
    function clientToData(clientX, clientY) {
      const pt = svg.createSVGPoint();
      pt.x = clientX; pt.y = clientY;
      const m = svg.getScreenCTM();
      return m ? pt.matrixTransform(m.inverse()) : { x: 0, y: 0 };
    }
    svg.addEventListener('pointerdown', e => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      dragging = true; dragMoved = false;
      lastX = e.clientX; lastY = e.clientY; downAt = Date.now();
      svg.classList.add('panning');
      svg.setPointerCapture(e.pointerId);
    });
    svg.addEventListener('pointermove', e => {
      if (!dragging) return;
      const dx = e.clientX - lastX, dy = e.clientY - lastY;
      if (Math.abs(dx) + Math.abs(dy) > 6) dragMoved = true;
      const rect = svg.getBoundingClientRect();
      const sx = vb[2] / Math.max(1, rect.width), sy = vb[3] / Math.max(1, rect.height);
      vb[0] -= dx * sx; vb[1] -= dy * sy;
      clamp(); applyViewBox();
      lastX = e.clientX; lastY = e.clientY;
    });
    svg.addEventListener('pointerup', e => {
      dragging = false;
      svg.classList.remove('panning');
      try { svg.releasePointerCapture(e.pointerId); } catch (_) {}
      if (!dragMoved && Date.now() - downAt < 600 && onTerrClick) {
        // Con pointer capture il «click» verrebbe rispedito all'SVG: si usa
        // l'hit-test sotto il dito/puntatore per trovare il territorio toccato.
        const hit = document.elementFromPoint(e.clientX, e.clientY);
        const terr = hit && hit.closest ? hit.closest('.terr') : null;
        onTerrClick(terr ? terr.getAttribute('data-id') : null);
      }
      setTimeout(() => { dragMoved = false; }, 30);
    });
    svg.addEventListener('pointercancel', () => {
      dragging = false; dragMoved = false;
      svg.classList.remove('panning');
    });
    svg.addEventListener('wheel', e => {
      e.preventDefault();
      const p = clientToData(e.clientX, e.clientY);
      zoomBy(e.deltaY < 0 ? 1.18 : 1 / 1.18, p.x, p.y);
    }, { passive: false });

    return { setScope, setState, setHighlights: h => setState(state, h), zoomBy, fit, focus, getScope: () => scope };
  }

  root.RisikoMap = { createMap };
})(window);
