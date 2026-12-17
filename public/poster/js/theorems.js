// The four results in the right-hand panel. Each row has a small plot; pointing at the row opens
// its hover box, which states the result and shows the same plot at full size, with axes.
//
//   flow      [C9]   Sheaf diffusion reaches a global section. Plotted: the disagreement |dx - b|
//                    of the scene 1 sheaf under the flow x' = -a d^T (dx - b), all links and with
//                    one link cut, on a log scale. Computed here from the scene's own matrices.
//                    The dashed lines are e^(-a lambda_2 t), the bound for this linear flow; it
//                    is not part of Theorem 2 of [C9], which gives convergence without a rate.
//   order     [J2]   The Tarski flow stops at the same fixed point under every message order.
//                    Plotted: 20 random schedules on the scene 2 grid, the number of (vehicle,
//                    tile) pairs marked unsafe after each message. Computed here; every run must
//                    end at the same assignment (tools/check.cjs checks it).
//   tame             Tame bifunctions compose under minimization. Plotted, as an illustration:
//                    V(x) = min_u l(x, u) for the polynomial l(x, u) = (u^2 - 1)^2 + (x - u)^2 / 2,
//                    which is neither convex nor smooth.
//   residual         The residual locates lost coupling. Plotted: 30 deliveries rated alone, 12
//                    composed through the thin interface, 30 through the wider one, the numbers
//                    of the AFRL worked example in the research statement.
(function () {
  'use strict';
  var P = window.POSTER, C = P.colors;
  var FN = '#5EE0A0';

  // --- data
  function flowData() {
    var out = [];
    [0, 1].forEach(function (cut) {
      var m = P._sheaf.model(cut), x = Float64Array.from(m.x0), dt = 0.01, T = 6;
      var dis = function () {
        var s = 0;
        m.rows.forEach(function (r) { var e = x[r.a] - x[r.c] - r.b; s += e * e; });
        return Math.sqrt(s);
      };
      var e0 = dis(), pts = [[0, 1]];
      for (var k = 1; k * dt <= T + 1e-9; k++) {
        var dx = new Float64Array(m.n);
        m.rows.forEach(function (r) { var e = m.alpha * (x[r.a] - x[r.c] - r.b); dx[r.a] -= e; dx[r.c] += e; });
        for (var i = 0; i < m.n; i++) x[i] += dt * dx[i];
        if (k % 5 === 0) pts.push([k * dt, dis() / e0]);
      }
      out.push({ cut: cut, gap: m.gap, rate: m.alpha * m.gap, pts: pts });
    });
    return out;
  }

  function orderData() {
    var runs = [];
    for (var s = 1; s <= 20; s++) runs.push(P._tarski.run(7919 * s));
    return runs;
  }

  function tameData() {
    var pts = [];
    for (var x = -2.2; x <= 2.2001; x += 0.02) {
      var best = Infinity;
      for (var u = -3; u <= 3; u += 0.002) {
        var v = Math.pow(u * u - 1, 2) + 0.5 * (x - u) * (x - u);
        if (v < best) best = v;
      }
      pts.push([x, best]);
    }
    return pts;
  }

  // --- drawing. sx, sy map data to the plot box; a box is {x, y, w, h}.
  function scale(box, x0, x1, y0, y1) {
    return {
      x: function (v) { return box.x + (v - x0) / (x1 - x0) * box.w; },
      y: function (v) { return box.y + box.h - (v - y0) / (y1 - y0) * box.h; }
    };
  }
  function line(svg, pts, s, attrs) {
    var d = pts.map(function (p, i) { return (i ? 'L' : 'M') + s.x(p[0]).toFixed(1) + ',' + s.y(p[1]).toFixed(1); }).join(' ');
    var a = { d: d, fill: 'none', 'stroke-linejoin': 'round', 'stroke-linecap': 'round' };
    for (var k in attrs) a[k] = attrs[k];
    return P.svg('path', a, svg);
  }
  function text(svg, x, y, str, attrs) {
    var a = { x: x, y: y, 'class': 'plotlab' };
    for (var k in attrs) a[k] = attrs[k];
    var t = P.svg('text', a, svg);
    t.textContent = str;
    return t;
  }
  // axes for a full-size plot: the y label turned on the left, tick labels at the given values
  function axes(svg, box, s, o) {
    P.svg('path', { d: 'M' + box.x + ',' + box.y + ' V' + (box.y + box.h) + ' H' + (box.x + box.w), 'class': 'plotaxis' }, svg);
    var below = box.y + box.h + 32;
    if (o.xlabel) text(svg, box.x + box.w / 2, below, o.xlabel, { 'text-anchor': 'middle' });
    (o.xticks || []).forEach(function (t) { text(svg, s.x(t[0]), below, t[1], { 'text-anchor': 'middle', fill: C.steel }); });
    (o.yticks || []).forEach(function (t) { text(svg, box.x - 10, s.y(t[0]) + 9, t[1], { 'text-anchor': 'end', fill: C.steel }); });
    var yc = box.y + box.h / 2;
    text(svg, 22, yc, o.ylabel, { 'text-anchor': 'middle', transform: 'rotate(-90 22 ' + yc + ')' });
  }
  function frame(svg) {             // the plot box of a thumbnail or of a hover box
    var vb = svg.viewBox.baseVal;
    return vb.width > 300 ? { x: 104, y: 14, w: vb.width - 120, h: vb.height - 62, big: true }
                          : { x: 6, y: 7, w: vb.width - 12, h: vb.height - 14, big: false };
  }

  function drawFlow(svg, data) {
    var box = frame(svg), lo = -4.3, s = scale(box, 0, 6, lo, 0.15);
    var log = function (pts) { return pts.map(function (p) { return [p[0], Math.max(lo, Math.log10(p[1]))]; }); };
    var color = [C.teal, C.goldLt];
    if (box.big) {
      [0, -1, -2, -3, -4].forEach(function (k) {
        P.svg('line', { x1: box.x, x2: box.x + box.w, y1: s.y(k), y2: s.y(k), 'class': 'plotgrid' }, svg);
      });
      axes(svg, box, s, { xlabel: 'time', ylabel: 'disagreement', xticks: [[0, '0'], [6, '6 s']],
        yticks: [[0, '1'], [-2, '10\u207b\u00b2'], [-4, '10\u207b\u2074']] });
    }
    data.forEach(function (d, i) {
      if (box.big) {             // the bound e^(-a lambda_2 t) of the linear flow, dashed
        line(svg, [[0, 0], [6, Math.max(lo, -d.rate * 6 / Math.LN10)]], s,
          { stroke: color[i], 'stroke-width': 3, 'stroke-dasharray': '4 9', opacity: 0.85 });
      }
      line(svg, log(d.pts), s, { stroke: color[i], 'stroke-width': box.big ? 6 : 4 });
    });
    if (box.big) {
      text(svg, s.x(0.3), s.y(-2.95), 'one link cut, \u03bb\u2082 = ' + data[1].gap.toFixed(2), { fill: C.goldLt });
      text(svg, s.x(0.3), s.y(-3.75), 'all links, \u03bb\u2082 = ' + data[0].gap.toFixed(2), { fill: C.teal });
    }
  }

  function drawOrder(svg, runs) {
    var box = frame(svg), n = 0, top = 0, bottom = runs[0].marks[0];
    if (!box.big) runs = runs.slice(0, 5);
    runs.forEach(function (r) { n = Math.max(n, r.marks.length - 1); top = Math.max(top, r.marks[r.marks.length - 1]); });
    var s = scale(box, 0, n, bottom - 2, top + 4);
    if (box.big) axes(svg, box, s, { xlabel: 'messages delivered', ylabel: 'unsafe marks', xticks: [[0, '0'], [n, String(n)]],
      yticks: [[bottom, String(bottom)], [top, String(top)]] });
    runs.forEach(function (r) {
      var pts = [];
      r.marks.forEach(function (v, k) { if (k) pts.push([k, r.marks[k - 1]]); pts.push([k, v]); });
      line(svg, pts, s, { stroke: C.blue, 'stroke-width': box.big ? 3 : 2, opacity: box.big ? 0.5 : 0.7 });
    });
    P.svg('line', { x1: box.x, x2: box.x + box.w, y1: s.y(top), y2: s.y(top), stroke: C.goldLt, 'stroke-width': box.big ? 3 : 2.5, 'stroke-dasharray': box.big ? '8 8' : '5 4' }, svg);
    if (!box.big) return;
    runs.forEach(function (r) {
      var last = r.marks.length - 1;
      P.svg('circle', { cx: s.x(last).toFixed(1), cy: s.y(r.marks[last]).toFixed(1), r: 6.5, fill: C.goldLt, stroke: C.navy, 'stroke-width': 2 }, svg);
    });
    text(svg, box.x + box.w, s.y(top) - 16, 'every run stops at the same plan', { 'text-anchor': 'end', fill: C.goldLt });
    text(svg, s.x(n * 0.42), s.y(bottom + (top - bottom) * 0.22), runs.length + ' random message orders', { fill: C.blue });
  }

  function drawTame(svg, pts) {
    var box = frame(svg), s = scale(box, -2.2, 2.2, 0, 1.45);
    if (box.big) axes(svg, box, s, { xlabel: 'state x', ylabel: 'V(x)', xticks: [[-2, '\u22122'], [2, '2']], yticks: [[0, '0'], [1, '1']] });
    line(svg, pts, s, { stroke: C.goldLt, 'stroke-width': box.big ? 6 : 4 });
    var k = pts.reduce(function (b, p) { return Math.abs(p[0]) < Math.abs(b[0]) ? p : b; });
    P.svg('circle', { cx: s.x(k[0]), cy: s.y(k[1]), r: box.big ? 9 : 4, fill: 'none', stroke: C.white, 'stroke-width': box.big ? 3 : 2 }, svg);
    if (box.big) {
      text(svg, s.x(0), s.y(k[1]) - 24, 'a kink: not smooth', { 'text-anchor': 'middle', fill: C.white });
      text(svg, s.x(-1.15), s.y(1.18), 'two minima: not convex', { 'text-anchor': 'middle', fill: C.mist });
    }
  }

  function drawResidual(svg) {
    var box = frame(svg), s = scale(box, 0, 3, 0, box.big ? 40 : 32);
    var bars = [
      { v: 30, color: C.steel, label: 'rated alone', note: '' },
      { v: 12, color: C.red, label: 'thin interface', note: 'residual < 1' },
      { v: 30, color: C.teal, label: 'wider interface', note: 'residual = 1' }
    ];
    if (box.big) axes(svg, box, s, { ylabel: 'deliveries', yticks: [[0, '0'], [30, '30']] });
    bars.forEach(function (b, i) {
      var w = box.w / 3 * (box.big ? 0.62 : 0.64), x = s.x(i + 0.5) - w / 2;
      P.svg('rect', { x: x.toFixed(1), y: s.y(b.v).toFixed(1), width: w.toFixed(1), height: (s.y(0) - s.y(b.v)).toFixed(1), rx: box.big ? 6 : 2, fill: b.color, opacity: 0.9 }, svg);
      if (!box.big) return;
      text(svg, s.x(i + 0.5), box.y + box.h + 32, b.label, { 'text-anchor': 'middle' });
      text(svg, s.x(i + 0.5), s.y(b.v) + 40, String(b.v), { 'text-anchor': 'middle', 'class': 'plotnum', fill: C.navy });
      if (b.note) text(svg, s.x(i + 0.5), s.y(b.v) - 12, b.note, { 'text-anchor': 'middle', fill: b.color, 'font-weight': 650 });
    });
  }

  var DRAW = { flow: drawFlow, order: drawOrder, tame: drawTame, residual: drawResidual };

  P.theorems = {
    data: {},
    init: function () {
      var d = this.data;
      d.flow = flowData(); d.order = orderData(); d.tame = tameData(); d.residual = null;
      Object.keys(DRAW).forEach(function (name) {
        ['thumb-', 'plot-'].forEach(function (pre) {
          var svg = document.getElementById(pre + name);
          if (svg) DRAW[name](svg, d[name]);
        });
      });
    }
  };
})();
