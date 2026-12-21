// Pull a `// #region name` … `// #endregion` block out of a source file, so a lesson can show
// parts of a committed, runnable file instead of keeping a second copy of the code.
// `withoutRegions` returns the whole file with the marker lines removed.

const MARKER = /^\s*(\/\/|#)\s*#(end)?region\b.*$/;

export function region(src: string, name: string): string {
  const lines = src.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^\\s*(//|#)\\s*#region\\s+${name}\\s*$`).test(l));
  if (start === -1) throw new Error(`code-regions: no "#region ${name}"`);
  const end = lines.findIndex((l, i) => i > start && /^\s*(\/\/|#)\s*#endregion\b/.test(l));
  if (end === -1) throw new Error(`code-regions: "#region ${name}" has no #endregion`);
  return lines.slice(start + 1, end).filter((l) => !MARKER.test(l)).join('\n').trim();
}

export function withoutRegions(src: string): string {
  return src.split('\n').filter((l) => !MARKER.test(l)).join('\n').trim();
}

// import.meta.glob(..., { query: '?raw', import: 'default', eager: true }) → { "agent.ts": "...", ... }
// (glob patterns must be literals in each page, so only the key cleanup is shared)
export function byName(raw: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(Object.entries(raw).map(([path, src]) => [path.split('/').pop()!, String(src)]));
}

// Like byName, but keeps folders: each key becomes the path below the project folder `root`
// (e.g. '3.10-evaluation/'), so a project can use src/ and scripts/ folders in BrowserCode.
export function byPath(raw: Record<string, unknown>, root: string): Record<string, string> {
  return Object.fromEntries(Object.entries(raw).map(([path, src]) => {
    const at = path.indexOf(root);
    if (at === -1) throw new Error(`code-regions: "${path}" is not under "${root}"`);
    return [path.slice(at + root.length), String(src)];
  }));
}
