// Packs the whole TypeScript project into code.js. Every part opens the same project at its own file.
// The BrowserCode link carries all the files in the address itself, so only publish code you would publish anyway.
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { deflateRawSync } from "node:zlib";

const base = new URL("code/", import.meta.url);
const read = (p) => readFileSync(new URL(p, base), "utf8");
const config = JSON.parse(readFileSync(new URL("story.config.json", import.meta.url), "utf8"));
// .env is never read: only src/*.ts and *.md, plus the three files named below
const files = readdirSync(new URL("src/", base), { recursive: true })
  .map(String).filter((f) => /\.(ts|md)$/.test(f)).sort()
  .map((f) => ({ path: `src/${f}`, content: read(`src/${f}`) }));

const link = (name) => {
  const pkg = JSON.parse(read("package.json"));
  pkg.scripts.start = `tsc && node --env-file-if-exists=.env dist/${name}.js`;
  const first = `src/${name}.ts`;
  const all = [{ path: first, content: read(first) }, ...files.filter((f) => f.path !== first),
    { path: "package.json", content: JSON.stringify(pkg, null, 2) }, { path: "tsconfig.json", content: read("tsconfig.json") },
    { path: ".env.example", content: read(".env.example") }];
  return `https://browsercode.io/ide#${deflateRawSync(Buffer.from(JSON.stringify({ files: all })), { level: 9 }).toString("base64url")}`;
};
const parts = {};
for (const [knot, name] of Object.entries(config.code ?? {})) parts[knot] = { open: `src/${name}.ts`, url: link(name) };
writeFileSync(new URL("code.js", import.meta.url), `const CODE = ${JSON.stringify({ files, parts })};\n`);
console.log(`code.js: ${files.length} files, ${Object.keys(parts).length} parts`);
