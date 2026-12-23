// `.crew/results.jsonl`: what happened to pull requests, one JSON object per line. `merge-when-green` adds each merge.

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { asRecord } from "./gh.ts";
import { ensureCrewExcluded, getRepoRoot } from "./git.ts";
import { crewDir, ensureCrewDirs } from "./store.ts";

export interface Merge { kind: "merge"; pr: string; branch: string; head: string; at: string }

const resultsFile = (root: string): string => join(crewDir(root), "results.jsonl");

/** The recorded merges, oldest first; a line that cannot be read is left out. */
export function readMerges(root: string): Merge[] {
  if (!existsSync(resultsFile(root))) return [];
  return readFileSync(resultsFile(root), "utf8").split("\n").flatMap((line) => {
    try {
      const e = asRecord(JSON.parse(line));
      return e?.kind === "merge" && [e.pr, e.branch, e.at].every((v) => typeof v === "string") ? [e as unknown as Merge] : [];
    } catch {
      return [];
    }
  });
}

function append(root: string, entry: Merge): void {
  ensureCrewExcluded(root);
  ensureCrewDirs(root);
  // A half-written last line must not swallow this one.
  const torn = existsSync(resultsFile(root)) && !/(^|\n)$/.test(readFileSync(resultsFile(root), "utf8"));
  appendFileSync(resultsFile(root), `${torn ? "\n" : ""}${JSON.stringify(entry)}\n`, "utf8");
}

/** Called once the pull request is merged; a record that fails is only said. */
export function recordMerge(pr: string, branch: string, head: string, note: (line: string) => void): void {
  try {
    if (!branch) throw new Error("gh did not name its branch");
    append(getRepoRoot(process.cwd()), { kind: "merge", pr, branch, head, at: new Date().toISOString() });
  } catch (err) {
    note(`The merge of pull request ${pr} is not recorded: ${err instanceof Error ? err.message : String(err)}`);
  }
}
