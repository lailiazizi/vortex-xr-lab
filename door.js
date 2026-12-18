import * as pc from 'playcanvas';
import { createGuide } from './avatar.js?v=10';

// ---------------------------------------------------------------------------
// Door portal (8th Wall): the phone recognises the artwork on the Vortex XR Lab door and
// anchors the lab's Gaussian splat to the real door. 8th Wall's world tracking (SLAM) then
// keeps it locked in place while you walk along the corridor: the door opens, the opening
// grows to the whole wall, and you can see the lab through the wall as you walk past.
// Seeing the door again re-aligns the anchor.
//
// Two canvases: 8th Wall draws the camera feed on #xr; PlayCanvas draws the splat on #app on
// top, cut to the door/wall outline with a CSS clip-path.
// The splat never moves (moving it would make the engine rebuild its buffers every frame);
// instead the PlayCanvas camera is placed where the phone is, in scan coordinates.
// ---------------------------------------------------------------------------
const params = new URLSearchParams(location.search);
const num = (k, d) => { const v = parseFloat(params.get(k)); return Number.isFinite(v) ? v : d; };
const FLOOR_Y = -1.68;   // lab floor height in the scan
const DOOR_Y = -0.54;    // door centre height in the scan
const CFG = {
  splatUrl: params.get('splat') || 'splat/meta.json',
  targetUrl: 'door/8w/door.json?v=2',
  doorHeight: num('doorh', 2.1),                // height of the door leaf, metres (as measured in the scan)
  // The door inside the scan (viewer coordinates, measured from the splat): the door under the
  // KELUAR sign, in the long wall that faces the corridor.
  doorCentre: new pc.Vec3(4.01, DOOR_Y, 3.50),
  doorRight: new pc.Vec3(-0.025, 0, -1),        // along the wall, to the right as seen from the corridor
  // the see-through wall, metres from the door centre: 1.5 m left, 6.5 m right, floor to 3 m up
  wall: { left: num('wl', 1.5), right: num('wr', 6.5), bottom: FLOOR_Y - DOOR_Y, top: num('wt', 3.0) + FLOOR_Y - DOOR_Y },
  wallMode: params.get('wall') !== '0',          // ?wall=0 keeps it to the door only
  shift: new pc.Vec3(num('dx', 0), num('dy', 0), num('dz', 0)),   // nudge the scan: right / up / towards you
  cut: num('cut', 0.8),                         // hide splats this close to the wall (door leaf and wall), metres
  minAlpha: num('minalpha', 0.1),                 // hide splats fainter than this (haze, floaters)
  maxScale: num('maxscale', 0.3),               // hide splats bigger than this (blurry blobs), metres
  anchorSmooth: num('smooth', 0.2),             // how quickly a new sighting of the door moves the anchor
  levelDoor: params.get('level') !== '0',       // keep the door upright (only its turn about the vertical is tracked)
  test: params.get('test'),                     // ?test=photo.jpg: PC test, the photo replaces the camera (no world tracking)
  zero: params.get('zero') !== '0'              // ?zero=0: no Zero
};


// PC test: give 8th Wall a still photo as its "camera"
if (CFG.test) {
  const gum = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
  const photoStream = (async () => {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = CFG.test; });
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext('2d');
    const draw = () => g.drawImage(img, 0, 0);
    draw(); setInterval(draw, 50);
    return c.captureStream(20);
  })();
  if (navigator.mediaDevices) {
    navigator.mediaDevices.getUserMedia = async (cons) => (cons && cons.video ? photoStream : gum(cons));
  }
}

const $ = (id) => document.getElementById(id);
const ui = {
  xr: $('xr'), canvas: $('app'), framePoly: $('frame-poly'),
  intro: $('intro'), start: $('start'), introNote: $('intro-note'),
  scan: $('scan'), status: $('status')
};

// ---------------------------------------------------------------------------
// Door frame in scan space: right, up, normal (out of the wall, towards the corridor), centre
// ---------------------------------------------------------------------------
const up = new pc.Vec3(0, 1, 0);
const right = CFG.doorRight.clone().normalize();
const normal = new pc.Vec3().cross(right, up).normalize();
const centre = CFG.doorCentre.clone()
  .add(right.clone().mulScalar(CFG.shift.x))
  .add(up.clone().mulScalar(CFG.shift.y))
  .add(normal.clone().mulScalar(CFG.shift.z));
const doorToScan = new pc.Mat4();   // door frame (metres, origin at the door centre) -> scan
doorToScan.data.set([
  right.x, right.y, right.z, 0,
  up.x, up.y, up.z, 0,
  normal.x, normal.y, normal.z, 0,
  centre.x, centre.y, centre.z, 1
]);
const doorRot = new pc.Quat().setFromMat4(doorToScan);

// ---------------------------------------------------------------------------
// PlayCanvas app (transparent, over the camera feed)
// ---------------------------------------------------------------------------
const app = new pc.Application(ui.canvas, {
  graphicsDeviceOptions: { antialias: false, alpha: true }
});
app.setCanvasFillMode(pc.FILLMODE_FILL_WINDOW);
app.setCanvasResolution(pc.RESOLUTION_AUTO);
app.graphicsDevice.maxPixelRatio = Math.min(window.devicePixelRatio, 1.5);
app.autoRender = false;   // only draw while the portal is showing

const camera = new pc.Entity('camera');
camera.addComponent('camera', {
  clearColor: new pc.Color(0, 0, 0, 0),
  fov: 60, nearClip: 0.05, farClip: 100,
  toneMapping: pc.TONEMAP_LINEAR, gammaCorrection: pc.GAMMA_SRGB
});
app.root.addChild(camera);
window.addEventListener('resize', () => app.resizeCanvas());

// Crop: hide the door leaf, the wall and anything on the corridor side, so you see through them.
// Clean-up: also drop faint splats (haze / floaters) and very large blurry ones.
const CLIP_GLSL = `
uniform mat4 uClipMatrix;
uniform float uMinAlpha;
uniform float uMaxScale;
void modifySplatCenter(inout vec3 center) {}
void modifySplatRotationScale(vec3 originalCenter, vec3 modifiedCenter, inout vec4 rotation, inout vec3 scale) {
  if (max(scale.x, max(scale.y, scale.z)) > uMaxScale) scale = vec3(0.0);
}
void modifySplatColor(vec3 center, inout vec4 color) {
  vec3 p = (uClipMatrix * vec4(center, 1.0)).xyz;
  if (any(greaterThan(abs(p), vec3(1.0)))) color.a = 0.0;
  if (color.a < uMinAlpha) color.a = 0.0;
}`;
// apply the crop / clean-up settings (re-run after changing CFG.cut / minAlpha / maxScale)
function applyClean() {
  const s = app.root.findByName('splat');
  if (!s) return;
  s.gsplat.setParameter('uClipMatrix', clipMatrix().data);
  s.gsplat.setParameter('uMinAlpha', CFG.minAlpha);
  s.gsplat.setParameter('uMaxScale', CFG.maxScale);
  s.gsplat.workBufferUpdate = pc.WORKBUFFER_UPDATE_ONCE;
  app.renderNextFrame = true;
}
function clipMatrix() {
  // a 30 m box whose front face sits CFG.cut behind the wall, on the lab side
  const L = 15;
  const box = new pc.Mat4().mul2(doorToScan, new pc.Mat4().setTRS(
    new pc.Vec3(0, 0, -(CFG.cut + L)), pc.Quat.IDENTITY, new pc.Vec3(L, L, L)));
  return box.invert();
}

function loadSplat() {
  return new Promise((resolve, reject) => {
    const asset = new pc.Asset('splat', 'gsplat', { url: CFG.splatUrl });
    asset.on('load', () => resolve(asset));
    asset.on('error', reject);
    app.assets.add(asset);
    app.assets.load(asset);
  });
}

// ---------------------------------------------------------------------------
// Anchor: where the door is in 8th Wall's world, and the map from that world to the scan
// ---------------------------------------------------------------------------
const state = {
  target: null,          // the image target data (door/8w/door.json)
  cropMetres: 1,         // real height of the tracked part of the artwork
  cropOffset: new pc.Vec3(),   // its centre relative to the door centre, metres
  doorAspect: 0.44,      // door leaf width / height
  anchor: null,          // {pos: Vec3, rot: Quat (yaw only), k: metres per world unit}
  seeing: false,         // the door is in view right now
  lastSeen: 0,
  cam: null,             // latest camera from 8th Wall: {position, rotation, fovY}
  tracking: 'LIMITED',
  open: 0,               // 0..1 door opening, then 1..2 growing to the whole wall
  shown: false
};
const tq = new pc.Quat(), tv = new pc.Vec3(), tv2 = new pc.Vec3();

// From an image-target event: the door's pose in 8th Wall's world.
function measureAnchor(d) {
  const pos = new pc.Vec3(d.position.x, d.position.y, d.position.z);
  let rot = new pc.Quat(d.rotation.x, d.rotation.y, d.rotation.z, d.rotation.w).normalize();
  const heightWorld = (d.scale || 1) * (d.scaledHeight || 1);   // height of the tracked image, world units
  const k = state.cropMetres / heightWorld;                      // metres per world unit
  if (CFG.levelDoor) {
    // the door is vertical: keep only its turn about the vertical axis (removes wobble and tilt)
    const n = rot.transformVector(new pc.Vec3(0, 0, 1));
    if (Math.hypot(n.x, n.z) > 0.2) rot = new pc.Quat().setFromEulerAngles(0, Math.atan2(n.x, n.z) * pc.math.RAD_TO_DEG, 0);
  }
  // move from the tracked area's centre to the door's centre
  pos.sub(rot.transformVector(state.cropOffset.clone().mulScalar(1 / k)));
  return { pos, rot, k };
}

function onImage(kind, d) {
  if (state.target && d.name && d.name !== state.target.name) return;
  if (kind === 'lost') { state.seeing = false; return; }
  const m = measureAnchor(d);
  const a = state.anchor;
  if (!a || (kind === 'found' && performance.now() - state.lastSeen > 3000)) {
    state.anchor = m;                       // first sighting (or after a long time): snap
  } else {
    const s = CFG.anchorSmooth;             // later sightings: ease the anchor towards the new estimate
    a.pos.lerp(a.pos, m.pos, s);
    a.rot.slerp(a.rot, m.rot, s).normalize();
    a.k = pc.math.lerp(a.k, m.k, s);
  }
  state.seeing = true;
  state.lastSeen = performance.now();
  if (!state.shown) showPortal();
}

// 8th Wall world -> scan: scan = doorToScan( k · R⁻¹ · (x − p) )
function worldToScanPoint(x, out) {
  const a = state.anchor;
  tq.copy(a.rot).invert();
  tv.copy(x).sub(a.pos);
  tq.transformVector(tv, tv).mulScalar(a.k);
  return doorToScan.transformPoint(tv, out);
}
function worldToScanRot(q, out) {
  return out.copy(doorRot).mul(tq.copy(state.anchor.rot).invert()).mul(q);
}

function showPortal() {
  if (performance.now() - state.lastSeen > 3000 || !state.shown) state.open = 0;
  state.shown = true;
  ui.scan.hidden = true;
  ui.framePoly.classList.add('on');
}
function setClipPath(v) {
  ui.canvas.style.clipPath = v;
  ui.canvas.style.webkitClipPath = v;   // older iPhone Safari
}

// The see-through outline: the door, growing to the whole wall. Rectangle in door-frame metres.
function holeRect(open) {
  const dh = CFG.doorHeight / 2;
  const dw = dh * state.doorAspect;
  const a = Math.min(1, open);
  const door = { l: -dw * a, r: dw * a, b: -dh, t: dh };
  if (!CFG.wallMode || open <= 1) return door;
  const e = open - 1, k = e * e * (3 - 2 * e);
  const W = CFG.wall;
  return {
    l: pc.math.lerp(door.l, -W.left, k), r: pc.math.lerp(door.r, W.right, k),
    b: pc.math.lerp(door.b, W.bottom, k), t: pc.math.lerp(door.t, W.top, k)
  };
}

// project a door-frame rectangle to the screen, cutting off whatever is behind the camera
const view = new pc.Mat4();
function screenPolygon(rect) {
  view.copy(camera.getWorldTransform()).invert();
  const pts = [[rect.l, rect.t], [rect.r, rect.t], [rect.r, rect.b], [rect.l, rect.b]].map(([x, y]) => {
    const p = doorToScan.transformPoint(new pc.Vec3(x, y, 0));
    return view.transformPoint(p, p);
  });
  const near = -0.1, clipped = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const ain = a.z <= near, bin = b.z <= near;
    if (ain) clipped.push(a);
    if (ain !== bin) clipped.push(new pc.Vec3().lerp(a, b, (near - a.z) / (b.z - a.z)));
  }
  if (clipped.length < 3) return null;
  const world = camera.getWorldTransform();
  return clipped.map((c) => {
    const sp = camera.camera.worldToScreen(world.transformPoint(c, new pc.Vec3()));
    return [sp.x, sp.y];
  });
}

// Each 8th Wall frame: place the PlayCanvas camera where the phone is, in scan coordinates.
function onCamera(c) {
  state.cam = c;
  if (!state.anchor) return;
  camera.camera.fov = c.fovY;
  camera.setPosition(worldToScanPoint(tv2.set(c.position.x, c.position.y, c.position.z), new pc.Vec3()));
  camera.setRotation(worldToScanRot(new pc.Quat(c.rotation.x, c.rotation.y, c.rotation.z, c.rotation.w), new pc.Quat()));
  app.renderNextFrame = true;
}

app.on('update', (dt) => {
  if (!state.shown || !state.anchor) return;
  state.open = Math.min(CFG.wallMode ? 2 : 1, state.open + dt / (state.open < 1 ? 1.2 : 2.5));
  const ease = state.open < 1 ? 1 - Math.pow(1 - state.open, 3) : state.open;
  const pts = screenPolygon(holeRect(Math.max(0.02, ease)));
  if (pts) {
    setClipPath(`polygon(${pts.map(([x, y]) => `${x.toFixed(1)}px ${y.toFixed(1)}px`).join(', ')})`);
    ui.framePoly.setAttribute('points', pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' '));
  } else {
    setClipPath('polygon(0 0, 0 0, 0 0)');
    ui.framePoly.setAttribute('points', '');
  }
  updateZero(dt);
  ui.status.textContent = state.tracking !== 'NORMAL'
    ? 'Move the phone slowly so it can follow the room…'
    : (!state.seeing && performance.now() - state.lastSeen > 20000 ? 'Look back at the door now and then to keep the lab lined up.' : '');
  app.renderNextFrame = true;
});

// ---------------------------------------------------------------------------
// Zero, the lab's AI companion: once the wall has opened it flies out of the lab through the
// door and hovers in front of the wall, to the right of the door, and welcomes you.
// (It is drawn with the lab, so it shows inside the opening.)
// ---------------------------------------------------------------------------
const inDoor = (x, y, z) => doorToScan.transformPoint(new pc.Vec3(x, y, z));
const ZERO_Y = CFG.wall.bottom + 0.85;   // its base, 0.85 m above the floor
const zero = CFG.zero ? createGuide({
  app, camera, layer: app.scene.layers.getLayerByName('Immediate'),
  flying: true, introKey: 'door',
  homeSpot: () => CFG.wallMode ? inDoor(0.4, ZERO_Y, 0.3) : inDoor(0, ZERO_Y, 0.5),   // in front of the door, a little to the right
  appearFrom: () => inDoor(0, ZERO_Y, -3),
  button: $('zero-btn'), subtitle: $('guide-sub'), scriptUrl: 'avatar/script.json?v=5'
}) : null;
let zeroCalled = false;
function updateZero(dt) {
  if (!zero) return;
  if (!zeroCalled && state.open >= (CFG.wallMode ? 1.25 : 0.9)) {
    zeroCalled = true;
    $('zero-btn').hidden = false;
    zero.setOn(true);
  }
  zero.update(dt);
}

// ---------------------------------------------------------------------------
// 8th Wall
// ---------------------------------------------------------------------------
const xrLoaded = new Promise((resolve) => {
  if (window.XR8) resolve(window.XR8);
  else window.addEventListener('xrloaded', () => resolve(window.XR8), { once: true });
});

function fillWindow() {
  ui.xr.width = window.innerWidth;
  ui.xr.height = window.innerHeight;
}

function doorModule() {
  return {
    name: 'vortexdoor',
    onAttach: fillWindow,
    onDeviceOrientationChange: () => requestAnimationFrame(fillWindow),
    onStart: ({ canvasWidth, canvasHeight }) => {
      window.XR8.XrController.updateCameraProjectionMatrix({
        cam: { pixelRectWidth: canvasWidth, pixelRectHeight: canvasHeight, nearClipPlane: 0.05, farClipPlane: 100 }
      });
      ui.intro.hidden = true;
      ui.scan.hidden = false;
    },
    onCanvasSizeChange: ({ canvasWidth, canvasHeight }) => {
      window.XR8.XrController.updateCameraProjectionMatrix({
        cam: { pixelRectWidth: canvasWidth, pixelRectHeight: canvasHeight, nearClipPlane: 0.05, farClipPlane: 100 }
      });
    },
    onUpdate: ({ processCpuResult }) => {
      const r = processCpuResult.reality;
      if (!r || !r.intrinsics || !r.position || !r.rotation) return;
      state.tracking = r.trackingStatus || state.tracking;
      onCamera({ position: r.position, rotation: r.rotation, fovY: 2 * Math.atan(1 / r.intrinsics[5]) * pc.math.RAD_TO_DEG });
    },
    onCameraStatusChange: ({ status }) => {
      if (status === 'failed') failStart('The camera is needed to see the door. Allow it in Settings › Safari › Camera and try again.');
    },
    onException: (e) => {
      console.error('8th Wall', e);
      try { window.XR8.stop(); } catch (_) { /* already stopped */ }
      if (e?.type === 'permission') {
        failStart(e.permission === 'camera'
          ? 'The camera is needed to see the door. Allow camera access for this site and try again.'
          : 'Motion & orientation access is needed so the lab stays in place as you walk. ' +
            'Allow it when asked (if you said no: close this tab, open the link again and tap Allow).');
      } else {
        failStart('AR could not start on this device (' + (e?.message || e?.type || JSON.stringify(e)) + ').');
      }
    },
    listeners: [
      { event: 'reality.imagefound', process: ({ detail }) => onImage('found', detail) },
      { event: 'reality.imageupdated', process: ({ detail }) => onImage('updated', detail) },
      { event: 'reality.imagelost', process: ({ detail }) => onImage('lost', detail) },
      { event: 'reality.trackingstatus', process: ({ detail }) => { state.tracking = detail.status; } }
    ]
  };
}

function failStart(msg) {
  ui.intro.hidden = false;
  ui.scan.hidden = true;
  ui.start.disabled = false;
  ui.start.textContent = 'Start';
  ui.introNote.textContent = msg;
}

// ---------------------------------------------------------------------------
// Start-up
// ---------------------------------------------------------------------------
const ready = Promise.all([
  loadSplat().then((asset) => {
    const splat = new pc.Entity('splat');
    splat.addComponent('gsplat', { asset });
    splat.setLocalEulerAngles(0, 0, 180);   // the capture is stored upside down (as in the viewer)
    app.root.addChild(splat);
    splat.gsplat.setWorkBufferModifier({ glsl: CLIP_GLSL });
    applyClean();
  }),
  fetch(CFG.targetUrl).then((r) => r.json()).then((t) => {
    state.target = t;
    const p = t.properties;
    // where the door is in the target's source image (a photo of the door, or the artwork itself)
    const d = t.metadata?.door || { left: 0, top: 0, width: p.originalWidth, height: p.originalHeight };
    const mPerPx = CFG.doorHeight / d.height;
    state.doorAspect = d.width / d.height;
    state.cropMetres = p.height * mPerPx;
    // tracked area's centre relative to the door centre, metres (x right, y up)
    state.cropOffset = new pc.Vec3(
      (p.left + p.width / 2 - (d.left + d.width / 2)) * mPerPx,
      ((d.top + d.height / 2) - (p.top + p.height / 2)) * mPerPx, 0);
  }),
  xrLoaded
]);
app.start();

ready.then(() => {
  ui.start.disabled = false;
  ui.start.textContent = 'Start';
}).catch((e) => {
  console.error(e);
  ui.start.textContent = 'Could not load';
  ui.introNote.textContent = String(e?.message || e);
});

ui.start.addEventListener('click', () => {
  ui.start.disabled = true;
  ui.start.textContent = 'Starting camera…';
  // iPhone: motion sensors must be allowed from inside the tap
  for (const E of [window.DeviceMotionEvent, window.DeviceOrientationEvent]) {
    if (E && typeof E.requestPermission === 'function') E.requestPermission().catch(() => {});
  }
  zero?.unlock();   // iPhone: allow Zero to talk later
  const XR8 = window.XR8;
  try {
    XR8.XrController.configure({
      disableWorldTracking: !!CFG.test,          // a still photo can't be world-tracked
      imageTargetData: [state.target]
    });
    XR8.clearCameraPipelineModules?.();
    XR8.addCameraPipelineModules([
      XR8.GlTextureRenderer.pipelineModule(),
      XR8.XrController.pipelineModule(),
      doorModule()
    ]);
    XR8.run(CFG.test ? { canvas: ui.xr, allowedDevices: XR8.XrConfig.device().ANY } : { canvas: ui.xr });
  } catch (e) {
    console.error(e);
    failStart('Could not start AR on this device: ' + (e?.message || e));
    return;
  }
  setTimeout(() => {
    if (!state.anchor && !ui.scan.hidden) ui.status.textContent = 'Stand 2–3 m from the door so the whole door is in view, with good light.';
  }, 10000);
});

// debugging / testing handle
window.door = { app, camera, state, CFG, doorToScan, onImage, onCamera, worldToScanPoint, applyClean, zero };
