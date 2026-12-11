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
  // Demo profile: a user whose setup is already done (used by most scenarios).
  const DEFAULTS = {
    accepted: false, userName: 'Alex', language: 'English', volume: 'Medium', units: 'steps', avoidStairs: false, suggestions: true,
    vibration: true, voice: true, rate: 1, countdown: 30, idleLimit: 60, shareLocation: true,
    contact: { name: 'Mom (Linda)', phone: '(509) 555-0142' }, caretakers: [],
    schedule: null,            // null = the built-in demo schedule below; otherwise [{course, roomId, time:'HH:MM', by}]
    setBy: {},                 // who entered each setting during caretaker setup, e.g. { contact: 'Marcus' }
    setupDone: true,
    favorites: ['sloan-2-B2', 'sloan-2-T3', 'dana-3-B2'],
  };
  // Fresh install (Rosa's scenario): nothing is set up yet.
  const FRESH = { accepted: false, userName: 'Rosa', contact: null, caretakers: [], schedule: [], setBy: {}, setupDone: false, shareLocation: false };
  const clone = o => JSON.parse(JSON.stringify(o));
  const loadPrefs = () => {
    let p;
    try { p = { ...clone(DEFAULTS), ...(JSON.parse(localStorage.getItem('theia.prefs') || 'null') || {}) }; } catch (e) { p = clone(DEFAULTS); }
    p.caretakers = (p.caretakers || []).map(c => ({ ...c, status: c.status || (c.accepted ? 'active' : 'invited') }));
    return p;
  };
  const prefs = loadPrefs();
  const savePrefs = () => { try { localStorage.setItem('theia.prefs', JSON.stringify(prefs)); } catch (e) { /* storage unavailable */ } };
  function loadProfile(kind, name) {
    const base = kind === 'fresh' ? { ...clone(DEFAULTS), ...clone(FRESH) } : { ...clone(DEFAULTS), accepted: true };
    for (const k of Object.keys(prefs)) delete prefs[k];
    Object.assign(prefs, base, name ? { userName: name } : {});
    savePrefs();
    log('SETTINGS', kind === 'fresh' ? `App reset to a fresh install (user: ${prefs.userName})` : `Demo profile loaded (user: ${prefs.userName})`);
  }
  const userName = () => prefs.userName || 'the user';
  const FALLBACK_CONTACT = { name: 'Campus Safety', phone: '(509) 555-0100' };
  const contactOf = () => prefs.contact || FALLBACK_CONTACT;   // no contact set yet -> campus safety (simulated)
  const contactName = () => contactOf().name;

  // Class schedule. The demo schedule is relative to "now" so the demo always works;
  // once a caretaker or the user edits it, it is stored as times of day.
  const hhmm = t => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const todayAt = s => { const [h, m] = String(s).split(':').map(Number); const d = new Date(); d.setHours(h || 0, m || 0, 0, 0); return d.getTime(); };
  const DEMO_SCHEDULE = [
    { course: 'CptS 484 — Software Requirements', roomId: 'dana-3-B2' },
    { course: 'Office hours, Accessibility Services', roomId: 'sloan-2-IL' },
  ];
  function resetDemoSchedule() {
    const t0 = new Date(); t0.setSeconds(0, 0); t0.setMinutes(t0.getMinutes() + 20);   // first class in 20 minutes
    DEMO_SCHEDULE[0].start = t0.getTime(); DEMO_SCHEDULE[1].start = t0.getTime() + 2 * 3600e3;
  }
  resetDemoSchedule();
  const schedule = () => prefs.schedule ? prefs.schedule.map((c, i) => ({ ...c, i, start: c.at && Math.abs(c.at - now()) < 12 * 3600e3 ? c.at : todayAt(c.time) })) : DEMO_SCHEDULE.map((c, i) => ({ ...c, i }));
  const ownSchedule = () => { if (!prefs.schedule) prefs.schedule = DEMO_SCHEDULE.map(c => ({ course: c.course, roomId: c.roomId, time: hhmm(c.start), at: c.start })); return prefs.schedule; };
  const nextClass = () => schedule().filter(c => c.start > now() - 5 * 60e3).sort((a, b) => a.start - b.start)[0];
  const SUGGEST_BEFORE_MIN = 20;   // suggest directions about 20 minutes before a class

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
    capture: null, review: null, permissionFrom: null, suggestSkipped: new Set(),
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
    if (S.capture) { // waiting for a name and phone number (caretaker invite, or a changed emergency contact)
      if (c.intent === 'stop' || c.intent === 'no') { S.capture = null; if (S.screen === 'invite') go('settings'); return speak('Okay, cancelled.'); }
      const ct = c.intent === 'invite' && c.contact ? c.contact : E.parseContact(text);
      if (ct.ok) { const k = S.capture; S.capture = null; return k === 'invite' ? sendInvite(ct) : changeReviewContact(ct); }
      return speak('Sorry, I need a name and a phone number. For example: Marcus, 509 555 0123.');
    }
    if (S.screen === 'disclaimer') {
      if (c.intent === 'yes') return acceptDisclaimer(true);
      if (c.intent === 'no') return acceptDisclaimer(false);
      if (c.intent === 'repeat') return readNotice();
    }
    if (S.screen === 'permission') {
      if (c.intent === 'yes') return answerPermission(true);
      if (c.intent === 'no') return answerPermission(false);
    }
    if (S.screen === 'review' && S.review) {
      if (c.intent === 'keep' || c.intent === 'yes') return reviewAnswer('keep');
      if (c.intent === 'keepall') return reviewAnswer('keepall');
      if (c.intent === 'change') return reviewAnswer('change');
      if (c.intent === 'remove') return reviewAnswer('remove');
      if (c.intent === 'repeat') return readReviewItem();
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
      case 'addclass': return startAddClass();
      case 'suggestions': setPref('suggestions', c.on); return speak(`Class suggestions turned ${c.on ? 'on' : 'off'}.`);
      case 'volume': { const lv = ['Low', 'Medium', 'High']; const i = Math.max(0, Math.min(2, lv.indexOf(prefs.volume) + c.delta)); setPref('volume', lv[i]); return speak(`Voice volume ${lv[i].toLowerCase()}.`); }
      case 'units': setPref('units', c.units); if (S.route) rebuildInstructions(); return speak(`Distances will be given in ${c.units}.`);
      case 'stairs': setPref('avoidStairs', c.avoid); return speak(c.avoid ? 'Okay. I will choose routes without stairs.' : 'Okay. Stairs are allowed; I will recommend the fastest route.');
      case 'invite': return startInvite(c.contact);
      case 'reroute': return askDifferentRoute();
      case 'keep': case 'keepall': case 'change': case 'remove': return speak('There is nothing to confirm right now.');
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
    else if (room.f !== S.pos.f) intro += `You're on floor ${S.pos.f} of ${bname(S.pos.b)}. ${room.name} is on floor ${room.f}. I'll take you to the ${opts[0].stats.elevator ? 'elevator' : 'stairs'} first. `;
    const said = o => `${o.label}, ${o.detail.replace(/ min\b/, ' minutes')}`;
    if (opts.length === 1) { speak(`${intro}One route found: ${said(opts[0])}.`); return startRoute(opts[0]); }
    go('pick');
    speak(`${intro}I found ${opts.length} routes. ` + opts.map((o, i) => `Option ${WORD[i + 1]}${o.recommended ? ', recommended' : ''}: ${said(o)}.`).join(' ') + ' Say the option number.');
  }
  function askDifferentRoute() {
    if (!S.dest || !S.navigating) return speak('There is no route to change. Say "Take me to" and a place.');
    log('ROUTE', 'User asked for a different route');
    S.navigating = false; S.route = null; S.routeToken++;
    chooseDestination(S.dest, 'Here are the routes from where you are now to');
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
      // prefer the direction with the longest open hallway, so the user really leaves the route (not just the other lane)
      const run = d => { let p = S.pos, n = 0; while (n < 3 && free(p = E.step(p, d))) n++; return n; };
      const alts = [S.heading, E.rotate(want, 'around')].filter(d => d !== want && free(E.step(S.pos, d))).sort((a, b) => run(b) - run(a));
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
    // approaching: the destination is 3 cells (about 9 steps) or less away on this floor, whatever the last maneuver is
    const left = P.length - 1 - i;
    if (left <= 3 && !S.said.has('a') && P.slice(i).every(p => p.b === P[i].b && p.f === P[i].f)) { S.said.add('a'); speak(`Approaching ${S.dest.name}, about ${E.fmtDist(left, prefs.units)} away.`, { block: false }); }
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
        S.obstacleInfo = { dist, label: rg.ob.label, text: onRoute ? first.text : 'The obstacle is not on your route. Continue carefully.' };
      } else S.obstacleInfo = { dist, label: rg.ob.label, text: 'Stop and use your cane to find a way around it.' };
      S.obstacleUntil = now() + 4500;
      go('obstacle');
      speak(`Stop. ${rg.ob.label} ahead in about ${dist}. ${S.obstacleInfo.text}`, { interrupt: true, instruction: true });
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
    else { speak(`Navigation is temporarily unavailable. Tell me where you are, or say help to contact ${contactName()}.`); render(true); }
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
    speak(`${q} Say "I'm okay" or "Help". If I don't hear from you, I'll call ${contactName()} in ${secs} seconds.`, { interrupt: true });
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
    const body = `THEIA safety alert: ${userName()} may need help (${reason}). ${prefs.shareLocation ? 'Location: ' + where + '.' : 'Location sharing is off.'} Sent ${clock(now())}.`;
    const primary = contactOf();
    const to = [primary, ...prefs.caretakers.filter(c => c.status === 'active' && c.phone !== primary.phone)];
    for (const c of to) S.outbox.unshift({ t: now(), to: `${c.name} · ${c.phone}`, body, channel: 'Phone call + text message (simulated)' });
    log('CONTACT', `Called ${to.map(c => c.name).join(', ')}${prefs.contact ? '' : ' (no emergency contact set, so campus safety)'}: ${body}`);
    S.called = { name: primary.name, phone: primary.phone, where, reason };
    S.emergency = null; S.navigating = false; S.routeToken++;
    S.lost.snooze(now(), 120000);
    go('called'); tone('alarm');
    speak(`Calling ${primary.name}. ${prefs.shareLocation ? 'I shared your location: ' + where + '.' : ''} Stay where you are. Help is on the way.`, { interrupt: true });
    logDirty = true;
  }
  function checkLost() {
    if (S.emergency || !S.posKnown || S.riding || ['called', 'disclaimer', 'permission', 'review'].includes(S.screen)) return;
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
    if (spoken) speak(`Your next class is in ${bname(r.b)} ${r.name}, at ${clock(c.start)}. Would you like directions?`);
  }
  function acceptSuggestion() {
    const c = nextClass(); const r = E.roomById(c.roomId);
    chooseDestination(r);
  }
  function setPref(k, v, who = 'User') { prefs[k] = v; savePrefs(); log('SETTINGS', `${k} = ${JSON.stringify(v)} (changed by ${who})`); if (S.screen === 'settings') render(true); cgDirty(); }

  // ---------------- first launch: spoken privacy and health notice ----------------
  const NOTICE = 'Privacy and health notice. THEIA is a student prototype. It is not a medical device, and it does not replace your cane, your guide dog, or emergency services. Your location, schedule and settings stay on this phone. THEIA shares your location only with the emergency contacts you choose, and only during an emergency.';
  function readNotice() {
    go('disclaimer');
    speak(`${NOTICE} Can THEIA share your location with your emergency contact during an emergency? Say yes or no.`, { interrupt: true });
  }
  function acceptDisclaimer(share) {
    const first = !prefs.accepted;
    prefs.accepted = true; prefs.shareLocation = share; savePrefs();
    log('SETTINGS', `Notice accepted; emergency location sharing ${share ? 'on' : 'off'} (chosen by user)`);
    S.lastSuggest = now() - 8000; go('home'); cgDirty();
    const choice = share ? 'Okay. Your location will be shared only during an emergency.' : 'Okay. Your location will not be shared.';
    if (!prefs.setupDone) speak(`${choice} Welcome to THEIA. Setup needs your language, distance units, emergency contact and class schedule. Say "Invite a caretaker" to have someone you trust help, or open Settings to do it yourself.`);
    else speak(first ? `${choice} Welcome to THEIA. Hold the button at the bottom of the screen to talk, or tap a button.` : choice);
  }

  // ---------------- caretaker: invite, permission, setup, read-back ----------------
  const activeCaretaker = () => prefs.caretakers.find(c => c.status === 'active');
  const pendingCaretaker = () => prefs.caretakers.find(c => c.status === 'invited');
  const roomLabel = id => { const r = E.roomById(id); return r ? `${bname(r.b)} ${r.name}` : 'unknown room'; };
  function startInvite(contact) {
    if (contact) return sendInvite(contact);
    S.capture = 'invite'; go('invite');
    speak('Invite a caretaker. Say their name and phone number, for example: Marcus, 509 555 0123. A caretaker can help with setup, and later update your schedule and emergency contacts. They see your location only in an emergency.');
  }
  function sendInvite(ct) {
    const c = { name: ct.name, phone: ct.phone, status: 'invited', canSetup: false };
    prefs.caretakers = prefs.caretakers.filter(x => x.phone !== c.phone).concat(c); savePrefs();
    S.outbox.unshift({ t: now(), to: `${c.name} · ${c.phone}`, body: `${userName()} invited you to be their THEIA caretaker. Open THEIA Caretaker to accept.`, channel: 'Text message (simulated)', kind: 'info' });
    log('SETTINGS', `Caretaker invite sent to ${c.name}, ${c.phone} (simulated text message)`);
    logDirty = true; cgDirty(); S.capture = null;
    go('settings');
    speak(`I sent a caretaker invite to ${c.name} at ${c.phone}. I'll tell you when they accept.`);
  }
  function caretakerAccept() {
    const c = pendingCaretaker(); if (!c) return;
    c.status = 'active'; savePrefs(); cgDirty();
    log('SETTINGS', `${c.name} accepted the caretaker invite (on their own phone)`);
    if (['settings', 'home'].includes(S.screen)) render(true);
    speak(`${c.name} accepted your caretaker invite.`);
  }
  function caretakerDecline() {
    const c = pendingCaretaker(); if (!c) return;
    prefs.caretakers = prefs.caretakers.filter(x => x !== c); savePrefs(); cgDirty();
    log('SETTINGS', `${c.name} declined the caretaker invite`);
    speak(`${c.name} declined your caretaker invite.`);
  }
  function caretakerRequestSetup() {
    const c = activeCaretaker(); if (!c || prefs.setupDone) return;
    S.permissionFrom = c.name; cgDirty();
    log('SETTINGS', `${c.name} (caretaker) asks permission to complete setup`);
    go('permission');
    speak(`${c.name} would like to complete your setup: language, distance units, route preference, emergency contact and class schedule. You will hear every setting before it is saved, and you can change or remove any of them. Do you allow this? Say yes or no.`, { interrupt: true });
  }
  function answerPermission(yes) {
    const c = activeCaretaker(); S.permissionFrom = null;
    if (c) { c.canSetup = yes; savePrefs(); }
    log('SETTINGS', `User ${yes ? 'allowed' : 'did not allow'} caretaker setup`);
    cgDirty(); go('home');
    speak(yes ? `Okay. ${c ? c.name : 'Your caretaker'} can now complete your setup. I'll read everything back to you.` : `Okay. ${c ? c.name : 'Your caretaker'} won't change your setup.`);
  }
  const reviewValue = it => it.key === 'language' ? it.value
    : it.key === 'units' ? it.value
    : it.key === 'avoidStairs' ? (it.value ? 'on' : 'off')
    : it.key === 'contact' ? `${it.value.name}, ${it.value.phone}`
    : `${it.value.course}, ${roomLabel(it.value.roomId)}, at ${clock(todayAt(it.value.time))}`;
  function caretakerSubmitSetup(v) {
    const c = activeCaretaker(); if (!c || !c.canSetup) return;
    const items = [
      { key: 'language', label: 'Language', value: v.language },
      { key: 'units', label: 'Distance units', value: v.units },
      { key: 'avoidStairs', label: 'Avoid stairs', value: v.avoidStairs },
    ];
    if (v.contact && v.contact.name && v.contact.phone) items.push({ key: 'contact', label: 'Emergency contact', value: v.contact });
    v.classes.forEach((k, n) => items.push({ key: 'class', label: `Class ${n + 1}`, value: k }));
    S.review = { by: c.name, items, i: 0, kept: 0, changed: 0, removed: 0 };
    c.canSetup = false; savePrefs(); cgDirty();
    log('SETTINGS', `${c.name} (caretaker) entered ${items.length} settings; waiting for the user to confirm each one`);
    go('review');
    speak(`${c.name} finished your setup. I'll read each of the ${items.length} settings. After each one, say keep, change, or remove.`, { interrupt: true });
    readReviewItem();
  }
  function readReviewItem() {
    const R = S.review; if (!R) return;
    const it = R.items[R.i];
    render(true); cgDirty();
    speak(`Setting ${R.i + 1} of ${R.items.length}, from ${R.by}. ${it.label}: ${reviewValue(it)}. Keep, change, or remove?`);
  }
  function applyReviewItem(it, by) {
    const who = `${by} (caretaker), confirmed by user`;
    if (it.key === 'contact') { prefs.contact = { ...it.value }; prefs.setBy.contact = it.edited ? 'you' : by; log('SETTINGS', `contact = ${it.value.name} ${it.value.phone} (${it.edited ? 'changed by user' : who})`); }
    else if (it.key === 'class') { ownSchedule().push({ ...it.value, by }); log('SETTINGS', `class added: ${reviewValue(it)} (${who})`); }
    else { setPref(it.key, it.value, it.edited ? 'User' : who); prefs.setBy[it.key] = it.edited ? 'you' : by; }
    savePrefs();
  }
  function reviewAnswer(a) {
    const R = S.review; if (!R) return;
    const it = R.items[R.i];
    if (a === 'change') {
      if (it.key === 'units') { it.value = it.value === 'steps' ? 'feet' : 'steps'; it.edited = true; speak(`Changed to ${it.value}.`); return readReviewItem(); }
      if (it.key === 'avoidStairs') { it.value = !it.value; it.edited = true; speak(`Changed to ${it.value ? 'on' : 'off'}.`); return readReviewItem(); }
      if (it.key === 'language') return speak('English is the only language in this prototype. Say keep or remove.');
      if (it.key === 'contact') { S.capture = 'contact'; return speak('Say the name and phone number of your emergency contact.'); }
      return speak('I can\'t change a class by voice in this prototype. Say keep or remove, and your caretaker can add it again.');
    }
    if (a === 'remove') { R.removed++; log('SETTINGS', `User removed "${it.label}: ${reviewValue(it)}" entered by ${R.by}`); speak('Removed.'); }
    else if (a === 'keepall') { for (; R.i < R.items.length; R.i++) { const x = R.items[R.i]; applyReviewItem(x, R.by); x.edited ? R.changed++ : R.kept++; } speak('Okay, I kept the rest.'); return finishReview(); }
    else { applyReviewItem(it, R.by); it.edited ? R.changed++ : R.kept++; speak(it.edited ? 'Saved your change.' : 'Kept.'); }
    R.i++;
    if (R.i >= R.items.length) return finishReview();
    readReviewItem();
  }
  function changeReviewContact(ct) {
    const R = S.review; if (!R) return;
    const it = R.items[R.i]; it.value = { name: ct.name, phone: ct.phone }; it.edited = true;
    readReviewItem();
  }
  function finishReview() {
    const R = S.review; S.review = null;
    prefs.setupDone = true; savePrefs(); cgDirty();
    log('SETTINGS', `Setup complete: ${R.kept} kept, ${R.changed} changed, ${R.removed} removed by the user`);
    go('home');
    speak(`Setup complete. You kept ${R.kept}, changed ${R.changed}, and removed ${R.removed}. ${R.by} can update your class schedule and emergency contacts later. ${R.by} sees your location only during an emergency. You can change any setting in Settings.`);
  }
  // later updates from the caretaker's phone (schedule and emergency contacts only)
  function caretakerAddClass(k) {
    const c = activeCaretaker(); if (!c || !k.course || !k.time) return;
    ownSchedule().push({ ...k, by: c.name }); savePrefs(); cgDirty();
    log('SETTINGS', `Class added by ${c.name} (caretaker): ${k.course}, ${roomLabel(k.roomId)}, ${k.time}`);
    if (['home', 'schedule'].includes(S.screen)) render(true);
    speak(`${c.name} added a class to your schedule: ${k.course}, ${roomLabel(k.roomId)}, at ${clock(todayAt(k.time))}.`);
  }
  function startAddClass() {
    go('addclass', () => speak('Add a class. Type the course name, pick the room and the start time, then press Save.'));
  }
  function addClass(k) {
    if (!k.course || !k.roomId || !k.time) return speak('Please enter the course name, room and start time.');
    ownSchedule().push({ course: k.course, roomId: k.roomId, time: k.time }); savePrefs(); cgDirty();
    log('SETTINGS', `Class added by user: ${k.course}, ${roomLabel(k.roomId)}, ${k.time}`);
    go('home');
    speak(`Added ${k.course}, ${roomLabel(k.roomId)}, at ${clock(todayAt(k.time))}.`);
  }
  function removeClass(i, who) {
    const list = ownSchedule(); const k = list[i]; if (!k) return;
    list.splice(i, 1); savePrefs(); cgDirty();
    log('SETTINGS', `Class removed by ${who}: ${k.course}`);
    if (['home', 'schedule'].includes(S.screen)) render(true);
    speak(who === 'User' ? `Removed ${k.course}.` : `${who} removed ${k.course} from your schedule.`);
  }
  function caretakerSetContact(ct) {
    const c = activeCaretaker(); if (!c || !ct.name || !ct.phone) return;
    prefs.contact = { name: ct.name, phone: ct.phone }; prefs.setBy.contact = c.name; savePrefs(); cgDirty();
    log('SETTINGS', `Emergency contact changed by ${c.name} (caretaker): ${ct.name} ${ct.phone}`);
    if (S.screen === 'settings') render(true);
    speak(`${c.name} changed your emergency contact to ${ct.name}, ${ct.phone}.`);
  }

  // ---------------- blocked hallway (building alert) ----------------
  function blockHallwayAhead() {
    if (!S.navigating || !S.route) { log('SIM', 'Block a hallway: start a route first'); return false; }
    const P = S.route.path;
    for (let k = S.route.idx + 3; k < P.length - 1; k++) {
      const lanes = E.hallwayLanes(P[k]); if (!lanes) continue;
      if (lanes.some(l => l.b === S.pos.b && l.f === S.pos.f && Math.abs(l.x - S.pos.x) + Math.abs(l.y - S.pos.y) <= 1)) continue;
      const blocked = blockedSet(); lanes.forEach(l => blocked.add(E.key(l)));
      if (!E.plan(S.pos, S.heading, E.goalFor(S.dest), { avoidStairs: S.routeAvoidStairs, blocked })) continue;
      lanes.forEach(l => S.obstacles.push({ ...l, label: 'Closed hallway', kind: 'closure', detected: true }));
      const c = P[k], other = c.b !== S.pos.b || c.f !== S.pos.f;
      log('SENSOR', `Building alert (simulated): the ${E.hallwayName(c)} in ${bname(c.b)}, floor ${c.f}, is closed`);
      const before = P.length - S.route.idx;
      tone('warn'); vibrate([150, 80, 150], 'route blocked');
      replan('hallway blocked', true);
      const extra = Math.max(0, S.route.path.length - before);
      speak(`The ${E.hallwayName(c)} on your route${other ? ` in ${bname(c.b)}, floor ${c.f},` : ''} is blocked. I found a new route${extra ? `, about ${E.fmtDist(extra, prefs.units)} longer` : ''}. ${S.route.ins.steps[0].text}`, { interrupt: true, instruction: true });
      drawMap(); return true;
    }
    log('SIM', 'No hallway ahead can be closed without cutting off the destination'); return false;
  }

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
          <b>Privacy and health information notice</b> <span class="small">(read aloud)</span><br>
          THEIA is a student prototype. It is <b>not a medical device</b> and does not replace your cane, guide dog or emergency services.
          Your location, schedule and settings stay <b>on this phone</b>. THEIA shares your location only with the emergency contacts you choose, and only during an emergency.
          The final product is designed to follow HIPAA privacy and security rules for any health-related data (for example, fall alerts). This prototype does not send real calls or texts.
        </div>
        <button class="btn" data-act="readNotice" style="padding:9px;font-size:14px">Read the notice aloud</button>
        <div style="font-weight:800;font-size:15px">Can THEIA share your location with your emergency contact during an emergency?</div>
        <button class="btn black" data-act="shareYes">Yes, share during an emergency</button>
        <button class="btn" data-act="shareNo">No, don't share</button>
        <div class="small" style="text-align:center">Or say "Yes" or "No"</div>
      </div>${talkBtn()}`,

    home: () => {
      const d = S.posKnown ? E.describeLocation(S.pos) : null;
      const c = nextClass(); const list = schedule().sort((a, b) => a.start - b.start);
      return `${bar(false)}
      <div class="scroll">
        ${S.navigating ? `<button class="btn black" data-act="resume">Resume directions to ${esc(S.dest.name)}</button>` : ''}
        ${!prefs.setupDone ? `<div class="card" style="font-size:14px"><b>Finish setup</b><br>${activeCaretaker() ? `${esc(activeCaretaker().name)} is your caretaker. They can complete setup with your permission.` : pendingCaretaker() ? `Waiting for ${esc(pendingCaretaker().name)} to accept your invite.` : 'Say "Invite a caretaker" to have someone help, or open Settings.'}</div>` : ''}
        <div class="card" aria-live="polite">
          <div class="small">You are in</div>
          ${d ? `<div class="big">${esc(d.building)}, Floor ${d.floor}</div><div style="font-size:14px">${esc(d.near)}</div>` : '<div class="big">Location unknown</div><div style="font-size:14px">Positioning unavailable</div>'}
        </div>
        <div class="tiles">
          <button class="tile" data-act="goto">Go to a place</button>
          <button class="tile" data-act="whereami">Where am I?</button>
          <button class="tile" data-act="around">What's around me?</button>
          <button class="tile" data-act="settings">Settings</button>
        </div>
        <button class="btn sos" data-act="sos">SOS</button>
        <div class="card sched">
          <div class="sched-h"><span class="small">Today's classes</span><button class="pill" data-act="schedule">Edit</button></div>
          ${list.length ? list.map(k => { const kr = E.roomById(k.roomId); const isNext = c && k.i === c.i; return `<button class="sched-row${isNext ? ' next' : ''}${k.start < now() - 5 * 60e3 ? ' past' : ''}" data-dest="${esc(k.roomId)}" aria-label="${esc(`${clock(k.start)}, ${k.course}, ${kr ? kr.name + ', ' + bname(kr.b) : ''}${isNext ? ', next class' : ''}. Tap for directions.`)}"><span class="t">${clock(k.start)}</span><span><b>${esc(k.course)}</b><br><span class="small">${kr ? esc(kr.name + ', ' + bname(kr.b)) : 'Unknown room'}${isNext ? ' · Next' : ''}</span></span></button>`; }).join('') : '<div style="font-size:14px">No classes yet.</div>'}
          <button class="btn add" data-act="addclass">+ Add a class</button>
        </div>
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
        <div style="font-size:24px;font-weight:800;line-height:1.15">${esc(S.obstacleInfo?.label || 'Obstacle')} ahead<br>in about ${esc(S.obstacleInfo?.dist || '')}</div>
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
        <div style="font-weight:800;font-size:16px">Would you like directions?</div>
        <button class="btn black" data-act="sugYes">Yes</button><button class="btn" data-act="sugNo">Not now</button>` : '<div>No more classes today.</div>'}
      </div>${talkBtn()}`;
    },

    settings: () => {
      const by = k => prefs.setBy[k] && prefs.setBy[k] !== 'you' ? `<span class="small" style="font-weight:400"> · from ${esc(prefs.setBy[k])}</span>` : '';
      return `${bar()}
      <div class="scroll">
        <div class="h1">Settings</div>
        <div>
          <button class="setrow" data-set="language"><span>Language${by('language')}</span><b>${esc(prefs.language || 'English')}</b></button>
          <button class="setrow" data-set="volume"><span>Voice volume</span><b>${prefs.volume}</b></button>
          <button class="setrow" data-set="units"><span>Distance in${by('units')}</span><b>${prefs.units === 'feet' ? 'Feet' : 'Steps'}</b></button>
          <button class="setrow" data-set="avoidStairs"><span>Routes${by('avoidStairs')}</span><b>${prefs.avoidStairs ? 'Avoid stairs' : 'Fastest'}</b></button>
          <button class="setrow" data-set="suggestions"><span>Suggestions</span><b>${prefs.suggestions ? 'On' : 'Off'}</b></button>
          <button class="setrow" data-set="vibration"><span>Vibration</span><b>${prefs.vibration ? 'On' : 'Off'}</b></button>
          <button class="setrow" data-set="voice"><span>Spoken directions</span><b>${prefs.voice ? 'On' : 'Off'}</b></button>
          <button class="setrow" data-set="countdown"><span>Help countdown</span><b>${prefs.countdown} s</b></button>
          <button class="setrow" data-set="shareLocation"><span>Share location in an emergency</span><b>${prefs.shareLocation ? 'On' : 'Off'}</b></button>
          <div class="setrow"><span>Emergency contact${by('contact')}</span><b>${prefs.contact ? esc(prefs.contact.name) : 'Not set'}</b></div>
          <button class="setrow" data-act="schedule"><span>Class schedule</span><b>${schedule().length} class${schedule().length === 1 ? '' : 'es'} ›</b></button>
        </div>
        <button class="btn" data-act="invite">Invite a caretaker</button>
        ${prefs.caretakers.length ? `<div class="small">Caretakers: ${prefs.caretakers.map(c => esc(c.name) + (c.status === 'active' ? ' (active)' : ' (invited)')).join(', ')}</div>` : ''}
        <div class="note">A caretaker can help with setup and later update your class schedule and emergency contacts. They see your location only in an emergency.</div>
        <button class="btn" data-act="disclaimer" style="font-size:13px;padding:8px">Privacy &amp; disclaimer</button>
      </div>${talkBtn()}`;
    },

    schedule: () => {
      const list = schedule();
      return `${bar()}
      <div class="scroll">
        <div class="h1">Class schedule</div>
        ${list.length ? list.map(c => `<div class="card" style="font-size:14px"><div class="big">${esc(c.course)}</div>${clock(c.start)} · ${esc(roomLabel(c.roomId))}${c.by ? `<div class="small">Added by ${esc(c.by)}</div>` : ''}<button class="pill" data-delclass="${c.i}" style="margin-top:6px">Remove</button></div>`).join('') : '<div>No classes yet. Add one, or your caretaker can add them.</div>'}
        <button class="btn black" data-act="addclass">+ Add a class</button>
      </div>${talkBtn()}`;
    },

    addclass: () => `${bar()}
      <div class="scroll">
        <div class="h1">Add a class</div>
        <form id="classForm" style="display:flex;flex-direction:column;gap:8px">
          <label class="small" for="acCourse">Course</label>
          <input class="field" id="acCourse" placeholder="For example, CptS 484" aria-label="Course name">
          <label class="small" for="acRoom">Room</label>
          <select class="field" id="acRoom" aria-label="Room">${roomOptions()}</select>
          <label class="small" for="acTime">Start time</label>
          <input class="field" id="acTime" type="time" aria-label="Start time">
          <button class="btn black">Save</button>
        </form>
      </div>${talkBtn()}`,

    permission: () => `<div class="bar"><span class="brand">THEIA</span><span class="brand">SETUP</span></div>
      <div class="scroll">
        <div class="h1">Allow ${esc(S.permissionFrom || 'your caretaker')} to set up THEIA?</div>
        <div class="card" style="font-size:14px">${esc(S.permissionFrom || 'Your caretaker')} wants to set your language, distance units, route preference, emergency contact and class schedule. You will hear every setting and can change or remove it.</div>
        <div style="flex:1"></div>
        <button class="btn black" data-act="permYes">Allow</button>
        <button class="btn" data-act="permNo">Don't allow</button>
        <div class="small" style="text-align:center">Or say "Yes" or "No"</div>
      </div>${talkBtn()}`,

    review: () => {
      const R = S.review; if (!R) return SCREENS.home();
      const it = R.items[R.i];
      return `<div class="bar"><span class="brand">THEIA</span><span class="brand">SETUP</span></div>
      <div class="scroll">
        <div class="small">Setting ${R.i + 1} of ${R.items.length} · entered by ${esc(R.by)}</div>
        <div class="h1">${esc(it.label)}</div>
        <div class="card"><div class="big">${esc(reviewValue(it).replace(/^./, ch => ch.toUpperCase()))}</div>${it.edited ? '<div class="small">Changed by you</div>' : ''}</div>
        <div style="flex:1"></div>
        <button class="btn black" data-act="rvKeep">Keep</button>
        <button class="btn" data-act="rvChange">Change</button>
        <button class="btn" data-act="rvRemove">Remove</button>
        <button class="pill" data-act="rvKeepAll" style="align-self:center">Keep all the rest</button>
      </div>${talkBtn()}`;
    },

    invite: () => `${bar()}
      <div class="scroll">
        <div class="h1">Invite a caretaker</div>
        <div style="font-size:15px">Say their name and phone number, for example "Marcus, 509 555 0123". Or type them:</div>
        <form id="inviteForm" style="display:flex;flex-direction:column;gap:8px">
          <input class="field" id="cgName" placeholder="Name" aria-label="Caretaker name">
          <input class="field" id="cgPhone" placeholder="Phone" inputmode="tel" aria-label="Caretaker phone">
          <button class="btn black">Send invite</button>
        </form>
        <div class="note">A caretaker can help with setup and later update your class schedule and emergency contacts. They see your location only in an emergency.</div>
      </div>${talkBtn()}`,

    locfail: () => `${bar()}
      <div class="scroll">
        <div class="h1">Can't find your location</div>
        <div style="font-size:15px">Move to a place you can identify, like a doorway or the elevator. ${S.locAttempts ? `Attempt ${S.locAttempts} of 3.` : 'Trying again shortly.'}</div>
        ${S.locAttempts >= 3 ? '<div class="card"><b>Navigation is temporarily unavailable.</b></div>' : ''}
        <button class="btn black" data-act="retry">Try again</button>
        <form id="relocForm" style="display:flex;gap:6px"><input class="field" id="relocInput" placeholder="I am at… (e.g. Room 104)" aria-label="Tell THEIA where you are"><button class="pill" style="padding:0 12px">Set</button></form>
        <button class="btn" data-act="sos">Contact ${esc(contactName())}</button>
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
      const parent = { whereto: 'home', pick: 'whereto', around: 'home', nextclass: 'home', settings: 'home', invite: 'settings', schedule: 'settings', addclass: 'home', locfail: 'home', obstacle: 'nav' };
      if (S.screen === 'nav') return stopNavigation(true);
      if (S.screen === 'invite') S.capture = null;
      if (S.screen === 'whereto') { S.pending = null; S.searchMsg = ''; }
      go(parent[S.screen] || 'home');
    },
    shareYes: () => acceptDisclaimer(true), shareNo: () => acceptDisclaimer(false), readNotice,
    permYes: () => answerPermission(true), permNo: () => answerPermission(false),
    rvKeep: () => reviewAnswer('keep'), rvChange: () => reviewAnswer('change'), rvRemove: () => reviewAnswer('remove'), rvKeepAll: () => reviewAnswer('keepall'),
    schedule: () => go('schedule'), addclass: startAddClass,
    goto: () => { S.pending = null; S.searchMsg = ''; S.searchQuery = ''; go('whereto', () => speak('Where to? Say or type a place.')); },
    whereami: whereAmI, around: showAround, sign: readSign,
    settings: () => go('settings'), invite: () => startInvite(null),
    sos: () => callContact('SOS button pressed'),
    resume: () => go('nav'), repeat: () => speak(S.lastInstruction || S.lastSpoken, { interrupt: true }),
    okay: () => resolveEmergency(false), gethelp: () => resolveEmergency(true, 'user pressed Get help now'),
    home: () => { S.called = null; S.arrived = null; S.route = null; go('home'); },
    sugYes: acceptSuggestion, sugNo: () => { go('home'); speak('Okay, not now.'); },
    retry: retryLocate, disclaimer: readNotice, sheetClose: () => { S.sheet = false; render(true); },
  };
  const SETTERS = {
    volume: () => { const lv = ['Low', 'Medium', 'High']; setPref('volume', lv[(lv.indexOf(prefs.volume) + 1) % 3]); speak(`Voice volume ${prefs.volume.toLowerCase()}.`); },
    units: () => { setPref('units', prefs.units === 'feet' ? 'steps' : 'feet'); if (S.route) rebuildInstructions(); },
    avoidStairs: () => setPref('avoidStairs', !prefs.avoidStairs),
    language: () => speak('English is the only language in this prototype.'),
    shareLocation: () => setPref('shareLocation', !prefs.shareLocation),
    suggestions: () => setPref('suggestions', !prefs.suggestions),
    vibration: () => setPref('vibration', !prefs.vibration),
    voice: () => setPref('voice', !prefs.voice),
    countdown: () => { const v = [10, 20, 30, 60]; setPref('countdown', v[(v.indexOf(prefs.countdown) + 1) % v.length]); },
  };
  function wirePhone() {
    const scr = $('#screen');
    scr.addEventListener('click', e => {
      const t = e.target.closest('[data-act],[data-dest],[data-opt],[data-set],[data-q],[data-delclass]'); if (!t) return;
      if (t.dataset.delclass) return removeClass(+t.dataset.delclass, 'User');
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
      if (e.target.id === 'classForm') addClass({ course: $('#acCourse').value.trim(), roomId: $('#acRoom').value, time: $('#acTime').value });
      if (e.target.id === 'inviteForm') {
        const name = $('#cgName').value.trim(), phone = $('#cgPhone').value.trim();
        if (!name || !phone) return speak('Please enter a name and a phone number.');
        sendInvite({ name, phone });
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
      ['Barometer', 'sim', `${pressure.toFixed(2)} hPa → floor ${floorEst}`, 'Confirms the floor after elevator or stairs (Stevie).'],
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
    $('#outbox').innerHTML = S.outbox.length ? S.outbox.map(m => `<div class="msg ${m.kind || ''}"><b>To ${esc(m.to)}</b> · ${esc(m.channel)} · ${clock(m.t)}<br>${esc(m.body)}</div>`).join('') : '<div class="small">No messages sent.</div>';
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
    if (!S.scenario && t - S.lastSuggest > 20000) { S.lastSuggest = t; maybeSuggest(); }
    if (t - lastSensors > 500) { lastSensors = t; if ($('#p-sensors').classList.contains('on')) renderSensors(); if ($('#p-caretaker').classList.contains('on')) renderCaretaker(); renderLog(); if (S.baro) drawMap(); }
  }

  // class suggestion about 20 minutes before the next class (unless the user turned suggestions off)
  function maybeSuggest() {
    if (S.navigating || S.screen !== 'home' || !prefs.accepted || !prefs.setupDone || S.review || S.emergency) return false;
    const c = nextClass();
    if (!c || c.start - now() > SUGGEST_BEFORE_MIN * 60e3 || S.suggested.has(c.start)) return false;
    if (!prefs.suggestions) {
      if (!S.suggestSkipped.has(c.start)) { S.suggestSkipped.add(c.start); log('ROUTE', `Class suggestion for ${c.course} not given: suggestions are off`); }
      return false;
    }
    log('ROUTE', `Suggestion: next class in ${Math.max(0, Math.round((c.start - now()) / 60e3))} minutes`);
    showNextClass(true); return true;
  }

  // ---------------- caretaker's phone (second device, simulated in the console) ----------------
  let cgKey = null;
  function cgDirty() { cgKey = null; }
  const CLASS_ROOMS = () => E.rooms.filter(r => ['classroom', 'lecture hall', 'lab', 'office', 'study'].includes(r.type));
  const roomOptions = sel => CLASS_ROOMS().map(r => `<option value="${r.id}" ${r.id === sel ? 'selected' : ''}>${esc(bname(r.b))} · ${esc(r.name)}${r.sub ? ' — ' + esc(r.sub) : ''}</option>`).join('');
  const classRow = (k = {}) => `<div class="cg-row"><input class="field" name="course" placeholder="Course" value="${esc(k.course || '')}" aria-label="Course"><select class="field" name="room" aria-label="Room">${roomOptions(k.roomId)}</select><input class="field" type="time" name="time" value="${esc(k.time || '')}" aria-label="Start time"><button type="button" class="b" data-cg="delrow" title="Remove row">✕</button></div>`;
  const readRows = root => $$('.cg-row', root).map(r => ({ course: r.querySelector('[name=course]').value.trim(), roomId: r.querySelector('[name=room]').value, time: r.querySelector('[name=time]').value })).filter(k => k.course && k.time);
  function readSetupForm() {
    const f = $('#cgSetupForm'); if (!f) return null;
    return { language: f.language.value, units: f.units.value, avoidStairs: f.avoidStairs.checked, contact: { name: f.cname.value.trim(), phone: f.cphone.value.trim() }, classes: readRows($('#cgClasses')) };
  }
  function renderCaretaker(force) {
    const el = $('#cgBody'); if (!el) return;
    const c = activeCaretaker() || pendingCaretaker();
    const key = JSON.stringify([prefs.caretakers, prefs.setupDone, S.review && S.review.i, S.permissionFrom, !!S.called, prefs.schedule, prefs.contact, prefs.userName, prefs.shareLocation]);
    if (!force && key === cgKey) return; cgKey = key;
    const u = esc(userName());
    $('#cgTitle').textContent = c ? `${c.name}'s phone · THEIA Caretaker` : 'Caretaker\'s phone · THEIA Caretaker';
    if (!c) { el.innerHTML = `<p class="small">No caretaker invited yet. On ${u}'s phone, say "Invite a caretaker" with a name and phone number, or use Settings → Invite a caretaker.</p>`; return; }
    if (c.status === 'invited') {
      el.innerHTML = `<div class="cg-msg"><b>Text message from THEIA</b><br>${u} invited you to be their THEIA caretaker.</div>
        <div class="ctrl"><button class="b on" data-cg="accept">Accept invite</button><button class="b" data-cg="decline">Decline</button></div>`;
      return;
    }
    const loc = S.called
      ? `<div class="cg-alert"><b>EMERGENCY ALERT</b><br>${u} may need help (${esc(S.called.reason)}).<br>${prefs.shareLocation ? `Location: <b>${esc(S.called.where)}</b>` : 'Location sharing is off.'}</div>`
      : `<div class="cg-msg"><b>${u}'s location:</b> hidden. You can see it only during an emergency.</div>`;
    let body;
    if (S.review) body = `<div class="cg-msg">Waiting for ${u} to confirm each setting on their phone (${S.review.i + 1} of ${S.review.items.length}).</div>`;
    else if (!prefs.setupDone && c.canSetup) {
      const t1 = hhmm(now() + 20 * 60e3), t2 = hhmm(now() + 2 * 3600e3);
      body = `<form id="cgSetupForm" class="cg-form">
        <div class="group-h" style="margin:0">Set up THEIA for ${u}</div>
        <label>Language <select class="field" name="language"><option>English</option><option disabled>Español (not in this prototype)</option></select></label>
        <label>Distance units <select class="field" name="units"><option value="steps" selected>Steps</option><option value="feet">Feet</option></select></label>
        <label class="cg-check"><input type="checkbox" name="avoidStairs" checked> Avoid stairs</label>
        <div class="group-h" style="margin:4px 0 0">Emergency contact</div>
        <div class="cg-two"><input class="field" name="cname" value="${esc(c.name)}" aria-label="Contact name"><input class="field" name="cphone" value="${esc(c.phone)}" aria-label="Contact phone"></div>
        <div class="group-h" style="margin:4px 0 0">Class schedule</div>
        <div id="cgClasses">${classRow({ course: 'CptS 484 — Software Requirements', roomId: 'dana-3-B2', time: t1 })}${classRow({ course: 'Office hours, Accessibility Services', roomId: 'sloan-2-IL', time: t2 })}</div>
        <div><button type="button" class="b" data-cg="addrow">+ Add a class</button></div>
        <button class="b on">Send to ${u} to confirm</button>
      </form>`;
    } else if (!prefs.setupDone) {
      body = S.permissionFrom
        ? `<div class="cg-msg">Waiting for ${u} to allow or decline on their phone…</div>`
        : `<p class="small" style="margin:0">You're ${u}'s caretaker. Setup isn't finished.</p><div class="ctrl"><button class="b on" data-cg="ask">Ask ${u} for permission to complete setup</button></div>`;
    } else {
      const list = schedule();
      body = `<div class="group-h" style="margin:0">${u}'s class schedule</div>
        ${list.length ? list.map(k => `<div class="cg-item"><span><b>${esc(k.course)}</b><br><span class="small">${clock(k.start)} · ${esc(roomLabel(k.roomId))}</span></span><button class="b" data-cg="delclass" data-i="${k.i}">Remove</button></div>`).join('') : '<p class="small">No classes.</p>'}
        <form id="cgClassForm" class="cg-form">${classRow({ course: '', roomId: 'sloan-1-T2', time: hhmm(now() + 4 * 3600e3) })}<div><button class="b on">Add class</button></div></form>
        <div class="group-h" style="margin:6px 0 0">Emergency contact</div>
        <form id="cgContactForm" class="cg-form"><div class="cg-two"><input class="field" name="cname" value="${esc(prefs.contact ? prefs.contact.name : '')}" placeholder="Name" aria-label="Contact name"><input class="field" name="cphone" value="${esc(prefs.contact ? prefs.contact.phone : '')}" placeholder="Phone" aria-label="Contact phone"></div><div><button class="b on">Save contact</button></div></form>
        <p class="small" style="margin:0">As a caretaker you can update the class schedule and emergency contact. Other settings belong to ${u}.</p>`;
    }
    el.innerHTML = loc + body;
  }
  function wireCaretaker() {
    const p = $('#p-caretaker');
    p.addEventListener('click', e => {
      const t = e.target.closest('[data-cg]'); if (!t) return;
      const a = t.dataset.cg;
      if (a === 'accept') caretakerAccept();
      else if (a === 'decline') caretakerDecline();
      else if (a === 'ask') caretakerRequestSetup();
      else if (a === 'addrow') $('#cgClasses').insertAdjacentHTML('beforeend', classRow({}));
      else if (a === 'delrow') t.closest('.cg-row').remove();
      else if (a === 'delclass') removeClass(+t.dataset.i, (activeCaretaker() || {}).name || 'Caretaker');
      renderCaretaker();
    });
    p.addEventListener('submit', e => {
      e.preventDefault(); const f = e.target;
      if (f.id === 'cgSetupForm') caretakerSubmitSetup(readSetupForm());
      if (f.id === 'cgClassForm') { const k = readRows(f)[0]; if (k) caretakerAddClass(k); }
      if (f.id === 'cgContactForm') caretakerSetContact({ name: f.cname.value.trim(), phone: f.cphone.value.trim() });
      renderCaretaker();
    });
  }
  // used by scenario scripts: the same actions as the buttons on the caretaker's phone
  const CG = {
    accept: caretakerAccept, requestSetup: caretakerRequestSetup,
    submitSetup() { renderCaretaker(true); caretakerSubmitSetup(readSetupForm()); },
    addClass: caretakerAddClass,
  };
  function showConsoleTab(name) { const b = $(`.tabs button[data-tab="${name}"]`); if (b) b.click(); }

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
      if (b.dataset.tab === 'caretaker') renderCaretaker(true);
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
    $('#evClear').onclick = () => { S.obstacles = []; log('SIM', 'Obstacles and closures cleared'); if (S.navigating) replan('obstacles cleared', true); drawMap(); };
    $('#evBlock').onclick = blockHallwayAhead;
    $('#appFresh').onclick = () => { stopScenario(); resetWorld({ pos: { b: 'sloan', f: 1, x: 24, y: 13 }, heading: 'N', profile: 'fresh', name: 'Rosa' }); readNotice(); };
    $('#appDemo').onclick = () => { stopScenario(); resetWorld({ pos: { b: 'sloan', f: 2, x: 24, y: 12 }, heading: 'W', profile: 'demo' }); };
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
      capture: null, review: null, permissionFrom: null, suggested: new Set(), suggestSkipped: new Set(),
      busyUntil: 0, followView: true, moveMode: o.moveMode || 'auto', simMs: o.simMs || 700, scenarioCountdown: o.countdown || null, sheet: false,
    });
    S.routeToken++; S.lost.reset(); S.lastMoveAt = now();
    S.pos = { ...o.pos }; S.heading = o.heading || 'N';
    loadProfile(o.profile || 'demo', o.name);
    resetDemoSchedule();
    if (o.avoidStairs !== undefined) { prefs.avoidStairs = o.avoidStairs; savePrefs(); log('SETTINGS', `Routes = ${o.avoidStairs ? 'Avoid stairs' : 'Fastest'} (set for this scenario)`); }
    $('#speed').value = S.simMs; $('#speedVal').textContent = `${S.simMs} ms/3 steps`;
    cgDirty(); go(prefs.accepted ? 'home' : 'disclaimer'); drawMap(); syncControls(); renderCaretaker(true);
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
    { id: 'stevie', group: 'Updated AS-IS/TO-BE scenarios', title: '1 · Stevie — indoor navigation to Room 205',
      asis: 'Stevie is blind and needs Room 205 on the second floor of a building he doesn\'t know well. He isn\'t sure when to turn, turns too early and walks into a wall. He can\'t find the elevator or tell which floor he\'s on.',
      tobe: '"Take me to Room 205." Beacons locate him and THEIA sees the room is on floor 2. It says "Walk ahead 9 steps, then turn left", speaking and vibrating just before each turn. It guides him to the elevator and its call button, confirms floor 2 with the barometer, catches a wrong turn and recalculates, and tells him when he is approaching and when he has arrived.',
      async run(c) {
        c.reset({ pos: { b: 'sloan', f: 1, x: 5, y: 4 }, heading: 'W', name: 'Stevie' });
        c.caption('<b>AS-IS:</b> Stevie needs Room 205 on floor 2 of a building he doesn\'t know. He turns too early and walks into a wall, can\'t find the elevator, and can\'t tell which floor he is on.'); await c.wait(4500);
        c.caption('<b>TO-BE:</b> Stevie holds the Talk button and says "Take me to Room 205".');
        await c.say('Take me to Room 205');
        await c.until(() => S.navigating || S.screen === 'pick');
        if (S.screen === 'pick') await c.say('Option one');
        c.caption('<b>TO-BE:</b> Bluetooth beacons place him on floor 1. Room 205 is on floor 2. "Walk ahead 9 steps, then turn left." THEIA speaks and vibrates just before each turn.');
        await c.until(() => S.riding);
        c.caption('<b>TO-BE:</b> At the elevator, THEIA tells him where the call button is. The barometer tracks the ride.');
        await c.until(() => !S.riding && S.pos.f === 2);
        c.caption('<b>TO-BE:</b> The barometer confirms floor 2 and guidance continues. Now Stevie misses a turn…');
        S.wrongTurn = true; syncControls();
        await c.until(() => S.log.some(l => l.msg.startsWith('Recalculated (wrong turn)')));
        c.caption('<b>TO-BE:</b> THEIA noticed he left the route, recalculated from where he is, and gave new directions.');
        await c.until(() => S.said.has('a') || S.arrived);
        if (!S.arrived) c.caption('<b>TO-BE:</b> "Approaching Room 205…"');
        await c.until(() => S.arrived);
        c.caption('✓ Stevie reached Room 205 on floor 2: told when to turn, guided to the elevator, floor confirmed, wrong turn corrected.');
      } },
    { id: 'calvin', group: 'Updated AS-IS/TO-BE scenarios', title: '2 · Calvin — chair in the hallway, then a fall',
      asis: 'Someone left a chair in Calvin\'s path. He doesn\'t notice it until he trips and falls. He is alone, so nobody knows he fell, and he has trouble calling for help and explaining where he is.',
      tobe: 'The camera and sensors detect the chair about 9 steps ahead. THEIA shows STOP, plays a warning tone, vibrates and says "Stop. Chair ahead in about 9 steps", then reroutes him around it. Later he falls: THEIA asks "Did you fall? Are you okay?" with a countdown. He doesn\'t respond, so THEIA contacts his emergency contact with the building, floor and nearest room.',
      async run(c) {
        c.reset({ pos: { b: 'sloan', f: 1, x: 24, y: 13 }, heading: 'N', name: 'Calvin', countdown: 12 });
        c.caption('<b>AS-IS:</b> A chair was left in Calvin\'s path. He trips on it and falls, alone, and can\'t easily call for help or say where he is.'); await c.wait(4500);
        c.caption('<b>TO-BE:</b> Calvin walks down the hallway with THEIA guiding him to Room 104.');
        await c.say('Take me to room 104');
        await c.until(() => S.navigating || S.screen === 'pick'); if (S.screen === 'pick') await c.say('Option one');
        await c.until(() => S.route && S.route.idx >= 2);
        const P = S.route.path; const spot = P.find((p, k) => k > S.route.idx + 3 && p.x === 12);
        S.obstacles.push({ b: spot.b, f: spot.f, x: spot.x, y: spot.y, label: 'Chair', detected: false });
        log('SIM', 'Someone left a chair in the hallway (not yet sensed)'); drawMap();
        c.caption('A chair is in the hallway ahead (dashed orange). THEIA doesn\'t know about it until its sensors pick it up.');
        await c.until(() => S.screen === 'obstacle');
        c.caption('<b>TO-BE:</b> "Stop. Chair ahead in about 9 steps." STOP screen, warning tone and vibration. THEIA recalculated a way around the chair.');
        await c.until(() => S.arrived || (S.pos.x <= 9 && S.pos.y >= 11));
        await c.wait(1200);
        c.caption('<b>TO-BE:</b> Later, Calvin trips and falls. The accelerometer detects a sudden drop and impact.');
        simulateFall();
        await c.until(() => S.emergency);
        c.caption('<b>TO-BE:</b> "Did you fall? Are you okay?" A countdown starts (12 s for the demo). Calvin doesn\'t respond…');
        await c.until(() => S.screen === 'called', 30000);
        c.caption('✓ THEIA contacted Calvin\'s emergency contact and shared the building, floor and nearest room. See "Log & outbox".');
      } },
    { id: 'rosa', group: 'Updated AS-IS/TO-BE scenarios', title: '3 · Rosa — caretaker helps with first-time setup',
      asis: 'Setup asks Rosa to read screens and fill in forms for her language, distance units, emergency contacts and class schedule. Her brother Marcus has to take her phone and use her account, and she can\'t easily check what he entered.',
      tobe: 'On first launch THEIA reads the privacy and health notice aloud, and Rosa chooses location sharing by voice. She says "Invite a caretaker" with Marcus\'s name and number. Marcus accepts on his own phone and, with Rosa\'s permission, completes setup. THEIA reads every setting back and Rosa confirms or removes each one by voice. Later Marcus adds a class. He sees her location only during an emergency.',
      async run(c) {
        c.reset({ pos: { b: 'sloan', f: 1, x: 24, y: 13 }, heading: 'N', profile: 'fresh', name: 'Rosa' });
        showConsoleTab('caretaker');
        c.caption('<b>AS-IS:</b> Setup expects Rosa to read screens and fill in forms. Her brother Marcus has to take her phone and use her account, and she can\'t check what he entered.'); await c.wait(4500);
        c.caption('<b>TO-BE:</b> First launch. THEIA reads the privacy and health notice aloud: it is not a medical device and doesn\'t replace her cane. Rosa chooses whether her location can be shared in an emergency.');
        readNotice();
        await c.say('Yes');
        c.caption('<b>TO-BE:</b> Rosa says "Invite a caretaker", then Marcus\'s name and phone number.');
        await c.say('Invite a caretaker');
        await c.say('Marcus, 509 555 0123');
        c.caption('<b>TO-BE:</b> Marcus gets a text and accepts on his own phone (Caretaker app tab).');
        await c.quiet(); await c.wait(1200); CG.accept();
        await c.quiet();
        c.caption('<b>TO-BE:</b> Marcus asks to complete setup. THEIA asks Rosa for permission, and she says "Yes".');
        CG.requestSetup();
        await c.say('Yes');
        c.caption('<b>TO-BE:</b> On his phone, Marcus enters English, steps, avoid stairs on, himself as emergency contact, and her class schedule.');
        await c.wait(3000); CG.submitSetup();
        c.caption('<b>TO-BE:</b> THEIA reads every setting back. Rosa confirms each by voice, and removes the office hours she already cancelled.');
        while (S.review) {
          await c.quiet();
          const it = S.review && S.review.items[S.review.i]; if (!it) break;
          await c.say(it.key === 'class' && /Office hours/.test(it.value.course) ? 'Remove' : 'Keep');
        }
        await c.quiet();
        c.caption('<b>TO-BE:</b> Later, Marcus adds a class from his phone and THEIA tells Rosa. His app shows her location as hidden: he sees it only during an emergency.');
        await c.wait(1500);
        CG.addClass({ course: 'MATH 216 — Discrete Math', roomId: 'sloan-1-T2', time: hhmm(now() + 4 * 3600e3) });
        await c.quiet();
        c.caption('✓ Rosa\'s setup is done with Marcus\'s help, every setting confirmed by voice. See Settings on her phone and the Caretaker app tab.');
      } },
    { id: 'emily', group: 'Updated AS-IS/TO-BE scenarios', title: '4 · Emily — class reminder and alternate routes',
      asis: 'Emily has back-to-back classes in two buildings. She plans each route herself and often leaves late. She always takes the same route, through a crowded main hallway at class change and up stairs she\'d rather avoid.',
      tobe: 'About 20 minutes before class: "Your next class is in Dana Hall Room 310. Would you like directions?" She says "Yes". THEIA offers an accessible route with no stairs, the fastest route, and a quiet back-hallway route that avoids crowds. "Option one" takes her to the elevator, along the outdoor walkway to Dana Hall and up to floor 3. A hallway on her route is blocked, so THEIA reroutes and tells her. When she turns suggestions off, THEIA stops suggesting until she turns them back on.',
      async run(c) {
        c.reset({ pos: { b: 'sloan', f: 2, x: 24, y: 13 }, heading: 'N', simMs: 300, name: 'Emily' });
        c.caption('<b>AS-IS:</b> Emily has back-to-back classes in two buildings. She plans every route herself and always takes the same one, through a crowded hallway and up stairs.'); await c.wait(4500);
        c.caption('<b>TO-BE:</b> About 20 minutes before her next class, THEIA offers directions.');
        showNextClass(true);
        await c.wait(1500);
        await c.say('Yes');
        await c.until(() => S.screen === 'pick' || S.navigating);
        c.caption('<b>TO-BE:</b> Up to three routes: 1 accessible (no stairs), 2 fastest, 3 quiet back hallway that avoids crowds. Emily says "Option one".');
        if (S.screen === 'pick') await c.say('Option one');
        c.caption('<b>TO-BE:</b> Elevator down, the outdoor walkway to Dana Hall (GPS, simulated), then up to floor 3. Sped up for the demo.');
        await c.until(() => S.pos.b === 'dana' && !S.riding, 400000);
        await c.wait(1200);
        if (blockHallwayAhead()) c.caption('<b>TO-BE:</b> A hallway on her route is blocked (red). THEIA found a new route and told her about the change.');
        await c.until(() => S.arrived, 400000);
        c.caption('<b>TO-BE:</b> She arrives at Room 310. Now Emily turns class suggestions off.');
        await c.say('Turn off suggestions');
        await c.quiet();
        c.caption('<b>TO-BE:</b> With suggestions off, THEIA doesn\'t suggest the next class (see the log) until she turns them back on.');
        DEMO_SCHEDULE[0].start = now() - 10 * 60e3; DEMO_SCHEDULE[1].start = now() + 15 * 60e3;   // she is in class; the next one is 15 minutes away
        go('home'); maybeSuggest(); await c.wait(2500);
        await c.say('Turn on suggestions');
        c.caption('✓ Class reminder, three route choices, reroute around a blocked hallway, and suggestions under Emily\'s control.');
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
    { id: 'reroute', group: 'Top-priority sub-scenarios (indoor navigation)', title: 'What if the user asks for a different route?',
      asis: '—', tobe: 'Mid-route the user says "Give me a different route". THEIA reads the route options again from the current position and switches to the one picked.',
      async run(c) {
        c.reset({ pos: { b: 'sloan', f: 1, x: 24, y: 13 }, heading: 'N' });
        await c.say('Take me to room 205');
        await c.until(() => S.navigating || S.screen === 'pick'); if (S.screen === 'pick') await c.say('Option one');
        await c.until(() => S.route && S.route.idx >= 3);
        await c.say('Give me a different route');
        await c.until(() => S.screen === 'pick' || S.navigating);
        if (S.screen === 'pick') await c.say(S.options.length > 1 ? 'Option two' : 'Option one');
        c.caption('THEIA recalculated the routes from the current position and switched to the new choice.');
        await c.until(() => S.arrived, 200000);
        c.caption('✓ Arrived at Room 205 on the route the user asked for.');
      } },
    { id: 'calvin-ok', group: 'Variations and other features', title: 'Calvin — "I\'m okay" cancels the fall alert',
      asis: '—', tobe: 'After a fall, THEIA asks "Did you fall? Are you okay?". Calvin says "I\'m okay", so THEIA cancels the alert, contacts no one, and directions continue.',
      async run(c) {
        c.reset({ pos: { b: 'sloan', f: 2, x: 24, y: 12 }, heading: 'W', name: 'Calvin', countdown: 20 });
        await c.say('Take me to the restroom');
        await c.until(() => S.navigating || S.screen === 'pick'); if (S.screen === 'pick') await c.say('Option one');
        await c.until(() => S.route && S.route.idx >= 4);
        c.caption('The accelerometer records a sudden drop followed by an impact.');
        simulateFall();
        await c.wait(5000);
        await c.say('I\'m okay');
        await c.until(() => !S.emergency);
        c.caption('THEIA cancelled the alert. No one was contacted, and directions continue.');
        await c.until(() => S.arrived);
        c.caption('✓ Alert cancelled by voice; arrived at the restroom.');
      } },
    { id: 'lost', group: 'Variations and other features', title: 'Lost detection (walking in circles)',
      asis: 'A user lost in an unfamiliar building may not be able to explain where they are.',
      tobe: 'THEIA notices the user keeps walking back and forth with no destination and asks "Are you okay?". No answer, so it calls the emergency contact with the location.',
      async run(c) {
        c.reset({ pos: { b: 'dana', f: 2, x: 17, y: 12 }, heading: 'W', moveMode: 'manual', countdown: 12 });
        c.caption('The user walks back and forth in Dana Hall without a destination. Lost detection watches the movement (countdown shortened to 12 s).');
        let n = 0;
        while (!S.emergency && n < 60) { manual(n % 7 === 6 ? 'around' : 'fwd'); n++; await c.wait(420); }
        await c.until(() => S.emergency);
        c.caption('THEIA thinks the user is lost and asks if they are okay. No response…');
        await c.until(() => S.screen === 'called', 30000);
        c.caption('✓ THEIA called the emergency contact and shared the location. See "Log & outbox".');
      } },
    { id: 'two', group: 'Variations and other features', title: 'Room 201 is in 2 buildings (Screens 2–3)',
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
    { id: 'explore', group: 'Variations and other features', title: 'What\'s around me + read a sign (Screen 7)',
      asis: '—', tobe: 'THEIA lists nearby places relative to the way the user is facing, and reads the nearest room sign with camera text recognition (simulated).',
      async run(c) {
        c.reset({ pos: { b: 'sloan', f: 2, x: 24, y: 12 }, heading: 'W' });
        await c.say('What\'s around me?');
        await c.wait(1500);
        await c.say('Read this sign');
        await c.quiet();
        c.caption('✓ Explore mode and sign reading.');
      } },
    { id: 'heat', group: 'Variations and other features', title: 'Heat / smoke detected',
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
  wirePhone(); wireConsole(); wireCaretaker(); renderScenarios(); render(true); renderCaretaker(true);
  requestAnimationFrame(() => drawMap());
  if (!prefs.accepted) setTimeout(() => { if (S.screen === 'disclaimer' && !S.scenario) readNotice(); }, 800);   // some browsers only speak after the first tap; "Read the notice aloud" covers that
  setInterval(tick, 100);
  log('SIM', 'THEIA prototype loaded');
  window.THEIA = { S, E, handleCommand, runScenario: id => runScenario(SCENARIOS.find(s => s.id === id)), SCENARIOS, prefs, CG };
})();
