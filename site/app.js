(function () {
  'use strict';

  /* Theme toggle: follows prefers-color-scheme unless overridden */
  var root = document.documentElement;
  var tbtn = document.getElementById('theme');
  var tlabel = document.getElementById('theme-label');

  function currentTheme() {
    var t = root.getAttribute('data-theme');
    if (t === 'light' || t === 'dark') return t;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function syncThemeBtn() {
    var next = currentTheme() === 'dark' ? 'light' : 'dark';
    tlabel.textContent = next === 'dark' ? 'Dark' : 'Light';
    tbtn.setAttribute('aria-label', 'Switch to ' + next + ' theme');
    if (slamMap && gridCells) drawOccupancyCanvas();
  }

  tbtn.addEventListener('click', function () {
    var next = currentTheme() === 'dark' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    try { localStorage.setItem('tb3-theme', next); } catch (e) {}
    syncThemeBtn();
  });

  if (window.matchMedia) {
    var mq = window.matchMedia('(prefers-color-scheme: dark)');
    if (mq.addEventListener) mq.addEventListener('change', syncThemeBtn);
  }
  syncThemeBtn();

  /* DOM refs */
  var mapStage = document.getElementById('map-stage');
  var mapCanvas = document.getElementById('map-canvas');
  var mapTooltip = document.getElementById('map-tooltip');
  var mapReadout = document.getElementById('map-inspect-readout');
  var mapCountsBody = document.getElementById('map-counts-body');
  var mapSampleHead = document.getElementById('map-sample-head');
  var mapSampleBody = document.getElementById('map-sample-body');
  var svg = document.getElementById('map-svg');
  var goalStrip = document.getElementById('goal-strip');
  var goalSummary = document.getElementById('goal-summary');
  var activeGoalEl = document.getElementById('active-goal');
  var stepCountEl = document.getElementById('step-count');
  var kbRobotEl = document.getElementById('kb-robot');
  var kbHoldEl = document.getElementById('kb-hold');
  var kbTargetLabelEl = document.getElementById('kb-target-label');
  var kbTargetEl = document.getElementById('kb-target');
  var kbExitEl = document.getElementById('kb-exit');
  var consoleEl = document.getElementById('console');
  var leversEl = document.getElementById('levers');
  var liveEl = document.getElementById('live');
  var runBtn = document.getElementById('run');
  var stepBtn = document.getElementById('step');
  var backBtn = document.getElementById('back');
  var resetBtn = document.getElementById('reset');
  var failBtn = document.getElementById('fail');
  var failLabelEl = document.getElementById('fail-label');
  var failNoteEl = document.getElementById('fail-note');
  var cmdNoteEl = document.getElementById('plan-cmd-note');
  var metaCostEl = document.getElementById('meta-cost');
  var metaExpEl = document.getElementById('meta-exp');
  var metaTimeEl = document.getElementById('meta-time');
  var fdTableBody = document.getElementById('fd-table-body');

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var MAP_MARGIN = { left: 40, top: 10, right: 12, bottom: 34 };
  var IDLE_READOUT = 'Inspect cell: hover map or focus and use arrow keys (0.05 m/cell, Shift+arrows for 0.50 m).';
  var payload = null;
  var slamMap = null;
  var gridCells = null;
  var cursorPos = null;
  var activePlan = null;
  var stepIndex = 0;
  var failOn = false;
  var timer = null;
  var mapRefs = {};

  function decodeRle(encoded, expectedLen) {
    var out = new Uint8Array(expectedLen);
    var pos = 0;
    var i = 0;
    var n = encoded.length;
    while (i < n) {
      var ch = encoded.charAt(i);
      var code = ch === 'f' ? 1 : (ch === 'o' ? 2 : 0);
      i++;
      var start = i;
      while (i < n) {
        var c = encoded.charCodeAt(i);
        if (c < 48 || c > 57) break;
        i++;
      }
      var count = i > start ? parseInt(encoded.slice(start, i), 10) : 1;
      for (var k = 0; k < count && pos < expectedLen; k++) {
        out[pos++] = code;
      }
    }
    return out;
  }

  function parseHexColor(cssVal, fallback) {
    var s = (cssVal || '').trim();
    if (/^#[0-9a-fA-F]{6}$/.test(s)) {
      return [
        parseInt(s.slice(1, 3), 16),
        parseInt(s.slice(3, 5), 16),
        parseInt(s.slice(5, 7), 16)
      ];
    }
    return fallback;
  }

  function drawOccupancyCanvas() {
    if (!mapCanvas || !slamMap || !gridCells) return;
    var w = slamMap.width;
    var h = slamMap.height;
    if (mapCanvas.width !== w) mapCanvas.width = w;
    if (mapCanvas.height !== h) mapCanvas.height = h;
    var ctx = mapCanvas.getContext('2d');
    if (!ctx) return;

    var cs = getComputedStyle(root);
    var cUnk = parseHexColor(cs.getPropertyValue('--map-unknown'), [202, 214, 198]);
    var cFree = parseHexColor(cs.getPropertyValue('--map-free'), [245, 247, 242]);
    var cOcc = parseHexColor(cs.getPropertyValue('--map-occ'), [24, 33, 26]);
    var palette = [cUnk, cFree, cOcc];

    var img = ctx.createImageData(w, h);
    var d = img.data;
    for (var i = 0; i < gridCells.length; i++) {
      var rgb = palette[gridCells[i]];
      var off = i * 4;
      d[off] = rgb[0];
      d[off + 1] = rgb[1];
      d[off + 2] = rgb[2];
      d[off + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }

  function cellToWorld(col, row) {
    var ox = slamMap.origin_m[0];
    var oy = slamMap.origin_m[1];
    var res = slamMap.resolution_m;
    var wx = ox + col * res;
    var wy = oy + (slamMap.height - 1 - row) * res;
    return [wx, wy];
  }

  function stateLabel(code) {
    if (code === 1) return 'free';
    if (code === 2) return 'occupied';
    return 'unknown';
  }

  function nearestRoom(wx, wy) {
    if (!payload) return null;
    var best = null;
    var bestDist = 0.45;
    var coords = payload.world.coordinates;
    for (var room in coords) {
      if (!Object.prototype.hasOwnProperty.call(coords, room)) continue;
      var dx = wx - coords[room][0];
      var dy = wy - coords[room][1];
      var dist = Math.sqrt(dx * dx + dy * dy);
      if (dist <= bestDist) {
        bestDist = dist;
        best = room;
      }
    }
    return best;
  }

  function inspectCell(col, row, showTooltip) {
    if (!slamMap || !gridCells || !mapRefs.cursorLayer) return;
    var w = slamMap.width;
    var h = slamMap.height;
    col = Math.max(0, Math.min(w - 1, col));
    row = Math.max(0, Math.min(h - 1, row));
    cursorPos = [col, row];

    var code = gridCells[row * w + col];
    var state = stateLabel(code);
    var xy = cellToWorld(col, row);
    var xStr = xy[0].toFixed(2);
    var yStr = xy[1].toFixed(2);
    var room = nearestRoom(xy[0], xy[1]);

    var cx = col + 0.5;
    var cy = row + 0.5;
    mapRefs.cursorV.setAttribute('x1', String(cx));
    mapRefs.cursorV.setAttribute('x2', String(cx));
    mapRefs.cursorH.setAttribute('y1', String(cy));
    mapRefs.cursorH.setAttribute('y2', String(cy));
    mapRefs.cursorBox.setAttribute('x', String(cx - 2.2));
    mapRefs.cursorBox.setAttribute('y', String(cy - 2.2));
    mapRefs.cursorLayer.setAttribute('visibility', 'visible');

    var suffix = room ? (' (near ' + room + ')') : '';
    mapReadout.textContent = 'x = ' + xStr + ' m, y = ' + yStr + ' m | cell (' + col + ', ' + row + ') | state: ' + state + suffix;

    if (showTooltip && mapTooltip) {
      var swatchCls = code === 1 ? 's-free' : (code === 2 ? 's-occ' : 's-unk');
      mapTooltip.innerHTML =
        '<div>x = ' + xStr + ' m, y = ' + yStr + ' m</div>' +
        '<div class="tt-state"><span class="tt-swatch ' + swatchCls + '"></span>' + state +
        (room ? ' <span class="tt-room">(' + room + ')</span>' : '') + '</div>';
      mapTooltip.hidden = false;

      var stageRect = mapStage.getBoundingClientRect();
      var canvasRect = mapCanvas.getBoundingClientRect();
      var px = (canvasRect.left - stageRect.left) + ((col + 0.5) / w) * canvasRect.width;
      var py = (canvasRect.top - stageRect.top) + ((row + 0.5) / h) * canvasRect.height;
      var ttW = mapTooltip.offsetWidth;
      var ttH = mapTooltip.offsetHeight;
      var left = px + 12;
      if (left + ttW > stageRect.width - 6) left = px - ttW - 12;
      left = Math.max(6, Math.min(stageRect.width - ttW - 6, left));
      var top = py - ttH - 10;
      if (top < 6) top = py + 12;
      top = Math.max(6, Math.min(stageRect.height - ttH - 6, top));
      mapTooltip.style.left = Math.round(left) + 'px';
      mapTooltip.style.top = Math.round(top) + 'px';
    }
  }

  function clearInspector() {
    cursorPos = null;
    if (mapRefs.cursorLayer) mapRefs.cursorLayer.setAttribute('visibility', 'hidden');
    if (mapTooltip) mapTooltip.hidden = true;
    if (mapReadout) mapReadout.textContent = IDLE_READOUT;
  }

  function pointerToCell(evt) {
    if (!mapCanvas || !slamMap) return null;
    var rect = mapCanvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    var rx = (evt.clientX - rect.left) / rect.width;
    var ry = (evt.clientY - rect.top) / rect.height;
    if (rx < 0 || rx > 1 || ry < 0 || ry > 1) return null;
    var col = Math.min(slamMap.width - 1, Math.max(0, Math.floor(rx * slamMap.width)));
    var row = Math.min(slamMap.height - 1, Math.max(0, Math.floor(ry * slamMap.height)));
    return [col, row];
  }

  function buildDataTables() {
    if (!slamMap || !gridCells) return;
    var res = slamMap.resolution_m;
    var cellArea = res * res;
    var total = slamMap.counts.total;

    if (mapCountsBody) {
      var rows = [
        ['Free', '254, 255', slamMap.counts.free],
        ['Occupied (wall)', '0', slamMap.counts.occupied],
        ['Unknown', '205', slamMap.counts.unknown]
      ];
      mapCountsBody.innerHTML = '';
      rows.forEach(function (r) {
        var tr = document.createElement('tr');
        var area = (r[2] * cellArea).toFixed(2);
        var pct = ((r[2] / total) * 100).toFixed(1) + '%';
        [
          { text: r[0], cls: '' },
          { text: r[1], cls: 'num' },
          { text: r[2].toLocaleString('en-US'), cls: 'num' },
          { text: area, cls: 'num' },
          { text: pct, cls: 'num' }
        ].forEach(function (c) {
          var td = document.createElement('td');
          if (c.cls) td.className = c.cls;
          td.textContent = c.text;
          tr.appendChild(td);
        });
        mapCountsBody.appendChild(tr);
      });
    }

    if (mapSampleHead && mapSampleBody) {
      var xTicks = [-4, -2, 0, 2, 4, 6, 8, 10];
      var yTicks = [6, 4, 2, 0, -2, -4];
      var ox = slamMap.origin_m[0];
      var oy = slamMap.origin_m[1];
      var w = slamMap.width;
      var h = slamMap.height;

      mapSampleHead.innerHTML = '';
      var htr = document.createElement('tr');
      var corner = document.createElement('th');
      corner.scope = 'col';
      corner.textContent = 'y \\ x (m)';
      htr.appendChild(corner);
      xTicks.forEach(function (xm) {
        var th = document.createElement('th');
        th.scope = 'col';
        th.textContent = (xm >= 0 ? '+' : '') + xm + ' m';
        htr.appendChild(th);
      });
      mapSampleHead.appendChild(htr);

      mapSampleBody.innerHTML = '';
      yTicks.forEach(function (ym) {
        var tr = document.createElement('tr');
        var rth = document.createElement('th');
        rth.scope = 'row';
        rth.textContent = (ym >= 0 ? '+' : '') + ym + ' m';
        tr.appendChild(rth);
        var rowFromBottom = Math.round((ym - oy) / res);
        var row = Math.max(0, Math.min(h - 1, h - 1 - rowFromBottom));
        xTicks.forEach(function (xm) {
          var col = Math.max(0, Math.min(w - 1, Math.round((xm - ox) / res)));
          var code = gridCells[row * w + col];
          var td = document.createElement('td');
          td.className = 'num ' + (code === 1 ? 'cell-free' : (code === 2 ? 'cell-occ' : 'cell-unk'));
          td.textContent = code === 1 ? 'free' : (code === 2 ? 'occ' : 'unk');
          tr.appendChild(td);
        });
        mapSampleBody.appendChild(tr);
      });
    }
  }

  function svgEl(tag, attrs, parent) {
    var node = document.createElementNS(SVG_NS, tag);
    for (var k in attrs) {
      if (Object.prototype.hasOwnProperty.call(attrs, k)) {
        node.setAttribute(k, String(attrs[k]));
      }
    }
    (parent || svg).appendChild(node);
    return node;
  }

  /* Exact pixel conversion matching tests/test_world_and_map.py */
  function roomPx(room) {
    var m = payload.world.map;
    var xy = payload.world.coordinates[room];
    var col = Math.round((xy[0] - m.origin[0]) / m.resolution);
    var rowFromBottom = Math.round((xy[1] - m.origin[1]) / m.resolution);
    var row = m.height - 1 - rowFromBottom;
    return [col, row];
  }

  function formatMs(seconds) {
    if (typeof seconds !== 'number') return 'n/a';
    return (seconds * 1000).toFixed(2) + ' ms';
  }

  function flashEl(el) {
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
  }

  function computeState(plan, count, failEnabled) {
    var world = payload.world;
    var objs = {};
    for (var k in world.objects) {
      if (Object.prototype.hasOwnProperty.call(world.objects, k)) {
        objs[k] = world.objects[k];
      }
    }
    var st = {
      robot: world.initial_robot_room,
      holding: null,
      objects: objs,
      path: [world.initial_robot_room],
      exit: null,
      failed: false,
      failedStep: null,
      failedTo: null,
      results: plan.steps.map(function () { return null; }),
      lastStep: null
    };

    var limit = Math.min(count, plan.steps.length);
    for (var idx = 0; idx < limit; idx++) {
      var s = plan.steps[idx];
      if (failEnabled && idx === plan.fail_step_index) {
        st.failed = true;
        st.failedStep = s;
        st.failedTo = s.action === 'move' ? s.to : s.room;
        st.exit = 1;
        st.results[idx] = 'fail';
        for (var j = idx + 1; j < plan.steps.length; j++) {
          st.results[j] = 'skip';
        }
        st.lastStep = s;
        break;
      }
      if (s.action === 'move') {
        st.robot = s.to;
        st.path.push(s.to);
      } else if (s.action === 'pick') {
        st.holding = s.object;
        delete st.objects[s.object];
      } else if (s.action === 'place') {
        st.objects[s.object] = s.room;
        st.holding = null;
      }
      st.exit = 0;
      st.results[idx] = 'ok';
      st.lastStep = s;
    }
    return st;
  }

  function buildMap() {
    while (svg.lastChild && svg.lastChild.nodeName !== 'desc') {
      svg.removeChild(svg.lastChild);
    }
    var m = payload.world.map;
    var ml = MAP_MARGIN.left;
    var mt = MAP_MARGIN.top;
    var vw = ml + m.width + MAP_MARGIN.right;
    var vh = mt + m.height + MAP_MARGIN.bottom;
    svg.setAttribute('viewBox', '0 0 ' + vw + ' ' + vh);

    var ox = m.origin[0];
    var oy = m.origin[1];
    var res = m.resolution;

    /* Metre grid lines and axes */
    var axisLayer = svgEl('g', { 'aria-hidden': 'true' });
    var xTicks = [-4, -2, 0, 2, 4, 6, 8, 10];
    var yTicks = [-4, -2, 0, 2, 4, 6];

    xTicks.forEach(function (xm) {
      var gx = (xm - ox) / res;
      var sx = ml + gx;
      if (gx > 0 && gx < m.width) {
        svgEl('line', {
          'class': 'grid-line',
          x1: sx, y1: mt, x2: sx, y2: mt + m.height
        }, axisLayer);
      }
      svgEl('line', {
        'class': 'axis-tick',
        x1: sx, y1: mt + m.height, x2: sx, y2: mt + m.height + 4
      }, axisLayer);
      var lbl = svgEl('text', {
        'class': 'axis-label',
        x: sx, y: mt + m.height + 13, 'text-anchor': 'middle'
      }, axisLayer);
      lbl.textContent = String(xm);
    });

    yTicks.forEach(function (ym) {
      var gy = m.height - (ym - oy) / res;
      var sy = mt + gy;
      if (gy > 0 && gy < m.height) {
        svgEl('line', {
          'class': 'grid-line',
          x1: ml, y1: sy, x2: ml + m.width, y2: sy
        }, axisLayer);
      }
      svgEl('line', {
        'class': 'axis-tick',
        x1: ml - 4, y1: sy, x2: ml, y2: sy
      }, axisLayer);
      var lbl = svgEl('text', {
        'class': 'axis-label',
        x: ml - 7, y: sy + 2.5, 'text-anchor': 'end'
      }, axisLayer);
      lbl.textContent = String(ym);
    });

    svgEl('rect', {
      'class': 'map-frame',
      x: ml, y: mt, width: m.width, height: m.height
    }, axisLayer);

    var xTitle = svgEl('text', {
      'class': 'axis-title',
      x: ml + m.width / 2, y: mt + m.height + 27, 'text-anchor': 'middle'
    }, axisLayer);
    xTitle.textContent = 'x (m)';

    var yMid = mt + m.height / 2;
    var yTitle = svgEl('text', {
      'class': 'axis-title',
      x: 11, y: yMid, 'text-anchor': 'middle',
      transform: 'rotate(-90 11 ' + yMid + ')'
    }, axisLayer);
    yTitle.textContent = 'y (m)';

    /* Plot group aligned to the 318 x 228 occupancy grid */
    var plotGroup = svgEl('g', { transform: 'translate(' + ml + ',' + mt + ')' });

    var edgeLayer = svgEl('g', { 'aria-hidden': 'true' }, plotGroup);
    payload.world.edges.forEach(function (pair) {
      var a = roomPx(pair[0]);
      var b = roomPx(pair[1]);
      svgEl('line', {
        'class': 'edge-base',
        x1: a[0], y1: a[1], x2: b[0], y2: b[1]
      }, edgeLayer);
    });

    var routeLayer = svgEl('g', { 'aria-hidden': 'true' }, plotGroup);
    var routePlan = svgEl('polyline', { 'class': 'route-plan', points: '' }, routeLayer);
    var routeDone = svgEl('polyline', { 'class': 'route-done', points: '' }, routeLayer);
    var routeFail = svgEl('line', { 'class': 'route-fail', x1: 0, y1: 0, x2: 0, y2: 0, visibility: 'hidden' }, routeLayer);

    var roomsLayer = svgEl('g', { 'aria-hidden': 'true' }, plotGroup);
    var roomNodes = {};
    var labelOffsets = {
      storage: [10, 4, 'start'],
      bedroom: [10, -8, 'start'],
      livingroom: [10, -8, 'start'],
      diningroom: [10, 4, 'start'],
      bathroom: [10, 4, 'start'],
      kitchen: [-10, -9, 'end']
    };

    payload.world.rooms.forEach(function (room) {
      var p = roomPx(room);
      var off = labelOffsets[room] || [10, -8, 'start'];
      var c = svgEl('circle', {
        'class': 'room-node',
        cx: p[0], cy: p[1], r: 5.5
      }, roomsLayer);
      roomNodes[room] = c;

      var textW = room.length * 4.8 + 8;
      var tx = p[0] + off[0];
      var ty = p[1] + off[1];
      var rectX = off[2] === 'end' ? tx - textW + 3 : tx - 3;
      svgEl('rect', {
        'class': 'room-tag-bg',
        x: rectX, y: ty - 8, width: textW, height: 11.5, rx: 1.5
      }, roomsLayer);
      var lbl = svgEl('text', {
        'class': 'room-tag',
        x: tx, y: ty, 'text-anchor': off[2]
      }, roomsLayer);
      lbl.textContent = room;
    });

    /* Target object badge */
    var objGroup = svgEl('g', { 'class': 'obj-badge', visibility: 'hidden' }, plotGroup);
    var objRect = svgEl('rect', { x: -18, y: -6.5, width: 36, height: 13, rx: 2 }, objGroup);
    var objText = svgEl('text', { x: 0, y: 2.8, 'text-anchor': 'middle' }, objGroup);

    /* Robot marker */
    var botGroup = svgEl('g', { 'class': 'robot-marker' }, plotGroup);
    svgEl('circle', { 'class': 'robot-ring', cx: 0, cy: 0, r: 7 }, botGroup);
    svgEl('circle', { 'class': 'robot-core', cx: 0, cy: 0, r: 3.1 }, botGroup);

    /* Hover / keyboard cell inspector crosshair */
    var cursorLayer = svgEl('g', { 'aria-hidden': 'true', visibility: 'hidden' }, plotGroup);
    var cursorV = svgEl('line', { 'class': 'cursor-line', x1: 0, y1: 0, x2: 0, y2: m.height }, cursorLayer);
    var cursorH = svgEl('line', { 'class': 'cursor-line', x1: 0, y1: 0, x2: m.width, y2: 0 }, cursorLayer);
    var cursorBox = svgEl('rect', { 'class': 'cursor-cell', x: 0, y: 0, width: 4.4, height: 4.4 }, cursorLayer);

    mapRefs = {
      routePlan: routePlan,
      routeDone: routeDone,
      routeFail: routeFail,
      roomNodes: roomNodes,
      objGroup: objGroup,
      objRect: objRect,
      objText: objText,
      botGroup: botGroup,
      cursorLayer: cursorLayer,
      cursorV: cursorV,
      cursorH: cursorH,
      cursorBox: cursorBox
    };
  }

  function buildLevers(plan) {
    leversEl.innerHTML = '';
    plan.steps.forEach(function (step, idx) {
      var li = document.createElement('li');
      li.className = 'lever';
      var num = document.createElement('span');
      num.className = 'num';
      num.textContent = String(idx + 1);
      var act = document.createElement('span');
      act.className = 'act';
      act.textContent = step.text;
      var st = document.createElement('span');
      st.className = 'st';
      st.textContent = 'waiting';
      li.appendChild(num);
      li.appendChild(act);
      li.appendChild(st);
      leversEl.appendChild(li);
    });
  }

  function formatConsole(plan, st) {
    if (!st.lastStep) {
      return 'Ready to replay "' + plan.goal + '".\nStart KB: robot in ' + payload.world.initial_robot_room + ', handempty.\nPress Run or Step.';
    }
    var s = st.lastStep;
    var header = '[EXECUTOR] Processing Action: ' + s.action + ' ' + JSON.stringify(s.args);
    if (st.failed) {
      var detail = s.action === 'move'
        ? ' -> Navigating to ' + s.to + ' at (x=' + s.target_xy[0] + ', y=' + s.target_xy[1] + ')...'
        : ' -> Actuating gripper for ' + s.action + ' ' + s.object + '...';
      return header + '\n' + detail +
        '\n[ERROR] ROS Execution failed: ' + s.ros_command + ' returned exit status 1.' +
        '\nCRITICAL: Physical execution failed. Aborting plan (no automatic re-planning).';
    }
    var mid = s.action === 'move'
      ? ' -> Navigating to ' + s.to + ' at (x=' + s.target_xy[0] + ', y=' + s.target_xy[1] + ')...'
      : (s.action === 'pick' ? ' -> Closing gripper to pick ' + s.object + '...' : ' -> Opening gripper to place ' + s.object + '...');
    return header + '\n' + mid + '\n -> ' + s.ros_command + '\n -> Action Complete (exit 0).';
  }

  function isDone(st) {
    return st.failed || stepIndex >= activePlan.steps.length;
  }

  function render(changed) {
    if (!activePlan) return;
    var st = computeState(activePlan, stepIndex, failOn);
    var total = activePlan.steps.length;
    var shownStep = st.failed ? (activePlan.fail_step_index + 1) : stepIndex;

    activeGoalEl.textContent = activePlan.goal;
    stepCountEl.textContent = 'Step ' + shownStep + ' of ' + total;
    goalSummary.textContent = activePlan.summary;
    cmdNoteEl.innerHTML = 'Generated via <code>' + activePlan.command.replace(/</g, '&lt;') + '</code>';

    var failNum = activePlan.fail_step_index + 1;
    failLabelEl.innerHTML = '<b>Fail step ' + failNum + '</b>: show abort-on-failure (no re-planning)';
    failNoteEl.textContent = activePlan.fail_note;

    metaCostEl.textContent = String(activePlan.solver.plan_cost);
    metaExpEl.textContent = String(activePlan.solver.expanded);
    metaTimeEl.textContent = formatMs(activePlan.solver.search_time_s);

    /* Planned route polyline */
    var fullPath = [payload.world.initial_robot_room];
    activePlan.steps.forEach(function (s) {
      if (s.action === 'move') fullPath.push(s.to);
    });
    mapRefs.routePlan.setAttribute('points', fullPath.map(function (r) { return roomPx(r).join(','); }).join(' '));
    mapRefs.routeDone.setAttribute('points', st.path.map(function (r) { return roomPx(r).join(','); }).join(' '));

    if (st.failed && st.failedStep && st.failedStep.action === 'move') {
      var pFrom = roomPx(st.robot);
      var pTo = roomPx(st.failedStep.to);
      mapRefs.routeFail.setAttribute('x1', String(pFrom[0]));
      mapRefs.routeFail.setAttribute('y1', String(pFrom[1]));
      mapRefs.routeFail.setAttribute('x2', String(pTo[0]));
      mapRefs.routeFail.setAttribute('y2', String(pTo[1]));
      mapRefs.routeFail.setAttribute('visibility', 'visible');
    } else {
      mapRefs.routeFail.setAttribute('visibility', 'hidden');
    }

    /* Room node states */
    payload.world.rooms.forEach(function (r) {
      var cls = 'room-node';
      if (st.path.indexOf(r) >= 0) cls += ' visited';
      if (st.robot === r) cls += ' current';
      if (st.failed && st.failedTo === r) cls += ' failed-room';
      mapRefs.roomNodes[r].setAttribute('class', cls);
    });

    /* Robot marker */
    var rp = roomPx(st.robot);
    mapRefs.botGroup.setAttribute('transform', 'translate(' + rp[0] + ',' + rp[1] + ')');
    mapRefs.botGroup.setAttribute('class', 'robot-marker' + (st.failed ? ' failed' : ''));

    /* Target object badge */
    var targetObj = activePlan.target_object;
    if (targetObj) {
      var labelStr = targetObj.toUpperCase();
      var badgeW = Math.max(30, labelStr.length * 5.6 + 10);
      mapRefs.objRect.setAttribute('x', String(-badgeW / 2));
      mapRefs.objRect.setAttribute('width', String(badgeW));
      mapRefs.objText.textContent = labelStr;
      mapRefs.objGroup.setAttribute('visibility', 'visible');

      var held = st.holding === targetObj;
      var ox, oy;
      if (held) {
        ox = rp[0];
        oy = rp[1] - 15;
      } else {
        var objRoom = st.objects[targetObj];
        var op = roomPx(objRoom);
        ox = op[0];
        oy = op[1] + 15;
      }
      mapRefs.objGroup.setAttribute('transform', 'translate(' + ox + ',' + oy + ')');
      mapRefs.objGroup.setAttribute('class', 'obj-badge' + (held ? ' held' : ''));
    } else {
      mapRefs.objGroup.setAttribute('visibility', 'hidden');
    }

    /* Knowledge base readout */
    var nextRobot = st.robot;
    var nextHold = st.holding || 'nothing';
    var nextTargetLabel = targetObj ? (targetObj + ' at') : 'Target room';
    var nextTargetVal = targetObj
      ? (st.holding === targetObj ? 'in gripper' : st.objects[targetObj])
      : (activePlan.target_room + (st.robot === activePlan.target_room ? ' (reached)' : ''));
    var nextExit = st.exit === null ? 'none' : ('exit ' + st.exit);

    kbTargetLabelEl.textContent = nextTargetLabel;
    [
      [kbRobotEl, nextRobot],
      [kbHoldEl, nextHold],
      [kbTargetEl, nextTargetVal],
      [kbExitEl, nextExit]
    ].forEach(function (pair) {
      if (pair[0].textContent !== pair[1]) {
        pair[0].textContent = pair[1];
        if (changed) flashEl(pair[0]);
      }
    });
    kbExitEl.className = st.exit === 1 ? 'exit-1' : (st.exit === 0 ? 'exit-0' : '');

    /* Console box */
    var msg = formatConsole(activePlan, st);
    if (st.failed) {
      consoleEl.innerHTML = '';
      var span = document.createElement('span');
      span.className = 'err';
      span.textContent = msg;
      consoleEl.appendChild(span);
    } else {
      consoleEl.textContent = msg;
    }

    /* Levers */
    var finished = isDone(st);
    var items = leversEl.children;
    for (var i = 0; i < items.length; i++) {
      var res = st.results[i];
      var li = items[i];
      var isCur = (i === stepIndex && !finished);
      li.className = 'lever' +
        (res === 'ok' ? ' ok' : res === 'fail' ? ' bad' : res === 'skip' ? ' skip' : '') +
        (isCur ? ' cur' : '');
      li.querySelector('.st').textContent =
        res === 'ok' ? 'exit 0' :
        res === 'fail' ? 'exit 1' :
        res === 'skip' ? 'not run' :
        (isCur ? 'next' : 'waiting');
    }

    stepBtn.disabled = finished;
    backBtn.disabled = stepIndex === 0;
    runBtn.textContent = timer ? 'Pause' : (finished ? 'Replay' : 'Run');
  }

  function stopTimer() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function announce(st) {
    if (st.failed) {
      liveEl.textContent = 'Step ' + (activePlan.fail_step_index + 1) + ' exited with code 1. Plan aborted with no automatic re-planning. Knowledge base keeps robot in ' + st.robot + ', holding ' + (st.holding || 'nothing') + '.';
    } else if (stepIndex === 0) {
      liveEl.textContent = 'Reset goal ' + activePlan.goal + ' to start state.';
    } else {
      var s = st.lastStep;
      var suffix = stepIndex === activePlan.steps.length ? ' Goal reached.' : '';
      liveEl.textContent = 'Step ' + stepIndex + ', ' + s.text + ', exited with code 0. Robot in ' + st.robot + ', holding ' + (st.holding || 'nothing') + '.' + suffix;
    }
  }

  function advance() {
    var stBefore = computeState(activePlan, stepIndex, failOn);
    if (isDone(stBefore)) return false;
    stepIndex++;
    var stAfter = computeState(activePlan, stepIndex, failOn);
    render(true);
    announce(stAfter);
    return !isDone(stAfter);
  }

  function selectPlan(planId) {
    stopTimer();
    for (var i = 0; i < payload.plans.length; i++) {
      if (payload.plans[i].id === planId) {
        activePlan = payload.plans[i];
        break;
      }
    }
    stepIndex = 0;
    Array.prototype.forEach.call(goalStrip.children, function (btn) {
      btn.setAttribute('aria-pressed', String(btn.dataset.planId === activePlan.id));
    });
    buildLevers(activePlan);
    render(false);
    liveEl.textContent = 'Selected recorded plan for ' + activePlan.goal + ', ' + activePlan.step_count + ' steps.';
  }

  function buildGoalStrip() {
    goalStrip.innerHTML = '';
    payload.plans.forEach(function (plan) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'goal-btn';
      btn.dataset.planId = plan.id;
      btn.setAttribute('aria-pressed', 'false');
      btn.textContent = plan.label;
      btn.addEventListener('click', function () { selectPlan(plan.id); });
      goalStrip.appendChild(btn);
    });
  }

  function buildSolverTable() {
    fdTableBody.innerHTML = '';
    payload.plans.forEach(function (plan) {
      var tr = document.createElement('tr');
      var cells = [
        { html: '<code>' + plan.goal + '</code>', cls: '' },
        { text: plan.solver.plan_length + ' / ' + plan.solver.plan_cost, cls: 'num' },
        { text: String(plan.rooms_visited.length) + ' of 6', cls: 'num' },
        { text: String(plan.solver.operators), cls: 'num' },
        { text: String(plan.solver.expanded), cls: 'num' },
        { text: formatMs(plan.solver.search_time_s), cls: 'num' }
      ];
      cells.forEach(function (c) {
        var td = document.createElement('td');
        if (c.cls) td.className = c.cls;
        if (c.html) td.innerHTML = c.html;
        else td.textContent = c.text;
        tr.appendChild(td);
      });
      fdTableBody.appendChild(tr);
    });
  }

  stepBtn.addEventListener('click', function () {
    stopTimer();
    advance();
  });

  backBtn.addEventListener('click', function () {
    stopTimer();
    if (stepIndex > 0) {
      var st = computeState(activePlan, stepIndex, failOn);
      stepIndex = st.failed ? activePlan.fail_step_index : (stepIndex - 1);
      render(true);
    }
  });

  resetBtn.addEventListener('click', function () {
    stopTimer();
    stepIndex = 0;
    render(false);
    announce(computeState(activePlan, stepIndex, failOn));
  });

  runBtn.addEventListener('click', function () {
    if (timer) {
      stopTimer();
      render(false);
      return;
    }
    var st = computeState(activePlan, stepIndex, failOn);
    if (isDone(st)) stepIndex = 0;
    if (!advance()) return;
    timer = setInterval(function () {
      if (!advance()) {
        stopTimer();
        render(false);
      }
    }, 900);
    render(false);
  });

  failBtn.addEventListener('click', function () {
    failOn = !failOn;
    failBtn.setAttribute('aria-checked', String(failOn));
    if (activePlan && stepIndex > activePlan.fail_step_index) {
      stopTimer();
      stepIndex = activePlan.fail_step_index + (failOn ? 1 : 0);
    }
    render(false);
  });

  document.addEventListener('visibilitychange', function () {
    if (document.hidden && timer) {
      stopTimer();
      render(false);
    }
  });

  if (mapStage) {
    mapStage.addEventListener('pointermove', function (evt) {
      var cell = pointerToCell(evt);
      if (cell) inspectCell(cell[0], cell[1], true);
      else if (document.activeElement !== mapStage) clearInspector();
    });
    mapStage.addEventListener('pointerdown', function (evt) {
      var cell = pointerToCell(evt);
      if (cell) inspectCell(cell[0], cell[1], true);
    });
    mapStage.addEventListener('pointerleave', function () {
      if (document.activeElement !== mapStage) clearInspector();
    });
    mapStage.addEventListener('focus', function () {
      if (!slamMap || !payload) return;
      if (cursorPos) {
        inspectCell(cursorPos[0], cursorPos[1], true);
      } else {
        var st = activePlan ? computeState(activePlan, stepIndex, failOn) : null;
        var p = roomPx(st ? st.robot : payload.world.initial_robot_room);
        inspectCell(p[0], p[1], true);
      }
    });
    mapStage.addEventListener('blur', function () {
      clearInspector();
    });
    mapStage.addEventListener('keydown', function (evt) {
      if (!slamMap || !gridCells) return;
      var step = evt.shiftKey ? 10 : 1;
      var cur = cursorPos;
      if (!cur) {
        var st = activePlan ? computeState(activePlan, stepIndex, failOn) : null;
        cur = roomPx(st ? st.robot : payload.world.initial_robot_room);
      }
      if (evt.key === 'ArrowLeft') {
        evt.preventDefault();
        inspectCell(cur[0] - step, cur[1], true);
      } else if (evt.key === 'ArrowRight') {
        evt.preventDefault();
        inspectCell(cur[0] + step, cur[1], true);
      } else if (evt.key === 'ArrowUp') {
        evt.preventDefault();
        inspectCell(cur[0], cur[1] - step, true);
      } else if (evt.key === 'ArrowDown') {
        evt.preventDefault();
        inspectCell(cur[0], cur[1] + step, true);
      } else if (evt.key === 'Home') {
        evt.preventDefault();
        var stHome = activePlan ? computeState(activePlan, stepIndex, failOn) : null;
        var homePx = roomPx(stHome ? stHome.robot : payload.world.initial_robot_room);
        inspectCell(homePx[0], homePx[1], true);
      } else if (evt.key === 'Escape') {
        clearInspector();
      }
    });
  }

  /* Load real planner outputs and lossless SLAM occupancy grid */
  Promise.all([
    fetch('data/plans.json').then(function (resp) {
      if (!resp.ok) throw new Error('plans.json HTTP ' + resp.status);
      return resp.json();
    }),
    fetch('assets/slam-map.json').then(function (resp) {
      if (!resp.ok) throw new Error('slam-map.json HTTP ' + resp.status);
      return resp.json();
    })
  ])
    .then(function (results) {
      payload = results[0];
      slamMap = results[1];
      gridCells = decodeRle(slamMap.rle, slamMap.width * slamMap.height);
      drawOccupancyCanvas();
      buildMap();
      buildDataTables();
      buildGoalStrip();
      buildSolverTable();
      selectPlan(payload.plans[0].id);
    })
    .catch(function (err) {
      goalSummary.textContent = 'Could not load site data (' + err.message + '). Preview with: python3 -m http.server -d site';
      consoleEl.textContent = 'Fetch failed for site data.\nServe the site folder over HTTP: python3 -m http.server -d site';
      stepBtn.disabled = true;
      backBtn.disabled = true;
      runBtn.disabled = true;
    });
})();
