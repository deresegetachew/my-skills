# A story to listen to

`index.html` and `player.js` play it. The words, voices, pictures and sounds are separate files.

| File | What it holds | Change it when |
|---|---|---|
| `story.txt` | every line, choice, scene and tag (Ink) | the words or the order change |
| `story.config.json` | title, speakers, colours, labels, books, drawings, tables, recaps, links | almost anything about this story |
| `art-style.json`, `art-scenes.txt`, `art-refs/` | picture style, characters, one scene per picture | new pictures (`images.py`) |
| `art/`, `s/` | pictures, sounds (`sounds.py`) | |
| `record.py` | records and checks the voices into `a/`, listed in `voices.js` | lines without a clip |
| `index.html`, `player.js` | the look and how the story plays | a new kind of screen |
| `code/`, `build-code.mjs` | the TypeScript project, packed into `code.js` | the code changes |
| `pack.py` | builds `dist/`, the folder that gets published | before publishing |

## Run it

```bash
npm install          # only for the check
npm run check        # compiles the story and checks what the config names
npm start            # builds dist/ and serves http://localhost:8000  (PORT=8123 npm start for another port)
```

It plays with no keys, pictures or voices: lines appear on screen and wait as long as reading takes.

CI (`.github/workflows/check.yml`) runs the same checks, runs the code without a key and keeps the built site as a
download. It needs no secrets. Voices are recorded on your own machine (`record.py`), never in CI. A book marked
`locked` in `story.config.json` stays in the source and is cut from the built site (the code in `code/` is not cut).

The page loads Ink, Howler, GSAP and fonts from public CDNs.
