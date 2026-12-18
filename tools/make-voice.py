"""
Zero's voice: turns every sentence of avatar/script.json into a small MP3 with Kokoro (an open
text-to-speech model that runs on this PC), made cute and robot-like:
  1. Kokoro speaks the sentence a little slowly,
  2. everything is shifted up (pitch and voice character together, like a smaller person: childlike)
     which also brings the speed back up to normal,
  3. a faint robotic shimmer is mixed in.
The files go to avatar/voice/, with avatar/voice/manifest.json mapping each sentence to its file.
Zero plays these; a sentence without a file (new or changed text) falls back to the device voice.

Setup (once, from the project folder):
  python -m venv .venv-voice
  .venv-voice\\Scripts\\python -m pip install kokoro-onnx soundfile lameenc scipy numpy
  download kokoro-v1.0.onnx and voices-v1.0.bin from
  https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.0 into tools/kokoro/

Use:
  .venv-voice\\Scripts\\python tools/make-voice.py              all lines, with the settings below
  .venv-voice\\Scripts\\python tools/make-voice.py --samples    a few voices to compare (tools/voice-samples/)
  options: --voice af_heart  --shift 1.25  --speed 1.08  --robot 0.25
"""
import argparse, hashlib, json, re
from pathlib import Path

import numpy as np
from scipy.signal import resample_poly
import lameenc
from kokoro_onnx import Kokoro

ROOT = Path(__file__).resolve().parent.parent
MODEL = ROOT / 'tools' / 'kokoro' / 'kokoro-v1.0.onnx'
VOICES = ROOT / 'tools' / 'kokoro' / 'voices-v1.0.bin'
SCRIPT = ROOT / 'avatar' / 'script.json'
OUT = ROOT / 'avatar' / 'voice'
SR = 24000

DEFAULTS = dict(voice='af_bella', shift=1.35, speed=1.08, robot=0.25)


def sentences(text):
    # same split as avatar.js: text.match(/[^.!?]+[.!?]*\s*/g), trimmed
    return [s.strip() for s in re.findall(r'[^.!?]+[.!?]*\s*', text) if s.strip()]


def lang_of(voice):
    return 'en-gb' if voice.startswith('b') else 'en-us'


def cute_robot(kokoro, text, voice, shift, speed, robot):
    # 1. speak slowly enough that the shift brings it to `speed`
    x, sr = kokoro.create(text, voice=voice, speed=max(0.5, min(2.0, speed / shift)), lang=lang_of(voice))
    x = np.asarray(x, dtype=np.float64)
    # 2. shift up: play faster by `shift` (pitch + formants up = smaller, younger voice)
    up = 100
    x = resample_poly(x, up, int(round(up * shift)))
    t = np.arange(len(x)) / sr
    # 3. robot shimmer: a little ring modulation and a very short flanger
    if robot > 0:
        ring = x * np.sin(2 * np.pi * 70 * t)
        d = int(0.0025 * sr) + (1.2e-3 * sr * (1 + np.sin(2 * np.pi * 0.8 * t)) / 2).astype(int)
        idx = np.clip(np.arange(len(x)) - d, 0, len(x) - 1)
        flange = x[idx]
        x = x * (1 - 0.5 * robot) + 0.35 * robot * ring + 0.5 * robot * flange
    # tidy: short fades, normalise to -1 dBFS
    f = min(len(x) // 4, int(0.01 * sr))
    if f > 0:
        x[:f] *= np.linspace(0, 1, f); x[-f:] *= np.linspace(1, 0, f)
    x = x / (np.max(np.abs(x)) + 1e-9) * 0.89
    return np.concatenate([x, np.zeros(int(0.08 * sr))]), sr


def mp3(x, sr):
    enc = lameenc.Encoder()
    enc.set_bit_rate(64); enc.set_in_sample_rate(sr); enc.set_channels(1); enc.set_quality(2)
    pcm = (np.clip(x, -1, 1) * 32767).astype('<i2').tobytes()
    return enc.encode(pcm) + enc.flush()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--samples', action='store_true')
    for k, v in DEFAULTS.items():
        ap.add_argument('--' + k, type=type(v), default=v)
    a = ap.parse_args()
    kokoro = Kokoro(str(MODEL), str(VOICES))

    if a.samples:
        out = ROOT / 'tools' / 'voice-samples'
        out.mkdir(exist_ok=True)
        text = "Hi! I'm Zero, the AI companion of the Vortex XR Lab. Come on, let me show you around!"
        for voice in ['af_heart', 'af_bella', 'af_sky', 'af_nicole', 'bf_lily', 'bf_emma']:
            for shift in [1.2, 1.32]:
                x, sr = cute_robot(kokoro, text, voice, shift, a.speed, a.robot)
                name = f'{voice}_shift{shift}.mp3'
                (out / name).write_bytes(mp3(x, sr))
                print('sample', name)
        return

    script = json.loads(SCRIPT.read_text(encoding='utf-8'))
    lines = [script.get('intro', ''), script.get('door', ''), script.get('outro', '')]
    lines += list((script.get('stops') or {}).values())
    todo = []
    for line in lines:
        for s in sentences(line or ''):
            if s not in todo:
                todo.append(s)
    OUT.mkdir(parents=True, exist_ok=True)
    settings = dict(voice=a.voice, shift=a.shift, speed=a.speed, robot=a.robot)
    tag = hashlib.sha1(json.dumps(settings, sort_keys=True).encode()).hexdigest()[:6]
    manifest = {'settings': settings, 'lines': {}}
    keep = set()
    for s in todo:
        name = hashlib.sha1(s.encode('utf-8')).hexdigest()[:12] + '-' + tag + '.mp3'
        keep.add(name)
        if not (OUT / name).exists():
            x, sr = cute_robot(kokoro, s, a.voice, a.shift, a.speed, a.robot)
            (OUT / name).write_bytes(mp3(x, sr))
            print('made', name, '|', s[:60])
        manifest['lines'][s] = name
    for old in OUT.glob('*.mp3'):          # remove lines that are no longer in the script
        if old.name not in keep:
            old.unlink()
    (OUT / 'manifest.json').write_text(json.dumps(manifest, indent=1, ensure_ascii=False), encoding='utf-8')
    print(len(manifest['lines']), 'lines in avatar/voice/')


if __name__ == '__main__':
    main()
