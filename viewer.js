import * as pc from 'playcanvas';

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

  if (pointers.size === 2) {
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
    const hit = pickLabelFromScreen(e.clientX, e.clientY);
    if (hit) goToStop(hit.index);
  }
  if (pointers.size < 2) pinchDist = 0;
};
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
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
  for (const s of stops) {
    const e = s.entity;
    const wp = e.getPosition();
    const dist = tmpV.sub2(camPos, wp).length();
    // constant on-screen size, clamped
    const w = pc.math.clamp(dist * 0.16, 0.03, 1.6);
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
    case 'exit': app.xr.end(); break;
  }
});

// ---------------------------------------------------------------------------
// XR session start / end
// ---------------------------------------------------------------------------
function enterXR(type) {
  if (app.xr.active) return;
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
    if (hit) { activeStop = hit.index; teleportVR(hit); }
  }
});

// squeeze (grip) in VR = next tour stop
app.xr.input.on('squeeze', () => {
  if (app.xr.type === pc.XRTYPE_VR) goToStop(activeStop + 1);
});

// Button availability
function refreshXRButtons() {
  const secure = window.isSecureContext;
  const vr = app.xr.supported && app.xr.isAvailable(pc.XRTYPE_VR);
  const arOk = app.xr.supported && app.xr.isAvailable(pc.XRTYPE_AR);
  ui.vr.disabled = !vr;
  ui.ar.disabled = !arOk;
  ui.vr.title = vr ? 'Enter VR' : 'VR needs a WebXR headset (e.g. Meta Quest browser)';
  ui.ar.title = arOk ? 'Enter AR' : 'AR needs Android Chrome or a Quest 3 / 3S';
  if (!secure) ui.xrNote.textContent = 'AR/VR needs HTTPS (or localhost). Host this page on an https:// site to use it on a headset or phone.';
  else if (!vr && !arOk) ui.xrNote.textContent = 'Open this page on a Meta Quest (VR + AR) or Android phone in Chrome (AR) to enable the VR / AR buttons.';
  else ui.xrNote.textContent = '';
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

  ui.loading.classList.add('done');
}

app.on('update', (dt) => {
  if (!app.xr.active) {
    updateKeys(dt);
    updateOrbit(dt);
  } else if (app.xr.type === pc.XRTYPE_VR) {
    updateVR(dt);
  } else {
    updateAR(dt);
  }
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
  app, camera, rig, content, holder, CONFIG, stops, goToStop, ar, setClip, clipBox,
  setView: (pos, target) => setOrbitFromPose(new pc.Vec3(...pos), new pc.Vec3(...target), true)
};
