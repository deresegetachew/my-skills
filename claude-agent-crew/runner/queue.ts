// `crew queue`: one list of what goes into test, one entry for each pull request, and at most the agreed number at a time.
// `next` makes the next ones ready, each against the base branch as it is now. It leaves every pull request alone that has
// a real run on its head. A real run is one with a check that "queue.required" in crew.json names, and that is not skipped.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RUNNER_CMD, envMs, parseFlags, printTable } from "./cli.ts";
import { designGate } from "./design.ts";
import { type GateDeps, assertNotAWorker, reviewGate } from "./gate.ts";
import { asRecord, asString, ghJson, realGh } from "./gh.ts";
import { ensureCrewExcluded } from "./git.ts";
import { type PrView, isRequired, parsePrView } from "./merge.ts";
import { crewDir, ensureCrewDirs, readCrewConfig } from "./store.ts";
import { CrewCliError, type QueueSettings } from "./types.ts";

export const QUEUE_USAGE = "queue [next | add <pr> | move <pr> <place> | remove <pr>]";
/** A run takes a moment to start after `ready`: so long it counts as in test without one. */
const START_MS = 15 * 60_000;
const FIELDS = "number,title,state,isDraft,headRefOid,headRefName,baseRefName,statusCheckRollup";
const deps: GateDeps = { gh: realGh, sleep: (ms) => Bun.sleep(ms) };

interface Entry {
  pr: number;
  /** What it waits for, and since when. */
  why: string;
  since: string;
  /** Set when `next` made it ready. */
  ready?: { head: string; at: string };
  /** The process of a `next` that is at it. */
  by?: number;
  /** `next` closed it to have it reopened. */
  closed?: boolean;
}
interface View extends PrView { title: string; base: string }
type Lock = <T>(fn: () => T) => T;

// --- the list ---

class Queue {
  private readonly file: string;
  constructor(root: string, private readonly lock: Lock) {
    this.file = join(crewDir(root), "queue.json");
  }

  read(): Entry[] {
    if (!existsSync(this.file)) return [];
    try {
      const list: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      if (Array.isArray(list) && list.every((e) => Number.isInteger(asRecord(e)?.pr))) return list as Entry[];
    } catch {
      // said below
    }
    throw new CrewCliError("QUEUE_UNREADABLE", `The list ${this.file} cannot be read. Nothing was changed.`, "Look at the file: repair it, or remove it and add the pull requests again.");
  }

  /** Changes the list in one step that no other command can come between. */
  change<T>(edit: (list: Entry[]) => T): T {
    return this.lock(() => {
      const list = this.read();
      const result = edit(list);
      writeFileSync(`${this.file}.tmp`, `${JSON.stringify(list, null, 2)}\n`, "utf8");
      renameSync(`${this.file}.tmp`, this.file);
      return result;
    });
  }

  edit(pr: number, change: Partial<Entry>): void {
    this.change((list) => {
      const entry = list.find((e) => e.pr === pr);
      if (entry) Object.assign(entry, change);
    });
  }
}

function isHeld(entry: Entry): boolean {
  if (entry.by === undefined) return false;
  try {
    return process.kill(entry.by, 0);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

// --- what GitHub says ---

function parseView(raw: unknown): View | null {
  const pr = parsePrView(raw);
  return pr && { ...pr, title: asString(asRecord(raw)?.title), base: asString(asRecord(raw)?.baseRefName) };
}

const viewOf = (pr: number): Promise<View> => ghJson(deps.gh, ["pr", "view", String(pr), "--json", FIELDS], parseView, `reading pull request ${pr}`, deps.sleep);

async function openPulls(): Promise<Map<number, View>> {
  const parse = (raw: unknown): View[] | null => {
    const views = Array.isArray(raw) ? raw.map(parseView) : [null];
    return views.some((v) => v === null) ? null : (views as View[]);
  };
  const views = await ghJson(deps.gh, ["pr", "list", "--state", "open", "--limit", "200", "--json", FIELDS], parse, "listing the open pull requests", deps.sleep);
  return new Map(views.map((v) => [Number(v.number), v]));
}

/** The real run on the head, if there is one, and since when. */
function realRun(view: View, { required }: QueueSettings): { state: "running" | "failed" | "passed"; since: string } | null {
  const checks = view.checks.filter((c) => c.state !== "skipped" && required.some((name) => isRequired(c, name)));
  if (checks.length === 0) return null;
  const has = (state: string): boolean => checks.some((c) => c.state === state);
  const since = checks.map((c) => c.startedAt).filter((t) => Date.parse(t) > 0).sort()[0] ?? new Date().toISOString();
  return { state: has("pending") ? "running" : has("fail") ? "failed" : "passed", since };
}

/** Runs `gh pr <what> <pr>`; the reason when it failed, else "". */
function act(what: "ready" | "close" | "reopen", pr: number): string {
  const res = deps.gh(["pr", what, String(pr)]);
  return res.exitCode === 0 ? "" : `\`gh pr ${what} ${pr}\` failed: ${res.stderr.trim().split("\n").pop() || `exit ${res.exitCode}`}`;
}

// --- where each one stands ---

const PLACE = "a place";

/** What a pull request waits for when that can be told without its reviews: null for a draft without a real run. */
function standing(entry: Entry | undefined, view: View, settings: QueueSettings): { why: string; since?: string; inTest?: boolean } | null {
  const run = realRun(view, settings);
  if (run?.state === "running") return { why: "in test", since: run.since, inTest: true };
  if (run?.state === "failed") return { why: "a test failed or was stopped", since: run.since };
  if (run) return { why: view.isDraft ? "tested on this head, still a draft" : "passed its tests, can be merged", since: run.since };
  if (entry && isHeld(entry)) return { why: "being put into test", inTest: true };
  if (view.isDraft) return null;
  const { ready } = entry ?? {};
  if (ready?.head === view.head && Date.now() - Date.parse(ready.at) < START_MS) return { why: "in test, its run starts", since: ready.at, inTest: true };
  return { why: "a real run: it is ready, but none is on this head" };
}

/** What the merge gates still ask of this head, by their own rule; "" when nothing. */
async function lacks(view: View): Promise<string> {
  const missing: string[] = [];
  for (const [gate, what] of [[reviewGate, "a passed code review"], [designGate, "a passed design check"]] as const) {
    try {
      await gate({ pr: view.number, head: view.head }, deps);
    } catch (err) {
      if (!(err instanceof CrewCliError) || !/^(REVIEW|DESIGN)_/.test(err.code)) throw err;
      missing.push(`${what} (${err.code})`);
    }
  }
  return missing.join(" and ");
}

/** `at`: when GitHub was asked. What was made ready after that counts too. */
interface Look { views: Map<number, View>; at: number }

/** Reads GitHub, opens again what a stopped `next` left closed, and drops what was merged or closed. */
async function look(queue: Queue, settings: QueueSettings): Promise<Look> {
  for (const { pr } of queue.read().filter((e) => e.closed && !isHeld(e))) {
    if ((await viewOf(pr)).state === "CLOSED" && !reopen(queue, pr)) console.log(`#${pr} was left closed by a command that stopped; it is open again.`);
    queue.edit(pr, { closed: undefined, by: undefined });
  }
  const at = Date.now();
  const views = await openPulls();
  const checks = [...views.values()].flatMap((v) => v.checks);
  const unknown = views.size > 0 ? settings.required.filter((name) => !checks.some((c) => isRequired(c, name))) : [];
  if (unknown.length > 0) console.error(`No open pull request has a check named "${unknown.join('", "')}". Right if all are drafts; else correct "queue.required" in .claude/crew.json.`);
  const gone = queue.read().filter((e) => !views.has(e.pr) && !e.closed && !isHeld(e)).map((e) => e.pr);
  if (gone.length > 0) queue.change((list) => list.splice(0, list.length, ...list.filter((e) => !gone.includes(e.pr))));
  for (const pr of gone) console.log(`#${pr} is merged or closed and left the list.`);
  return { views, at };
}

/** Everything in test, also what others put there. */
function inTestNow(list: Entry[], { views, at }: Look, settings: QueueSettings): number[] {
  const open = [...views].filter(([pr, view]) => standing(list.find((e) => e.pr === pr), view, settings)?.inTest).map(([pr]) => pr);
  return [...new Set([...open, ...list.filter((e) => isHeld(e) || Date.parse(e.ready?.at ?? "") >= at).map((e) => e.pr)])].sort((a, b) => a - b);
}

const inTestLine = (prs: number[], { inTest }: QueueSettings): string => `In test: ${prs.length} of ${inTest}${prs.length > 0 ? ` (${prs.map((n) => `#${n}`).join(", ")})` : ""}.`;

function ago(time: string): string {
  const minutes = (Date.now() - Date.parse(time)) / 60_000;
  return minutes < 1 ? "under 1 min" : minutes < 100 ? `${Math.round(minutes)} min` : minutes < 2880 ? `${(minutes / 60).toFixed(1)} h` : `${Math.round(minutes / 1440)} days`;
}

async function show(queue: Queue, settings: QueueSettings): Promise<void> {
  const seen = await look(queue, settings);
  const rows: string[][] = [];
  for (const [i, entry] of queue.read().entries()) {
    const view = seen.views.get(entry.pr);
    if (!view) continue;
    const now = standing(entry, view, settings) ?? { why: (await lacks(view)) || PLACE };
    const since = now.since ?? (now.why === entry.why ? entry.since : new Date().toISOString());
    if (now.why !== entry.why) queue.edit(entry.pr, { why: now.why, since });
    rows.push([String(i + 1), `#${entry.pr}`, now.why, ago(since), view.title]);
  }
  if (rows.length === 0) console.log("Nothing waits for a test. `crew queue add <pr>` puts a pull request into the list.");
  else printTable([["place", "pr", "waits for, or is", "since", "title"], ...rows]);
  console.log(inTestLine(inTestNow(queue.read(), seen, settings), settings));
}

// --- into test ---

function reopen(queue: Queue, pr: number): string {
  let why = "";
  for (let i = 0; i < 3; i++) {
    why = act("reopen", pr);
    if (!why) break;
  }
  if (!why) queue.edit(pr, { closed: undefined });
  else throw new CrewCliError("PR_LEFT_CLOSED", `#${pr} was closed to get a new merge commit and could not be opened again: ${why}.`, `Run \`gh pr reopen ${pr}\`, or \`${RUNNER_CMD} queue\`, which tries it again.`, 3);
  return why;
}

const apiOf = (path: string): string => `repos/{owner}/{repo}/${path}`;

/** Whether the merge commit GitHub would test is of this head and of the base branch as it is now, or was a moment ago. */
async function mergesNow(pr: number, view: View, bases: Set<string>): Promise<boolean> {
  const branch = (raw: unknown): string | null => asString(asRecord(asRecord(raw)?.commit)?.sha) || null;
  bases.add(await ghJson(deps.gh, ["api", apiOf(`branches/${encodeURIComponent(view.base)}`)], branch, `reading the head of ${view.base}`, deps.sleep));
  const res = deps.gh(["api", apiOf(`commits/refs/pull/${pr}/merge`)]);
  if (res.exitCode !== 0) return false; // there is none, as when it conflicts
  try {
    const parents = asRecord(JSON.parse(res.stdout))?.parents;
    const [base, head] = Array.isArray(parents) ? parents.map((p) => asString(asRecord(p)?.sha)) : [];
    return base !== undefined && bases.has(base) && head === view.head;
  } catch {
    return false;
  }
}

async function conflicts(pr: number): Promise<boolean> {
  return ghJson(deps.gh, ["api", apiOf(`pulls/${pr}`)], (raw) => (asRecord(raw) ? { no: asRecord(raw)?.mergeable === false } : null), `reading whether #${pr} conflicts`, deps.sleep).then((r) => r.no);
}

/**
 * Makes a draft ready, against its base as it is now; the reason when it stays a draft, else "". GitHub makes the merge
 * commit it tests only on a push or a reopen, not on `ready`, so an old one is made anew by closing and reopening.
 */
async function putIntoTest(queue: Queue, pr: number, settings: QueueSettings): Promise<string> {
  const view = await viewOf(pr);
  if (view.state !== "OPEN" || !view.isDraft || realRun(view, settings)) return "it changed a moment ago";
  const conflict = `it conflicts with ${view.base}; take ${view.base} in`;
  const bases = new Set<string>();
  if (!(await mergesNow(pr, view, bases))) {
    if (await conflicts(pr)) return conflict;
    if (view.checks.some((c) => c.state === "pending")) return "a run of its head still goes, and closing it would stop that; try again when it has ended";
    console.log(`#${pr}: GitHub would test it against an old ${view.base}. Closing and reopening it, for a merge with ${view.base} of today.`);
    queue.edit(pr, { closed: true });
    const failed = act("close", pr);
    if (failed) {
      queue.edit(pr, { closed: undefined });
      return failed;
    }
    reopen(queue, pr);
    const limit = envMs("CREW_MERGE_REF_MS", 5 * 60_000);
    for (const end = Date.now() + limit; !(await mergesNow(pr, view, bases)); await deps.sleep(envMs("CREW_POLL_MS", 10_000))) {
      if (await conflicts(pr)) return conflict;
      if (Date.now() >= end) return `GitHub made no new merge with ${view.base} in ${ago(new Date(Date.now() - limit).toISOString())}; it is open and a draft as before`;
    }
  }
  return act("ready", pr);
}

async function next(queue: Queue, settings: QueueSettings): Promise<void> {
  const seen = await look(queue, settings);
  const count = (): number[] => inTestNow(queue.read(), seen, settings);
  for (const { pr } of queue.read()) {
    if (count().length >= settings.inTest) break;
    const view = seen.views.get(pr);
    const entry = queue.read().find((e) => e.pr === pr);
    if (!view || !entry) continue;
    const now = standing(entry, view, settings);
    const missing = now ? now.why : await lacks(view);
    if (missing) {
      if (!now?.inTest) console.log(`#${pr} stays: ${now ? now.why : `it waits for ${missing}`}.`);
      continue;
    }
    // Taken under the lock, and counted there again: two commands take neither the same one nor the last place twice.
    const mine = queue.change((list) => {
      const e = list.find((x) => x.pr === pr);
      if (!e || isHeld(e) || inTestNow(list, seen, settings).length >= settings.inTest) return false;
      e.by = process.pid;
      return true;
    });
    if (!mine) continue;
    try {
      const why = await putIntoTest(queue, pr, settings);
      if (!why) queue.edit(pr, { ready: { head: view.head, at: new Date().toISOString() }, why: "in test, its run starts", since: new Date().toISOString() });
      console.log(why ? `#${pr} stays: ${why}.` : `#${pr} is in test now.`);
    } finally {
      queue.edit(pr, { by: undefined });
    }
  }
  console.log(inTestLine(count(), settings));
}

// --- the command ---

export async function cmdQueue(root: string, args: string[], lock: Lock): Promise<number> {
  const usage = `Run: ${RUNNER_CMD} ${QUEUE_USAGE}`;
  const { positionals: [what, given = "", place = ""] } = parseFlags(args, { maxPositionals: 3, usage });
  if (what !== undefined && !["next", "add", "move", "remove"].includes(what)) throw new CrewCliError("UNKNOWN_ARGUMENT", `"${what}" is nothing queue can do.`, usage);
  if (what) assertNotAWorker("QUEUE_NOT_ALLOWED", "change what goes into test", "Finish your report; only the orchestrator decides what is tested.");
  ensureCrewExcluded(root);
  ensureCrewDirs(root);
  const queue = new Queue(root, lock);

  if (what === undefined || what === "next") {
    queue.read();
    const settings = readCrewConfig(root).queue;
    if (!settings) throw new CrewCliError("QUEUE_SETTINGS", "crew.json does not say which check is the real test run.", 'Add "queue": { "required": ["CI / build"], "inTest": 2 } to .claude/crew.json, with the checks you give to merge-when-green as --require.');
    await (what ? next : show)(queue, settings);
    return 0;
  }

  const pr = Number(given.replace(/^#/, ""));
  if (!Number.isInteger(pr) || pr < 1) throw new CrewCliError("INVALID_PR", `"${given}" is not a pull request number.`, usage);
  if (what === "add" && !queue.read().some((e) => e.pr === pr) && (await viewOf(pr)).state !== "OPEN") throw new CrewCliError("PR_NOT_OPEN", `#${pr} is not open.`, "Only an open pull request can be tested.");
  const line = queue.change((list) => {
    const at = list.findIndex((e) => e.pr === pr);
    if (what === "add") {
      if (at >= 0) return `#${pr} is already in the list, at place ${at + 1}.`;
      list.push({ pr, why: "", since: new Date().toISOString() });
      return `#${pr} is at place ${list.length}.`;
    }
    if (at < 0) throw new CrewCliError("NOT_IN_QUEUE", `#${pr} is not in the list.`, `Put it there with \`${RUNNER_CMD} queue add ${pr}\`.`);
    const to = Number(place);
    if (what === "move" && (!Number.isInteger(to) || to < 1)) throw new CrewCliError("INVALID_PLACE", `"${place}" is not a place.`, `Give a number from 1 to ${list.length}.`);
    const [entry] = list.splice(at, 1);
    if (what === "remove" || !entry) return `#${pr} is out of the list. Nothing was changed on GitHub.`;
    list.splice(to - 1, 0, entry);
    return `#${pr} is at place ${list.indexOf(entry) + 1}.`;
  });
  console.log(line);
  return 0;
}
