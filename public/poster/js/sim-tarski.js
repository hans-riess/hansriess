// Scene 2: agreement without averaging, on the 12 x 8 hazard grid of the Robotarium experiment.
//
// Each vehicle i holds a set U_i of tiles that it believes unsafe. Its safe set is an element
// of the lattice of subsets of the grid, where the meet is intersection. A link e = ij compares
// only the tiles in its region R_e: the restriction map is S -> S n R_e, and its upper adjoint
// is T -> T u (complement of R_e). The Tarski Laplacian step x_i <- x_i ^ F+ F x_j therefore
// reads  U_i <- U_i u (U_j n R_e):  a tile is safe for i only if every neighbor that shares it
// agrees. Messages arrive one at a time in a random order; the flow stops at the greatest
// assignment below the start that every link accepts, whatever the order.
//
// The layout follows research/figures/SEAMAN-sim.pdf. The seeded beliefs and link regions are
// chosen for this illustration; the numbers quoted on the poster come from the hardware runs.
(function () {
  'use strict';
  var P = window.POSTER, C = P.colors;
  var COLS = 12, ROWS = 8, T = 46;
  var TICK = 0.62, COMMIT = 1.0, SPEED = 3.6;       // seconds per message, pause, tiles per second

  var key = function (x, y) { return x + ',' + y; };
  var HAZ = {};
  [[4, 3], [4, 4], [4, 5], [4, 6], [4, 7], [8, 2], [9, 2], [10, 2], [11, 2]].forEach(function (c) { HAZ[key(c[0], c[1])] = true; });

  var AGENTS = [
    { n: 1, color: '#6CB4FF', start: [1, 2], goal: [11, 0], first: 'y', delay: 0,
      knows: [[6, 1]] },
    { n: 2, color: '#FFA657', start: [0, 4], goal: [11, 7], first: 'x', delay: 5,
      knows: [[1, 6], [2, 6]] },
    { n: 3, color: '#5EE0A0', start: [7, 6], goal: [0, 0], first: 'x', delay: 0,
      knows: [[4, 3], [4, 4], [4, 5], [4, 6], [4, 7], [6, 4]] },
    { n: 4, color: '#D2A8FF', start: [11, 4], goal: [0, 4], first: 'x', delay: 9,
      knows: [[8, 2], [9, 2], [10, 2], [11, 2], [9, 5], [10, 6]] }
  ];
  // sectors: W/C/E by column, S/N by row
  var sector = function (x, y) { return (y < 4 ? 'S' : 'N') + (x < 4 ? 'W' : (x < 8 ? 'C' : 'E')); };
  var LINKS = [
    { i: 0, j: 1, region: { SW: 1, SC: 1, SE: 1 } },
    { i: 1, j: 2, region: { SW: 1, SC: 1, SE: 1, NC: 1 } },
    { i: 2, j: 3, region: { SC: 1, SE: 1, NC: 1, NE: 1 } }
  ];
  var DIRECTED = [];
  LINKS.forEach(function (l, k) { DIRECTED.push({ from: l.i, to: l.j, link: k }); DIRECTED.push({ from: l.j, to: l.i, link: k }); });

  var S = {}, G = {};

  // one message: the receiver takes the meet with what the sender shows through the link
  function send(U, m) {
    var region = LINKS[m.link].region, changed = [];
    Object.keys(U[m.from]).forEach(function (k) {
      var xy = k.split(',');
      if (region[sector(+xy[0], +xy[1])] && !U[m.to][k]) { U[m.to][k] = true; changed.push(k); }
    });
    return changed;
  }
  function atFixedPoint(U) {
    return DIRECTED.every(function (m) {
      var region = LINKS[m.link].region;
      return Object.keys(U[m.from]).every(function (k) {
        var xy = k.split(',');
        return !region[sector(+xy[0], +xy[1])] || U[m.to][k];
      });
    });
  }
  function initial() {
    return AGENTS.map(function (a) { var u = {}; a.knows.forEach(function (c) { u[key(c[0], c[1])] = true; }); return u; });
  }
  function makeSchedule(rand) {      // random permutations of the directed links until nothing changes
    var U = initial(), out = [];
    while (!atFixedPoint(U)) {
      var order = DIRECTED.slice();
      for (var a = order.length - 1; a > 0; a--) { var b = Math.floor(rand() * (a + 1)); var t = order[a]; order[a] = order[b]; order[b] = t; }
      for (a = 0; a < order.length && !atFixedPoint(U); a++) {
        var changed = send(U, order[a]);
        if (changed.length || out.length < 14) out.push(order[a]);
      }
    }
    return out;
  }

  // shortest path on the tiles the agent believes safe. Ties go to the agent's preferred axis,
  // which together with the start delays keeps the four final routes from meeting head-on.
  function plan(agent, U) {
    var dist = {}, queue = [agent.goal], gk = key(agent.goal[0], agent.goal[1]);
    dist[gk] = 0;
    var free = function (x, y) { return x >= 0 && y >= 0 && x < COLS && y < ROWS && !U[key(x, y)]; };
    for (var q = 0; q < queue.length; q++) {
      var c = queue[q], d = dist[key(c[0], c[1])];
      [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(function (s) {
        var x = c[0] + s[0], y = c[1] + s[1], k = key(x, y);
        if (free(x, y) && dist[k] === undefined) { dist[k] = d + 1; queue.push([x, y]); }
      });
    }
    var cur = agent.start.slice(), path = [cur.slice()], last = null;
    if (dist[key(cur[0], cur[1])] === undefined) return path;
    while (dist[key(cur[0], cur[1])] > 0) {
      var d0 = dist[key(cur[0], cur[1])];
      var moves = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(function (s) { return dist[key(cur[0] + s[0], cur[1] + s[1])] === d0 - 1; });
      moves.sort(function (a, b) {
        var score = function (s) {
          var v = 0;
          if ((agent.first === 'x') === (s[0] !== 0)) v -= 2;      // the agent's preferred axis
          if (last && s[0] === last[0] && s[1] === last[1]) v -= 1; // then straight on
          return v;
        };
        return score(a) - score(b);
      });
      last = moves[0];
      cur = [cur[0] + last[0], cur[1] + last[1]];
      path.push(cur.slice());
    }
    return path;
  }
  function replan() {
    S.paths = AGENTS.map(function (a, i) { return plan(a, S.U[i]); });
    S.bad = S.paths.map(function (p) { return p.filter(function (c) { return HAZ[key(c[0], c[1])]; }); });
  }
  function differing() {
    var n = 0;
    LINKS.forEach(function (l) {
      var a = S.U[l.i], b = S.U[l.j];
      Object.keys(a).forEach(function (k) { if (!b[k]) n++; });
      Object.keys(b).forEach(function (k) { if (!a[k]) n++; });
    });
    return n;
  }

  function reset(seed) {
    S.U = initial();
    S.schedule = makeSchedule(P.rng(977 * (seed || 1)));
    S.sent = 0; S.t = 0; S.phase = 'talk'; S.clock = 0; S.pulse = null; S.flash = {}; S.drive = 0;
    replan();
  }

  function step(dt) {
    S.t += dt; S.clock += dt;
    Object.keys(S.flash).forEach(function (k) { S.flash[k] -= dt; if (S.flash[k] <= 0) delete S.flash[k]; });
    if (S.pulse) { S.pulse.u += dt / (TICK * 0.75); if (S.pulse.u >= 1) S.pulse = null; }
    if (S.phase === 'talk' && S.clock >= TICK) {
      S.clock = 0;
      if (S.sent < S.schedule.length) {
        var m = S.schedule[S.sent++];
        send(S.U, m).forEach(function (k) { S.flash[m.to + ':' + k] = 0.9; });
        S.pulse = { m: m, u: 0 };
        replan();
      }
      if (S.sent >= S.schedule.length) { S.phase = 'commit'; S.clock = 0; }
    } else if (S.phase === 'commit' && S.clock >= COMMIT) {
      S.phase = 'drive'; S.drive = 0;
    } else if (S.phase === 'drive') {
      S.drive += dt * SPEED;
    }
  }

  // --- drawing
  var X = function (x) { return x * T; }, Y = function (y) { return (ROWS - 1 - y) * T; };
  var QUAD = [[6, 6], [27, 6], [6, 27], [27, 27]];

  function init() {
    var svg = document.getElementById('hazard-grid');
    G.tiles = P.svg('g', {}, svg);
    for (var x = 0; x < COLS; x++) for (var y = 0; y < ROWS; y++) {
      P.svg('rect', {
        x: X(x) + 1, y: Y(y) + 1, width: T - 2, height: T - 2, rx: 4,
        fill: HAZ[key(x, y)] ? 'rgba(255,100,120,0.42)' : 'rgba(255,255,255,0.075)'
      }, G.tiles);
    }
    // sector boundaries: the regions that links compare are unions of these six sectors
    [[4, 0, 4, 8], [8, 0, 8, 8], [0, 4, 12, 4]].forEach(function (l) {
      P.svg('line', { x1: l[0] * T, y1: l[1] * T, x2: l[2] * T, y2: l[3] * T, stroke: 'rgba(255,255,255,0.30)', 'stroke-width': 2, 'stroke-dasharray': '3 7' }, svg);
    });
    G.marks = P.svg('g', {}, svg);
    G.mark = {};
    AGENTS.forEach(function (a, i) {
      for (var x = 0; x < COLS; x++) for (var y = 0; y < ROWS; y++) {
        G.mark[i + ':' + key(x, y)] = P.svg('rect', {
          x: X(x) + QUAD[i][0], y: Y(y) + QUAD[i][1], width: 13, height: 13, rx: 2.5, fill: a.color, opacity: 0
        }, G.marks);
      }
    });
    AGENTS.forEach(function (a) {
      P.svg('rect', { x: X(a.goal[0]) + 3, y: Y(a.goal[1]) + 3, width: T - 6, height: T - 6, rx: 5, fill: 'none', stroke: C.gold, 'stroke-width': 3.5 }, svg);
    });
    G.paths = AGENTS.map(function (a) {
      return P.svg('polyline', { fill: 'none', stroke: a.color, 'stroke-width': 4.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
    });
    G.warn = P.svg('g', {}, svg);
    G.links = LINKS.map(function () { return P.svg('line', { stroke: C.white, 'stroke-width': 2.5, opacity: 0.55 }, svg); });
    G.pulse = P.svg('circle', { r: 9, fill: C.goldLt, stroke: C.navy, 'stroke-width': 2, opacity: 0 }, svg);
    G.tokens = AGENTS.map(function (a) {
      var g = P.svg('g', {}, svg);
      P.svg('circle', { r: 19, fill: a.color, stroke: C.navy, 'stroke-width': 3 }, g);
      var t = P.svg('text', { y: 9.5, 'text-anchor': 'middle', fill: C.navy, 'font-family': 'Inter, sans-serif', 'font-size': 27, 'font-weight': 800 }, g);
      t.textContent = a.n;
      return g;
    });
    reset(1);
  }

  function position(i) {            // tile coordinates of vehicle i, moving along its path once committed
    var path = S.paths[i];
    if (S.phase !== 'drive') return path[0];
    var s = P.clamp(S.drive - AGENTS[i].delay, 0, path.length - 1);
    var k = Math.min(Math.floor(s), path.length - 2), u = s - k;
    if (path.length < 2) return path[0];
    return [path[k][0] + u * (path[k + 1][0] - path[k][0]), path[k][1] + u * (path[k + 1][1] - path[k][1])];
  }

  function render() {
    var i, pos = AGENTS.map(function (_, k) { return position(k); });
    var px = function (c) { return [X(c[0]) + T / 2, Y(c[1]) + T / 2]; };
    AGENTS.forEach(function (a, k) {
      for (var x = 0; x < COLS; x++) for (var y = 0; y < ROWS; y++) {
        var id = k + ':' + key(x, y), on = S.U[k][key(x, y)];
        var el = G.mark[id], f = S.flash[id];
        el.setAttribute('opacity', on ? 1 : 0);
        el.setAttribute('stroke', f ? C.white : 'none');
        el.setAttribute('stroke-width', f ? 3 : 0);
      }
    });
    var committed = S.phase !== 'talk';
    while (G.warn.firstChild) G.warn.removeChild(G.warn.firstChild);
    for (i = 0; i < AGENTS.length; i++) {
      var pts = S.paths[i].map(function (c) { var q = px(c); return q[0] + ',' + q[1]; }).join(' ');
      P.set(G.paths[i], { points: pts, opacity: committed ? 0.9 : 0.5, 'stroke-dasharray': committed ? 'none' : '2 10' });
      if (!committed) S.bad[i].slice(0, 1).forEach(function (c) {
        var q = px(c);
        P.svg('circle', { cx: q[0], cy: q[1], r: 17, fill: 'none', stroke: C.red, 'stroke-width': 4 }, G.warn);
        P.svg('path', { d: 'M' + (q[0] - 8) + ',' + (q[1] - 8) + ' l16,16 m0,-16 l-16,16', stroke: C.red, 'stroke-width': 4, 'stroke-linecap': 'round' }, G.warn);
      });
      var p = px(pos[i]);
      G.tokens[i].setAttribute('transform', 'translate(' + p[0].toFixed(1) + ',' + p[1].toFixed(1) + ')');
    }
    LINKS.forEach(function (l, k) {
      var a = px(pos[l.i]), b = px(pos[l.j]);
      var live = S.pulse && S.pulse.m.link === k;
      P.set(G.links[k], { x1: a[0].toFixed(1), y1: a[1].toFixed(1), x2: b[0].toFixed(1), y2: b[1].toFixed(1),
        opacity: S.phase === 'drive' ? 0 : (live ? 1 : 0.45), 'stroke-width': live ? 4 : 2.5 });
    });
    if (S.pulse) {
      var from = px(pos[S.pulse.m.from]), to = px(pos[S.pulse.m.to]), u = P.ease(S.pulse.u);
      P.set(G.pulse, { cx: (from[0] + u * (to[0] - from[0])).toFixed(1), cy: (from[1] + u * (to[1] - from[1])).toFixed(1), opacity: 1 });
    } else G.pulse.setAttribute('opacity', 0);

    document.getElementById('s2-msg').textContent = S.sent;
    var st = document.getElementById('s2-state');
    st.textContent = committed ? 'fixed point: every link accepts' : 'plans cross hazards';
    st.className = committed ? 'ok' : 'muted';
    document.getElementById('s2-diff').textContent = committed
      ? differing() + ' tile labels still differ: no link compares them' : '';
  }

  P.scenes.push({
    id: 'tarski', rootId: 'scene-tarski', duration: 24,
    part: 'Part 1 \u00b7 Decentralized coordination of heterogeneous teams',
    title: 'Agree without averaging',
    caption: 'Hazard maps and task plans can be ordered but not averaged. The <b>Tarski Laplacian</b> combines them with the lattice meet. <span class="cite-tag" data-cite="J2 C3">CDC \u201922</span>',
    init: init, reset: reset, step: step, render: render,
    key: function (k) {
      if (k !== 'r') return false;
      S.seed = (S.seed || 1) + 1;
      reset(100 + S.seed); P.restartClock();
      return true;
    }
  });
  // One run of the flow under a random message schedule, for the plot in js/theorems.js: the number
  // of (vehicle, tile) pairs marked unsafe after each message, and the fixed point it stops at.
  // Messages that change nothing count too; the run stops at the first fixed point.
  function run(seed) {
    var U = initial(), rand = P.rng(seed), count = function () {
      return U.reduce(function (s, u) { return s + Object.keys(u).length; }, 0);
    };
    var marks = [count()];
    while (!atFixedPoint(U)) {
      var m = DIRECTED[Math.floor(rand() * DIRECTED.length)];
      send(U, m);
      marks.push(count());
    }
    var end = U.map(function (u) { return Object.keys(u).sort().join(' '); }).join(' | ');
    return { marks: marks, end: end };
  }

  P._tarski = { S: S, AGENTS: AGENTS, HAZ: HAZ, key: key, run: run };
})();
