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
  var payload = null;
  var activePlan = null;
  var stepIndex = 0;
  var failOn = false;
  var timer = null;
  var mapRefs = {};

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
    svg.setAttribute('viewBox', '0 0 ' + m.width + ' ' + m.height);

    var edgeLayer = svgEl('g', { 'aria-hidden': 'true' });
    payload.world.edges.forEach(function (pair) {
      var a = roomPx(pair[0]);
      var b = roomPx(pair[1]);
      svgEl('line', {
        'class': 'edge-base',
        x1: a[0], y1: a[1], x2: b[0], y2: b[1]
      }, edgeLayer);
    });

    var routeLayer = svgEl('g', { 'aria-hidden': 'true' });
    var routePlan = svgEl('polyline', { 'class': 'route-plan', points: '' }, routeLayer);
    var routeDone = svgEl('polyline', { 'class': 'route-done', points: '' }, routeLayer);
    var routeFail = svgEl('line', { 'class': 'route-fail', x1: 0, y1: 0, x2: 0, y2: 0, visibility: 'hidden' }, routeLayer);

    var roomsLayer = svgEl('g', { 'aria-hidden': 'true' });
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
    var objGroup = svgEl('g', { 'class': 'obj-badge', visibility: 'hidden' });
    var objRect = svgEl('rect', { x: -18, y: -6.5, width: 36, height: 13, rx: 2 }, objGroup);
    var objText = svgEl('text', { x: 0, y: 2.8, 'text-anchor': 'middle' }, objGroup);

    /* Robot marker */
    var botGroup = svgEl('g', { 'class': 'robot-marker' });
    svgEl('circle', { 'class': 'robot-ring', cx: 0, cy: 0, r: 7 }, botGroup);
    svgEl('circle', { 'class': 'robot-core', cx: 0, cy: 0, r: 3.1 }, botGroup);

    mapRefs = {
      routePlan: routePlan,
      routeDone: routeDone,
      routeFail: routeFail,
      roomNodes: roomNodes,
      objGroup: objGroup,
      objRect: objRect,
      objText: objText,
      botGroup: botGroup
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

  /* Load real planner outputs from site/data/plans.json */
  fetch('data/plans.json')
    .then(function (resp) {
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return resp.json();
    })
    .then(function (data) {
      payload = data;
      buildMap();
      buildGoalStrip();
      buildSolverTable();
      selectPlan(payload.plans[0].id);
    })
    .catch(function (err) {
      goalSummary.textContent = 'Could not load data/plans.json (' + err.message + '). Preview with: python3 -m http.server -d site';
      consoleEl.textContent = 'Fetch failed for data/plans.json.\nServe the site folder over HTTP: python3 -m http.server -d site';
      stepBtn.disabled = true;
      backBtn.disabled = true;
      runBtn.disabled = true;
    });
})();
