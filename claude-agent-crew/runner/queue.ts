// `crew queue`: the one list of pull requests that go into test, and at most the agreed number of them at a time. `next`
// asks the merge gates for a draft's head, takes the base branch in when it is behind, and marks ready only a head they said
// yes to. It closes nothing, so stopping it anywhere loses nothing: what is true is what GitHub says.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { RUNNER_CMD, envMs, parseFlags, printTable } from "./cli.ts";
import { designGate } from "./design.ts";
import { type GateDeps, assertNotAWorker, readPr, reviewGate } from "./gate.ts";
import { asRecord, asString, ghJson, ghLater, realGh } from "./gh.ts";
import { ensureCrewExcluded } from "./git.ts";
import { type PrView, checkLabel, judge, parsePrView } from "./merge.ts";
import { crewDir, ensureCrewDirs, readCrewConfig } from "./store.ts";
import { CrewCliError, type QueueSettings } from "./types.ts";

export const QUEUE_USAGE = "queue [next | add <pr> | move <pr> <place> | remove <pr>]";
const FIELDS = "number,title,state,isDraft,headRefOid,headRefName,baseRefName,mergeable,statusCheckRollup";
const deps: GateDeps = { gh: realGh, sleep: (ms) => Bun.sleep(ms) };

interface Entry {
  pr: number;
  /** What it waited for when it was last looked at ("" before that), and since when. */
  why: string;
  since: string;
  /** `next` marked this head ready, or was about to. */
  ready?: { head: string; at: string };
  /** `next` took the base branch in: the head before, and after when it saw that. */
  updated?: { from: string; to?: string };
  /** Whether it was in test when GitHub last answered. */
  inTest?: boolean;
}
interface Owner { pid: number; started: number }
/** The list, and the `next` that is at work. */
interface Saved { list: Entry[]; next?: Owner }
/** What crew.ts knows of locks and processes. */
interface Tools { withLock: <T>(lockDir: string, fn: () => T) => T; startOf: (pid: number) => number; isSameProcess: (who: Owner) => boolean }

class Queue {
  private readonly file: string;
  constructor(root: string, private readonly tools: Tools, private readonly mayWrite: boolean) {
    this.file = join(crewDir(root), "queue.json");
  }

  read(): Saved {
    if (!existsSync(this.file)) return { list: [] };
    try {
      const saved = asRecord(JSON.parse(readFileSync(this.file, "utf8")));
      if (Array.isArray(saved?.list) && saved.list.every((e) => Number.isInteger(asRecord(e)?.pr))) return saved as unknown as Saved;
    } catch { /* said below */ }
    throw new CrewCliError("QUEUE_UNREADABLE", `The list ${this.file} cannot be read. Nothing was changed.`, "Repair the file, or remove it and add the pull requests again.");
  }

  /** Changes the list in one step that no other command can come between. */
  change<T>(edit: (saved: Saved) => T): T {
    if (!this.mayWrite) return edit(this.read());
    return this.tools.withLock(this.file.replace(/json$/, "lock"), () => {
      const saved = this.read();
      const result = edit(saved);
      writeFileSync(`${this.file}.tmp`, `${JSON.stringify(saved, null, 2)}\n`, "utf8");
      renameSync(`${this.file}.tmp`, this.file);
      return result;
    });
  }

  entry = (pr: number): Entry | undefined => this.read().list.find((e) => e.pr === pr);
  /** False when it is no longer on the list. */
  edit = (pr: number, change: Partial<Entry>): boolean => this.change(({ list }) => list.some((e) => e.pr === pr && Object.assign(e, change)));
}

// --- what GitHub says ---

interface View extends PrView { title: string; base: string; conflicts: boolean }

/** Skipped checks are left out: they say nothing, and one that came later must not hide a real result. */
function parseView(raw: unknown): View | null {
  const pr = asRecord(raw);
  if (!pr || !Array.isArray(pr.statusCheckRollup)) return null;
  const real = pr.statusCheckRollup.filter((c) => !["SKIPPED", "NEUTRAL"].includes(asString(asRecord(c)?.conclusion).toUpperCase()));
  const view = parsePrView({ ...pr, statusCheckRollup: real });
  return view && { ...view, title: asString(pr.title), base: asString(pr.baseRefName), conflicts: pr.mergeable === "CONFLICTING" };
}

const viewOf = (pr: number): Promise<View> => ghJson(ghLater, ["pr", "view", String(pr), "--json", FIELDS], parseView, `reading pull request ${pr}`);

/** Asks for each one of the list by its number, and drops what was merged or closed. What cannot be read stops no other. */
async function look(queue: Queue): Promise<Map<number, View>> {
  const views = new Map<number, View>();
  const gone = new Map<number, string>();
  const failed: CrewCliError[] = [];
  await Promise.all(queue.read().list.map(async ({ pr }) => {
    try {
      const view = await viewOf(pr);
      if (view.state === "OPEN") views.set(pr, view);
      else gone.set(pr, view.state.toLowerCase());
    } catch (err) {
      if (!(err instanceof CrewCliError)) throw err;
      failed.push(err);
    }
  }));
  if (failed[0] && views.size + gone.size === 0) throw failed[0];
  for (const { message } of failed) console.error(message);
  if (gone.size > 0) queue.change((saved) => { saved.list = saved.list.filter((e) => !gone.has(e.pr)); });
  for (const [pr, state] of gone) console.log(`#${pr} is ${state} and left the list.`);
  return views;
}

/** Asks until there is an answer or the time is over. */
async function until<T>(ms: number, ask: () => Promise<T | null>): Promise<T | null> {
  for (const end = Date.now() + ms; ; await deps.sleep(envMs("CREW_POLL_MS", 5_000))) {
    const answer = await ask();
    if (answer !== null || Date.now() >= end) return answer;
  }
}

// --- where each one stands ---

interface Stage { why: string; since?: string; inTest?: boolean; quick?: boolean }

/** Where a pull request stands by its checks; null for a draft that no test ran on. */
function stageOf({ checks, isDraft, head }: View, { required }: QueueSettings, ready: Entry["ready"]): Stage | null {
  const { pending, failed, missing } = judge(checks, required);
  if (isDraft) {
    if (failed.length > 0) return { why: `${failed.map(checkLabel).join(", ")} failed on this head, and it is a draft` };
    if (missing.length < required.length) return { why: pending.length > 0 ? "its tests already run, and it is a draft" : "tested on this head, still a draft" };
    return pending.length > 0 ? { why: "a run of its head still goes, and it is a draft", quick: true } : null;
  }
  const mark = ready?.head === head ? ready.at : undefined;
  const real = failed.filter((c) => !(mark && Date.parse(c.startedAt) < Date.parse(mark))); // not what the draft's run left
  if (pending.length > 0) return { why: "in test", inTest: true, since: mark ?? pending.map((c) => c.startedAt).filter((t) => Date.parse(t) > 0).sort()[0] };
  if (real.length > 0) return { why: "a test failed or was stopped" };
  if (missing.length > 0) return { why: `in test, "${missing.join('", "')}" has not started`, inTest: true, since: mark };
  return { why: "passed its tests, can be merged" };
}

function inTest(queue: Queue, views: Map<number, View>, settings: QueueSettings): number[] {
  return queue.change(({ list }) => list.filter((e) => {
    const view = views.get(e.pr);
    if (view) e.inTest = stageOf(view, settings, e.ready)?.inTest === true;
    return e.inTest; // as last seen, when GitHub does not answer
  }).map(({ pr }) => pr));
}

const places = (prs: number[], settings: QueueSettings): string => `In test: ${prs.length} of ${settings.inTest}${prs.length > 0 ? ` (${prs.map((n) => `#${n}`).join(", ")})` : ""}.`;

/** What the merge gates say of this head, by their own rule: what is missing, short and in full, and what is worth a note. */
async function askGates(view: View): Promise<Record<"missing" | "full" | "notes" | "by", string[]>> {
  const said: Record<"missing" | "full" | "notes" | "by", string[]> = { missing: [], full: [], notes: [], by: [] };
  for (const [gate, what] of [[reviewGate, "code review"], [designGate, "design check"]] as const) {
    try {
      const { note, waived, by } = await gate({ pr: view.number, head: view.head }, deps);
      if (by) said.by.push(by);
      if (waived) said.notes.push(note);
    } catch (err) {
      if (!(err instanceof CrewCliError)) throw err;
      said.missing.push(`${err.message.includes("A recheck of where they meet") ? "a short recheck, " : "a passed "}${what} (${err.code})`);
      said.full.push(err.message.replace(/ Nothing was merged\.$/, ""));
    }
  }
  return said;
}

function ago(time: string): string {
  const minutes = (Date.now() - Date.parse(time)) / 60_000;
  return minutes < 1 ? "under 1 min" : minutes < 100 ? `${Math.round(minutes)} min` : minutes < 2880 ? `${(minutes / 60).toFixed(1)} h` : `${Math.round(minutes / 1440)} days`;
}

async function show(queue: Queue, settings: QueueSettings): Promise<void> {
  const views = await look(queue);
  const rows: string[][] = [];
  for (const { pr, ready, inTest: before } of queue.read().list) {
    const view = views.get(pr);
    const now: Stage = view ? (stageOf(view, settings, ready) ?? { why: (await askGates(view)).missing.join(" and ") || "a free place" }) : { why: `GitHub did not answer${before ? ", in test when last seen" : ""}` };
    const since = queue.change(({ list }) => {
      const entry = list.find((e) => e.pr === pr);
      if (!entry) return "";
      if (entry.why !== "" && entry.why !== now.why) entry.since = new Date().toISOString();
      entry.why = now.why;
      return now.since ?? entry.since;
    });
    if (since) rows.push([String(rows.length + 1), `#${pr}`, now.why, ago(since), view?.title ?? ""]);
  }
  if (rows.length === 0) console.log(`The list is empty. \`${RUNNER_CMD} queue add <pr>\` puts a pull request into it.`);
  else printTable([["place", "pr", "waits for, or is", "since", "title"], ...rows]);
  console.log(places(inTest(queue, views, settings), settings));
}

// --- into test ---

const GONE = "it was taken off the list a moment ago";

/** The pull request read again: a string when it is no longer the draft that was judged, or no longer on the list. */
async function again(queue: Queue, pr: number, { head }: View): Promise<View | string> {
  const now = await viewOf(pr);
  if (now.state !== "OPEN" || !now.isDraft || now.head !== head) return `it changed a moment ago (it was a draft at ${head}); run \`next\` again`;
  if (now.conflicts) return `it conflicts with ${now.base}: take ${now.base} in by hand`;
  return queue.entry(pr) ? now : GONE;
}

/** Has GitHub take the base branch in, with a merge commit: the draft at its new head, or why that did not work. */
async function update(queue: Queue, pr: number, view: View): Promise<View | string> {
  const now = await again(queue, pr, view);
  if (typeof now === "string") return now;
  queue.edit(pr, { updated: { from: view.head } });
  const { exitCode, stderr } = realGh(["pr", "update-branch", String(pr)]);
  const mayCome = exitCode === 0 || exitCode === 124; // 124: `gh` did not answer in time, GitHub may still do it
  const updated = await until(mayCome ? envMs("CREW_HEAD_WAIT_MS", 120_000) : 0, async () => {
    const got = await viewOf(pr);
    // The gates ask another of GitHub's interfaces: both have to know the new head.
    return got.head !== view.head && (await readPr({ pr: String(pr) }, deps)).head === got.head ? got : null;
  });
  if (/conflict/i.test(stderr)) return `it conflicts with ${view.base}: take ${view.base} in by hand`;
  if (!updated) return mayCome ? `GitHub has not shown the head with ${view.base} taken in yet; run \`next\` again` : `\`gh pr update-branch ${pr}\` failed: ${stderr.trim().split("\n").pop()}`;
  queue.edit(pr, { updated: { from: view.head, to: updated.head } });
  console.log(`#${pr}: ${view.base} was taken in, its head is now ${updated.head}.`);
  return updated;
}

/** Puts one draft into test; the reason when it stays where it is, else null. */
async function take(queue: Queue, pr: number, views: Map<number, View>, settings: QueueSettings): Promise<string | null> {
  const entry = queue.entry(pr);
  let view = views.get(pr);
  if (!entry) return GONE;
  if (!view) return "GitHub did not answer";
  const stage = stageOf(view, settings, entry.ready);
  if (stage) return stage.why;
  let said = await askGates(view); // before the branch is touched: one without a PASS may still be in somebody's hands
  if (said.full.length > 0) return said.full.join(" ");
  const count = (raw: unknown): number | null => { const n = asRecord(raw)?.behind_by; return typeof n === "number" ? n : null; };
  const behind = await ghJson(ghLater, ["api", `repos/{owner}/{repo}/compare/${encodeURIComponent(view.base)}...${view.head}?per_page=1`], count, `comparing #${pr} with ${view.base}`);
  if (behind > 0) {
    const { from, to } = entry.updated ?? {};
    const once = to ? to === view.head : from !== undefined && from !== view.head;
    const asItIs = said.by.includes("waiver") ? "its waiver counts for this head only" : once && said.by.includes("own") ? "it was updated once and has a PASS of its own since" : "";
    if (asItIs) said.notes.push(`It went in as it is, ${behind} commit${behind === 1 ? "" : "s"} behind ${view.base}: ${asItIs}.`);
    else {
      const updated = await update(queue, pr, view);
      if (typeof updated === "string") return updated;
      view = updated;
      said = await askGates(view);
      if (said.full.length > 0) return said.full.join(" ");
    }
  }

  // The gates can take minutes: count again, and take only what they said yes to.
  for (const [n, now] of await look(queue)) views.set(n, now);
  if (inTest(queue, views, settings).length >= settings.inTest) return "the last place was taken a moment ago";
  const last = await again(queue, pr, view);
  if (typeof last === "string") return last;
  const late = stageOf(last, settings, undefined);
  if (late && !late.quick) return late.why; // the quick run of a draft may still go
  if (!queue.edit(pr, { ready: { head: view.head, at: new Date().toISOString() } })) return GONE;
  views.set(pr, { ...last, isDraft: false }); // it holds its place also when what follows cannot be read
  const { exitCode, stderr } = realGh(["pr", "ready", String(pr)]);
  const after = await until(Math.min(15_000, envMs("CREW_HEAD_WAIT_MS", 15_000)), () => viewOf(pr).then((now) => (now.isDraft ? null : now)));
  if (!after) {
    views.set(pr, last);
    return `\`gh pr ready ${pr}\` did not make it ready: ${stderr.trim().split("\n").pop() || `exit ${exitCode}`}`;
  }
  console.log([`#${pr} is in test now.`, ...said.notes].join(" "));
  if (after.head !== view.head) console.log(`Look at #${pr}: ${after.head} was pushed at that very moment, and nobody reviewed it. Stop its test with \`gh pr ready --undo ${pr}\`.`);
  return null;
}

async function next(queue: Queue, settings: QueueSettings, { startOf, isSameProcess }: Tools): Promise<void> {
  const me = { pid: process.pid, started: startOf(process.pid) };
  queue.change((saved) => {
    if (saved.next && isSameProcess(saved.next)) throw new CrewCliError("QUEUE_BUSY", `Another \`queue next\` is at work (process ${saved.next.pid}). Nothing was changed.`, "Wait for it to end; it takes the next ones itself.");
    saved.next = me;
  });
  try {
    const views = await look(queue);
    for (const { pr } of queue.read().list) {
      const now = inTest(queue, views, settings);
      if (now.length >= settings.inTest) break;
      if (now.includes(pr)) continue;
      const why = await take(queue, pr, views, settings).catch((err: unknown) => {
        if (err instanceof CrewCliError) return err.message;
        throw err;
      });
      if (why !== null) console.log(`#${pr} stays: ${why.replace(/\.$/, "")}.`);
    }
    console.log(places(inTest(queue, views, settings), settings));
  } finally {
    queue.change((saved) => { if (saved.next?.pid === me.pid) delete saved.next; });
  }
}

// --- the command ---

export async function cmdQueue(folder: string, args: string[], tools: Tools): Promise<number> {
  const usage = `Run: ${RUNNER_CMD} ${QUEUE_USAGE}`;
  const { positionals: [what, given = "", place = ""] } = parseFlags(args, { maxPositionals: 3, usage });
  if (what !== undefined && !["next", "add", "move", "remove"].includes(what)) throw new CrewCliError("UNKNOWN_ARGUMENT", `"${what}" is nothing queue can do.`, usage);
  if (what) assertNotAWorker("QUEUE_NOT_ALLOWED", "change what goes into test", "Finish your report; only the orchestrator decides what is tested.");
  const root = folder.split(`${sep}.crew${sep}worktrees${sep}`)[0] ?? folder; // a job may look: at the list of the folder it was started from
  if (root !== folder) process.chdir(root);
  const mayWrite = !process.env.CREW_JOB && root === folder;
  if (mayWrite) {
    ensureCrewExcluded(root);
    ensureCrewDirs(root);
  }
  const queue = new Queue(root, tools, mayWrite);

  if (what === undefined || what === "next") {
    const settings = readCrewConfig(root).queue;
    if (!settings) throw new CrewCliError("QUEUE_SETTINGS", "crew.json does not say which check a pull request must pass.", 'Add "queue": { "required": ["CI / build"], "inTest": 2 } to .claude/crew.json, with the checks you give to merge-when-green as --require.');
    await (what ? next(queue, settings, tools) : show(queue, settings));
    return 0;
  }

  const pr = Number(given.replace(/^#/, ""));
  if (!Number.isInteger(pr) || pr < 1) throw new CrewCliError("INVALID_PR", `"${given}" is not a pull request number.`, usage);
  if (what === "add" && !queue.entry(pr) && (await viewOf(pr)).state !== "OPEN") throw new CrewCliError("PR_NOT_OPEN", `#${pr} is not open.`, "Only an open pull request can be tested.");
  console.log(queue.change(({ list }) => {
    const at = list.findIndex((e) => e.pr === pr);
    if (what === "add") {
      if (at >= 0) return `#${pr} is already in the list, at place ${at + 1}.`;
      return `#${pr} is at place ${list.push({ pr, why: "", since: new Date().toISOString() })}.`;
    }
    if (at < 0) throw new CrewCliError("NOT_IN_QUEUE", `#${pr} is not in the list.`, `Put it there with \`${RUNNER_CMD} queue add ${pr}\`.`);
    const to = Number(place);
    if (what === "move" && (!Number.isInteger(to) || to < 1)) throw new CrewCliError("INVALID_PLACE", `"${place}" is not a place.`, `Give a number from 1 to ${list.length}.`);
    const [entry] = list.splice(at, 1);
    if (what === "remove" || !entry) return `#${pr} is out of the list. Nothing was changed on GitHub.`;
    list.splice(to - 1, 0, entry);
    return `#${pr} is at place ${list.indexOf(entry) + 1}.`;
  }));
  return 0;
}
