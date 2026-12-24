// The limits in crew.json the runner keeps by itself: how big a change a review takes (counted in size.ts), and how many
// jobs a machine runs at once.

import { type CrewConfig, CrewCliError, type CrewLimits, type JobRecord, type JobSize } from "./types.ts";

const DEFAULT_LINES = 400;
const DEFAULT_JOBS = 2;
/** Tests, docs, lockfiles, images and recorded data. A pattern that ends in "/" is a folder; "!" in front: it counts. */
const DEFAULT_IGNORE = ["*.test.*", "*.spec.*", "test_*.py", "*_test.py", "*_test.go", "__tests__/", "tests/", "*.snap", "e2e/", "test-support/", "*.md", "!SKILL.md", "docs/", "design/", "pnpm-lock.yaml", "package-lock.json", "*.lock", "*.{png,jpg,jpeg,gif,webp,avif,ico,svg}", "*.expected.json", "fixtures/"];

const isWhole = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;

export function parseLimits(raw: Record<string, unknown>, machines: Record<string, string>, cfgPath: string): CrewLimits {
  const { maxChangedLines = DEFAULT_LINES, sizeIgnore = DEFAULT_IGNORE, maxJobs = {} } = raw;
  const bad = (what: string, fix: string): CrewCliError => new CrewCliError("CONFIG_INVALID", `${cfgPath}: ${what}.`, fix);
  if (!isWhole(maxChangedLines)) throw bad('"maxChangedLines" must be a whole number above 0', `Write "maxChangedLines": ${DEFAULT_LINES}, or remove it.`);
  if (!Array.isArray(sizeIgnore) || !sizeIgnore.every((g) => typeof g === "string" && g.replace(/^!/, "").trim() !== "")) {
    throw bad('"sizeIgnore" must be a list of globs', 'Write "sizeIgnore": ["*.test.*", "docs/"], or remove it for the default list.');
  }
  const jobs = typeof maxJobs === "object" && maxJobs !== null && !Array.isArray(maxJobs) ? Object.entries(maxJobs) : null;
  if (!jobs?.every(([name, n]) => isWhole(n) && (name === "local" || name in machines))) {
    throw bad('"maxJobs" must give a whole number above 0 for names in "machines"', `Write "maxJobs": { "${Object.keys(machines)[0] ?? "local"}": ${DEFAULT_JOBS} }, or remove it.`);
  }
  return { maxChangedLines, sizeIgnore, maxJobs: Object.fromEntries(jobs) };
}

/** What crew.json calls the machine this runs on. */
export function thisMachine(config: CrewConfig): string {
  return Object.entries(config.machines ?? {}).find(([, target]) => target === "local")?.[0] ?? "local";
}

export function jobLimit(config: CrewConfig, machine: string): number {
  const { maxJobs } = config.limits;
  return maxJobs[machine] ?? (machine === "local" ? maxJobs[thisMachine(config)] : undefined) ?? DEFAULT_JOBS;
}

/** Called under the repository's start lock, so two starts cannot both take the last place. `folder`: where a job of another worktree was started. */
export function assertFreePlace(running: Array<{ job: JobRecord; folder?: string }>, machine: string, limit: number): void {
  const here = running.filter(({ job }) => job.remotePath === null);
  if (here.length < limit) return;
  const names = here.map(({ job, folder }) => {
    const about = [job.branch, folder && `in ${folder}`].filter(Boolean).join(", ");
    return job.id + (about && ` (${about})`);
  }).join(", ");
  throw new CrewCliError("MACHINE_FULL", `${machine} already runs ${here.length} job${here.length === 1 ? "" : "s"} and its limit is ${limit}: ${names}. Nothing was started.`, "Wait for one to end, or add --queue to start as soon as there is a place.");
}

/** One line about the size of a reviewed change, with the owner's words when it was let through. */
export function describeSize(size: JobSize): string {
  const what = size.lines === null ? "size not known" : `${size.lines} changed lines since ${size.base}`;
  return `${what} (limit ${size.limit})${size.ownerOk === undefined ? "" : `, the owner's words: "${size.ownerOk}"`}`;
}
