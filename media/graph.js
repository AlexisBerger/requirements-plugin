// Graphe de traçabilité — webview (canvas + disposition par forces, sans dépendance)
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const $ = id => document.getElementById(id);
  const canvas = $('canvas'), ctx = canvas.getContext('2d'), wrap = $('canvasWrap');
  const PALETTE = ['#4e79a7', '#f28e2b', '#59a14f', '#e15759', '#b07aa1', '#76b7b2', '#edc948', '#ff9da7', '#9c755f', '#17becf', '#bcbd22', '#8c6bb1'];

  const saved = vscode.getState() || {};
  let DATA = { specs: [], nodes: [], edges: [] };
  let OUT = [], IN = [];                 // adjacence (indices de nœuds)
  let STALE = new Set();
  let FILTER = null;                     // Set des uid retenus par le filtre par attributs (null = aucun filtre)
  let FILTER_EXPR = '';
  /** Le nœud i passe-t-il le filtre par attributs ? (les références introuvables suivent leurs citants) */
  const passes = i => !FILTER || DATA.nodes[i].s === -1 || FILTER.has(DATA.nodes[i].u);                 // liens « a>b » citant une ancienne version de b
  const pos = new Map();                 // clé → {x, y} conservée entre les reconstructions
  let hidden = new Set(saved.hidden || []);  // clés des documents masqués
  let mode = saved.mode || 'req';
  let selected = null;                   // clé du nœud sélectionné
  let hover = null;
  let view = { x: 0, y: 0, k: 1 };
  let sim = { nodes: [], edges: [], byKey: new Map(), alpha: 0 };
  let firstFit = true, needsFit = false, ticks = 0;
  let indexing = false;

  const ui = {
    mode: $('mode'), search: $('search'), ids: $('ids'), focusMode: $('focusMode'), depth: $('depth'), direction: $('direction'),
    showUnresolved: $('showUnresolved'), hideIsolated: $('hideIsolated'), labels: $('labels'), legend: $('legend'),
    status: $('status'), tooltip: $('tooltip'), details: $('details')
  };
  ui.mode.value = mode;
  ui.focusMode.checked = !!saved.focusMode;
  ui.depth.value = saved.depth || 2;
  ui.direction.value = saved.direction || 'both';
  ui.hideIsolated.checked = !!saved.hideIsolated;
  ui.labels.checked = saved.labels !== false;
  if (saved.showUnresolved !== undefined) ui.showUnresolved.checked = saved.showUnresolved;

  function persist() {
    vscode.setState({
      mode, hidden: [...hidden], focusMode: ui.focusMode.checked, depth: +ui.depth.value, direction: ui.direction.value,
      hideIsolated: ui.hideIsolated.checked, labels: ui.labels.checked, showUnresolved: ui.showUnresolved.checked
    });
  }

  // ---------------------------------------------------------------- thème
  let theme = {};
  function readTheme() {
    const cs = getComputedStyle(document.body);
    const v = (n, d) => (cs.getPropertyValue(n) || '').trim() || d;
    theme = {
      fg: v('--vscode-editor-foreground', '#cccccc'),
      bg: v('--vscode-editor-background', '#1e1e1e'),
      muted: v('--vscode-descriptionForeground', '#999999'),
      out: v('--vscode-charts-blue', '#3794ff'),
      in: v('--vscode-charts-orange', '#d18616'),
      warn: v('--vscode-editorWarning-foreground', '#cca700'),
      focus: v('--vscode-focusBorder', '#007fd4'),
      font: v('--vscode-font-family', 'sans-serif')
    };
  }
  readTheme();
  new MutationObserver(() => { readTheme(); draw(); }).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  const specColor = s => s < 0 ? theme.warn : PALETTE[s % PALETTE.length];
  const specKeyOf = s => (DATA.specs[s] || {}).key;
  const nodeVisibleBySpec = n => n.s === -1 ? ui.showUnresolved.checked : !hidden.has(specKeyOf(n.s));

  // ---------------------------------------------------------------- données
  window.addEventListener('message', e => {
    const msg = e.data;
    if (msg.type === 'data') {
      DATA = msg.data;
      indexing = msg.indexing;
      FILTER = msg.filter ? new Set(msg.filter.uids) : null;
      FILTER_EXPR = msg.filter ? msg.filter.expr : '';
      renderFilterChip();
      if (saved.showUnresolved === undefined && msg.showUnresolved !== undefined) ui.showUnresolved.checked = msg.showUnresolved;
      OUT = DATA.nodes.map(() => []); IN = DATA.nodes.map(() => []);
      STALE = new Set();
      for (const [a, b, st] of DATA.edges) { OUT[a].push(b); IN[b].push(a); if (st) STALE.add(a + '>' + b); }
      const known = new Set(DATA.specs.map(s => s.key));
      hidden = new Set([...hidden].filter(k => known.has(k)));
      if (selected && !findKey(selected)) selected = null;
      ui.ids.innerHTML = DATA.nodes.filter(n => n.s >= 0).slice(0, 5000).map(n => `<option value="${esc(n.id)}">${esc(n.t || '')}</option>`).join('');
      rebuild(true);
      renderLegend();
      renderDetails();
    } else if (msg.type === 'focus') {
      if (msg.uid) focusNode(msg.uid);
      else if (msg.specKey) focusSpec(msg.specKey);
    }
  });

  function findKey(key) {
    if (key.startsWith('doc:')) return DATA.specs.some(s => 'doc:' + s.key === key);
    return DATA.nodes.some(n => n.u === key);
  }
  const nodeIndex = uid => DATA.nodes.findIndex(n => n.u === uid);

  // ---------------------------------------------------------------- construction du graphe visible
  function rebuild(keepAlpha) {
    const nodes = [], edges = [];
    if (mode === 'doc') {
      DATA.specs.forEach((s, i) => {
        if (hidden.has(s.key)) return;
        const n = FILTER ? DATA.nodes.filter(x => x.s === i && FILTER.has(x.u)).length : s.n;
        if (FILTER && !n) return;
        nodes.push({ key: 'doc:' + s.key, label: s.name.split(/[\\/]/).pop(), spec: i, r: 12 + Math.sqrt(n) * 2.2, count: n });
      });
      const has = new Set(nodes.map(n => n.key));
      const agg = new Map();
      let unresolved = 0;
      for (const [a, b] of DATA.edges) {
        if (!passes(a) || !passes(b)) continue;
        const na = DATA.nodes[a], nb = DATA.nodes[b];
        if (nb.s === -1) { unresolved++; continue; }
        if (na.s === nb.s) continue;
        const k = na.s + '>' + nb.s;
        agg.set(k, (agg.get(k) || 0) + 1);
      }
      for (const [k, w] of agg) {
        const [a, b] = k.split('>').map(Number);
        const ka = 'doc:' + DATA.specs[a].key, kb = 'doc:' + DATA.specs[b].key;
        if (has.has(ka) && has.has(kb)) edges.push({ s: ka, t: kb, w, cross: true });
      }
      if (unresolved && ui.showUnresolved.checked) {
        nodes.push({ key: 'doc:#unresolved', label: 'Introuvables', spec: -1, r: 10 + Math.sqrt(unresolved) * 2, count: unresolved, dangling: true });
        const per = new Map();
        for (const [a, b] of DATA.edges) if (DATA.nodes[b].s === -1 && passes(a)) per.set(DATA.nodes[a].s, (per.get(DATA.nodes[a].s) || 0) + 1);
        for (const [s, w] of per) if (has.has('doc:' + DATA.specs[s].key)) edges.push({ s: 'doc:' + DATA.specs[s].key, t: 'doc:#unresolved', w, cross: true });
      }
    } else {
      let vis = new Set();
      DATA.nodes.forEach((n, i) => { if (nodeVisibleBySpec(n) && passes(i)) vis.add(i); });
      // Filtre actif : une référence introuvable n'est gardée que si une exigence retenue la cite
      if (FILTER) for (const i of [...vis]) if (DATA.nodes[i].s === -1 && !IN[i].some(j => vis.has(j))) vis.delete(i);
      const selIdx = selected ? nodeIndex(selected) : -1;
      if (ui.focusMode.checked && selIdx >= 0) {
        const depth = Math.max(1, +ui.depth.value || 1), dir = ui.direction.value;
        const reached = new Set([selIdx]);
        let frontier = [selIdx];
        for (let d = 0; d < depth && frontier.length; d++) {
          const next = [];
          for (const i of frontier) {
            const nb = dir === 'out' ? OUT[i] : dir === 'in' ? IN[i] : OUT[i].concat(IN[i]);
            for (const j of nb) if (!reached.has(j) && (vis.has(j) || DATA.nodes[j].s === -1 && ui.showUnresolved.checked)) { reached.add(j); next.push(j); }
          }
          frontier = next;
        }
        vis = reached;
      }
      if (ui.hideIsolated.checked) {
        const linked = new Set();
        for (const [a, b] of DATA.edges) if (vis.has(a) && vis.has(b)) { linked.add(a); linked.add(b); }
        if (selIdx >= 0) linked.add(selIdx);
        vis = new Set([...vis].filter(i => linked.has(i)));
      }
      for (const i of vis) {
        const n = DATA.nodes[i];
        const deg = OUT[i].length + IN[i].length;
        nodes.push({ key: n.u, idx: i, label: n.v ? n.id + '/' + n.v : n.id, spec: n.s, r: 5 + Math.min(9, Math.sqrt(deg) * 1.7), dangling: !!n.d });
      }
      for (const [a, b, st] of DATA.edges) {
        if (vis.has(a) && vis.has(b)) edges.push({ s: DATA.nodes[a].u, t: DATA.nodes[b].u, w: 1, cross: DATA.nodes[a].s !== DATA.nodes[b].s, stale: !!st });
      }
    }

    // Positions initiales : documents répartis sur un cercle, exigences autour du centre de leur document
    const specsShown = [...new Set(nodes.map(n => n.spec).filter(s => s >= 0))];
    const m = specsShown.length;
    const R = m > 1 ? Math.max(260, 70 * m + Math.sqrt(nodes.length) * 12) : 0;
    const centers = new Map();
    specsShown.forEach((s, k) => centers.set(s, { x: R * Math.cos(2 * Math.PI * k / m - Math.PI / 2), y: R * Math.sin(2 * Math.PI * k / m - Math.PI / 2) }));
    const byKey = new Map();
    for (const n of nodes) {
      const p = pos.get(n.key);
      const c = centers.get(n.spec) || { x: 0, y: 0 };
      n.cx = c.x; n.cy = c.y;
      if (p) { n.x = p.x; n.y = p.y; }
      else {
        const a = Math.random() * 2 * Math.PI, d = Math.random() * 40 + 10;
        n.x = c.x + Math.cos(a) * d; n.y = c.y + Math.sin(a) * d;
        n.fresh = true;
      }
      n.vx = 0; n.vy = 0;
      byKey.set(n.key, n);
    }
    // Les nœuds « introuvables » démarrent près de l'exigence qui les cite
    for (const e of edges) {
      const t = byKey.get(e.t), s = byKey.get(e.s);
      if (t && s && t.spec === -1 && t.fresh) { t.x = s.x + 20; t.y = s.y + 20; t.cx = s.cx; t.cy = s.cy; }
    }
    for (const e of edges) { e.src = byKey.get(e.s); e.tgt = byKey.get(e.t); }
    const fresh = nodes.filter(n => n.fresh).length;
    sim = { nodes, edges, byKey, alpha: fresh ? 1 : keepAlpha ? Math.max(sim.alpha, 0.3) : 0.5 };
    ticks = 0;
    if (fresh > nodes.length / 2) needsFit = true;
    updateStatus();
    kick();
  }

  // ---------------------------------------------------------------- disposition par forces
  function tick() {
    const { nodes, edges } = sim;
    const a = sim.alpha;
    const docMode = mode === 'doc';
    const charge = docMode ? 9000 : 700;
    const n = nodes.length;
    // Répulsion : exacte jusqu'à 700 nœuds, sinon grille spatiale
    if (n <= 700) {
      for (let i = 0; i < n; i++) {
        const p = nodes[i];
        for (let j = i + 1; j < n; j++) {
          const q = nodes[j];
          let dx = q.x - p.x, dy = q.y - p.y, d2 = dx * dx + dy * dy;
          if (d2 < 0.01) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; d2 = 0.5; }
          if (d2 > 250000) continue;
          const f = charge * a / d2, d = Math.sqrt(d2);
          const fx = dx / d * f, fy = dy / d * f;
          p.vx -= fx; p.vy -= fy; q.vx += fx; q.vy += fy;
        }
      }
    } else {
      const cell = 160, grid = new Map();
      for (const p of nodes) {
        const k = Math.floor(p.x / cell) + ',' + Math.floor(p.y / cell);
        (grid.get(k) || grid.set(k, []).get(k)).push(p);
      }
      for (const p of nodes) {
        const gx = Math.floor(p.x / cell), gy = Math.floor(p.y / cell);
        for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) {
          const list = grid.get((gx + ox) + ',' + (gy + oy));
          if (!list) continue;
          for (const q of list) {
            if (q === p) continue;
            let dx = q.x - p.x, dy = q.y - p.y, d2 = dx * dx + dy * dy;
            if (d2 < 0.01) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; d2 = 0.5; }
            const f = charge * a / d2 / 2, d = Math.sqrt(d2);
            p.vx -= dx / d * f; p.vy -= dy / d * f;
          }
        }
      }
    }
    // Ressorts sur les liens
    for (const e of edges) {
      const p = e.src, q = e.tgt;
      if (!p || !q) continue;
      const dx = q.x - p.x, dy = q.y - p.y, d = Math.sqrt(dx * dx + dy * dy) || 1;
      const L = docMode ? 260 : e.cross ? 180 : 60;
      const k = (docMode ? 0.02 : e.cross ? 0.008 : 0.05) * a;
      const f = (d - L) * k;
      const fx = dx / d * f, fy = dy / d * f;
      p.vx += fx; p.vy += fy; q.vx -= fx; q.vy -= fy;
    }
    // Attraction vers le centre du document + gravité
    for (const p of nodes) {
      if (!docMode) { p.vx += (p.cx - p.x) * 0.03 * a; p.vy += (p.cy - p.y) * 0.03 * a; }
      p.vx -= p.x * 0.002 * a; p.vy -= p.y * 0.002 * a;
    }
    for (const p of nodes) {
      if (p === drag.node) { p.vx = p.vy = 0; continue; }
      p.vx *= 0.6; p.vy *= 0.6;
      const v = Math.hypot(p.vx, p.vy);
      if (v > 40) { p.vx *= 40 / v; p.vy *= 40 / v; }
      p.x += p.vx; p.y += p.vy;
      pos.set(p.key, { x: p.x, y: p.y });
    }
    sim.alpha *= 0.985;
    ticks++;
  }

  let raf = 0;
  function kick() { if (!raf) raf = requestAnimationFrame(loop); }
  function loop() {
    raf = 0;
    if (sim.alpha > 0.004) {
      const steps = sim.nodes.length > 800 ? 1 : 3;
      for (let s = 0; s < steps && sim.alpha > 0.004; s++) tick();
      if (needsFit && (ticks > 120 || sim.alpha < 0.05)) { fit(); needsFit = false; firstFit = false; }
      draw();
      kick();
    } else {
      if (needsFit) { fit(); needsFit = false; }
      draw();
    }
  }

  // ---------------------------------------------------------------- rendu
  function resize() {
    const dpr = window.devicePixelRatio || 1;
    const r = wrap.getBoundingClientRect();
    canvas.width = Math.max(1, r.width * dpr); canvas.height = Math.max(1, r.height * dpr);
    canvas.style.width = r.width + 'px'; canvas.style.height = r.height + 'px';
    draw();
  }
  new ResizeObserver(resize).observe(wrap);

  function neighborhood(key) {
    const out = new Set(), inc = new Set();
    if (!key) return { out, inc };
    for (const e of sim.edges) {
      if (e.s === key) out.add(e.t);
      if (e.t === key) inc.add(e.s);
    }
    return { out, inc };
  }

  function draw() {
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr * view.k, 0, 0, dpr * view.k, dpr * view.x, dpr * view.y);
    const k = view.k;
    const focusKey = selected && sim.byKey.has(selected) ? selected : null;
    const nb = neighborhood(focusKey);
    const hv = hover && hover !== focusKey ? neighborhood(hover) : null;
    const dimOthers = !!focusKey;
    const docMode = mode === 'doc';

    // Liens
    for (const e of sim.edges) {
      const p = e.src, q = e.tgt;
      if (!p || !q) continue;
      let color = theme.fg, alpha = e.cross ? 0.45 : 0.25, width = (e.cross ? 1.6 : 1) / Math.sqrt(k);
      if (docMode) width = (1 + Math.log2(1 + e.w) * 1.5) / Math.sqrt(k);
      if (focusKey) {
        if (e.s === focusKey) { color = theme.out; alpha = 0.95; width *= 2; }
        else if (e.t === focusKey) { color = theme.in; alpha = 0.95; width *= 2; }
        else alpha = 0.07;
      }
      if (hv && (e.s === hover || e.t === hover)) { alpha = Math.max(alpha, 0.8); width = Math.max(width, 1.8 / Math.sqrt(k)); }
      if (e.stale) { color = theme.warn; alpha = Math.max(alpha, focusKey && e.s !== focusKey && e.t !== focusKey ? 0.15 : 0.85); }
      if (q.dangling) ctx.setLineDash([4 / k, 3 / k]); else if (e.stale) ctx.setLineDash([6 / k, 3 / k]); else ctx.setLineDash([]);
      ctx.strokeStyle = color; ctx.fillStyle = color; ctx.globalAlpha = alpha; ctx.lineWidth = width;
      const dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy) || 1, ux = dx / d, uy = dy / d;
      const ex = q.x - ux * (q.r + 2), ey = q.y - uy * (q.r + 2);
      ctx.beginPath(); ctx.moveTo(p.x + ux * p.r, p.y + uy * p.r); ctx.lineTo(ex, ey); ctx.stroke();
      const ah = Math.max(5, 7 / Math.sqrt(k)) * (docMode ? 1.6 : 1);
      ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(ex, ey);
      ctx.lineTo(ex - ux * ah - uy * ah * 0.5, ey - uy * ah + ux * ah * 0.5);
      ctx.lineTo(ex - ux * ah + uy * ah * 0.5, ey - uy * ah - ux * ah * 0.5);
      ctx.closePath(); ctx.fill();
      if (docMode && (!focusKey || e.s === focusKey || e.t === focusKey)) {
        ctx.globalAlpha = 1; ctx.fillStyle = theme.fg;
        ctx.font = `${11 / k}px ${theme.font}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        const mx = (p.x + q.x) / 2 + uy * 10 / k, my = (p.y + q.y) / 2 - ux * 10 / k;
        ctx.fillText(String(e.w), mx, my);
      }
    }
    ctx.setLineDash([]);

    // Nœuds
    const showLabels = ui.labels.checked;
    for (const n of sim.nodes) {
      const isSel = n.key === focusKey, isNb = nb.out.has(n.key) || nb.inc.has(n.key);
      ctx.globalAlpha = dimOthers && !isSel && !isNb ? 0.18 : 1;
      ctx.beginPath(); ctx.arc(n.x, n.y, n.r, 0, 2 * Math.PI);
      if (n.dangling) {
        ctx.fillStyle = theme.bg; ctx.fill();
        ctx.setLineDash([3 / k, 2 / k]); ctx.strokeStyle = theme.warn; ctx.lineWidth = 1.5 / k; ctx.stroke(); ctx.setLineDash([]);
      } else {
        ctx.fillStyle = specColor(n.spec); ctx.fill();
        ctx.strokeStyle = theme.bg; ctx.lineWidth = 1 / k; ctx.stroke();
      }
      if (isSel || n.key === hover) {
        ctx.beginPath(); ctx.arc(n.x, n.y, n.r + 3 / k, 0, 2 * Math.PI);
        ctx.strokeStyle = isSel ? theme.focus : theme.fg; ctx.lineWidth = 2 / k; ctx.stroke();
      }
      const labelIt = docMode || (showLabels && (k > 0.65 || isSel || isNb || n.key === hover)) || n.key === hover;
      if (labelIt) {
        ctx.fillStyle = theme.fg;
        if (docMode) {
          ctx.font = `bold ${12 / k}px ${theme.font}`; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
          ctx.fillText(n.label, n.x, n.y + n.r + 4 / k);
          ctx.font = `${10 / k}px ${theme.font}`; ctx.fillStyle = theme.muted;
          ctx.fillText(`${n.count} ${n.dangling ? 'réf.' : 'exig.'}`, n.x, n.y + n.r + 18 / k);
        } else {
          ctx.font = `${(isSel ? 12 : 10.5) / k}px ${theme.font}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
          ctx.fillText(n.label, n.x + n.r + 3 / k, n.y);
        }
      }
    }
    ctx.globalAlpha = 1;
  }

  function fit() {
    const ns = sim.nodes;
    const r = wrap.getBoundingClientRect();
    if (!ns.length || !r.width) { view = { x: r.width / 2, y: r.height / 2, k: 1 }; return; }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of ns) { x0 = Math.min(x0, n.x - n.r); y0 = Math.min(y0, n.y - n.r); x1 = Math.max(x1, n.x + n.r + 60); y1 = Math.max(y1, n.y + n.r + 20); }
    // Laisse la place à la légende (en haut à gauche) si elle est assez large
    const lw = ui.legend.offsetWidth && r.width > 700 ? ui.legend.offsetWidth + 16 : 0;
    const w = r.width - lw;
    const k = Math.min(2.2, Math.max(0.05, Math.min((w - 40) / (x1 - x0 || 1), (r.height - 40) / (y1 - y0 || 1))));
    view = { k, x: lw + w / 2 - (x0 + x1) / 2 * k, y: r.height / 2 - (y0 + y1) / 2 * k };
    draw();
  }

  function centerOn(n, zoom) {
    const r = wrap.getBoundingClientRect();
    const k = zoom ? Math.max(view.k, 1.1) : view.k;
    view = { k, x: r.width / 2 - n.x * k, y: r.height / 2 - n.y * k };
    draw();
  }

  // ---------------------------------------------------------------- interactions
  const drag = { node: null, pan: false, sx: 0, sy: 0, moved: false, vx: 0, vy: 0 };
  const toWorld = (ev) => {
    const r = canvas.getBoundingClientRect();
    return { x: (ev.clientX - r.left - view.x) / view.k, y: (ev.clientY - r.top - view.y) / view.k };
  };
  function hit(ev) {
    const w = toWorld(ev);
    let best = null, bd = Infinity;
    for (const n of sim.nodes) {
      const d = Math.hypot(n.x - w.x, n.y - w.y);
      if (d < n.r + 4 / view.k && d < bd) { best = n; bd = d; }
    }
    return best;
  }

  canvas.addEventListener('mousedown', ev => {
    const n = hit(ev);
    drag.sx = ev.clientX; drag.sy = ev.clientY; drag.moved = false;
    if (n) { drag.node = n; } else { drag.pan = true; drag.vx = view.x; drag.vy = view.y; }
  });
  window.addEventListener('mousemove', ev => {
    if (drag.node || drag.pan) {
      if (Math.hypot(ev.clientX - drag.sx, ev.clientY - drag.sy) > 3) drag.moved = true;
      if (drag.node && drag.moved) {
        const w = toWorld(ev);
        drag.node.x = w.x; drag.node.y = w.y; pos.set(drag.node.key, w);
        sim.alpha = Math.max(sim.alpha, 0.15); kick();
      } else if (drag.pan) {
        view.x = drag.vx + ev.clientX - drag.sx; view.y = drag.vy + ev.clientY - drag.sy; draw();
      }
      return;
    }
    if (ev.target !== canvas) return;
    const n = hit(ev);
    const key = n ? n.key : null;
    canvas.style.cursor = n ? 'pointer' : 'grab';
    if (key !== hover) { hover = key; draw(); }
    if (n) showTooltip(n, ev); else ui.tooltip.hidden = true;
  });
  window.addEventListener('mouseup', ev => {
    const wasDrag = drag.moved, n = drag.node, panned = drag.pan;
    drag.node = null; drag.pan = false;
    if (wasDrag) return;
    if (n) select(n.key);
    else if (panned && ev.target === canvas) select(null);
  });
  canvas.addEventListener('dblclick', ev => {
    const n = hit(ev);
    if (!n) return;
    if (mode === 'doc') {
      if (n.spec < 0) return;
      // Bascule en vue « exigences » limitée à ce document et aux documents liés
      const key = DATA.specs[n.spec].key;
      const linked = new Set([key]);
      for (const e of sim.edges) { if (e.s === n.key) linked.add(e.t.slice(4)); if (e.t === n.key) linked.add(e.s.slice(4)); }
      hidden = new Set(DATA.specs.map(s => s.key).filter(k => !linked.has(k)));
      setMode('req'); needsFit = true;
    } else if (!n.dangling) {
      vscode.postMessage({ type: 'open', uid: n.key });
    }
  });
  canvas.addEventListener('wheel', ev => {
    ev.preventDefault();
    const r = canvas.getBoundingClientRect();
    const mx = ev.clientX - r.left, my = ev.clientY - r.top;
    const f = Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0015));
    const k = Math.min(6, Math.max(0.03, view.k * f));
    view.x = mx - (mx - view.x) * (k / view.k); view.y = my - (my - view.y) * (k / view.k); view.k = k;
    draw();
  }, { passive: false });
  canvas.addEventListener('mouseleave', () => { ui.tooltip.hidden = true; if (hover) { hover = null; draw(); } });
  window.addEventListener('keydown', ev => {
    if (ev.target instanceof HTMLInputElement) return;
    if (ev.key === 'f' || ev.key === 'F') fit();
    if (ev.key === 'Escape') select(null);
  });

  function showTooltip(n, ev) {
    const r = wrap.getBoundingClientRect();
    let html;
    if (mode === 'doc') html = `<b>${esc(n.label)}</b><br>${n.count} ${n.dangling ? 'référence(s) introuvable(s)' : 'exigence(s)'}`;
    else {
      const d = DATA.nodes[n.idx];
      html = `<b>${esc(d.id)}${d.v ? '/' + esc(d.v) : ''}</b> ${esc(d.t || '')}<br><span class="muted">${d.s >= 0 ? esc(DATA.specs[d.s].name) : 'référence introuvable'}</span>`;
    }
    ui.tooltip.innerHTML = html;
    ui.tooltip.hidden = false;
    ui.tooltip.style.left = Math.min(ev.clientX - r.left + 14, r.width - 260) + 'px';
    ui.tooltip.style.top = (ev.clientY - r.top + 14) + 'px';
  }

  function select(key) {
    selected = key;
    if (ui.focusMode.checked && mode === 'req') rebuild(true);
    renderDetails();
    draw();
  }

  function setMode(m) {
    mode = m; ui.mode.value = m;
    selected = null;
    persist(); rebuild(false); renderLegend(); renderDetails();
  }

  function focusNode(uid) {
    const i = nodeIndex(uid);
    if (i < 0) return;
    const sk = specKeyOf(DATA.nodes[i].s);
    if (sk && hidden.has(sk)) hidden.delete(sk);
    if (mode !== 'req') { mode = 'req'; ui.mode.value = 'req'; }
    selected = uid;
    rebuild(true); renderLegend(); renderDetails();
    const n = sim.byKey.get(uid);
    if (n) { needsFit = false; setTimeout(() => centerOn(n, true), ui.focusMode.checked ? 600 : 50); }
    persist();
  }

  function focusSpec(key) {
    const idx = DATA.specs.findIndex(s => s.key === key);
    if (idx < 0) return;
    const linked = new Set([idx]);
    for (const [a, b] of DATA.edges) {
      const sa = DATA.nodes[a].s, sb = DATA.nodes[b].s;
      if (sa === idx && sb >= 0) linked.add(sb);
      if (sb === idx && sa >= 0) linked.add(sa);
    }
    hidden = new Set(DATA.specs.filter((s, i) => !linked.has(i)).map(s => s.key));
    selected = null;
    mode = 'req'; ui.mode.value = 'req';
    needsFit = true;
    persist(); rebuild(false); renderLegend(); renderDetails();
  }

  // ---------------------------------------------------------------- barre d'outils
  ui.mode.addEventListener('change', () => setMode(ui.mode.value));
  for (const el of [ui.focusMode, ui.depth, ui.direction, ui.showUnresolved, ui.hideIsolated]) {
    el.addEventListener('change', () => { persist(); rebuild(true); if (ui.focusMode.checked) needsFit = true; });
  }
  ui.labels.addEventListener('change', () => { persist(); draw(); });
  $('fit').addEventListener('click', fit);
  $('filterBtn').addEventListener('click', () => vscode.postMessage({ type: 'filterAttributes' }));
  function renderFilterChip() {
    const chip = $('filterChip');
    chip.hidden = !FILTER;
    if (!FILTER) return;
    chip.innerHTML = `<span class="chip-text" title="${esc(FILTER_EXPR)}">${esc(FILTER_EXPR)}</span> <span class="muted">(${FILTER.size})</span> <a href="#" id="clearFilter" title="Effacer le filtre">✕</a>`;
    $('clearFilter').addEventListener('click', e => { e.preventDefault(); vscode.postMessage({ type: 'clearFilter' }); });
  }
  $('relayout').addEventListener('click', () => { for (const n of sim.nodes) pos.delete(n.key); needsFit = true; rebuild(false); });
  ui.search.addEventListener('keydown', ev => {
    if (ev.key !== 'Enter') return;
    const q = ui.search.value.trim().toLowerCase();
    if (!q) return;
    let n = DATA.nodes.find(x => x.id.toLowerCase() === q && x.s >= 0)
      || DATA.nodes.find(x => x.s >= 0 && x.id.toLowerCase().includes(q))
      || DATA.nodes.find(x => x.s >= 0 && (x.t || '').toLowerCase().includes(q));
    if (n) focusNode(n.u); else ui.search.classList.add('notfound');
  });
  ui.search.addEventListener('input', () => ui.search.classList.remove('notfound'));
  ui.search.addEventListener('change', () => {
    const n = DATA.nodes.find(x => x.id === ui.search.value && x.s >= 0);
    if (n) focusNode(n.u);
  });

  $('exportPng').addEventListener('click', () => {
    // Fond opaque pour l'export
    const c = document.createElement('canvas');
    c.width = canvas.width; c.height = canvas.height;
    const x = c.getContext('2d');
    x.fillStyle = theme.bg; x.fillRect(0, 0, c.width, c.height); x.drawImage(canvas, 0, 0);
    vscode.postMessage({ type: 'export', format: 'png', content: c.toDataURL('image/png') });
  });
  $('exportSvg').addEventListener('click', () => vscode.postMessage({ type: 'export', format: 'svg', content: toSvg() }));

  function toSvg() {
    const ns = sim.nodes;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of ns) { x0 = Math.min(x0, n.x - n.r - 10); y0 = Math.min(y0, n.y - n.r - 10); x1 = Math.max(x1, n.x + n.r + 120); y1 = Math.max(y1, n.y + n.r + 30); }
    if (!ns.length) { x0 = y0 = 0; x1 = y1 = 100; }
    const out = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x0} ${y0} ${x1 - x0} ${y1 - y0}" font-family="sans-serif">`,
      `<defs><marker id="a" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" fill="#888"/></marker></defs>`,
      `<rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" fill="#ffffff"/>`];
    for (const e of sim.edges) {
      const p = e.src, q = e.tgt; if (!p || !q) continue;
      const d = Math.hypot(q.x - p.x, q.y - p.y) || 1, ux = (q.x - p.x) / d, uy = (q.y - p.y) / d;
      out.push(`<line x1="${(p.x + ux * p.r).toFixed(1)}" y1="${(p.y + uy * p.r).toFixed(1)}" x2="${(q.x - ux * (q.r + 2)).toFixed(1)}" y2="${(q.y - uy * (q.r + 2)).toFixed(1)}" stroke="#888" stroke-width="${e.cross ? 1.6 : 1}"${q.dangling ? ' stroke-dasharray="4 3"' : ''} marker-end="url(#a)"/>`);
    }
    for (const n of ns) {
      const fill = n.dangling ? '#ffffff' : specColor(n.spec);
      out.push(`<circle cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="${n.r.toFixed(1)}" fill="${fill}" stroke="${n.dangling ? '#cca700' : '#ffffff'}"${n.dangling ? ' stroke-dasharray="3 2"' : ''}/>`);
      out.push(mode === 'doc'
        ? `<text x="${n.x.toFixed(1)}" y="${(n.y + n.r + 14).toFixed(1)}" font-size="12" text-anchor="middle" fill="#222">${esc(n.label)}</text>`
        : `<text x="${(n.x + n.r + 3).toFixed(1)}" y="${(n.y + 3.5).toFixed(1)}" font-size="10" fill="#222">${esc(n.label)}</text>`);
    }
    out.push('</svg>');
    return out.join('\n');
  }

  // ---------------------------------------------------------------- légende, statut, détails
  function renderLegend() {
    const counts = DATA.specs.map(s => s.n);
    ui.legend.innerHTML = '<div class="legend-title">Documents</div>' + DATA.specs.map((s, i) =>
      `<label class="legend-item" title="${esc(s.name)}"><input type="checkbox" data-key="${esc(s.key)}" ${hidden.has(s.key) ? '' : 'checked'}>` +
      `<span class="swatch" style="background:${specColor(i)}"></span><span class="lname">${esc(s.name.split(/[\\/]/).pop())}</span><span class="muted">${counts[i]}</span></label>`
    ).join('') + (DATA.specs.length > 1 ? '<div class="legend-actions"><a href="#" id="showAll">tout</a> · <a href="#" id="showNone">aucun</a></div>' : '');
    ui.legend.querySelectorAll('input[data-key]').forEach(cb => cb.addEventListener('change', () => {
      const k = cb.getAttribute('data-key');
      if (cb.checked) hidden.delete(k); else hidden.add(k);
      persist(); rebuild(true);
    }));
    const all = $('showAll'), none = $('showNone');
    if (all) all.addEventListener('click', e => { e.preventDefault(); hidden.clear(); persist(); rebuild(true); renderLegend(); needsFit = true; });
    if (none) none.addEventListener('click', e => { e.preventDefault(); hidden = new Set(DATA.specs.map(s => s.key)); persist(); rebuild(true); renderLegend(); });
  }

  function updateStatus() {
    const nReq = DATA.nodes.filter(n => n.s >= 0).length;
    const nDangling = DATA.nodes.length - nReq;
    ui.status.textContent = (FILTER ? `Filtre : ${FILTER_EXPR} · ` : '') + `${sim.nodes.length} nœud(s) affiché(s) · ${nReq} exigence(s) · ${DATA.edges.length} lien(s) · ${DATA.specs.length} document(s)` +
      (nDangling ? ` · ${nDangling} référence(s) introuvable(s)` : '') + (indexing ? ' · indexation…' : '');
  }

  function refLink(i, from, to) {
    const n = DATA.nodes[i];
    const stale = from !== undefined && STALE.has(from + '>' + to);
    const spec = n.s >= 0 ? DATA.specs[n.s].name.split(/[\\/]/).pop() : 'introuvable';
    return `<li><a href="#" data-uid="${esc(n.u)}" class="${n.s < 0 ? 'dangling' : ''}"><span class="swatch" style="background:${n.s < 0 ? 'transparent' : specColor(n.s)}"></span><b>${esc(n.id)}${n.v ? '/' + esc(n.v) : ''}</b> ${esc(n.t || '')}</a> <span class="muted">${esc(spec)}</span>${stale ? ' <span class="warn" title="La référence cite une version antérieure (ou différente) de l\'exigence">⚠ ancienne version citée</span>' : ''}</li>`;
  }

  function renderDetails() {
    const el = ui.details;
    if (!selected) { el.querySelector('.content')?.remove(); el.classList.remove('has'); return; }
    el.classList.add('has');
    let html = '';
    if (selected.startsWith('doc:')) {
      const key = selected.slice(4);
      if (key === '#unresolved') {
        const list = DATA.nodes.map((n, i) => i).filter(i => DATA.nodes[i].s === -1);
        html = `<h2>Références introuvables</h2><p class="muted">Identifiants cités qui ne correspondent à aucune exigence indexée.</p><ul class="refs">${list.map(j => refLink(j)).join('')}</ul>`;
      } else {
        const si = DATA.specs.findIndex(s => s.key === key);
        const s = DATA.specs[si];
        const outBy = new Map(), inBy = new Map();
        for (const [a, b] of DATA.edges) {
          const sa = DATA.nodes[a].s, sb = DATA.nodes[b].s;
          if (sa === si && sb !== si) outBy.set(sb, (outBy.get(sb) || 0) + 1);
          if (sb === si && sa !== si) inBy.set(sa, (inBy.get(sa) || 0) + 1);
        }
        const row = ([s2, c]) => `<li><span class="swatch" style="background:${specColor(s2)}"></span>${s2 >= 0 ? esc(DATA.specs[s2].name) : 'introuvables'} <span class="muted">(${c})</span></li>`;
        html = `<h2><span class="swatch" style="background:${specColor(si)}"></span>${esc(s.name)}</h2>
          <p>${s.n} exigence(s)</p>
          <div class="actions"><button data-act="openSpec">Ouvrir le texte</button><button data-act="compare">Comparer avec…</button><button data-act="reqs">Voir les exigences</button></div>
          <h3>→ Cite (${[...outBy.values()].reduce((a, b) => a + b, 0)})</h3><ul class="plain">${[...outBy].map(row).join('') || '<li class="muted">aucun document</li>'}</ul>
          <h3>← Cité par (${[...inBy.values()].reduce((a, b) => a + b, 0)})</h3><ul class="plain">${[...inBy].map(row).join('') || '<li class="muted">aucun document</li>'}</ul>`;
      }
    } else {
      const i = nodeIndex(selected);
      if (i < 0) { selected = null; return renderDetails(); }
      const n = DATA.nodes[i];
      const outs = [...new Set(OUT[i])], ins = [...new Set(IN[i])];
      if (n.s < 0) {
        html = `<h2 class="dangling">${esc(n.id)}</h2><p class="warn">Référence introuvable dans les spécifications indexées.</p>
          <h3>← Cité par (${ins.length})</h3><ul class="refs">${ins.map(j => refLink(j)).join('')}</ul>`;
      } else {
        html = `<h2><span class="swatch" style="background:${specColor(n.s)}"></span>${esc(n.id)}${n.v ? `<span class="version">version ${esc(n.v)}</span>` : ''}</h2>
          <div class="title">${esc(n.t || '')}</div>
          <div class="muted spec"><a href="#" data-act="openSpecOf">${esc(DATA.specs[n.s].name)}</a></div>
          <div class="actions"><button data-act="open">Ouvrir dans le document</button><button data-act="center">Centrer</button><button data-act="focus">${ui.focusMode.checked ? 'Tout afficher' : 'Voisinage'}</button></div>
          ${n.x ? `<div class="text">${esc(n.x)}</div>` : ''}
          ${(n.n || []).map(t => `<div class="note"><b>Note :</b> ${esc(t)}</div>`).join('')}
          ${n.a.length ? `<table class="attrs">${n.a.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>` : ''}
          <h3 class="out">→ Références (${outs.length})</h3><ul class="refs">${outs.map(j => refLink(j, i, j)).join('') || '<li class="muted">aucune</li>'}</ul>
          <h3 class="in">← Citée par (${ins.length})</h3><ul class="refs">${ins.map(j => refLink(j, j, i)).join('') || '<li class="muted">aucune</li>'}</ul>`;
      }
    }
    let c = el.querySelector('.content');
    if (!c) { c = document.createElement('div'); c.className = 'content'; el.appendChild(c); }
    c.innerHTML = html;
    c.querySelectorAll('a[data-uid]').forEach(a => a.addEventListener('click', ev => { ev.preventDefault(); focusNode(a.getAttribute('data-uid')); }));
    c.querySelectorAll('a[data-uid]').forEach(a => a.addEventListener('dblclick', ev => { ev.preventDefault(); vscode.postMessage({ type: 'open', uid: a.getAttribute('data-uid') }); }));
    c.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', ev => {
      ev.preventDefault();
      const act = b.getAttribute('data-act');
      const n = sim.byKey.get(selected);
      if (act === 'open') vscode.postMessage({ type: 'open', uid: selected });
      if (act === 'center' && n) centerOn(n, true);
      if (act === 'focus') { ui.focusMode.checked = !ui.focusMode.checked; persist(); rebuild(true); needsFit = true; renderDetails(); }
      if (act === 'openSpecOf') vscode.postMessage({ type: 'openSpec', key: DATA.specs[DATA.nodes[nodeIndex(selected)].s].key });
      if (act === 'openSpec') vscode.postMessage({ type: 'openSpec', key: selected.slice(4) });
      if (act === 'compare') vscode.postMessage({ type: 'compare', key: selected.slice(4) });
      if (act === 'reqs') focusSpec(selected.slice(4));
    }));
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  resize();
  vscode.postMessage({ type: 'ready' });
})();
