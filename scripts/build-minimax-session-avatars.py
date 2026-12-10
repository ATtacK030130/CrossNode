"""Build the DeepSeek / Codex (GPT) state clips with the Claude & Antigravity framing scheme.

Usage: python -I scripts/build-minimax-session-avatars.py deepseek|codex [--source DIR]

Source clips (768x768, MiniMax H3) are the finished state videos named by state:
  日常状态 idle · 工作状态1+2 working (concatenated into one loop) · 吃饭状态 eating (DeepSeek only)
  等待回复状态 waiting-user · 睡觉状态 long-idle · 庆祝状态1/2 milestone-a/b

Framing follows assets/claude/session/manifest.json (620x620+202+0 of a 1024 frame):
  standing clips (idle, milestone-*) use the upper 3/5 square, horizontally centred;
  scene clips (working, eating, waiting-user, long-idle) keep the full composition.
Outputs: originals 444px (CRF 18, jpg poster) for 'full' framing, session 148px (CRF 14) and
half 74px (CRF 15) with webp posters for portrait surfaces. Leading/trailing frames whose background flashes
away from the clip's own background (GPT work clips start/end on a black frame) are trimmed.
"""
import argparse, hashlib, json, re, shutil, statistics, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / 'packages' / 'workbench' / 'src' / 'assets'

CHARACTERS = {
    'deepseek': {'dir': 'deepseek', 'source': r'D:\PythonCode\MiniMax\deepseek', 'daily_poster': 'status-poster.jpg', 'squad': False, 'clips': {
        'idle': ['日常状态'], 'working': ['工作状态1', '工作状态2'], 'eating': ['吃饭状态'],
        'waiting-user': ['等待回复状态'], 'long-idle': ['睡觉状态'],
        'milestone-a': ['庆祝状态1'], 'milestone-b': ['庆祝状态2']}},
    'codex': {'dir': 'codex', 'source': r'D:\PythonCode\MiniMax\gpt', 'daily_poster': 'non-session-idle-poster.jpg', 'squad': True, 'clips': {
        'idle': ['日常状态'], 'working': ['工作状态1', '工作状态2'],
        'waiting-user': ['等待回复状态'], 'long-idle': ['睡觉状态'],
        'milestone-a': ['庆祝状态1'], 'milestone-b': ['庆祝状态2']}},
    'minimax': {'dir': 'minimax', 'source': r'D:\PythonCode\MiniMax\pink_chibi_typing', 'daily_poster': 'non-session-idle-poster.jpg', 'squad': True, 'clips': {
        'idle': ['日常状态'],
        'working-a': ['工作状态1_一直敲键盘'], 'working-b': ['工作状态2_敲键盘带小动作'],
        'waiting-user-a': ['等待回复状态1_挥手打招呼'], 'waiting-user-b': ['等待回复状态2_歪头期待'],
        'long-idle': ['睡觉状态'],
        'milestone-a': ['庆祝状态1_欢呼小跳胜利手势'], 'milestone-b': ['庆祝状态2_开心鼓掌摇摆庆功']}},
    'grok': {'dir': 'grok', 'source': r'D:\PythonCode\MiniMax\grok_chibi', 'daily_poster': 'non-session-idle-poster.jpg', 'squad': True, 'clips': {
        'idle': ['日常状态'],
        'working': ['工作状态1_一直敲键盘', '工作状态2_敲键盘带小动作'],
        'waiting-user-a': ['等待回复状态1_挥手打招呼'], 'waiting-user-b': ['等待回复状态2_歪头期待'],
        'long-idle': ['睡觉状态'],
        'milestone-a': ['庆祝状态1_欢呼小跳胜利手势'], 'milestone-b': ['庆祝状态2_开心摇摆庆功']}},
}
UPPER_CLIPS = {'idle', 'milestone-a', 'milestone-b'}
ORIGINAL_PX, SESSION_PX, HALF_PX = 444, 148, 74
# Daily (non-session) avatars reuse the idle clip like Claude: full = idle.mp4, compact 80/192 at CRF 14,
# squad card 256/512 at CRF 18 (as Antigravity), all with the same upper 3/5 crop.
SMALL_TIERS = ((80, 0.25, 14), (192, 0.30, 14))
SQUAD_TIERS = ((256, 0.30, 18), (512, 0.30, 18))
SCALE_FLAGS = 'lanczos+accurate_rnd+full_chroma_int'


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run(args):
    subprocess.run(['ffmpeg', '-v', 'error', '-y', *args], check=True)


def probe(path: Path):
    out = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height',
                          '-of', 'json', str(path)], capture_output=True, check=True).stdout
    stream = json.loads(out)['streams'][0]
    return stream['width'], stream['height']


def background_trim(path: Path):
    """Frame range [start, end) whose top-left background matches the clip's median background."""
    result = subprocess.run(['ffmpeg', '-v', 'error', '-i', str(path), '-vf',
                             'crop=24:24:4:4,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-',
                             '-f', 'null', '-'], capture_output=True, text=True, check=True)
    luma = [float(v) for v in re.findall(r'YAVG=([0-9.]+)', result.stdout)]
    median = statistics.median(luma)
    start, end = 0, len(luma)
    while start < end and abs(luma[start] - median) > 60: start += 1
    while end > start and abs(luma[end - 1] - median) > 60: end -= 1
    return start, end, len(luma)


def upper_crop(width, height):
    side = int(round(min(width, height) * 620 / 1024)) // 2 * 2
    return (side, side, (width - side) // 2 // 2 * 2, 0)


def chain(crop, px, sharpen):
    head = f'crop={crop[0]}:{crop[1]}:{crop[2]}:{crop[3]},' if crop else ''
    return f'{head}scale={px}:{px}:flags={SCALE_FLAGS},unsharp=3:3:{sharpen:.2f}:3:3:0'


def x264(crf):
    return ['-an', '-c:v', 'libx264', '-preset', 'slow', '-tune', 'animation', '-crf', str(crf),
            '-x264-params', 'deblock=-1,-1', '-pix_fmt', 'yuv420p', '-fps_mode', 'passthrough', '-movflags', '+faststart']


def encode(sources, vf, out: Path, crf):
    """sources: [(path, start_frame, end_frame)]; trims, filters and concatenates them in order."""
    inputs = [arg for path, _, _ in sources for arg in ('-i', str(path))]
    chains = ';'.join(f'[{i}:v]trim=start_frame={a}:end_frame={b},setpts=PTS-STARTPTS,{vf}[v{i}]'
                      for i, (_, a, b) in enumerate(sources))
    joined = ''.join(f'[v{i}]' for i in range(len(sources)))
    graph = f'{chains};{joined}concat=n={len(sources)}:v=1[v]' if len(sources) > 1 else chains[:-4] + '[v]'
    out.parent.mkdir(parents=True, exist_ok=True)
    run([*inputs, '-filter_complex', graph, '-map', '[v]', *x264(crf), str(out)])
    return out


def poster(video: Path, out: Path, *args):
    run(['-i', str(video), '-frames:v', '1', *args, str(out)])
    return out


def entry(video: Path, poster_path: Path, px, crop, vf, crf):
    return {'video': video.name, 'poster': poster_path.name, 'px': px, 'bytes': video.stat().st_size,
            'poster_bytes': poster_path.stat().st_size, 'sha256': sha256(video),
            'crop': list(crop) if crop else None, 'filter': vf, 'crf': crf}


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    parser = argparse.ArgumentParser()
    parser.add_argument('character', choices=sorted(CHARACTERS))
    parser.add_argument('--source', help='directory holding the named state clips')
    parser.add_argument('--daily-only', action='store_true', help='only rebuild the daily (non-session) avatars')
    args = parser.parse_args()
    spec = CHARACTERS[args.character]
    source_dir = Path(args.source or spec['source'])
    out_dir = ASSETS / spec['dir']
    session_dir = out_dir / 'session'

    sources = {}
    for names in spec['clips'].values():
        for name in names:
            path = source_dir / f'{name}.mp4'
            start, end, total = background_trim(path)
            sources[name] = {'path': path, 'size': probe(path), 'trim': (start, end), 'frames': total}
            if (start, end) != (0, total):
                print(f'{name}: trimmed frames [{start}, {end}) of {total}')

    manifest = {
        'version': 3, 'character': args.character, 'generator': 'scripts/build-minimax-session-avatars.py',
        'ffmpeg': subprocess.run(['ffmpeg', '-version'], capture_output=True, text=True).stdout.splitlines()[0],
        'target_session_pixels': SESSION_PX, 'upper_crop': None,
        'sources': {name: {'file': info['path'].name, 'sha256': sha256(info['path']), 'width': info['size'][0],
                           'height': info['size'][1], 'frames': info['frames'], 'trim': list(info['trim'])}
                    for name, info in sources.items()},
        'session': {}, 'half': {}, 'originals': {},
    }
    for clip, names in spec['clips'].items():
        if args.daily_only: break
        parts = [(sources[n]['path'], *sources[n]['trim']) for n in names]
        width, height = sources[names[0]]['size']
        crop = upper_crop(width, height) if clip in UPPER_CLIPS else None
        if crop: manifest['upper_crop'] = list(crop)

        vf = chain(crop, ORIGINAL_PX, 0.30)
        video = encode(parts, vf, out_dir / f'{clip}.mp4', 18)
        still = poster(video, out_dir / f'{clip}-poster.jpg', '-q:v', '3')
        manifest['originals'][clip] = entry(video, still, ORIGINAL_PX, crop, vf, 18)

        # CRF matches the Claude/Antigravity session tiers (x264 SEI): 148px CRF 14, 74px CRF 15.
        for key, px, sharpen, crf in (('session', SESSION_PX, 0.30, 14), ('half', HALF_PX, 0.25, 15)):
            vf = chain(crop, px, sharpen)
            video = encode(parts, vf, session_dir / f'{clip}-{px}.mp4', crf)
            still = poster(video, session_dir / f'{clip}-{px}.webp', '-c:v', 'libwebp', '-lossless', '0', '-q:v', '90')
            manifest['session' if key == 'session' else 'half'][clip] = entry(video, still, px, crop, vf, crf)
        print(f'{clip}: done')

    if not args.daily_only:
        (session_dir / 'manifest.json').write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
        print(f'wrote {len(spec["clips"])} clips to {out_dir}')
    build_daily(spec, sources, out_dir)


def build_daily(spec, sources, out_dir: Path):
    name = spec['clips']['idle'][0]
    info = sources[name]
    parts = [(info['path'], *info['trim'])]
    crop = upper_crop(*info['size'])
    shutil.copyfile(out_dir / 'idle.mp4', out_dir / 'non-session-idle.mp4')
    shutil.copyfile(out_dir / 'idle-poster.jpg', out_dir / spec['daily_poster'])
    groups = [('small', 'small', SMALL_TIERS)] + ([('squad', 'squad-card', SQUAD_TIERS)] if spec['squad'] else [])
    for key, folder, tiers in groups:
        manifest = {'version': 2, 'generator': 'scripts/build-minimax-session-avatars.py', 'source': name,
                    'full': 'non-session-idle.mp4', 'crop': list(crop), key: {}}
        for px, sharpen, crf in tiers:
            vf = chain(crop, px, sharpen)
            video = encode(parts, vf, out_dir / folder / f'portrait-{px}.mp4', crf)
            still = poster(video, out_dir / folder / f'portrait-{px}.webp', '-c:v', 'libwebp', '-lossless', '0', '-q:v', '90')
            manifest[key][f'portrait-{px}'] = entry(video, still, px, crop, vf, crf)
        (out_dir / folder / 'manifest.json').write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
    print(f'daily avatars written ({", ".join(g[1] for g in groups)})')


if __name__ == '__main__':
    main()
