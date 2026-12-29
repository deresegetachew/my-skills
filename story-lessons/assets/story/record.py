"""Record the voices with Gemini on Google's Vertex AI. Run:  python3 record.py
                                     Only count the lines:  python3 record.py --list

One request per line, several at a time, all from one model, so every character sounds the same from start to end.
Each clip is transcribed to check it says its own words. Lines already recorded are kept.
It costs money, billed to YOUR Google Cloud project:
  export GOOGLE_CLOUD_PROJECT=your-project-id     (with the Vertex AI API on, and: gcloud auth login)
  export GEMINI_API_KEY=...                        (for the check; or put it in ~/.gemini_api_key)
Also needs ffmpeg. Never put the project id or a key in this folder.
A speaker's voice is "gemini": [voice name, tone] in story.config.json; a speaker without one stays silent.
A line can carry its own tone:  SAM: Hello. # tone: tired but warm
"""
import base64, hashlib, io, json, os, pathlib, re, shutil, subprocess, sys, threading, time, urllib.error, urllib.request, wave
from concurrent.futures import ThreadPoolExecutor, as_completed
here = pathlib.Path(__file__).parent
PROJECT = os.environ.get('GOOGLE_CLOUD_PROJECT', '')
LIST_ONLY = '--list' in sys.argv
MODEL = 'gemini-3.8-flash-tts'            # one model for every line: each model reads the same voice differently
CHECKER = 'gemini-3.5-flash-lite'
CONFIG = json.loads((here / 'story.config.json').read_text())
SCRIPTS = [CONFIG.get('script', 'story.txt')]
SPEAKERS = CONFIG['speakers']
GCLOUD = os.environ.get('GCLOUD') or shutil.which('gcloud')
key_file = pathlib.Path.home() / '.gemini_api_key'
key = os.environ.get('GEMINI_API_KEY') or (key_file.read_text().strip() if key_file.exists() else '')
if not LIST_ONLY:
    missing = [what for what, there in (('GOOGLE_CLOUD_PROJECT', PROJECT), ('gcloud', GCLOUD), ('ffmpeg', shutil.which('ffmpeg')), ('GEMINI_API_KEY', key)) if not there]
    if missing: sys.exit('Cannot record, missing: ' + ', '.join(missing) + '. See the top of record.py. The story plays without voices.')
(here / 'a').mkdir(exist_ok=True)

lock, token = threading.Lock(), {'value': '', 'at': 0}
def access_token():
    with lock:
        if time.time() - token['at'] > 1800:
            token['value'] = subprocess.run([GCLOUD, 'auth', 'print-access-token'], capture_output=True, text=True, check=True).stdout.strip()
            token['at'] = time.time()
        return token['value']

def post(url, body, headers):
    """One request. Waits and tries again on rate limits and server errors."""
    for attempt in range(8):
        try: return json.load(urllib.request.urlopen(urllib.request.Request(url, json.dumps(body).encode(), {**headers, 'Content-Type': 'application/json'}), timeout=200))
        except urllib.error.HTTPError as e:
            if e.code != 429 and e.code < 500: print('  HTTP', e.code, e.read().decode()[:200], flush=True); return None
            time.sleep(min(60, 5 * 2 ** attempt))
        except Exception: time.sleep(10)

def speak(said, voice, style):
    """A WAV of the line, or None."""
    part = {'text': said, **({'speechMetadata': {'style': style}} if style else {})}
    reply = post(f'https://aiplatform.googleapis.com/v1/projects/{PROJECT}/locations/global/publishers/google/models/{MODEL}:generateContent',
        {'contents': [{'role': 'user', 'parts': [part]}], 'generationConfig': {'responseModalities': ['AUDIO'], 'speechConfig': {'voiceConfig': {'prebuiltVoiceConfig': {'voiceName': voice}}}}},
        {'Authorization': 'Bearer ' + access_token(), 'x-goog-user-project': PROJECT})
    try: raw = base64.b64decode(reply['candidates'][0]['content']['parts'][0]['inlineData']['data'])
    except Exception: return None
    if raw[:4] == b'RIFF': return raw
    buffer = io.BytesIO()
    with wave.open(buffer, 'wb') as w: w.setnchannels(1); w.setsampwidth(2); w.setframerate(24000); w.writeframes(raw)
    return buffer.getvalue()

def hear(data):
    reply = post(f'https://generativelanguage.googleapis.com/v1beta/models/{CHECKER}:generateContent', {'contents': [{'parts': [
        {'inline_data': {'mime_type': 'audio/mpeg', 'data': base64.b64encode(data).decode()}}, {'text': 'Transcribe this exactly. Reply with the words only.'}]}]}, {'x-goog-api-key': key})
    try: return reply['candidates'][0]['content']['parts'][0]['text'].strip()
    except Exception: return ''

UNITS = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split()
ORDINALS = 'zeroth first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth'.split()
NUMBERS = {w: i for names in (UNITS, ORDINALS) for i, w in enumerate(names)}
NUMBERS.update({w: 10 * i for i, w in enumerate('twenty thirty forty fifty sixty seventy eighty ninety'.split(), 2)})
NUMBERS.update({'twentieth': 20, 'thirtieth': 30, 'hundred': 100})

def words(s):
    """Words for comparing. "Thirty first", "thirty-first" and "31st" all become 31."""
    out = []
    for w in re.sub(r"[^a-z0-9 ]", '', s.lower().replace('-', ' ')).split():
        w = re.sub(r'^(\d+)(st|nd|rd|th)$', r'\1', w)
        n = NUMBERS.get(w, int(w) if w.isdigit() else None)
        if n is None: out.append(w)
        elif n < 10 and out and out[-1].isdigit() and int(out[-1]) >= 20 and int(out[-1]) % 10 == 0: out[-1] = str(int(out[-1]) + n)
        elif n == 100 and out and out[-1].isdigit(): out[-1] = str(int(out[-1]) * 100)
        elif len(out) > 1 and out[-1] == 'and' and out[-2].isdigit() and int(out[-2]) >= 100 and int(out[-2]) % 100 == 0: out.pop(); out[-1] = str(int(out[-1]) + n)
        elif n < 100 and out and out[-1].isdigit() and int(out[-1]) >= 100 and int(out[-1]) % 100 == 0: out[-1] = str(int(out[-1]) + n)
        else: out.append(str(n))
    return ['mum' if w == 'mom' else w for w in out]

def good(heard, said, style):
    """Most of the line's words, hardly any extra, and none of the tone instruction read aloud."""
    a, b, tone = words(heard), words(said), words(style)
    runs = {tuple(tone[i:i + 3]) for i in range(len(tone) - 2)} - {tuple(b[i:i + 3]) for i in range(len(b) - 2)}
    if any(tuple(a[i:i + 3]) in runs for i in range(len(a) - 2)): return False
    common = sum(min(a.count(w), b.count(w)) for w in set(b))
    if len(b) <= 3: return common >= 1 and len(a) <= len(b) + 1
    return common >= .7 * len(b) and len(a) <= len(b) + max(3, len(b) // 8)

def calm_down(clip, said):
    """Some voices rush. Over 190 words a minute, stretch the line towards 175, pitch unchanged."""
    n = len(said.split())
    if n < 5: return
    seconds = float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', str(clip)], capture_output=True, text=True).stdout)
    speed = n / seconds * 60
    if speed <= 190: return
    slow = clip.with_suffix('.slow.mp3')
    subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-i', str(clip), '-af', f'atempo={max(.8, 175 / speed):.3f}', '-ar', '24000', '-b:a', '64k', str(slow)], check=True, stdin=subprocess.DEVNULL)
    slow.replace(clip)

def record(said, voice, style, path):
    """None if the line now has a checked clip, otherwise what went wrong."""
    heard = 'no audio'
    for tone in (style, style, '', ''):     # without a tone there is nothing to read aloud, or to trip the content filter
        audio = speak(said, voice, tone)
        if not audio: continue
        raw, part = path.with_suffix('.raw.wav'), path.with_suffix('.part.mp3')
        raw.write_bytes(audio)
        subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-i', str(raw), '-af', 'areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.12,areverse,loudnorm=I=-18:TP=-2', '-ar', '24000', '-b:a', '64k', str(part)], check=True, stdin=subprocess.DEVNULL)
        raw.unlink(); calm_down(part, said)
        heard = hear(part.read_bytes())
        if good(heard, said, style): part.replace(path); return None
        part.unlink()
    return heard

# ---------- every line of every script ----------
index = {}
jobs = {}
for script in SCRIPTS:
    for raw_line in (here / script).read_text().splitlines():
        m = re.match(r'^\s*(' + '|'.join(k for k in SPEAKERS if k != 'NOTE') + r'|NOTE [^:]+):\s*(.+?)\s*(#.*)?$', raw_line)
        if not m or f'{m[1]}: {m[2]}' in index: continue
        who, text, tags = m[1], m[2], m[3] or ''
        kind = who.split()[0]; said = f'{who[5:]}. {text}' if kind == 'NOTE' else text
        for written, spoken in CONFIG.get('pronounce', {}).items(): said = said.replace(written, spoken)   # how a name sounds
        if 'gemini' not in SPEAKERS.get(kind, {}): continue
        voice, style = SPEAKERS[kind]['gemini']
        tone = re.search(r'#\s*tone:\s*([^#]+)', tags)
        if tone: style = tone[1].strip()
        path = here / 'a' / (hashlib.sha1(f'vertex|{MODEL}|{voice}|{style}|{said}'.encode()).hexdigest()[:12] + '.mp3')
        index[f'{who}: {text}'] = path
        if not path.exists(): jobs[path] = (said, voice, style, path)

print(f'{len(index)} lines, {len(jobs)} to record', flush=True)
if LIST_ONLY: sys.exit()
failed, done = [], 0
with ThreadPoolExecutor(6) as pool:
    running = {pool.submit(record, *job): job for job in jobs.values()}
    for f in as_completed(running):
        done += 1
        if f.result() is not None: failed.append((running[f][0], f.result()))
        if done % 50 == 0: print(f'  {done} of {len(jobs)}, {len(failed)} failed', flush=True)

# a line without a checked clip keeps whatever it had
old = here / 'voices.js'
previous = json.loads(old.read_text().split('=', 1)[1].strip().rstrip(';')) if old.exists() else {}
out, fresh = {}, 0
for line, path in index.items():
    if path.exists(): out[line] = 'a/' + path.name; fresh += 1
    elif line in previous and (here / previous[line]).exists(): out[line] = previous[line]
old.write_text('const VOICES = ' + json.dumps(out, indent=1) + ';\n')
for said, heard in failed: print(f'FAILED: {said[:100]}\n  heard: {heard[:100]}')
print(f'done: {len(index)} lines, {fresh} recorded, {len(out) - fresh} older clips, {len(index) - len(out)} silent')
