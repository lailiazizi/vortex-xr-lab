// ---------------------------------------------------------------------------
// Zero, the Vortex XR Lab's AI companion: a round little robot (white shell, black face
// screen with a glowing ring and a happy face, little jets, or two side wheels) that flies up next to
// you in the lab scan, faces you and talks you through the tour, with its own recorded voice
// (avatar/voice/, made with tools/make-voice.py; the device's voice for anything not recorded) and
// subtitles. Works in the normal viewer, on phones, in VR (Quest) and in AR.
// The words come from avatar/script.json, so the script can be changed without touching code.
// Built from simple shapes and a drawn face so it stays light on phones.
// ---------------------------------------------------------------------------
import * as pc from 'playcanvas';

export function createGuide({ app, camera, layer, floorWorldY = () => 0, worldScale = () => 1, button, subtitle, scriptUrl, onNext,
  flying = false,          // hover with little jets instead of rolling on wheels
  homeSpot = null,         // () => Vec3: a fixed place to stay (otherwise: next to you, in view)
  appearFrom = null,       // () => Vec3: where it comes from when it appears
  introKey = 'intro'       // which line of the script to say first
}) {
  const NAME = 'Zero';
  const state = {
    on: false, script: null, voice: null,
    speaking: false, queue: [], mouth: 0, pulse: 0, t: 0, sayId: 0,
    target: null, placeNext: false, placeDelay: 0, appear: 0, hop: 0,
    sub: '', xrButtons: {}, yaw: 0, lean: 0, wander: 0
  };

  // ---- materials ----
  function mat(r, g, b, { glow = 0, gloss = 0.75, metal = 0 } = {}) {
    const m = new pc.StandardMaterial();
    m.diffuse = new pc.Color(r, g, b);
    m.emissive = new pc.Color(r * glow, g * glow, b * glow);
    m.gloss = gloss; m.metalness = metal; m.useMetalness = true;
    m.update();
    return m;
  }
  const mats = {
    shell: mat(0.9, 0.9, 0.92, { glow: 0.25, gloss: 0.85 }),
    bezel: mat(0.32, 0.34, 0.4, { glow: 0.1, gloss: 0.7, metal: 0.3 }),
    wheel: mat(0.36, 0.36, 0.38, { glow: 0.12, gloss: 0.4 }),
    grille: mat(0.22, 0.22, 0.24, { glow: 0.05, gloss: 0.3 }),
    band: mat(1, 0.96, 0.9, { glow: 1.2 }),
    top: mat(0.25, 0.27, 0.32, { glow: 0.1, gloss: 0.8 }),
    led: mat(0.6, 0.85, 1, { glow: 1.5 })
  };
  function part(parent, type, material, pos, scale, euler) {
    const e = new pc.Entity(type);
    e.addComponent('render', { type, material, layers: [layer.id], castShadows: false });
    e.setLocalPosition(...pos);
    e.setLocalScale(...scale);
    if (euler) e.setLocalEulerAngles(...euler);
    parent.addChild(e);
    return e;
  }

  // ---- the face: drawn on a canvas, shown on a round screen ----
  const FACE = 256;
  const faceCanvas = document.createElement('canvas');
  faceCanvas.width = faceCanvas.height = FACE;
  const fg = faceCanvas.getContext('2d');
  const faceTex = new pc.Texture(app.graphicsDevice, {
    width: FACE, height: FACE, format: pc.PIXELFORMAT_SRGBA8, mipmaps: false,
    minFilter: pc.FILTER_LINEAR, magFilter: pc.FILTER_LINEAR,
    addressU: pc.ADDRESS_CLAMP_TO_EDGE, addressV: pc.ADDRESS_CLAMP_TO_EDGE
  });
  let faceKey = '';
  function drawFace(mouthOpen, blink) {
    const key = `${Math.round(mouthOpen * 6)}|${blink ? 1 : 0}`;
    if (key === faceKey) return;
    faceKey = key;
    const c = FACE / 2, g = fg;
    g.setTransform(-1, 0, 0, -1, FACE, FACE);   // the screen shows the canvas turned round
    g.clearRect(0, 0, FACE, FACE);
    // glowing ring
    g.save();
    g.shadowColor = 'rgba(255, 220, 180, 0.95)'; g.shadowBlur = 16;
    g.beginPath(); g.arc(c, c, c - 12, 0, Math.PI * 2);
    g.strokeStyle = '#fff3e4'; g.lineWidth = 7; g.stroke();
    g.restore();
    // black glass
    const grad = g.createRadialGradient(c - 30, c - 40, 10, c, c, c - 14);
    grad.addColorStop(0, '#1c1f26'); grad.addColorStop(1, '#050608');
    g.beginPath(); g.arc(c, c, c - 15, 0, Math.PI * 2); g.fillStyle = grad; g.fill();
    // face, glowing white
    g.save();
    g.shadowColor = 'rgba(255,255,255,0.9)'; g.shadowBlur = 10;
    g.strokeStyle = '#ffffff'; g.fillStyle = '#ffffff'; g.lineCap = 'round';
    // happy eyes ∩ ∩ (or closed lines when blinking)
    g.lineWidth = 10;
    for (const x of [c - 48, c + 48]) {
      g.beginPath();
      if (blink) { g.moveTo(x - 22, c - 14); g.lineTo(x + 22, c - 14); }
      else g.arc(x, c - 6, 22, Math.PI * 1.08, Math.PI * 1.92);
      g.stroke();
    }
    // blush lines
    g.lineWidth = 4; g.globalAlpha = 0.7;
    for (const x of [c - 58, c + 38]) {
      for (let i = 0; i < 3; i++) { g.beginPath(); g.moveTo(x + i * 10, c + 14); g.lineTo(x + i * 10, c + 32); g.stroke(); }
    }
    g.globalAlpha = 1;
    // mouth: a smile that opens when talking
    if (mouthOpen < 0.08) {
      g.lineWidth = 9;
      g.beginPath(); g.arc(c, c + 22, 18, Math.PI * 0.2, Math.PI * 0.8); g.stroke();
    } else {
      const w = 22 - mouthOpen * 4, h = 6 + mouthOpen * 20;
      g.beginPath(); g.ellipse(c, c + 36, w, h, 0, 0, Math.PI * 2); g.fill();
    }
    g.restore();
    faceTex.setSource(faceCanvas);
  }
  drawFace(0, false);
  const faceMat = new pc.StandardMaterial();
  faceMat.useLighting = false;
  faceMat.diffuse = new pc.Color(0, 0, 0);
  faceMat.emissive = new pc.Color(1, 1, 1);
  faceMat.emissiveMap = faceTex;
  faceMat.opacityMap = faceTex;
  faceMat.opacityMapChannel = 'a';
  faceMat.blendType = pc.BLEND_NORMAL;
  faceMat.depthWrite = false;
  faceMat.update();

  // ---- build Zero (about 0.6 m tall at full size; its front is -Z) ----
  const root = new pc.Entity('zero');
  const body = new pc.Entity('zero-body'); root.addChild(body);
  part(body, 'sphere', mats.shell, [0, 0.34, 0], [0.62, 0.58, 0.58]);                  // shell
  part(body, 'cylinder', mats.band, [0, 0.215, 0], [0.585, 0.008, 0.585]);              // glowing belt line
  part(body, 'cylinder', mats.bezel, [0, 0.36, -0.262], [0.44, 0.08, 0.44], [90, 0, 0]); // face bezel
  part(body, 'plane', faceMat, [0, 0.36, -0.304], [0.41, 1, 0.41], [-90, 0, 0]);      // face screen
  part(body, 'cylinder', mats.top, [0, 0.598, 0], [0.26, 0.012, 0.26]);                  // top panel
  const topLed = part(body, 'sphere', mats.led, [0, 0.606, -0.06], [0.03, 0.012, 0.03]);
  part(body, 'sphere', mats.bezel, [-0.22, 0.56, 0.06], [0.07, 0.07, 0.07]);            // little side knob
  const wheels = flying ? [] : [-1, 1].map((s) => {
    const w = new pc.Entity('wheel'); w.setLocalPosition(s * 0.27, 0.135, 0.02); root.addChild(w);
    part(w, 'cylinder', mats.wheel, [0, 0, 0], [0.27, 0.12, 0.27], [0, 0, 90]);
    part(w, 'cylinder', mats.grille, [s * 0.062, 0, 0], [0.19, 0.008, 0.19], [0, 0, 90]);   // speaker grille
    return w;
  });
  // flying: glowing jet pods at the sides and a jet underneath
  const jets = [];
  if (flying) {
    const jetMat = mat(0.55, 0.85, 1, { glow: 2 });
    for (const s of [-1, 1]) {
      const pod = new pc.Entity('pod'); pod.setLocalPosition(s * 0.3, 0.3, 0.02); body.addChild(pod);
      part(pod, 'cylinder', mats.wheel, [0, 0, 0], [0.16, 0.09, 0.16], [0, 0, 90]);
      jets.push(part(pod, 'cylinder', jetMat, [s * 0.047, 0, 0], [0.11, 0.006, 0.11], [0, 0, 90]));
    }
    part(body, 'cylinder', mats.bezel, [0, 0.07, 0], [0.2, 0.03, 0.2]);
    jets.push(part(body, 'cylinder', jetMat, [0, 0.052, 0], [0.15, 0.008, 0.15]));
  }
  // soft glow on the floor (not when flying)
  const ringMat = new pc.StandardMaterial();
  ringMat.diffuse = new pc.Color(0, 0, 0); ringMat.emissive = new pc.Color(0.22, 0.16, 0.1);
  ringMat.blendType = pc.BLEND_ADDITIVE; ringMat.depthWrite = false; ringMat.update();
  if (!flying) part(root, 'cylinder', ringMat, [0, 0.005, 0], [0.7, 0.002, 0.6]);

  // speech bubble above Zero, for VR / AR (the page's subtitles can't be seen there)
  const BW = 1024, BH = 256;
  const bubbleCanvas = document.createElement('canvas');
  bubbleCanvas.width = BW; bubbleCanvas.height = BH;
  const bubbleTex = new pc.Texture(app.graphicsDevice, {
    width: BW, height: BH, format: pc.PIXELFORMAT_SRGBA8, mipmaps: true,
    minFilter: pc.FILTER_LINEAR_MIPMAP_LINEAR, magFilter: pc.FILTER_LINEAR,
    addressU: pc.ADDRESS_CLAMP_TO_EDGE, addressV: pc.ADDRESS_CLAMP_TO_EDGE
  });
  const bubbleMat = new pc.StandardMaterial();
  bubbleMat.useLighting = false; bubbleMat.diffuse = new pc.Color(0, 0, 0);
  bubbleMat.emissive = new pc.Color(1, 1, 1); bubbleMat.emissiveMap = bubbleTex;
  bubbleMat.opacityMap = bubbleTex; bubbleMat.opacityMapChannel = 'a';
  bubbleMat.blendType = pc.BLEND_NORMAL; bubbleMat.depthTest = false; bubbleMat.depthWrite = false;
  bubbleMat.cull = pc.CULLFACE_NONE; bubbleMat.update();
  const bubble = part(root, 'plane', bubbleMat, [0, 0.95, 0], [1.1, 1, 1.1 * BH / BW], [-90, 0, 0]);
  bubble.enabled = false;
  function drawBubble(text) {
    const g = bubbleCanvas.getContext('2d');
    g.setTransform(-1, 0, 0, -1, BW, BH);
    g.clearRect(0, 0, BW, BH);
    if (!text) return;
    g.font = '600 40px system-ui, sans-serif';
    const words = text.split(' '), lines = [];
    let line = '';
    for (const w of words) {
      const t = line ? line + ' ' + w : w;
      if (g.measureText(t).width > BW - 120 && line) { lines.push(line); line = w; } else line = t;
    }
    if (line) lines.push(line);
    const shown = lines.slice(0, 4), lh = 48, h = shown.length * lh + 40;
    const y0 = BH - h - 4;
    g.fillStyle = 'rgba(15,15,25,0.88)';
    g.beginPath(); g.roundRect(10, y0, BW - 20, h, 28); g.fill();
    g.strokeStyle = 'rgba(255,102,0,0.9)'; g.lineWidth = 4; g.stroke();
    g.fillStyle = '#fff'; g.textBaseline = 'top';
    shown.forEach((l, i) => g.fillText(l, 50, y0 + 20 + i * lh));
    bubbleTex.setSource(bubbleCanvas);
  }

  // a light just for Zero's layer
  const light = new pc.Entity('zero-light');
  light.addComponent('light', { type: 'directional', color: new pc.Color(1, 1, 1), intensity: 1.1, layers: [layer.id], castShadows: false });
  light.setEulerAngles(50, 25, 0);
  app.root.addChild(light);
  root.enabled = false;
  app.root.addChild(root);

  // ---- size and where to stand ----
  // full size next to you in the viewer, VR and life-size AR; small beside the model ("dollhouse")
  const mini = () => worldScale() < 0.5;
  const size = () => (mini() ? 0.45 : 1);
  const v1 = new pc.Vec3(), v2 = new pc.Vec3(), wanderTo = new pc.Vec3();
  function spotInView() {
    const cam = camera.getPosition();
    const f = camera.forward, r = camera.right;
    v1.set(f.x, 0, f.z); if (v1.lengthSq() < 1e-4) v1.set(0, 0, -1); v1.normalize();
    v2.set(r.x, 0, r.z).normalize();
    const pitch = Math.asin(pc.math.clamp(f.y, -1, 1));
    const aspect = app.xr?.active ? 1.5 : app.graphicsDevice.width / app.graphicsDevice.height;
    const narrow = pc.math.clamp((1.2 - aspect) / 0.7, 0, 1);       // 0 = wide screen, 1 = phone held upright
    let dist = pc.math.clamp(1.7 - pitch * 1.1, 1.3, 3) * (1 + 0.6 * narrow), side = 0.55 - 0.35 * narrow;
    if (mini()) { dist = 0.8; side = 0.35; }
    const lift = flying ? 0.75 * size() : 0;     // flying: hover about chest height
    return new pc.Vec3(cam.x + v1.x * dist + v2.x * side, floorWorldY() + lift, cam.z + v1.z * dist + v2.z * side);
  }

  // ---- speech ----
  const synth = window.speechSynthesis;
  function pickVoice() {
    if (!synth) return;
    const want = (state.script?.voice?.lang || 'en-GB').toLowerCase();
    const en = synth.getVoices().filter((v) => v.lang?.toLowerCase().startsWith('en'));
    // brighter, younger-sounding voices first (iPhone, Mac, Windows, Android / Chrome), then any of the wanted language
    const bright = ['samantha', 'karen', 'tessa', 'moira', 'kate', 'serena', 'martha', 'aria', 'jenny', 'ana', 'zira',
      'google uk english female', 'google us english', 'libby', 'sonia', 'maisie'];
    state.voice = null;
    for (const n of bright) { state.voice = en.find((v) => v.name.toLowerCase().includes(n)); if (state.voice) break; }
    state.voice = state.voice || en.find((v) => v.lang.toLowerCase() === want) || en[0] || null;
  }
  if (synth) { pickVoice(); synth.addEventListener?.('voiceschanged', pickVoice); }

  function showSub(text) {
    clearTimeout(state.subTimer);
    state.sub = text;
    subtitle.querySelector('span').textContent = text;
    subtitle.hidden = !text;
    drawBubble(text);
  }
  function stop() {
    state.sayId++;
    state.queue = [];
    state.speaking = false;
    if (synth) synth.cancel();
    if (state.clip) { try { state.clip.onended = null; state.clip.stop(); } catch (e) { /* already stopped */ } state.clip = null; }
    clearTimeout(state.fallbackTimer);
    showSub('');
  }
  const readTime = (s) => 600 + s.split(/\s+/).length * 330;
  function sayNext(id) {
    if (id !== state.sayId) return;
    const s = state.queue.shift();
    if (!s) {
      state.speaking = false;
      state.subTimer = setTimeout(() => showSub(''), 1500);
      return;
    }
    state.speaking = true;
    showSub(s);
    if (recorded(s)) { playRecorded(s, id); return; }
    speakDevice(s, id);
  }
  function speakDevice(s, id) {
    if (!synth) { state.fallbackTimer = setTimeout(() => sayNext(id), readTime(s)); return; }
    const u = new SpeechSynthesisUtterance(s);
    if (state.voice) u.voice = state.voice;
    u.lang = state.voice?.lang || state.script?.voice?.lang || 'en-GB';
    u.rate = state.script?.voice?.rate || 1.15;
    u.pitch = state.script?.voice?.pitch || 2;   // as high as speech goes (0–2): a small, childlike robot
    u.onboundary = () => { state.pulse = 1; };
    const started = performance.now();
    u.onend = () => {
      // some browsers "end" at once without speaking: keep the subtitle up long enough to read
      const left = readTime(s) * 0.6 - (performance.now() - started);
      if (left > 0) state.fallbackTimer = setTimeout(() => sayNext(id), left); else sayNext(id);
    };
    u.onerror = (e) => {
      if (e.error === 'interrupted' || e.error === 'canceled') return;
      state.fallbackTimer = setTimeout(() => sayNext(id), Math.max(0, readTime(s) - (performance.now() - started)));
    };
    synth.speak(u);
  }
  function say(text, sound = 'talk') {
    stop();
    if (!text) return;
    const id = state.sayId;
    state.queue = text.match(/[^.!?]+[.!?]*\s*/g)?.map((s) => s.trim()).filter(Boolean) || [text];
    for (const s of state.queue) if (recorded(s)) clip(s);   // start loading the recordings now
    const wait = chirp(sound);   // a little robot chirp, then the words
    state.pulse = 1;
    setTimeout(() => sayNext(id), 60 + wait);
  }

  // ---- robot chirps (tiny synth blips, Web Audio) ----
  let audio = null;
  function audioUnlock() {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
    } catch (e) { audio = null; }
  }
  const CHIRPS = {   // [start Hz, end Hz, ms] notes
    hello: [[1200, 2000, 70], [1600, 2600, 70], [2000, 3300, 110], [2600, 3600, 60]],
    talk: [[1500, 2300, 55], [2000, 1700, 55], [1800, 2600, 70]],
    bye: [[2200, 1300, 100], [1500, 900, 150]]
  };
  function chirp(kind) {
    const notes = CHIRPS[kind];
    if (!notes || !audio || state.script?.voice?.chirps === false) return 0;
    let t = audio.currentTime + 0.02;
    const out = audio.createGain(); out.gain.value = 0.11;
    const lp = audio.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 4500;
    out.connect(lp).connect(audio.destination);
    for (const [f0, f1, ms] of notes) {
      const d = ms / 1000, o = audio.createOscillator(), g = audio.createGain();
      o.type = 'triangle';
      o.frequency.setValueAtTime(f0, t);
      o.frequency.exponentialRampToValueAtTime(f1, t + d);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(1, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.001, t + d);
      o.connect(g).connect(out);
      o.start(t); o.stop(t + d + 0.02);
      t += d + 0.03;
    }
    return notes.reduce((s, n) => s + n[2] + 30, 0);
  }
  // ---- Zero's own recorded voice (avatar/voice/, made with tools/make-voice.py) ----
  const voiceBase = new URL('voice/', new URL(scriptUrl, location.href));
  const clips = new Map();
  const recorded = (s) => !!(audio && state.voiceFiles?.[s]);
  function clip(s) {
    if (!clips.has(s)) {
      clips.set(s, fetch(new URL(state.voiceFiles[s], voiceBase)).then((r) => r.arrayBuffer())
        .then((b) => new Promise((ok, no) => audio.decodeAudioData(b, ok, no))));
    }
    return clips.get(s);
  }
  async function playRecorded(s, id) {
    let buf = null;
    try { buf = await clip(s); } catch (e) { console.warn('Zero voice', s, e); }
    if (id !== state.sayId) return;
    if (!buf) { speakDevice(s, id); return; }
    if (!state.analyser) {
      state.analyser = audio.createAnalyser(); state.analyser.fftSize = 512;
      state.level = new Float32Array(state.analyser.fftSize);
      state.analyser.connect(audio.destination);
    }
    const src = audio.createBufferSource();
    src.buffer = buf;
    src.connect(state.analyser);
    src.onended = () => { if (state.clip === src) state.clip = null; sayNext(id); };
    state.clip = src;
    src.start();
  }
  function voiceLevel() {          // 0..1 loudness of the recording playing now (moves the mouth)
    if (!state.clip || !state.analyser) return -1;
    state.analyser.getFloatTimeDomainData(state.level);
    let sum = 0;
    for (const v of state.level) sum += v * v;
    return Math.min(1, Math.sqrt(sum / state.level.length) * 5);
  }

  function lineFor(stopInfo) {
    const s = state.script;
    return s?.stops?.[String(stopInfo.index + 1)]
      || (stopInfo.text?.trim() ? `${stopInfo.title}. ${stopInfo.text.trim()}` : `This is ${stopInfo.title}.`);
  }

  // ---- public ----
  async function loadScript() {
    if (state.script) return;
    try { state.script = await (await fetch(scriptUrl)).json(); } catch (e) { console.warn('Zero script', e); state.script = {}; }
    try { state.voiceFiles = (await (await fetch(new URL('manifest.json', voiceBase), { cache: 'no-cache' })).json()).lines; }
    catch (e) { state.voiceFiles = null; }   // no recordings: the device voice speaks
    pickVoice();
  }
  async function setOn(on) {
    state.on = on;
    button?.classList.toggle('active', on);
    button?.setAttribute('aria-pressed', on);
    document.body.classList.toggle('guide-on', on);
    for (const b of document.querySelectorAll('[data-ar="zero"]')) b.classList.toggle('active', on);
    if (!on) { stop(); chirp('bye'); root.enabled = false; return; }
    audioUnlock();
    // speech must start inside a tap on iPhone: start an (empty) utterance right away
    if (synth) synth.speak(new SpeechSynthesisUtterance(''));
    await loadScript();
    root.enabled = true;
    state.appear = 0;
    state.target = homeSpot ? homeSpot() : spotInView();
    root.setPosition(appearFrom ? appearFrom() : state.target);
    state.hop = 1.2;
    say(state.script[introKey] || state.script.intro || `Hi! I'm ${NAME}, the AI companion of the Vortex XR Lab.`, 'hello');
  }
  function onStop(stopInfo) {
    if (!state.on) return;
    state.placeNext = true;          // roll over next to you once the camera has arrived
    state.placeDelay = 0.6;
    say(lineFor(stopInfo));
  }

  // VR / AR controllers: A or X = Zero on/off · B or Y = Zero takes you to the next stop
  function pollXR() {
    if (!app.xr?.active) return;
    for (const src of app.xr.input.inputSources) {
      const gp = src.gamepad;
      if (!gp?.buttons) continue;
      for (const [i, act] of [[4, 'toggle'], [5, 'next']]) {
        const k = `${src.handedness}${i}`;
        const down = !!gp.buttons[i]?.pressed;
        if (down && !state.xrButtons[k]) {
          if (act === 'toggle') setOn(!state.on);
          else if (state.on) onNext?.();
        }
        state.xrButtons[k] = down;
      }
    }
  }

  function update(dt) {
    pollXR();
    if (!state.on) return;
    state.t += dt;
    if (state.placeNext) {
      state.placeDelay -= dt;
      if (state.placeDelay <= 0) { state.placeNext = false; state.target = spotInView(); }
    }
    if (homeSpot) state.target = homeSpot();
    // roll to the spot, turn to face you
    const p = root.getPosition();
    const before = p.clone();
    // flying: drift around in slow loops; much less while talking
    state.wander += ((flying ? (state.speaking ? 0.2 : 1) : 0) - state.wander) * Math.min(1, dt * 0.8);
    const t = state.t, w = state.wander * size();
    wanderTo.set(Math.sin(t * 0.53) * 0.45 * w, (Math.sin(t * 0.91) * 0.12 + Math.sin(t * 0.31) * 0.08) * w, Math.cos(t * 0.37) * 0.3 * w);
    if (state.target) p.lerp(p, wanderTo.add(state.target), Math.min(1, dt * (flying ? 1.3 : 2.5)));
    root.setPosition(p);
    const moved = before.distance(p);
    const cam = camera.getPosition();
    const yaw = Math.atan2(-(cam.x - p.x), -(cam.z - p.z)) * pc.math.RAD_TO_DEG;
    const d = ((yaw - state.yaw + 540) % 360) - 180;     // keep our own heading (engine angles wrap)
    state.yaw += d * Math.min(1, dt * 5);
    root.setEulerAngles(0, state.yaw, 0);
    // wheels turn as it rolls
    for (const w of wheels) w.rotateLocal(moved / (0.135 * size()) * pc.math.RAD_TO_DEG, 0, 0);
    // pop in, little hop when it says hello, bob and tilt while talking
    state.appear = Math.min(1, state.appear + dt * 2.5);
    const s = (1 - Math.pow(1 - state.appear, 3)) * size();
    root.setLocalScale(s, s, s);
    state.hop = Math.max(0, state.hop - dt);
    const hop = state.hop > 0 ? Math.abs(Math.sin(state.hop * Math.PI * 2.5)) * 0.06 : 0;
    state.pulse = Math.max(0, state.pulse - dt * 6);
    const lvl = voiceLevel();
    const talk = lvl >= 0 ? 0.15 + lvl : state.speaking ? 0.35 + 0.45 * Math.abs(Math.sin(state.t * 12)) * (0.6 + 0.4 * Math.sin(state.t * 3.7)) + 0.2 * state.pulse : 0;
    state.mouth += (talk - state.mouth) * Math.min(1, dt * 16);
    const speed = moved / Math.max(dt, 1e-3);
    state.lean += (Math.min(speed * 12, 25) - state.lean) * Math.min(1, dt * 4);   // lean into the flight
    const bob = flying ? 0.045 * Math.sin(state.t * 2.1) : 0.008 * Math.sin(state.t * 2.2);
    body.setLocalPosition(0, hop + bob + state.mouth * 0.008, 0);
    body.setLocalEulerAngles((flying ? -state.lean : 0) + (state.speaking ? 3 * Math.sin(state.t * 1.7) : 0), 0, (flying ? 4 : state.speaking ? 3 : 1.5) * Math.sin(state.t * 1.3));
    for (const j of jets) { const f = 0.85 + 0.25 * Math.sin(state.t * 23 + j.getLocalPosition().x * 40) + state.lean / 60; j.setLocalScale(j.getLocalScale().x, 0.006 * f, j.getLocalScale().z); }
    // face
    const blink = (state.t % 3.6) < 0.13;
    drawFace(state.mouth, blink);
    const led = state.speaking ? 1 + state.mouth : 0.6 + 0.3 * Math.sin(state.t * 2);
    topLed.setLocalScale(0.03 * (0.8 + 0.3 * led), 0.012, 0.03 * (0.8 + 0.3 * led));
    // speech bubble only in VR / AR
    bubble.enabled = !!app.xr?.active && !!state.sub;
    bubble.setLocalScale(1.1 / (mini() ? 0.6 : 1), 1, 1.1 * BH / BW / (mini() ? 0.6 : 1));
  }

  button?.addEventListener('click', () => setOn(!state.on));
  subtitle.querySelector('button')?.addEventListener('click', () => { if (state.speaking) stop(); });

  // iPhone: call inside a tap so Zero may talk later
  function unlock() { if (synth) synth.speak(new SpeechSynthesisUtterance('')); audioUnlock(); }

  return {
    setOn, onStop, update, say, stop, unlock,
    get on() { return state.on; },
    get speaking() { return state.speaking; },
    root, state
  };
}
