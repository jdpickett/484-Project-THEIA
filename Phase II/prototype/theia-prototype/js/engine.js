/* =====================================================================
   THEIA ENGINE — building model, sensing model, route planning,
   instruction generation, command parsing, lost detection.
   Pure logic (no DOM) so it can be unit-tested in Node.
   ===================================================================== */
const Engine = (() => {
  // ---------- grid constants ----------
  const W = 29, H = 17;                  // cells per floor
  const STEPS_PER_CELL = 3;              // 1 cell ≈ 3 walking steps
  const FEET_PER_STEP = 2.2;             // ≈ 0.67 m per step
  const M_PER_CELL = STEPS_PER_CELL * FEET_PER_STEP * 0.3048; // ≈ 2.0 m
  const WALK_M_PER_MIN = 45;             // cautious cane-user pace (~0.75 m/s)
  const SENSOR_RANGE = 3;                // obstacle sensors see 3 cells (~6 m) ahead
  const DIRS = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] };
  const ORDER = ['N', 'E', 'S', 'W'];
  const DIR_NAME = { N: 'north', E: 'east', S: 'south', W: 'west' };

  const rel = (from, to) => ['ahead', 'right', 'around', 'left'][(ORDER.indexOf(to) - ORDER.indexOf(from) + 4) % 4];
  const rotate = (h, r) => ORDER[(ORDER.indexOf(h) + { ahead: 0, right: 1, around: 2, left: 3 }[r]) % 4];
  const step = (c, d) => ({ ...c, x: c.x + DIRS[d][0], y: c.y + DIRS[d][1] });
  const dirOf = (a, b) => { const dx = b.x - a.x, dy = b.y - a.y; return dx > 0 ? 'E' : dx < 0 ? 'W' : dy > 0 ? 'S' : 'N'; };
  const key = c => `${c.b}|${c.f}|${c.x}|${c.y}`;
  const same = (a, b) => a && b && a.b === b.b && a.f === b.f && a.x === b.x && a.y === b.y;

  // ---------- floor template (shared geometry, different room names) ----------
  // 2-lane corridors: rows 4-5 (north), rows 11-12 (south), cols 1-2 (west), 13-14 (center), 26-27 (east)
  const corridorCells = [];
  for (let x = 1; x <= 27; x++) for (const y of [4, 5, 11, 12]) corridorCells.push([x, y]);
  for (let y = 6; y <= 10; y++) for (const x of [1, 2, 13, 14, 26, 27]) corridorCells.push([x, y]);

  // slot: rect (x,y,w,h), door cell, side = direction from the door OUT to the corridor
  const SLOTS = {
    T1: { x: 1, y: 0, w: 6, h: 4, door: { x: 4, y: 3 }, out: 'S' },
    T2: { x: 7, y: 0, w: 8, h: 4, door: { x: 10, y: 3 }, out: 'S' },
    T3: { x: 15, y: 0, w: 6, h: 4, door: { x: 17, y: 3 }, out: 'S' },
    T4: { x: 21, y: 0, w: 7, h: 4, door: { x: 24, y: 3 }, out: 'S' },
    B1: { x: 1, y: 13, w: 6, h: 4, door: { x: 3, y: 13 }, out: 'N' },
    B2: { x: 7, y: 13, w: 8, h: 4, door: { x: 10, y: 13 }, out: 'N' },
    B3: { x: 15, y: 13, w: 6, h: 4, door: { x: 17, y: 13 }, out: 'N' },
    B4: { x: 21, y: 13, w: 7, h: 4, door: { x: 24, y: 13 }, out: 'N' },
    EL: { x: 3, y: 6, w: 3, h: 5, door: { x: 3, y: 8 }, out: 'W' },
    IL: { x: 6, y: 6, w: 7, h: 5, door: { x: 9, y: 10 }, out: 'S' },
    IR: { x: 15, y: 6, w: 7, h: 5, door: { x: 15, y: 8 }, out: 'W' },
    ST: { x: 22, y: 6, w: 4, h: 5, door: { x: 25, y: 8 }, out: 'E' },
  };
  // landmarks sit on walls next to a corridor lane (cell = wall cell)
  const LANDMARK_SLOTS = [
    { x: 8, y: 6, name: 'Water fountain' },
    { x: 19, y: 3, name: 'Bulletin board' },
    { x: 11, y: 10, name: 'Bench' },
    { x: 19, y: 10, name: 'Vending machine' },
    { x: 25, y: 10, name: 'Fire extinguisher' },
  ];

  const BUILDINGS = {
    sloan: { name: 'Sloan Hall', floors: [1, 2] },
    dana: { name: 'Dana Hall', floors: [1, 2, 3] },
  };

  // [slot, label, type, short]
  const FLOORPLANS = {
    'sloan|1': [['T1', 'Room 101', 'classroom'], ['T2', 'Room 102', 'lecture hall'], ['T3', 'Restroom', 'restroom'], ['T4', 'Room 103', 'classroom'],
      ['B1', 'Room 104', 'office', 'Advising Office'], ['B2', 'Room 105', 'lab', 'Computer Lab'], ['B3', 'Room 106', 'classroom'], ['B4', 'Main Entrance', 'entrance'],
      ['IL', 'Room 107', 'office', 'Department Office'], ['IR', 'Room 108', 'classroom']],
    'sloan|2': [['T1', 'Room 201', 'classroom'], ['T2', 'Room 202', 'lecture hall'], ['T3', 'Restroom', 'restroom'], ['T4', 'Room 203', 'classroom'],
      ['B1', 'Room 204', 'office', 'Faculty Office'], ['B2', 'Room 205', 'classroom'], ['B3', 'Room 206', 'lab', 'Robotics Lab'], ['B4', 'Room 214', 'study', 'Study Lounge'],
      ['IL', 'Room 209', 'office', 'Accessibility Services'], ['IR', 'Room 208', 'classroom', 'Seminar Room']],
    'dana|1': [['T1', 'Room 110', 'classroom'], ['T2', 'Room 112', 'lecture hall'], ['T3', 'Restroom', 'restroom'], ['T4', 'Room 114', 'classroom'],
      ['B1', 'Room 116', 'office', 'Student Services'], ['B2', 'Room 118', 'lab', 'Electronics Lab'], ['B3', 'Room 120', 'classroom'], ['B4', 'Main Entrance', 'entrance'],
      ['IL', 'Room 122', 'office'], ['IR', 'Room 124', 'classroom']],
    'dana|2': [['T1', 'Room 201', 'classroom'], ['T2', 'Room 204', 'lecture hall'], ['T3', 'Restroom', 'restroom'], ['T4', 'Room 206', 'classroom'],
      ['B1', 'Room 208', 'office'], ['B2', 'Room 210', 'lab', 'Circuits Lab'], ['B3', 'Room 212', 'classroom'], ['B4', 'Room 216', 'study', 'Study Area'],
      ['IL', 'Room 218', 'office'], ['IR', 'Room 220', 'classroom']],
    'dana|3': [['T1', 'Room 301', 'classroom'], ['T2', 'Room 302', 'lecture hall'], ['T3', 'Restroom', 'restroom'], ['T4', 'Room 306', 'classroom'],
      ['B1', 'Room 308', 'office'], ['B2', 'Room 310', 'classroom'], ['B3', 'Room 312', 'lab', 'Senior Design Lab'], ['B4', 'Room 316', 'study', 'Quiet Study'],
      ['IL', 'Room 318', 'office'], ['IR', 'Room 320', 'classroom']],
  };

  // ---------- build the world ----------
  const walk = new Set();              // walkable cell keys
  const rooms = [];                    // all destinations
  const roomByDoor = new Map();
  const landmarks = [];
  const beacons = [];
  const links = [];                    // vertical / inter-building connections

  for (const [bid, B] of Object.entries(BUILDINGS)) {
    for (const f of B.floors) {
      for (const [x, y] of corridorCells) walk.add(key({ b: bid, f, x, y }));
      const plan = FLOORPLANS[`${bid}|${f}`].concat([['EL', 'Elevator', 'elevator'], ['ST', 'Stairs', 'stairs']]);
      for (const [slot, label, type, sub] of plan) {
        const s = SLOTS[slot];
        const door = { b: bid, f, x: s.door.x, y: s.door.y };
        const r = {
          id: `${bid}-${f}-${slot}`, b: bid, f, slot, label, type, sub: sub || '',
          name: label, rect: { x: s.x, y: s.y, w: s.w, h: s.h }, door, out: s.out,
          number: (label.match(/\d{3}/) || [null])[0],
        };
        rooms.push(r);
        walk.add(key(door));
        roomByDoor.set(key(door), r);
      }
      LANDMARK_SLOTS.forEach(l => landmarks.push({ ...l, b: bid, f }));
      [[1, 4], [13, 4], [27, 4], [1, 12], [13, 12], [27, 12], [7, 5], [20, 5], [7, 11], [20, 11]]
        .forEach(([x, y], i) => beacons.push({ id: `${bid === 'sloan' ? 'S' : 'D'}${f}-${i + 1}`, b: bid, f, x, y }));
    }
    // elevator connects every floor, stairs connect neighbouring floors
    for (const f1 of B.floors) for (const f2 of B.floors) {
      if (f1 === f2) continue;
      links.push({ mode: 'elevator', from: { b: bid, f: f1, ...SLOTS.EL.door }, to: { b: bid, f: f2, ...SLOTS.EL.door }, cost: 10 + 2 * Math.abs(f1 - f2), accessible: true });
      if (Math.abs(f1 - f2) === 1)
        links.push({ mode: 'stairs', from: { b: bid, f: f1, ...SLOTS.ST.door }, to: { b: bid, f: f2, ...SLOTS.ST.door }, cost: 5, accessible: false });
    }
  }
  // outdoor walkway between the two main entrances (outdoor guidance assumed GPS-based; simulated)
  const sl = rooms.find(r => r.b === 'sloan' && r.type === 'entrance'), da = rooms.find(r => r.b === 'dana' && r.type === 'entrance');
  links.push({ mode: 'walkway', from: sl.door, to: da.door, cost: 60, accessible: true });
  links.push({ mode: 'walkway', from: da.door, to: sl.door, cost: 60, accessible: true });
  const linksFrom = new Map();
  for (const l of links) { const k = key(l.from); if (!linksFrom.has(k)) linksFrom.set(k, []); linksFrom.get(k).push(l); }

  const isWalkable = c => walk.has(key(c));
  const roomAt = c => roomByDoor.get(key(c)) || null;
  const roomById = id => rooms.find(r => r.id === id);
  // crowd model for "quiet" routes: at class change the main (south) hallway between the stairs/entrance
  // side and the elevator, and the center hallway, are crowded. The north and east hallways are the quiet back hallways.
  const crowd = c => ((c.y === 11 || c.y === 12) && c.x >= 3 && c.x <= 25) || ((c.x === 13 || c.x === 14) && c.y >= 4 && c.y <= 12) ? 3 : 0;

  // ---------- planner: Dijkstra over (cell, facing) with turn & sidestep costs ----------
  const COST = { forward: 1, turn: 1.5, around: 3, sidestep: 2 };
  function plan(start, heading, goalTest, opts = {}) {
    const blocked = opts.blocked || new Set();
    const startS = { ...start, h: heading };
    const sk = s => key(s) + '|' + s.h;
    const dist = new Map([[sk(startS), 0]]);
    const prev = new Map();
    const heap = [[0, startS]];
    const push = (d, s) => { heap.push([d, s]); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
    const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
    while (heap.length) {
      const [d, s] = pop();
      if (d > (dist.get(sk(s)) ?? Infinity)) continue;
      if (goalTest(s)) {
        const path = []; let cur = sk(s), node = s;
        while (node) { path.push(node); const p = prev.get(cur); if (!p) break; node = p.s; cur = sk(node); }
        path.reverse();
        return { path, cost: d };
      }
      const relax = (n, c, how) => {
        const k2 = sk(n), nd = d + c + (opts.crowd ? crowd(n) : 0);
        if (nd < (dist.get(k2) ?? Infinity)) { dist.set(k2, nd); prev.set(k2, { s, how }); push(nd, n); }
      };
      for (const md of ORDER) {
        const n = step(s, md);
        if (!isWalkable(n) || blocked.has(key(n))) continue;
        // a room door is only entered if it is the goal (no cutting through rooms)
        if (roomAt(n) && !goalTest({ ...n, h: md }) && !(linksFrom.has(key(n)) && opts.allowLinks !== false)) continue;
        const r = rel(s.h, md);
        if (r === 'ahead') relax({ ...n, h: md }, COST.forward);
        else if (r === 'around') relax({ ...n, h: md }, COST.forward + COST.around);
        else { relax({ ...n, h: md }, COST.forward + COST.turn); relax({ ...n, h: s.h }, COST.forward + COST.sidestep); }
      }
      for (const l of linksFrom.get(key(s)) || []) {
        if (l.mode === 'stairs' && opts.avoidStairs) continue;
        if (l.mode === 'elevator' && opts.avoidElevator) continue;
        const outDir = l.mode === 'walkway' ? 'N' : roomAt(l.to).out;
        relax({ ...l.to, h: outDir }, l.cost);
      }
    }
    return null;
  }
  const goalFor = room => s => same(s, room.door);

  function routeStats(path) {
    let cells = 0, elevator = false, stairs = false, walkway = false, floors = 0, crowdCells = 0;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      if (a.b !== b.b) { walkway = true; continue; }
      if (a.f !== b.f) { const l = (linksFrom.get(key(a)) || []).find(l => same(l.to, b)); if (l && l.mode === 'stairs') stairs = true; else elevator = true; floors += Math.abs(a.f - b.f); continue; }
      cells++; if (crowd(b)) crowdCells++;
    }
    const meters = cells * M_PER_CELL + (walkway ? 120 : 0);
    const minutes = Math.max(1, Math.round(meters / WALK_M_PER_MIN + (elevator ? 1.5 : 0) + (stairs ? 0.4 * floors : 0)));
    return { cells, elevator, stairs, walkway, floors, minutes, meters, crowdCells };
  }

  // Build up to three distinct route options (screen 3 of the mockup), always in the same order:
  // 1 accessible (no stairs), 2 fastest, 3 quiet (back hallways, avoids crowds). Identical routes are merged.
  const OPTION_LABEL = { accessible: 'Accessible route', fastest: 'Fastest route', quiet: 'Quiet route' };
  function routeOptions(start, heading, room, prefs = {}, blocked) {
    const cands = [];
    const tryPlan = (tag, opts) => { const r = plan(start, heading, goalFor(room), { ...opts, blocked }); if (r) cands.push({ tag, ...r, stats: routeStats(r.path) }); };
    tryPlan('accessible', { avoidStairs: true });
    tryPlan('fastest', {});
    tryPlan('quiet', { avoidStairs: !!prefs.avoidStairs, crowd: true });
    const sig = r => r.path.map(key).join(';');
    const seen = new Set(), out = [];
    for (const c of cands) { const s = sig(c); if (seen.has(s)) continue; seen.add(s); out.push(c); }
    if (!out.length) return out;
    const minMin = Math.min(...out.map(o => o.stats.minutes));
    const minCrowd = Math.min(...out.map(o => o.stats.crowdCells));
    for (const o of out) {
      const st = o.stats, tags = [];
      o.label = OPTION_LABEL[o.tag];
      if (st.elevator) tags.push('elevator'); else if (st.stairs) tags.push('stairs');
      if (st.walkway) tags.push('outdoor walkway');
      if (o.tag === 'quiet') tags.push('back hallway');
      if (!st.stairs) tags.push('no stairs');
      if (st.minutes === minMin && !out.some(x => x.tag === 'fastest')) tags.push('fastest');
      if (o.tag === 'quiet') tags.push('avoids crowds');
      else if (st.crowdCells > minCrowd) tags.push('busy main hallway');
      o.detail = `${st.minutes} min, ${tags.join(', ')}`;
    }
    // recommendation respects the user's preference; the list order stays fixed
    const score = o => (prefs.avoidStairs && o.stats.stairs ? 1000 : 0) + o.stats.minutes + (o.tag === 'quiet' ? 0.5 : 0);
    const best = out.slice().sort((a, b) => score(a) - score(b))[0];
    best.recommended = true;
    return out.slice(0, 3);
  }

  // ---------- instruction generation ----------
  function linkMode(a, b) {
    if (a.b !== b.b) return 'walkway';
    const l = (linksFrom.get(key(a)) || []).find(l => same(l.to, b));
    return l ? l.mode : 'elevator';
  }
  // Convert a path (with facing) into maneuvers
  function maneuvers(path) {
    const out = [];
    let walkM = null;
    const flush = () => { if (walkM) { out.push(walkM); walkM = null; } };
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i], b = path[i + 1];
      if (a.b !== b.b || a.f !== b.f) {
        flush();
        out.push({ kind: 'transition', mode: linkMode(a, b), at: i, toFloor: b.f, toBuilding: b.b, fromFloor: a.f });
        continue;
      }
      const md = dirOf(a, b);
      if (b.h !== md) { // sidestep (facing unchanged)
        flush();
        const last = out[out.length - 1];
        if (last && last.kind === 'sidestep' && last.end === i) { last.cells++; last.end = i + 1; }
        else out.push({ kind: 'sidestep', side: rel(a.h, md), at: i, end: i + 1, cells: 1 });
        continue;
      }
      if (a.h !== b.h) { flush(); out.push({ kind: 'turn', turn: rel(a.h, b.h), at: i }); }
      if (!walkM) walkM = { kind: 'walk', start: i, end: i, dir: md, cells: 0 };
      walkM.end = i + 1; walkM.cells++;
    }
    flush();
    return out;
  }

  function landmarkFor(path, w) {
    // first landmark beside the walked segment (not at its first cell)
    for (let i = w.start + 1; i <= w.end; i++) {
      const c = path[i];
      for (const lm of landmarks) {
        if (lm.b !== c.b || lm.f !== c.f) continue;
        const dx = lm.x - c.x, dy = lm.y - c.y;
        if (Math.abs(dx) + Math.abs(dy) !== 1) continue;
        const side = rel(w.dir, dirOf(c, lm));
        if (side === 'left' || side === 'right') return { name: lm.name, side, at: i };
      }
    }
    return null;
  }

  const fmtDist = (cells, units = 'steps') => {
    const steps = cells * STEPS_PER_CELL;
    if (units === 'feet') { const ft = Math.round(steps * FEET_PER_STEP); return `${ft} feet`; }
    return steps === 1 ? '1 step' : `${steps} steps`;
  };
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  const transitionText = (m, room) => {
    if (m.mode === 'walkway') return `exit through the main entrance and follow the outdoor walkway to ${BUILDINGS[m.toBuilding].name}`;
    if (m.mode === 'elevator') return `take the elevator ${m.toFloor > m.fromFloor ? 'up' : 'down'} to floor ${m.toFloor}`;
    return `take the stairs ${m.toFloor > m.fromFloor ? 'up' : 'down'} to floor ${m.toFloor}. Use the handrail`;
  };
  const maneuverPhrase = (m) => m.kind === 'turn' ? (m.turn === 'around' ? 'turn around' : `turn ${m.turn}`)
    : m.kind === 'sidestep' ? `step to your ${m.side}` : m.kind === 'transition' ? transitionText(m) : '';

  /* Build spoken instruction steps. Each step is anchored at a path index (when it is spoken)
     and carries the "next maneuver" used by the live screen. */
  function instructions(path, destName, units = 'steps') {
    const ms = maneuvers(path);
    const steps = [];
    const walks = ms.map((m, i) => ({ m, i })).filter(o => o.m.kind === 'walk');
    const lastWalk = walks.length ? walks[walks.length - 1] : null;
    // a final 1-cell walk straight into the door is merged into the previous instruction
    const mergeFinal = lastWalk && lastWalk.m.cells <= 1 && walks.length > 1 && ms[lastWalk.i - 1] && ms[lastWalk.i - 1].kind === 'turn';
    for (let k = 0; k < ms.length; k++) {
      const m = ms[k];
      if (m.kind === 'transition') {
        steps.push({ at: m.at, kind: 'transition', mode: m.mode, toFloor: m.toFloor, toBuilding: m.toBuilding, text: cap(transitionText(m)) + '.' });
        continue;
      }
      if (m.kind !== 'walk') continue;
      const isLast = lastWalk && k === lastWalk.i;
      const prevM = ms[k - 1], nextM = ms[k + 1];
      const pre = prevM && (prevM.kind === 'turn' || prevM.kind === 'sidestep') ? prevM : null;
      if (isLast && mergeFinal) {
        steps.push({ at: pre ? pre.at : m.start, kind: 'final', pre, text: `${cap(maneuverPhrase(pre))}. ${destName} is directly ahead.`, walk: m });
        continue;
      }
      let t = (pre ? cap(maneuverPhrase(pre)) + ', then walk' : 'Walk') + ` ahead ${fmtDist(m.cells, units)}`;
      let next = null;
      if (nextM && (nextM.kind === 'turn' || nextM.kind === 'sidestep')) {
        next = nextM; t += `, then ${maneuverPhrase(nextM)}.`;
        const after = ms[k + 2];
        if (mergeFinal && after && after === lastWalk.m) t += ` ${destName} will be directly ahead.`;
      } else if (nextM && nextM.kind === 'transition') {
        next = nextM; t += ` to the ${nextM.mode === 'walkway' ? 'main entrance' : nextM.mode}.`;
      } else { t += `. ${destName} will be directly ahead.`; }
      const lm = landmarkFor(path, m);
      steps.push({ at: pre ? pre.at : m.start, kind: 'walk', pre, next, walk: m, landmark: lm, text: t + (lm ? ` ${lm.name} on your ${lm.side}.` : '') });
    }
    return { steps, maneuvers: ms };
  }

  // Live "next maneuver" for the guidance screen given index on path
  function liveGuidance(path, idx, destName, units = 'steps') {
    const ms = maneuvers(path);
    if (idx >= path.length - 1) return { arrow: 'arrive', headline: 'You have arrived', sub: destName, cells: 0 };
    // find maneuver at or after idx
    for (let k = 0; k < ms.length; k++) {
      const m = ms[k];
      if (m.kind === 'walk' && idx >= m.start && idx < m.end) {
        const cells = m.end - idx;
        const nx = ms[k + 1];
        const lm = landmarkFor(path, { ...m, start: idx });
        if (!nx) return { arrow: 'straight', headline: `In ${fmtDist(cells, units)}, arrive`, sub: `${destName} directly ahead`, cells, landmark: lm, next: 'arrive' };
        if (nx.kind === 'turn') return { arrow: nx.turn === 'around' ? 'around' : nx.turn, headline: `In ${fmtDist(cells, units)}, ${maneuverPhrase(nx)}`, cells, landmark: lm, next: nx };
        if (nx.kind === 'sidestep') return { arrow: 'side-' + nx.side, headline: `In ${fmtDist(cells, units)}, ${maneuverPhrase(nx)}`, cells, landmark: lm, next: nx };
        if (nx.kind === 'transition') return { arrow: nx.mode, headline: `In ${fmtDist(cells, units)}, reach the ${nx.mode === 'walkway' ? 'exit' : nx.mode}`, cells, landmark: lm, next: nx };
      }
      if (m.kind === 'turn' && m.at === idx) return { arrow: m.turn === 'around' ? 'around' : m.turn, headline: `${cap(maneuverPhrase(m))} now`, cells: 0, next: m };
      if (m.kind === 'sidestep' && m.at === idx) return { arrow: 'side-' + m.side, headline: `${cap(maneuverPhrase(m))} now`, cells: 0, next: m };
      if (m.kind === 'transition' && m.at === idx) return { arrow: m.mode, headline: cap(transitionText(m)), cells: 0, next: m };
    }
    return { arrow: 'straight', headline: 'Continue ahead', cells: 0 };
  }

  // ---------- hallway closures ----------
  // Both lanes of a hallway at cell c (so a closure blocks the whole hallway width). Null at junctions and doors.
  function hallwayLanes(c) {
    if (roomAt(c) || !isWalkable(c)) return null;
    const vx = [[1, 2], [13, 14], [26, 27]].find(p => p.includes(c.x));
    const hy = [[4, 5], [11, 12]].find(p => p.includes(c.y));
    if (hy && !vx) return hy.map(y => ({ b: c.b, f: c.f, x: c.x, y }));
    if (vx && !hy) return vx.map(x => ({ b: c.b, f: c.f, x, y: c.y }));
    return null;
  }

  // ---------- location description ----------
  function hallwayName(c) {
    if (c.y === 4 || c.y === 5) return 'north hallway';
    if (c.y === 11 || c.y === 12) return 'south hallway';
    if (c.x <= 2) return 'west hallway';
    if (c.x >= 26) return 'east hallway';
    return 'center hallway';
  }
  function nearestRoom(c, filter = () => true) {
    let best = null, bd = Infinity;
    for (const r of rooms) {
      if (r.b !== c.b || r.f !== c.f || !filter(r)) continue;
      const d = Math.abs(r.door.x - c.x) + Math.abs(r.door.y - c.y);
      if (d < bd) { bd = d; best = r; }
    }
    return { room: best, d: bd };
  }
  function describeLocation(c, heading) {
    const B = BUILDINGS[c.b].name;
    const at = roomAt(c);
    if (at) return { building: B, floor: c.f, near: `At the entrance to ${at.name}`, spoken: `You're in ${B}, floor ${c.f}, at the entrance to ${at.name}${at.sub ? ', ' + at.sub : ''}.` };
    const { room, d } = nearestRoom(c, r => r.type !== 'stairs' || true);
    const near = d <= 2 ? `Outside ${room.name}` : `${cap(hallwayName(c))}, near ${room.name}`;
    return {
      building: B, floor: c.f, near,
      spoken: `You're in ${B}, floor ${c.f}, ${d <= 2 ? 'outside ' + room.name : 'in the ' + hallwayName(c) + ' near ' + room.name}${heading ? ', facing ' + DIR_NAME[heading] : ''}.`,
    };
  }

  // What's around me (screen 7): nearby places with relative position
  function around(c, heading, units = 'steps', max = 5) {
    const items = [];
    const consider = (name, x, y, sub) => {
      const dx = x - c.x, dy = y - c.y;
      const dist = Math.abs(dx) + Math.abs(dy);
      if (dist > 14) return;
      // project on heading frame
      const [hx, hy] = DIRS[heading];
      const fwd = dx * hx + dy * hy;
      const lateral = hx * dy - hy * dx; // >0 → right side (screen coords, y down)
      let where;
      if (Math.abs(fwd) <= 1 && lateral !== 0) where = `On your ${lateral > 0 ? 'right' : 'left'}`;
      else if (fwd > 1) where = `${fmtDist(Math.abs(fwd), units)} ahead${lateral ? ', on the ' + (lateral > 0 ? 'right' : 'left') : ''}`;
      else if (fwd < -1) where = `${fmtDist(Math.abs(fwd), units)} behind you`;
      else where = 'Right here';
      items.push({ name, sub, where, dist, fwd, lateral });
    };
    for (const r of rooms) if (r.b === c.b && r.f === c.f && !same(r.door, c)) consider(r.name === 'Elevator' ? 'Elevators' : r.name, r.door.x, r.door.y, r.sub);
    for (const l of landmarks) if (l.b === c.b && l.f === c.f) consider(l.name, l.x, l.y);
    items.sort((a, b) => a.dist - b.dist);
    return items.slice(0, max);
  }

  // Signs (simulated OCR targets): every door plate + posted signs
  function readSign(c) {
    // camera OCR (simulated): nearest door plate within 2 cells
    const { room, d } = nearestRoom(c);
    if (room && d <= 2) {
      const braille = room.type === 'restroom' || room.type === 'elevator' || room.type === 'stairs' ? ' The sign also has braille.' : '';
      return { text: `${room.name}${room.sub ? '. ' + room.sub : ''}${room.type === 'stairs' ? '. Exit. In case of fire use stairs' : ''}${room.type === 'elevator' ? '. In case of fire do not use elevator' : ''}.`, confidence: 0.94, braille };
    }
    return null;
  }

  // ---------- destination resolution ----------
  const norm = s => s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  const NUM_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, zero: 0, oh: 0 };
  function wordsToDigits(s) {
    // "two oh one" -> "201"
    return s.replace(/\b((?:one|two|three|four|five|six|seven|eight|nine|zero|oh)(?:\s+(?:one|two|three|four|five|six|seven|eight|nine|zero|oh)){2})\b/g,
      m => m.split(/\s+/).map(w => NUM_WORDS[w]).join(''));
  }
  const TYPE_WORDS = [
    [/\b(restroom|bathroom|toilet|washroom|men s room|women s room)\b/, 'restroom'],
    [/\b(elevator|lift)\b/, 'elevator'], [/\b(stairs|stairway|staircase)\b/, 'stairs'],
    [/\b(exit|entrance|way out|lobby)\b/, 'entrance'],
  ];
  /* returns {matches:[room...], kind:'exact'|'category'|'none', building?} */
  function resolve(query, from) {
    let q = norm(wordsToDigits(norm(query)));
    let building = null;
    if (/\bsloan\b/.test(q)) building = 'sloan';
    if (/\bdana\b/.test(q)) building = 'dana';
    const pool = rooms.filter(r => !building || r.b === building);
    const num = (q.match(/\b(\d{3})\b/) || [])[1];
    if (num) {
      const m = pool.filter(r => r.number === num);
      return { kind: m.length ? 'exact' : 'none', matches: m, query: `Room ${num}` };
    }
    for (const [re, type] of TYPE_WORDS) {
      if (re.test(q)) {
        // nearest of that type in the current building (category → nearest by route)
        const same_b = pool.filter(r => r.type === type && (building || !from || r.b === from.b));
        return { kind: 'category', matches: same_b.length ? same_b : pool.filter(r => r.type === type), query: type };
      }
    }
    const words = q.split(' ').filter(w => w.length > 2 && !['the', 'room', 'take', 'and', 'hall'].includes(w));
    const scored = pool.map(r => {
      const hay = norm(`${r.name} ${r.sub} ${r.type}`);
      return { r, s: words.filter(w => hay.includes(w)).length };
    }).filter(o => o.s > 0).sort((a, b) => b.s - a.s);
    if (scored.length) { const top = scored[0].s; return { kind: 'exact', matches: scored.filter(o => o.s === top).map(o => o.r), query }; }
    return { kind: 'none', matches: [], query };
  }
  function nearestByRoute(from, heading, candidates, opts) {
    let best = null;
    for (const r of candidates) { const p = plan(from, heading, goalFor(r), opts); if (p && (!best || p.cost < best.cost)) best = { room: r, cost: p.cost }; }
    return best && best.room;
  }

  // ---------- contact parsing: "Marcus, 509 555 0123" or "Marcus five oh nine five five five ..." ----------
  const DIGIT_WORD = { zero: '0', oh: '0', o: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' };
  function parseContact(text) {
    const words = norm(String(text).replace(/(\d)[-.()\s]+(?=\d)/g, '$1')).split(' ').filter(Boolean);
    let digits = '', nameWords = [];
    const skip = new Set(['his', 'her', 'their', 'name', 'is', 'and', 'number', 'phone', 'the', 'at', 'my', 'caretaker', 'contact', 'invite', 'a', 'emergency', 'it', 's', 'call', 'brother', 'sister', 'mom', 'dad']);
    for (const w of words) {
      if (/^\d+$/.test(w)) digits += w;
      else if (DIGIT_WORD[w] !== undefined && (digits.length || w !== 'o')) digits += DIGIT_WORD[w];
      else if (!digits && !skip.has(w)) nameWords.push(w);
    }
    const name = nameWords.slice(0, 3).map(cap).join(' ');
    const phone = digits.length === 10 ? `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}` : digits.length >= 7 ? digits : '';
    return { name, phone, ok: !!(name && phone) };
  }

  // ---------- command parsing (voice or text) ----------
  function parseCommand(text) {
    const t = norm(text);
    if (!t) return { intent: 'none' };
    const m = (re) => t.match(re);
    let r;
    if (m(/^(sos|emergency)\b/) || m(/\b(get help|help me|call (my )?(emergency )?contact|i need help)\b/) || t === 'help') return { intent: 'help' };
    if (m(/\b(i m|i am) (ok|okay|fine|alright|good)\b/) || t === 'i m ok' || t === 'okay' || t === 'i m okay') return { intent: 'okay' };
    if ((r = m(/\boption (one|two|three|1|2|3)\b/))) return { intent: 'option', n: { one: 1, two: 2, three: 3 }[r[1]] || +r[1] };
    if (m(/\bwhere am i\b/)) return { intent: 'whereami' };
    if (m(/\bwhat s around|what is around|around me|what s nearby|explore\b/)) return { intent: 'around' };
    if (m(/\bread (this|the|a)? ?sign\b/)) return { intent: 'sign' };
    if (m(/\bturn off suggestions|suggestions off|stop suggestions\b/)) return { intent: 'suggestions', on: false };
    if (m(/\bturn on suggestions|suggestions on\b/)) return { intent: 'suggestions', on: true };
    if (m(/\b(louder|volume up|speak up)\b/)) return { intent: 'volume', delta: 1 };
    if (m(/\b(quieter|softer|volume down)\b/)) return { intent: 'volume', delta: -1 };
    if (m(/\buse feet|in feet\b/)) return { intent: 'units', units: 'feet' };
    if (m(/\buse steps|in steps\b/)) return { intent: 'units', units: 'steps' };
    if (m(/\b(avoid stairs|no stairs|accessible route)\b/)) return { intent: 'stairs', avoid: true };
    if (m(/\b(allow stairs|use stairs|fastest route)\b/)) return { intent: 'stairs', avoid: false };
    if ((r = m(/\binvite (?:a )?(?:caretaker|caregiver|helper)?\s*(.*)$/))) { const c = parseContact(r[1] || ''); return { intent: 'invite', contact: c.ok ? c : null }; }
    if (m(/^(keep all|confirm all|keep everything|all correct|they re all correct)$/)) return { intent: 'keepall' };
    if (m(/^(keep|keep it|keep that|confirm|confirmed|correct|that s correct|that s right|right)$/)) return { intent: 'keep' };
    if (m(/^(change|change it|change that|edit|edit it)$/)) return { intent: 'change' };
    if (m(/^(remove|remove it|remove that|delete|delete it|delete that)$/)) return { intent: 'remove' };
    if (m(/\b(different|another|other|new) (route|way)\b/)) return { intent: 'reroute' };
    if (m(/\b(repeat|say (that )?again|what did you say)\b/)) return { intent: 'repeat' };
    if (m(/\b(stop|cancel|end) (navigation|route|directions)\b/) || t === 'stop' || t === 'cancel') return { intent: 'stop' };
    if (m(/\b(try again|retry)\b/)) return { intent: 'retry' };
    if (m(/\badd (a |another )?class\b|\badd to (my )?schedule\b/)) return { intent: 'addclass' };
    if (m(/\b(next class|my schedule|when is my class)\b/)) return { intent: 'nextclass' };
    if (m(/\bsave (this )?(place|destination)\b/)) return { intent: 'save' };
    if ((r = m(/\b(?:i m|i am) (?:at|near|in front of|outside|by) (.+)$/))) return { intent: 'relocate', query: r[1] };
    if (m(/^(not now|no thanks|no thank you|no|nope|later)$/)) return { intent: 'no' };
    if (m(/^(yes|yeah|yep|sure|ok go|go there|let s go)$/)) return { intent: 'yes' };
    if ((r = m(/\b(?:take me to|navigate to|go to|directions to|route to|find|where is|get me to|i want to go to|guide me to)\s+(.+)$/))) return { intent: 'navigate', query: r[1] };
    if (m(/^(sloan|dana)( hall)?$/)) return { intent: 'building', b: t.startsWith('sloan') ? 'sloan' : 'dana' };
    return { intent: 'navigate', query: t, implicit: true };
  }

  // ---------- lost detection ----------
  function LostDetector() {
    this.moves = []; this.offRoutes = []; this.cooldownUntil = 0;
  }
  LostDetector.prototype.reset = function () { this.moves = []; this.offRoutes = []; this.cooldownUntil = 0; };
  LostDetector.prototype.recordMove = function (c, t) { this.moves.push({ k: key(c), t }); if (this.moves.length > 40) this.moves.shift(); };
  LostDetector.prototype.recordOffRoute = function (t) { this.offRoutes.push(t); };
  LostDetector.prototype.check = function (t, st) {
    if (t < this.cooldownUntil) return null;
    const recentOff = this.offRoutes.filter(x => t - x < 120000);
    if (recentOff.length >= 3) return 'repeated wrong turns';
    if (!st.navigating && this.moves.length >= 24) {
      const last = this.moves.slice(-24);
      const uniq = new Set(last.map(m => m.k)).size;
      if (uniq / last.length < 0.5) return 'walking in circles without a destination';
    }
    if (st.navigating && st.idleMs > st.idleLimit) return 'not moving for a long time during navigation';
    return null;
  };
  LostDetector.prototype.snooze = function (t, ms) { this.cooldownUntil = t + ms; this.moves = []; this.offRoutes = []; };

  // ---------- simulated sensors ----------
  function beaconReadings(c, rnd = Math.random) {
    return beacons.filter(b => b.b === c.b && b.f === c.f).map(b => {
      const dm = Math.max(0.5, Math.hypot(b.x - c.x, b.y - c.y) * M_PER_CELL);
      const rssi = Math.round(-59 - 20 * Math.log10(dm) + (rnd() - 0.5) * 4);
      return { id: b.id, rssi, dm };
    }).sort((a, b) => b.rssi - a.rssi).slice(0, 3);
  }
  const pressureFor = f => 1013.25 - (f - 1) * 0.42; // ≈ 3.5 m per floor
  function rangeAhead(c, h, obstacles) {
    // distance (cells) to first wall or obstacle along heading (ultrasonic / LiDAR)
    let p = c;
    for (let d = 1; d <= SENSOR_RANGE; d++) {
      p = step(p, h);
      const ob = obstacles.find(o => same(o, p));
      if (ob) return { d, what: 'obstacle', ob };
      if (!isWalkable(p)) return { d, what: 'wall' };
    }
    return { d: Infinity, what: 'clear' };
  }

  return {
    W, H, STEPS_PER_CELL, FEET_PER_STEP, M_PER_CELL, SENSOR_RANGE, DIRS, ORDER, DIR_NAME, BUILDINGS, SLOTS,
    rooms, landmarks, beacons, links, rel, rotate, step, dirOf, key, same, isWalkable, roomAt, roomById, crowd,
    plan, goalFor, routeOptions, routeStats, maneuvers, instructions, liveGuidance, fmtDist,
    describeLocation, hallwayName, nearestRoom, around, readSign, resolve, nearestByRoute, parseCommand,
    linkMode, LostDetector, beaconReadings, pressureFor, rangeAhead, parseContact, hallwayLanes,
  };
})();
if (typeof module !== 'undefined') module.exports = Engine;
