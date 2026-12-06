"""Build the Antigravity character media from the MiniMax H3 source clips.

Usage: python -I scripts/build-antigravity-avatars.py [--source DIR]

Source clips (MiniMax_H3_000NN_.mp4):
  4, 5   standing daily pose (896x1056), random per loop on non-session surfaces
  6      unused (kept out of the app)
  7, 8   desk work; merged as 8 (normal) then 7 (special, chin on hand)
  9      desk standby
  10, 11 desk celebration, one picked at random per milestone
All desk clips start and end on the same typing pose, so they cut and loop cleanly.

Originals keep the full composition for 'full' framing. Every downscaled variant is cropped,
lanczos-scaled with full chroma interpolation and lightly luma-sharpened offline, so the
browser never shrinks a 960px stream into a small circle (which produced jagged edges).
"""
import argparse, hashlib, json, subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'packages' / 'workbench' / 'src' / 'assets' / 'antigravity'

# (width, height, x, y) in source pixels; fixed across frames.
SESSION_CROP = (820, 820, 140, 110)   # desk scene: girl plus the whole laptop
DAILY_CROP = (440, 440, 210, 10)      # standing: head and shoulders
SQUAD_CROP = (700, 700, 98, 0)        # standing: upper body

SESSION_CLIPS = {'idle': [9], 'working': [8, 7], 'milestone-a': [10], 'milestone-b': [11]}
DAILY_CLIPS = {'daily-a': 4, 'daily-b': 5}
SESSION_WIDTHS = (148, 222, 296, 444)
SMALL_WIDTHS = (40, 80, 120, 160, 192)
SQUAD_WIDTHS = (256, 384, 512)
SHARPEN = 'unsharp=3:3:0.30:3:3:0'


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run(args):
    subprocess.run(['ffmpeg', '-v', 'error', '-y', *args], check=True)


def scaled(crop, px):
    w, h, x, y = crop
    return f'crop={w}:{h}:{x}:{y},scale={px}:{px}:flags=lanczos+accurate_rnd+full_chroma_int,{SHARPEN}'


def x264(crf):
    return ['-an', '-c:v', 'libx264', '-preset', 'slow', '-tune', 'animation', '-crf', str(crf),
            '-x264-params', 'deblock=-1,-1', '-pix_fmt', 'yuv420p', '-fps_mode', 'passthrough',
            '-movflags', '+faststart']


def encode(sources, vf, out: Path, crf):
    """Applies vf to each source, concatenating them in order."""
    inputs = [arg for s in sources for arg in ('-i', str(s))]
    chains = ';'.join(f'[{i}:v]{vf}[v{i}]' for i in range(len(sources)))
    joined = ''.join(f'[v{i}]' for i in range(len(sources)))
    graph = f'{chains};{joined}concat=n={len(sources)}:v=1[v]' if len(sources) > 1 else f'{chains[:-4]}[v]'
    out.parent.mkdir(parents=True, exist_ok=True)
    run([*inputs, '-filter_complex', graph, '-map', '[v]', *x264(crf), str(out)])
    poster = out.with_suffix('.png')
    run(['-i', str(out), '-frames:v', '1', str(poster)])
    return {'video': out.relative_to(OUT).as_posix(), 'poster': poster.relative_to(OUT).as_posix(),
            'bytes': out.stat().st_size, 'sha256': sha256(out), 'filter': vf, 'crf': crf}


def session_crf(px):
    # Above 222px CRF 18 is visually identical to 14 (SSIM -0.004) at ~60% of the size.
    return 14 if px <= 222 else 18


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--source', default=r'D:\Edge download', help='directory holding MiniMax_H3_000NN_.mp4')
    source_dir = Path(parser.parse_args().source)
    src = lambda n: source_dir / f'MiniMax_H3_{n:05d}_.mp4'
    used = sorted({n for clips in SESSION_CLIPS.values() for n in clips} | set(DAILY_CLIPS.values()))
    manifest = {
        'version': 1, 'generator': 'scripts/build-antigravity-avatars.py',
        'ffmpeg': subprocess.run(['ffmpeg', '-version'], capture_output=True, text=True).stdout.splitlines()[0],
        'sources': {str(n): {'file': src(n).name, 'sha256': sha256(src(n))} for n in used},
        'crops': {'order': 'width,height,x,y', 'session': SESSION_CROP, 'daily': DAILY_CROP, 'squad': SQUAD_CROP},
        'encoding': {'preset': 'slow', 'tune': 'animation', 'deblock': '-1:-1', 'audio': False, 'faststart': True,
                     'timing': 'source PTS passthrough', 'sharpen': '3x3 luma 0.30; chroma 0; no color adjustment'},
        'originals': {}, 'session': {}, 'daily': {}, 'squad': {},
    }

    for clip, numbers in SESSION_CLIPS.items():
        original = OUT / f'{clip}.mp4'
        if len(numbers) == 1:
            run(['-i', str(src(numbers[0])), '-map', '0:v:0', '-c:v', 'copy', '-an', '-movflags', '+faststart', str(original)])
        else:
            encode([src(n) for n in numbers], 'null', original, 19)
            original.with_suffix('.png').unlink()
        poster = OUT / f'{clip}-poster.jpg'
        run(['-i', str(original), '-frames:v', '1', '-vf', 'scale=480:480:flags=lanczos', '-q:v', '3', str(poster)])
        manifest['originals'][clip] = {'sources': numbers, 'video': original.name, 'poster': poster.name,
                                       'bytes': original.stat().st_size, 'sha256': sha256(original)}
        manifest['session'][clip] = [
            {'pixels': px, **encode([src(n) for n in numbers], scaled(SESSION_CROP, px), OUT / 'session' / f'{clip}-{px}.mp4', session_crf(px))}
            for px in SESSION_WIDTHS]

    for clip, number in DAILY_CLIPS.items():
        crop_px = DAILY_CROP[0]
        manifest['daily'][clip] = [
            {'pixels': px, **encode([src(number)], scaled(DAILY_CROP, px), OUT / 'small' / f'{clip}-{px}.mp4', 17 if px < crop_px else session_crf(px))}
            for px in (*SMALL_WIDTHS, crop_px)]
        manifest['squad'][clip] = [
            {'pixels': px, **encode([src(number)], scaled(SQUAD_CROP, px), OUT / 'squad-card' / f'{clip}-{px}.mp4', 16)}
            for px in SQUAD_WIDTHS]

    (OUT / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    total = sum(p.stat().st_size for p in OUT.rglob('*') if p.is_file())
    print(f'wrote {sum(1 for p in OUT.rglob("*.mp4"))} videos, {total} bytes to {OUT}')


if __name__ == '__main__':
    main()
