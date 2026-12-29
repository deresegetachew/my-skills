# Story lessons: script, config, voices and pictures

## Script (`story.txt`, written in Ink)

| Line | What it does |
|---|---|
| `NAME: words` | a spoken line; `NAME` is a key of `speakers` |
| `NOTE Heading: words` | written in the notebook by a pencil, and kept in NOTES |
| `TYPE: words` | typed into the chat; the reader presses Send |
| `PROMPT: words` | an instruction, shown behind the scenes |
| `SET: LABEL: words` | something that happens behind the scenes, as a plain sentence. `GIVEN`, `DOES`, `FINDS`, `STOPS`, `NO GOOD`, `PASSES`, and the keys of `arrivals` |
| `HELPER: words` | the machine's reply. The key `HELPER` is fixed; its label is yours |
| `* [button words] -> stitch` | a choice. `= stitch` inside the same knot; end a wrong one with `-> pick` |
| `=== name ===` then `# part: II / PART TWO / THE TITLE` | a chapter and its tick on the dial |
| `-> END` | the end of what plays |

`PROMPT`, `SET` and `HELPER` use the chat screen only after `# screen` (until `# screen: off`).

| Tag | What it does |
|---|---|
| `# place: WORDS` | the small heading over the line |
| `# mood: night` | page colour: `arrive build city night coast dawn` (add more in `index.html`) |
| `# art: kitchen` | picture `art/kitchen.jpg`, if `artMood` lists `kitchen` |
| `# sfx: phone` | a sound from `sounds` before the line; `# sfx: rain overlap` plays under it |
| `# tone: tired` | how this line is read |
| `# quiet` | no music |
| `# think` | stops until the reader taps: their turn |
| `# via: text` / `# via: video` | a phone thread or a video call with `remote` |
| `# card: BOOK TWO / THE TITLE` | a title card |
| `# quote` | the second sentence on its own line, in quotation marks |
| `# draft` | a reply that was not sent |
| `# sketch: name 3` | hand-drawn sketch, up to step 3 |
| `# board: name 2` | diagram and code growing together, up to step 2 |
| `# flow: name` | animated diagram |
| `# table: name mark` | a table, with one column marked and its total |
| `# agent: id`, `# pass:`, `# got:`, `# wrote:` | on a `SET` line: which model is working (its own window), what it received and wrote |
| `# pin: name 2` | a sticky note with the first two items |
| `# test: id` | one test case and its verdict |
| `# recap: id` | the recap card after this line |

Sketches, boards and notes stay on screen while consecutive lines name them.

## Config (`story.config.json`)

Every block except `title`, `narrator`, `speakers` and `bookCards` can be left out.

- **Page**: `title` (also keys what the browser remembers), `pageTitle`, `subtitle`, `coverLine`, `coverAlt`, `ending` `[place, words]`, `script` (default `story.txt`), `festive` (true: snow from 11 December to 4 January).
- **People**: `narrator` (a speaker key: italic, and "me" in texts and calls), `speakers.<KEY>` = `label`, `role`, `color` (name label), `face` (`art/who/<face>.jpg`), `gemini` `[voice, tone]`. `NOTE` and `TYPE` are voices too. `aboutAs.<KEY>` = `{label, role}` renames a character on the author's chapter.
- **Chat**: `laptopTitle`, `chat` `{them, bot, draft}` (small labels on bubbles), `arrivals.<LABEL>` = `{title, icon or face, color, sfx}`, `agents.<id>` = `{name, job, color, checks}` (`checks: true` for one that judges), `tables.<name>` = `{title, columns, rows, more, marks: {mark: columnIndex}, totals: {mark: words}}`.
- **Far away**: `remote` = `{title, picture}`.
- **Books**: `bookCards` = `[{n, start, first, title, tag, builds, locked}]`; `start` is the knot that opens the book (`null` for the first), `first` its first chapter. `locked` cuts it, and everything after it except `about`, from `dist/`. `books.<knot>` puts a gap on the dial. `builds.<knot>` is the dial's tooltip.
- **Recaps**: `recaps.<id>` = `{title, can, never, next, code, canTitle, neverTitle}`.
- **Notes**: `notesTitle`, `mapHub`, `map` = `[{after: knot, title, color, leaves}]`.
- **Progress map**: `agentMapTitle`, `agentMap` = `[[group, [[knot, label]]]]`.
- **Drawings**:
  - `sketches.<name>` = `{title, w, h, items}`; an item is `[step, kind, ...]`: `box x y w h "a|b"`, `arrow x1 y1 x2 y2`, `tick x y`, `cross x y`, `ring x y rx ry`, `bar x base height label`, `text x y words ["title"|"note"]`.
  - `flows.<name>` = `{nodes: [[id, column 0-2, row, "label|second"]], edges: ["a>b:label"]}`.
  - `boards.<name>` = `{title, file, real, width, nodes: [[step, id, col, row, label, untilStep]], edges: [[step, "a>b", untilStep]], notes: [[step, col, row, words, untilStep]], code: [[step, line]], grid: {columns, rows: [[step, ...cells]]}}`.
- **Tests**: `pins.<name>` = `{title, items: [[key, title, hint]], foot}`; `tests` = `{pin, cases, runs.<id>: {case, asked, saw, did, said, verdict, why, by, dots, dim, note, tone}}` (`dim` marks that pin item as failed; `note` without `case` shows only the dots).
- **Pictures**: `artMood.<id>` = mood (the id `cover` sets the first screen's colour), `covers` = `[{id, wide, tall, peek, spots: [[x, y, radius, sound, words]]}]`, `peek` = `{picture, line, label}`, `ready` = `{title, text, picture, testSound}`.
- **Sound**: `sounds` (names in `s/`), `music`, `soundType` (`wav` from `sounds.py`, or `mp3`).
- **Author**: the `about` knot in the script, plus `about` = `{label, hover, face, thanks}`, `slides` = `[[picture path, caption]]`, `links.<id>` = `{label, url}` (`github` gets an icon; an empty `url` says "Coming soon").
- **Code**: `code.<knot>` = file under `code/src` without `.ts`, `codeReadme`, `peekCode` (knot for the cover's code button), `codeHint`, `runInBrowser: false` to drop the BrowserCode button. That button's link carries the whole of `code/src` in its address.
- **Voices**: `pronounce` = `{"written": "said"}`.

`npm run check` catches knots, drawings, tables, pictures and sounds that are named but missing.

## Look

The colours per mood are at the top of `index.html`. `data-buttons`, `data-look` and `data-scenes` are set near the
top of `player.js` (`clay` is the finished look; `block` buttons and `paper` or `print` looks exist).

## Voices

`python3 record.py --list` counts the lines; `python3 record.py` records them (see its header for the environment
variables). Only changed lines are recorded again.

- One model for every line: each model reads the same voice differently, and listeners hear a different person. Do
  not mix in system voices.
- Daily limits can be low. Finish the words before recording, and do not spend test requests on the model you are
  about to record with.
- Once any line is recorded, the check fails until all are. Commit `a/` and `voices.js`.
- Voices are made on the user's machine, never in CI.

## Pictures

1. Ask the style, show a few samples of one same scene, and let the user pick.
2. `art-style.json`: the material, a few colour moods, one description per character. `art-scenes.txt`:
   `name  who,who  @mood  what happens` (`who` is `-` for nobody; a name starting `wide` is drawn 16:9).
3. `python3 images.py` draws a reference per character first, then each scene from those, so people stay the same.
4. List each picture in `artMood` and tag its line `# art: name`. Faces are square crops in `art/who/`.

Flat shapes and close framing read best on a phone. Say which pictures are missing when a quota runs out.

## Publishing

`npm run build` makes `dist/`, a plain static site. CI keeps it as a download on every push and needs no secrets.
The page loads its libraries and fonts from public CDNs.
