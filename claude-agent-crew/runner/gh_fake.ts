// Test helper: a fake `gh` on PATH that records what it was asked and answers from files.
// Not a test file and not used by the runner.

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const CREW_TS = resolve(import.meta.dir, "crew.ts");

// The key of a call is its first two words ("pr view", "run list"), or "api <path>" for `gh api`.
// Answer number N of a key comes from "<key>.N", else from the key's default answer.
const SCRIPT = `#!/usr/bin/env bash
dir="$FAKE_GH_DIR"
printf '%s\\n' "$*" >> "$dir/calls.log"
key="$1 $2"
slug=$(printf '%s' "$key" | tr -c 'A-Za-z0-9' '_')
n=$(cat "$dir/$slug.count" 2>/dev/null || echo 0)
n=$((n + 1))
echo "$n" > "$dir/$slug.count"
file="$dir/$slug.$n"
[ -f "$file" ] || file="$dir/$slug"
if [ ! -f "$file" ]; then
  echo "fake gh: no answer for: $key" >&2
  exit 1
fi
[ -f "$file.err" ] && cat "$file.err" >&2
cat "$file"
[ -f "$file.exit" ] && exit "$(cat "$file.exit")"
exit 0
`;

export interface FakeGh {
  dir: string;
  env: Record<string, string>;
  /** Sets the answer for a call key; `nth` (from 1) answers only that call, otherwise every call without its own. */
  reply(key: string, body: unknown, opts?: { nth?: number; exit?: number; stderr?: string }): void;
  calls(): string[];
  run(args: string[], extraEnv?: Record<string, string>): { exitCode: number; stdout: string; stderr: string };
  remove(): void;
}

export function makeFakeGh(): FakeGh {
  const dir = mkdtempSync(join(tmpdir(), "crew-gh-"));
  const binDir = join(dir, "bin");
  mkdirSync(binDir);
  writeFileSync(join(binDir, "gh"), SCRIPT, "utf8");
  chmodSync(join(binDir, "gh"), 0o755);
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    PATH: `${binDir}:${process.env.PATH ?? ""}`,
    FAKE_GH_DIR: dir,
    CREW_POLL_MS: "10",
    CREW_GH_RETRY_MS: "5",
    CREW_MISSING_GRACE_MS: "0",
  };
  delete env.CREW_JOB; // these tests may themselves run inside a crew job
  return {
    dir,
    env,
    reply(key, body, opts = {}) {
      const slug = key.replace(/[^A-Za-z0-9]/g, "_");
      const file = join(dir, opts.nth === undefined ? slug : `${slug}.${opts.nth}`);
      writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body), "utf8");
      if (opts.exit !== undefined) writeFileSync(`${file}.exit`, String(opts.exit), "utf8");
      if (opts.stderr !== undefined) writeFileSync(`${file}.err`, `${opts.stderr}\n`, "utf8");
    },
    calls() {
      const log = join(dir, "calls.log");
      return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
    },
    run(args, extraEnv = {}) {
      const proc = Bun.spawnSync([process.execPath, CREW_TS, ...args], {
        cwd: dir,
        env: { ...env, ...extraEnv },
        stdout: "pipe",
        stderr: "pipe",
      });
      return { exitCode: proc.exitCode ?? 1, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
    },
    remove() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
