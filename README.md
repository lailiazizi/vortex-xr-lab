# Vortex XR Lab – Gaussian Splat Viewer (Desktop · VR · AR)

A self-hosted WebXR viewer for the SuperSplat scene `31605f89`, built on the PlayCanvas engine.
It's plain HTML, CSS and JavaScript with no build step.

| File | What it is |
|---|---|
| `index.html` | Page + UI |
| `style.css` | Styling |
| `viewer.js` | Everything else: loading, camera, tour, VR, AR |

## Modes

**Desktop / phone (no headset)**
- Drag to look around. Right-drag or Shift-drag to pan. Scroll or pinch to zoom. WASD/QE to move (Shift for faster).
- **Tour** lists the 12 hotspots from your SuperSplat scene. Use ‹ › to step through them, or click a floating label.
- **▶ Walkthrough** visits every stop automatically, 15 seconds each. Press **⏸ Stop**, or drag the view, to stop it.

**VR (Meta Quest Browser, any WebXR headset)**
- Open the link in the Quest Browser and press the big **🥽 Enter VR** or **📱 Enter AR** button in the middle of the page. (VR uses WebXR, the current version of WebVR.) Add `?quest` to the URL to preview the Quest layout on a PC.
- You start standing on the lab floor at real-world scale.
- Left stick: walk. Right stick left/right: snap turn 30°. Right stick up/down: raise or lower yourself if the floor feels wrong.
- Point at a label and pull the trigger to teleport to that stop. Right grip goes to the next stop.
- Left grip starts or stops the auto walkthrough (a new stop every 15 seconds). If the walkthrough is already running when you press Enter VR, it carries on in VR.

**AR (Android Chrome with ARCore; Meta Quest 3 / 3S passthrough)**
- Move the phone to find the floor or a table, then tap. The lab appears as a 1:20 dollhouse with the ceiling cut away so you can look inside.
- Phone buttons: − / + to resize, ⟳ to rotate, **Life size** to switch to 1:1 and walk inside it, **Exit AR**.
- On Quest: the trigger places it, right stick left/right rotates, right stick up/down resizes.
- In AR the far background of the capture is cropped away, so only the room is shown.

**iPhone / iPad (and any phone): the orange buttons**

Safari on iPhone has no WebXR, so these modes use only the camera and motion sensors. Safari asks to allow motion (and the camera for Camera AR) the first time.
- **📷 Camera AR**: the back camera with the lab floating in front as a dollhouse. Move the phone to look around it, pinch to resize, drag to spin it, ⌖ to put it back in front of you. It isn't anchored to the real floor: if you walk, it moves with you.
- **🧭 Look around**: stand inside the lab at eye height and turn the phone to look around. Tap a label (or use ‹ ›) to jump to that stop, and hold ▲ to walk. **▶ Auto** takes you through every stop by itself; you just turn the phone to look around.

On a PC, add `?phonemodes` to the URL to try these with the mouse.

**🤖 Zero, our AI companion (full viewer, phones, VR and AR)**

Tap **🤖 Zero** (top right) and Zero, the lab's round little AI companion robot, rolls up next to you in the lab scan, introduces the lab and explains each tour stop as you go (Next / Prev, the tour list, the walkthrough or ▶ Auto in Look around). It talks with the device's own voice, with subtitles; ⏭ skips the current line. The walkthrough waits until it has finished talking.
- **VR (Quest):** A or X turns Zero on/off, B or Y takes you to the next stop, and Zero also talks when you pick a label with the trigger. Its words appear in a speech bubble above it.
- **AR:** tap **🤖 Zero** in the AR buttons (phones), or A / X on Quest. Next to the small model it is small too; in Life size it is full size.
- **What it says is in `avatar/script.json`**: `intro`, and `stops` numbered like the tour (1 = first stop). Edit the text there; no code changes needed. The current text is a **draft** built from the tour's own notes and should be replaced with the lab's facts. `voice` sets language, speed (`rate`) and pitch (higher = smaller, cuter robot), and `chirps` turns the little robot beeps on or off.
- **Door portal:** once the wall has opened, Zero (flying, with little jets instead of wheels) flies out of the lab through the door, hovers in front of it and says the `door` line of the script. **🤖 Zero** (top right) turns it off/on; `door.html?zero=0` leaves it out.
- **Zero's voice** is recorded: every sentence of the script is an MP3 in `avatar/voice/`, made on this PC with **Kokoro** (open-source text-to-speech) and made childlike and robotic (shifted up, with a faint robot shimmer) by `tools/make-voice.py`. **After changing the script, run** `.venv-voice\Scripts\python tools/make-voice.py` and publish `avatar/voice/`. Any sentence without a recording is spoken by the device's own voice, so nothing breaks in between. Try other voices with `--samples` (files in `tools/voice-samples/`) and pick one with e.g. `--voice bf_lily --shift 1.3`. Setup steps are at the top of the script.
- Zero flies (little jets, no wheels) everywhere: it hovers next to you and drifts around in slow loops when it isn't talking.
- Zero is built in `avatar.js` from simple shapes and a drawn face (light on phones and Quest).

**🚪 Door portal (`door.html`, any phone, made for iPhone)**

Stand in the corridor 2–3 m from the lab door (EG.10) and point the phone at it. The phone recognises the door artwork and **anchors** the lab scan to the real door. The door opens, the opening grows until the whole wall is see-through, and you can then **walk along the corridor** and keep seeing the lab through the wall, locked in place. Looking at the door again re-aligns it.
- Engine: [8th Wall](https://8thwall.org/) (Niantic Spatial's free distributed engine binary, loaded from jsDelivr): world tracking (SLAM) plus image targets, in iPhone Safari, no app. Needs camera and motion & orientation access.
- The image target is `door/8w/door.json` (with `door/8w/door_luminance.jpg`), the same files 8th Wall's `image-target-cli` makes. It is cut from a real, straight-on **photo of the door** (door, keypad and lettering), because 8th Wall would not match the original design file to the printed door. Rebuild with `tools/make-8w-target.html?src=PHOTO&crop=left,top,width,height&door=left,top,width,height` (pixels: the area to track, and where the door leaf is) if the door changes.
- The door's position inside the scan (under the KELUAR sign) is set in `door.js` (`doorCentre`, `doorRight`).
- URL options: `doorh` = height of the door leaf in metres (default `2.1`), `dx` / `dy` / `dz` = nudge the scan right / up / towards you in metres if it doesn't line up, `wall=0` = door only (no whole-wall reveal), `wl` / `wr` / `wt` = how far the see-through wall reaches left / right of the door and how high (metres, defaults 1.5 / 6.5 / 3), `smooth` = how quickly a new sighting of the door moves the anchor (default `0.2`), `level=0` = also follow the door's tilt (by default it's kept upright). Clean-up of the scan in the portal: `cut` = metres hidden behind the wall (default `0.8`, removes the smeared splats close to the wall), `minalpha` = hide fainter splats (default `0.1`), `maxscale` = hide splats bigger than this in metres (default `0.3`).
- PC test with a photo instead of the camera (no world tracking): `door.html?test=path/to/photo.jpg`.
- The earlier version (MindAR image tracking + motion sensor, no walking) is kept as `door-mindar.html`; it can be tested on a PC with `door-mindar.html?test=path/to/a-photo-of-the-door.jpg`.

## Run it on your PC

```powershell
python -m http.server 8765
```
Open http://localhost:8765. The AR and VR buttons are greyed out on a PC with no headset connected. That's expected.

## Use it on a headset or phone (needs HTTPS)

WebXR only works on `https://` pages or on `localhost`. Pick one of these:

1. **Host it (recommended).** Upload the folder to any static HTTPS host, for example GitHub Pages, Netlify Drop or Cloudflare Pages, and open that URL on the Quest or phone.
2. **Quest over USB, no hosting.** Enable developer mode on the Quest, plug it in, then run:
   ```powershell
   adb reverse tcp:8765 tcp:8765
   ```
   and open `http://localhost:8765` in the Quest Browser.
3. **Android phone over USB.** Same `adb reverse` command, then open `http://localhost:8765` in Chrome on the phone.

## Where the splat comes from

The `splat/` folder holds a copy of the SuperSplat scene `31605f89` (about 16 MB): `meta.json`, the 7 `.webp`
data images, and `settings.json` with the start camera and the hotspots. They were downloaded from SuperSplat's CDN,
so the viewer doesn't depend on superspl.at.

**To update the scan or the hotspots**, edit the scene in SuperSplat, publish it, and replace the files in `splat/`.
You can also export a `.sog` / `.ply` from the SuperSplat Editor and open it with:

```
index.html?splat=splat/lab.sog
```

## URL options

| Parameter | Default | Meaning |
|---|---|---|
| `splat` | `splat/meta.json` | Splat to load (`.sog`, SOG `meta.json`, or `.ply`) |
| `settings` | `splat/settings.json` | Start camera and hotspots. Leave empty to turn off. |
| `floor` | `-1.68` | Height of the lab floor. Measured from the splat, and used to stand you on it in VR and place it in AR. |
| `arscale` | `0.05` | Dollhouse size in AR (1:20) |
| `ceiling` | `3.0` | In AR, hide everything higher than this many metres above the floor |
| `walk` | `15` | Seconds the auto walkthrough stays at each stop (minimum 3) |
| `flip` | `1` | Rotates the Y-down 3DGS capture upright, as SuperSplat does. Set `0` for splats already exported upright. |
