const E = require('../js/engine.js');
const assert = require('assert');
const room = (b, f, label) => E.rooms.find(r => r.b === b && r.f === f && r.name === label);
let pass = 0; const t = (name, fn) => { try { fn(); pass++; console.log('ok  ', name); } catch (e) { console.log('FAIL', name, '\n', e.message); process.exitCode = 1; } };

t('Stevie (updated): Room 205 on floor 2 starts "Walk ahead 9 steps, then turn left" and uses the elevator', () => {
  const opts = E.routeOptions({ b: 'sloan', f: 1, x: 5, y: 4 }, 'W', room('sloan', 2, 'Room 205'), {});
  const ins = E.instructions(opts[0].path, 'Room 205');
  console.log('     ', ins.steps.map(s => s.text));
  assert.equal(opts[0].label, 'Accessible route');
  assert.match(ins.steps[0].text, /^Walk ahead 9 steps, then turn left\./);
  assert.ok(ins.steps.some(s => s.kind === 'transition' && s.mode === 'elevator' && s.toFloor === 2));
});

t('Walk 9 steps then turn left (Room 108)', () => {
  const r = E.plan({ b: 'sloan', f: 1, x: 17, y: 4 }, 'W', E.goalFor(room('sloan', 1, 'Room 108')));
  const ins = E.instructions(r.path, 'Room 108');
  console.log('     ', ins.steps.map(s => s.text));
  assert.match(ins.steps[0].text, /^Walk ahead 9 steps, then turn left\./);
  assert.match(ins.steps[ins.steps.length - 1].text, /Room 108/);
});

t('Calvin: chair in lane -> sidestep, no long reroute', () => {
  const start = { b: 'sloan', f: 1, x: 15, y: 12 }, dest = room('sloan', 1, 'Room 104');
  const base = E.plan(start, 'W', E.goalFor(dest));
  const blocked = new Set([E.key({ b: 'sloan', f: 1, x: 12, y: 12 })]);
  const r = E.plan(start, 'W', E.goalFor(dest), { blocked });
  const ins = E.instructions(r.path, 'Room 104');
  console.log('     ', ins.steps.map(s => s.text));
  assert.ok(ins.maneuvers.some(m => m.kind === 'sidestep'));
  assert.ok(r.path.length - base.path.length <= 2);
});

t('Floors: avoid stairs uses elevator; fastest uses stairs', () => {
  const start = room('sloan', 1, 'Main Entrance').door, dest = room('sloan', 2, 'Room 205');
  const opts = E.routeOptions(start, 'N', dest, { avoidStairs: true });
  console.log('     ', opts.map(o => `${o.recommended ? '*' : ' '} ${o.label} — ${o.detail}`));
  assert.ok(opts[0].stats.elevator && !opts[0].stats.stairs);
  assert.ok(opts.some(o => o.stats.stairs));
  const ins = E.instructions(opts[0].path, 'Room 205');
  console.log('     ', ins.steps.map(s => s.text));
  assert.ok(ins.steps.some(s => s.kind === 'transition' && s.mode === 'elevator'));
});

t('Two buildings: Room 201 is ambiguous', () => {
  const r = E.resolve('take me to room two oh one');
  assert.equal(r.matches.length, 2);
  assert.deepEqual(r.matches.map(m => m.b).sort(), ['dana', 'sloan']);
  assert.equal(E.resolve('Room 201 in Dana Hall').matches.length, 1);
});

t('Cross-building route via walkway (Room 310 Dana)', () => {
  const start = room('sloan', 2, 'Room 214').door;
  const opts = E.routeOptions(start, 'N', room('dana', 3, 'Room 310'), { avoidStairs: true });
  assert.ok(opts.length >= 1);
  const ins = E.instructions(opts[0].path, 'Room 310');
  console.log('     ', ins.steps.map(s => s.text));
  assert.ok(ins.steps.some(s => s.mode === 'walkway'));
});

t('Parser', () => {
  assert.equal(E.parseCommand('Take me to room 201').intent, 'navigate');
  assert.equal(E.parseCommand('Option two').n, 2);
  assert.equal(E.parseCommand("I'm okay").intent, 'okay');
  assert.equal(E.parseCommand('Help').intent, 'help');
  assert.equal(E.parseCommand('SOS').intent, 'help');
  assert.equal(E.parseCommand('Not now').intent, 'no');
  assert.equal(E.parseCommand('Make it louder').intent, 'volume');
  assert.equal(E.parseCommand('Use feet').units, 'feet');
  assert.equal(E.parseCommand('Avoid stairs').avoid, true);
  assert.equal(E.parseCommand('Invite a caretaker').intent, 'invite');
  assert.equal(E.parseCommand("What's around me?").intent, 'around');
  assert.equal(E.parseCommand('Read this sign').intent, 'sign');
  assert.equal(E.parseCommand('I am at room 104').intent, 'relocate');
  assert.equal(E.parseCommand('Dana Hall').intent, 'building');
  assert.equal(E.parseCommand('Turn off suggestions').on, false);
  assert.equal(E.parseCommand('Turn on suggestions').on, true);
  assert.equal(E.parseCommand('Keep').intent, 'keep');
  assert.equal(E.parseCommand('Keep all').intent, 'keepall');
  assert.equal(E.parseCommand('Change').intent, 'change');
  assert.equal(E.parseCommand('Remove').intent, 'remove');
  assert.equal(E.parseCommand('Give me a different route').intent, 'reroute');
  assert.equal(E.parseCommand('Yes').intent, 'yes');
});

t('Nearest restroom by route', () => {
  const from = { b: 'sloan', f: 1, x: 20, y: 12 };
  const res = E.resolve('restroom', from);
  const best = E.nearestByRoute(from, 'W', res.matches, {});
  assert.equal(best.b, 'sloan'); assert.equal(best.f, 1);
});

t('Where am I / around / live guidance', () => {
  const c = { b: 'sloan', f: 2, x: 24, y: 12 };
  console.log('     ', E.describeLocation(c, 'N').spoken);
  console.log('     ', E.around(c, 'W').map(a => `${a.name}: ${a.where}`));
  const r = E.plan({ b: 'sloan', f: 1, x: 17, y: 4 }, 'W', E.goalFor(room('sloan', 1, 'Room 108')));
  const g = E.liveGuidance(r.path, 1, 'Room 108');
  console.log('     ', g.headline, g.arrow);
  assert.equal(g.arrow, 'left');
});

t('Emily: three distinct routes in fixed order (accessible, fastest, quiet)', () => {
  const opts = E.routeOptions(room('sloan', 2, 'Room 214').door, 'N', room('dana', 3, 'Room 310'), {});
  console.log('     ', opts.map(o => `${o.recommended ? '*' : ' '} ${o.label} — ${o.detail}`));
  assert.deepEqual(opts.map(o => o.tag), ['accessible', 'fastest', 'quiet']);
  assert.ok(!opts[0].stats.stairs && opts[0].stats.elevator);
  assert.ok(opts[2].stats.crowdCells < opts[0].stats.crowdCells);
});

t('Blocked hallway: both lanes closed, a new route avoids them', () => {
  const lanes = E.hallwayLanes({ b: 'dana', f: 1, x: 20, y: 12 });
  assert.deepEqual(lanes.map(l => l.y), [11, 12]);
  assert.equal(E.hallwayLanes({ b: 'dana', f: 1, x: 13, y: 12 }), null); // junction
  const start = room('dana', 1, 'Main Entrance').door, goal = E.goalFor(room('dana', 1, 'Elevator'));
  const blocked = new Set(lanes.map(E.key));
  const r = E.plan(start, 'N', goal, { blocked });
  assert.ok(r && !r.path.some(p => blocked.has(E.key(p))));
});

t('Caretaker contact parsing (voice)', () => {
  assert.deepEqual(E.parseContact('Marcus, 509 555 0123'), { name: 'Marcus', phone: '(509) 555-0123', ok: true });
  assert.equal(E.parseContact('my brother Marcus five oh nine five five five oh one two three').phone, '(509) 555-0123');
  assert.equal(E.parseContact('Marcus').ok, false);
  const inv = E.parseCommand('Invite Marcus at 509-555-0123');
  assert.equal(inv.intent, 'invite'); assert.equal(inv.contact.name, 'Marcus');
  assert.equal(E.parseCommand('Invite a caretaker').contact, null);
  assert.equal(E.parseCommand('Add a class').intent, 'addclass');
  assert.equal(E.parseCommand('add to my schedule').intent, 'addclass');
  assert.equal(E.parseCommand('my schedule').intent, 'nextclass');
});

t('Lost detector: wandering', () => {
  const L = new E.LostDetector(); let x = 10, dir = 1, now = 0;
  for (let i = 0; i < 30; i++) { x += dir; if (x > 15 || x < 10) { dir = -dir; x += 2 * dir; } L.recordMove({ b: 'dana', f: 2, x, y: 12 }, now += 500); }
  assert.ok(L.check(now, { navigating: false }));
});

t('Every room reachable from Sloan entrance (accessible)', () => {
  const s = room('sloan', 1, 'Main Entrance').door;
  for (const r of E.rooms) { if (r.type === 'stairs') continue; const p = E.plan(s, 'N', E.goalFor(r), { avoidStairs: true }); assert.ok(p, 'unreachable ' + r.id); }
});
console.log(`${pass} passed`);
