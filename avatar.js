// ---------------------------------------------------------------------------
// "Vortex" guide: a small 3D robot that floats in the lab scan, faces you and talks
// (the phone's / browser's own speech voice, with subtitles). It explains each tour stop.
// The words come from avatar/script.json, so the script can be changed without touching code.
// Built from simple shapes so it's light on phones; can be swapped for a 3D model file later.
// ---------------------------------------------------------------------------
import * as pc from 'playcanvas';

export function createGuide({ app, camera, layer, floorWorldY, button, subtitle, scriptUrl }) {
  const state = {
    on: false, script: null, voice: null,
    speaking: false, queue: [], mouth: 0, pulse: 0, t: 0,
    target: null, placeNext: false, appear: 0, wave: 0, subTimer: 0
  };

  // ---- the robot ----
  const ORANGE = new pc.Color(1, 0.4, 0), WHITE = new pc.Color(0.95, 0.95, 0.97);
  const DARK = new pc.Color(0.06, 0.07, 0.1), GLOW = new pc.Color(0.3, 0.95, 1);
  function mat(color, glow = 0) {
    const m = new pc.StandardMaterial();
    m.diffuse = color;
    m.emissive = new pc.Color(color.r * glow, color.g * glow, color.b * glow);
    m.gloss = 0.6; m.metalness = 0.1; m.useMetalness = true;
    m.update();
    return m;
  }
  const mats = { body: mat(ORANGE, 0.25), white: mat(WHITE, 0.3), dark: mat(DARK), glow: mat(GLOW, 1.2), ant: mat(ORANGE, 1) };
  function part(parent, type, material, pos, scale, euler) {
    const e = new pc.Entity(type);
    e.addComponent('render', { type, material, layers: [layer.id], castShadows: false });
    e.setLocalPosition(...pos);
    e.setLocalScale(...scale);
    if (euler) e.setLocalEulerAngles(...euler);
    parent.addChild(e);
    return e;
  }

  const root = new pc.Entity('guide');
  const bob = new pc.Entity('guide-bob'); root.addChild(bob);
  // the front of the robot is -Z (PlayCanvas' forward), so lookAt() turns its face to you
  part(bob, 'capsule', mats.body, [0, 0.45, 0], [0.34, 0.5, 0.3]);                 // body
  part(bob, 'box', mats.dark, [0, 0.5, -0.145], [0.17, 0.11, 0.02]);               // chest screen
  const chest = part(bob, 'box', mats.glow, [0, 0.5, -0.157], [0.12, 0.018, 0.005]);
  part(bob, 'sphere', mats.white, [0, 0.88, 0], [0.38, 0.31, 0.34]);               // head
  part(bob, 'box', mats.dark, [0, 0.885, -0.13], [0.3, 0.15, 0.08]);               // visor
  const eyes = [-0.065, 0.065].map((x) => part(bob, 'sphere', mats.glow, [x, 0.905, -0.172], [0.05, 0.05, 0.02]));
  const mouth = part(bob, 'box', mats.glow, [0, 0.845, -0.172], [0.08, 0.012, 0.01]);
  part(bob, 'cylinder', mats.white, [0, 1.07, 0], [0.012, 0.1, 0.012]);           // antenna
  const antBall = part(bob, 'sphere', mats.ant, [0, 1.13, 0], [0.045, 0.045, 0.045]);
  const arms = [-1, 1].map((s) => {
    const pivot = new pc.Entity('arm'); pivot.setLocalPosition(s * 0.19, 0.6, 0); bob.addChild(pivot);
    part(pivot, 'capsule', mats.white, [s * 0.03, -0.12, 0], [0.07, 0.24, 0.07], [0, 0, s * 12]);
    return pivot;
  });
  // soft glow on the floor under it
  const ringMat = new pc.StandardMaterial();
  ringMat.diffuse = new pc.Color(0, 0, 0); ringMat.emissive = ORANGE; ringMat.opacity = 0.35;
  ringMat.blendType = pc.BLEND_ADDITIVE; ringMat.depthWrite = false; ringMat.update();
  part(root, 'cylinder', ringMat, [0, 0.01, 0], [0.45, 0.004, 0.45]);

  // a light just for the robot's layer
  const light = new pc.Entity('guide-light');
  light.addComponent('light', { type: 'directional', color: new pc.Color(1, 1, 1), intensity: 1.2, layers: [layer.id], castShadows: false });
  light.setEulerAngles(45, 30, 0);
  app.root.addChild(light);
  root.enabled = false;
  app.root.addChild(root);

  // ---- where to stand: in front of you, a little to the right, on the floor ----
  const v1 = new pc.Vec3(), v2 = new pc.Vec3();
  function spotInView() {
    const cam = camera.getPosition();
    const f = camera.forward, r = camera.right;
    v1.set(f.x, 0, f.z); if (v1.lengthSq() < 1e-4) v1.set(0, 0, -1); v1.normalize();
    v2.set(r.x, 0, r.z).normalize();
    // keep it within view even when the camera looks steeply down
    const pitch = Math.asin(pc.math.clamp(f.y, -1, 1));
    const dist = pc.math.clamp(1.9 - pitch * 1.2, 1.4, 3.2);
    return new pc.Vec3(cam.x + v1.x * dist + v2.x * 0.62, floorWorldY() + 0.12, cam.z + v1.z * dist + v2.z * 0.62);
  }

  // ---- speech ----
  const synth = window.speechSynthesis;
  function pickVoice() {
    if (!synth) return;
    const want = (state.script?.voice?.lang || 'en-GB').toLowerCase();
    const voices = synth.getVoices();
    const en = voices.filter((v) => v.lang?.toLowerCase().startsWith('en'));
    const nice = /samantha|daniel|serena|karen|google uk english|google us english|natural|neural|aria|jenny|libby|sonia/i;
    state.voice = en.find((v) => v.lang.toLowerCase() === want && nice.test(v.name))
      || en.find((v) => v.lang.toLowerCase() === want)
      || en.find((v) => nice.test(v.name)) || en[0] || null;
  }
  if (synth) { pickVoice(); synth.addEventListener?.('voiceschanged', pickVoice); }

  function showSub(text) {
    clearTimeout(state.subTimer);
    subtitle.querySelector('span').textContent = text;
    subtitle.hidden = !text;
  }
  function stop() {
    state.sayId = (state.sayId || 0) + 1;   // ignore callbacks from what was playing
    state.queue = [];
    state.speaking = false;
    if (synth) synth.cancel();
    clearTimeout(state.fallbackTimer);
    showSub('');
  }
  const readTime = (s) => 600 + s.split(/\s+/).length * 330;   // ms to read a sentence
  function sayNext(id = state.sayId) {
    if (id !== state.sayId) return;    // a callback from speech that was interrupted
    const s = state.queue.shift();
    if (!s) {
      state.speaking = false;
      state.subTimer = setTimeout(() => showSub(''), 1500);
      return;
    }
    state.speaking = true;
    showSub(s);
    if (!synth || state.muted) {
      // no speech voice: show the subtitle for as long as it would take to say it
      state.fallbackTimer = setTimeout(() => sayNext(id), readTime(s));
      return;
    }
    const u = new SpeechSynthesisUtterance(s);
    if (state.voice) u.voice = state.voice;
    u.lang = state.voice?.lang || state.script?.voice?.lang || 'en-GB';
    u.rate = state.script?.voice?.rate || 1;
    u.pitch = state.script?.voice?.pitch || 1.05;
    u.onboundary = () => { state.pulse = 1; };
    const started = performance.now();
    u.onend = () => {
      // some browsers "end" instantly without speaking: keep the subtitle up for reading time
      const left = readTime(s) * 0.6 - (performance.now() - started);
      if (left > 0) state.fallbackTimer = setTimeout(() => sayNext(id), left); else sayNext(id);
    };
    u.onerror = (e) => {
      if (e.error === 'interrupted' || e.error === 'canceled') return;
      state.fallbackTimer = setTimeout(() => sayNext(id), Math.max(0, readTime(s) - (performance.now() - started)));
    };
    synth.speak(u);
  }
  function say(text) {
    stop();
    state.sayId = (state.sayId || 0) + 1;
    const id = state.sayId;
    if (!text) return;
    // one sentence at a time: steadier on phones, and the subtitles follow along
    state.queue = text.match(/[^.!?]+[.!?]*\s*/g)?.map((s) => s.trim()).filter(Boolean) || [text];
    setTimeout(() => sayNext(id), 60);
  }

  function lineFor(stop) {
    const s = state.script;
    return s?.stops?.[String(stop.index + 1)] || (stop.text?.trim() ? `${stop.title}. ${stop.text.trim()}` : `This is ${stop.title}.`);
  }

  // ---- public ----
  async function loadScript() {
    if (state.script) return;
    try { state.script = await (await fetch(scriptUrl)).json(); } catch (e) { console.warn('guide script', e); state.script = {}; }
    pickVoice();
  }
  async function setOn(on) {
    state.on = on;
    button.classList.toggle('active', on);
    document.body.classList.toggle('guide-on', on);
    button.setAttribute('aria-pressed', on);
    if (!on) { stop(); root.enabled = false; return; }
    // speech must start inside the tap on iPhone: say something short right away
    if (synth) { const u = new SpeechSynthesisUtterance(''); synth.speak(u); }
    await loadScript();
    root.enabled = true;
    state.appear = 0;
    state.target = spotInView();
    root.setPosition(state.target);
    state.wave = 2.5;
    say(state.script.intro || "Hi! I'm Vortex, your guide to the Vortex XR Lab.");
  }
  function onStop(stopInfo) {
    if (!state.on) return;
    state.placeNext = true;          // move next to you once the camera has arrived
    state.placeDelay = 0.6;
    say(lineFor(stopInfo));
  }
  function update(dt) {
    if (!state.on) return;
    const hide = app.xr?.active;     // not in VR / AR sessions (for now)
    root.enabled = !hide;
    if (hide) return;
    state.t += dt;
    if (state.placeNext) {
      state.placeDelay -= dt;
      if (state.placeDelay <= 0) { state.placeNext = false; state.target = spotInView(); }
    }
    // glide to the spot, face the camera
    const p = root.getPosition();
    if (state.target) p.lerp(p, state.target, Math.min(1, dt * 2.5));
    root.setPosition(p);
    const cam = camera.getPosition();
    const yaw = Math.atan2(-(cam.x - p.x), -(cam.z - p.z)) * pc.math.RAD_TO_DEG;
    const cur = root.getEulerAngles().y;
    let d = ((yaw - cur + 540) % 360) - 180;
    root.setEulerAngles(0, cur + d * Math.min(1, dt * 5), 0);
    // pop in, float, sway
    state.appear = Math.min(1, state.appear + dt * 2.5);
    const s = 1 - Math.pow(1 - state.appear, 3);
    root.setLocalScale(s, s, s);
    bob.setLocalPosition(0, 0.06 * Math.sin(state.t * 2), 0);
    bob.setLocalEulerAngles(0, 0, 2.5 * Math.sin(state.t * 1.3));
    // mouth, antenna and chest light follow the voice
    state.pulse = Math.max(0, state.pulse - dt * 6);
    const talk = state.speaking ? 0.35 + 0.4 * Math.abs(Math.sin(state.t * 13)) * (0.6 + 0.4 * Math.sin(state.t * 3.7)) + 0.25 * state.pulse : 0;
    state.mouth += (talk - state.mouth) * Math.min(1, dt * 18);
    mouth.setLocalScale(0.08 - state.mouth * 0.02, 0.012 + state.mouth * 0.045, 0.01);
    const glow = state.speaking ? 0.8 + 0.6 * state.mouth : 0.5 + 0.2 * Math.sin(state.t * 2);
    antBall.setLocalScale(0.045 * (1 + 0.25 * state.mouth), 0.045 * (1 + 0.25 * state.mouth), 0.045 * (1 + 0.25 * state.mouth));
    chest.setLocalScale(0.04 + 0.08 * (state.speaking ? state.mouth : 0.3), 0.018, 0.005);
    mats.ant.emissive.set(glow, glow * 0.4, 0); mats.ant.update();
    // blink
    const blink = (state.t % 4) < 0.12 ? 0.15 : 1;
    for (const e of eyes) e.setLocalScale(0.05, 0.05 * blink, 0.02);
    // wave hello, otherwise small gestures while talking
    state.wave = Math.max(0, state.wave - dt);
    arms[1].setLocalEulerAngles(0, 0, state.wave > 0 ? 140 + 25 * Math.sin(state.t * 10) : (state.speaking ? 15 + 10 * Math.sin(state.t * 2.3) : 5));
    arms[0].setLocalEulerAngles(0, 0, state.speaking ? -15 - 10 * Math.sin(state.t * 1.9) : -5);
  }

  button.addEventListener('click', () => setOn(!state.on));
  subtitle.querySelector('button')?.addEventListener('click', () => { if (state.speaking) { stop(); } });

  return {
    setOn, onStop, update, say, stop,
    get on() { return state.on; },
    get speaking() { return state.speaking; },
    root, state
  };
}
