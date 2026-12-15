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
[ "$1" = repo ] && { case "$PWD" in *other*) echo other/repo;; *) echo o/r;; esac; exit 0; }
[ "$n" = 404 ] && { echo "HTTP 404: Not Found" >&2; exit 1; }
[ "$n" = 402 ] && { echo "<html>busy</html>"; exit 0; }
[ "$n" = 401 ] && { echo "HTTP 401: Bad credentials" >&2; exit 1; }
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
  writeFileSync(join(dir, 'missing.html'), '<tr id="a" data-status="gap"><td>#401</td></tr>');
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

test('the hook hands the list to Claude after a merge, for every configured repo, and stays quiet otherwise', () => {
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
  expect(ctx.additionalContext).toContain('o/other:');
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

test('a hex colour, an in-page anchor, an entity or a link to another repo is not read as an issue', () => {
  writeFileSync(join(dir, 'noise.html'), `<tr id="n--1" class="case" data-status="gap" style="color:#333">`
    + `<td><a href="#1-foo">jump</a> &amp;#39; <a href="https://github.com/x/y/issues/5">#5 elsewhere</a></td></tr>`);
  const r = run('--repo', 'o/r', join(dir, 'noise.html'));
  expect(r.code).toBe(0);
  expect(r.out).toContain('Nothing to follow up: 0 open items checked');
});

test('the row id is its own id, not a data-id, and a status is read in any case', () => {
  writeFileSync(join(dir, 'ids.html'), '<tr data-id="wrong" id="right--1" data-status="GAP"><td>#5</td></tr>');
  const r = run('--repo', 'o/r', join(dir, 'ids.html'));
  expect(r.out).toContain('right--1 (gap): #5 closed');
  expect(r.out).not.toContain('wrong');
});

test('an issue that does not exist is skipped with a note, and the rest is still listed', () => {
  writeFileSync(join(dir, 'mixed.html'), '<tr id="a" data-status="gap"><td>#404</td></tr><tr id="b" data-status="gap"><td>#5</td></tr>');
  const r = run('--repo', 'o/r', join(dir, 'mixed.html'));
  expect(r.code).toBe(0);
  expect(r.out).toContain('b (gap): #5 closed');
  expect(r.err).toContain('#404 was not found');
});

test('a flow file case with an issue object is read', () => {
  writeFileSync(join(dir, 'flow.json'), JSON.stringify({ group: 'g', flows: [{ id: 'f', cases: [{ id: 'f--1', status: 'gap', issue: { number: 5, severity: 'high' } }] }] }));
  expect(run('--repo', 'o/r', join(dir, 'flow.json')).out).toContain('f--1 (gap): #5 closed');
});

test('the hook ignores commands that only mention a merge, and auto-merge that has not merged yet', () => {
  const config = join(dir, 'config3.json');
  writeFileSync(config, JSON.stringify([{ repo: 'o/r', files: [join(dir, 'flows.html')] }]));
  expect(hook('echo gh pr merge 12 -R o/r', config).out).toBe('');
  expect(hook('git commit -m "gh pr merge 12 -R o/r"', config).out).toBe('');
  expect(hook('gh pr merge 12 -R o/r --auto --squash', config).out).toBe('');
  expect(hook('cd /x && gh pr merge 12 -R O/R --squash', config).out).toContain('retry--8');
});

test('a gh api merge counts, and every configured repo is checked', () => {
  const config = join(dir, 'config4.json');
  writeFileSync(config, JSON.stringify([
    { repo: 'o/r', files: [join(dir, 'flows.html')] },
    { repo: 'o/other', files: [join(dir, 'gone.html')] },
  ]));
  const out = hook('gh api -X PUT repos/o/r/pulls/12/merge', config).out;
  expect(out).toContain('retry--8');
  expect(out).toContain('o/other: missing page files');
  expect(hook('gh api repos/o/r/pulls/12', config).out).toBe('');
});

test('the hook says a config that is not a list of repos and files is wrong, and does not fail', () => {
  const config = join(dir, 'config5.json');
  writeFileSync(config, JSON.stringify({ repo: 'o/r' }));
  const r = hook('gh pr merge 3 --repo o/r', config);
  expect(r.code).toBe(0);
  expect(JSON.parse(r.out).hookSpecificOutput.additionalContext).toContain('is not a list');
});

test('gh missing or a reply that is not JSON stops with exit 2, never 1', () => {
  writeFileSync(join(dir, 'html.html'), '<tr id="a" data-status="gap"><td>#402</td></tr>');
  const bad = run('--repo', 'o/r', '--check', join(dir, 'html.html'));
  expect(bad.code).toBe(2);
  expect(bad.err).toContain('github_unavailable');
  const empty = join(dir, 'empty-bin');
  Bun.spawnSync(['mkdir', '-p', empty]);
  const r = Bun.spawnSync([process.execPath, join(import.meta.dir, 'followup.ts'), '--repo', 'o/r', '--check', join(dir, 'flows.html')], {
    env: { ...process.env, PATH: empty }, stdout: 'pipe', stderr: 'pipe',
  });
  expect(r.exitCode).toBe(2);
  expect(r.stderr.toString()).toContain('github_unavailable');
});

function hookWith(input: object, config: string, path?: string) {
  const r = Bun.spawnSync([process.execPath, join(import.meta.dir, 'followup-hook.ts')], {
    env: { ...process.env, PATH: path ?? `${bin}:${process.env.PATH}`, REQUIREMENTS_FLOWS_CONFIG: config },
    stdin: Buffer.from(JSON.stringify(input)), stdout: 'pipe', stderr: 'pipe',
  });
  return { code: r.exitCode, out: r.stdout.toString() };
}

test('the hook never fails: no gh on PATH, or a folder that does not exist', () => {
  const config = join(dir, 'config6.json');
  writeFileSync(config, JSON.stringify([{ repo: 'o/r', files: [join(dir, 'flows.html')] }]));
  const noGh = hookWith({ tool_input: { command: 'gh pr merge 12' } }, config, join(dir, 'empty-bin'));
  expect(noGh.code).toBe(0);
  const badCwd = hookWith({ cwd: '/nope/x', tool_input: { command: 'gh pr merge 12' } }, config);
  expect(badCwd.code).toBe(0);
});

test('the hook finds the repo in a pull request URL, GH_REPO, a timeout prefix or gh api placeholders', () => {
  const config = join(dir, 'config7.json');
  writeFileSync(config, JSON.stringify([{ repo: 'o/r', files: [join(dir, 'flows.html')] }]));
  for (const c of ['gh pr merge https://github.com/o/r/pull/12 --squash', 'GH_REPO=o/r gh pr merge 12', 'timeout 60 gh pr merge 12 -R o/r',
    'gh api -X PUT repos/{owner}/{repo}/pulls/12/merge']) {
    expect(hookWith({ tool_input: { command: c } }, config).out).toContain('retry--8');
  }
});

test('a merge line inside a quoted multi-line message does not set off the hook', () => {
  const config = join(dir, 'config8.json');
  writeFileSync(config, JSON.stringify([{ repo: 'o/r', files: [join(dir, 'flows.html')] }]));
  expect(hook('git commit -m "fix\ngh pr merge 12 -R o/r"', config).out).toBe('');
});

test('the hook passes on a not-found note even when nothing is due', () => {
  const config = join(dir, 'config9.json');
  writeFileSync(join(dir, 'only404.html'), '<tr id="a" data-status="gap"><td>#404</td></tr>');
  writeFileSync(config, JSON.stringify([{ repo: 'o/r', files: [join(dir, 'only404.html')] }]));
  expect(JSON.parse(hook('gh pr merge 3 -R o/r', config).out).hookSpecificOutput.additionalContext).toContain('#404 was not found');
});

test('a merge is caught whatever the repo looks like in the command; a merge inside quoted text or after an escaped quote is handled', () => {
  const config = join(dir, 'config10.json');
  writeFileSync(config, JSON.stringify([{ repo: 'o/r', files: [join(dir, 'flows.html')] }]));
  const other = join(dir, 'other');
  Bun.spawnSync(['mkdir', '-p', other]);
  for (const c of [
    'gh pr merge 5 --repo "o/r" --squash',
    'gh pr merge "https://github.com/o/r/pull/5" --squash',
    'cd "/tmp/my dir" && gh pr merge 5 --squash',
    'gh pr merge 5 --squash --body "Follows https://github.com/x/y/pull/4 and -R x/y"',
    'gh pr merge 5 -R x/y',
    "echo it\\'s; gh pr merge 5",
  ]) {
    expect(hookWith({ cwd: other, tool_input: { command: c } }, config).out).toContain('retry--8');
  }
  for (const c of ['echo "a; gh pr merge 5"', "git commit -m 'x\n\ngh pr merge 5'", 'gh pr merge 5 --auto']) {
    expect(hookWith({ cwd: other, tool_input: { command: c } }, config).out).toBe('');
  }
});

test('a merge behind a shell keyword, wrapper, subshell, path or background & still counts', () => {
  const config = join(dir, 'config11.json');
  writeFileSync(config, JSON.stringify([{ repo: 'o/r', files: [join(dir, 'flows.html')] }]));
  for (const c of [
    'gh api "repos/o/r/pulls/5/merge" -X PUT',
    "gh api -X PUT 'repos/o/r/pulls/5/merge'",
    '(gh pr merge 5)',
    'if gh pr merge 5; then echo ok; fi',
    '{ gh pr merge 5; }',
    '! gh pr merge 5',
    'time gh pr merge 5',
    'env GH_REPO=o/r gh pr merge 5',
    'command gh pr merge 5',
    '/opt/homebrew/bin/gh pr merge 5',
    'timeout -s KILL 60 gh pr merge 5',
    'out=$(gh pr merge 5)',
    'sleep 1 & gh pr merge 5',
    'gh pr merge 5 -R o/r --auto=false',
    'out="$(gh pr merge 5 --squash)"',
    'echo "$(gh pr merge 5)"',
    'gh pr -R o/r merge 5',
    'gh pr --repo o/r merge 5 --squash',
    'gh \\\n pr merge 5',
    'bash -c "gh pr merge 5"',
    'gh pr merge 5 # --auto',
    "cat > /tmp/b.md <<'EOF'\nThe user's fix\nEOF\ngh pr merge 5 --squash --body-file /tmp/b.md",
    "gh pr comment 5 --body-file - <<EOF\nI've checked it\nEOF\ngh pr merge 5 --squash",
    'for n in 701 702; do gh api -X PUT repos/o/r/pulls/$n/merge; done',
    'gh api -X PUT repos/$OWNER/$REPO/pulls/$N/merge',
    'gh api -X PUT "repos/${REPO}/pulls/5/merge"',
    "bash -lc 'gh pr merge 5 --squash'",
    'cat <<< hi\ngh pr merge 5',
    'grep -q ok <<<ok\ngh pr merge 5',
    'cat <<EOF-X\nbody\nEOF-X\ngh pr merge 5',
    'cat <<EOF\r\nx\r\nEOF\r\ngh pr merge 5',
  ]) {
    expect(hook(c, config).out).toContain('retry--8');
  }
  for (const c of ['gh pr merge 5 --auto=true', '# gh pr merge 5', 'gh pr merge 5 --auto', 'gh api repos/o/r/pulls/5', 'echo "gh api repos/o/r/pulls/5/merge"', 'gh pr view 5',
    "gh pr comment 5 --body-file - <<'EOF'\ngh pr merge 5\nEOF"]) {
    expect(hook(c, config).out).toBe('');
  }
}, 30000);
