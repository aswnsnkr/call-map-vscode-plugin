// Webview side of the call map.
// Renders a layered, top-down call graph as SVG (layout by dagre). Clicking a card's
// body asks the extension for its callees; clicking the badge on its top edge asks
// for its callers (backtracking).
(function () {
  const vscode = acquireVsCodeApi();
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs, parent) => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs || {}) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  };

  // ---------------- theme ----------------
  // The page background is always a dark aurora gradient (see style.css), so the
  // colours below are chosen for a dark background whatever the VS Code theme is.
  const css = getComputedStyle(document.documentElement);
  const v = (n, f) => css.getPropertyValue(n).trim() || f;
  const UI_FONT = v('--vscode-font-family', '"Segoe UI", sans-serif');
  const CODE_FONT = v('--vscode-editor-font-family', 'Consolas, monospace');
  const EDGE = 'rgba(255,255,255,0.30)';
  const HL = '#ffb547';
  const ACCENT = '#2ee6c5';
  const VIOLET = '#a98bff'; // function pointer (dispatch) nodes and their edges
  /** A dispatch node (a function pointer field) belongs to no source file. */
  const isDispatch = (d) => !!d.dispatch;
  /** Prefix of the dagre ids of file boxes. Function ids start with "file:" (a URI), so not that. */
  const GROUP = 'grp:';

  /** Identity of a source file on the map: its path (older data without `path` falls back to the basename). Null for dispatch nodes. */
  const fileKey = (d) => (isDispatch(d) ? null : d.path || d.file);
  /** Stable colour per file key, used for the stripe on each card and the file groups. */
  const fileColors = new Map();
  const PALETTE = ['#2ee6c5', '#8b7bff', '#4fb3ff', '#ff7a8a', '#b6f05a', '#ff9f43', '#f06bd8', '#5ce1e6', '#ffd84d', '#7cf0a0'];
  const EXTERNAL = '#9a9a9a';
  function fileColor(key) {
    if (!fileColors.has(key)) fileColors.set(key, PALETTE[fileColors.size % PALETTE.length]);
    return fileColors.get(key);
  }

  // ---------------- DOM ----------------
  const host = document.getElementById('cy');
  const svg = el('svg', { id: 'graph', width: '100%', height: '100%' }, host);
  const defs = el('defs', {}, svg);
  el('style', {}, defs).textContent = svgStyles();
  /** stops: [offset %, colour, opacity]; diagonal runs top-left to bottom-right, otherwise top to bottom. */
  const grad = (id, stops, diagonal) => {
    const g = el('linearGradient', diagonal ? { id, x1: 0, y1: 0, x2: 1, y2: 1 } : { id, x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
    for (const [offset, color, opacity] of stops) el('stop', { offset: offset + '%', 'stop-color': color, 'stop-opacity': opacity }, g);
  };
  grad('g-glass', [[0, '#ffffff', 0.16], [100, '#ffffff', 0.05]]);
  grad('g-glass-dim', [[0, '#ffffff', 0.08], [100, '#ffffff', 0.02]]);
  grad('g-root', [[0, '#2ee6c5', 0.30], [100, '#2ee6c5', 0.08]]);
  grad('g-exp', [[0, '#2ee6c5', 0.16], [100, '#2ee6c5', 0.04]]);
  grad('g-focus', [[0, '#ffb547', 0.32], [100, '#ffb547', 0.08]]);
  grad('g-rim', [[0, '#ffffff', 0.65], [55, '#ffffff', 0.10], [100, '#ffffff', 0.30]], true);
  grad('g-rim-teal', [[0, '#2ee6c5', 0.95], [60, '#2ee6c5', 0.25], [100, '#2ee6c5', 0.6]], true);
  grad('g-rim-amber', [[0, '#ffb547', 0.95], [60, '#ffb547', 0.3], [100, '#ffb547', 0.7]], true);
  grad('g-dispatch', [[0, VIOLET, 0.24], [100, VIOLET, 0.05]]);
  grad('g-rim-violet', [[0, VIOLET, 0.95], [60, VIOLET, 0.3], [100, VIOLET, 0.7]], true);

  const marker = (id, color) => {
    const m = el('marker', { id, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, defs);
    el('path', { d: 'M0,0 L10,5 L0,10 z', fill: color }, m);
  };
  marker('arrow', 'rgba(255,255,255,0.55)');
  marker('arrow-hl', HL);
  marker('arrow-acc', ACCENT);
  marker('arrow-ptr', VIOLET);

  /** Soft coloured halo behind a shape: the blurred alpha, flooded with the colour, under the source. */
  const glow = (id, color) => {
    const f = el('filter', { id, x: '-30%', y: '-30%', width: '160%', height: '160%' }, defs);
    el('feGaussianBlur', { in: 'SourceAlpha', stdDeviation: 6, result: 'blur' }, f);
    el('feFlood', { 'flood-color': color, 'flood-opacity': 0.55, result: 'tint' }, f);
    el('feComposite', { in: 'tint', in2: 'blur', operator: 'in', result: 'halo' }, f);
    const m = el('feMerge', {}, f);
    el('feMergeNode', { in: 'halo' }, m);
    el('feMergeNode', { in: 'SourceGraphic' }, m);
  };
  glow('glow-teal', ACCENT);
  glow('glow-amber', HL);
  // soft drop shadow under the glass cards
  const shadow = el('filter', { id: 'card-shadow', x: '-30%', y: '-30%', width: '160%', height: '160%' }, defs);
  el('feDropShadow', { dx: 0, dy: 6, stdDeviation: 5, 'flood-color': '#000000', 'flood-opacity': 0.45 }, shadow);

  const viewport = el('g', { id: 'viewport' }, svg);
  const layerGroups = el('g', { id: 'groups' }, viewport);
  const layerEdges = el('g', { id: 'edges' }, viewport);
  const layerNodes = el('g', { id: 'nodes' }, viewport);
  // condition pill shown on the line under the pointer
  const pill = el('g', { id: 'pill', display: 'none' }, viewport);
  const pillRect = el('rect', { rx: 9, ry: 9, height: 18, y: -9 }, pill);
  const pillText = el('text', {}, pill);

  const statusEl = document.getElementById('status');
  const tip = document.getElementById('tooltip');
  /** Status line; also says how many cards the file filter hides. */
  const setStatus = (t) => {
    const hidden = nodes.size - visibleCount();
    statusEl.textContent = [t, hidden > 0 ? `${hidden} hidden by file filter` : ''].filter(Boolean).join(' · ');
  };
  const legend = document.createElement('div');
  legend.id = 'legend';
  host.appendChild(legend);
  // the legend folds to one line; it starts open only when there is room for it
  let legendOpen = window.innerWidth > 900;
  legend.addEventListener('click', () => { legendOpen = !legendOpen; legend.classList.toggle('closed', !legendOpen); updateLegend(); });

  // ---------------- model ----------------
  /**
   * id -> { d, state, inState, out:Set<edgeId>, in:Set<edgeId>, el, x, y, w, h, fs }
   * state: callee side ('collapsed' | 'loading' | 'expanded' | 'leaf' | 'error')
   * inState: caller side ('collapsed' | 'loading' | 'expanded' | 'none' | 'error')
   */
  const nodes = new Map();
  /** id -> { id, s, t, sites, kind, owners:Set<'out:'+id | 'in:'+id>, el } */
  const edges = new Map();
  let rootId = null;
  let focusId = null;
  let mode = 'callees'; // 'callees' | 'callers': what the start function expands first
  let dirMode = 'auto'; // 'auto' | 'TB' | 'LR'
  let rankDir = 'TB';
  let groupByFile = false;
  let graphBox = { x: 0, y: 0, w: 1, h: 1 };
  // File filter (the Group by file menu). A card is shown unless its file is hidden; the start card always is.
  const hiddenFiles = new Set();  // file keys hidden from the map
  const knownFiles = new Set();   // file keys seen on the map so far
  let hideNewFiles = false;       // after "Unselect all", files that appear later start hidden too
  let rootFileKey = null;
  let fileLabelMap = new Map();   // file key -> short label, see refreshFileLabels()
  let fileMenuOpen = false;

  function addNode(d, state) {
    if (nodes.has(d.id)) return nodes.get(d.id);
    noteFile(fileKey(d));
    const n = { d, state: state || (d.external ? 'leaf' : 'collapsed'), inState: 'collapsed', out: new Set(), in: new Set() };
    nodes.set(d.id, n);
    return n;
  }
  /** A file seen for the first time starts hidden only after "Unselect all". */
  function noteFile(key) {
    if (key === null || knownFiles.has(key)) return;
    knownFiles.add(key);
    if (hideNewFiles && key !== rootFileKey) hiddenFiles.add(key);
  }
  // dispatch nodes have no file, so the file filter never hides them
  const isVisible = (n) => n.d.id === rootId || isDispatch(n.d) || !hiddenFiles.has(fileKey(n.d));
  const visibleNodes = () => [...nodes.values()].filter(isVisible);
  const edgeVisible = (e) => isVisible(nodes.get(e.s)) && isVisible(nodes.get(e.t));
  const visibleCount = () => visibleNodes().length;
  /** Where a function pointer was stored into its field. Keeps one copy of each. */
  const regKey = (r) => [r.file, r.path, r.line, r.table || '', r.text].join('\u0001');
  function mergeRegistrations(e, regs) {
    if (!regs || !regs.length) return;
    const seen = new Set(e.registrations.map(regKey));
    for (const r of regs) {
      if (seen.has(regKey(r))) continue;
      seen.add(regKey(r));
      e.registrations.push(r);
    }
  }
  /** An edge that joins two different files. A dispatch node has no file, so its edges never count. */
  const isCross = (e) => {
    const a = nodes.get(e.s).d, b = nodes.get(e.t).d;
    return !isDispatch(a) && !isDispatch(b) && fileKey(a) !== fileKey(b);
  };
  /** owner: 'out:'+parent when the parent's callees were expanded, 'in:'+child when the child's callers were.
   *  c.via === 'ptr' marks a possible target through a function pointer (kind 'ptr'); older data has no `via`. */
  function addEdge(s, t, c, owner) {
    const id = `${s}->${t}`;
    const ptr = c.via === 'ptr';
    if (edges.has(id)) {
      const e = edges.get(id);
      e.owners.add(owner);
      if (ptr) { e.via = 'ptr'; e.kind = 'ptr'; }
      mergeRegistrations(e, c.registrations);
      return;
    }
    edges.set(id, {
      id, s, t, sites: c.sites || [], kind: ptr ? 'ptr' : edgeKind(c.sites || []),
      via: ptr ? 'ptr' : null, registrations: [...(c.registrations || [])], owners: new Set([owner]),
    });
    nodes.get(s).out.add(id);
    nodes.get(t).in.add(id);
  }
  function removeEdge(id) {
    const e = edges.get(id);
    if (!e) return;
    nodes.get(e.s)?.out.delete(id);
    nodes.get(e.t)?.in.delete(id);
    e.el?.remove();
    edges.delete(id);
  }
  function removeNode(id) {
    const n = nodes.get(id);
    if (!n) return;
    [...n.out, ...n.in].forEach(removeEdge);
    n.el?.remove();
    nodes.delete(id);
  }
  /** Drop one direction's ownership of every edge; edges nobody owns any more go, then cards cut off from the start function. */
  function removeOwned(owner) {
    for (const e of [...edges.values()]) {
      if (!e.owners.delete(owner)) continue;
      if (!e.owners.size) removeEdge(e.id);
    }
    pruneUnreachable();
  }
  /** Keep only the cards connected to the start function, following edges in both directions. */
  function pruneUnreachable() {
    const seen = new Set([rootId]);
    const stack = [rootId];
    while (stack.length) {
      const n = nodes.get(stack.pop());
      if (!n) continue;
      for (const eid of [...n.out, ...n.in]) {
        const e = edges.get(eid);
        if (!e) continue;
        const other = e.s === n.d.id ? e.t : e.s;
        if (!seen.has(other)) { seen.add(other); stack.push(other); }
      }
    }
    for (const id of [...nodes.keys()]) if (!seen.has(id)) removeNode(id);
  }
  function edgeKind(sites) {
    const kinds = new Set(sites.map((s) => (!s.path.length ? 'always' : s.path.some((p) => p.kind !== 'loop') ? 'cond' : 'loop')));
    if (kinds.size === 1) return [...kinds][0];
    return kinds.has('always') ? 'always' : 'cond';
  }

  // ---------------- sizing ----------------
  const ctx = document.createElement('canvas').getContext('2d');
  const textW = (t, font) => ((ctx.font = font), ctx.measureText(t).width);
  const where = (d) => (d.line ? `${fileLabel(d)}:${d.line}` : fileLabel(d));
  /** Dispatch nodes show the field name as it is; functions get "()". */
  const nameOf = (d) => (isDispatch(d) ? d.name : `${d.name}()`);
  /** The small top line: file and line, or "function pointer" for a dispatch node. */
  const topText = (d) => (isDispatch(d) ? 'function pointer' : where(d));
  /**
   * Short name per file on the map: the basename, or where several files share it, the shortest
   * trailing path that tells them apart (edma/driver.c and udma/driver.c). Recomputed at each layout.
   */
  function refreshFileLabels() {
    const byBase = new Map(); // basename -> Set of file keys
    for (const n of nodes.values()) {
      if (isDispatch(n.d)) continue; // no file
      if (!byBase.has(n.d.file)) byBase.set(n.d.file, new Set());
      byBase.get(n.d.file).add(fileKey(n.d));
    }
    fileLabelMap = new Map();
    for (const keySet of byBase.values()) {
      const keys = [...keySet];
      for (const key of keys) {
        const segs = key.split('/');
        let label = key;
        for (let i = 1; i <= segs.length; i++) {
          const suffix = segs.slice(-i).join('/');
          if (keys.every((o) => o === key || o.split('/').slice(-i).join('/') !== suffix)) { label = suffix; break; }
        }
        fileLabelMap.set(key, label);
      }
    }
  }
  const fileLabel = (d) => fileLabelMap.get(fileKey(d)) || d.file;

  /** Bigger cards for the start function and for functions that call many others. */
  function scaleOf(n) {
    if (isDispatch(n.d)) return 0.9; // a smaller pill, never grows
    if (n.d.id === rootId) return 1.5;
    if (n.state === 'expanded') return 1 + 0.4 * Math.min(1, n.out.size / 8);
    return 1;
  }
  function measure(n) {
    const disp = isDispatch(n.d);
    const fs = Math.round(12.5 * scaleOf(n));
    const nameW = textW(nameOf(n.d), `600 ${fs}px ${disp ? CODE_FONT : UI_FONT}`);
    const w = Math.max(nameW, textW(topText(n.d), `10.5px ${UI_FONT}`)) + (disp ? 44 : 34); // pill: room for the glyph
    const h = disp ? Math.ceil(fs * 1.25 + 26) : Math.ceil(14 + 12 + fs * 1.25 + 8);
    Object.assign(n, { w: Math.ceil(w), h, fs });
  }
  /** Full box height of a node: the card plus 8px above and below it for the two badges. */
  const boxH = (n) => n.h + 16;

  // ---------------- rendering ----------------
  function nodeClass(n) {
    const cat = n.d.id === rootId ? 'root' : n.state === 'expanded' ? 'expanded' : n.state === 'leaf' ? 'leaf' : 'collapsed';
    return ['node', `cat-${cat}`, (n.state === 'loading' || n.inState === 'loading') && 'loading',
      (n.state === 'error' || n.inState === 'error') && 'error',
      isDispatch(n.d) && 'dispatch', n.d.id === focusId && 'focus', n.match && 'match'].filter(Boolean).join(' ');
  }

  function drawNode(n) {
    const disp = isDispatch(n.d);
    if (!n.el) {
      const g = el('g', {}, layerNodes);
      g.dataset.id = n.d.id;
      // everything but the badges is drawn 8px down, leaving room for the top badge
      n.inner = el('g', { transform: 'translate(0,8)' }, g);
      n.rect = el('rect', { rx: 14, ry: 14, class: 'card' }, n.inner);
      n.shine = el('rect', { x: 10, y: 1.5, height: 1, rx: 0.5, class: 'shine' }, n.inner);
      n.stripe = el('rect', { x: 6, y: 8, width: 3, rx: 1.5, class: 'stripe' }, n.inner);
      n.glyph = el('text', { class: 'glyph' }, n.inner); // the ƒ of a dispatch node
      n.glyph.textContent = 'ƒ';
      n.t1 = el('text', { class: 'top' }, n.inner);
      n.t2 = el('text', { class: 'name' }, n.inner);
      n.badge = el('g', { class: 'badge' }, n.inner);
      el('circle', { r: 8 }, n.badge);
      n.badgeT = el('text', {}, n.badge);
      n.badgeUp = el('g', { class: 'badge badge-up' }, n.inner);
      el('circle', { r: 8 }, n.badgeUp);
      n.badgeUpT = el('text', {}, n.badgeUp);
      n.el = g;
    }
    n.el.setAttribute('class', nodeClass(n));
    n.rect.setAttribute('width', n.w);
    n.rect.setAttribute('height', n.h);
    // a dispatch node is a pill: fully rounded ends
    n.rect.setAttribute('rx', disp ? n.h / 2 : 14);
    n.rect.setAttribute('ry', disp ? n.h / 2 : 14);
    const shineX = disp ? n.h * 0.4 : 10;
    n.shine.setAttribute('x', shineX);
    n.shine.setAttribute('width', n.w - 2 * shineX);
    // no file stripe for a dispatch node: it belongs to no file
    n.stripe.style.display = disp ? 'none' : '';
    if (!disp) {
      const stripeColor = n.d.external ? EXTERNAL : fileColor(fileKey(n.d));
      n.stripe.setAttribute('height', n.h - 16);
      n.stripe.setAttribute('fill', stripeColor);
      n.stripe.style.filter = `drop-shadow(0 0 4px ${stripeColor})`;
    }
    n.glyph.style.display = disp ? '' : 'none';
    n.glyph.setAttribute('x', 14);
    n.glyph.setAttribute('y', n.h / 2);
    // text is centred in the card; on a pill, in the space to the right of the glyph
    const tx = disp ? (n.w + 12) / 2 : n.w / 2 + 2;
    const y1 = disp ? 12 : 15;
    n.t1.setAttribute('x', tx);
    n.t1.setAttribute('y', y1);
    n.t1.textContent = topText(n.d);
    n.t2.setAttribute('x', tx);
    n.t2.setAttribute('y', y1 + (disp ? 6 : 8) + n.fs * 0.75);
    n.t2.setAttribute('font-size', n.fs);
    n.t2.textContent = nameOf(n.d);

    // bottom badge: callees
    const sym = { collapsed: '+', expanded: '−', loading: '…', error: '!' }[n.state];
    n.badge.style.display = sym ? '' : 'none';
    n.badge.setAttribute('transform', `translate(${n.w / 2},${n.h})`);
    n.badgeT.textContent = sym || '';

    // top badge: callers
    const upSym = { collapsed: '↑', expanded: '−', loading: '…', error: '!' }[n.inState];
    n.badgeUp.style.display = upSym ? '' : 'none';
    n.badgeUp.setAttribute('transform', `translate(${n.w / 2},0)`);
    n.badgeUp.setAttribute('class', ['badge', 'badge-up', n.inState === 'collapsed' && 'can'].filter(Boolean).join(' '));
    n.badgeUpT.textContent = upSym || '';
  }

  /** Smooth curve through dagre's routed points. */
  function curve(p) {
    let d = `M${p[0].x},${p[0].y}`;
    if (p.length === 2) return d + `L${p[1].x},${p[1].y}`;
    for (let i = 1; i < p.length - 1; i++) {
      const last = i === p.length - 2;
      const nx = last ? p[i + 1].x : (p[i].x + p[i + 1].x) / 2;
      const ny = last ? p[i + 1].y : (p[i].y + p[i + 1].y) / 2;
      d += `Q${p[i].x},${p[i].y} ${nx},${ny}`;
    }
    return d;
  }

  function drawEdge(e, points) {
    if (!e.el) {
      e.el = el('g', {}, layerEdges);
      e.el.dataset.id = e.id;
      e.path = el('path', { class: 'line' }, e.el);
      e.hit = el('path', { class: 'hit' }, e.el);
    }
    const cross = isCross(e);
    e.el.setAttribute('class', ['edge', e.kind, e.s === focusId && 'focus-out', cross && 'cross'].filter(Boolean).join(' '));
    const d = curve(points);
    e.path.setAttribute('d', d);
    e.hit.setAttribute('d', d);
  }

  // ---------------- layout ----------------
  /** Auto: lay out both ways and keep the direction that fits the panel at the larger zoom. */
  function chooseDir() {
    if (dirMode !== 'auto') return dirMode;
    const W = svg.clientWidth || 800, H = svg.clientHeight || 600;
    let best = 'TB', bestK = -1;
    for (const dir of ['TB', 'LR']) {
      const gg = runDagre(dir).graph();
      const k = Math.min(W / (gg.width || 1), H / (gg.height || 1));
      if (k > bestK * 1.1 || (dir === 'TB' && bestK < 0)) { best = dir; bestK = k; } // prefer top-down unless clearly worse
    }
    return best;
  }

  function runDagre(dir) {
    const g = new dagre.graphlib.Graph({ compound: groupByFile });
    g.setGraph({ rankdir: dir, nodesep: 28, ranksep: 64, edgesep: 16, marginx: 30, marginy: 40, ranker: 'network-simplex' });
    g.setDefaultEdgeLabel(() => ({}));
    for (const n of visibleNodes()) {
      measure(n);
      g.setNode(n.d.id, { width: n.w, height: boxH(n) }); // +8 above and below for the expand badges
      if (groupByFile && !isDispatch(n.d)) { // dispatch nodes sit outside every file box
        const key = fileKey(n.d);
        const gid = GROUP + key;
        if (!g.hasNode(gid)) g.setNode(gid, { label: key });
        g.setParent(n.d.id, gid);
      }
    }
    for (const e of edges.values()) if (edgeVisible(e)) g.setEdge(e.s, e.t, { minlen: 1 });
    dagre.layout(g);
    return g;
  }

  function layout(focus, growFrom) {
    refreshFileLabels();
    rankDir = chooseDir();
    updateDirButton();
    const g = runDagre(rankDir);
    const gg = g.graph();
    graphBox = { x: 0, y: 0, w: gg.width || 1, h: gg.height || 1 };

    // file groups (only when grouping)
    layerGroups.textContent = '';
    if (groupByFile) {
      for (const gid of g.nodes().filter((id) => id.startsWith(GROUP))) {
        const c = g.node(gid);
        if (!c || c.width === undefined) continue;
        const key = gid.slice(GROUP.length);
        const col = key === '(external)' ? EXTERNAL : fileColor(key);
        const x = c.x - c.width / 2 - 8, y = c.y - c.height / 2 - 22;
        el('rect', { x, y, width: c.width + 16, height: c.height + 30, rx: 16, class: 'group', stroke: col }, layerGroups);
        const t = el('text', { x: x + 10, y: y + 14, class: 'group-label', fill: col }, layerGroups);
        t.textContent = fileLabelMap.get(key) || key;
      }
    }

    const origin = growFrom && nodes.get(growFrom);
    for (const n of nodes.values()) {
      if (!isVisible(n)) { if (n.el) n.el.style.display = 'none'; continue; }
      const p = g.node(n.d.id);
      const isNew = !n.el;
      if (n.el) n.el.style.display = '';
      drawNode(n);
      const tx = p.x - n.w / 2, ty = p.y - boxH(n) / 2;
      if (isNew) {
        // new cards grow out of the card that was expanded
        n.el.style.transition = 'none';
        n.el.style.opacity = '0';
        n.el.style.transform = origin && origin.x !== undefined
          ? `translate(${origin.x - n.w / 2}px,${origin.y - boxH(n) / 2}px)` : `translate(${tx}px,${ty}px)`;
        n.el.getBoundingClientRect();
        n.el.style.transition = '';
      }
      n.el.style.opacity = '1';
      n.el.style.transform = `translate(${tx}px,${ty}px)`;
      Object.assign(n, { x: p.x, y: p.y });
    }

    // lines fade out, are re-routed, and fade back in once the cards have arrived
    layerEdges.classList.add('moving');
    layerGroups.classList.add('moving');
    for (const e of edges.values()) {
      if (!edgeVisible(e)) { if (e.el) e.el.style.display = 'none'; continue; }
      const ge = g.edge(e.s, e.t);
      if (e.el) e.el.style.display = '';
      if (ge && ge.points) drawEdge(e, ge.points);
    }
    clearTimeout(layout.t);
    layout.t = setTimeout(() => {
      layerEdges.classList.remove('moving');
      layerGroups.classList.remove('moving');
    }, 330);

    updateLegend();
    renderFileMenu();

    // fit everything if that stays readable, else zoom to the focused card and its neighbours
    const W = svg.clientWidth, H = svg.clientHeight;
    const fitK = Math.min((W - 60) / graphBox.w, (H - 60) / graphBox.h);
    if (!focus || fitK >= 0.6) fitTo(graphBox);
    else fitTo(boxOf([focus.d.id, ...[...focus.out].map((id) => edges.get(id).t), ...[...focus.in].map((id) => edges.get(id).s)]));
  }

  function boxOf(ids) {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const id of ids) {
      const n = nodes.get(id);
      if (!n || n.x === undefined || !isVisible(n)) continue;
      x1 = Math.min(x1, n.x - n.w / 2); x2 = Math.max(x2, n.x + n.w / 2);
      y1 = Math.min(y1, n.y - boxH(n) / 2); y2 = Math.max(y2, n.y + boxH(n) / 2);
    }
    return x1 === Infinity ? graphBox : { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  }

  // ---------------- pan & zoom ----------------
  const view = { k: 1, x: 0, y: 0 };
  function applyView(animate) {
    viewport.style.transition = animate ? 'transform .35s ease' : 'none';
    viewport.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.k})`;
  }
  function fitTo(b, pad = 30) {
    const W = svg.clientWidth, H = svg.clientHeight;
    view.k = Math.max(0.1, Math.min((W - 2 * pad) / b.w, (H - 2 * pad) / b.h, 1.3));
    view.x = (W - b.w * view.k) / 2 - b.x * view.k;
    view.y = (H - b.h * view.k) / 2 - b.y * view.k;
    applyView(true);
  }
  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = svg.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    const k = Math.min(3, Math.max(0.08, view.k * Math.exp(-e.deltaY * 0.0015)));
    view.x = mx - ((mx - view.x) * k) / view.k;
    view.y = my - ((my - view.y) * k) / view.k;
    view.k = k;
    applyView(false);
    clearHover();
  }, { passive: false });

  let drag = null;
  svg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    drag = { sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, moved: false };
    svg.setPointerCapture(e.pointerId);
  });
  svg.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    svg.classList.add('panning');
    clearHover();
    view.x = drag.vx + dx;
    view.y = drag.vy + dy;
    applyView(false);
  });
  svg.addEventListener('pointerup', (e) => {
    const d = drag;
    drag = null;
    svg.classList.remove('panning');
    if (!d || d.moved) return;
    onClick(document.elementFromPoint(e.clientX, e.clientY), e);
  });
  svg.addEventListener('contextmenu', (e) => {
    const nEl = e.target.closest('.node');
    if (!nEl) return;
    e.preventDefault();
    vscode.postMessage({ type: 'open', id: nEl.dataset.id });
  });

  // ---------------- interaction ----------------
  function onClick(target, e) {
    if (!target) return;
    const nEl = target.closest('.node');
    if (nEl) {
      const n = nodes.get(nEl.dataset.id);
      if (!n) return;
      // the badge on the top edge toggles the callers
      if (target.closest('.badge-up')) {
        if (n.inState === 'expanded') collapseCallers(n);
        else expandCallers(n);
        return;
      }
      if (e.ctrlKey || e.metaKey) return vscode.postMessage({ type: 'open', id: n.d.id });
      // a dispatch node: the body lists its possible targets (no file to open)
      if (isDispatch(n.d)) {
        if (n.state === 'expanded') collapseCallees(n);
        else expandCallees(n);
        return;
      }
      if (n.state === 'collapsed' || n.state === 'error') expandCallees(n);
      else if (n.state === 'expanded') collapseCallees(n);
      else if (n.state === 'leaf') vscode.postMessage({ type: 'open', id: n.d.id });
      return;
    }
    const eEl = target.closest('.edge');
    if (eEl) {
      const ed = edges.get(eEl.dataset.id);
      const s = ed && ed.sites[0];
      if (s) vscode.postMessage({ type: 'openSite', callerId: ed.s, line: s.line, character: s.character });
    }
  }

  function expandCallees(n) {
    // a dispatch node with no targets is a leaf, but clicking it asks again
    const can = n.state === 'collapsed' || n.state === 'error' || (isDispatch(n.d) && n.state === 'leaf');
    if (!can) return;
    n.state = 'loading';
    drawNode(n);
    setStatus(isDispatch(n.d) ? `Finding targets of ${n.d.name}…` : `Finding calls in ${n.d.name}…`);
    vscode.postMessage({ type: 'expand', id: n.d.id });
  }

  const plural = (k) => (k === 1 ? '' : 's');
  /** Number of distinct files among the visible cards (dispatch nodes have none). */
  const fileCount = () => new Set(visibleNodes().map((n) => fileKey(n.d)).filter((k) => k !== null)).size;

  function onExpanded(msg) {
    const parent = nodes.get(msg.id);
    if (!parent) return;
    statusEl.classList.remove('busy');
    for (const c of msg.children) {
      addNode(c.node);
      addEdge(msg.id, c.node.id, c, 'out:' + msg.id);
    }
    parent.state = msg.children.length ? 'expanded' : 'leaf';
    focusId = parent.d.id;
    const k = msg.children.length;
    const what = isDispatch(parent.d) ? `possible target${plural(k)}` : `callee${plural(k)}`;
    const fc = fileCount();
    setStatus(`${parent.d.name}: ${k} ${what} · ${visibleCount()} functions in ${fc} file${plural(fc)}`);
    layout(parent, parent.d.id);
  }

  function collapseCallees(n) {
    n.state = 'collapsed';
    removeOwned('out:' + n.d.id);
    focusId = n.d.id;
    setStatus(`${visibleCount()} functions shown`);
    layout(n);
  }

  // ---------------- callers (backtracking) ----------------
  function expandCallers(n) {
    if (n.inState !== 'collapsed' && n.inState !== 'error') return;
    n.inState = 'loading';
    drawNode(n);
    setStatus(`Finding callers of ${n.d.name}…`);
    vscode.postMessage({ type: 'expandCallers', id: n.d.id });
  }

  function onCallersExpanded(msg) {
    const target = nodes.get(msg.id);
    if (!target) return;
    statusEl.classList.remove('busy');
    const callers = msg.callers || [];
    for (const c of callers) {
      addNode(c.node);
      addEdge(c.node.id, msg.id, c, 'in:' + msg.id);
    }
    target.inState = callers.length ? 'expanded' : 'none';
    focusId = target.d.id;
    // entries via a function pointer are the fields this function is stored into, not callers
    const viaPtr = callers.filter((c) => c.via === 'ptr').length;
    const direct = callers.length - viaPtr;
    const who = isDispatch(target.d)
      ? `called through by ${direct} function${plural(direct)}`
      : `called by ${direct} function${plural(direct)}`;
    const ptr = viaPtr ? ` · stored in ${viaPtr} pointer field${plural(viaPtr)}` : '';
    setStatus(`${target.d.name}: ${who}${ptr} · ${visibleCount()} functions shown`);
    layout(target, target.d.id);
  }

  function collapseCallers(n) {
    n.inState = 'collapsed';
    removeOwned('in:' + n.d.id);
    focusId = n.d.id;
    setStatus(`${visibleCount()} functions shown`);
    layout(n);
  }

  // ---------------- hover ----------------
  let hovered = null;
  svg.addEventListener('mouseover', (e) => {
    if (drag && drag.moved) return;
    const nEl = e.target.closest('.node');
    const eEl = !nEl && e.target.closest('.edge');
    const key = nEl ? 'n' + nEl.dataset.id : eEl ? 'e' + eEl.dataset.id : null;
    if (key === hovered) return;
    clearHover();
    hovered = key;
    if (nEl) hoverNode(nodes.get(nEl.dataset.id), e);
    else if (eEl) hoverEdge(edges.get(eEl.dataset.id), e);
  });
  svg.addEventListener('mousemove', (e) => {
    if (tip.hidden) return;
    placeTip(e);
    if (hovered && hovered[0] === 'e') placePill(e);
  });
  svg.addEventListener('mouseleave', clearHover);
  svg.addEventListener('mouseout', (e) => {
    const to = e.relatedTarget;
    if (!to || !to.closest || !to.closest('.node, .edge')) clearHover();
  });

  function mark(ids, eids) {
    svg.classList.add('dimmed');
    ids.forEach((id) => nodes.get(id)?.el?.classList.add('hl'));
    eids.forEach((id) => edges.get(id)?.el?.classList.add('hl'));
  }
  function clearHover() {
    hovered = null;
    svg.classList.remove('dimmed');
    svg.querySelectorAll('.hl').forEach((x) => x.classList.remove('hl'));
    pill.setAttribute('display', 'none');
    tip.hidden = true;
  }

  /** Hovering a card: highlight every call path from the start function down to it, plus its callees. */
  function hoverNode(n, e) {
    if (!n) return;
    const ids = new Set([n.d.id]), eids = new Set();
    const stack = [n.d.id];
    while (stack.length) {
      for (const eid of nodes.get(stack.pop()).in) {
        eids.add(eid);
        const s = edges.get(eid).s;
        if (!ids.has(s)) { ids.add(s); stack.push(s); }
      }
    }
    for (const eid of n.out) { eids.add(eid); ids.add(edges.get(eid).t); }
    mark(ids, eids);
    const d = n.d;
    if (isDispatch(d)) {
      const counts = `\n<span class="muted">possible targets ${n.out.size} · called through by ${n.in.size} on this map</span>`;
      const none = n.state === 'leaf' ? `\n<span class="muted">no targets found in the workspace</span>` : '';
      showTip(e, `<b>${esc(d.name)}</b>\n<span class="muted">function pointer field\n${esc(where(d))}\n${esc(d.path || d.file)}</span>${counts}${none}`);
      return;
    }
    const calls = `\n<span class="muted">calls ${n.out.size} · called by ${n.in.size} on this map</span>`;
    showTip(e, `<b>${esc(d.name)}</b>\n<span class="muted">${esc(d.detail || '')}\n${esc(where(d))}\n${esc(d.path || d.file)}</span>${calls}`);
  }

  /** Hovering a line: show its condition on the line, and every call site in the tooltip. */
  const baseName = (p) => String(p).split(/[\\/]/).pop();
  /** Show the condition pill on the hovered line. */
  function setPill(text, e, kind) {
    pillText.textContent = text;
    const w = Math.ceil(textW(text, `11px ${CODE_FONT}`)) + 18;
    pillRect.setAttribute('width', w);
    pillRect.setAttribute('x', -w / 2);
    pill.setAttribute('class', kind);
    pill.setAttribute('display', '');
    placePill(e);
  }
  function hoverEdge(ed, e) {
    if (!ed) return;
    mark([ed.s, ed.t], [ed.id]);
    const s = nodes.get(ed.s).d, t = nodes.get(ed.t).d;
    if (ed.kind === 'ptr') {
      // a possible target through a function pointer: where it was stored, not a call site
      const r = ed.registrations && ed.registrations[0];
      setPill('possible target' + (r ? ` · set in ${baseName(r.file || r.path)}:${r.line}` : ''), e, 'ptr');
      const regs = (ed.registrations || [])
        .map((x) => `<span class="muted">${esc(x.path)}:${x.line}</span>  ${x.table ? esc(x.table) + ': ' : ''}${esc(x.text)}`)
        .join('\n');
      showTip(e, `<b>${esc(s.name)} → ${esc(t.name)}</b>${regs ? '\n' + regs : ''}`);
      return;
    }
    const conds = [...new Set(ed.sites.map((x) => innermost(x.path)))];
    setPill(conds.length === 1 ? conds[0] : `${ed.sites.length} calls · ${conds.length} branches`, e, ed.kind);
    const fileNote = isCross(ed) ? `\n<span class="muted">${esc(fileLabel(s))} → ${esc(fileLabel(t))}</span>` : '';
    const lines = ed.sites.map((x) => `<span class="muted">line ${x.line + 1}</span>  ${esc(x.full)}`).join('\n');
    showTip(e, `<b>${esc(s.name)} → ${esc(t.name)}</b>${fileNote}\n${lines}`);
  }
  function innermost(path) {
    if (!path.length) return 'always called';
    const last = path[path.length - 1];
    const t = last.kind === 'case' && path.length > 1 ? `${path[path.length - 2].label}: ${last.label}` : last.label;
    return t.length > 70 ? t.slice(0, 69) + '…' : t;
  }
  /** Put the condition pill on the hovered line, at the point nearest the pointer. */
  function placePill(e) {
    const ed = hovered && edges.get(hovered.slice(1));
    if (!ed) return;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    const local = pt.matrixTransform(viewport.getScreenCTM().inverse());
    const len = ed.path.getTotalLength();
    let best = { d: Infinity, p: null };
    for (let s = 0; s <= len; s += Math.max(4, len / 60)) {
      const p = ed.path.getPointAtLength(s);
      const dd = (p.x - local.x) ** 2 + (p.y - local.y) ** 2;
      if (dd < best.d) best = { d: dd, p };
    }
    if (best.p) pill.setAttribute('transform', `translate(${best.p.x},${best.p.y - 16 / view.k}) scale(${1 / view.k})`); // same size at any zoom
  }

  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  function showTip(e, html) {
    tip.innerHTML = html;
    tip.hidden = false;
    placeTip(e);
  }
  function placeTip(e) {
    let x = e.clientX + 16, y = e.clientY + 18;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    if (x + w > window.innerWidth - 4) x = Math.max(4, e.clientX - w - 16);
    if (y + h > window.innerHeight - 4) y = Math.max(4, e.clientY - h - 18);
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
  }

  // ---------------- legend ----------------
  function updateLegend() {
    const sw = (bg, border) => `<i style="background:${bg};border-color:${border}"></i>`;
    const upSw = `<i style="background:#2ee6c5;border-color:#2ee6c5;color:#04201b;border-radius:50%;font:700 8px/1 ${UI_FONT};display:inline-flex;align-items:center;justify-content:center">↑</i>`;
    const line = (dash) => `<svg width="26" height="8"><line x1="0" y1="4" x2="26" y2="4" stroke="rgba(255,255,255,0.6)" stroke-width="1.6" ${dash} stroke-linecap="round"/></svg>`;
    const ptrLine = `<svg width="26" height="8"><line x1="0" y1="4" x2="26" y2="4" stroke="${VIOLET}" stroke-width="1.5" stroke-dasharray="2 4 8 4" stroke-linecap="round"/></svg>`;
    const pillSw = `<i style="background:linear-gradient(rgba(169,139,255,.32),rgba(169,139,255,.08));border-color:${VIOLET};border-radius:999px"></i>`;
    const files = fileList((n) => isVisible(n) && !n.d.external);
    legend.classList.toggle('closed', !legendOpen);
    legend.innerHTML = `
      <div class="title">${legendOpen ? '▾' : '▸'} Legend</div>
      <div>${sw('linear-gradient(rgba(46,230,197,.30),rgba(46,230,197,.08))', '#2ee6c5')}Start</div>
      <div>${sw('linear-gradient(rgba(46,230,197,.16),rgba(46,230,197,.04))', 'rgba(46,230,197,.6)')}Expanded</div>
      <div>${sw('linear-gradient(rgba(255,255,255,.16),rgba(255,255,255,.05))', 'rgba(255,255,255,.5)')}Click to show callees</div>
      <div>${upSw}↑ show callers</div>
      <div>${sw('linear-gradient(rgba(255,255,255,.08),rgba(255,255,255,.02))', 'rgba(255,255,255,.2)')}No further calls</div>
      <div>${sw('linear-gradient(rgba(255,181,71,.32),rgba(255,181,71,.08))', '#ffb547')}Selected</div>
      <div>${pillSw}Function pointer</div>
      <div class="sep">${line('')}always</div>
      <div>${line('stroke-dasharray="6 4"')}conditional</div>
      <div>${line('stroke-dasharray="1.5 3.5"')}in a loop</div>
      <div>${ptrLine}possible target (via pointer)</div>
      ${files.length ? '<div class="sep head">Files</div>' : ''}
      ${files.map((f) => `<div title="${esc(f.path)}"><b style="background:${f.color}"></b>${esc(f.label)}</div>`).join('')}`;
  }

  // ---------------- toolbar ----------------
  const $ = (id) => document.getElementById(id);
  $('btn-fit').onclick = () => fitTo(graphBox);
  $('btn-dir').onclick = () => {
    dirMode = { auto: 'TB', TB: 'LR', LR: 'auto' }[dirMode];
    layout();
  };
  function updateDirButton() {
    const arrow = rankDir === 'TB' ? '↕' : '↔';
    $('btn-dir').textContent = dirMode === 'auto' ? `${arrow} Auto` : rankDir === 'TB' ? '↕ Top-down' : '↔ Left-right';
    $('btn-dir').title = 'Layout direction: Auto (picks what fits the panel) → Top-down → Left-right';
  }
  $('btn-expand').onclick = () => {
    if (mode === 'callers') visibleNodes().filter((n) => n.inState === 'collapsed').forEach((n) => expandCallers(n));
    else visibleNodes().filter((n) => n.state === 'collapsed').forEach((n) => expandCallees(n));
  };
  $('btn-reset').onclick = () => {
    for (const id of [...nodes.keys()]) if (id !== rootId) removeNode(id);
    const root = nodes.get(rootId);
    root.state = 'collapsed';
    root.inState = 'collapsed';
    if (mode === 'callers') expandCallers(root);
    else expandCallees(root);
  };
  // ---------------- Group by file menu ----------------
  /** One row per file: { key, label, path, color, count }, sorted by label. */
  function fileList(filter) {
    const m = new Map();
    for (const n of nodes.values()) {
      if (!filter(n) || isDispatch(n.d)) continue; // dispatch nodes are not files
      const key = fileKey(n.d);
      if (!m.has(key)) {
        m.set(key, { key, label: fileLabel(n.d), path: n.d.path || n.d.file, color: n.d.external ? EXTERNAL : fileColor(key), count: 0 });
      }
      m.get(key).count++;
    }
    return [...m.values()].sort((a, b) => a.label.localeCompare(b.label));
  }
  const groupBtn = $('btn-group');
  const groupWrap = $('group-wrap');
  const fileMenu = $('file-menu');
  const fileAllBtn = $('file-all');
  const fileListEl = $('file-list');
  const fmGroup = $('fm-group');
  const isShownKey = (key) => key === rootFileKey || !hiddenFiles.has(key);

  function openFileMenu() {
    fileMenuOpen = true;
    document.body.appendChild(fileMenu); // out of the toolbar, which clips whatever overflows it
    fileMenu.hidden = false;
    groupBtn.setAttribute('aria-expanded', 'true');
    renderFileMenu();
    placeFileMenu();
  }
  function closeFileMenu() {
    if (!fileMenuOpen) return;
    fileMenuOpen = false;
    fileMenu.hidden = true;
    groupBtn.setAttribute('aria-expanded', 'false');
    groupWrap.appendChild(fileMenu);
  }
  /** Anchor the panel below the button, kept inside the window. */
  function placeFileMenu() {
    if (!fileMenuOpen) return;
    const r = groupBtn.getBoundingClientRect();
    const left = Math.min(r.left, window.innerWidth - fileMenu.offsetWidth - 8);
    fileMenu.style.left = Math.max(8, left) + 'px';
    fileMenu.style.top = (r.bottom + 6) + 'px';
  }
  function renderFileMenu() {
    if (!fileMenuOpen) return;
    fmGroup.checked = groupByFile;
    const rows = fileList(() => true);
    fileAllBtn.textContent = rows.every((r) => isShownKey(r.key)) ? 'Unselect all' : 'Select all';
    fileListEl.textContent = '';
    for (const r of rows) {
      const row = document.createElement('label');
      row.className = 'fm-row';
      row.title = r.path;
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = isShownKey(r.key);
      cb.disabled = r.key === rootFileKey;
      if (cb.disabled) cb.title = 'Start function, always shown';
      cb.onchange = () => setFileShown(r.key, cb.checked);
      const dot = document.createElement('i');
      dot.style.background = r.color;
      const name = document.createElement('span');
      name.textContent = r.label;
      const count = document.createElement('em');
      count.textContent = r.count;
      row.append(cb, dot, name, count);
      fileListEl.appendChild(row);
    }
  }
  function setFileShown(key, shown) {
    if (key === rootFileKey) return;
    if (shown) hiddenFiles.delete(key); else hiddenFiles.add(key);
    applyFileFilter();
  }
  function applyFileFilter() {
    layout(nodes.get(focusId));
    setStatus(`${visibleCount()} functions shown`);
  }

  groupBtn.onclick = (e) => {
    e.stopPropagation();
    if (fileMenuOpen) closeFileMenu(); else openFileMenu();
  };
  // a click outside the panel, or Escape, closes it
  document.addEventListener('pointerdown', (e) => {
    if (fileMenuOpen && !fileMenu.contains(e.target) && !groupWrap.contains(e.target)) closeFileMenu();
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeFileMenu(); });
  fmGroup.onchange = () => {
    groupByFile = fmGroup.checked;
    groupBtn.classList.toggle('on', groupByFile);
    layout();
  };
  fileAllBtn.onclick = () => {
    const rows = fileList(() => true);
    if (rows.every((r) => isShownKey(r.key))) {
      // unselect all: files that appear later start hidden as well
      hideNewFiles = true;
      for (const r of rows) if (r.key !== rootFileKey) hiddenFiles.add(r.key);
    } else {
      hideNewFiles = false;
      hiddenFiles.clear();
    }
    applyFileFilter();
  };
  $('btn-png').onclick = exportPng;
  $('search').oninput = (e) => {
    const q = e.target.value.trim().toLowerCase();
    const hits = [];
    for (const n of nodes.values()) {
      n.match = !!q && isVisible(n) && n.d.name.toLowerCase().includes(q);
      if (n.match) hits.push(n.d.id);
      if (n.el) n.el.setAttribute('class', nodeClass(n));
    }
    setStatus(q ? `${hits.length} match${hits.length === 1 ? '' : 'es'}` : '');
    if (hits.length) fitTo(boxOf(hits), 80);
  };

  function exportPng() {
    clearHover();
    const pad = 20;
    const W = graphBox.w + pad * 2, H = graphBox.h + pad * 2;
    const clone = svg.cloneNode(true);
    clone.setAttribute('width', W);
    clone.setAttribute('height', H);
    clone.setAttribute('xmlns', NS);
    const vp = clone.querySelector('#viewport');
    vp.style.transition = 'none';
    vp.style.transform = `translate(${pad}px,${pad}px)`;
    // cards and lines hidden by the file filter stay out of the picture
    clone.querySelectorAll('.node, .edge').forEach((x) => { if (x.style.display === 'none') x.remove(); });
    clone.querySelectorAll('.node').forEach((n) => (n.style.transition = 'none'));
    clone.querySelectorAll('.moving').forEach((x) => x.classList.remove('moving'));
    clone.insertBefore(el('rect', { width: W, height: H, fill: '#0b0f17' }), vp);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = W * 2;
      c.height = H * 2;
      const cx = c.getContext('2d');
      cx.scale(2, 2);
      cx.drawImage(img, 0, 0);
      vscode.postMessage({ type: 'savePng', data: c.toDataURL('image/png') });
    };
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(clone));
  }

  // ---------------- messages from the extension ----------------
  window.addEventListener('message', (ev) => {
    const msg = ev.data;
    switch (msg.type) {
      case 'init': {
        for (const id of [...nodes.keys()]) removeNode(id);
        hiddenFiles.clear();
        knownFiles.clear();
        hideNewFiles = false;
        rootFileKey = fileKey(msg.root);
        closeFileMenu();
        statusEl.classList.remove('busy');
        mode = msg.mode === 'callers' ? 'callers' : 'callees';
        rootId = msg.root.id;
        focusId = rootId;
        const root = addNode(msg.root, 'collapsed');
        root.state = 'collapsed';
        root.inState = 'collapsed';
        layout();
        if (mode === 'callers') expandCallers(root);
        else expandCallees(root);
        break;
      }
      case 'status':
        // progress text from the host; the next expanded / callersExpanded / expandError clears the busy dot
        setStatus(msg.text);
        statusEl.classList.add('busy');
        break;
      case 'expanded':
        onExpanded(msg);
        break;
      case 'callersExpanded':
        onCallersExpanded(msg);
        break;
      case 'expandError': {
        const n = nodes.get(msg.id);
        const inDir = msg.dir === 'in';
        if (n) {
          if (inDir) n.inState = 'error';
          else n.state = 'error';
          drawNode(n);
        }
        statusEl.classList.remove('busy');
        setStatus(`Could not ${inDir ? 'find callers' : 'expand'}: ${msg.message}`);
        break;
      }
    }
  });
  window.addEventListener('resize', () => { fitTo(graphBox); placeFileMenu(); });

  // ---------------- styles (inside the SVG so the PNG export keeps them) ----------------
  function svgStyles() {
    return `
      .node { cursor: pointer; transition: transform .35s ease, opacity .3s ease; }
      .node .card { fill: url(#g-glass); stroke: url(#g-rim); stroke-width: 1; filter: url(#card-shadow); transition: stroke-width .2s ease; }
      .node text { font-family: ${UI_FONT}; text-anchor: middle; dominant-baseline: middle; pointer-events: none; }
      .node .top { font-size: 10px; fill: rgba(255,255,255,0.55); letter-spacing: .3px; }
      .node .name { font-weight: 600; fill: #ffffff; }
      .node .shine { fill: rgba(255,255,255,0.55); pointer-events: none; }
      .cat-root .card { fill: url(#g-root); stroke: url(#g-rim-teal); stroke-width: 1.6; filter: url(#glow-teal); }
      .cat-expanded .card { fill: url(#g-exp); stroke: url(#g-rim-teal); }
      .cat-collapsed .card { fill: url(#g-glass); stroke: url(#g-rim); }
      .cat-leaf .card { fill: url(#g-glass-dim); stroke: rgba(255,255,255,0.18); }
      .cat-leaf .name { fill: rgba(255,255,255,0.62); font-weight: 500; }
      /* function pointer (dispatch) pill: violet, code font, no file stripe. Placed before .focus so focus still wins. */
      .node.dispatch .card { fill: url(#g-dispatch); stroke: url(#g-rim-violet); stroke-width: 1.2; }
      .node.dispatch .top { fill: rgba(214,202,255,.7); }
      .node.dispatch .name { font-family: ${CODE_FONT}; font-weight: 600; }
      .node .glyph { font: italic 700 13px ${CODE_FONT}; fill: ${VIOLET}; }
      .node.focus .card { fill: url(#g-focus);stroke: url(#g-rim-amber); stroke-width: 1.6; filter: url(#glow-amber); }
      .cat-root.focus .card { fill: url(#g-root); stroke: url(#g-rim-amber); filter: url(#glow-amber); }
      .node.match .card { stroke: #ffd84d; stroke-width: 2.5; }
      .node.error .card { stroke: #ff5a6e; stroke-width: 2; }
      .node.loading .card { animation: pulse .9s ease-in-out infinite; }
      @keyframes pulse { 50% { opacity: .55; } }
      .badge circle { fill: rgba(20,26,36,0.85); stroke: rgba(255,255,255,0.55); stroke-width: 1; }
      .badge text { font: 700 12px ${UI_FONT}; text-anchor: middle; dominant-baseline: central; fill: #ffffff; }
      .cat-expanded .badge circle, .cat-root .badge circle { stroke: rgba(46,230,197,.6); }
      .cat-collapsed .badge:not(.badge-up) circle { fill: #2ee6c5; stroke: none; }
      .cat-collapsed .badge:not(.badge-up) text { fill: #04201b; }
      .badge-up.can circle { fill: #2ee6c5; stroke: none; }
      .badge-up.can text { fill: #04201b; }
      .node .badge-up.can circle { fill: #2ee6c5; stroke: none; }
      .node .badge-up.can text { fill: #04201b; }
      /* dispatch badges: violet, placed last so they beat the teal rules above */
      .node.dispatch .badge circle { stroke: rgba(169,139,255,.6); }
      .node.dispatch .badge:not(.badge-up) circle, .node.dispatch .badge-up.can circle { fill: ${VIOLET}; stroke: none; }
      .node.dispatch .badge:not(.badge-up) text, .node.dispatch .badge-up.can text { fill: #1a0d3d; }
      .node:hover .card { stroke-width: 1.6; }
      #edges, #groups { transition: opacity .25s ease; }
      #edges.moving, #groups.moving { opacity: 0; transition: none; }
      .group { fill: #ffffff; fill-opacity: .035; stroke-opacity: .45; stroke-width: 1; }
      .group-label { font: 600 10px ${UI_FONT}; letter-spacing: 1px; }
      .edge { cursor: pointer; }
      .edge .line { fill: none; stroke: ${EDGE}; stroke-width: 1.3; marker-end: url(#arrow); }
      .edge.cond .line { stroke-dasharray: 6 4; }
      .edge.loop .line { stroke-dasharray: 1.5 3.5; stroke-linecap: round; }
      .edge.ptr .line { stroke: ${VIOLET}; stroke-width: 1.5; stroke-dasharray: 2 4 8 4; stroke-linecap: round; marker-end: url(#arrow-ptr); }
      .edge .hit { fill: none; stroke: transparent; stroke-width: 14; }
      .edge.focus-out .line { stroke: ${ACCENT}; stroke-width: 1.7; marker-end: url(#arrow-acc); filter: drop-shadow(0 0 3px rgba(46,230,197,.6)); }
      .edge.hl .line { stroke: ${HL}; stroke-width: 2.4; marker-end: url(#arrow-hl); filter: drop-shadow(0 0 4px rgba(255,181,71,.7)); }
      .dimmed .node:not(.hl), .dimmed .edge:not(.hl) { opacity: .12; }
      #pill { pointer-events: none; }
      #pill rect { fill: rgba(16,20,30,0.78); stroke: rgba(255,255,255,0.45); stroke-width: 1; filter: drop-shadow(0 1px 3px rgba(0,0,0,.4)); }
      #pill.cond rect { stroke: ${HL}; }
      #pill.loop rect { stroke: ${ACCENT}; }
      #pill.ptr rect { stroke: ${VIOLET}; }
      #pill text { font: 11px ${CODE_FONT}; fill: #ffffff; text-anchor: middle; dominant-baseline: central; }
      .panning, .panning * { cursor: grabbing !important; }
    `;
  }

  vscode.postMessage({ type: 'ready' });
})();
