"""Make the effects and the quiet music in s/, from nothing but arithmetic. Run:  python3 sounds.py
List the ones the story uses in story.config.json ("sounds", "music"); play one with  # sfx: name."""
import math, pathlib, random, struct, wave
here = pathlib.Path(__file__).parent; (here / 's').mkdir(exist_ok=True)
R = 22050; random.seed(3); TAU = 2 * math.pi

def save(name, x):
    with wave.open(str(here / 's' / f'{name}.wav'), 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(R)
        w.writeframes(b''.join(struct.pack('<h', int(max(-1, min(1, v)) * 32767)) for v in x))
def buf(sec): return [0.0] * int(sec * R)
def add(x, at, y):
    i = int(at * R)
    for k, v in enumerate(y):
        if i + k < len(x): x[i + k] += v
def tone(f, dur, amp, decay=0, attack=.005):
    return [amp * math.sin(TAU * f * t / R) * min(1, t / R / attack) * math.exp(-decay * t / R) * min(1, (dur - t / R) / .02) for t in range(int(dur * R))]
def noise(dur, amp, lp=.3, env=lambda p: 1):
    y = 0; out = []; n = int(dur * R)
    for i in range(n):
        y += lp * (random.uniform(-1, 1) - y); out.append(amp * y * env(i / n))
    return out

# breathing music: four soft chords, each swelling and falling once
m = buf(24)
for c, chord in enumerate([(130.8, 196, 329.6, 392), (110, 164.8, 261.6, 329.6), (87.3, 174.6, 261.6, 349.2), (98, 196, 293.7, 392)]):
    n = 6 * R
    for k, f in enumerate(chord):
        for i in range(n):
            e = math.sin(math.pi * i / n) ** 2; t = i / R
            m[c * n + i] += e * (.030 - .004 * k) * (math.sin(TAU * f * t) + .5 * math.sin(TAU * f * 1.003 * t) + .12 * math.sin(TAU * f * 2 * t))
save('music', m)
# an old telephone bell, two rings
p = buf(2.6)
for start in (0, 1.3):
    for i in range(int(.8 / .05)):
        add(p, start + i * .05, [a + b for a, b in zip(tone(1350, .05, .11, 30), tone(1720, .05, .08, 30))])
save('phone', p)
d = buf(1.4)
for at, f in ((0, 660), (.45, 523)): add(d, at, [a + b for a, b in zip(tone(f, .9, .16, 3.5), tone(f * 2.01, .9, .05, 5))])
save('door', d)
k = buf(2.2); t = .05
while t < 1.9:
    add(k, t, noise(.03, .5, .6, lambda q: math.exp(-7 * q))); t += random.uniform(.07, .17)
add(k, 2.0, noise(.06, .7, .3, lambda q: math.exp(-6 * q)))
save('keys', k)
s = buf(5); t = 0
while t < 4.8:
    dur = random.uniform(.07, .2); add(s, t, noise(dur, .09, .75, lambda q: math.sin(math.pi * q))); t += dur + random.uniform(.01, .09)
save('pencil', s)
save('blip', [a + b for a, b in zip(tone(740, .3, .12, 9), [0] * int(.09 * R) + tone(1110, .21, .12, 9))])
print('s/: music, phone, door, keys, pencil, blip')
