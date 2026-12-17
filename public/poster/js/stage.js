// Stage controller: scales the 1920x1080 stage to the screen, runs the attract loop over the
// scenes, and handles the keyboard and the hover boxes. Classic script (no modules), so the
// poster opens straight from the file system.
//
// URL parameters, used by tools/export.cjs and handy for rehearsal:
//   ?scene=2        start on scene 1, 2 or 3
//   &t=12           fast-forward that scene to t seconds
//   &freeze=1       do not animate (for screenshots)
//   &hold=1         stay on the scene instead of looping
//   &keys=1         show the list of presenter keys
//   &tip=sheaf      show the hover box of that name (the data-tip attributes in index.html)
//   &cite=C9        show the citation box of the first venue tag that names C9
//   &inset=3        shrink the picture by 3 percent, for a TV that crops its edges
(function () {
  'use strict';

  var SVGNS = 'http://www.w3.org/2000/svg';
  var IDLE_SECONDS = 300;         // back to the attract loop after this long without input
  var TIP_SECONDS = 75;           // a box left open by a parked pointer closes after this long
  var INSET_MAX = 10;             // percent; see fit()
  // The boxes that the T key steps through on each scene, and those of the G, N and M keys.
  var TOUR = {
    sheaf: ['sheaf', 'thm-flow', 'hw-formation'],
    tarski: ['lattice', 'thm-order', 'hw-taskplan'],
    codesign: ['codesign', 'thm-residual', 'tame', 'thm-tame']
  };
  var BOXES = { g: ['funding'], n: ['vision', 'aim1', 'aim2', 'aim3', 'teaching'], m: ['about', 'papers'] };

  var P = window.POSTER = {
    scenes: [],                   // each: {id, part, title, caption, duration, init, reset, step, render, key}
    colors: { navy: '#16202B', gold: '#D49B27', goldLt: '#F2C366', blue: '#6CB4FF', teal: '#35C9D3',
              red: '#FF6478', mist: '#D6DBD4', steel: '#B3BDC4', white: '#FFFFFF' }
  };

  // --- small helpers shared with the scenes
  P.svg = function (tag, attrs, parent) {
    var e = document.createElementNS(SVGNS, tag);
    for (var k in attrs) if (attrs[k] !== undefined) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  };
  P.set = function (e, attrs) { for (var k in attrs) e.setAttribute(k, attrs[k]); return e; };
  P.rng = function (seed) {       // mulberry32: small seeded generator, so runs are repeatable
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  P.clamp = function (x, a, b) { return x < a ? a : (x > b ? b : x); };
  P.ease = function (x) { x = P.clamp(x, 0, 1); return x * x * (3 - 2 * x); };

  var params = new URLSearchParams(location.search);
  var state = {
    index: 0, t: 0, loop: 0, hold: false, paused: false, frozen: false,
    keys: false, tip: null, pinned: false, inset: 0, lastInput: 0, lastFrame: 0, cursorTimer: null
  };

  var $ = function (id) { return document.getElementById(id); };

  // Some TVs crop the edges of an HDMI picture. The inset shrinks the stage by a few percent so
  // that nothing is lost: keys [ and ], or ?inset=3. The laptop remembers the last value.
  function fit() {
    var s = Math.min(window.innerWidth / 1920, window.innerHeight / 1080) * (1 - state.inset / 100);
    $('stage').style.transform = 'scale(' + s + ') translate(-50%, -50%)';
  }
  var edgeTimer = null;
  function setInset(v) {
    state.inset = P.clamp(Math.round(v) || 0, 0, INSET_MAX);
    try { localStorage.setItem('poster-inset', String(state.inset)); } catch (e) { /* private mode */ }
    fit();
    var note = $('inset-note');     // outline the picture for a moment, so all four edges can be checked
    note.textContent = 'Picture inset ' + state.inset + '%';
    note.hidden = false; $('stage').classList.add('edge');
    clearTimeout(edgeTimer);
    edgeTimer = setTimeout(function () { note.hidden = true; $('stage').classList.remove('edge'); }, 2500);
  }

  function showScene(i, keepTime) {
    var n = P.scenes.length;
    state.index = ((i % n) + n) % n;
    if (state.pinned) hideTip();
    var sc = P.scenes[state.index];
    if (!keepTime) { state.t = 0; sc.reset(1 + state.loop); }
    P.scenes.forEach(function (s, k) { s.root.classList.toggle('on', k === state.index); });
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b, k) {
      b.classList.toggle('on', k === state.index);
    });
    $('scene-part').textContent = sc.part;
    $('scene-title').textContent = sc.title;
    $('scene-caption').innerHTML = sc.caption;
    linkCites($('scene-caption'));
    sc.render();
  }

  function next(step) {
    if (state.index + step >= P.scenes.length) state.loop++;
    showScene(state.index + step);
  }

  // Citations: an element with data-cite="C9 C10" (the venue tags, such as CDC '25) shows the
  // entries of #cites that it names. A bare tag such as [C9] or [J2, C3] typed in the text under
  // root is wrapped in such an element here. The hover boxes themselves are left alone, since the
  // pointer cannot reach into them.
  function linkCites(root) {
    var tag = /\[([CJS]\d+(?:, [CJS]\d+)*)\]/, nodes = [], n;
    var walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while ((n = walk.nextNode())) if (tag.test(n.nodeValue) && !n.parentElement.closest('[data-cite], svg')) nodes.push(n);
    nodes.forEach(function (node) {
      for (var m = tag.exec(node.nodeValue); m; m = tag.exec(node.nodeValue)) {
        var keys = m[1].split(', ');
        var rest = node.splitText(m.index + m[0].length), hit = node.splitText(m.index);
        if (keys.every(function (k) { return $('cite-' + k); })) {
          var span = document.createElement('span');
          span.className = 'cite-tag'; span.setAttribute('data-cite', keys.join(' '));
          hit.parentNode.replaceChild(span, hit); span.appendChild(hit);
        }
        node = rest;
      }
    });
  }
  function citeBox(keys) {             // fill the one citation box with the entries named
    var box = $('tip-cite');
    box.textContent = '';
    keys.split(' ').forEach(function (k) {
      var p = $('cite-' + k).cloneNode(true);
      p.removeAttribute('id'); box.appendChild(p);
    });
    return box;
  }

  // Hover boxes: pointing at an element that has data-tip="name" shows the box #tip-name beside
  // it, on the side with the most room (or on the side named by data-tip-side). The boxes take
  // no clicks. A box opened from the keyboard is pinned: it stays until Esc, the next key of its
  // group, a change of scene, or the pointer reaching another item.
  var tipTarget = null, hoverTarget = null;
  function hideTip() {
    state.pinned = false;
    if (!state.tip) return;
    $('tip-' + state.tip).hidden = true;
    if (tipTarget) tipTarget.classList.remove('tipped');
    state.tip = null; tipTarget = null;
  }
  function showTip(target) {
    if (target === tipTarget) return;
    hideTip();
    var cite = target.getAttribute('data-cite');
    var el = cite ? citeBox(cite) : $('tip-' + target.getAttribute('data-tip'));
    if (!el || state.keys) return;
    state.tip = cite ? 'cite' : target.getAttribute('data-tip'); tipTarget = target;
    target.classList.add('tipped');
    el.hidden = false;
    var sr = $('stage').getBoundingClientRect(), k = sr.width / 1920, r = target.getBoundingClientRect();
    var x = (r.left - sr.left) / k, y = (r.top - sr.top) / k, w = r.width / k, h = r.height / k;
    var tw = el.offsetWidth, th = el.offsetHeight, gap = 22, cx = x + w / 2, cy = y + h / 2;
    var side = target.getAttribute('data-tip-side') ||
      (cx < 520 && y > 200 && y + h < 880 ? 'right' : (cx > 1400 && y > 200 && y + h < 880 ? 'left' : (cy > 560 ? 'above' : 'below')));
    var left = side === 'right' ? x + w + gap : (side === 'left' ? x - gap - tw : cx - tw / 2);
    var top = side === 'above' ? y - gap - th : (side === 'below' ? y + h + gap : y - 12);
    el.style.left = P.clamp(left, 16, 1920 - tw - 16).toFixed(0) + 'px';
    el.style.top = P.clamp(top, 16, 1080 - th - 16).toFixed(0) + 'px';
  }
  function onMove(ev) {
    touch();
    var t = ev.target && ev.target.closest ? ev.target.closest('[data-cite], [data-tip]') : null;
    var moved = t !== hoverTarget;
    hoverTarget = t;
    if (state.pinned && !(moved && t)) return;     // a pinned box yields only to another item
    if (t) { state.pinned = false; showTip(t); } else hideTip();
  }
  function onLeave() { hoverTarget = null; if (!state.pinned) hideTip(); }
  // From the keyboard: show the next box of the list and pin it; after the last one, close.
  function pinNext(names) {
    var i = state.pinned ? names.indexOf(state.tip) : -1;
    hideTip();
    var target = names[i + 1] && document.querySelector('[data-tip="' + names[i + 1] + '"]');
    if (!target) return;
    showTip(target);
    state.pinned = !!state.tip; state.hold = true;
  }

  function openKeys() { hideTip(); state.keys = true; $('overlay').hidden = false; }
  function closeKeys() { state.keys = false; $('overlay').hidden = true; }
  function resumeLoop() {          // leave presenter mode: scenes return to their default run
    closeKeys(); state.hold = false; state.paused = false;
    if (state.pinned) hideTip();
    P.scenes.forEach(function (s) { if (s.home) s.home(); });
  }
  P.restartClock = function () { state.t = 0; };

  function advance(dt) {           // move the current scene on by dt seconds and draw it
    var sc = P.scenes[state.index];
    sc.step(dt);
    state.t += dt;
    if (state.t >= sc.duration) {
      if (state.hold) { state.t = 0; state.loop++; sc.reset(1 + state.loop); }
      else next(1);
      sc = P.scenes[state.index];
    }
    sc.render();
    $('progress-bar').style.width = (100 * state.t / sc.duration).toFixed(2) + '%';
  }
  P.advance = advance;             // tools/export.cjs drives the poster frame by frame with this

  function frame(now) {
    var dt = Math.min(0.05, (now - state.lastFrame) / 1000 || 0);
    state.lastFrame = now;
    if (!state.keys && !state.paused && !state.frozen) advance(dt);
    if (!state.frozen && (state.hold || state.keys || state.paused) &&
        now - state.lastInput > IDLE_SECONDS * 1000) {
      resumeLoop();                 // nobody is driving
    }
    if (state.tip && !state.frozen && now - state.lastInput > (state.pinned ? IDLE_SECONDS : TIP_SECONDS) * 1000) hideTip();
    requestAnimationFrame(frame);
  }

  function touch() {
    state.lastInput = performance.now();
    document.body.classList.remove('idle-cursor');
    clearTimeout(state.cursorTimer);
    state.cursorTimer = setTimeout(function () { document.body.classList.add('idle-cursor'); }, 3000);
  }

  function onKey(ev) {
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    touch();
    var k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
    var handled = true;
    if (state.keys) {
      if (k === 'Escape' || k === 'Backspace' || k === 'Enter' || k === '?' || k === 'h') closeKeys();
      else if (k === '1' || k === '2' || k === '3') { closeKeys(); state.hold = true; showScene(+k - 1); }
      else handled = false;
    } else {
      if (k === '1' || k === '2' || k === '3') { state.hold = true; state.paused = false; showScene(+k - 1); }
      else if (k === 'ArrowRight' || k === 'PageDown') { state.hold = true; state.paused = false; next(1); }
      else if (k === 'ArrowLeft' || k === 'PageUp') { state.hold = true; state.paused = false; showScene(state.index - 1); }
      else if (k === ' ') state.paused = !state.paused;
      else if (k === 'l') resumeLoop();
      else if (k === '?' || k === 'h') openKeys();
      else if (k === 't' || k === '.' || k === 'b') pinNext(TOUR[P.scenes[state.index].id] || []);
      else if (Object.prototype.hasOwnProperty.call(BOXES, k)) pinNext(BOXES[k]);
      else if (k === 'Escape' && state.tip) hideTip();
      else if (k === '[' || k === ']') setInset(state.inset + (k === ']' ? 1 : -1));
      else if (k === 'f') {
        var done = document.fullscreenElement ? document.exitFullscreen()
          : (document.documentElement.requestFullscreen && document.documentElement.requestFullscreen());
        if (done && done.catch) done.catch(function () {});   // some viewers refuse full screen
      }
      else if (P.scenes[state.index].key && P.scenes[state.index].key(k)) { state.hold = true; state.paused = false; }
      else handled = false;
    }
    if (handled) ev.preventDefault();
  }

  function onClick(ev) {
    touch();
    if (state.keys) { closeKeys(); return; }
    var tab = ev.target.closest('.tab');
    if (tab) { state.hold = true; state.paused = false; showScene(+tab.getAttribute('data-scene')); }
  }

  function renderMath() {
    if (!window.katex) return;
    Array.prototype.forEach.call(document.querySelectorAll('.tex'), function (el) {
      window.katex.render(el.getAttribute('data-tex'), el,
        { displayMode: el.classList.contains('display'), throwOnError: false });
    });
  }

  function mountVideos() {
    var v = window.POSTER_VIDEOS || {};
    Object.keys(v).forEach(function (name) {
      var slot = $('media-' + name);
      if (!slot || !v[name]) return;
      var video = document.createElement('video');
      video.src = v[name]; video.muted = true; video.loop = true; video.autoplay = true;
      video.playsInline = true; video.setAttribute('playsinline', '');
      video.addEventListener('error', function () { video.remove(); slot.firstElementChild.hidden = false; });
      video.addEventListener('loadeddata', function () { slot.firstElementChild.hidden = true; });
      slot.appendChild(video);
    });
  }

  P.start = function () {
    var inset = params.get('inset');
    try { if (inset === null) inset = localStorage.getItem('poster-inset'); } catch (e) { /* private mode */ }
    state.inset = P.clamp(Math.round(parseFloat(inset)) || 0, 0, INSET_MAX);
    fit();
    window.addEventListener('resize', fit);
    renderMath();
    Array.prototype.forEach.call(document.querySelectorAll('.top, .mid, .bottom'), linkCites);
    mountVideos();
    P.scenes.forEach(function (s) { s.root = $(s.rootId); s.init(); });
    if (P.theorems) P.theorems.init();

    state.frozen = params.get('freeze') === '1';
    state.hold = params.get('hold') === '1' || state.frozen;
    var start = Math.max(0, (parseInt(params.get('scene') || '1', 10) || 1) - 1);
    showScene(start);
    var t0 = parseFloat(params.get('t') || '0') || 0;
    var sc = P.scenes[state.index];
    for (var t = 0; t < t0; t += 1 / 60) sc.step(1 / 60);
    state.t = Math.min(t0, sc.duration);
    sc.render();
    $('progress-bar').style.width = (100 * state.t / sc.duration).toFixed(2) + '%';
    if (params.get('keys') === '1') openKeys();
    var tipFor = params.get('tip') && document.querySelector('[data-tip="' + params.get('tip') + '"]');
    if (tipFor) showTip(tipFor);
    var citeFor = params.get('cite') && document.querySelector('[data-cite~="' + params.get('cite') + '"]');
    if (citeFor) showTip(citeFor);

    document.addEventListener('keydown', onKey);
    document.addEventListener('click', onClick);
    document.addEventListener('mousemove', onMove);
    document.documentElement.addEventListener('mouseleave', onLeave);
    state.lastInput = performance.now();
    state.lastFrame = performance.now();
    requestAnimationFrame(frame);

    var ready = function () { document.documentElement.setAttribute('data-ready', '1'); };
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(ready); else ready();
  };

  // for tests
  P._state = state;
})();
