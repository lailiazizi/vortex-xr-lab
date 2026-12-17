import * as pc from 'playcanvas';

// ---------------------------------------------------------------------------
// Door portal: the phone recognises the artwork on the Vortex XR Lab door (MindAR image
// tracking) and shows the lab's Gaussian splat through the real door, lined up with the
// real room behind it.
//
// The splat never moves (moving it would make the engine rebuild its buffers every frame);
// instead the virtual camera is placed where the phone is, relative to the door.
// ---------------------------------------------------------------------------
const params = new URLSearchParams(location.search);
const MINDAR_URL = 'https://cdn.jsdelivr.net/npm/mind-ar@1.2.5/dist/mindar-image.prod.js';
const CFG = {
  splatUrl: params.get('splat') || 'splat/meta.json',
  targetUrl: 'door/targets.mind?v=2',
  artHeight: parseFloat(params.get('arth') ?? '2.05'),   // printed height of the door artwork, metres
  // Where the door is inside the scan (viewer coordinates, measured from the splat):
  // the door under the KELUAR sign, ~0.92 × 2.1 m, facing out towards the corridor.
  doorCentre: new pc.Vec3(4.01, -0.54, 3.50),
  doorRight: new pc.Vec3(-0.076, 0, -0.997),   // the door's right-hand side, seen from the corridor
  // fine-tuning: shift the scan relative to the door (metres; + = right / up / towards you)
  shift: new pc.Vec3(parseFloat(params.get('dx') ?? '0'), parseFloat(params.get('dy') ?? '0'), parseFloat(params.get('dz') ?? '0')),
  cut: 0.12,                                    // hide splats this close to the door plane (the door leaf itself)
  // field of view across the long side of the camera image (iPhone main camera ≈ 67°).
  // MindAR assumes 45°, which makes the phone seem too far from the door.
  fovLong: parseFloat(params.get('fov') ?? '67'),
  test: params.get('test')                      // ?test=door/test/door-photo.jpg uses a still photo instead of the camera
};

const $ = (id) => document.getElementById(id);
const ui = {
  video: $('cam'), canvas: $('app'), framePoly: $('frame-poly'),
  intro: $('intro'), start: $('start'), introNote: $('intro-note'),
  scan: $('scan'), status: $('status')
};

// ---------------------------------------------------------------------------
// Door frame in scan space: right, up, normal (out of the door, towards the viewer), centre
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
app.autoRender = false;   // only draw while the door is in view

const camera = new pc.Entity('camera');
camera.addComponent('camera', {
  clearColor: new pc.Color(0, 0, 0, 0),
  fov: 45, nearClip: 0.05, farClip: 100,
  toneMapping: pc.TONEMAP_LINEAR, gammaCorrection: pc.GAMMA_SRGB
});
app.root.addChild(camera);

// Crop: hide the door leaf and anything on the corridor side of it, so you see through it.
const CLIP_GLSL = `
uniform mat4 uClipMatrix;
void modifySplatCenter(inout vec3 center) {}
void modifySplatRotationScale(vec3 originalCenter, vec3 modifiedCenter, inout vec4 rotation, inout vec3 scale) {}
void modifySplatColor(vec3 center, inout vec4 color) {
  vec3 p = (uClipMatrix * vec4(center, 1.0)).xyz;
  if (any(greaterThan(abs(p), vec3(1.0)))) color.a = 0.0;
}`;
function clipMatrix() {
  // a 30 m box whose front face sits CFG.cut behind the door, on the lab side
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
// Tracking
// ---------------------------------------------------------------------------
const track = {
  controller: null,
  dims: null,           // [width, height] of the target image in pixels
  pose: null,           // latest camera-from-artwork matrix (MindAR, pixel units), or null
  visible: false,
  open: 0,              // door opening animation 0..1
  lostAt: 0,
  everFound: false
};
const tmp = { m: new pc.Mat4(), post: new pc.Mat4(), cam: new pc.Mat4(), q: new pc.Quat(), v: new pc.Vec3() };

function onTrackerUpdate(data) {
  if (data.type !== 'updateMatrix') return;
  if (data.worldMatrix) {
    if (!track.visible) {
      if (performance.now() - track.lostAt > 2000) track.open = 0;   // re-open only after a real gap
      track.visible = true;
      track.everFound = true;
      ui.scan.hidden = true;
      ui.status.textContent = '';
      ui.framePoly.classList.add('on');
    }
    track.pose = data.worldMatrix;
  } else {
    track.visible = false;
    track.pose = null;
    track.lostAt = performance.now();
    ui.scan.hidden = false;
    ui.framePoly.classList.remove('on');
    setClipPath('polygon(0 0, 0 0, 0 0)');
  }
}

function setClipPath(v) {
  ui.canvas.style.clipPath = v;
  ui.canvas.style.webkitClipPath = v;   // older iPhone Safari
}

// camera pose in scan space = doorToScan × inverse(camera-from-artwork in metres)
function placeCamera() {
  const [w, h] = track.dims;
  const s = CFG.artHeight / h;                         // metres per target pixel
  tmp.m.set(track.pose);                               // artwork (px, origin bottom-left) -> camera (px)
  tmp.post.setTranslate(w / 2, h / 2, 0);              // artwork centre
  tmp.m.mul(tmp.post);
  const d = tmp.m.data;
  d[12] *= s; d[13] *= s; d[14] *= s;                  // pixels -> metres
  // remove any scale the smoothing filter left in the rotation
  for (const c of [0, 4, 8]) {
    const len = Math.hypot(d[c], d[c + 1], d[c + 2]) || 1;
    d[c] /= len; d[c + 1] /= len; d[c + 2] /= len;
  }
  tmp.post.copy(tmp.m).invert();
  tmp.cam.mul2(doorToScan, tmp.post);
  camera.setPosition(tmp.cam.getTranslation(tmp.v));
  camera.setRotation(tmp.q.setFromMat4(tmp.cam));
}

// door outline on screen (the artwork's corners), opening from the middle
function doorOutline(openAmount) {
  const [w, h] = track.dims;
  const H = CFG.artHeight, W = H * w / h * openAmount;
  const pts = [];
  for (const [x, y] of [[-W / 2, H / 2], [W / 2, H / 2], [W / 2, -H / 2], [-W / 2, -H / 2]]) {
    const p = new pc.Vec3(x, y, 0);
    doorToScan.transformPoint(p, p);
    const sp = camera.camera.worldToScreen(p);
    if (sp.z < 0) return null;   // behind the camera
    pts.push([sp.x, sp.y]);
  }
  return pts;
}

app.on('update', (dt) => {
  if (!track.visible || !track.pose || !track.dims) return;
  track.open = Math.min(1, track.open + dt / 1.2);
  const ease = 1 - Math.pow(1 - track.open, 3);
  placeCamera();
  const pts = doorOutline(Math.max(0.02, ease));
  if (pts) {
    const css = pts.map(([x, y]) => `${x.toFixed(1)}px ${y.toFixed(1)}px`).join(', ');
    setClipPath(`polygon(${css})`);
    ui.framePoly.setAttribute('points', pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' '));
  }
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
  const visibleH = H / scale;                         // video pixels visible vertically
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
  try {
    await startVideo();
  } catch (e) {
    ui.start.disabled = false;
    ui.start.textContent = 'Start';
    ui.introNote.textContent = 'The camera is needed to see the door (' + (e?.name || e) + '). Allow it and try again.';
    return;
  }
  ui.intro.hidden = true;
  ui.scan.hidden = false;
  fitCamera();

  const ctrl = new mindar.Controller({
    inputWidth: ui.video.videoWidth,
    inputHeight: ui.video.videoHeight,
    maxTrack: 1,
    warmupTolerance: 3,
    missTolerance: 10,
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
window.door = { app, camera, track, CFG, doorToScan, fitCamera };
