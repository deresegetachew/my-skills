// What every gate of `crew merge-when-green` shares: a PASS read from the recorded jobs of one role, for exactly the
// head being merged, or a waiver the human asked for. Nobody records a pass: it is the commit the runner checked
// out for the job and the first line of the job's own report. A waiver is a label and a comment (`crew waive`).

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import { CREW_TS, RUNNER_CMD } from "./cli.ts";
import { type GhFn, type Sleep, asRecord, asString, ghJson, sameCommit } from "./gh.ts";
import { getRepoRoot } from "./git.ts";
import { describeSize } from "./limits.ts";
import { type Meets, besideOwn, earlierPass } from "./same_change.ts";
import { isValidJobId, jobsDir, listJobs, readJob } from "./store.ts";
import { CrewCliError, type JobRecord } from "./types.ts";

export const CONFIG = ".claude/crew.json";
const REMOTE_STEP_MS = 120_000;

export type GateName = "design" | "review";

interface GateRule {
  /** The start of its error codes. */
  code: string;
  /** What its job is called in a sentence. */
  what: string;
  /** The role that gives the pass, alone or with a suffix for a second worker or machine, such as `design-check-2`. */
  role: string;
  /** The waiver's label, unless `waiveLabels` in crew.json names another. */
  label: string;
}

export const GATES: Record<GateName, GateRule> = {
  design: { code: "DESIGN_CHECK", what: "design check", role: "design-check", label: "design-waived" },
  review: { code: "REVIEW", what: "code review", role: "reviewer", label: "review-waived" },
};

export interface GateInput {
  pr: string;
  head: string;
  repo?: string;
}

export interface GateDeps {
  gh: GhFn;
  sleep: Sleep;
}

export interface GateOutcome {
  /** One line for the output: what the gate decided and why. */
  note: string;
  /** A PASS of this very head, or the human's waiver for it. */
  by?: "own" | "waiver";
  /** Something went through on the human's word: said with the result. */
  waived?: boolean;
  /** The job whose PASS is of an earlier head with the same change. */
  carried?: string;
}

export function refuse(code: string, message: string, fix: string): CrewCliError {
  return new CrewCliError(code, `${message} Nothing was merged.`, fix, 3);
}

/** A crew job may not lift the gate that judges its work, nor merge it. Known by its session and by its folder. */
export function assertNotAWorker(code: string, cannot: string, fix: string): void {
  const inWorktree = `${process.cwd()}${sep}`.includes(`${sep}.crew${sep}worktrees${sep}`);
  if (!process.env.CREW_JOB && !inWorktree) return;
  throw new CrewCliError(code, `A crew job cannot ${cannot} (${process.env.CREW_JOB || "this folder is a crew worktree"}). Nothing was changed.`, fix);
}

/** crew.json as an object; throws CONFIG_INVALID when it cannot be used. */
export function parseConfig(text: string, where: string): Record<string, unknown> {
  try {
    const config = asRecord(JSON.parse(text));
    if (config) return config;
  } catch { /* said below */ }
  throw refuse("CONFIG_INVALID", `${where} is not a JSON object, so the merge gates cannot be read.`, `Fix the syntax of ${where}.`);
}

export function waiveLabel(root: string, gate: GateName): string {
  const file = join(root, CONFIG);
  if (!existsSync(file)) return GATES[gate].label;
  const labels = parseConfig(readFileSync(file, "utf8"), file).waiveLabels;
  if (labels === undefined) return GATES[gate].label;
  const known = asRecord(labels);
  const bad = !known || Object.entries(known).some(([k, v]) => !["design", "review"].includes(k) || typeof v !== "string" || v.trim() === "");
  if (bad) throw refuse("CONFIG_INVALID", `"waiveLabels" in ${file} is not usable.`, 'Write "waiveLabels": { "design": "design-waived", "review": "review-waived" } or remove it.');
  return asString(known[gate]) || GATES[gate].label;
}

// --- the pull request ---

export interface PrFacts {
  head: string;
  /** How many files it changes. */
  count: number;
  labels: string[];
  /** The commit of the branch it goes into, as GitHub had it at the last push. */
  base: string;
}

export function apiPath(i: { pr: string; repo?: string }, kind: "pulls" | "issues"): string {
  return `repos/${i.repo ?? "{owner}/{repo}"}/${kind}/${i.pr}`;
}

function parsePr(raw: unknown): PrFacts | null {
  const pr = asRecord(raw);
  const head = asString(asRecord(pr?.head)?.sha);
  if (!pr || !/^[0-9a-f]{40}$/.test(head) || typeof pr.changed_files !== "number") return null;
  const labels = Array.isArray(pr.labels) ? pr.labels.map((l) => asString(asRecord(l)?.name)) : [];
  return { head, count: pr.changed_files, labels, base: asString(asRecord(pr.base)?.sha) };
}

export async function readPr(i: { pr: string; repo?: string }, d: GateDeps): Promise<PrFacts> {
  return ghJson(d.gh, ["api", apiPath(i, "pulls")], parsePr, `reading pull request ${i.pr}`, d.sleep);
}

/** The pull request as GitHub has it now, refused when its head is no longer the one being merged. */
export async function readPrAt(i: GateInput, d: GateDeps): Promise<PrFacts> {
  const pr = await readPr(i, d);
  if (sameCommit(pr.head, i.head)) return pr;
  throw refuse("HEAD_MOVED", `The head moved: pull request ${i.pr} is now at ${pr.head}, not ${i.head}.`, "Review the new commits, then run the command again.");
}

// --- waivers ---

export interface Waiver {
  gate: GateName;
  head: string;
  /** The day the human gave the instruction. */
  date: string;
  quote: string;
  by: string;
}

export function waiverComment(w: Omit<Waiver, "by">): string {
  const quote = w.quote.trim().split(/\r?\n/).map((l) => `> ${l}`).join("\n");
  return `<!-- crew-waiver gate=${w.gate} head=${w.head} date=${w.date} -->\nThe ${GATES[w.gate].what} is waived for ${w.head} only, on the human's instruction of ${w.date}:\n\n${quote}`;
}

/** GitHub's word for an account that belongs to the repository, or an app installed on it. */
const INSIDERS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

/** The waivers among a pull request's comments (`gh api --paginate --slurp`: a list of pages). */
function parseWaivers(raw: unknown): Waiver[] | null {
  if (!Array.isArray(raw)) return null;
  const found: Waiver[] = [];
  for (const item of raw.flat()) {
    const comment = asRecord(item);
    const user = asRecord(comment?.user);
    const body = asString(comment?.body);
    const m = /^<!-- crew-waiver gate=(\w+) head=([0-9a-f]{40}) date=(\d{4}-\d{2}-\d{2}) -->\r?\n/.exec(body);
    const quote = body.split(/\r?\n/).filter((l) => l.startsWith("> ")).map((l) => l.slice(2)).join(" ").trim();
    const insider = INSIDERS.has(asString(comment?.author_association)) || asString(user?.type) === "Bot";
    if (!m || !quote || !insider) continue;
    found.push({ gate: m[1] as GateName, head: m[2] ?? "", date: m[3] ?? "", quote, by: asString(user?.login) });
  }
  return found;
}

export async function readWaivers(i: { pr: string; repo?: string }, gate: GateName, d: GateDeps): Promise<Waiver[]> {
  const args = ["api", `${apiPath(i, "issues")}/comments?per_page=100`, "--paginate", "--slurp"];
  const all = await ghJson(d.gh, args, parseWaivers, `reading the waivers on pull request ${i.pr}`, d.sleep);
  return all.filter((w) => w.gate === gate);
}

// --- the recorded jobs ---

export function hasRole(role: string, gate: GateName): boolean {
  return role === GATES[gate].role || role.startsWith(`${GATES[gate].role}-`);
}

interface Seen {
  state: string;
  /** The commit the runner checked out, with why it does not count when the job moved or changed it. */
  head: string;
  report: string;
}

/** A finished job as recorded. A remote job is asked for on the machine that ran it, through `status` and `result`. */
export function look(root: string, job: JobRecord, rule: GateRule): Seen {
  if (job.remotePath === null) {
    return { state: job.status, head: `${job.head ?? "none recorded"}${job.headProblem ? ` (${job.headProblem})` : ""}`, report: job.resultText ?? "" };
  }
  const ask = (command: string): string => {
    const p = Bun.spawnSync([process.execPath, CREW_TS, command, job.id], { cwd: root, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: REMOTE_STEP_MS });
    if (p.exitCode === 0) return p.stdout.toString();
    const why = p.stderr.toString().trim() || `exit ${p.exitCode ?? "on a timeout"}`;
    throw refuse(`${rule.code}_UNREADABLE`, `The ${rule.what} ${job.id} cannot be read from ${job.machine}: ${why}.`, `Run \`${RUNNER_CMD} ${command} ${job.id}\`, fix what it says, then run the command again.`);
  };
  const status = ask("status");
  const state = /^Status: (\S+)$/m.exec(status)?.[1] ?? "unknown";
  return { state, head: /^Head: (.*)$/m.exec(status)?.[1] ?? "none recorded", report: state === "done" ? ask("result") : "" };
}

export function assertRecordsReadable(root: string, gate: GateName): void {
  if (!existsSync(jobsDir(root))) return;
  for (const name of readdirSync(jobsDir(root))) {
    const id = name.replace(/\.json$/, "");
    if (id === name || !hasRole(id, gate) || !isValidJobId(id)) continue;
    const job = readJob(root, id);
    if (!job || typeof job.role !== "string" || typeof job.start !== "string") {
      throw refuse(`${GATES[gate].code}_UNREADABLE`, `The record of ${GATES[gate].what} ${id} cannot be read.`, `Look at ${join(jobsDir(root), name)}; remove it if it is broken, then run a fresh ${GATES[gate].what}.`);
    }
  }
}

/** The line of a report that counts: "Verdict: PASS <sha>", the first line, and nothing after the sha. */
export function readVerdict(report: string): { pass: boolean; sha: string } | null {
  const first = (report.trimStart().split(/\r?\n/, 1)[0] ?? "").replace(/[*`]/g, "").trim();
  const m = /^Verdict:\s*(PASS|FAIL)\s+([0-9a-f]{40})\.?$/i.exec(first);
  return m ? { pass: m[1]?.toUpperCase() === "PASS", sha: (m[2] ?? "").toLowerCase() } : null;
}

/** The job whose PASS lets `head` merge: the newest one of the gate's role that finished. Throws when there is none. */
function passingJob(gate: GateName, root: string, i: GateInput, need: string, brief: string): JobRecord {
  const rule = GATES[gate];
  const again = `Write a brief from roles/${rule.role}.md${brief}, fetch the commit on the machine that runs the role (\`git fetch origin pull/${i.pr}/head\`), then run \`${RUNNER_CMD} run --role ${rule.role} --brief <brief> --branch ${i.head}\` and this command again.`;
  assertRecordsReadable(root, gate);
  const all = listJobs(root).filter((j) => hasRole(j.role, gate));
  for (const job of all.filter((j) => j.head === i.head)) {
    const { state, head, report } = look(root, job, rule);
    if (state === "running") {
      throw refuse(`${rule.code}_RUNNING`, `The ${rule.what} ${job.id} of ${i.head} is still running.`, `Run \`${RUNNER_CMD} wait ${job.id}\`, then run the command again.`);
    }
    if (state !== "done") continue; // failed, canceled or timed out: it gave no verdict
    const verdict = readVerdict(report);
    const problem =
      head !== i.head ? `it did not judge ${i.head} as pushed (${head})`
      : !verdict ? 'its first line is not "Verdict: PASS <full sha>" or "Verdict: FAIL <full sha>"'
      : verdict.sha !== i.head ? `it names commit ${verdict.sha}, not ${i.head}`
      : "";
    if (problem) throw refuse(`${rule.code}_NOT_COUNTED`, `The ${rule.what} ${job.id} does not count: ${problem}.`, again);
    if (!verdict?.pass) {
      throw refuse(`${rule.code}_FAILED`, `The ${rule.what} ${job.id} says FAIL for ${i.head}.`, `Read \`${RUNNER_CMD} result ${job.id}\`, have the findings fixed, push, then run a ${rule.what} of the new head.`);
    }
    return job;
  }
  const last = all.find((j) => j.head);
  const stale = last?.head ? ` The latest ${rule.what} (${last.id}) was of ${last.head.slice(0, 12)}; a new push needs a new one.` : "";
  throw refuse(`${rule.code}_MISSING`, `${need}, and ${root} has no finished ${rule.what} of ${i.head}.${stale}`, again);
}

/** The words of a PASS that was given to a change over the size limit. */
function overLimit(size: JobRecord["size"]): string {
  return size?.ownerOk === undefined ? "" : ` It was over the size limit: ${describeSize(size)}.`;
}

/**
 * The gate's decision for this head: a recorded PASS, else one of an earlier head with the same change, else a waiver, else the refusal (exit 3). `need` says why this
 * pull request needs it; `meets` which files brought in by a merge need a new look; `brief` is what the brief must name.
 */
export async function passOrWaiver(gate: GateName, root: string, i: GateInput, d: GateDeps, need: string, meets: Meets, brief = ""): Promise<GateOutcome> {
  const { what } = GATES[gate];
  let refusal: CrewCliError;
  try {
    const { id, size } = passingJob(gate, root, i, need, brief);
    return { by: "own", waived: overLimit(size) !== "", note: `The ${what} ${id} says PASS for ${i.head}.${overLimit(size)}` };
  } catch (err) {
    if (!(err instanceof CrewCliError)) throw err;
    refusal = err;
  }
  const label = waiveLabel(root, gate);
  const pr = await readPrAt(i, d);
  if (refusal.code === `${GATES[gate].code}_MISSING`) {
    const earlier = earlierPass(gate, root, i.head, pr.base, meets);
    if ("job" in earlier) return { waived: true, carried: earlier.job.id, note: `The ${what} ${earlier.job.id} says PASS for ${earlier.job.head}. ${earlier.note}${overLimit(earlier.job.size)}` };
    if (earlier.why) refusal = refuse(refusal.code, `${refusal.message.replace(/( The latest .* needs a new one\.)? Nothing was merged\.$/, "")} ${earlier.why}`, refusal.fix);
  }
  if (!pr.labels.includes(label)) throw refusal;
  const waiver = (await readWaivers(i, gate, d)).find((w) => w.head === i.head);
  if (waiver) return { by: "waiver", waived: true, note: `The ${what} is WAIVED for ${i.head} on the human's instruction of ${waiver.date} (recorded by ${waiver.by}): "${waiver.quote}"` };
  throw refuse(refusal.code, `${refusal.message.replace(/ Nothing was merged\.$/, "")} The label "${label}" is on the pull request, but no waiver comment is for this head: a waiver counts for one head only.`, refusal.fix);
}

/** Every pull request needs a passed code review of the head being merged, whatever the project's settings say. */
export async function reviewGate(i: GateInput, d: GateDeps): Promise<GateOutcome> {
  let root: string;
  try {
    root = getRepoRoot(process.cwd());
  } catch {
    throw refuse("REVIEW_UNREADABLE", "This folder is not in a git repository, so there are no recorded reviews to read.", "Run the command in the project's repo, in the folder its review jobs were started from.");
  }
  return passOrWaiver("review", root, i, d, `Pull request ${i.pr} needs a passed code review`, besideOwn);
}
