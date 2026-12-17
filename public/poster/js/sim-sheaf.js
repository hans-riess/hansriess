// Scene 1: one team, one graph, one flow, two Laplacians.
//
// Four ground robots carry (position, velocity) in R^4; two drones carry (position, velocity,
// altitude) in R^5. The scene runs the flow twice from the same start.
//
//   Graph Laplacian. Every link compares the whole shared state, so every vehicle is driven to
//   the same position and velocity: a rendezvous, which for vehicles is a collision.
//
//   Sheaf Laplacian. Each link has its own comparison space. Links between ground robots compare
//   velocity and position up to an offset (a formation); the link between the drones compares
//   velocity and altitude; links between a drone and a ground robot compare velocity only.
//
// With d the coboundary of the sheaf and b the offsets, the flow is x' = -a d^T (d x - b), plus
// p' = v so that the vehicles travel. The readouts are computed from d each time the links
// change: dim ker d (the global sections) and the smallest positive eigenvalue of d^T d (the
// spectral gap).
(function () {
  'use strict';
  var P = window.POSTER, C = P.colors;
  var W = 552, H = 368, CX = W / 2, CY = H / 2 - 8, TILE = 46;   // the view sits a little high, clear of the line of text at the bottom
  var ALPHA = 0.8;
  var T_SHEAF = 5.5;     // seconds of the graph Laplacian before the sheaf Laplacian takes over
  var T_GUST = 10;       // seconds into the sheaf run when a gust hits one ground robot
  var GUST = [-26, 52];
  var TRAIL = 2.6;       // seconds of trail behind each vehicle
  var ROVER = '#FFA657';

  // start positions and velocities; the mean velocity points east
  var AGENTS = [
    { kind: 'rover', p: [-70, 128], v: [4, 36] },
    { kind: 'rover', p: [196, 66], v: [62, -26] },
    { kind: 'rover', p: [44, -62], v: [18, -42] },
    { kind: 'rover', p: [-214, 10], v: [46, 30] },
    { kind: 'drone', p: [171, -93], v: [44, 18], h: 0.92 },
    { kind: 'drone', p: [-175, -45], v: [13, -24], h: 0.16 }
  ];
  // the formation that the ground robots agree on: a kite that points east
  var SHAPE = [[122, 0], [10, -66], [-100, 0], [10, 66]];
  var EDGES = [
    { i: 0, j: 1, type: 'f' }, { i: 1, j: 2, type: 'f' }, { i: 2, j: 3, type: 'f' }, { i: 3, j: 0, type: 'f' },
    { i: 4, j: 5, type: 'a' }, { i: 4, j: 0, type: 'v' }, { i: 5, j: 2, type: 'v' }
  ];
  // which coordinates of a stalk each kind of link compares: g is the graph Laplacian (everything
  // shared), f a formation link, a the altitude link, v a velocity link
  var COMPS = { g: [0, 1, 2, 3], f: [0, 1, 2, 3], a: [2, 3, 4], v: [2, 3] };
  var LINK = { g: [C.steel, 3.5], f: [C.teal, 5], a: [C.gold, 5], v: [C.white, 3.5] };
  var CUTS = [[], [6], [6, 5]];      // which links the X key removes at each press

  var S = { cut: 0, t: 0 }, G = {};

  function eigenvalues(Lin) {       // cyclic Jacobi for a symmetric matrix
    var n = Lin.length, A = Lin.map(function (r) { return Array.prototype.slice.call(r); });
    for (var sweep = 0; sweep < 60; sweep++) {
      var off = 0;
      for (var p = 0; p < n; p++) for (var q = p + 1; q < n; q++) off += A[p][q] * A[p][q];
      if (off < 1e-22) break;
      for (p = 0; p < n; p++) for (q = p + 1; q < n; q++) {
        if (Math.abs(A[p][q]) < 1e-15) continue;
        var th = (A[q][q] - A[p][p]) / (2 * A[p][q]);
        var t = (th >= 0 ? 1 : -1) / (Math.abs(th) + Math.sqrt(th * th + 1));
        var c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (var k = 0; k < n; k++) { var akp = A[k][p], akq = A[k][q]; A[k][p] = c * akp - s * akq; A[k][q] = s * akp + c * akq; }
        for (k = 0; k < n; k++) { var apk = A[p][k], aqk = A[q][k]; A[p][k] = c * apk - s * aqk; A[q][k] = s * apk + c * aqk; }
      }
    }
    return A.map(function (r, i) { return r[i]; }).sort(function (a, b) { return a - b; });
  }

  // the coboundary for one of the two Laplacians: each row says that x[a] - x[c] should equal b
  function build(mode) {
    var active = EDGES.map(function (_, k) { return CUTS[S.cut].indexOf(k) < 0; });
    var off = [], n = 0, rows = [];
    AGENTS.forEach(function (a) { off.push(n); n += (mode === 'sheaf' && a.kind === 'drone') ? 5 : 4; });
    EDGES.forEach(function (e, k) {
      if (!active[k]) return;
      var type = mode === 'sheaf' ? e.type : 'g';
      COMPS[type].forEach(function (c) {
        rows.push({ a: off[e.i] + c, c: off[e.j] + c, b: (type === 'f' && c < 2) ? SHAPE[e.i][c] - SHAPE[e.j][c] : 0 });
      });
    });
    var L = [];
    for (var a = 0; a < n; a++) L.push(new Float64Array(n));
    rows.forEach(function (r) { L[r.a][r.a]++; L[r.c][r.c]++; L[r.a][r.c]--; L[r.c][r.a]--; });
    var ev = eigenvalues(L);
    return {
      mode: mode, n: n, off: off, rows: rows, active: active,
      dim: ev.filter(function (l) { return l < 1e-9; }).length,
      gap: ev.filter(function (l) { return l >= 1e-9; })[0] || 0
    };
  }

  function energy() {               // |d x - b|^2, the disagreement that the flow dissipates
    var s = 0, x = S.x;
    S.m.rows.forEach(function (r) { var e = x[r.a] - x[r.c] - r.b; s += e * e; });
    return s;
  }

  function start(mode) {            // both Laplacians start from the same positions and velocities
    var m = S.m = build(mode);
    S.x = new Float64Array(m.n);
    AGENTS.forEach(function (a, i) {
      var o = m.off[i];
      S.x[o] = a.p[0]; S.x[o + 1] = a.p[1]; S.x[o + 2] = a.v[0]; S.x[o + 3] = a.v[1];
      if (mode === 'sheaf' && a.kind === 'drone') S.x[o + 4] = a.h;
    });
    S.t0 = S.t; S.gust = -1; S.e0 = energy() || 1;
    S.trail = AGENTS.map(function () { return []; });
  }

  // after a press of X the scene goes straight to the sheaf Laplacian
  function reset() { S.t = 0; start(S.cut ? 'sheaf' : 'graph'); }

  function step(dt) {
    S.t += dt;
    if (S.m.mode === 'graph' && S.t >= T_SHEAF) start('sheaf');
    var m = S.m, x = S.x, a;
    if (m.mode === 'sheaf' && S.cut < 2 && S.gust < 0 && S.t - S.t0 > T_GUST) {   // not once the team has split: the groups would part
      S.gust = S.t; x[m.off[3] + 2] += GUST[0]; x[m.off[3] + 3] += GUST[1];
    }
    // explicit Euler; dt <= 0.05 and a * lambda_max < 6, so the step is stable
    var dx = new Float64Array(m.n);
    m.rows.forEach(function (r) { var e = ALPHA * (x[r.a] - x[r.c] - r.b); dx[r.a] -= e; dx[r.c] += e; });
    m.off.forEach(function (o) { dx[o] += x[o + 2]; dx[o + 1] += x[o + 3]; });
    for (a = 0; a < m.n; a++) x[a] += dt * dx[a];
    m.off.forEach(function (o, i) {
      var tr = S.trail[i];
      tr.push([S.t, x[o], x[o + 1]]);
      while (tr.length && tr[0][0] < S.t - TRAIL) tr.shift();
    });
  }

  // --- drawing
  function label(parent, anchor, fill) {     // a line of text on a dark plate, so it reads over the trails
    var g = P.svg('g', {}, parent);
    var plate = P.svg('rect', { height: 38, rx: 8, fill: 'rgba(14, 18, 24, 0.86)' }, g);
    var t = P.svg('text', { 'text-anchor': anchor, fill: fill, 'font-family': 'Inter, sans-serif', 'font-size': 26, 'font-weight': 700 }, g);
    return { g: g, plate: plate, text: t, shown: null };
  }
  function say(l, str, x, y, fill) {
    if (l.shown !== str) {
      l.shown = str; l.text.textContent = str;
      l.g.setAttribute('opacity', str ? 1 : 0);
      if (str) {
        var w = l.text.getComputedTextLength() + 28;
        P.set(l.plate, { x: (l.text.getAttribute('text-anchor') === 'middle' ? x - w / 2 : x - 14).toFixed(1), y: y - 28, width: w.toFixed(1) });
      }
    }
    P.set(l.text, { x: x, y: y });
    if (fill) l.text.setAttribute('fill', fill);
  }

  function vehicle(parent, kind) {
    var g = P.svg('g', {}, parent), out = { g: g, gauge: null };
    out.arrow = P.svg('line', { stroke: C.white, 'stroke-width': 3.2, 'stroke-linecap': 'round', 'marker-end': 'url(#arena-ah)' }, g);
    if (kind === 'drone') {
      P.svg('path', { d: 'M-14,-14 L14,14 M-14,14 L14,-14', stroke: C.blue, 'stroke-width': 4.5, 'stroke-linecap': 'round' }, g);
      [[-14, -14], [14, -14], [-14, 14], [14, 14]].forEach(function (c) {
        P.svg('circle', { cx: c[0], cy: c[1], r: 9, fill: C.navy, stroke: C.blue, 'stroke-width': 3.2 }, g);
      });
      P.svg('circle', { r: 7.5, fill: C.blue }, g);
      out.gaugeG = P.svg('g', {}, g);
      P.svg('rect', { x: -39, y: -22, width: 9, height: 44, rx: 4, fill: 'rgba(255,255,255,0.20)' }, out.gaugeG);
      out.gauge = P.svg('rect', { x: -39, width: 9, rx: 4, fill: C.gold }, out.gaugeG);
    } else {
      P.svg('rect', { x: -20, y: -15, width: 9, height: 30, rx: 4, fill: C.steel }, g);
      P.svg('rect', { x: 11, y: -15, width: 9, height: 30, rx: 4, fill: C.steel }, g);
      P.svg('rect', { x: -14, y: -12, width: 28, height: 24, rx: 6, fill: ROVER, stroke: C.navy, 'stroke-width': 2.5 }, g);
    }
    return out;
  }

  function init() {
    var svg = document.getElementById('arena');
    var defs = P.svg('defs', {}, svg);
    G.floor = P.svg('pattern', { id: 'arena-floor', width: TILE, height: TILE, patternUnits: 'userSpaceOnUse' }, defs);
    P.svg('rect', { x: 1, y: 1, width: TILE - 2, height: TILE - 2, rx: 4, fill: 'rgba(255,255,255,0.075)' }, G.floor);
    var mk = P.svg('marker', { id: 'arena-ah', viewBox: '0 0 10 10', refX: 7, refY: 5, markerWidth: 5, markerHeight: 5, orient: 'auto' }, defs);
    P.svg('path', { d: 'M0,0 L10,5 L0,10 z', fill: C.white }, mk);
    P.svg('rect', { x: 0, y: 0, width: W, height: H, fill: 'url(#arena-floor)' }, svg);
    G.trails = AGENTS.map(function (a) {
      return P.svg('polyline', { fill: 'none', stroke: a.kind === 'drone' ? C.blue : ROVER, 'stroke-width': 5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: 0.42 }, svg);
    });
    G.edges = EDGES.map(function () { return P.svg('line', { 'stroke-linecap': 'round' }, svg); });
    G.agents = AGENTS.map(function (a) { return vehicle(svg, a.kind); });
    G.hit = P.svg('circle', { fill: 'none', stroke: C.red, 'stroke-width': 4, opacity: 0 }, svg);
    G.crash = P.svg('g', { opacity: 0 }, svg);
    P.svg('circle', { r: 40, fill: 'rgba(255,100,120,0.16)', stroke: C.red, 'stroke-width': 5 }, G.crash);
    P.svg('path', { d: 'M-17,-17 l34,34 m0,-34 l-34,34', stroke: C.red, 'stroke-width': 6, 'stroke-linecap': 'round' }, G.crash);
    G.mode = label(svg, 'middle', C.white);
    G.gustLabel = label(svg, 'middle', C.red);
    G.badge = label(svg, 'middle', C.white);
    reset();
  }

  function render() {
    var m = S.m, x = S.x, n = AGENTS.length, sheaf = m.mode === 'sheaf', i;
    var cx = 0, cy = 0;
    m.off.forEach(function (o) { cx += x[o] / n; cy += x[o + 1] / n; });
    var scr = m.off.map(function (o) { return [CX + x[o] - cx, CY + x[o + 1] - cy]; });
    var mod = function (v) { return ((v % TILE) + TILE) % TILE; };
    G.floor.setAttribute('patternTransform', 'translate(' + mod(CX - cx).toFixed(2) + ',' + mod(CY - cy).toFixed(2) + ')');

    for (i = 0; i < n; i++) {
      G.trails[i].setAttribute('points', S.trail[i].map(function (q) { return (CX + q[1] - cx).toFixed(1) + ',' + (CY + q[2] - cy).toFixed(1); }).join(' '));
      var o = m.off[i], a = G.agents[i];
      a.g.setAttribute('transform', 'translate(' + scr[i][0].toFixed(1) + ',' + scr[i][1].toFixed(1) + ')');
      var vx = x[o + 2], vy = x[o + 3], sp = Math.hypot(vx, vy) || 1, len = Math.min(52, 10 + sp * 0.75);
      P.set(a.arrow, { x1: (vx / sp * 25).toFixed(1), y1: (vy / sp * 25).toFixed(1), x2: (vx / sp * (25 + len)).toFixed(1), y2: (vy / sp * (25 + len)).toFixed(1) });
      if (a.gauge) {
        a.gaugeG.setAttribute('opacity', sheaf ? 1 : 0);
        var hh = 44 * P.clamp(sheaf ? x[o + 4] : 0, 0, 1);
        P.set(a.gauge, { y: (22 - hh).toFixed(1), height: hh.toFixed(1) });
      }
    }
    EDGES.forEach(function (e, k) {
      var on = m.active[k], style = LINK[sheaf ? e.type : 'g'];
      P.set(G.edges[k], {
        x1: scr[e.i][0].toFixed(1), y1: scr[e.i][1].toFixed(1), x2: scr[e.j][0].toFixed(1), y2: scr[e.j][1].toFixed(1),
        stroke: style[0], 'stroke-width': on ? style[1] : 3, opacity: on ? 0.92 : 0.38, 'stroke-dasharray': on ? 'none' : '3 10'
      });
    });

    var rel = energy() / S.e0, spread = 0;
    for (i = 0; i < n; i++) for (var j = i + 1; j < n; j++) spread = Math.max(spread, Math.hypot(scr[i][0] - scr[j][0], scr[i][1] - scr[j][1]));
    var crashed = !sheaf && spread < 26;
    P.set(G.crash, { opacity: crashed ? 1 : 0, transform: 'translate(' + CX + ',' + CY + ')' });
    say(G.mode, sheaf ? 'Sheaf Laplacian' : 'Graph Laplacian', CX, 40, sheaf ? C.teal : C.red);
    say(G.badge, crashed ? 'all states equal: collision'
      : (sheaf && rel < 0.0002 ? (S.cut === 2 ? 'two groups, each in agreement' : 'global section: every link agrees') : ''),
      CX, H - 20, sheaf ? C.teal : C.red);
    var since = S.gust < 0 ? 9 : S.t - S.gust;
    P.set(G.hit, { cx: scr[3][0].toFixed(1), cy: scr[3][1].toFixed(1), r: (26 + 40 * since).toFixed(1), opacity: P.clamp(1 - since / 0.9, 0, 1).toFixed(2) });
    say(G.gustLabel, since < 1.6 ? 'gust' : '', P.clamp(scr[3][0], 60, W - 60), P.clamp(scr[3][1] - 44, 40, H - 20));

    document.getElementById('s1-eq-graph').hidden = sheaf;
    document.getElementById('s1-eq-sheaf').hidden = !sheaf;
    document.getElementById('s1-legend-graph').hidden = sheaf;
    document.getElementById('s1-legend-sheaf').hidden = !sheaf;
    document.getElementById('s1-bar').style.width = (100 * Math.min(1, Math.pow(rel, 0.35))).toFixed(1) + '%';   // compressed, so that the gust still shows
    document.getElementById('s1-dim').textContent = m.dim;
    document.getElementById('s1-gap').textContent = m.gap.toFixed(2);
    document.getElementById('s1-note').textContent = ['', 'one link cut: slower', 'two links cut: two groups'][S.cut];
  }

  P.scenes.push({
    id: 'sheaf', rootId: 'scene-sheaf', duration: 24,
    part: 'Part 1 \u00b7 Decentralized coordination of heterogeneous teams',
    title: 'Agree only on what each link requires',
    caption: 'Each link of a <b>sheaf Laplacian</b> has its own comparison space. Matrix-weighted consensus is the special case of equal maps. <span class="cite-tag" data-cite="C9 C10">CDC \u201925</span>',
    init: init, reset: reset, step: step, render: render,
    home: function () { S.cut = 0; },
    key: function (k) {
      if (k !== 'x') return false;
      S.cut = (S.cut + 1) % CUTS.length;
      reset(); P.restartClock();
      return true;
    }
  });
  // The sheaf Laplacian with `cut` links removed, and the scene's start, for the convergence plot
  // in js/theorems.js. Leaves the running scene as it was.
  function model(cut) {
    var keep = S.cut;
    S.cut = cut;
    var m = build('sheaf');
    S.cut = keep;
    var x0 = new Float64Array(m.n);
    AGENTS.forEach(function (a, i) {
      var o = m.off[i];
      x0[o] = a.p[0]; x0[o + 1] = a.p[1]; x0[o + 2] = a.v[0]; x0[o + 3] = a.v[1];
      if (a.kind === 'drone') x0[o + 4] = a.h;
    });
    return { n: m.n, rows: m.rows, gap: m.gap, dim: m.dim, x0: x0, alpha: ALPHA };
  }

  P._sheaf = { S: S, AGENTS: AGENTS, EDGES: EDGES, energy: energy, model: model };
})();
