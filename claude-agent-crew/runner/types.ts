export type JobStatus = "running" | "done" | "error" | "canceled" | "attention";

export interface CrewErrorPayload {
  code: string;
  message: string;
  fix: string;
}

export class CrewCliError extends Error {
  readonly code: string;
  readonly fix: string;
  readonly exitCode: number;

  constructor(code: string, message: string, fix: string, exitCode = 1) {
    super(message);
    this.name = "CrewCliError";
    this.code = code;
    this.fix = fix;
    this.exitCode = exitCode;
  }

  toPayload(): CrewErrorPayload {
    return {
      code: this.code,
      message: this.message,
      fix: this.fix,
    };
  }
}

export interface RoleConfig {
  worker: string;
  model?: string;
  machine?: string;
  /** The worker's agent definition to use (agy `--agent`); defaults to the role's name. */
  agent?: string;
  /** claude worker only: stop the job after this many turns (`claude --max-turns`). */
  maxTurns?: number;
  /** claude worker only: stop the job once it has spent this many US dollars (`claude --max-budget-usd`). */
  maxBudgetUsd?: number;
}

/** One rule of the skill router: a job of one of these roles that concerns one of these paths gets these skills. */
export interface SkillRoute {
  skills: string[];
  /** Role names or globs; left out means every role. */
  roles?: string[];
  /** Path globs; left out means whatever the paths. */
  paths?: string[];
}

export interface JobSkill {
  name: string;
  path: string;
  /** Git tree id of the skill's folder; null when git does not track it. */
  version: string | null;
  why: string;
}

export interface JobSkills {
  given: JobSkill[];
  /** Skills switched off with --without-skill. */
  without: string[];
  /** Skills whose SKILL.md the worker opened; null when that is not known. */
  opened: string[] | null;
}

/** The "design" setting: which files are screens, which of those are not, and the folder of the designs. */
export interface DesignSettings {
  screens: string[];
  ignore: string[];
  designs: string;
  /** The commands that build and start the screen, given to a design check. */
  run?: string[];
}

export interface JobDesign {
  files: Array<{ path: string; frame: string | null }>;
  /** The reason given with --no-design. */
  skipped: string | null;
  /** Set when no path of the job was known, so nobody could tell whether it builds a screen. */
  unknown?: true;
  /** A design check: the project's commands that build and start the screen. */
  run?: string[];
}

/** The limits the runner keeps by itself; `crew.json` may leave each of them out. */
export interface CrewLimits {
  maxChangedLines: number;
  sizeIgnore: string[];
  maxJobs: Record<string, number>;
}

export interface JobSize {
  /** Added and removed lines that count, or null when they could not be counted. */
  lines: number | null;
  limit: number;
  /** The branch it was counted from. */
  base: string | null;
  /** The commit it was counted from; absent on older records. */
  from?: string;
  /** The owner's words from --owner-ok, kept only when the change needed them. */
  ownerOk?: string;
}

/** What `crew pipeline` reads: workflow files (null: the project has none), words in the names of the test jobs, days back. */
export interface PipelineSettings { tests: string | null; deploy: string | null; testJobs: string[] | null; days: number }

/** What `crew queue` goes by: the checks that must pass before a merge, and how many pull requests may be in test at once. */
export interface QueueSettings { required: string[]; inTest: number }

export interface CrewConfig {
  roles: Record<string, RoleConfig>;
  machines?: Record<string, string>;
  paths?: Record<string, string>;
  /** Absent: the skill router is off. */
  skillRoutes?: SkillRoute[];
  design?: DesignSettings;
  limits: CrewLimits;
  pipeline: PipelineSettings;
  queue?: QueueSettings;
  /** Ignored folders and files of this project that a build makes again, on top of the usual ones: `clean` may delete them. */
  rebuilt: string[];
}

export interface UsageMetrics {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  total_cost_usd?: number;
  [key: string]: number | string | boolean | undefined;
}

export interface UsageRecord {
  jobId: string;
  role: string;
  worker: string;
  model: string | null;
  machine: string;
  timestamp: string;
  usage: UsageMetrics;
  /** The next three only when the skill router is on. */
  skills?: { given: Array<{ name: string; version: string | null }>; without: string[]; opened: string[] | null };
  turns?: number | null;
  result?: JobStatus;
}

export interface JobRecord {
  id: string;
  role: string;
  worker: string;
  /** The agent definition the worker runs; absent on older records (then the role name). */
  agent?: string;
  /** Caps copied from the role when the job started (claude worker only). */
  maxTurns?: number;
  maxBudgetUsd?: number;
  model: string | null;
  machine: string;
  machineTarget: string;
  remotePath: string | null;
  branch: string | null;
  /** The commit the runner checked out for the job; absent on older records. */
  head?: string | null;
  /** Read-only jobs: why the finished job did not judge `head` as it is; null when it did. */
  headProblem?: string | null;
  worktree: string;
  briefFile: string;
  pid: number | null;
  start: string;
  end: string | null;
  exit: number | null;
  status: JobStatus;
  conversationId: string | null;
  continuedFrom: string | null;
  logFile: string;
  stdoutFile: string;
  /** Absent when the skill router is off. */
  skills?: JobSkills;
  /** Absent when nothing asked for a design. */
  design?: JobDesign;
  /** The reason given with --new-approach: what changed after failed reviews. */
  newApproach?: string;
  /** What the worker said it cost, in US dollars; absent when it did not say. */
  costUsd?: number;
  /** A code review or design check: the branch it is of, written down when it started; absent when that was not known. */
  reviewOf?: string;
  /** From --base: the open branch this one stands on. */
  base?: string;
  /** A code review or design check: how big the change was when it started. */
  size?: JobSize;
  /** A review on another machine: the first line of its report, kept once this machine has seen it. */
  verdict?: string;
  resultText: string | null;
  error: CrewErrorPayload | null;
}
