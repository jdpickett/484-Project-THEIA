/* =====================================================================
   THEIA APP — screens (Phase I mockup), voice I/O, guidance loop,
   safety features, simulation console and scenario runner.
   ===================================================================== */
(() => {
  const E = Engine;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const now = () => Date.now();
  const bname = b => E.BUILDINGS[b].name;
  const clock = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const WORD = ['zero', 'one', 'two', 'three'];

  // ---------------- preferences (stored on this device only) ----------------
  const DEFAULTS = {
    accepted: false, userName: 'Alex', volume: 'Medium', units: 'steps', avoidStairs: false, suggestions: true,
    vibration: true, voice: true, rate: 1, countdown: 30, idleLimit: 60, shareLocation: true,
    contact: { name: 'Mom (Linda)', phone: '(509) 555-0142' }, caretakers: [],
    favorites: ['sloan-2-B2', 'sloan-2-T3', 'dana-3-B2'],
  };
  const loadPrefs = () => { try { return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem('theia.prefs') || 'null') || {}) }; } catch (e) { return { ...DEFAULTS }; } };
  const prefs = loadPrefs();
  const savePrefs = () => { try { localStorage.setItem('theia.prefs', JSON.stringify(prefs)); } catch (e) { /* storage unavailable */ } };

  // class schedule (a caretaker can update it). Times are relative to "now" so the demo always works.
  const t0 = new Date(); t0.setSeconds(0, 0); t0.setMinutes(Math.ceil((t0.getMinutes() + 20) / 5) * 5);
  const SCHEDULE = [
    { course: 'CptS 484 — Software Requirements', roomId: 'dana-3-B2', start: t0.getTime() },
    { course: 'Office hours, Accessibility Services', roomId: 'sloan-2-IL', start: t0.getTime() + 2 * 3600e3 },
  ];
  const nextClass = () => SCHEDULE.filter(c => c.start > now() - 5 * 60e3).sort((a, b) => a.start - b.start)[0];

  // ---------------- state ----------------
  const S = {
    screen: prefs.accepted ? 'home' : 'disclaimer',
    pos: { b: 'sloan', f: 2, x: 24, y: 12 }, heading: 'W', posKnown: true, signalLost: false, locAttempts: 0, locTimer: null,
    dest: null, options: [], route: null, routeAvoidStairs: false, navigating: false, arrived: null, said: new Set(), routeToken: 0,
    pending: null, searchMsg: '', lastInstruction: '', lastSpoken: '',
    moveMode: 'auto', simMs: 700, nextMoveAt: 0, busyUntil: 0, riding: false, baro: null,
    obstacles: [], wrongTurn: false, obstacleInfo: null, obstacleUntil: 0,
    emergency: null, called: null, lost: new E.LostDetector(), lastMoveAt: now(),
    log: [], outbox: [], view: null, followView: true, sheet: false, listening: false,
    steps: 0, accel: { mag: 9.81, src: 'sim' }, compass: null, lux: null, temp: 22.4, lastDetect: '—', range: null,
    scenario: null, scenarioCountdown: null, lastSuggest: now() - 8000, suggested: new Set(), done: new Set(),
  };

  // ---------------- logging ----------------
  let logDirty = true;
  function log(cat, msg) { S.log.unshift({ t: now(), cat, msg }); if (S.log.length > 400) S.log.pop(); logDirty = true; }

  // ---------------- native app bridge (Capacitor: Android Emulator / iOS Simulator / real phone) ----------------
  // When running as a native app, voice, speech recognition and vibration use native plugins,
  // because Android's WebView has no Web Speech recognition and limited speech synthesis.
  const CAP = window.Capacitor;
  const NATIVE = CAP && typeof CAP.isNativePlatform === 'function' && CAP.isNativePlatform() ? (CAP.Plugins || {}) : null;
  if (NATIVE) document.documentElement.classList.add('native-app');

  // ---------------- output: voice, tones, vibration ----------------
  const VOL = { Low: 0.35, Medium: 0.7, High: 1 };
  function speak(text, o = {}) {
    const { interrupt = false, block = true, instruction = false } = o;
    S.lastSpoken = text; if (instruction) S.lastInstruction = text;
    log('VOICE', text);
    transcript('THEIA', text);
    const est = 400 + text.length * 62 / (prefs.rate || 1);
    if (block) S.busyUntil = (interrupt ? now() : Math.max(S.busyUntil, now())) + est;
    if (prefs.voice && NATIVE && NATIVE.TextToSpeech) {
      const T = NATIVE.TextToSpeech;
      (interrupt ? T.stop().catch(() => {}) : Promise.resolve())
        .then(() => T.speak({ text, lang: 'en-US', rate: prefs.rate, volume: VOL[prefs.volume], pitch: 1, category: 'playback' }))
        .catch(() => {});
    } else if (prefs.voice && 'speechSynthesis' in window) {
      try {
        if (interrupt) speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text); u.volume = VOL[prefs.volume]; u.rate = prefs.rate; u.lang = 'en-US';
        speechSynthesis.speak(u);
      } catch (e) { /* no TTS */ }
    } else { $('#sr').textContent = text; }
    return sleep(est);
  }
  let AC = null;
  const TONES = { turn: [[660, .09], [880, .13]], warn: [[1040, .1], [0, .05], [1040, .1], [0, .05], [1040, .16]], arrive: [[523, .1], [659, .1], [784, .22]], bump: [[170, .22]], alarm: [[880, .25], [660, .25], [880, .25], [660, .25]] };
  function tone(kind) {
    try {
      AC = AC || new (window.AudioContext || window.webkitAudioContext)();
      let t = AC.currentTime;
      for (const [f, d] of TONES[kind]) {
        if (f) { const o = AC.createOscillator(), g = AC.createGain(); o.frequency.value = f; g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.22 * VOL[prefs.volume], t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + d); o.connect(g).connect(AC.destination); o.start(t); o.stop(t + d + 0.02); }
        t += d;
      }
    } catch (e) { /* audio unavailable */ }
  }
  function vibrate(pattern, why) {
    if (!prefs.vibration) return;
    try {
      if (NATIVE && NATIVE.Haptics) {
        const on = [].concat(pattern).filter((_, i) => i % 2 === 0).reduce((a, b) => a + b, 0);
        NATIVE.Haptics.vibrate({ duration: on }).catch(() => {});
      } else if (navigator.vibrate) navigator.vibrate(pattern);
    } catch (e) { /* unsupported */ }
    const ph = $('#phone'); ph.classList.remove('buzz'); void ph.offsetWidth; ph.classList.add('buzz');
    log('HAPTIC', `Vibrate [${[].concat(pattern).join(',')}]${why ? ' — ' + why : ''}`);
  }
  function transcript(who, text) {
    const el = $('#transcript');
    el.innerHTML = `<span class="who ${who === 'THEIA' ? '' : 'u'}">${who === 'THEIA' ? '🔊 THEIA' : '🎤 ' + esc(who)}:</span> ${esc(text)}`;
  }

  // ---------------- input: Hold to talk (Web Speech API) ----------------
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null;
  // Inside a hosted artifact the browser mic is blocked; the host's dictation capability is used instead.
  let dict = null, dl = null, dictBuf = '';
  try {
    if (window.claude && typeof window.claude.use === 'function') {
      window.claude.use('dictation').then(d => {
        if (!d) return; dict = d;
        d.onFinal(({ text }) => { dictBuf += ' ' + text; });
        d.onState(({ state }) => {
          S.listening = state === 'listening'; markTalk();
          if (state === 'idle' && dictBuf.trim()) { const t = dictBuf.trim(); dictBuf = ''; handleCommand(t, 'voice'); }
        });
      }).catch(() => {});
      window.claude.use('downloads').then(d => { dl = d; }).catch(() => {});
    }
  } catch (e) { /* not hosted */ }
  async function startNativeListening() {
    const R = NATIVE.SpeechRecognition;
    try {
      const avail = await R.available();
      if (!avail || !avail.available) throw new Error('not available');
      let perm = await R.checkPermissions();
      if (perm.speechRecognition !== 'granted') perm = await R.requestPermissions();
      if (perm.speechRecognition !== 'granted') throw new Error('permission denied');
      try { NATIVE.TextToSpeech && NATIVE.TextToSpeech.stop(); } catch (e) { /* none */ }
      S.listening = true; markTalk();
      const r = await R.start({ language: 'en-US', maxResults: 1, partialResults: false, popup: false, prompt: 'Say a command' });
      S.listening = false; markTalk();
      const txt = r && r.matches && r.matches[0];
      if (txt) handleCommand(txt, 'voice');
    } catch (e) {
      S.listening = false; markTalk();
      log('VOICE', 'Native speech recognition unavailable: ' + (e && e.message || e) + ' — using typed input');
      S.sheet = true; render(true);
    }
  }
  function startListening() {
    if (NATIVE && NATIVE.SpeechRecognition) { startNativeListening(); return; }
    if (dict) {
      dictBuf = '';
      try { speechSynthesis.cancel(); } catch (e) { /* none */ }
      dict.start().catch(err => { log('VOICE', 'Dictation unavailable: ' + (err && (err.code || err.message) || err)); S.sheet = true; render(true); });
      return;
    }
    if (!SR) { S.sheet = true; render(true); setTimeout(() => $('#sheetInput') && $('#sheetInput').focus(), 50); return; }
    try {
      rec = new SR(); rec.lang = 'en-US'; rec.interimResults = false; rec.maxAlternatives = 1;
      rec.onresult = e => { const txt = e.results[0][0].transcript; handleCommand(txt, 'voice'); };
      rec.onerror = e => { log('VOICE', `Speech recognition: ${e.error}`); if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { S.sheet = true; render(true); } };
      rec.onend = () => { S.listening = false; markTalk(); };
      rec.start(); S.listening = true; markTalk();
      try { speechSynthesis.cancel(); } catch (e) { /* none */ }
    } catch (e) { S.sheet = true; render(true); }
  }
  function stopListening() { try { if (NATIVE && NATIVE.SpeechRecognition) NATIVE.SpeechRecognition.stop().catch(() => {}); else if (dict) dict.stop(); else if (rec) rec.stop(); } catch (e) { /* idle */ } }
  function markTalk() { $$('.talk').forEach(b => { b.classList.toggle('listening', S.listening); b.querySelector('span').textContent = S.listening ? 'Listening… release to send' : 'Hold to talk'; }); }

  // ---------------- command handling (voice, typed, or simulated) ----------------
  function handleCommand(text, source = 'typed') {
    if (!text || !text.trim()) return;
    log('USER', `"${text}" (${source})`);
    transcript(source.includes('simulated') ? 'User (simulated)' : 'User', text);
    S.sheet = false;
    const c = E.parseCommand(text);

    // ----- context-specific answers first -----
    if (S.emergency) {
      if (c.intent === 'okay' || c.intent === 'yes') return resolveEmergency(false);
      if (c.intent === 'help' || c.intent === 'no') return resolveEmergency(true, 'user asked for help');
    }
    if (!S.posKnown) {
      if (c.intent === 'retry') return retryLocate();
      if (c.intent === 'relocate' || (c.intent === 'navigate' && c.implicit && E.resolve(c.query).matches.length)) return relocate(c.query);
    }
    if (S.screen === 'nextclass') {
      if (c.intent === 'yes') return acceptSuggestion();
      if (c.intent === 'no') { speak('Okay. I won\'t start directions now.'); return go('home'); }
    }
    if (S.screen === 'pick' && c.intent === 'option') return pickOption(c.n - 1);
    if (S.pending && (c.intent === 'building' || (c.intent === 'navigate' && /sloan|dana/i.test(text)))) {
      const b = c.b || (/sloan/i.test(text) ? 'sloan' : 'dana');
      const m = S.pending.matches.find(r => r.b === b);
      if (m) return chooseDestination(m);
    }

    switch (c.intent) {
      case 'help': return callContact('user asked for help');
      case 'okay': return speak('Okay.');
      case 'whereami': return whereAmI();
      case 'around': return showAround();
      case 'sign': return readSign();
      case 'repeat': return speak(S.lastInstruction || S.lastSpoken || 'Nothing to repeat yet.', { interrupt: true });
      case 'stop': return stopNavigation(true);
      case 'retry': return S.posKnown ? speak('Your location is known.') : retryLocate();
      case 'relocate': return relocate(c.query);
      case 'nextclass': return showNextClass(true);
      case 'suggestions': setPref('suggestions', c.on); return speak(`Class suggestions turned ${c.on ? 'on' : 'off'}.`);
      case 'volume': { const lv = ['Low', 'Medium', 'High']; const i = Math.max(0, Math.min(2, lv.indexOf(prefs.volume) + c.delta)); setPref('volume', lv[i]); return speak(`Voice volume ${lv[i].toLowerCase()}.`); }
      case 'units': setPref('units', c.units); if (S.route) rebuildInstructions(); return speak(`Distances will be given in ${c.units}.`);
      case 'stairs': setPref('avoidStairs', c.avoid); return speak(c.avoid ? 'Okay. I will choose routes without stairs.' : 'Okay. Stairs are allowed; I will recommend the fastest route.');
      case 'invite': return go('invite', () => speak('Invite a caretaker. Enter their name and phone number. A caretaker can add emergency contacts and update your schedule. They only see your location in an emergency.'));
      case 'save': if (S.dest && !prefs.favorites.includes(S.dest.id)) { prefs.favorites.push(S.dest.id); savePrefs(); } return speak(S.dest ? `Saved ${S.dest.name}.` : 'Choose a destination first.');
      case 'option': return speak('There are no route options right now. Say "take me to" and a place.');
      case 'yes': case 'no': return speak('Okay.');
      case 'building': return requestDestination(text);
      case 'navigate': return requestDestination(c.query);
      default: return speak('Sorry, I didn\'t catch that.');
    }
  }

  // ---------------- destinations, route options ----------------
  const blockedSet = () => new Set(S.obstacles.filter(o => o.detected).map(o => E.key(o)));
  const destLabel = (r = S.dest) => r ? `${bname(r.b)}, ${r.name}` : '';

  function requestDestination(query) {
    if (!S.posKnown) { S.pendingQuery = query; return locFailure(); }
    S.searchQuery = query;
    const res = E.resolve(query, S.pos);
    if (!res.matches.length) {
      S.searchMsg = `I couldn't find "${query}".`; S.pending = null; go('whereto');
      return speak(`Sorry, I couldn't find ${query}. Try a room number, like room 205, or say restroom.`);
    }
    if (res.kind === 'category') {
      const r = E.nearestByRoute(S.pos, S.heading, res.matches, { avoidStairs: prefs.avoidStairs, blocked: blockedSet() });
      return chooseDestination(r || res.matches[0], `The nearest ${res.query} is`);
    }
    if (res.matches.length > 1) {
      S.pending = res; S.searchMsg = ''; go('whereto');
      const bs = [...new Set(res.matches.map(m => m.b))];
      return speak(bs.length > 1 ? `${res.query} is in ${bs.length} buildings: ${bs.map(bname).join(' and ')}. Which one?` : `I found ${res.matches.length} places: ${res.matches.map(m => m.name).join(', ')}. Which one?`);
    }
    chooseDestination(res.matches[0]);
  }

  function chooseDestination(room, lead = '') {
    S.pending = null; S.dest = room; S.arrived = null;
    const opts = E.routeOptions(S.pos, S.heading, room, { avoidStairs: prefs.avoidStairs }, blockedSet());
    log('ROUTE', `Destination: ${bname(room.b)} ${room.name} (floor ${room.f}); ${opts.length} route option(s)`);
    if (!opts.length) { go('whereto'); return speak(`I couldn't find a route to ${room.name} right now.`); }
    S.options = opts;
    let intro = lead ? `${lead} ${room.name}. ` : '';
    if (room.b !== S.pos.b) intro += `${room.name} is in ${bname(room.b)}, floor ${room.f}. `;
    else if (room.f !== S.pos.f) intro += `${room.name} is on floor ${room.f}. I'll take you to the ${opts[0].stats.elevator ? 'elevator' : 'stairs'} first. `;
    if (opts.length === 1) { speak(`${intro}One route found: ${opts[0].label}, ${opts[0].detail}.`); return startRoute(opts[0]); }
    go('pick');
    speak(`${intro}I found ${opts.length} routes. ` + opts.map((o, i) => `Option ${WORD[i + 1]}${o.recommended ? ', recommended' : ''}: ${o.label}, ${o.detail}.`).join(' ') + ' Say the option number.');
  }
  function pickOption(i) {
    const o = S.options[i];
    if (!o) return speak(`There is no option ${WORD[i + 1] || i + 1}.`);
    startRoute(o);
  }

  // ---------------- navigation ----------------
  function setRoute(path) {
    S.route = { path, idx: 0, ins: E.instructions(path, S.dest.name, prefs.units) };
    S.said = new Set(['s0']); S.routeToken++;
  }
  function rebuildInstructions() { if (S.route) S.route.ins = E.instructions(S.route.path, S.dest.name, prefs.units); updateNav(); }
  function startRoute(opt) {
    S.routeAvoidStairs = !opt.stats.stairs;
    setRoute(opt.path);
    S.navigating = true; S.arrived = null; S.lastMoveAt = now(); S.nextMoveAt = now() + 600;
    log('ROUTE', `Route chosen: ${opt.label} (${opt.detail}); ${opt.path.length - 1} moves`);
    go('nav');
    speak(`Starting directions to ${destLabel()}. ${S.route.ins.steps[0].text}`, { instruction: true });
  }
  function replan(reason, silent = false) {
    if (!S.dest) return false;
    const r = E.plan(S.pos, S.heading, E.goalFor(S.dest), { avoidStairs: S.routeAvoidStairs, blocked: blockedSet() });
    if (!r) { speak('The route is blocked and I could not find another way. Please wait, or say help.', { interrupt: true }); stopNavigation(false); return false; }
    setRoute(r.path);
    log('ROUTE', `Recalculated (${reason}): ${r.path.length - 1} moves`);
    if (!silent) speak(S.route.ins.steps[0].text, { instruction: true });
    updateNav();
    return true;
  }
  function stopNavigation(say) {
    if (!S.navigating && !S.route) { go('home'); return; }
    S.navigating = false; S.route = null; S.routeToken++;
    log('ROUTE', 'Navigation stopped');
    if (say) speak('Directions stopped.');
    go('home');
  }

  function autoStep(force = false) {
    const r = S.route; if (!r) return;
    const P = r.path, i = r.idx;
    if (i >= P.length - 1) return arrive();
    const cur = P[i], nxt = P[i + 1];
    if (cur.b !== nxt.b || cur.f !== nxt.f) return ride(i);
    const want = nxt.h;
    const free = c => E.isWalkable(c) && !E.roomAt(c) && !S.obstacles.some(o => E.same(o, c));
    if (S.devActive) { // simulated user keeps walking the wrong way
      const n = E.step(S.pos, S.heading);
      if (free(n)) return moveTo(n);
      S.devActive = false; return offRoute();
    }
    if (S.wrongTurn && S.heading !== want) { // injected wrong turn: misses the corner (or turns the wrong way)
      const alts = [S.heading, E.rotate(want, 'around')].filter(d => d !== want && free(E.step(S.pos, d)));
      if (alts.length) { S.wrongTurn = false; S.devActive = true; syncControls(); log('SIM', 'User misses the turn and keeps walking'); S.heading = alts[0]; return moveTo(E.step(S.pos, alts[0])); }
    }
    if (S.heading !== want) { S.heading = want; drawMap(); if (!force) return; }
    if (senseAhead()) return;
    moveTo({ b: nxt.b, f: nxt.f, x: nxt.x, y: nxt.y });
  }

  function moveTo(c) {
    S.pos = { b: c.b, f: c.f, x: c.x, y: c.y };
    S.lastMoveAt = now(); S.lost.recordMove(S.pos, now());
    if (S.navigating && S.route && S.devActive) {
      const rest = S.route.path.slice(S.route.idx);
      const far = !rest.some(p => p.b === S.pos.b && p.f === S.pos.f && Math.abs(p.x - S.pos.x) + Math.abs(p.y - S.pos.y) <= 1);
      if (far) { S.devActive = false; offRoute(); }
    } else if (S.navigating && S.route) {
      const P = S.route.path; let j = -1;
      for (let k = S.route.idx; k < Math.min(P.length, S.route.idx + 4); k++) if (E.same(P[k], S.pos)) { j = k; break; }
      if (j >= 0) { S.route.idx = j; announce(); }
      else offRoute();
    }
    senseAhead(true);
    drawMap();
  }

  function announce() {
    const r = S.route, P = r.path, i = r.idx;
    if (i >= P.length - 1) return arrive();
    if (P[i + 1].f !== P[i].f || P[i + 1].b !== P[i].b) { updateNav(); if (S.moveMode !== 'auto') ride(i); return; }
    const st = r.ins.steps.find(s => s.at === i && s.kind !== 'transition');
    if (st && !S.said.has('s' + i)) {
      S.said.add('s' + i); tone('turn');
      speak(st.text, { instruction: true }); return updateNav();
    }
    const g = E.liveGuidance(P, i, S.dest.name, prefs.units);
    const isTurn = g.next && g.next !== 'arrive';
    if (isTurn && g.cells === 2 && !S.said.has('p' + i)) { S.said.add('p' + i); speak(g.headline + '.', { block: false }); }
    if (isTurn && g.cells === 1 && !S.said.has('v' + i)) { S.said.add('v' + i); vibrate([120, 60, 120], 'before turn'); }
    if (g.next === 'arrive' && g.cells === 2 && !S.said.has('a')) { S.said.add('a'); speak(`Approaching ${S.dest.name}, about ${E.fmtDist(2, prefs.units)} ahead.`, { block: false }); }
    updateNav();
  }

  function offRoute() {
    const rest = S.route.path.slice(S.route.idx);
    const near = rest.some(p => p.b === S.pos.b && p.f === S.pos.f && Math.abs(p.x - S.pos.x) + Math.abs(p.y - S.pos.y) <= 1);
    if (!near) {
      S.lost.recordOffRoute(now());
      tone('warn'); vibrate([150, 80, 150], 'off route');
      log('ROUTE', 'User moved away from the planned route');
      speak('You have moved away from the planned route. Recalculating.', { interrupt: true });
    }
    replan(near ? 'drifted one lane' : 'wrong turn', false);
  }

  function arrive() {
    if (!S.navigating) return;
    S.navigating = false; S.arrived = destLabel(); S.routeToken++;
    tone('arrive'); vibrate([400], 'arrived');
    log('ROUTE', `Arrived at ${S.arrived}`);
    speak(`You have arrived at ${S.dest.name}${S.dest.sub ? ', ' + S.dest.sub : ''}.`, { instruction: true });
    render(true); drawMap();
  }

  async function ride(i) {
    if (S.riding) return;
    S.riding = true; const tok = S.routeToken;
    const P = S.route.path, a = P[i], b = P[i + 1];
    const mode = E.linkMode(a, b);
    const st = S.route.ins.steps.find(s => s.kind === 'transition' && s.at === i);
    updateNav();
    const pre = mode === 'elevator' ? 'You have reached the elevator. The call button is on your right. ' : mode === 'stairs' ? 'You have reached the stairs. ' : 'You are at the main entrance. ';
    await speak(pre + st.text + (mode === 'walkway' ? ' Outdoor directions use GPS and are simulated in this prototype.' : ''), { instruction: true });
    if (tok !== S.routeToken) { S.riding = false; return; }
    const dur = mode === 'walkway' ? 4500 : mode === 'elevator' ? 3500 : 2500;
    S.baro = { from: a.f, to: b.f, start: now(), dur };
    log('SENSOR', mode === 'walkway' ? 'GPS (simulated): outdoor walkway to ' + bname(b.b) : `Barometer: pressure changing, floor ${a.f} → ${b.f}`);
    await sleep(dur);
    S.baro = null;
    if (tok !== S.routeToken) { S.riding = false; return; }
    S.pos = { b: b.b, f: b.f, x: b.x, y: b.y }; S.heading = b.h; S.route.idx = i + 1; S.followView = true;
    tone('turn');
    await speak(mode === 'walkway' ? `You are now at the entrance of ${bname(b.b)}.` : `The barometer confirms you are on floor ${b.f}.`);
    S.riding = false; S.nextMoveAt = now() + 400;
    const nx = S.route.ins.steps.find(s => s.at === i + 1);
    if (nx) { S.said.add('s' + (i + 1)); speak(nx.text, { instruction: true }); }
    updateNav(); drawMap();
  }

  // ---------------- sensing: obstacles & walls ----------------
  function senseAhead(passive = false) {
    const rg = E.rangeAhead(S.pos, S.heading, S.obstacles);
    S.range = rg;
    if (rg.what === 'obstacle' && !rg.ob.detected) {
      rg.ob.detected = true;
      const conf = (0.86 + Math.random() * 0.1).toFixed(2);
      S.lastDetect = `${rg.ob.label} · ${conf} confidence`;
      log('SENSOR', `Camera object recognition: ${rg.ob.label} (${conf}); ultrasonic range ${(rg.d * E.M_PER_CELL).toFixed(1)} m`);
      tone('warn'); vibrate([300, 100, 300], 'obstacle');
      const dist = E.fmtDist(rg.d, prefs.units);
      if (S.navigating && S.route) {
        const onRoute = S.route.path.slice(S.route.idx).some(p => E.same(p, rg.ob));
        if (onRoute) replan('obstacle', true);
        const first = S.route.ins.steps[0];
        S.obstacleInfo = { dist, text: onRoute ? first.text : 'The obstacle is not on your route. Continue carefully.' };
      } else S.obstacleInfo = { dist, text: 'Stop and use your cane to find a way around it.' };
      S.obstacleUntil = now() + 4500;
      go('obstacle');
      speak(`Stop. ${rg.ob.label} ${dist} ahead. ${S.obstacleInfo.text}`, { interrupt: true, instruction: true });
      return true;
    }
    if (!passive && rg.what === 'obstacle' && rg.d === 1 && S.navigating) {
      const nx = S.route.path[S.route.idx + 1];
      if (nx && E.same(nx, rg.ob)) { replan('blocked ahead'); return true; }
    }
    return false;
  }

  function manual(action) {
    if (S.riding || S.emergency) return;
    if (['left', 'right', 'around'].includes(action)) {
      S.heading = E.rotate(S.heading, action); S.lastMoveAt = now();
      log('SIM', `User turns ${action}`); senseAhead(true); drawMap(); updateNav(); return;
    }
    const d = action === 'fwd' ? S.heading : E.rotate(S.heading, action === 'sl' ? 'left' : 'right');
    const n = E.step(S.pos, d);
    const ob = S.obstacles.find(o => E.same(o, n));
    if (!E.isWalkable(n) || ob) {
      tone('bump'); vibrate([220], ob ? 'obstacle contact' : 'wall');
      if (ob) ob.detected = true;
      log('SENSOR', `Ultrasonic: ${ob ? ob.label : 'wall'} at 0.5 m`);
      speak(ob ? `Stop. ${ob.label} directly ${action === 'fwd' ? 'ahead' : 'beside you'}.` : 'Stop. Wall ahead.', { interrupt: true, block: false });
      return;
    }
    moveTo(n);
  }

  // ---------------- localization failure ----------------
  function setSignal(lost) {
    S.signalLost = lost;
    log('SENSOR', lost ? 'BLE positioning: no beacons heard' : 'BLE positioning: beacons heard again');
    if (lost) locFailure(); else if (!S.posKnown) scheduleRetry(1500);
    syncControls();
  }
  function locFailure() {
    if (!S.posKnown && S.screen === 'locfail') return;
    S.posKnown = false; S.locAttempts = 0;
    go('locfail');
    speak('I can\'t determine your location right now. Please move to a place you can identify, like a doorway or the elevator. I\'ll try again in a few seconds. You can also tell me where you are, for example: I am at room 104.', { interrupt: true });
    scheduleRetry();
  }
  function scheduleRetry(ms = 7000) { clearTimeout(S.locTimer); S.locTimer = setTimeout(() => retryLocate(), ms); }
  function retryLocate() {
    if (S.posKnown) return;
    S.locAttempts++;
    log('SENSOR', `Positioning attempt ${S.locAttempts}`);
    if (!S.signalLost) {
      S.posKnown = true; tone('turn');
      speak(`Location found. ${E.describeLocation(S.pos, S.heading).spoken}`);
      return afterRelocate();
    }
    if (S.locAttempts < 3) { speak(`Still can't find your location. Attempt ${S.locAttempts} of 3. Move to a doorway, or tell me where you are.`); render(true); scheduleRetry(); }
    else { speak(`Navigation is temporarily unavailable. Tell me where you are, or say help to contact ${prefs.contact.name}.`); render(true); }
  }
  function relocate(query) {
    const res = E.resolve(query, S.pos);
    const m = res.matches.find(r => r.b === S.pos.b && r.f === S.pos.f) || res.matches.find(r => r.b === S.pos.b) || res.matches[0];
    if (!m) return speak(`Sorry, I don't know ${query}. Try a room number.`);
    S.pos = { ...m.door }; S.heading = m.out; S.posKnown = true; clearTimeout(S.locTimer);
    log('SENSOR', `Location confirmed by user: ${bname(m.b)} ${m.name}`);
    speak(`Thanks. I've set your location to the entrance of ${m.name}, ${bname(m.b)}, floor ${m.f}.`);
    afterRelocate();
  }
  function afterRelocate() {
    clearTimeout(S.locTimer); S.followView = true;
    if (S.navigating && S.dest) { go('nav'); replan('location restored'); }
    else if (S.pendingQuery) { const q = S.pendingQuery; S.pendingQuery = null; requestDestination(q); }
    else go('home');
    drawMap();
  }

  // ---------------- safety: assistance check, emergency contact ----------------
  function openEmergency(kind, reason) {
    if (S.emergency) return;
    const secs = S.scenarioCountdown || prefs.countdown;
    S.emergency = { kind, reason, deadline: now() + secs * 1000, secs, prev: S.screen };
    go('emergency');
    tone('alarm'); vibrate([500, 200, 500, 200, 500], 'assistance check');
    log('SAFETY', `Assistance check (${kind}): ${reason}`);
    const q = kind === 'fall' ? 'Did you fall? Are you okay?' : 'It seems you may be lost. Are you okay?';
    speak(`${q} Say "I'm okay" or "Help". If I don't hear from you, I'll call ${prefs.contact.name} in ${secs} seconds.`, { interrupt: true });
  }
  function resolveEmergency(needHelp, why) {
    const e = S.emergency; if (!e) return;
    S.emergency = null;
    if (needHelp) return callContact(`${e.reason}${why ? ' — ' + why : ''}`);
    S.lost.snooze(now(), 90000);
    log('SAFETY', 'User is okay; alert cancelled');
    speak('Okay, I\'m glad you\'re okay. Say help at any time.');
    go(S.navigating ? 'nav' : 'home');
  }
  function callContact(reason) {
    const loc = E.describeLocation(S.pos);
    const where = S.posKnown ? `${loc.building}, Floor ${loc.floor}, ${loc.near}` : 'unknown (positioning unavailable)';
    const body = `THEIA safety alert: ${prefs.userName} may need help (${reason}). ${prefs.shareLocation ? 'Location: ' + where + '.' : 'Location sharing is off.'} Sent ${clock(now())}.`;
    const to = [prefs.contact, ...prefs.caretakers.filter(c => c.accepted)];
    for (const c of to) S.outbox.unshift({ t: now(), to: `${c.name} · ${c.phone}`, body, channel: 'Phone call + text message (simulated)' });
    log('CONTACT', `Called ${to.map(c => c.name).join(', ')}: ${body}`);
    S.called = { name: prefs.contact.name, phone: prefs.contact.phone, where, reason };
    S.emergency = null; S.navigating = false; S.routeToken++;
    S.lost.snooze(now(), 120000);
    go('called'); tone('alarm');
    speak(`Calling ${prefs.contact.name}. ${prefs.shareLocation ? 'I shared your location: ' + where + '.' : ''} Stay where you are. Help is on the way.`, { interrupt: true });
    logDirty = true;
  }
  function checkLost() {
    if (S.emergency || !S.posKnown || S.riding || S.screen === 'called' || S.screen === 'disclaimer') return;
    const why = S.lost.check(now(), { navigating: S.navigating, idleMs: now() - S.lastMoveAt, idleLimit: prefs.idleLimit * 1000 });
    if (why) { S.lost.snooze(now(), 60000); openEmergency('lost', why); }
  }
  function simulateFall() {
    S.accel.spike = now();
    log('SENSOR', 'Accelerometer: free-fall (0.4 g) followed by impact (3.1 g), then no movement');
    openEmergency('fall', 'possible fall detected by the accelerometer');
  }
  function heatAlarm() {
    S.temp = 61.5; setTimeout(() => { S.temp = 22.4; }, 40000);
    log('SENSOR', 'Temperature sensor: 61.5 °C and rising quickly — possible fire');
    tone('alarm'); vibrate([600, 200, 600], 'heat hazard');
    const exit = E.rooms.find(r => r.b === S.pos.b && r.type === 'entrance');
    const canStairs = !prefs.avoidStairs || S.pos.f === 1;
    if (!canStairs) {
      const stairs = E.rooms.find(r => r.b === S.pos.b && r.f === S.pos.f && r.type === 'stairs');
      const p = E.plan(S.pos, S.heading, E.goalFor(stairs), { avoidElevator: true, blocked: blockedSet() });
      S.dest = stairs; if (p) { setRoute(p.path); S.routeAvoidStairs = true; S.navigating = true; go('nav'); }
      speak('Warning. High heat detected, possibly a fire. Do not use the elevator. I\'ll guide you to the stairwell, a safe place to wait, and I\'m alerting your emergency contact.', { interrupt: true });
      setTimeout(() => callContact('heat alarm — waiting at the stairwell for assistance'), 9000);
      return;
    }
    const p = E.plan(S.pos, S.heading, E.goalFor(exit), { avoidElevator: true, blocked: blockedSet() });
    if (!p) return speak('Warning. High heat detected. Please leave the building.');
    S.dest = exit; S.routeAvoidStairs = false; setRoute(p.path); S.navigating = true; S.arrived = null; S.nextMoveAt = now() + 3000;
    go('nav');
    speak(`Warning. High heat detected, possibly a fire. Do not use the elevator. I'll guide you to the nearest exit. ${S.route.ins.steps[0].text}`, { interrupt: true, instruction: true });
  }

  // ---------------- explore & info ----------------
  function whereAmI() {
    if (!S.posKnown) return locFailure();
    const d = E.describeLocation(S.pos, S.heading);
    speak(d.spoken, { interrupt: true });
    if (S.screen === 'home') render(true);
  }
  function showAround() {
    if (!S.posKnown) return locFailure();
    go('around');
    const items = E.around(S.pos, S.heading, prefs.units, 4);
    speak(items.slice(0, 3).map(i => `${i.name}, ${i.where.toLowerCase()}`).join('. ') + '.', { interrupt: true });
  }
  function readSign() {
    const s = E.readSign(S.pos);
    log('SENSOR', `Camera text recognition: ${s ? '"' + s.text + '" (' + s.confidence + ')' : 'no sign in view'}`);
    speak(s ? `The sign says: ${s.text}${s.braille}` : 'I don\'t see a sign. Hold the phone up and slowly pan toward the wall.', { interrupt: true });
  }
  function showNextClass(spoken) {
    const c = nextClass(); if (!c) return speak('You have no more classes today.');
    const r = E.roomById(c.roomId);
    S.suggested.add(c.start); go('nextclass');
    if (spoken) speak(`Your next class, ${c.course}, is in ${r.name}, ${bname(r.b)}, at ${clock(c.start)}. Do you want to go there?`);
  }
  function acceptSuggestion() {
    const c = nextClass(); const r = E.roomById(c.roomId);
    chooseDestination(r);
  }
  function setPref(k, v, who = 'User') { prefs[k] = v; savePrefs(); log('SETTINGS', `${k} = ${JSON.stringify(v)} (changed by ${who})`); if (S.screen === 'settings') render(true); }

  // ---------------- screens ----------------
  const ICON_MIC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
  const talkBtn = () => `<button class="btn talk" data-talk aria-label="Hold to talk">${ICON_MIC}<span>${S.listening ? 'Listening… release to send' : 'Hold to talk'}</span></button>`;
  const bar = (back = true, right = 'THEIA') => `<div class="bar">${back ? '<button class="pill" data-act="back">Back</button>' : '<span class="brand">THEIA</span>'}<span class="brand">${right === 'THEIA' && !back ? '' : right}</span></div>`;
  function arrowSVG(k) {
    const s = 'stroke="#0b0b0b" stroke-width="12" fill="none" stroke-linecap="butt" stroke-linejoin="miter"';
    const P = {
      left: `<path d="M74 110 V46 H30" ${s}/><path d="M50 24 L28 46 L50 68" ${s}/>`,
      right: `<path d="M46 110 V46 H90" ${s}/><path d="M70 24 L92 46 L70 68" ${s}/>`,
      straight: `<path d="M60 110 V20" ${s}/><path d="M36 44 L60 20 L84 44" ${s}/>`,
      around: `<path d="M82 110 V52 a22 22 0 0 0 -44 0 V86" ${s}/><path d="M20 66 L38 88 L56 66" ${s}/>`,
      'side-left': `<path d="M82 110 V72 H38 V22" ${s}/><path d="M18 42 L38 22 L58 42" ${s}/>`,
      'side-right': `<path d="M38 110 V72 H82 V22" ${s}/><path d="M62 42 L82 22 L102 42" ${s}/>`,
      elevator: `<rect x="24" y="14" width="72" height="92" ${s}/><path d="M44 52 L60 34 L76 52 Z M44 68 L60 86 L76 68 Z" fill="#0b0b0b"/>`,
      stairs: `<path d="M12 102 H38 V80 H60 V58 H82 V36 H108" ${s}/>`,
      walkway: `<rect x="16" y="14" width="48" height="92" ${s}/><path d="M56 60 H108" ${s}/><path d="M88 40 L108 60 L88 80" ${s}/>`,
      arrive: `<circle cx="60" cy="60" r="46" ${s}/><path d="M36 62 L54 80 L86 44" ${s}/>`,
    };
    return `<svg viewBox="0 0 120 120" aria-hidden="true">${P[k] || P.straight}</svg>`;
  }

  const SCREENS = {
    disclaimer: () => `
      <div class="bar"><span class="brand">THEIA</span></div>
      <div class="scroll">
        <div class="h1">Welcome to THEIA</div>
        <div class="small">Indoor navigation for people who are blind or have low vision.</div>
        <div class="card" style="font-size:13px;line-height:1.45">
          <b>Privacy and health information notice</b><br>
          THEIA is a student prototype. It is <b>not a medical device</b> and is not a replacement for your cane, guide dog or emergency services.
          Your location, schedule and settings stay <b>on this phone</b>. THEIA shares your location only with the emergency contacts you choose, and only during an emergency.
          The final product is designed to follow HIPAA privacy and security rules for any health-related data (for example, fall alerts). This prototype does not send real calls or texts.
        </div>
        <label class="card" style="display:flex;gap:10px;align-items:flex-start;font-size:14px"><input type="checkbox" id="shareLoc" ${prefs.shareLocation ? 'checked' : ''} style="width:22px;height:22px"> Share my location with my emergency contact during an emergency</label>
        <button class="btn black" data-act="accept">I understand — continue</button>
      </div>`,

    home: () => {
      const d = S.posKnown ? E.describeLocation(S.pos) : null;
      const c = nextClass(); const r = c && E.roomById(c.roomId);
      return `${bar(false)}
      <div class="scroll">
        ${S.navigating ? `<button class="btn black" data-act="resume">Resume directions to ${esc(S.dest.name)}</button>` : ''}
        <div class="card" aria-live="polite">
          <div class="small">You are in</div>
          ${d ? `<div class="big">${esc(d.building)}, Floor ${d.floor}</div><div style="font-size:14px">${esc(d.near)}</div>` : '<div class="big">Location unknown</div><div style="font-size:14px">Positioning unavailable</div>'}
          <hr>
          <div class="small">Next class</div>
          ${c ? `<div class="big">${esc(r.name)}, ${esc(bname(r.b))}</div><div style="font-size:14px">${clock(c.start)}</div>` : '<div class="big">No more classes today</div>'}
        </div>
        <div class="tiles">
          <button class="tile" data-act="goto">Go to a place</button>
          <button class="tile" data-act="whereami">Where am I?</button>
          <button class="tile" data-act="around">What's around me?</button>
          <button class="tile" data-act="settings">Settings</button>
        </div>
        <button class="btn sos" data-act="sos">SOS</button>
      </div>${talkBtn()}`;
    },

    whereto: () => {
      const p = S.pending;
      let body = '';
      if (p) {
        const bs = [...new Set(p.matches.map(m => m.b))];
        body = `<div style="font-weight:800;font-size:16px">${esc(p.query)} is in ${bs.length > 1 ? bs.length + ' buildings' : p.matches.length + ' places'}. Which one?</div>` +
          p.matches.map(m => `<button class="btn" data-dest="${m.id}">${bs.length > 1 ? esc(bname(m.b)) : esc(m.name + (m.sub ? ' — ' + m.sub : ''))}</button>`).join('');
      } else {
        body = (S.searchMsg ? `<div style="font-weight:800">${esc(S.searchMsg)}</div>` : '') +
          `<div class="small" style="margin-top:4px">Saved places</div>` +
          prefs.favorites.map(id => E.roomById(id)).filter(Boolean).map(r => `<button class="btn" data-dest="${r.id}" style="text-align:left">${esc(r.name)}<span class="small" style="font-weight:400"> · ${esc(bname(r.b))}, floor ${r.f}</span></button>`).join('') +
          `<div class="small" style="margin-top:4px">Nearby</div><div class="chips">${['Restroom', 'Elevator', 'Exit'].map(q => `<button class="chip" data-q="${q}">${q}</button>`).join('')}</div>`;
      }
      return `${bar()}
      <div class="scroll">
        <div class="h1">Where to?</div>
        <div class="small">Type or say a place</div>
        <form id="searchForm" style="display:flex;gap:6px"><input class="field" id="searchInput" placeholder="Room 201" value="${esc(S.searchQuery || '')}" autocomplete="off" aria-label="Destination"><button class="pill" style="padding:0 12px">Go</button></form>
        ${body}
      </div>${talkBtn()}`;
    },

    pick: () => `${bar()}
      <div class="scroll">
        <div class="h1">Pick a route</div>
        <div class="small">To ${esc(destLabel())}</div>
        ${S.options.map((o, i) => `<button class="opt ${o.recommended ? 'rec' : ''}" data-opt="${i}">${o.recommended ? '<div class="tag">RECOMMENDED</div>' : ''}<div class="t">${i + 1}. ${esc(o.label)}</div><div class="d">${esc(o.detail)}</div></button>`).join('')}
      </div>${talkBtn()}`,

    nav: () => `${bar()}
      <div class="nav-wrap" id="navWrap"></div>
      <button class="btn" data-act="repeat" style="padding:9px">Repeat</button>${talkBtn()}`,

    obstacle: () => `${bar()}
      <div class="nav-wrap">
        <div class="stop">STOP</div>
        <div style="font-size:24px;font-weight:800;line-height:1.15">Obstacle<br>${esc(S.obstacleInfo?.dist || '')} ahead</div>
        <div style="font-size:16px;max-width:300px">${esc(S.obstacleInfo?.text || '')}</div>
      </div>${talkBtn()}`,

    emergency: () => {
      const e = S.emergency || { secs: 0, kind: 'fall', deadline: now() };
      const left = Math.max(0, Math.ceil((e.deadline - now()) / 1000));
      return `<div class="bar"><span class="brand">THEIA</span><span class="brand">EMERGENCY</span></div>
      <div class="scroll">
        <div class="h1" style="font-size:32px">${e.kind === 'fall' ? 'Did you fall?' : 'Are you lost?'}</div>
        <div style="font-size:16px">Are you okay?</div>
        <div class="card countdown" style="font-size:15px">Calling your emergency contact in <b id="cd">${left} seconds</b></div>
        <div style="flex:1"></div>
        <button class="btn" data-act="okay">I'm OK</button>
        <button class="btn black" data-act="gethelp">Get help now</button>
        <div class="small" style="text-align:center">Listening for "I'm okay" or "Help"</div>
      </div>${talkBtn()}`;
    },

    called: () => `<div class="bar"><span class="brand">THEIA</span><span class="brand">EMERGENCY</span></div>
      <div class="scroll">
        <div class="h1">Help is on the way</div>
        <div class="card" style="font-size:15px">Calling <b>${esc(S.called?.name)}</b><br>${esc(S.called?.phone)}</div>
        <div class="card" style="font-size:14px"><div class="small">Location shared</div><b>${esc(prefs.shareLocation ? S.called?.where : 'Location sharing is off')}</b></div>
        <div style="font-size:15px">Stay where you are. Keep THEIA open so your contact can find you.</div>
        <div style="flex:1"></div>
        <button class="btn" data-act="home">I'm safe — back to home</button>
      </div>${talkBtn()}`,

    around: () => {
      const items = S.posKnown ? E.around(S.pos, S.heading, prefs.units, 5) : [];
      return `${bar()}
      <div class="scroll">
        <div class="h1">Around you</div>
        <div class="list">${items.map(i => `<div class="row"><b>${esc(i.name)}</b><span style="font-size:13px">${esc(i.where)}</span></div>`).join('') || '<div class="small">Location unknown.</div>'}</div>
        <div style="flex:1"></div>
        <button class="btn" data-act="sign">Read a sign</button>
      </div>${talkBtn()}`;
    },

    nextclass: () => {
      const c = nextClass(); const r = c && E.roomById(c.roomId);
      return `${bar()}
      <div class="scroll">
        <div class="h1">Next class</div>
        ${c ? `<div class="card"><div style="font-size:14px">${clock(c.start)}</div><div class="big" style="font-size:24px">${esc(r.name)}</div><div style="font-size:14px">${esc(bname(r.b))} · ${esc(c.course)}</div></div>
        <div style="font-weight:800;font-size:16px">Go there now?</div>
        <button class="btn black" data-act="sugYes">Yes</button><button class="btn" data-act="sugNo">Not now</button>` : '<div>No more classes today.</div>'}
      </div>${talkBtn()}`;
    },

    settings: () => `${bar()}
      <div class="scroll">
        <div class="h1">Settings</div>
        <div>
          <button class="setrow" data-set="volume"><span>Voice volume</span><b>${prefs.volume}</b></button>
          <button class="setrow" data-set="units"><span>Distance in</span><b>${prefs.units === 'feet' ? 'Feet' : 'Steps'}</b></button>
          <button class="setrow" data-set="avoidStairs"><span>Routes</span><b>${prefs.avoidStairs ? 'Avoid stairs' : 'Fastest'}</b></button>
          <button class="setrow" data-set="suggestions"><span>Suggestions</span><b>${prefs.suggestions ? 'On' : 'Off'}</b></button>
          <button class="setrow" data-set="vibration"><span>Vibration</span><b>${prefs.vibration ? 'On' : 'Off'}</b></button>
          <button class="setrow" data-set="voice"><span>Spoken directions</span><b>${prefs.voice ? 'On' : 'Off'}</b></button>
          <button class="setrow" data-set="countdown"><span>Help countdown</span><b>${prefs.countdown} s</b></button>
          <div class="setrow"><span>Emergency contact</span><b>${esc(prefs.contact.name)}</b></div>
        </div>
        <button class="btn" data-act="invite">Invite a caretaker</button>
        ${prefs.caretakers.length ? `<div class="small">Caretakers: ${prefs.caretakers.map(c => esc(c.name) + (c.accepted ? ' (active)' : ' (invited)')).join(', ')}</div>` : ''}
        <div class="note">A caretaker can add emergency contacts and update your schedule. They only see your location in an emergency.</div>
        <button class="btn" data-act="disclaimer" style="font-size:13px;padding:8px">Privacy &amp; disclaimer</button>
      </div>${talkBtn()}`,

    invite: () => `${bar()}
      <div class="scroll">
        <div class="h1">Invite a caretaker</div>
        <form id="inviteForm" style="display:flex;flex-direction:column;gap:8px">
          <input class="field" id="cgName" placeholder="Name" value="Jordan (roommate)" aria-label="Caretaker name">
          <input class="field" id="cgPhone" placeholder="Phone" value="(509) 555-0177" aria-label="Caretaker phone">
          <button class="btn black">Send invite</button>
        </form>
        <div class="note">A caretaker can add emergency contacts and update your schedule. They only see your location in an emergency.</div>
      </div>${talkBtn()}`,

    locfail: () => `${bar()}
      <div class="scroll">
        <div class="h1">Can't find your location</div>
        <div style="font-size:15px">Move to a place you can identify, like a doorway or the elevator. ${S.locAttempts ? `Attempt ${S.locAttempts} of 3.` : 'Trying again shortly.'}</div>
        ${S.locAttempts >= 3 ? '<div class="card"><b>Navigation is temporarily unavailable.</b></div>' : ''}
        <button class="btn black" data-act="retry">Try again</button>
        <form id="relocForm" style="display:flex;gap:6px"><input class="field" id="relocInput" placeholder="I am at… (e.g. Room 104)" aria-label="Tell THEIA where you are"><button class="pill" style="padding:0 12px">Set</button></form>
        <button class="btn" data-act="sos">Contact ${esc(prefs.contact.name)}</button>
      </div>${talkBtn()}`,
  };

  let renderedScreen = null;
  function render(force = false) {
    if (!force && renderedScreen === S.screen) return;
    renderedScreen = S.screen;
    const el = $('#screen');
    el.innerHTML = (SCREENS[S.screen] || SCREENS.home)() + (S.sheet ? `
      <form class="sheet" id="sheetForm"><b>Voice input isn't available in this browser</b><span class="small">Type what you would say:</span>
      <input class="field" id="sheetInput" placeholder='"Take me to room 201"'><div style="display:flex;gap:8px"><button class="btn black">Send</button><button type="button" class="btn" data-act="sheetClose">Cancel</button></div></form>` : '');
    if (S.screen === 'nav') updateNav();
    syncControls();
  }
  function go(screen, after) { S.screen = screen; render(true); if (after) after(); }

  function updateNav() {
    const w = $('#navWrap'); if (!w) return;
    if (!S.route && !S.arrived) { w.innerHTML = '<div class="nav-head">No active route</div>'; return; }
    if (S.arrived || !S.navigating) {
      w.innerHTML = `${arrowSVG('arrive')}<div class="nav-head">You have arrived</div><div class="nav-sub">${esc(S.arrived || destLabel())}</div><button class="btn black" data-act="home" style="max-width:240px">Done</button>`;
      return;
    }
    const g = E.liveGuidance(S.route.path, S.route.idx, S.dest.name, prefs.units);
    const remaining = S.route.path.slice(S.route.idx).filter((p, k, a) => k > 0 && a[k - 1].f === p.f && a[k - 1].b === p.b).length;
    const lm = g.landmark ? `${g.landmark.name} on your ${g.landmark.side}` : '';
    w.innerHTML = `<div class="small">To ${esc(destLabel())}</div>${arrowSVG(g.arrow)}
      <div class="nav-head">${esc(S.riding ? (S.baro ? 'Riding… floor ' + baroFloor().toFixed(0) : g.headline) : g.headline)}</div>
      <div class="nav-sub">${esc(lm)}</div>
      <div class="nav-meta">${esc(bname(S.pos.b))}, floor ${S.pos.f} · ${E.fmtDist(remaining, prefs.units)} to go</div>`;
  }

  // ---------------- phone event wiring ----------------
  const ACTIONS = {
    back: () => {
      const parent = { whereto: 'home', pick: 'whereto', around: 'home', nextclass: 'home', settings: 'home', invite: 'settings', locfail: 'home', obstacle: 'nav' };
      if (S.screen === 'nav') return stopNavigation(true);
      if (S.screen === 'whereto') { S.pending = null; S.searchMsg = ''; }
      go(parent[S.screen] || 'home');
    },
    accept: () => { S.lastSuggest = now() - 8000; prefs.accepted = true; prefs.shareLocation = $('#shareLoc').checked; savePrefs(); log('SETTINGS', 'Disclaimer accepted'); go('home'); speak('Welcome to THEIA. Hold the button at the bottom of the screen to talk, or tap a button.'); },
    goto: () => { S.pending = null; S.searchMsg = ''; S.searchQuery = ''; go('whereto', () => speak('Where to? Say or type a place.')); },
    whereami: whereAmI, around: showAround, sign: readSign,
    settings: () => go('settings'), invite: () => go('invite'),
    sos: () => callContact('SOS button pressed'),
    resume: () => go('nav'), repeat: () => speak(S.lastInstruction || S.lastSpoken, { interrupt: true }),
    okay: () => resolveEmergency(false), gethelp: () => resolveEmergency(true, 'user pressed Get help now'),
    home: () => { S.called = null; S.arrived = null; S.route = null; go('home'); },
    sugYes: acceptSuggestion, sugNo: () => { go('home'); speak('Okay, not now.'); },
    retry: retryLocate, disclaimer: () => go('disclaimer'), sheetClose: () => { S.sheet = false; render(true); },
  };
  const SETTERS = {
    volume: () => { const lv = ['Low', 'Medium', 'High']; setPref('volume', lv[(lv.indexOf(prefs.volume) + 1) % 3]); speak(`Voice volume ${prefs.volume.toLowerCase()}.`); },
    units: () => { setPref('units', prefs.units === 'feet' ? 'steps' : 'feet'); if (S.route) rebuildInstructions(); },
    avoidStairs: () => setPref('avoidStairs', !prefs.avoidStairs),
    suggestions: () => setPref('suggestions', !prefs.suggestions),
    vibration: () => setPref('vibration', !prefs.vibration),
    voice: () => setPref('voice', !prefs.voice),
    countdown: () => { const v = [10, 20, 30, 60]; setPref('countdown', v[(v.indexOf(prefs.countdown) + 1) % v.length]); },
  };
  function wirePhone() {
    const scr = $('#screen');
    scr.addEventListener('click', e => {
      const t = e.target.closest('[data-act],[data-dest],[data-opt],[data-set],[data-q]'); if (!t) return;
      if (t.dataset.act && ACTIONS[t.dataset.act]) return ACTIONS[t.dataset.act]();
      if (t.dataset.dest) return chooseDestination(E.roomById(t.dataset.dest));
      if (t.dataset.opt) return pickOption(+t.dataset.opt);
      if (t.dataset.set) return SETTERS[t.dataset.set]();
      if (t.dataset.q) return requestDestination(t.dataset.q);
    });
    scr.addEventListener('submit', e => {
      e.preventDefault();
      if (e.target.id === 'searchForm') { const v = $('#searchInput').value.trim(); if (v) { log('USER', `Typed destination "${v}"`); requestDestination(v); } }
      if (e.target.id === 'sheetForm') handleCommand($('#sheetInput').value, 'typed');
      if (e.target.id === 'relocForm') relocate($('#relocInput').value);
      if (e.target.id === 'inviteForm') {
        const c = { name: $('#cgName').value || 'Caretaker', phone: $('#cgPhone').value || '', accepted: false };
        prefs.caretakers.push(c); savePrefs(); log('SETTINGS', `Caretaker invite sent to ${c.name} (simulated text message)`);
        setTimeout(() => { c.accepted = true; savePrefs(); log('SETTINGS', `${c.name} accepted the caretaker invite`); }, 4000);
        go('settings'); speak(`Invite sent to ${c.name}.`);
      }
    });
    // hold to talk
    scr.addEventListener('pointerdown', e => { if (e.target.closest('[data-talk]')) { e.preventDefault(); startListening(); } });
    const up = e => { if (S.listening) stopListening(); };
    scr.addEventListener('pointerup', up); scr.addEventListener('pointerleave', up); scr.addEventListener('pointercancel', up);
    scr.addEventListener('keydown', e => { if (e.target.closest('[data-talk]') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); S.listening ? stopListening() : startListening(); } });
  }

  // ---------------- map ----------------
  const ROOM_FILL = { classroom: '#e9eefb', 'lecture hall': '#dde6fb', lab: '#e3f3e7', office: '#f4ebdd', restroom: '#dff0f4', elevator: '#ece0f6', stairs: '#f6e0e0', entrance: '#e0efd4', study: '#f4efd6' };
  const viewKey = () => S.followView || !S.view ? `${S.pos.b}|${S.pos.f}` : S.view;
  function drawMap() {
    const cv = $('#map'); if (!cv) return;
    const wrap = cv.parentElement; const cssW = Math.max(300, Math.min(760, wrap.clientWidth - 32));
    const cell = cssW / E.W, cssH = cell * E.H, dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(cssW * dpr)) { cv.width = Math.round(cssW * dpr); cv.height = Math.round(cssH * dpr); cv.style.height = cssH + 'px'; }
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const [b, fs] = viewKey().split('|'); const f = +fs;
    g.fillStyle = '#cfcdc5'; g.fillRect(0, 0, cssW, cssH);
    // corridors
    for (let y = 0; y < E.H; y++) for (let x = 0; x < E.W; x++) {
      const c = { b, f, x, y };
      if (E.isWalkable(c) && !E.roomAt(c)) { g.fillStyle = E.crowd(c) ? '#fff0cc' : '#ffffff'; g.fillRect(x * cell, y * cell, cell + 0.5, cell + 0.5); }
    }
    // rooms
    g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const r of E.rooms) {
      if (r.b !== b || r.f !== f) continue;
      const R = r.rect;
      g.fillStyle = ROOM_FILL[r.type] || '#eee'; g.fillRect(R.x * cell + 1, R.y * cell + 1, R.w * cell - 2, R.h * cell - 2);
      g.strokeStyle = '#222'; g.lineWidth = 1.5; g.strokeRect(R.x * cell + 1, R.y * cell + 1, R.w * cell - 2, R.h * cell - 2);
      // door
      g.fillStyle = '#ffffff'; g.fillRect(r.door.x * cell + cell * 0.12, r.door.y * cell + cell * 0.12, cell * 0.76, cell * 0.76);
      g.fillStyle = '#222'; g.font = `700 ${Math.max(9, cell * 0.62)}px system-ui`;
      const label = r.number || ({ restroom: 'WC', elevator: 'ELEV', stairs: 'STAIRS', entrance: 'ENTRANCE' }[r.type] || r.name);
      const cx = (R.x + R.w / 2) * cell, cy = (R.y + R.h / 2) * cell;
      g.fillText(label, cx, cy - (r.sub ? cell * 0.35 : 0));
      if (r.sub && R.w >= 6) { g.font = `${Math.max(8, cell * 0.42)}px system-ui`; g.fillStyle = '#555'; g.fillText(r.sub, cx, cy + cell * 0.45); }
    }
    // landmarks
    for (const l of E.landmarks) if (l.b === b && l.f === f) {
      g.fillStyle = '#6b3fd1'; g.beginPath(); g.arc((l.x + 0.5) * cell, (l.y + 0.5) * cell, cell * 0.22, 0, 7); g.fill();
    }
    // beacons
    for (const bc of E.beacons) if (bc.b === b && bc.f === f) { g.fillStyle = S.signalLost ? '#bbb' : '#3d7bfd'; g.beginPath(); g.arc((bc.x + 0.5) * cell, (bc.y + 0.5) * cell, cell * 0.13, 0, 7); g.fill(); }
    // route
    if (S.route && S.navigating) {
      g.strokeStyle = '#0a5cff'; g.lineWidth = Math.max(3, cell * 0.28); g.lineJoin = 'round'; g.lineCap = 'round';
      const P = S.route.path; let open = false;
      g.beginPath();
      for (let k = S.route.idx; k < P.length; k++) {
        const p = P[k];
        if (p.b !== b || p.f !== f) { open = false; continue; }
        const X = (p.x + 0.5) * cell, Y = (p.y + 0.5) * cell;
        if (!open) { g.moveTo(X, Y); open = true; } else g.lineTo(X, Y);
      }
      g.stroke();
      const last = P[P.length - 1];
      if (last.b === b && last.f === f) { g.fillStyle = '#0a5cff'; g.fillRect((last.x + 0.15) * cell, (last.y + 0.15) * cell, cell * 0.7, cell * 0.7); }
    }
    // sensor cone
    if (S.pos.b === b && S.pos.f === f) {
      let p = S.pos; g.fillStyle = 'rgba(255,216,77,.45)';
      for (let d = 1; d <= E.SENSOR_RANGE; d++) { p = E.step(p, S.heading); if (!E.isWalkable(p)) break; g.fillRect(p.x * cell, p.y * cell, cell, cell); }
    }
    // obstacles
    for (const o of S.obstacles) if (o.b === b && o.f === f) {
      const X = o.x * cell, Y = o.y * cell;
      if (o.detected) { g.fillStyle = '#d92d20'; g.fillRect(X + cell * .12, Y + cell * .12, cell * .76, cell * .76); g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.moveTo(X + cell * .3, Y + cell * .3); g.lineTo(X + cell * .7, Y + cell * .7); g.moveTo(X + cell * .7, Y + cell * .3); g.lineTo(X + cell * .3, Y + cell * .7); g.stroke(); }
      else { g.setLineDash([3, 2]); g.strokeStyle = '#b25e09'; g.lineWidth = 2; g.strokeRect(X + cell * .12, Y + cell * .12, cell * .76, cell * .76); g.setLineDash([]); }
    }
    // user
    if (S.pos.b === b && S.pos.f === f) {
      const X = (S.pos.x + 0.5) * cell, Y = (S.pos.y + 0.5) * cell, rr = cell * 0.48;
      g.fillStyle = S.posKnown ? '#111' : '#999'; g.beginPath(); g.arc(X, Y, rr, 0, 7); g.fill();
      if (S.posKnown) {
        const [dx, dy] = E.DIRS[S.heading];
        g.fillStyle = '#fff'; g.beginPath();
        g.moveTo(X + dx * rr * 0.75, Y + dy * rr * 0.75);
        g.lineTo(X - dy * rr * 0.5 - dx * rr * 0.35, Y + dx * rr * 0.5 - dy * rr * 0.35);
        g.lineTo(X + dy * rr * 0.5 - dx * rr * 0.35, Y - dx * rr * 0.5 - dy * rr * 0.35);
        g.fill();
      } else { g.fillStyle = '#fff'; g.font = `800 ${cell * 0.7}px system-ui`; g.fillText('?', X, Y + 1); }
    }
    renderMapBar();
  }
  function renderMapBar() {
    const vk = viewKey();
    const segs = [];
    for (const [bid, B] of Object.entries(E.BUILDINGS)) for (const f of B.floors) segs.push(`<button class="seg ${vk === bid + '|' + f ? 'on' : ''}" data-view="${bid}|${f}">${B.name.split(' ')[0]} ${f}</button>`);
    const html = segs.join('') + `<button class="seg ${S.followView ? 'on' : ''}" data-view="follow">Follow user</button><span class="hint">${S.baro ? 'In transit…' : 'Click a hallway to place a chair'}</span>`;
    const mb = $('#mapbar'); if (mb.innerHTML !== html) mb.innerHTML = html;
  }

  // ---------------- sensors panel ----------------
  function baroFloor() {
    if (S.baro) { const k = Math.min(1, (now() - S.baro.start) / S.baro.dur); return S.baro.from + (S.baro.to - S.baro.from) * k; }
    return S.pos.f;
  }
  function renderSensors() {
    const pressure = E.pressureFor(baroFloor()) + (Math.random() - 0.5) * 0.02;
    const floorEst = Math.round((1013.25 - pressure) / 0.42) + 1;
    const bea = S.signalLost ? null : E.beaconReadings(S.pos);
    const rg = S.range || E.rangeAhead(S.pos, S.heading, S.obstacles);
    const accSim = S.accel.src !== 'device';
    const mag = accSim ? (S.accel.spike && now() - S.accel.spike < 1500 ? 30.4 : 9.81 + (S.navigating && !S.riding ? Math.sin(now() / 140) * 1.6 : (Math.random() - 0.5) * 0.1)) : S.accel.mag;
    const rows = [
      ['Bluetooth beacons (BLE)', 'sim', bea ? bea.map(x => `${x.id}: ${x.rssi} dBm`).join(' · ') + ` → ${S.posKnown ? `${bname(S.pos.b)} F${S.pos.f} (${S.pos.x},${S.pos.y}) ±1.5 m` : 'acquiring…'}` : '<b style="color:#d92d20">No beacons heard</b>', 'Indoor position (trilateration). If none are heard → "Can\'t find your location" flow.'],
      ['Barometer', 'sim', `${pressure.toFixed(2)} hPa → floor ${floorEst}`, 'Confirms the floor after elevator or stairs (Mable).'],
      ['Accelerometer', accSim ? 'sim' : 'dev', `${mag.toFixed(1)} m/s² · ${S.steps} steps counted`, 'Step counting (distance walked) and fall detection: free-fall then impact.'],
      ['Gyroscope / compass', S.compass != null ? 'dev' : 'sim', `Facing ${E.DIR_NAME[S.heading]}${S.compass != null ? ` (device ${S.compass}°)` : ''}`, 'Which way the user faces; turn detection.'],
      ['Camera — object recognition', 'sim', esc(S.lastDetect), 'Names obstacles (chair, cart, wet-floor sign) for the STOP screen.'],
      ['Camera — text recognition (OCR)', 'sim', 'Ready ("Read a sign")', 'Reads room plates and posted signs aloud.'],
      ['Ultrasonic / LiDAR (wearable)', 'sim', rg.what === 'clear' ? 'Clear for 6 m' : `${rg.what} at ${(rg.d * E.M_PER_CELL).toFixed(1)} m`, 'Distance to obstacles and walls ahead; works in the dark.'],
      ['Microphone', (SR || dict || NATIVE) ? 'dev' : 'sim', (SR || dict || NATIVE) ? (S.listening ? 'Listening…' : 'Ready (Hold to talk)') : 'Speech recognition not supported in this browser — typed fallback', 'Voice commands; hands-free "I\'m okay" / "Help".'],
      ['Ambient light', S.lux != null ? 'dev' : 'sim', `${S.lux != null ? S.lux : 310} lux`, 'Low light lowers camera confidence, so THEIA relies on ultrasonic.'],
      ['Temperature (wearable)', 'sim', `${S.temp.toFixed(1)} °C${S.temp > 45 ? ' ⚠' : ''}`, 'Heat/smoke hazard → route to exit without elevators.'],
      ['Vibration motor (output)', NATIVE || navigator.vibrate ? 'dev' : 'sim', NATIVE || navigator.vibrate ? 'Available' : 'Not supported here (iOS) — screen shake shown', 'Buzz before each turn, stronger patterns for warnings.'],
      ['GPS', 'sim', S.baro && S.route ? 'Outdoor segment…' : 'Indoors (not used)', 'Only for the outdoor walkway between buildings.'],
    ];
    $('#sensorRows').innerHTML = rows.map(r => `<tr><td><b>${r[0]}</b></td><td><span class="src ${r[1]}">${r[1] === 'dev' ? 'DEVICE' : 'SIMULATED'}</span></td><td>${r[2]}</td><td>${r[3]}</td></tr>`).join('');
  }
  function renderLog() {
    if (!logDirty) return; logDirty = false;
    $('#log').innerHTML = S.log.slice(0, 200).map(l => `<div><span style="color:#999">${new Date(l.t).toLocaleTimeString()}</span> <span class="cat ${l.cat}">${l.cat}</span> ${esc(l.msg)}</div>`).join('');
    $('#outbox').innerHTML = S.outbox.length ? S.outbox.map(m => `<div class="msg"><b>To ${esc(m.to)}</b> · ${esc(m.channel)} · ${clock(m.t)}<br>${esc(m.body)}</div>`).join('') : '<div class="small">No emergency messages sent.</div>';
  }

  // ---------------- device sensors ----------------
  async function enableDeviceSensors() {
    try {
      if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
        const r = await DeviceMotionEvent.requestPermission(); if (r !== 'granted') throw new Error('denied');
      }
      window.addEventListener('devicemotion', onMotion);
      window.addEventListener('deviceorientation', e => { const h = e.webkitCompassHeading ?? (e.alpha != null ? 360 - e.alpha : null); if (h != null) S.compass = Math.round(h) % 360; });
      if ('AmbientLightSensor' in window) { try { const ls = new window.AmbientLightSensor(); ls.addEventListener('reading', () => { S.lux = Math.round(ls.illuminance); }); ls.start(); } catch (e) { /* blocked */ } }
      log('SENSOR', 'Phone motion sensors enabled (step counting, fall detection, compass)');
      $('#enableSensors').textContent = 'Phone sensors enabled'; $('#enableSensors').classList.add('on');
    } catch (e) { log('SENSOR', 'Motion sensors unavailable or permission denied'); }
  }
  function onMotion(e) {
    const a = e.accelerationIncludingGravity; if (!a || a.x == null) return;
    const m = Math.hypot(a.x, a.y, a.z), t = now();
    S.accel = { ...S.accel, mag: m, src: 'device' };
    if (m > 11.8 && !S._peak && t - (S._lastStep || 0) > 320) { S._peak = true; S._lastStep = t; S.steps++; onStep(); }
    if (m < 10.3) S._peak = false;
    if (m < 3) S._ff = t;
    if (m > 27 && S._ff && t - S._ff < 1000) { S._ff = 0; log('SENSOR', `Accelerometer: free-fall then impact (${m.toFixed(1)} m/s²)`); openEmergency('fall', 'possible fall detected by the accelerometer'); }
  }
  function onStep() {
    if (S.moveMode !== 'steps') return;
    S._acc = (S._acc || 0) + 1;
    if (S._acc < E.STEPS_PER_CELL) return;
    S._acc = 0;
    if (S.navigating && S.route && S.posKnown && !S.riding && !S.emergency) autoStep(true); else manual('fwd');
  }

  // ---------------- main loop ----------------
  let lastLost = 0, lastSensors = 0;
  function tick() {
    const t = now();
    if (S.navigating && S.route && S.moveMode === 'auto' && S.posKnown && !S.riding && !S.emergency && S.screen !== 'pick' && t >= S.busyUntil && t >= S.nextMoveAt) {
      S.nextMoveAt = t + S.simMs; autoStep();
    }
    if (S.emergency) {
      const left = Math.max(0, Math.ceil((S.emergency.deadline - t) / 1000));
      const cd = $('#cd'); if (cd) cd.textContent = `${left} second${left === 1 ? '' : 's'}`;
      if (t >= S.emergency.deadline) { log('SAFETY', 'No response before the countdown ended'); resolveEmergency(true, 'no response'); }
    }
    if (S.screen === 'obstacle' && t > S.obstacleUntil && t >= S.busyUntil) go(S.navigating ? 'nav' : 'home');
    if (S.riding && S.screen === 'nav') updateNav();
    if (t - lastLost > 1000) { lastLost = t; checkLost(); }
    if (prefs.suggestions && !S.navigating && !S.scenario && S.screen === 'home' && t - S.lastSuggest > 20000) {
      S.lastSuggest = t; const c = nextClass();
      if (c && c.start - t < 30 * 60e3 && !S.suggested.has(c.start)) { log('ROUTE', 'Suggestion: next class within 30 minutes'); showNextClass(true); }
    }
    if (t - lastSensors > 500) { lastSensors = t; if ($('#p-sensors').classList.contains('on')) renderSensors(); renderLog(); if (S.baro) drawMap(); }
  }

  // ---------------- console wiring ----------------
  function syncControls() {
    $$('#moveModes .b').forEach(b => b.classList.toggle('on', b.dataset.mode === S.moveMode));
    const sig = $('#evSignal'); if (sig) { sig.textContent = S.signalLost ? 'Restore positioning signal' : 'Lose positioning signal'; sig.classList.toggle('on', S.signalLost); }
    const wr = $('#evWrong'); if (wr) wr.classList.toggle('on', S.wrongTurn);
  }
  function placeChairAhead() {
    let p = S.pos, target = null;
    if (S.navigating && S.route) { const P = S.route.path; for (let k = S.route.idx + 4; k < Math.min(P.length - 1, S.route.idx + 9); k++) if (P[k].f === S.pos.f && P[k].b === S.pos.b && !E.roomAt(P[k])) { target = P[k]; break; } }
    if (!target) for (let d = 1; d <= 5; d++) { p = E.step(p, S.heading); if (!E.isWalkable(p)) break; if (d >= 3) target = p; }
    if (!target) return log('SIM', 'No room to place a chair ahead');
    S.obstacles.push({ b: target.b, f: target.f, x: target.x, y: target.y, label: 'Chair', detected: false });
    log('SIM', `Chair placed at ${bname(target.b)} F${target.f} (${target.x},${target.y}) — not yet sensed`);
    drawMap();
  }
  function wireConsole() {
    $$('.tabs button').forEach(b => b.onclick = () => {
      $$('.tabs button').forEach(x => x.classList.toggle('on', x === b));
      $$('.panel').forEach(p => p.classList.toggle('on', p.id === 'p-' + b.dataset.tab));
      if (b.dataset.tab === 'sensors') renderSensors();
    });
    $('#mapbar').addEventListener('click', e => { const v = e.target.dataset.view; if (!v) return; if (v === 'follow') { S.followView = true; } else { S.followView = false; S.view = v; } drawMap(); });
    $('#map').addEventListener('click', e => {
      const cv = e.currentTarget, rect = cv.getBoundingClientRect(), cell = rect.width / E.W;
      const x = Math.floor((e.clientX - rect.left) / cell), y = Math.floor((e.clientY - rect.top) / cell);
      const [b, f] = viewKey().split('|'); const c = { b, f: +f, x, y };
      if (!E.isWalkable(c) || E.roomAt(c) || E.same(c, S.pos)) return;
      const i = S.obstacles.findIndex(o => E.same(o, c));
      if (i >= 0) { S.obstacles.splice(i, 1); log('SIM', `Obstacle removed at (${x},${y})`); if (S.navigating) replan('obstacle cleared', true); }
      else { S.obstacles.push({ ...c, label: 'Chair', detected: false }); log('SIM', `Chair placed at ${bname(b)} F${f} (${x},${y}) — not yet sensed`); }
      drawMap();
    });
    $('#moveModes').onclick = e => { const m = e.target.dataset.mode; if (!m) return; S.moveMode = m; log('SIM', `Movement mode: ${m}`); if (m === 'steps') enableDeviceSensors(); syncControls(); };
    $$('.dpad button').forEach(b => b.onclick = () => manual(b.dataset.m));
    $('#speed').oninput = e => { S.simMs = +e.target.value; $('#speedVal').textContent = `${S.simMs} ms/3 steps`; };
    $('#evChair').onclick = placeChairAhead;
    $('#evWrong').onclick = () => { S.wrongTurn = !S.wrongTurn; log('SIM', S.wrongTurn ? 'User will take a wrong turn at the next corner' : 'Wrong turn cancelled'); syncControls(); };
    $('#evSignal').onclick = () => setSignal(!S.signalLost);
    $('#evFall').onclick = simulateFall;
    $('#evHeat').onclick = heatAlarm;
    $('#evClear').onclick = () => { S.obstacles = []; log('SIM', 'Obstacles cleared'); drawMap(); };
    $('#sayForm').onsubmit = e => { e.preventDefault(); const v = $('#sayInput').value; $('#sayInput').value = ''; handleCommand(v, 'voice (simulated)'); };
    const sel = $('#startSel');
    sel.innerHTML = E.rooms.filter(r => r.type !== 'stairs').map(r => `<option value="${r.id}">${bname(r.b)} · F${r.f} · ${r.name}${r.sub ? ' — ' + r.sub : ''}</option>`).join('');
    sel.value = 'sloan-2-B4';
    $('#startBtn').onclick = () => { const r = E.roomById(sel.value); S.pos = { ...r.door }; S.heading = r.out; S.posKnown = true; S.followView = true; log('SIM', `User placed at ${bname(r.b)} ${r.name}`); if (S.navigating) replan('user moved'); drawMap(); render(true); };
    $('#enableSensors').onclick = enableDeviceSensors;
    $('#exportLog').onclick = () => {
      const data = JSON.stringify({ log: S.log, outbox: S.outbox }, null, 2);
      if (dl) { dl.save({ filename: 'theia-log.json', data }).catch(() => {}); return; }
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' })); a.download = 'theia-log.json'; a.click();
    };
    $('#captionStop').onclick = stopScenario;
    $('#consoleToggle').onclick = () => { $('#console').classList.add('open'); $('#consoleClose').style.display = 'block'; drawMap(); };
    $('#consoleClose').onclick = () => { $('#console').classList.remove('open'); $('#consoleClose').style.display = 'none'; };
    document.addEventListener('keydown', e => {
      if (e.target.closest('input,textarea,select')) return;
      const k = { ArrowUp: 'fwd', ArrowLeft: 'left', ArrowRight: 'right', ArrowDown: 'around', a: 'sl', d: 'sr' }[e.key];
      if (k) { e.preventDefault(); manual(k); }
    });
    window.addEventListener('resize', () => drawMap());
  }

  // ---------------- scenarios ----------------
  class Cancelled extends Error {}
  function resetWorld(o = {}) {
    try { speechSynthesis.cancel(); } catch (e) { /* none */ }
    clearTimeout(S.locTimer);
    Object.assign(S, {
      navigating: false, route: null, dest: null, options: [], arrived: null, pending: null, searchMsg: '', searchQuery: '',
      obstacles: [], wrongTurn: false, devActive: false, signalLost: false, posKnown: true, emergency: null, called: null, riding: false, baro: null,
      busyUntil: 0, followView: true, moveMode: o.moveMode || 'auto', simMs: o.simMs || 700, scenarioCountdown: o.countdown || null, sheet: false,
    });
    S.routeToken++; S.lost.reset(); S.lastMoveAt = now();
    S.pos = { ...o.pos }; S.heading = o.heading || 'N';
    if (o.avoidStairs !== undefined) { prefs.avoidStairs = o.avoidStairs; savePrefs(); log('SETTINGS', `Routes = ${o.avoidStairs ? 'Avoid stairs' : 'Fastest'} (set by caretaker for this scenario)`); }
    $('#speed').value = S.simMs; $('#speedVal').textContent = `${S.simMs} ms/3 steps`;
    go('home'); drawMap(); syncControls();
  }
  function ctx(tok) {
    const check = () => { if (!S.scenario || S.scenario.tok !== tok) throw new Cancelled(); };
    const c = {
      check,
      caption(t) { check(); $('#captionText').innerHTML = t; $('#caption').classList.add('show'); log('SIM', 'Scenario: ' + t.replace(/<[^>]+>/g, '')); },
      async wait(ms) { const end = now() + ms; while (now() < end) { check(); await sleep(100); } },
      async until(cond, timeout = 180000) { const end = now() + timeout; while (!cond()) { check(); if (now() > end) throw new Error('scenario step timed out'); await sleep(150); } },
      async quiet() { await c.until(() => now() >= S.busyUntil, 30000); await c.wait(300); },
      async say(text) { check(); await c.quiet(); handleCommand(text, 'voice (simulated)'); await c.wait(400); },
      reset: resetWorld,
    };
    return c;
  }
  const SCENARIOS = [
    { id: 'stevie', group: 'Phase I scenario pairs', title: '1 · Stevie — knowing when to turn',
      asis: 'Stevie knows he must walk ahead and turn left, but not when. He guesses, turns too early and hits the wall.',
      tobe: 'THEIA gets his location (beacons) and destination, calculates the route and says "Walk ahead 9 steps, then turn left", then cues each turn.',
      async run(c) {
        c.reset({ pos: { b: 'sloan', f: 1, x: 17, y: 4 }, heading: 'W' });
        c.caption('<b>AS-IS:</b> Stevie must walk ahead a few steps and turn left around the corner. He isn\'t sure when, turns too early and hits the wall.'); await c.wait(4500);
        c.caption('<b>TO-BE:</b> Beacons give THEIA his current location. He tells THEIA his destination.');
        ACTIONS.goto(); await c.wait(1200);
        await c.say('Take me to room 108');
        await c.until(() => S.navigating || S.screen === 'pick');
        if (S.screen === 'pick') await c.say('Option one');
        c.caption('<b>TO-BE:</b> THEIA calculated the route: "Walk ahead 9 steps, then turn left." It warns before the corner, vibrates, and says when to turn.');
        await c.until(() => S.arrived);
        c.caption('✓ Stevie reached Room 108 and was told exactly when to turn.');
      } },
    { id: 'calvin', group: 'Phase I scenario pairs', title: '2 · Calvin — chair in the hallway',
      asis: 'Someone left a chair in the hallway. Calvin may not notice until he is close, and could trip.',
      tobe: 'The camera and ultrasonic sensors detect the chair about 9 steps ahead. THEIA shows STOP, warns with voice and vibration, recalculates and tells him how to get around it.',
      async run(c) {
        c.reset({ pos: { b: 'sloan', f: 1, x: 24, y: 13 }, heading: 'N' });
        c.caption('<b>AS-IS:</b> A chair was left in Calvin\'s path. Without help he may not notice it until he trips.'); await c.wait(4000);
        c.caption('<b>TO-BE:</b> Calvin is walking down the hallway with THEIA guiding him to Room 104.');
        await c.say('Take me to room 104');
        await c.until(() => S.navigating || S.screen === 'pick'); if (S.screen === 'pick') await c.say('Option one');
        await c.until(() => S.route && S.route.idx >= 2);
        const P = S.route.path; const spot = P.find((p, k) => k > S.route.idx + 3 && p.x === 12);
        S.obstacles.push({ ...spot, label: 'Chair', detected: false }); delete S.obstacles[S.obstacles.length - 1].h;
        log('SIM', 'Someone left a chair in the hallway (not yet sensed)'); drawMap();
        c.caption('A chair is in the hallway ahead (dashed orange). THEIA doesn\'t know about it until its sensors pick it up.');
        await c.until(() => S.screen === 'obstacle');
        c.caption('<b>TO-BE:</b> Sensors detected the chair. THEIA shows STOP, sounds an alert, vibrates, and recalculated a way around it.');
        await c.until(() => S.arrived);
        c.caption('✓ Calvin got around the chair and reached Room 104.');
      } },
    { id: 'mable', group: 'Phase I scenario pairs', title: '3 · Mable — reaching another floor',
      asis: 'Mable needs a room on another floor. She struggles to find the elevator or stairs and to know which floor she is on.',
      tobe: 'THEIA sees the room is on floor 2, offers routes (elevator recommended because her caretaker set "Avoid stairs"), guides her to the elevator, confirms the floor with the barometer, and continues.',
      async run(c) {
        c.reset({ pos: { b: 'sloan', f: 1, x: 24, y: 13 }, heading: 'N', avoidStairs: true });
        c.caption('<b>AS-IS:</b> Mable needs to get to another floor. She can\'t easily find the elevator or tell which floor she is on.'); await c.wait(4000);
        c.caption('<b>TO-BE:</b> Mable tells THEIA which room she wants. Her caretaker set her routes to "Avoid stairs".');
        await c.say('Take me to room 205');
        await c.until(() => S.screen === 'pick');
        c.caption('<b>TO-BE:</b> Room 205 is on floor 2. THEIA offers routes and recommends the elevator (no stairs).');
        await c.say('Option one');
        await c.until(() => S.riding);
        c.caption('<b>TO-BE:</b> At the elevator. The barometer tracks the ride and confirms floor 2.');
        await c.until(() => !S.riding && S.pos.f === 2);
        c.caption('<b>TO-BE:</b> On floor 2, THEIA keeps giving voice directions to Room 205.');
        await c.until(() => S.arrived);
        c.caption('✓ Mable reached Room 205 on floor 2 without stairs.');
      } },
    { id: 'emily', group: 'Phase I scenario pairs', title: '4 · Emily — lost in an unfamiliar building',
      asis: 'Emily is lost in an unfamiliar building and finds it hard to explain where she is.',
      tobe: 'THEIA notices she keeps walking back and forth with no destination and asks "Are you okay?". She doesn\'t answer, so it calls her emergency contact and shares her exact location.',
      async run(c) {
        c.reset({ pos: { b: 'dana', f: 2, x: 17, y: 12 }, heading: 'W', moveMode: 'manual', countdown: 12 });
        c.caption('<b>AS-IS:</b> Emily is lost in Dana Hall, which she doesn\'t know. She can\'t easily explain where she is.'); await c.wait(4000);
        c.caption('<b>TO-BE:</b> Emily walks back and forth without a destination. THEIA\'s lost detection watches her movement (countdown shortened to 12 s for the demo).');
        let n = 0;
        while (!S.emergency && n < 60) { manual(n % 7 === 6 ? 'around' : 'fwd'); n++; await c.wait(420); }
        await c.until(() => S.emergency);
        c.caption('<b>TO-BE:</b> THEIA thinks Emily is lost and asks if she is okay. She doesn\'t respond…');
        await c.until(() => S.screen === 'called', 30000);
        c.caption('✓ THEIA called Emily\'s emergency contact and shared her location. See the outbox in "Log & outbox".');
      } },
    { id: 'wrong', group: 'Top-priority sub-scenarios (indoor navigation)', title: 'What if the user takes a wrong turn?',
      asis: 'Without THEIA, a wrong turn goes unnoticed until the user is far off course.',
      tobe: 'THEIA sees the user has left the route, warns, recalculates from the new spot and gives new directions.',
      async run(c) {
        c.reset({ pos: { b: 'sloan', f: 1, x: 17, y: 4 }, heading: 'W' });
        c.caption('Navigating to Room 106. The user will miss the first turn.');
        await c.say('Take me to room 106');
        await c.until(() => S.navigating || S.screen === 'pick'); if (S.screen === 'pick') await c.say('Option one');
        S.wrongTurn = true; syncControls();
        await c.until(() => S.log.some(l => l.msg.startsWith('Recalculated (wrong turn)')));
        c.caption('THEIA noticed the user left the route, recalculated from the new location, and gave new directions.');
        await c.until(() => S.arrived);
        c.caption('✓ Arrived at Room 106 after the recalculation.');
      } },
    { id: 'loc', group: 'Top-priority sub-scenarios (indoor navigation)', title: 'What if THEIA can\'t find the user\'s location?',
      asis: 'Positioning can fail (dead zone, beacon battery).',
      tobe: 'THEIA asks the user to move somewhere identifiable and tries again. The user confirms "I am at room 206", and directions resume. After 3 failed attempts it says navigation is unavailable and offers the emergency contact.',
      async run(c) {
        c.reset({ pos: { b: 'sloan', f: 2, x: 24, y: 12 }, heading: 'W' });
        await c.say('Take me to room 201 in Sloan Hall');
        await c.until(() => S.navigating || S.screen === 'pick'); if (S.screen === 'pick') await c.say('Option one');
        await c.until(() => S.route && S.route.idx >= 4);
        c.caption('The positioning signal drops (no beacons heard).');
        setSignal(true);
        await c.until(() => S.locAttempts >= 1, 20000);
        c.caption('Attempt 1 failed. The user confirms where they are: "I am at room 206".');
        await c.say('I am at room 206');
        await c.until(() => S.posKnown && S.screen === 'nav');
        setTimeout(() => { if (S.signalLost) setSignal(false); }, 6000);
        await c.until(() => S.arrived);
        c.caption('✓ THEIA recovered from the positioning failure and finished the route.');
      } },
    { id: 'fall', group: 'Safety & sensors', title: 'Fall detection (Screen 6)',
      asis: 'A fall when alone may go unnoticed.',
      tobe: 'The accelerometer detects free-fall then impact. THEIA asks "Did you fall? Are you okay?" with a countdown. The user says "Help", so THEIA calls the emergency contact with the location.',
      async run(c) {
        c.reset({ pos: { b: 'sloan', f: 2, x: 24, y: 12 }, heading: 'W', countdown: 20 });
        await c.say('Take me to the restroom');
        await c.until(() => S.navigating || S.screen === 'pick'); if (S.screen === 'pick') await c.say('Option one');
        await c.until(() => S.route && S.route.idx >= 4);
        c.caption('The accelerometer records free-fall followed by an impact.');
        simulateFall();
        await c.wait(5500);
        await c.say('Help');
        await c.until(() => S.screen === 'called');
        c.caption('✓ The emergency contact was called with the location.');
      } },
    { id: 'class', group: 'Mockup screens & other features', title: 'Next-class suggestion → another building',
      asis: 'The user has to remember where the next class is and plan the trip.',
      tobe: 'THEIA suggests the next class (Screen 8). After "Yes" it plans the trip from Sloan Hall to Dana Hall Room 310, including the outdoor walkway and the elevator.',
      async run(c) {
        c.reset({ pos: { b: 'sloan', f: 2, x: 24, y: 12 }, heading: 'W', simMs: 300, avoidStairs: true });
        showNextClass(true);
        await c.wait(1500);
        await c.say('Yes');
        await c.until(() => S.screen === 'pick' || S.navigating);
        if (S.screen === 'pick') await c.say('Option one');
        c.caption('Cross-building route: elevator down, outdoor walkway (GPS, simulated), elevator up to floor 3. Sped up for the demo.');
        await c.until(() => S.arrived, 400000);
        c.caption('✓ Arrived at Dana Hall, Room 310.');
      } },
    { id: 'two', group: 'Mockup screens & other features', title: 'Room 201 is in 2 buildings (Screens 2–3)',
      asis: '—', tobe: '"Take me to room 201." THEIA asks "Sloan Hall or Dana Hall?", then reads up to three routes.',
      async run(c) {
        c.reset({ pos: { b: 'sloan', f: 2, x: 24, y: 12 }, heading: 'W' });
        await c.say('Take me to room 201');
        await c.until(() => S.pending);
        c.caption('THEIA found Room 201 in two buildings and asks which one.');
        await c.say('Dana Hall');
        await c.until(() => S.screen === 'pick');
        c.caption('✓ Route options for Dana Hall, Room 201. Say "Option one" to start.');
      } },
    { id: 'explore', group: 'Mockup screens & other features', title: 'What\'s around me + read a sign (Screen 7)',
      asis: '—', tobe: 'THEIA lists nearby places relative to the way the user is facing, and reads the nearest room sign with camera text recognition (simulated).',
      async run(c) {
        c.reset({ pos: { b: 'sloan', f: 2, x: 24, y: 12 }, heading: 'W' });
        await c.say('What\'s around me?');
        await c.wait(1500);
        await c.say('Read this sign');
        await c.quiet();
        c.caption('✓ Explore mode and sign reading.');
      } },
    { id: 'heat', group: 'Safety & sensors', title: 'Heat / smoke detected',
      asis: '—', tobe: 'The temperature sensor detects rising heat. THEIA warns, avoids elevators and guides the user down the stairs to the exit. (A user who can\'t take stairs is guided to the stairwell to wait, and the emergency contact is alerted.)',
      async run(c) {
        c.reset({ pos: { b: 'sloan', f: 2, x: 20, y: 4 }, heading: 'E', avoidStairs: false });
        heatAlarm();
        await c.until(() => S.arrived || S.screen === 'called', 200000);
        c.caption('✓ Evacuated without using the elevator.');
      } },
  ];
  async function runScenario(s) {
    stopScenario(true);
    const tok = {}; S.scenario = { id: s.id, tok }; $('#captionStop').textContent = 'Stop scenario';
    log('SIM', `▶ Scenario started: ${s.title}`);
    if (!prefs.accepted) { prefs.accepted = true; savePrefs(); }
    const c = ctx(tok);
    try { await s.run(c); S.done.add(s.id); renderScenarios(); $('#captionStop').textContent = 'Close'; }
    catch (e) { if (!(e instanceof Cancelled)) { console.error(e); c.caption && $('#captionText') && ($('#captionText').textContent = 'Scenario stopped: ' + e.message); } }
    finally { if (S.scenario && S.scenario.tok === tok) { S.scenario = null; S.scenarioCountdown = null; } }
  }
  function stopScenario(silent) {
    if (S.scenario) { log('SIM', '■ Scenario stopped'); S.scenario = null; }
    S.scenarioCountdown = null;
    if (silent !== true) { $('#caption').classList.remove('show'); try { speechSynthesis.cancel(); } catch (e) { /* none */ } }
  }
  function renderScenarios() {
    const groups = [...new Set(SCENARIOS.map(s => s.group))];
    $('#scnList').innerHTML = groups.map(g => `<div class="group-h">${g}</div><div class="scn">` + SCENARIOS.filter(s => s.group === g).map(s => `
      <div class="item ${S.done.has(s.id) ? 'done' : ''}"><h4>${s.title}</h4>
      ${s.asis !== '—' ? `<div class="lbl">AS-IS</div><p>${s.asis}</p>` : ''}<div class="lbl">TO-BE · what the prototype does</div><p>${s.tobe}</p>
      <button class="run" data-run="${s.id}">▶ Run</button>${S.done.has(s.id) ? '<span class="st">✓ Completed this session</span>' : ''}</div>`).join('') + '</div>').join('') +
      `<p class="small" style="margin-top:12px">Each scenario resets the simulated world, then drives the <b>same code paths</b> the user would: simulated speech goes through the voice parser, and movement goes through the sensing and route-following loop. You can step in at any time with the controls or the phone.</p>`;
    $$('[data-run]').forEach(b => b.onclick = () => runScenario(SCENARIOS.find(s => s.id === b.dataset.run)));
  }

  // ---------------- boot ----------------
  wirePhone(); wireConsole(); renderScenarios(); render(true);
  requestAnimationFrame(() => drawMap());
  setInterval(tick, 100);
  log('SIM', 'THEIA prototype loaded');
  window.THEIA = { S, E, handleCommand, runScenario: id => runScenario(SCENARIOS.find(s => s.id === id)), SCENARIOS, prefs };
})();
