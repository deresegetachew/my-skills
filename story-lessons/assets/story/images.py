"""Make any missing picture with the Gemini API (costs money, billed to your key). Run:  python3 images.py [copy-folder]

Key: export GEMINI_API_KEY=... (or ~/.gemini_api_key). Never put it in this folder.
art-style.json   the look, the colour moods, and one description per character
art-scenes.txt   "name  who,who  @mood  what happens", one picture per line
art-refs/        style.jpg (optional, the material) and one reference per character, so people stay the same
Then: add each new picture to "artMood" in story.config.json and tag its line  # art: name
      a face for the name label is a square crop saved as art/who/<face>.jpg
Existing pictures are left alone."""
import base64, json, os, pathlib, shutil, subprocess, sys, time, urllib.request, urllib.error, concurrent.futures as cf
here = pathlib.Path(__file__).parent
MODELS = ['gemini-3.1-flash-image', 'gemini-3.1-flash-lite-image']
key_file = pathlib.Path.home() / '.gemini_api_key'
key = os.environ.get('GEMINI_API_KEY') or (key_file.read_text().strip() if key_file.exists() else '')
if not key: sys.exit('Set GEMINI_API_KEY first. The story plays without pictures.')
S = json.loads((here / 'art-style.json').read_text())
copy = pathlib.Path(sys.argv[1]).expanduser() if len(sys.argv) > 1 else None
if copy: copy.mkdir(parents=True, exist_ok=True)

def part(p): return {'inline_data': {'mime_type': 'image/jpeg', 'data': base64.b64encode(p.read_bytes()).decode()}}

def make(out, parts, ratio='3:4'):
    if out.exists(): return 0
    body = {'contents': [{'parts': parts}], 'generationConfig': {'responseModalities': ['IMAGE'], 'imageConfig': {'aspectRatio': ratio}}}
    for model in MODELS + MODELS:
        req = urllib.request.Request(f'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent', json.dumps(body).encode(), {'x-goog-api-key': key, 'Content-Type': 'application/json'})
        try:
            reply = json.load(urllib.request.urlopen(req, timeout=180))
            data = next(p['inlineData']['data'] for c in reply['candidates'] for p in c['content']['parts'] if 'inlineData' in p)
            raw = out.with_suffix('.raw'); raw.write_bytes(base64.b64decode(data))
            if shutil.which('sips'): subprocess.run(['sips', '-s', 'format', 'jpeg', '-s', 'formatOptions', '72', '-Z', '1400', str(raw), '--out', str(out)], check=True, capture_output=True)
            else: subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', str(raw), '-vf', "scale='min(1400,iw)':-2", '-q:v', '4', str(out)], check=True)
            raw.unlink()
            if copy: (copy / out.name).write_bytes(out.read_bytes())
            print('made', out.name, model, flush=True); return 1
        except urllib.error.HTTPError as e:
            print(out.name, model, e.code, e.read().decode()[:160].replace(key, '[key]'), flush=True); time.sleep(20)
        except Exception as e:
            print(out.name, model, type(e).__name__, flush=True); time.sleep(8)
    return 0

STYLE = here / 'art-refs' / 'style.jpg'
def cast(item):
    name, desc = item
    look = [part(STYLE)] if STYLE.exists() else []
    return make(here / 'art-refs' / f'{name}.jpg', look + [{'text':
        f"{S['material']}\n{'Use the picture only for how the figures are made. ' if look else ''}Make a character reference: one figure, waist up, facing the viewer, plain light grey background, no text. CHARACTER: {desc}"}])

def scene(line):
    name, who, mood, what = line.split(None, 3)
    who = [w for w in who.split(',') if w != '-']
    parts, about = ([part(STYLE)] if STYLE.exists() else []), []
    for w in who:
        parts.append(part(here / 'art-refs' / f'{w}.jpg'))
        about.append(f"Picture {len(parts)} is {w.upper()}: {S['cast'][w]}")
    text = f"""{S['material']}
{'Picture 1 shows only the material and finish. ' if STYLE.exists() else ''}{' '.join(about)}
Draw a NEW scene. Show exactly these named people, each one once, no one else unless the scene says so: {', '.join(w.upper() for w in who) or 'no people'}.
Background and light: {S['moods'][mood[1:]]}. The background is a soft, smooth gradient reaching every edge, with faint leaf or window shadows. Subject in the lower two thirds, calm space above. No frame, no text, no letters.
SCENE: {what}"""
    return make(here / 'art' / f'{name}.jpg', parts + [{'text': text}], '16:9' if name.startswith('wide') else '3:4')

(here / 'art').mkdir(exist_ok=True); (here / 'art-refs').mkdir(exist_ok=True)
with cf.ThreadPoolExecutor(4) as ex:
    made = sum(ex.map(cast, S['cast'].items()))
    made += sum(ex.map(scene, [l for l in (here / 'art-scenes.txt').read_text().splitlines() if l.strip()]))
print(made, 'new pictures')
