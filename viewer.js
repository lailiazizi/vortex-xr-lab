import * as pc from 'playcanvas';
import { createGuide } from './avatar.js?v=10';

let guide = null;   // Zero, the lab's AI companion (created once the tour is loaded)

// ---------------------------------------------------------------------------
// Configuration. Every value can be overridden with a URL parameter, e.g.
//   index.html?splat=splat/meta.json&settings=splat/settings.json&floor=-1.7
// ---------------------------------------------------------------------------
const params = new URLSearchParams(location.search);
const SPLAT_DIR = 'splat/';   // files downloaded from the SuperSplat scene 31605f89
const CONFIG = {
  splatUrl: params.get('splat') || SPLAT_DIR + 'meta.json',        // .sog, meta.json (SOG) or .ply
  settingsUrl: params.get('settings') ?? SPLAT_DIR + 'settings.json', // SuperSplat settings (camera + hotspots); '' to disable
  floorY: parseFloat(params.get('floor') ?? '-1.68'),        // height of the lab floor (measured from the splat's height histogram)
  arScale: parseFloat(params.get('arscale') ?? '0.05'),      // dollhouse size in AR (0.05 = 1:20)
  arCeiling: parseFloat(params.get('ceiling') ?? '3.0'),     // in AR, hide everything higher than this above the floor
  flip: params.get('flip') !== '0',                         // rotate Y-down captures upright (as SuperSplat does)
  moveSpeed: 1.6,                                            // VR walking speed (m/s)
  snapTurn: 30                                               // VR snap-turn angle (degrees)
};

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------
const canvas = document.getElementById('app');
const app = new pc.Application(canvas, {
  keyboard: new pc.Keyboard(window),
  graphicsDeviceOptions: { antialias: false, alpha: true, xrCompatible: true }
});
app.setCanvasFillMode(pc.FILLMODE_FILL_WINDOW);
app.setCanvasResolution(pc.RESOLUTION_AUTO);
app.graphicsDevice.maxPixelRatio = Math.min(window.devicePixelRatio, 2);
window.addEventListener('resize', () => app.resizeCanvas());

const BG = new pc.Color(0, 0, 0, 1);
const CLEAR = new pc.Color(0, 0, 0, 0);

// rig = the player's body in VR (moved by thumbsticks); camera = the head
const rig = new pc.Entity('rig');
const camera = new pc.Entity('camera');
camera.addComponent('camera', {
  clearColor: BG,
  fov: 65,
  nearClip: 0.02,
  farClip: 200,
  toneMapping: pc.TONEMAP_LINEAR,
  gammaCorrection: pc.GAMMA_SRGB
});
rig.addChild(camera);
app.root.addChild(rig);

// content = what gets placed and scaled in AR; holder = offset that puts the floor centre at content's origin in AR
const content = new pc.Entity('content');
const holder = new pc.Entity('holder');
content.addChild(holder);
app.root.addChild(content);

const immediateLayer = app.scene.layers.getLayerByName('Immediate');

// ---------------------------------------------------------------------------
// UI helpers
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const ui = {
  loading: $('loading'), loadingText: $('loading-text'),
  info: $('info'), infoTitle: $('info-title'), infoText: $('info-text'),
  tour: $('tour'), tourList: $('tour-list'),
  vr: $('btn-vr'), ar: $('btn-ar'), xrNote: $('xr-note'),
  arOverlay: $('ar-overlay'), arHint: $('ar-hint')
};

function setText(el, text) {
  // Renders plain text, turning http(s) links into anchors without using innerHTML.
  el.replaceChildren();
  const parts = String(text || '').split(/(https?:\/\/\S+)/g);
  for (const part of parts) {
    if (/^https?:\/\//.test(part)) {
      const a = document.createElement('a');
      a.href = part; a.textContent = part; a.target = '_blank'; a.rel = 'noopener';
      el.appendChild(a);
    } else if (part) {
      el.appendChild(document.createTextNode(part));
    }
  }
}

// ---------------------------------------------------------------------------
// Desktop / phone orbit camera
// ---------------------------------------------------------------------------
const orbit = {
  target: new pc.Vec3(), yaw: 0, pitch: 0, dist: 3,      // current
  dTarget: new pc.Vec3(), dYaw: 0, dPitch: 0, dDist: 3,  // desired
  home: null
};

function setOrbitFromPose(pos, target, instant) {
  const d = new pc.Vec3().sub2(pos, target);
  const len = Math.max(d.length(), 0.05);
  orbit.dTarget.copy(target);
  orbit.dDist = len;
  orbit.dPitch = Math.asin(pc.math.clamp(d.y / len, -1, 1)) * pc.math.RAD_TO_DEG;
  let yaw = Math.atan2(d.x, d.z) * pc.math.RAD_TO_DEG;
  // take the short way round
  while (yaw - orbit.yaw > 180) yaw -= 360;
  while (yaw - orbit.yaw < -180) yaw += 360;
  orbit.dYaw = yaw;
  if (instant) {
    orbit.target.copy(orbit.dTarget);
    orbit.dist = orbit.dDist; orbit.pitch = orbit.dPitch; orbit.yaw = orbit.dYaw;
  }
}

function updateOrbit(dt) {
  const k = 1 - Math.exp(-dt * 10);
  orbit.target.lerp(orbit.target, orbit.dTarget, k);
  orbit.yaw += (orbit.dYaw - orbit.yaw) * k;
  orbit.pitch += (orbit.dPitch - orbit.pitch) * k;
  orbit.dist += (orbit.dDist - orbit.dist) * k;

  const yr = orbit.yaw * pc.math.DEG_TO_RAD, pr = orbit.pitch * pc.math.DEG_TO_RAD;
  const offset = new pc.Vec3(Math.sin(yr) * Math.cos(pr), Math.sin(pr), Math.cos(yr) * Math.cos(pr)).mulScalar(orbit.dist);
  camera.setPosition(orbit.target.x + offset.x, orbit.target.y + offset.y, orbit.target.z + offset.z);
  camera.lookAt(orbit.target);
}

function panOrbit(dx, dy) {
  const s = orbit.dist * 0.0015;
  const right = camera.right.clone().mulScalar(-dx * s);
  const up = camera.up.clone().mulScalar(dy * s);
  orbit.dTarget.add(right).add(up);
}

function rotateOrbit(dx, dy) {
  orbit.dYaw -= dx * 0.25;
  orbit.dPitch = pc.math.clamp(orbit.dPitch + dy * 0.25, -89, 89);
}

function zoomOrbit(factor) {
  // Moving "in" past the target pushes the target forward, so you can travel through the room.
  const next = orbit.dDist * factor;
  if (next < 0.3 && factor < 1) {
    orbit.dTarget.add(camera.forward.clone().mulScalar(0.3 - next + 0.05));
    orbit.dDist = 0.3;
  } else {
    orbit.dDist = pc.math.clamp(next, 0.3, 60);
  }
}

// Pointer input (mouse + touch)
const pointers = new Map();
let pinchDist = 0, dragMoved = 0;
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, button: e.button, shift: e.shiftKey });
  dragMoved = 0;
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
  }
});
canvas.addEventListener('pointermove', (e) => {
  const p = pointers.get(e.pointerId);
  if (!p || app.xr.active) return;
  const dx = e.clientX - p.x, dy = e.clientY - p.y;
  dragMoved += Math.abs(dx) + Math.abs(dy);
  p.x = e.clientX; p.y = e.clientY;

  if (phone.mode) {
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchDist > 0 && d > 0) phonePointerMove(0, 0, pinchDist / d);
      pinchDist = d;
    } else {
      phonePointerMove(dx, dy, 0);
    }
  } else if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinchDist > 0) zoomOrbit(pinchDist / d);
    pinchDist = d;
    panOrbit(dx / 2, dy / 2);
  } else if (p.button === 2 || p.button === 1 || p.shift) {
    panOrbit(dx, dy);
  } else {
    rotateOrbit(dx, dy);
  }
});
const endPointer = (e) => {
  const p = pointers.get(e.pointerId);
  pointers.delete(e.pointerId);
  if (p && dragMoved < 6 && e.type === 'pointerup' && !app.xr.active) {
    if (phone.mode === 'look') {
      const hit = pickLabelFromScreen(e.clientX, e.clientY);
      if (hit) phoneGoTo(hit);
    } else if (!phone.mode) {
      const hit = pickLabelFromScreen(e.clientX, e.clientY);
      if (hit) goToStop(hit.index);
    }
  }
  if (pointers.size < 2) pinchDist = 0;
};
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (phone.mode === 'camera') { ar.scale = pc.math.clamp(ar.scale * Math.exp(-e.deltaY * 0.001), 0.01, 0.3); applyArScale(); return; }
  if (phone.mode) return;
  zoomOrbit(Math.exp(e.deltaY * 0.001));
}, { passive: false });

function updateKeys(dt) {
  const kb = app.keyboard;
  const speed = (kb.isPressed(pc.KEY_SHIFT) ? 4 : 1.5) * dt;
  const fwd = camera.forward.clone(); fwd.y = 0; fwd.normalize();
  const right = camera.right.clone(); right.y = 0; right.normalize();
  const move = new pc.Vec3();
  if (kb.isPressed(pc.KEY_W) || kb.isPressed(pc.KEY_UP)) move.add(fwd);
  if (kb.isPressed(pc.KEY_S) || kb.isPressed(pc.KEY_DOWN)) move.sub(fwd);
  if (kb.isPressed(pc.KEY_D) || kb.isPressed(pc.KEY_RIGHT)) move.add(right);
  if (kb.isPressed(pc.KEY_A) || kb.isPressed(pc.KEY_LEFT)) move.sub(right);
  if (kb.isPressed(pc.KEY_E)) move.y += 1;
  if (kb.isPressed(pc.KEY_Q)) move.y -= 1;
  if (move.lengthSq() > 0) {
    move.normalize().mulScalar(speed);
    orbit.dTarget.add(move);
    orbit.target.add(move);
  }
}

// ---------------------------------------------------------------------------
// Hotspot labels (3D billboards, visible in desktop, VR and AR)
// ---------------------------------------------------------------------------
const stops = [];   // { index, title, text, position: Vec3, cameraPos, cameraTarget, entity, aspect }
let activeStop = -1;

function makeLabelTexture(num, title) {
  const W = 1024, H = 192;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const r = 36;
  g.fillStyle = 'rgba(18,18,28,0.88)';
  g.beginPath(); g.roundRect(4, 4, W - 8, H - 8, r); g.fill();
  g.strokeStyle = 'rgba(255,102,0,0.95)'; g.lineWidth = 6; g.stroke();
  // number badge
  g.fillStyle = '#ff6600';
  g.beginPath(); g.arc(H / 2, H / 2, 58, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#fff'; g.font = 'bold 64px system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(String(num), H / 2, H / 2 + 3);
  // title, shrunk to fit
  g.textAlign = 'left';
  let size = 68;
  const maxW = W - H - 40;
  do { g.font = `600 ${size}px system-ui, sans-serif`; size -= 2; } while (g.measureText(title).width > maxW && size > 30);
  g.fillText(title, H + 10, H / 2 + 3, maxW);

  const tex = new pc.Texture(app.graphicsDevice, {
    width: W, height: H, format: pc.PIXELFORMAT_SRGBA8, mipmaps: true,
    minFilter: pc.FILTER_LINEAR_MIPMAP_LINEAR, magFilter: pc.FILTER_LINEAR,
    addressU: pc.ADDRESS_CLAMP_TO_EDGE, addressV: pc.ADDRESS_CLAMP_TO_EDGE
  });
  tex.setSource(c);
  return { tex, aspect: W / H };
}

function createStops(annotations) {
  annotations.forEach((a, i) => {
    const { tex, aspect } = makeLabelTexture(i + 1, (a.title || `Stop ${i + 1}`).trim());
    const mat = new pc.StandardMaterial();
    mat.useLighting = false;
    mat.useSkybox = false;
    mat.diffuse = new pc.Color(0, 0, 0);
    mat.emissive = new pc.Color(1, 1, 1);
    mat.emissiveMap = tex;
    mat.opacityMap = tex;
    mat.opacityMapChannel = 'a';
    mat.blendType = pc.BLEND_NORMAL;
    mat.depthTest = false;
    mat.depthWrite = false;
    mat.cull = pc.CULLFACE_NONE;
    mat.update();

    const e = new pc.Entity(`label-${i + 1}`);
    e.addComponent('render', { type: 'plane', material: mat, layers: [immediateLayer.id], castShadows: false });
    holder.addChild(e);

    const pos = new pc.Vec3(...a.position);
    e.setLocalPosition(pos);
    const cam = a.camera?.initial;
    stops.push({
      index: i,
      title: (a.title || `Stop ${i + 1}`).trim(),
      text: a.text || '',
      position: pos,
      cameraPos: cam ? new pc.Vec3(...cam.position) : null,
      cameraTarget: cam ? new pc.Vec3(...cam.target) : pos.clone(),
      entity: e,
      aspect,
      worldWidth: 0.5
    });

    const li = document.createElement('li');
    li.textContent = stops[i].title;
    li.addEventListener('click', () => goToStop(i));
    ui.tourList.appendChild(li);
  });
}

const tmpV = new pc.Vec3();
function updateLabels() {
  const camPos = camera.getPosition();
  const parentScale = content.getLocalScale().x;
  const miniature = parentScale < 0.5;              // dollhouse (AR / Camera AR): smaller labels
  const sizeK = miniature ? 0.07 : 0.16;
  for (const s of stops) {
    const e = s.entity;
    const wp = e.getPosition();
    const dist = tmpV.sub2(camPos, wp).length();
    // constant on-screen size, clamped
    const w = pc.math.clamp(dist * sizeK, 0.02, 1.6);
    s.worldWidth = w;
    e.lookAt(camPos);
    e.rotateLocal(-90, 0, 0);   // plane faces +Y; turn it so its front faces the camera
    e.rotateLocal(0, 180, 0);   // …and the right way up
    e.setLocalScale(w / parentScale, 1, w / s.aspect / parentScale);
  }
}

// ray vs. label (treated as a sphere of the label's half width)
function pickLabel(ray) {
  let best = null, bestT = Infinity;
  const oc = new pc.Vec3();
  for (const s of stops) {
    if (!s.entity.enabled) continue;
    const c = s.entity.getPosition();
    const r = s.worldWidth * 0.5;
    oc.sub2(c, ray.origin);
    const t = oc.dot(ray.direction);
    if (t < 0) continue;
    const d2 = oc.lengthSq() - t * t;
    if (d2 <= r * r && t < bestT) { bestT = t; best = s; }
  }
  return best;
}

function pickLabelFromScreen(x, y) {
  const cc = camera.camera;
  const near = cc.screenToWorld(x, y, cc.nearClip);
  const far = cc.screenToWorld(x, y, cc.farClip);
  return pickLabel(new pc.Ray(near, far.sub(near).normalize()));
}

function showInfo(stop) {
  ui.infoTitle.textContent = `${stop.index + 1}. ${stop.title}`;
  setText(ui.infoText, stop.text.trim() || '');
  ui.info.hidden = false;
  [...ui.tourList.children].forEach((li, i) => li.classList.toggle('active', i === stop.index));
}

function goToStop(i) {
  if (!stops.length) return;
  activeStop = ((i % stops.length) + stops.length) % stops.length;
  const s = stops[activeStop];
  if (app.xr.active && app.xr.type === pc.XRTYPE_VR) {
    teleportVR(s);
  } else if (!app.xr.active) {
    if (s.cameraPos) setOrbitFromPose(s.cameraPos, s.cameraTarget, false);
    else setOrbitFromPose(new pc.Vec3().add2(s.position, new pc.Vec3(0.8, 0.5, 0.8)), s.position, false);
    showInfo(s);
  }
  guide?.onStop(s);
}

// ---------------------------------------------------------------------------
// VR
// ---------------------------------------------------------------------------
let snapReady = { left: true, right: true };
let startPose = { pos: new pc.Vec3(2, 0, -2), look: new pc.Vec3(0, 0, 0) };

function rotateRigAroundHead(deg) {
  const head = camera.getPosition().clone();
  rig.rotate(0, deg, 0);
  const after = camera.getPosition();
  rig.setPosition(rig.getPosition().add(head.sub(after)));
}

function headYaw() {
  const f = camera.forward;
  return Math.atan2(-f.x, -f.z) * pc.math.RAD_TO_DEG;
}

function faceTowards(point) {
  const head = camera.getPosition();
  const want = Math.atan2(-(point.x - head.x), -(point.z - head.z)) * pc.math.RAD_TO_DEG;
  rotateRigAroundHead(want - headYaw());
}

function placeHeadAt(x, z) {
  const head = camera.getPosition();
  const p = rig.getPosition();
  rig.setPosition(p.x + (x - head.x), p.y, p.z + (z - head.z));
}

function teleportVR(stop) {
  const from = stop.cameraPos || stop.position;
  placeHeadAt(from.x, from.z);
  faceTowards(stop.position);
}

function updateVR(dt) {
  for (const src of app.xr.input.inputSources) {
    // pointer rays
    if (src.targetRayMode === pc.XRTARGETRAY_POINTER) {
      const o = src.getOrigin(), d = src.getDirection();
      const hit = pickLabel(new pc.Ray(o, d));
      const end = new pc.Vec3().add2(o, d.clone().mulScalar(hit ? hit.entity.getPosition().distance(o) : 4));
      app.drawLine(o, end, hit ? new pc.Color(1, 0.4, 0) : new pc.Color(1, 1, 1, 0.6), false);
    }
    const gp = src.gamepad;
    if (!gp || !gp.axes) continue;
    const x = gp.axes.length >= 4 ? gp.axes[2] : gp.axes[0] || 0;
    const y = gp.axes.length >= 4 ? gp.axes[3] : gp.axes[1] || 0;
    const dead = 0.18;

    if (src.handedness === 'left') {
      // walk relative to where you're looking
      if (Math.abs(x) > dead || Math.abs(y) > dead) {
        const fwd = camera.forward.clone(); fwd.y = 0; fwd.normalize();
        const right = camera.right.clone(); right.y = 0; right.normalize();
        const move = fwd.mulScalar(-y).add(right.mulScalar(x)).mulScalar(CONFIG.moveSpeed * dt);
        rig.setPosition(rig.getPosition().add(move));
      }
    } else {
      // snap turn
      if (Math.abs(x) > 0.6) {
        if (snapReady.right) { rotateRigAroundHead(x > 0 ? -CONFIG.snapTurn : CONFIG.snapTurn); snapReady.right = false; }
      } else if (Math.abs(x) < 0.3) {
        snapReady.right = true;
      }
      // fine-tune floor height (push stick up = rise)
      if (Math.abs(y) > 0.5 && Math.abs(x) < 0.4) {
        const p = rig.getPosition();
        rig.setPosition(p.x, p.y - y * 0.4 * dt, p.z);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// AR (tap-to-place dollhouse; "Life size" to walk inside it)
// ---------------------------------------------------------------------------
const reticleMat = new pc.StandardMaterial();
reticleMat.useLighting = false;
reticleMat.emissive = new pc.Color(1, 0.4, 0);
reticleMat.diffuse = new pc.Color(0, 0, 0);
reticleMat.opacity = 0.85;
reticleMat.blendType = pc.BLEND_NORMAL;
reticleMat.update();
const reticle = new pc.Entity('reticle');
reticle.addComponent('render', { type: 'torus', material: reticleMat });
reticle.setLocalScale(0.18, 0.18, 0.18);
reticle.enabled = false;
app.root.addChild(reticle);

const ar = { placed: false, scale: CONFIG.arScale, lifeSize: false, hitSource: null, centre: new pc.Vec3() };

// Crop box: in AR, splats outside the room are hidden so the capture's far background
// doesn't surround you. clipBox is a unit cube (scaled to the room's half-extents) in splat space.
const clipBox = new pc.Entity('clip-box');
let splatEntity = null;
const CLIP_GLSL = `
uniform float uClipEnabled;
uniform mat4 uClipMatrix;
void modifySplatCenter(inout vec3 center) {}
void modifySplatRotationScale(vec3 originalCenter, vec3 modifiedCenter, inout vec4 rotation, inout vec3 scale) {}
void modifySplatColor(vec3 center, inout vec4 color) {
  if (uClipEnabled > 0.5) {
    vec3 p = (uClipMatrix * vec4(center, 1.0)).xyz;
    if (any(greaterThan(abs(p), vec3(1.0)))) color.a = 0.0;
  }
}`;
const clipMat = new pc.Mat4();
let clipOn = false;
function setClip(on) {
  if (!splatEntity) return;
  clipOn = on;
  splatEntity.gsplat.setParameter('uClipEnabled', on ? 1 : 0);
  updateClip();
  splatEntity.gsplat.workBufferUpdate = pc.WORKBUFFER_UPDATE_ONCE;  // re-run the crop now
}
// The matrix only changes when the model moves, and moving it already makes the engine
// rebuild the splat buffer, so keeping the uniform current each frame is enough.
function updateClip() {
  if (!splatEntity || !clipOn) return;
  clipMat.copy(clipBox.getWorldTransform()).invert();
  splatEntity.gsplat.setParameter('uClipMatrix', clipMat.data);
}

function applyArScale() {
  const s = ar.lifeSize ? 1 : ar.scale;
  content.setLocalScale(s, s, s);
}

function startHitTest() {
  app.xr.hitTest.start({
    spaceType: pc.XRSPACE_VIEWER,
    callback: (err, source) => {
      if (err) { ui.arHint.textContent = 'Surface detection not available – tap to place in front of you'; return; }
      ar.hitSource = source;
      source.on('result', (pos, rot) => {
        reticle.enabled = true;
        reticle.setPosition(pos);
        reticle.setRotation(rot);
      });
    }
  });
}

function placeContent() {
  let pos;
  if (reticle.enabled) {
    pos = reticle.getPosition().clone();
  } else {
    // no surface found: put it 1 m in front, 0.5 m below eye level
    const f = camera.forward.clone(); f.y = 0; f.normalize();
    pos = camera.getPosition().clone().add(f.mulScalar(1)).add(new pc.Vec3(0, -0.5, 0));
  }
  content.setPosition(pos);
  content.setEulerAngles(0, headYaw() + 180, 0);  // front of the lab faces you
  content.enabled = true;
  ar.placed = true;
  ui.arHint.textContent = ar.lifeSize ? 'Walk around inside the lab · tap to move it' : 'Tap to move · −/+ to resize · ⟳ to rotate';
}

function updateAR(dt) {
  for (const src of app.xr.input.inputSources) {
    const gp = src.gamepad;
    if (!gp || !gp.axes || gp.axes.length < 4) continue;
    const x = gp.axes[2], y = gp.axes[3];
    if (src.handedness === 'right' && ar.placed) {
      if (Math.abs(x) > 0.3) content.rotate(0, -x * 90 * dt, 0);
      if (Math.abs(y) > 0.3 && !ar.lifeSize) { ar.scale = pc.math.clamp(ar.scale * Math.exp(-y * dt), 0.01, 1); applyArScale(); }
    }
  }
}

// DOM overlay buttons (Android phones). Stop their taps from also counting as "place".
ui.arOverlay.addEventListener('beforexrselect', (e) => {
  if (e.target.closest('#ar-controls')) e.preventDefault();
});
ui.arOverlay.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-ar]');
  if (!b) return;
  switch (b.dataset.ar) {
    case 'smaller': ar.lifeSize = false; ar.scale = Math.max(0.01, ar.scale / 1.4); applyArScale(); break;
    case 'bigger': ar.lifeSize = false; ar.scale = Math.min(1, ar.scale * 1.4); applyArScale(); break;
    case 'rotate': content.rotate(0, 45, 0); break;
    case 'lifesize':
      ar.lifeSize = !ar.lifeSize; applyArScale();
      b.textContent = ar.lifeSize ? 'Dollhouse' : 'Life size';
      break;
    case 'zero': guide?.setOn(!guide.on); break;
    case 'exit': app.xr.end(); break;
  }
});

// ---------------------------------------------------------------------------
// Phone modes (no WebXR needed, so they work on iPhone):
//   camera    – back camera behind a floating dollhouse, phone motion looks around it
//   look      – stand inside the lab, turn the phone to look around
// ---------------------------------------------------------------------------
const phone = {
  mode: null,
  gyro: null,            // latest { alpha, beta, gamma } in degrees, null if no sensor data
  yawOffset: 0,          // turns the sensor's compass heading into our scene heading
  dragYaw: 0, dragPitch: 0,
  stream: null,
  walking: false,
  needsSetup: false, setupAt: 0
};
const EYE_HEIGHT = 1.6;   // metres above the lab floor in Look around
const camQuat = new pc.Quat();
const tmpQ = new pc.Quat();

window.addEventListener('deviceorientation', (e) => {
  if (e.alpha === null && e.beta === null) return;
  phone.gyro = { alpha: e.alpha || 0, beta: e.beta || 0, gamma: e.gamma || 0 };
});

// Device orientation (alpha/beta/gamma) → camera rotation. Same maths as three.js DeviceOrientationControls.
function gyroQuat(out) {
  const d = pc.math.DEG_TO_RAD;
  const x = phone.gyro.beta * d, y = phone.gyro.alpha * d, z = -phone.gyro.gamma * d;
  const c1 = Math.cos(x / 2), c2 = Math.cos(y / 2), c3 = Math.cos(z / 2);
  const s1 = Math.sin(x / 2), s2 = Math.sin(y / 2), s3 = Math.sin(z / 2);
  out.set(                       // Euler 'YXZ'
    s1 * c2 * c3 + c1 * s2 * s3,
    c1 * s2 * c3 - s1 * c2 * s3,
    c1 * c2 * s3 - s1 * s2 * c3,
    c1 * c2 * c3 + s1 * s2 * s3
  );
  out.mul(tmpQ.set(-Math.SQRT1_2, 0, 0, Math.SQRT1_2));             // camera looks out of the back of the phone
  const screenAngle = (screen.orientation?.angle ?? window.orientation ?? 0) * d;
  out.mul(tmpQ.set(0, 0, Math.sin(-screenAngle / 2), Math.cos(-screenAngle / 2)));  // portrait / landscape
  return out;
}

function deviceQuat(out) {
  if (phone.gyro) {
    gyroQuat(tmpQ2);
    out.setFromAxisAngle(pc.Vec3.UP, phone.yawOffset + phone.dragYaw).mul(tmpQ2);
  } else {
    // no motion sensor (e.g. desktop): drag to look
    out.setFromEulerAngles(0, phone.yawOffset + phone.dragYaw, 0).mul(tmpQ.setFromEulerAngles(phone.dragPitch, 0, 0));
  }
  return out;
}
const tmpQ2 = new pc.Quat();

function yawOf(q) {
  const f = q.transformVector(new pc.Vec3(0, 0, -1));
  return Math.atan2(-f.x, -f.z) * pc.math.RAD_TO_DEG;
}

// turn the view so the camera looks towards a world point (horizontal only)
function phoneFace(point) {
  deviceQuat(camQuat);
  const eye = rig.getPosition();
  const want = Math.atan2(-(point.x - eye.x), -(point.z - eye.z)) * pc.math.RAD_TO_DEG;
  phone.yawOffset += want - yawOf(camQuat);
}

function phoneGoTo(stop) {
  const from = stop.cameraPos || new pc.Vec3().add2(stop.position, new pc.Vec3(0.8, 0, 0.8));
  rig.setPosition(from.x, CONFIG.floorY + EYE_HEIGHT, from.z);   // stand on the floor, not where the tour camera floats
  phoneFace(stop.position);
  activeStop = stop.index;
  phone.hintTimer && clearTimeout(phone.hintTimer);
  setPhoneHint(`${stop.index + 1}. ${stop.title}`);
  phone.hintTimer = setTimeout(() => setPhoneHint(defaultHint()), 3500);
  guide?.onStop(stop);
}

const phoneUi = {
  root: $('phone-ui'), hint: $('phone-hint'), video: $('cam')
};
const setPhoneHint = (t) => { phoneUi.hint.textContent = t; };
function defaultHint() {
  const note = phone.note ? phone.note + ' ' : '';
  const motion = phone.gyro ? 'Turn your phone to look around.' : 'Drag to look around.';
  switch (phone.mode) {
    case 'camera': return note + (phone.gyro ? 'Move your phone to look around the lab. ' : '') + 'Pinch to resize, drag to spin it.';
    case 'look': return `${motion} Tap a label to go there.`;
  }
  return '';
}

async function requestMotion() {
  // iOS 13+ needs an explicit permission, asked from a tap
  const D = window.DeviceOrientationEvent;
  if (D && typeof D.requestPermission === 'function') {
    try { await D.requestPermission(); } catch (e) { console.warn('Motion permission', e); }
  }
}

async function enterPhoneMode(mode) {
  setWalkthrough(false);
  const motion = requestMotion();   // must start inside the tap handler on iOS
  if (mode === 'camera') {
    try {
      phone.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      phoneUi.video.srcObject = phone.stream;
      phoneUi.video.hidden = false;
      await phoneUi.video.play().catch(() => {});
    } catch (e) {
      alertPhone('Camera not available (' + (e.name || e) + '). Showing the lab without the camera.');
    }
  }
  await motion;

  phone.mode = mode;
  phone.dragYaw = 0; phone.dragPitch = 0; phone.yawOffset = 0; phone.walking = false;
  document.body.classList.add('phone-mode');
  ui.info.hidden = true;
  phoneUi.root.hidden = false;
  for (const b of phoneUi.root.querySelectorAll('[data-for]')) b.hidden = !b.dataset.for.split(' ').includes(mode);
  rig.setEulerAngles(0, 0, 0);
  camera.setLocalPosition(0, 0, 0);

  if (mode === 'camera') {
    camera.camera.clearColor = CLEAR;
    rig.setPosition(0, 0, 0);
    holder.setLocalPosition(-ar.centre.x, -CONFIG.floorY, -ar.centre.z);
    ar.scale = 0.04;
    ar.lifeSize = false;
    applyArScale();
    setClip(true);
  } else {
    content.setPosition(0, 0, 0); content.setEulerAngles(0, 0, 0); content.setLocalScale(1, 1, 1);
    holder.setLocalPosition(0, 0, 0);
    rig.setPosition(startPose.pos.x, CONFIG.floorY + EYE_HEIGHT, startPose.pos.z);
  }
  // wait briefly for the first sensor reading before placing things in front of the user
  phone.needsSetup = true;
  phone.setupAt = performance.now() + 400;
  setPhoneHint(defaultHint());
}

function finishPhoneSetup() {
  phone.needsSetup = false;
  if (phone.mode === 'camera') {
    phone.yawOffset = 0;
    if (!phone.gyro) phone.dragPitch = -25;   // no sensor: look down at the table-top model
    placeDollhouseInFront();
  } else {
    phoneFace(startPose.look);
  }
  setPhoneHint(defaultHint());
}

function placeDollhouseInFront() {
  deviceQuat(camQuat);
  const f = camQuat.transformVector(new pc.Vec3(0, 0, -1)); f.y = 0;
  if (f.lengthSq() < 1e-4) f.set(0, 0, -1);
  f.normalize();
  content.setPosition(f.x * 0.75, -0.35, f.z * 0.75);
  content.setEulerAngles(0, Math.atan2(-f.x, -f.z) * pc.math.RAD_TO_DEG + 180, 0);
}

function exitPhoneMode() {
  if (!phone.mode) return;
  setWalkthrough(false);
  if (phone.stream) { phone.stream.getTracks().forEach((t) => t.stop()); phone.stream = null; }
  phoneUi.video.hidden = true;
  phoneUi.video.srcObject = null;
  camera.camera.clearColor = BG;
  setClip(false);
  rig.setPosition(0, 0, 0); rig.setEulerAngles(0, 0, 0);
  content.setPosition(0, 0, 0); content.setEulerAngles(0, 0, 0); content.setLocalScale(1, 1, 1);
  holder.setLocalPosition(0, 0, 0);
  phone.mode = null;
  phone.note = '';
  phone.walking = false;
  phoneUi.root.hidden = true;
  document.body.classList.remove('phone-mode');
  setOrbitFromPose(camera.getPosition(), orbit.target, true);
  if (orbit.home) setOrbitFromPose(orbit.home.pos, orbit.home.target, false);
}

function alertPhone(msg) { phone.note = msg; console.warn(msg); }

function updatePhone(dt) {
  if (phone.needsSetup && (phone.gyro || performance.now() > phone.setupAt)) finishPhoneSetup();
  camera.setLocalRotation(deviceQuat(camQuat));

  // walking (Look around: hold the button)
  if (phone.walking && phone.mode !== 'camera') {
    const f = camera.forward.clone(); f.y = 0;
    if (f.lengthSq() > 1e-4) {
      f.normalize().mulScalar(1.2 * dt);
      rig.setPosition(rig.getPosition().add(f));
    }
  }
}

// touch / mouse while in a phone mode
function phonePointerMove(dx, dy, pinchFactor) {
  if (phone.mode === 'camera') {
    if (pinchFactor) { ar.scale = pc.math.clamp(ar.scale / pinchFactor, 0.01, 0.3); applyArScale(); }
    else content.rotate(0, dx * 0.4, 0);
  } else if (phone.mode === 'look') {
    phone.dragYaw += dx * 0.2;
    if (!phone.gyro) phone.dragPitch = pc.math.clamp(phone.dragPitch + dy * 0.2, -85, 85);
  }
}

// Mode buttons. Shown on touch devices; add ?phonemodes to the URL to see them on a PC.
const phonebar = $('phonebar');
const isTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
// Meta Quest browser (add ?quest to the URL to try the Quest layout on a PC)
const isQuest = /OculusBrowser|Quest/i.test(navigator.userAgent) || params.has('quest');
if ((isTouch || params.has('phonemodes')) && !isQuest) {
  phonebar.hidden = false;
  document.body.classList.add('has-phonebar');
}
phonebar.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mode]');
  if (b && !app.xr.active) enterPhoneMode(b.dataset.mode);
});
$('phone-exit').addEventListener('click', exitPhoneMode);
const pcControls = $('phone-controls');
pcControls.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-pc]');
  if (!b) return;
  switch (b.dataset.pc) {
    case 'prev': if (stops.length) phoneGoTo(stops[((activeStop < 0 ? 0 : activeStop) - 1 + stops.length) % stops.length]); break;
    case 'next': if (stops.length) phoneGoTo(stops[(activeStop + 1) % stops.length]); break;
    case 'auto': setWalkthrough(!walkthrough.on); break;
    case 'smaller': ar.scale = Math.max(0.01, ar.scale / 1.3); applyArScale(); break;
    case 'bigger': ar.scale = Math.min(0.3, ar.scale * 1.3); applyArScale(); break;
    case 'recenter':
      if (phone.mode === 'camera') placeDollhouseInFront();
      else if (activeStop >= 0) phoneFace(stops[activeStop].position);
      else phoneFace(startPose.look);
      break;
  }
});
const walkBtn = pcControls.querySelector('[data-pc="walk"]');
const walk = (on) => (e) => { e.preventDefault(); phone.walking = on; walkBtn.classList.toggle('active', on); };
walkBtn.addEventListener('pointerdown', walk(true));
walkBtn.addEventListener('pointerup', walk(false));
walkBtn.addEventListener('pointerleave', walk(false));
walkBtn.addEventListener('pointercancel', walk(false));
walkBtn.addEventListener('contextmenu', (e) => e.preventDefault());

// ---------------------------------------------------------------------------
// XR session start / end
// ---------------------------------------------------------------------------
function enterXR(type) {
  if (app.xr.active) return;
  guide?.unlock();   // let Zero talk in the headset (sound must start from a tap)
  if (type === pc.XRTYPE_AR) app.xr.domOverlay.root = ui.arOverlay;
  const space = type === pc.XRTYPE_VR ? pc.XRSPACE_LOCALFLOOR : pc.XRSPACE_LOCAL;
  app.xr.start(camera.camera, type, space, {
    callback: (err) => { if (err) ui.xrNote.textContent = `Could not start ${type === pc.XRTYPE_VR ? 'VR' : 'AR'}: ${err.message}`; }
  });
}

app.xr.on('start', () => {
  ui.info.hidden = true;
  if (app.xr.type === pc.XRTYPE_VR) {
    camera.camera.clearColor = BG;
    content.setLocalScale(1, 1, 1);
    content.setPosition(0, 0, 0);
    content.setEulerAngles(0, 0, 0);
    holder.setLocalPosition(0, 0, 0);
    content.enabled = true;
    // stand on the lab floor at the scene's start camera, looking at its target
    rig.setPosition(0, CONFIG.floorY, 0);
    rig.setEulerAngles(0, 0, 0);
    // the headset pose arrives a frame or two after the session starts; position the player then
    let frames = 0;
    const place = () => {
      if (++frames < 4) return;
      app.off('update', place);
      placeHeadAt(startPose.pos.x, startPose.pos.z);
      faceTowards(startPose.look);
    };
    app.on('update', place);
  } else {
    setWalkthrough(false);
    camera.camera.clearColor = CLEAR;
    rig.setPosition(0, 0, 0);
    rig.setEulerAngles(0, 0, 0);
    holder.setLocalPosition(-ar.centre.x, -CONFIG.floorY, -ar.centre.z);
    ar.placed = false;
    ar.lifeSize = false;
    applyArScale();
    content.enabled = false;
    setClip(true);
    ui.arOverlay.hidden = false;
    ui.arHint.textContent = 'Move your phone slowly to find the floor, then tap to place the lab';
    startHitTest();
  }
});

app.xr.on('end', () => {
  camera.camera.clearColor = BG;
  rig.setPosition(0, 0, 0);
  rig.setEulerAngles(0, 0, 0);
  content.setPosition(0, 0, 0);
  content.setEulerAngles(0, 0, 0);
  content.setLocalScale(1, 1, 1);
  holder.setLocalPosition(0, 0, 0);
  content.enabled = true;
  reticle.enabled = false;
  setClip(false);
  ui.arOverlay.hidden = true;
  if (ar.hitSource) { ar.hitSource.remove(); ar.hitSource = null; }
});

app.xr.input.on('select', (src) => {
  if (app.xr.type === pc.XRTYPE_AR) {
    placeContent();
  } else if (app.xr.type === pc.XRTYPE_VR) {
    const hit = pickLabel(new pc.Ray(src.getOrigin(), src.getDirection()));
    if (hit) { activeStop = hit.index; teleportVR(hit); guide?.onStop(hit); }
  }
});

// grip in VR: right = next tour stop, left = start / stop the auto walkthrough
app.xr.input.on('squeeze', (src) => {
  if (app.xr.type !== pc.XRTYPE_VR) return;
  if (src.handedness === 'left') setWalkthrough(!walkthrough.on);
  else { goToStop(activeStop + 1); walkthrough.t = 0; }
});

// Quest: big Enter VR button in the middle of the page
const questPanel = $('quest-vr'), questBtn = $('quest-vr-btn'), questArBtn = $('quest-ar-btn');
questBtn.addEventListener('click', () => enterXR(pc.XRTYPE_VR));
questArBtn.addEventListener('click', () => enterXR(pc.XRTYPE_AR));
app.xr.on('start', () => { questPanel.hidden = true; });
app.xr.on('end', () => { questPanel.hidden = !isQuest; });

// Button availability
function refreshXRButtons() {
  const secure = window.isSecureContext;
  const vr = app.xr.supported && app.xr.isAvailable(pc.XRTYPE_VR);
  const arOk = app.xr.supported && app.xr.isAvailable(pc.XRTYPE_AR);
  // Only show what this device can actually use.
  ui.vr.disabled = !vr; ui.vr.hidden = !vr && !isQuest;
  questBtn.disabled = !vr;
  questBtn.textContent = vr ? '🥽 Enter VR' : (secure ? 'Checking VR…' : 'VR needs HTTPS');
  ui.ar.disabled = !arOk; ui.ar.hidden = !arOk && !isQuest;
  questArBtn.disabled = !arOk;
  questArBtn.textContent = arOk ? '📱 Enter AR' : (secure ? 'Checking AR…' : 'AR needs HTTPS');
  ui.vr.title = 'Enter VR';
  ui.ar.title = 'Enter AR';
  // Real WebXR beats the phone fallback: drop Camera AR where WebXR AR works.
  phonebar.querySelector('[data-mode="camera"]').hidden = arOk;
  ui.xrNote.textContent = secure ? '' : 'AR/VR needs HTTPS (or localhost).';
}
app.xr.on('available', refreshXRButtons);
refreshXRButtons();
ui.vr.addEventListener('click', () => enterXR(pc.XRTYPE_VR));
ui.ar.addEventListener('click', () => enterXR(pc.XRTYPE_AR));

// ---------------------------------------------------------------------------
// Toolbar
// ---------------------------------------------------------------------------
$('btn-tour').addEventListener('click', () => { ui.tour.hidden = !ui.tour.hidden; });
$('btn-next').addEventListener('click', () => goToStop(activeStop + 1));
$('btn-prev').addEventListener('click', () => goToStop(activeStop < 0 ? -1 : activeStop - 1));
$('btn-reset').addEventListener('click', () => {
  activeStop = -1; ui.info.hidden = true;
  [...ui.tourList.children].forEach((li) => li.classList.remove('active'));
  if (orbit.home) setOrbitFromPose(orbit.home.pos, orbit.home.target, false);
});
$('info-close').addEventListener('click', () => { ui.info.hidden = true; });

// ---------------------------------------------------------------------------
// Auto walkthrough: visits every tour stop in turn, pausing at each one.
// PC: toolbar button · iPhone Look around: ▶ Auto · Quest VR: left grip (or start it before entering VR)
// ---------------------------------------------------------------------------
// seconds at each stop; change it with ?walk=20 in the URL
const WALK_SECONDS = Math.max(3, parseFloat(params.get('walk')) || 15);
const walkthrough = { on: false, t: 0 };
const walkBtns = [$('btn-walk'), pcControls.querySelector('[data-pc="auto"]')];

function walkNext() {
  if (!stops.length) return;
  if (phone.mode === 'look') phoneGoTo(stops[(activeStop + 1) % stops.length]);
  else if (!phone.mode) goToStop(activeStop + 1);
  walkthrough.t = 0;
}
function setWalkthrough(on) {
  walkthrough.on = on && stops.length > 0;
  walkthrough.t = 0;
  for (const b of walkBtns) {
    b.classList.toggle('active', walkthrough.on);
    b.textContent = walkthrough.on ? '⏸ Stop' : (b.id ? '▶ Walkthrough' : '▶ Auto');
  }
  if (walkthrough.on) walkNext();
}
function updateWalkthrough(dt) {
  if (!walkthrough.on) return;
  if (app.xr.active && app.xr.type !== pc.XRTYPE_VR) return;   // not in AR
  walkthrough.t += dt;
  // wait for the guide to finish talking about this stop
  if (guide?.speaking) walkthrough.t = Math.min(walkthrough.t, WALK_SECONDS - 2);
  if (walkthrough.t >= WALK_SECONDS) walkNext();
}
$('btn-walk').addEventListener('click', () => setWalkthrough(!walkthrough.on));
// on PC, grabbing the view yourself stops the walkthrough
canvas.addEventListener('pointerdown', () => { if (!phone.mode && !app.xr.active && walkthrough.on) setWalkthrough(false); });
// moving between stops yourself restarts the pause timer
for (const id of ['btn-next', 'btn-prev']) $(id).addEventListener('click', () => { walkthrough.t = 0; });

// ---------------------------------------------------------------------------
// Load settings + splat
// ---------------------------------------------------------------------------
async function loadSettings() {
  if (!CONFIG.settingsUrl) return null;
  try {
    const r = await fetch(CONFIG.settingsUrl);
    if (!r.ok) throw new Error(r.status);
    return await r.json();
  } catch (e) {
    console.warn('No settings.json loaded:', e);
    return null;
  }
}

function loadSplat() {
  return new Promise((resolve, reject) => {
    const asset = new pc.Asset('splat', 'gsplat', { url: CONFIG.splatUrl });
    asset.on('load', () => resolve(asset));
    asset.on('error', (err) => reject(err));
    app.assets.add(asset);
    app.assets.load(asset);
  });
}

async function main() {
  app.start();
  const [settings, asset] = await Promise.all([loadSettings(), loadSplat()]);

  const splat = new pc.Entity('splat');
  splat.addComponent('gsplat', { asset });
  // 3DGS captures are stored Y-down; SuperSplat shows them rotated 180° about Z,
  // and the hotspot / camera coordinates in settings.json are in that rotated space.
  if (CONFIG.flip) splat.setLocalEulerAngles(0, 0, 180);
  holder.addChild(splat);

  // Work out where the room is from the splat positions themselves (robust percentiles —
  // the bounding box is useless here, a few stray splats stretch it to hundreds of metres).
  // Used to centre the model in AR and to crop away the far background shell there.
  const centers = asset.resource?._centers;
  if (centers?.length) {
    const xs = [], ys = [], zs = [];
    const sx = CONFIG.flip ? -1 : 1;
    const step = Math.max(1, Math.floor(centers.length / 3 / 50000));
    for (let i = 0; i < centers.length / 3; i += step) {
      xs.push(sx * centers[i * 3]); ys.push(sx * centers[i * 3 + 1]); zs.push(centers[i * 3 + 2]);
    }
    [xs, ys, zs].forEach((a) => a.sort((p, q) => p - q));
    const pct = (a, p) => a[Math.floor(p * (a.length - 1))];
    ar.centre.set(pct(xs, 0.5), 0, pct(zs, 0.5));
    const lo = new pc.Vec3(pct(xs, 0.01), CONFIG.floorY - 0.1, pct(zs, 0.01));
    // top is cut below the ceiling so you can look down into the "dollhouse"
    const hi = new pc.Vec3(pct(xs, 0.99), Math.min(pct(ys, 0.99), CONFIG.floorY + CONFIG.arCeiling), pct(zs, 0.99));
    clipBox.setLocalPosition(new pc.Vec3().add2(lo, hi).mulScalar(0.5));
    clipBox.setLocalScale(new pc.Vec3().sub2(hi, lo).mulScalar(0.5));
  }
  holder.addChild(clipBox);
  splat.gsplat.setWorkBufferModifier({ glsl: CLIP_GLSL });
  splat.gsplat.setParameter('uClipEnabled', 0);
  splat.gsplat.setParameter('uClipMatrix', new pc.Mat4().data);
  splatEntity = splat;

  // start camera
  const init = settings?.cameras?.[0]?.initial;
  const pos = init ? new pc.Vec3(...init.position) : new pc.Vec3(2, 2, -2);
  const target = init ? new pc.Vec3(...init.target) : (aabb ? aabb.center.clone() : new pc.Vec3());
  orbit.home = { pos, target };
  setOrbitFromPose(pos, target, true);
  startPose = { pos, look: target };

  if (settings?.background?.color) {
    const [r, g, b] = settings.background.color;
    BG.set(r, g, b, 1);
    camera.camera.clearColor = BG;
  }
  if (settings?.annotations?.length) createStops(settings.annotations);
  else $('btn-tour').disabled = $('btn-next').disabled = $('btn-prev').disabled = true;
  guide = createGuide({
    app, camera, layer: immediateLayer, flying: true,
    floorWorldY: () => (app.xr.active && app.xr.type === pc.XRTYPE_AR && !ar.placed) ? camera.getPosition().y - 1.2 : holder.getWorldTransform().transformPoint(new pc.Vec3(0, CONFIG.floorY, 0)).y,
    worldScale: () => content.getLocalScale().x,
    onNext: () => { goToStop(activeStop + 1); walkthrough.t = 0; },
    button: $('guide-btn'), subtitle: $('guide-sub'), scriptUrl: 'avatar/script.json?v=5'
  });
  $('guide-btn').hidden = false;

  ui.loading.classList.add('done');
  if (isQuest && !app.xr.active) questPanel.hidden = false;
}

app.on('update', (dt) => {
  if (phone.mode) {
    updatePhone(dt);
  } else if (!app.xr.active) {
    updateKeys(dt);
    updateOrbit(dt);
  } else if (app.xr.type === pc.XRTYPE_VR) {
    updateVR(dt);
  } else {
    updateAR(dt);
  }
  updateWalkthrough(dt);
  guide?.update(dt);
  updateClip();
  updateLabels();
});

main().catch((err) => {
  console.error(err);
  ui.loadingText.textContent = `Could not load the splat: ${err?.message || err}`;
  document.querySelector('#loading .spinner').style.display = 'none';
});

// handy for debugging from the console
window.viewer = {
  app, camera, rig, content, holder, CONFIG, stops, goToStop, ar, setClip, clipBox, get guide() { return guide; },
  setView: (pos, target) => setOrbitFromPose(new pc.Vec3(...pos), new pc.Vec3(...target), true)
};
