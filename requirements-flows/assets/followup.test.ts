// Runs followup.ts against a fake `gh` and checks what a person sees: the lines listed and the exit code.
import { afterAll, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'followup-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const answers: Record<string, object> = {
  5: { state: 'closed', closed_at: '2026-12-14T10:00:00Z', state_reason: 'completed', title: 'Retry loses the stopped state' },
  6: { state: 'closed', closed_at: '2026-12-14T10:00:00Z', state_reason: 'completed', title: 'Already handled' },
  7: { state: 'open', closed_at: null, state_reason: null, title: 'Still open' },
  8: { state: 'closed', closed_at: '2026-12-15T09:00:00Z', state_reason: null, title: 'Fix the share card', pull_request: { merged_at: '2026-12-15T09:00:00Z' } },
  9: { state: 'closed', closed_at: '2026-11-01T09:00:00Z', state_reason: 'not_planned', title: 'Old idea' },
};
const bin = join(dir, 'bin');
Bun.spawnSync(['mkdir', bin]);
writeFileSync(join(dir, 'answers.json'), JSON.stringify(answers));
writeFileSync(join(bin, 'gh'), `#!/usr/bin/env bash
n="\${2##*/}"
[ "$n" = 404 ] && { echo "HTTP 404: Not Found" >&2; exit 1; }
bun -e "process.stdout.write(JSON.stringify(require('${join(dir, 'answers.json')}')[process.argv[1]]))" "$n"
`);
chmodSync(join(bin, 'gh'), 0o755);

writeFileSync(join(dir, 'flows.html'), `<table>
<tr id="retry--8" class="case" data-status="gap"><td>Retry isn&#39;t kept</td><td><a href="https://github.com/o/r/issues/5">#5</a></td></tr>
<tr id="done--1" class="case" data-status="handled"><td><a href="https://github.com/o/r/issues/6">#6</a></td></tr>
<tr id="open--2" class="case" data-status="gap"><td>#7</td></tr>
<tr id="old--3" class="case" data-status="question"><td>#9</td></tr>
</table>`);
writeFileSync(join(dir, 'results.json'), JSON.stringify([
  { step: 'J1.7', status: 'blocked', note: 'Needs https://github.com/o/r/pull/8' },
  { step: 'J1.8', status: 'pass', note: 'Fixed by #5' },
]));

function run(...args: string[]) {
  const r = Bun.spawnSync(['bun', join(import.meta.dir, 'followup.ts'), ...args], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, stdout: 'pipe', stderr: 'pipe',
  });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}

test('lists open items whose issue closed or whose pull request merged, and nothing else', () => {
  const r = run('--repo', 'o/r', join(dir, 'flows.html'), join(dir, 'results.json'));
  expect(r.code).toBe(0);
  expect(r.out).toContain('3 to follow up:');
  expect(r.out).toContain('flows.html  retry--8 (gap): #5 closed (completed) 2026-12-14: Retry loses the stopped state');
  expect(r.out).toContain('flows.html  old--3 (question): #9 closed (not planned) 2026-11-01: Old idea');
  expect(r.out).toContain('results.json  J1.7 (blocked): PR #8 merged 2026-12-15: Fix the share card');
  expect(r.out).not.toContain('done--1');
  expect(r.out).not.toContain('open--2');
  expect(r.out).not.toContain('J1.8');
});

test('--since leaves out what closed before the date, and --check exits 1 when something is due', () => {
  const r = run('--repo', 'o/r', '--since', '2026-12-01', '--check', join(dir, 'flows.html'));
  expect(r.code).toBe(1);
  expect(r.out).toContain('1 to follow up:');
  expect(r.out).not.toContain('old--3');
});

test('nothing due says so and exits 0 even with --check', () => {
  writeFileSync(join(dir, 'quiet.html'), '<tr id="a" data-status="gap"><td>#7</td></tr>');
  const r = run('--repo', 'o/r', '--check', join(dir, 'quiet.html'));
  expect(r.code).toBe(0);
  expect(r.out).toContain('Nothing to follow up: 1 open items checked');
});

test('a GitHub error stops with a fix, and a missing repo shows the usage', () => {
  writeFileSync(join(dir, 'missing.html'), '<tr id="a" data-status="gap"><td>#404</td></tr>');
  const r = run('--repo', 'o/r', join(dir, 'missing.html'));
  expect(r.code).toBe(2);
  expect(r.err).toContain('github_unavailable');
  expect(r.err).toContain('fix: Run `gh auth status`');
  const u = run(join(dir, 'flows.html'));
  expect(u.code).toBe(2);
  expect(u.err).toContain('usage');
});

function hook(command: string, config: string) {
  const r = Bun.spawnSync(['bun', join(import.meta.dir, 'followup-hook.ts')], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, REQUIREMENTS_FLOWS_CONFIG: config },
    stdin: Buffer.from(JSON.stringify({ tool_name: 'Bash', tool_input: { command } })), stdout: 'pipe', stderr: 'pipe',
  });
  return { code: r.exitCode, out: r.stdout.toString() };
}

test('the hook hands the list to Claude after a merge, for the merged repo only, and stays quiet otherwise', () => {
  const config = join(dir, 'config.json');
  writeFileSync(config, JSON.stringify([
    { repo: 'o/r', files: [join(dir, 'flows.html')] },
    { repo: 'o/other', files: [join(dir, 'flows.html')] },
  ]));
  const merged = hook('gh pr merge 12 -R o/r --squash', config);
  expect(merged.code).toBe(0);
  const ctx = JSON.parse(merged.out).hookSpecificOutput;
  expect(ctx.hookEventName).toBe('PostToolUse');
  expect(ctx.additionalContext).toContain('o/r:');
  expect(ctx.additionalContext).toContain('retry--8 (gap): #5 closed');
  expect(ctx.additionalContext).not.toContain('o/other:');
  expect(hook('gh pr view 12 -R o/r', config).out).toBe('');
  expect(hook('gh pr merge 12', join(dir, 'no-config.json')).out).toBe('');
});

test('the hook names a missing page file instead of failing', () => {
  const config = join(dir, 'config2.json');
  writeFileSync(config, JSON.stringify([{ repo: 'o/r', files: [join(dir, 'gone.html')] }]));
  const r = hook('gh pr merge 3 --repo o/r', config);
  expect(r.code).toBe(0);
  expect(JSON.parse(r.out).hookSpecificOutput.additionalContext).toContain('missing page files');
});
