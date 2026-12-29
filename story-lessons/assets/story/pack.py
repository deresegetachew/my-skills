"""Build dist/, the folder that gets published. Run:  python3 pack.py

The voices go into a few script files instead of hundreds of separate ones, a locked book is cut out,
and the code (if there is any) is packed into code.js. Needs no keys. ffprobe is used only once there are voices."""
import base64, json, pathlib, re, shutil, subprocess
here = pathlib.Path(__file__).parent
config = json.loads((here / 'story.config.json').read_text())
dist = here / 'dist'; shutil.rmtree(dist, ignore_errors=True); dist.mkdir()

if (here / 'code' / 'src').is_dir() and config.get('code'): subprocess.run(['node', str(here / 'build-code.mjs')], check=True)
else: (here / 'code.js').write_text('const CODE = { files: [], parts: {} };\n')

index = json.loads((here / 'voices.js').read_text().split('=', 1)[1].strip().rstrip(';'))
script = config.get('script', 'story.txt')
full = (here / script).read_text()

def knot_at(text, knot): return re.search(rf'^=== *{knot} *===', text, re.M)

# a locked book is cut from what gets published: its chapters, voices and pictures stay here
def cut(text):
    books = [b for b in config['bookCards'] if b.get('locked') and b.get('start')]
    if not books or not knot_at(text, books[0]['start']): return text
    start = books[0]['start']; a = knot_at(text, start).start()
    about = knot_at(text, 'about')
    return text[:a] + f'=== {start} ===\n-> END\n\n' + (text[about.start():] if about and about.start() > a else '')
story = cut(full)

spoken = {f'{m[1]}: {m[2]}' for m in re.finditer(r'^\s*([A-Z]+|NOTE [^:\n]+):[ \t]*(.+?)[ \t]*(?:#.*)?$', story, re.M)}
pictures = lambda text: set(re.findall(r'# art: (\w+)', text))
unused = pictures(full) - pictures(story)
left_out = sum(line not in spoken for line in index)
index = {line: path for line, path in index.items() if line in spoken}
packs, size = [{}], 0
for line, path in index.items():
    kind = 'wav' if path.endswith('.wav') else 'mpeg'
    uri = f'data:audio/{kind};base64,' + base64.b64encode((here / path).read_bytes()).decode()
    if size + len(uri) > 12_000_000: packs.append({}); size = 0
    packs[-1][line] = uri; size += len(uri)
(dist / 'voices.js').write_text('const VOICES = {};\n')
tags = '<script defer src="voices.js"></script>'
for n, p in enumerate(packs, 1):
    if not p: continue
    (dist / f'voices{n}.js').write_text('Object.assign(VOICES, ' + json.dumps(p) + ');\n'); tags += f'\n<script defer src="voices{n}.js"></script>'
(dist / 'index.html').write_text((here / 'index.html').read_text().replace('<script defer src="voices.js"></script>', tags))

def minutes():
    """How long each book takes to hear: clip lengths where we have them, reading time where we do not."""
    total = [0.0] * len(config['bookCards'])
    starts = {b['start']: i for i, b in enumerate(config['bookCards']) if b.get('start')}
    book = 0
    for line in story.splitlines():
        knot = re.match(r'^=== *(\w+) *===', line)
        if knot:
            if knot[1] == 'about': break
            book = starts.get(knot[1], book)
        m = re.match(r'^\s*([A-Z]+|NOTE [^:]+):\s*(.+?)\s*(#.*)?$', line)
        if not m: total[book] += 2 if line.startswith('# part') else 0; continue
        clip = index.get(f'{m[1]}: {m[2]}')
        if m[1] in ('SET', 'PROMPT'): total[book] += 1 + len(m[2]) * .035
        elif clip and shutil.which('ffprobe'):
            total[book] += float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', str(here / clip)], capture_output=True, text=True).stdout or 0) + (2 if m[1].startswith('NOTE') else .4)
        else: total[book] += len(m[2].split()) / 2.6 + .4
        if '# think' in (m[3] or ''): total[book] += 8
    # to the nearest minute when short, else to the nearest five
    return [max(1, round(v / 60)) if v < 600 else int(round(v / 300) * 5) for v in total]

config['times'] = minutes()
shutil.copy(here / 'player.js', dist / 'player.js'); shutil.copy(here / 'code.js', dist / 'code.js')
(dist / script).write_text(story)
(dist / 'story.config.json').write_text(json.dumps(config, ensure_ascii=False))
for folder in ('art', 's'):
    if (here / folder).is_dir(): shutil.copytree(here / folder, dist / folder, ignore=shutil.ignore_patterns('.*', '*.bak'))
for name in unused: (dist / 'art' / f'{name}.jpg').unlink(missing_ok=True)
print(f'dist/ built: {len(index)} voice clips, about {config["times"]} minutes per book'
      + (f', {left_out} clips left out (locked or unused)' if left_out else ''))
