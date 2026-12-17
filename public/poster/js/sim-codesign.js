// Scene 3: a co-design diagram of two layers, and what their interface lets through.
//
// The diagram is the one in the research statement (research/figures/codesign-1.pdf, drawn by
// mcdp): a task allocator provides deliveries and requires routes, a fleet and some risk; a
// trajectory planner provides routes and requires compute cores and some risk. The allocator's
// requirement for routes meets the planner's provision of routes at the interface.
//
// Rated alone, each layer promises 30 deliveries per wave. Requests then run through the
// composed stack: with the thin interface 12 of 30 get across, and with the wider one all 30 do.
// The numbers 30 and 12 are from the AFRL worked example in the research statement. The moving
// dots are an illustration of that count and say nothing about why a request is lost. No
// residual value is shown because the statement gives none.
(function () {
  'use strict';
  var P = window.POSTER, C = P.colors;
  var FN = '#5EE0A0', RS = '#FFA657';      // functionality provided, resource required
  var PROMISED = 30, KEPT = 12;
  var T_THIN = 5, T_WIDE = 14;             // start of each wave in the automatic run
  var FIRST = 0.6, EVERY = 0.2;            // when the requests of a wave set out
  var LEG = { enter: 0.35, inside: 0.75, node: 1.3, out: 1.7, fall: 2.05 };   // a request's timetable
  var A = { x: 190, y: 94, w: 176, h: 124 }, B = { x: 540, y: 28, w: 176, h: 124 };
  var NODE = [453, 90], IN = [152, 156];
  var CURVE = [[366, 122], [404, 122], [408, 90], [453, 90]];   // allocator to the interface
  var S = { t: 0, mode: 'rate', wave: 0, manual: false }, G = {};

  // which of the 30 requests cross the thin interface: 12 of them, spread evenly
  var PASS = [];
  for (var k = 0; k < PROMISED; k++) PASS.push(Math.floor((k + 1) * KEPT / PROMISED) > Math.floor(k * KEPT / PROMISED));

  function crossing(mode) { return PASS.filter(function (p) { return mode === 'wide' || p; }).length; }
  function delivered() {             // requests that have reached the planner so far in this wave
    var n = 0;
    for (var k = 0; k < PROMISED; k++) {
      if ((S.mode === 'wide' || PASS[k]) && S.wave >= FIRST + k * EVERY + LEG.out) n++;
    }
    return S.mode === 'rate' ? 0 : n;
  }

  function text(parent, x, y, str, size, fill, weight, anchor) {
    var t = P.svg('text', { x: x, y: y, fill: fill || C.white, 'font-size': size, 'font-weight': weight || 500, 'text-anchor': anchor || 'middle', 'font-family': 'Inter, sans-serif' }, parent);
    t.textContent = str;
    return t;
  }
  function bezier(c, u) {
    var v = 1 - u, a = v * v * v, b = 3 * v * v * u, d = 3 * v * u * u, e = u * u * u;
    return [a * c[0][0] + b * c[1][0] + d * c[2][0] + e * c[3][0], a * c[0][1] + b * c[1][1] + d * c[2][1] + e * c[3][1]];
  }
  var lerp = function (p, q, u) { return [p[0] + u * (q[0] - p[0]), p[1] + u * (q[1] - p[1])]; };

  function init() {
    var svg = document.getElementById('codesign');
    var wire = function (d, color, dotted, parent) {
      return P.svg('path', { d: d, fill: 'none', stroke: color, 'stroke-width': 4.5, 'stroke-linecap': 'round', 'stroke-dasharray': dotted ? '3 10' : undefined }, parent || svg);
    };
    var pill = function (x, cy, w, label, color) {
      P.svg('rect', { x: x, y: cy - 22, width: w, height: 44, rx: 12, fill: color, 'fill-opacity': 0.16, stroke: color, 'stroke-width': 2.5 }, svg);
      text(svg, x + w / 2, cy + 9, label, 26, color, 650);
    };
    G.mode = text(svg, 2, 36, '', 28, C.goldLt, 700, 'start');

    // what the composed system provides, and what it requires
    pill(2, 156, 150, 'deliveries', FN);
    wire('M152,156 L190,156', FN);
    G.dots = [
      wire('M716,62 L770,62', RS, true),                                    // planner: cores
      wire('M716,114 C748,114 754,130 754,156 L754,246', RS, true),         // planner: risk
      wire('M278,218 L278,246', RS, true),                                  // allocator: fleet
      wire('M366,190 C420,190 400,268 460,268 L732,268', RS, true),         // allocator: risk
      wire('M776,268 L792,268', RS, true)                                   // the summed risk
    ];
    pill(770, 62, 92, 'cores', RS);
    pill(234, 268, 88, 'fleet', RS);
    pill(792, 268, 70, 'risk', RS);
    P.svg('rect', { x: 732, y: 246, width: 44, height: 44, rx: 9, fill: 'rgba(14,18,24,0.8)', stroke: C.mist, 'stroke-width': 2.5 }, svg);
    P.svg('path', { d: 'M744,268 h20 M754,258 v20', stroke: FN, 'stroke-width': 3.5, 'stroke-linecap': 'round' }, svg);

    // the interface: routes required by the allocator, routes provided by the planner
    G.iface = P.svg('g', { 'data-tip': 'cd-iface' }, svg);
    var c = CURVE, curve = 'M' + c[0] + ' C' + c[1] + ' ' + c[2] + ' ' + c[3], run = curve + ' L' + B.x + ',' + NODE[1];
    P.svg('path', { d: run, fill: 'none', stroke: 'transparent', 'stroke-width': 44 }, G.iface);   // easier to point at
    G.cable = P.svg('path', { d: run, fill: 'none', stroke: C.teal, 'stroke-width': 20, 'stroke-linecap': 'round', opacity: 0 }, G.iface);
    G.dots.push(wire(curve, RS, true, G.iface));
    wire('M' + NODE + ' L' + B.x + ',' + NODE[1], FN, false, G.iface);
    G.halo = P.svg('circle', { cx: NODE[0], cy: NODE[1], r: 25, fill: 'none', stroke: C.red, 'stroke-width': 4, opacity: 0 }, G.iface);
    G.node = P.svg('circle', { cx: NODE[0], cy: NODE[1], r: 17, fill: '#12171E', stroke: C.mist, 'stroke-width': 3 }, G.iface);
    text(G.iface, NODE[0], NODE[1] + 9, '≤', 26, C.white, 700);
    text(G.iface, NODE[0], NODE[1] - 34, 'routes', 26, C.mist, 600);

    // the two layers
    var box = function (b, tip, l1, l2) {
      var g = P.svg('g', { 'data-tip': tip }, svg);
      var r = P.svg('rect', { x: b.x, y: b.y, width: b.w, height: b.h, rx: 14, fill: C.gold, 'fill-opacity': 0.2, stroke: C.gold, 'stroke-width': 3 }, g);
      text(g, b.x + b.w / 2, b.y + b.h / 2 - 6, l1, 27, C.white, 750);
      text(g, b.x + b.w / 2, b.y + b.h / 2 + 26, l2, 27, C.white, 750);
      return r;
    };
    G.boxA = box(A, 'cd-alloc', 'Task', 'allocator');
    G.boxB = box(B, 'cd-plan', 'Trajectory', 'planner');
    G.chipA = text(svg, A.x + A.w / 2, A.y - 14, 'alone: 30', 26, C.goldLt, 650);
    G.chipB = text(svg, B.x + B.w / 2, B.y + B.h + 34, 'alone: 30', 26, C.goldLt, 650);

    G.tokens = PASS.map(function () { return P.svg('circle', { r: 7.5, stroke: '#12171E', 'stroke-width': 2, opacity: 0, 'pointer-events': 'none' }, svg); });
    reset();
  }

  function reset() { S.t = 0; S.mode = 'rate'; S.wave = 0; S.manual = false; }

  function step(dt) {
    S.t += dt; S.wave += dt;
    if (S.manual) return;
    var mode = S.t < T_THIN ? 'rate' : (S.t < T_WIDE ? 'thin' : 'wide');
    if (mode !== S.mode) { S.mode = mode; S.wave = 0; }
  }

  function render() {
    var wide = S.mode === 'wide', rate = S.mode === 'rate', w = S.wave;
    var busyA = 0, busyB = 0;

    G.tokens.forEach(function (tk, k) {
      var u = w - FIRST - k * EVERY, ok = wide || PASS[k], at = null, fade = 1, lost = false;
      if (rate || u < 0) at = null;
      else if (u < LEG.enter) at = lerp(IN, [A.x, IN[1]], u / LEG.enter);
      else if (u < LEG.inside) busyA = 1;
      else if (u < LEG.node) at = bezier(CURVE, (u - LEG.inside) / (LEG.node - LEG.inside));
      else if (ok && u < LEG.out) at = lerp(NODE, [B.x, NODE[1]], (u - LEG.node) / (LEG.out - LEG.node));
      else if (ok) { if (u < LEG.out + 0.3) busyB = 1; }
      else if (u < LEG.fall) {
        var v = (u - LEG.node) / (LEG.fall - LEG.node);
        at = [NODE[0] + 6 * v, NODE[1] + 22 + 44 * v * v]; fade = 1 - v * v; lost = true;
      }
      if (!at) { tk.setAttribute('opacity', 0); return; }
      P.set(tk, { cx: at[0].toFixed(1), cy: at[1].toFixed(1), fill: lost ? C.red : C.white, opacity: fade.toFixed(2) });
    });

    // rated alone, the layers light up one after the other
    if (rate) { busyA = w > 0.5 && w < 2.6 ? 1 : 0; busyB = w >= 2.6 && w < 4.7 ? 1 : 0; }
    P.set(G.boxA, { 'fill-opacity': busyA ? 0.5 : 0.2, stroke: busyA ? C.goldLt : C.gold, 'stroke-width': busyA ? 5 : 3 });
    P.set(G.boxB, { 'fill-opacity': busyB ? 0.5 : 0.2, stroke: busyB ? C.goldLt : C.gold, 'stroke-width': busyB ? 5 : 3 });
    G.chipA.setAttribute('opacity', rate ? P.ease((w - 0.5) / 0.4).toFixed(2) : 0.7);
    G.chipB.setAttribute('opacity', rate ? P.ease((w - 2.6) / 0.4).toFixed(2) : 0.7);

    var march = (-(S.t * 20) % 13).toFixed(1);
    G.dots.forEach(function (d) { d.setAttribute('stroke-dashoffset', rate ? 0 : march); });
    G.cable.setAttribute('opacity', wide ? (0.36 * P.ease(w / 0.6)).toFixed(2) : 0);
    G.halo.setAttribute('opacity', S.mode === 'thin' ? (0.55 + 0.4 * Math.sin(S.t * 5)).toFixed(2) : 0);
    G.node.setAttribute('stroke', rate ? C.mist : (wide ? C.teal : C.red));
    G.mode.textContent = rate ? 'Each layer rated alone' : (wide ? 'Composed, wider interface' : 'Composed, thin interface');
    G.mode.setAttribute('fill', rate ? C.goldLt : (wide ? C.teal : C.red));

    var el = document.getElementById('s3-del');
    el.textContent = rate ? '–' : delivered();
    el.className = rate ? 'wait' : (wide ? 'ok' : 'bad');
    el = document.getElementById('s3-res');
    el.textContent = rate ? '–' : (wide ? '= 1' : '< 1');
    el.className = rate ? 'wait' : (wide ? 'ok' : 'bad');
  }

  P.scenes.push({
    id: 'codesign', rootId: 'scene-codesign', duration: 24,
    part: 'Part 2 · Compositional design with guarantees',
    title: 'Locate the loss at an interface',
    caption: 'Alone, each layer promises 30. Composed, they deliver 12. <b>Graded co-design</b> (<span class="cite-tag" data-cite="C13">CDC \u201926</span>) with a <b>residual</b> (AFRL \u201926) locates the loss.',
    init: init, reset: reset, step: step, render: render,
    key: function (k) {
      if (k !== 'w') return false;
      S.manual = true; S.mode = S.mode === 'wide' ? 'thin' : 'wide'; S.wave = 0;
      P.restartClock();
      return true;
    }
  });
  P._codesign = { S: S, crossing: crossing, delivered: delivered };
})();
