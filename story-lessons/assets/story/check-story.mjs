// The checks to run before publishing. Run:  npm run check
// Fails if the script does not compile, the config names something that is not there,
// or (once you have recorded voices) a spoken line has none.
import { readFileSync, existsSync } from "node:fs";
import { Compiler } from "inkjs/full";

const here = (f) => new URL(f, import.meta.url);
const read = (f) => readFileSync(here(f), "utf8");
const config = JSON.parse(read("story.config.json"));
const script = read(config.script ?? "story.txt");
const voices = JSON.parse(read("voices.js").split("=").slice(1).join("=").trim().replace(/;$/, ""));
const speakers = Object.keys(config.speakers);
const errors = [];

try { new Compiler(script, { errorHandler: (m, type) => { if (type !== 0) errors.push(m); } }).Compile(); }
catch (e) { if (!errors.length) errors.push(e.message); }

const knots = new Set([...script.matchAll(/^===\s*(\w+)\s*===/gm)].map((m) => m[1]));
const knot = (name, where) => name && !knots.has(name) && errors.push(`story.config.json ${where}: no "=== ${name} ===" in the script`);
if (!config.bookCards?.length) errors.push("story.config.json bookCards: at least one book is needed");
for (const b of config.bookCards ?? []) { if (!b.locked) { knot(b.start, "bookCards.start"); knot(b.first, "bookCards.first"); } }
for (const name of Object.keys(config.builds ?? {})) knot(name, "builds");
for (const [, items] of config.agentMap ?? []) for (const [name] of items) knot(name, "agentMap");
for (const b of config.map ?? []) knot(b.after, "map.after");
for (const name of Object.keys(config.code ?? {})) knot(name, "code");
if (existsSync(here("code/src"))) for (const [name, file] of Object.entries(config.code ?? {}))
  if (!existsSync(here(`code/src/${file}.ts`))) errors.push(`story.config.json code.${name}: no code/src/${file}.ts`);

// "# sketch: name 2" and friends must name something in the config
const tags = { sketch: "sketches", board: "boards", flow: "flows", table: "tables", recap: "recaps", pin: "pins", agent: "agents" };
for (const [, tag, name] of script.matchAll(/#\s*(sketch|board|flow|table|recap|pin|agent):\s*(\w+)/g))
  if (!config[tags[tag]]?.[name] && !(tag === "agent" && name === "code")) errors.push(`"# ${tag}: ${name}": not in story.config.json ${tags[tag]}`);
for (const [, id] of script.matchAll(/#\s*test:\s*(\w+)/g)) if (!config.tests?.runs?.[id]) errors.push(`"# test: ${id}": not in story.config.json tests.runs`);

// pictures and sounds the config names must exist
const pictures = [...Object.keys(config.artMood ?? {}).filter((id) => id !== "cover").map((id) => `art/${id}.jpg`),
  ...Object.values(config.speakers).filter((s) => s.face).map((s) => `art/who/${s.face}.jpg`),
  ...(config.covers ?? []).flatMap((c) => [c.wide, c.tall]), config.peek?.picture, config.ready?.picture, config.remote?.picture,
  ...(config.slides ?? []).map(([src]) => src),
  ...(config.sounds ?? []).map((n) => `s/${n}.${config.soundType ?? "mp3"}`)].filter(Boolean);
for (const f of pictures) if (!existsSync(here(f))) errors.push(`story.config.json names ${f}, which is not there`);

const spoken = [...script.matchAll(/^\s*([A-Z]+|NOTE [^:\n]+):[ \t]*(.+?)[ \t]*(?:#.*)?$/gm)]
  .filter(([, who]) => speakers.includes(who.split(" ")[0]))
  .map(([, who, text]) => `${who}: ${text}`);
const silent = spoken.filter((line) => !voices[line] || !existsSync(here(voices[line])));
if (Object.keys(voices).length && silent.length) errors.push(`no voice for ${silent.length} lines (python3 record.py):\n  ${silent.slice(0, 10).join("\n  ")}`);

if (errors.length) { console.error(errors.join("\n")); process.exit(1); }
console.log(`story compiles, ${spoken.length} spoken lines, ${Object.keys(voices).length ? "all with a voice" : "no voices recorded (read on screen)"}`);
