import * as pc from 'playcanvas';

// ---------------------------------------------------------------------------
// Door portal: the phone recognises the artwork on the Vortex XR Lab door (MindAR image
// tracking) and shows the lab's Gaussian splat through the real door, lined up with the
// real room behind it. Once the door has opened, the opening grows until the whole wall
// is see-through.
//
// Steadiness: the phone's gyroscope drives the view's rotation (smooth, instant), and the
// door tracking only corrects position and slow drift. That also keeps the portal going
// when you turn along the wall and the door leaves the camera view.
//
// The splat never moves (moving it would make the engine rebuild its buffers every frame);
// instead the virtual camera is placed where the phone is, relative to the door.
// ---------------------------------------------------------------------------
const params = new URLSearchParams(location.search);
const num = (k, d) => { const v = parseFloat(params.get(k)); return Number.isFinite(v) ? v : d; };
const MINDAR_URL = 'https://cdn.jsdelivr.net/npm/mind-ar@1.2.5/dist/mindar-image.prod.js';
const FLOOR_Y = -1.68;   // lab floor height in the scan
const CFG = {
  splatUrl: params.get('splat') || 'splat/meta.json',
  targetUrl: 'door/targets.mind?v=2',
  artHeight: num('arth', 2.05),                 // printed height of the door artwork, metres
  // The door inside the scan (viewer coordinates, measured from the splat): the door under the
  // KELUAR sign, ~0.92 × 2.1 m, in the long wall that faces the corridor.
  doorCentre: new pc.Vec3(4.01, -0.54, 3.50),
  // along the wall, towards the door's right-hand side as seen from the corridor (fitted to the whole wall)
  doorRight: new pc.Vec3(-0.025, 0, -1),
  // the see-through wall, in metres from the door centre (as seen from the corridor):
  // 1.5 m to the left (kiosk corner), 6.5 m to the right (green-screen corner), floor to 3 m up
  wall: { left: num('wl', 1.5), right: num('wr', 6.5), bottom: FLOOR_Y - (-0.54), top: num('wt', 3.0) + FLOOR_Y - (-0.54) },
  wallMode: params.get('wall') !== '0',          // ?wall=0 keeps it to the door only
  // fine-tuning: shift the scan relative to the door (metres; + = right / up / towards you)
  shift: new pc.Vec3(num('dx', 0), num('dy', 0), num('dz', 0)),
  cut: 0.2,                                     // hide splats this close to the wall (the door leaf and the wall itself)
  // field of view across the long side of the camera image (iPhone main camera ≈ 67°).
  // MindAR assumes 45°, which makes the phone seem too far from the door.
  fovLong: num('fov', 67),
  // smoothing of the tracked position (0..1 per tracking update; lower = steadier, slower)
  posSmooth: num('smooth', 0.25),
  test: params.get('test')                      // ?test=door/test/door-photo.jpg uses a still photo instead of the camera
};

const $ = (id) => document.getElementById(id);
const ui = {
  video: $('cam'), canvas: $('app'), framePoly: $('frame-poly'),
  intro: $('intro'), start: $('start'), introNote: $('intro-note'),
  scan: $('scan'), status: $('status')
};

// ---------------------------------------------------------------------------
// Door frame in scan space: right, up, normal (out of the wall, towards the viewer), centre
// ---------------------------------------------------------------------------
const up = new pc.Vec3(0, 1, 0);
const right = CFG.doorRight.clone().normalize();
const normal = new pc.Vec3().cross(right, up).normalize();
const centre = CFG.doorCentre.clone()
  .add(right.clone().mulScalar(CFG.shift.x))
  .add(up.clone().mulScalar(CFG.shift.y))
  .add(normal.clone().mulScalar(CFG.shift.z));
const doorToScan = new pc.Mat4();   // door-artwork frame (metres, origin at its centre) -> scan
doorToScan.data.set([
  right.x, right.y, right.z, 0,
  up.x, up.y, up.z, 0,
  normal.x, normal.y, normal.z, 0,
  centre.x, centre.y, centre.z, 1
]);

// ---------------------------------------------------------------------------
// PlayCanvas app (transparent, over the camera video)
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
  fov: 45, nearClip: 0.05, farClip: 100,
  toneMapping: pc.TONEMAP_LINEAR, gammaCorrection: pc.GAMMA_SRGB
});
app.root.addChild(camera);

// Crop: hide the door leaf, the wall and anything on the corridor side, so you see through them.
const CLIP_GLSL = `
uniform mat4 uClipMatrix;
void modifySplatCenter(inout vec3 center) {}
void modifySplatRotationScale(vec3 originalCenter, vec3 modifiedCenter, inout vec4 rotation, inout vec3 scale) {}
void modifySplatColor(vec3 center, inout vec4 color) {
  vec3 p = (uClipMatrix * vec4(center, 1.0)).xyz;
  if (any(greaterThan(abs(p), vec3(1.0)))) color.a = 0.0;
}`;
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
// Gyroscope (DeviceOrientation) → camera orientation, same maths as three.js DeviceOrientationControls
// ---------------------------------------------------------------------------
const gyro = { raw: null };
window.addEventListener('deviceorientation', (e) => {
  if (e.alpha === null && e.beta === null) return;
  gyro.raw = { alpha: e.alpha || 0, beta: e.beta || 0, gamma: e.gamma || 0 };
});
const gq = new pc.Quat();
function gyroQuat(out) {
  const d = pc.math.DEG_TO_RAD;
  const x = gyro.raw.beta * d, y = gyro.raw.alpha * d, z = -gyro.raw.gamma * d;
  const c1 = Math.cos(x / 2), c2 = Math.cos(y / 2), c3 = Math.cos(z / 2);
  const s1 = Math.sin(x / 2), s2 = Math.sin(y / 2), s3 = Math.sin(z / 2);
  out.set(                       // Euler 'YXZ'
    s1 * c2 * c3 + c1 * s2 * s3,
    c1 * s2 * c3 - s1 * c2 * s3,
    c1 * c2 * s3 - s1 * s2 * c3,
    c1 * c2 * c3 + s1 * s2 * s3
  );
  out.mul(gq.set(-Math.SQRT1_2, 0, 0, Math.SQRT1_2));             // camera looks out of the back of the phone
  const screenAngle = (screen.orientation?.angle ?? window.orientation ?? 0) * d;
  out.mul(gq.set(0, 0, Math.sin(-screenAngle / 2), Math.cos(-screenAngle / 2)));
  return out;
}
async function requestMotion() {
  const D = window.DeviceOrientationEvent;   // iOS 13+ asks for permission, from a tap
  if (D && typeof D.requestPermission === 'function') {
    try { await D.requestPermission(); } catch (e) { console.warn('Motion permission', e); }
  }
}

// ---------------------------------------------------------------------------
// Tracking + fusion
// ---------------------------------------------------------------------------
const track = {
  controller: null,
  dims: null,           // [width, height] of the target image in pixels
  tracking: false,      // the door is in view right now
  shown: false,         // the portal is on screen
  lostAt: 0,
  everFound: false,
  open: 0,              // 0..1 door opening, then 1..2 growing to the whole wall
  pos: new pc.Vec3(),   // smoothed camera position (scan space)
  rot: new pc.Quat(),   // smoothed camera rotation, used when there's no gyroscope
  off: null             // gyroscope frame -> scan frame (slowly corrected by tracking)
};
const tmp = { m: new pc.Mat4(), post: new pc.Mat4(), cam: new pc.Mat4(), q: new pc.Quat(), q2: new pc.Quat(), v: new pc.Vec3() };

// camera pose in scan space = doorToScan × inverse(camera-from-artwork in metres)
function measuredCamera(worldMatrix) {
  const [w, h] = track.dims;
  const s = CFG.artHeight / h;                         // metres per target pixel
  tmp.m.set(worldMatrix);                              // artwork (px, origin bottom-left) -> camera (px)
  tmp.post.setTranslate(w / 2, h / 2, 0);              // artwork centre
  tmp.m.mul(tmp.post);
  const d = tmp.m.data;
  d[12] *= s; d[13] *= s; d[14] *= s;                  // pixels -> metres
  for (const c of [0, 4, 8]) {                         // remove scale the smoothing filter leaves in the rotation
    const len = Math.hypot(d[c], d[c + 1], d[c + 2]) || 1;
    d[c] /= len; d[c + 1] /= len; d[c + 2] /= len;
  }
  tmp.post.copy(tmp.m).invert();
  tmp.cam.mul2(doorToScan, tmp.post);
  return tmp.cam;
}

function onTrackerUpdate(data) {
  if (data.type !== 'updateMatrix') return;
  if (!data.worldMatrix) {
    track.tracking = false;
    track.lostAt = performance.now();
    if (!gyro.raw) hidePortal();                       // without a gyroscope we can't hold the view
    return;
  }
  const cam = measuredCamera(data.worldMatrix);
  const p = cam.getTranslation(tmp.v);
  const q = tmp.q.setFromMat4(cam).normalize();
  const first = !track.shown;
  // position: smoothed (snaps on the first sighting)
  if (first) track.pos.copy(p); else track.pos.lerp(track.pos, p, CFG.posSmooth);
  // rotation: with a gyroscope, learn the fixed offset between its frame and the scan; otherwise smooth
  if (gyro.raw) {
    const offMeas = tmp.q2.copy(q).mul(gyroQuat(new pc.Quat()).invert());
    if (!track.off || first) track.off = offMeas.clone();
    else track.off.slerp(track.off, offMeas, 0.08).normalize();
  } else {
    if (first) track.rot.copy(q); else track.rot.slerp(track.rot, q, 0.3).normalize();
  }
  track.tracking = true;
  if (first) showPortal();
}

function showPortal() {
  if (performance.now() - track.lostAt > 3000 || !track.everFound) track.open = 0;
  track.shown = true;
  track.everFound = true;
  ui.scan.hidden = true;
  ui.status.textContent = '';
  ui.framePoly.classList.add('on');
}
function hidePortal() {
  track.shown = false;
  ui.scan.hidden = false;
  ui.framePoly.classList.remove('on');
  setClipPath('polygon(0 0, 0 0, 0 0)');
}
function setClipPath(v) {
  ui.canvas.style.clipPath = v;
  ui.canvas.style.webkitClipPath = v;   // older iPhone Safari
}

// The see-through outline: the door, growing to the whole wall. Rectangle in door-frame metres.
function holeRect(open) {
  const [w, h] = track.dims;
  const dh = CFG.artHeight / 2, dw = dh * w / h;
  const a = Math.min(1, open);                         // door opening from the middle
  const door = { l: -dw * a, r: dw * a, b: -dh, t: dh };
  if (!CFG.wallMode || open <= 1) return door;
  const e = open - 1, k = e * e * (3 - 2 * e);         // smoothstep
  const W = CFG.wall;
  return {
    l: pc.math.lerp(door.l, -W.left, k), r: pc.math.lerp(door.r, W.right, k),
    b: pc.math.lerp(door.b, W.bottom, k), t: pc.math.lerp(door.t, W.top, k)
  };
}

// project a door-frame polygon to the screen, cutting off whatever is behind the camera
const view = new pc.Mat4();
function screenPolygon(rect) {
  view.copy(camera.getWorldTransform()).invert();
  const pts = [[rect.l, rect.t], [rect.r, rect.t], [rect.r, rect.b], [rect.l, rect.b]].map(([x, y]) => {
    const p = doorToScan.transformPoint(new pc.Vec3(x, y, 0));
    return view.transformPoint(p, p);                  // camera space (looking down -z)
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

app.on('update', (dt) => {
  if (!track.shown || !track.dims) return;
  // pose: gyroscope rotation (corrected by tracking) + smoothed tracked position
  if (gyro.raw && track.off) camera.setRotation(tmp.q.copy(track.off).mul(gyroQuat(tmp.q2)));
  else camera.setRotation(track.rot);
  camera.setPosition(track.pos);

  // door opens (1.2 s), then the opening grows to the whole wall (2.5 s)
  track.open = Math.min(CFG.wallMode ? 2 : 1, track.open + dt / (track.open < 1 ? 1.2 : 2.5));
  const ease = track.open < 1 ? 1 - Math.pow(1 - track.open, 3) : track.open;
  const pts = screenPolygon(holeRect(Math.max(0.02, ease)));
  if (pts) {
    setClipPath(`polygon(${pts.map(([x, y]) => `${x.toFixed(1)}px ${y.toFixed(1)}px`).join(', ')})`);
    ui.framePoly.setAttribute('points', pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' '));
  } else {
    setClipPath('polygon(0 0, 0 0, 0 0)');
  }
  // gentle reminder when the door hasn't been seen for a while
  ui.status.textContent = !track.tracking && performance.now() - track.lostAt > 4000
    ? 'Point at the door again now and then to keep the lab lined up.' : '';
  app.renderNextFrame = true;
});

// Camera focal length in video pixels, from the field of view across the image's long side.
function focalPx(vw, vh) {
  return (Math.max(vw, vh) / 2) / Math.tan(CFG.fovLong / 2 * Math.PI / 180);
}
// Give MindAR the real camera lens instead of its built-in 45° guess (before targets are added).
function setTrackerLens(ctrl, vw, vh) {
  const f = focalPx(vw, vh);
  ctrl.projectionTransform = [[f, 0, vw / 2], [0, f, vh / 2], [0, 0, 1]];
  ctrl.projectionMatrix = ctrl._glProjectionMatrix({
    projectionTransform: ctrl.projectionTransform, width: vw, height: vh, near: 10, far: 100000
  });
}
// Match the virtual camera to the phone camera. The video is shown "cover", so the visible
// part is cropped: the vertical field of view of what's on screen is narrower than the camera's.
function fitCamera() {
  const vw = ui.video.videoWidth, vh = ui.video.videoHeight;
  if (!vw || !vh) return;
  const W = window.innerWidth, H = window.innerHeight;
  const scale = Math.max(W / vw, H / vh);
  const visibleH = H / scale;
  camera.camera.fov = 2 * Math.atan((visibleH / 2) / focalPx(vw, vh)) * 180 / Math.PI;
  app.resizeCanvas();
}
window.addEventListener('resize', () => { fitCamera(); app.renderNextFrame = true; });

// ---------------------------------------------------------------------------
// Camera / test input
// ---------------------------------------------------------------------------
async function startVideo() {
  if (CFG.test) {
    // a still photo played as a "camera" so the page can be tested on a PC
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = CFG.test; });
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext('2d');
    const draw = () => g.drawImage(img, 0, 0);
    draw();
    setInterval(draw, 66);
    ui.video.srcObject = c.captureStream(15);
  } else {
    ui.video.srcObject = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: 'environment', width: { ideal: 640 }, height: { ideal: 480 } }
    });
  }
  await new Promise((r) => (ui.video.readyState >= 1 ? r() : ui.video.addEventListener('loadedmetadata', r, { once: true })));
  await ui.video.play().catch(() => {});
  ui.video.width = ui.video.videoWidth;     // MindAR reads the element's width/height
  ui.video.height = ui.video.videoHeight;
}

// ---------------------------------------------------------------------------
// Start-up
// ---------------------------------------------------------------------------
let mindar = null;
const ready = Promise.all([
  loadSplat().then((asset) => {
    const splat = new pc.Entity('splat');
    splat.addComponent('gsplat', { asset });
    splat.setLocalEulerAngles(0, 0, 180);   // the capture is stored upside down (as in the viewer)
    app.root.addChild(splat);
    splat.gsplat.setWorkBufferModifier({ glsl: CLIP_GLSL });
    splat.gsplat.setParameter('uClipMatrix', clipMatrix().data);
    splat.gsplat.workBufferUpdate = pc.WORKBUFFER_UPDATE_ONCE;
  }),
  import(MINDAR_URL).then((m) => { mindar = m; })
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

ui.start.addEventListener('click', async () => {
  ui.start.disabled = true;
  ui.start.textContent = 'Starting camera…';
  const motion = requestMotion();            // must be asked inside the tap on iOS
  try {
    await startVideo();
  } catch (e) {
    ui.start.disabled = false;
    ui.start.textContent = 'Start';
    ui.introNote.textContent = 'The camera is needed to see the door (' + (e?.name || e) + '). Allow it and try again.';
    return;
  }
  await motion;
  ui.intro.hidden = true;
  ui.scan.hidden = false;
  fitCamera();

  const ctrl = new mindar.Controller({
    inputWidth: ui.video.videoWidth,
    inputHeight: ui.video.videoHeight,
    maxTrack: 1,
    warmupTolerance: 3,
    missTolerance: 6,
    // steadier than MindAR's defaults (0.001 / 1000), at the cost of a little lag
    filterMinCF: num('mincf', 0.0001),
    filterBeta: num('beta', 0.01),
    onUpdate: onTrackerUpdate
  });
  setTrackerLens(ctrl, ui.video.videoWidth, ui.video.videoHeight);
  const { dimensions } = await ctrl.addImageTargets(CFG.targetUrl);
  track.dims = dimensions[0];
  track.controller = ctrl;
  ctrl.dummyRun(ui.video);
  ctrl.processVideo(ui.video);
  setTimeout(() => {
    if (!track.everFound) ui.status.textContent = 'Stand 2–3 m from the door so the whole door is in view, with good light.';
  }, 8000);
});

// debugging handle
window.door = { app, camera, track, CFG, doorToScan, fitCamera, gyro };
