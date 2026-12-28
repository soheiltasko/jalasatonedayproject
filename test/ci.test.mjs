import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, readdirSync, statSync, rmSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { load as yamlLoad } from 'js-yaml';

// Repo-level tests for the CI definition.
//
// WHY THIS FILE EXISTS: the first run of .github/workflows/ci.yml failed at GitHub's
// workflow-validation stage (0 jobs were created) — an empty `with:` block left behind when
// a `components: rustfmt` line was deleted, plus a step name whose plain scalar contained
// ": ". Neither was caught by any of the 93 workspace tests. These tests make that class of
// mistake fail locally instead.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WF_PATH = path.join(ROOT, '.github/workflows/ci.yml');
const raw = readFileSync(WF_PATH, 'utf8');
const wf = yamlLoad(raw);

const jobs = Object.entries(wf?.jobs ?? {});

// Workspace dependency graph (mirrors the `dependencies` fields; kept literal so a typo in
// package.json fails this test instead of silently reordering CI).
const DEPENDS_ON = {
  'packages/transcript-engine': ['packages/contracts'],
  'packages/export': ['packages/contracts'],
  'packages/ai-adapters': ['packages/contracts'],
  'services/api': ['packages/contracts', 'packages/ai-adapters', 'packages/export', 'packages/transcript-engine'],
  'apps/web': ['packages/contracts', 'packages/ai-adapters', 'packages/export', 'packages/transcript-engine', 'packages/design-tokens'],
};
const allSteps = jobs.flatMap(([name, j]) =>
  (j.steps ?? []).map((s) => ({ job: name, ...s })),
);

const pkgCache = new Map();
function pkg(pkgDir) {
  if (!pkgCache.has(pkgDir)) {
    const file = path.join(ROOT, pkgDir, 'package.json');
    assert.ok(existsFile(file), `missing ${pkgDir}/package.json`);
    pkgCache.set(pkgDir, JSON.parse(readFileSync(file, 'utf8')));
  }
  return pkgCache.get(pkgDir);
}
function existsFile(f) {
  try {
    readFileSync(f);
    return true;
  } catch {
    return false;
  }
}
function listDirs(dir) {
  return readdirSync(dir).filter((d) => statSync(path.join(dir, d)).isDirectory());
}
function workspaceDirFor(pkgName) {
  for (const pattern of ['packages', 'apps', 'services']) {
    for (const dir of listDirs(path.join(ROOT, pattern))) {
      const p = pkg(`${pattern}/${dir}`);
      if (p.name === pkgName) return `${pattern}/${dir}`;
    }
  }
  return null;
}

test('ci workflow exists and is valid YAML', () => {
  assert.ok(existsFile(WF_PATH), '.github/workflows/ci.yml must be committed');
  assert.ok(jobs.length >= 3, `expected >=3 jobs, got ${jobs.length}`);
  assert.deepEqual(
    jobs.map(([n]) => n).sort(),
    ['android', 'desktop', 'web'],
    'the three documented jobs must be present',
  );
});

test('no empty mapping keys (the bug that broke the first run)', () => {
  const offenders = [];
  raw.split('\n').forEach((line, i) => {
    if (/^\s*(with|run|env|steps|jobs|if):\s*$/.test(line) && !['if:'].includes(line.trim())) {
      // `pull_request:`-style keys are legal at trigger level; inside steps these are bugs.
      if (/^\s+with:\s*$/.test(line)) {
        const next = raw.split('\n')[i + 1] ?? '';
        const indent = line.length - line.trimStart().length;
        const nextIndent = next.length - next.trimStart().length;
        if (!next.trim() || nextIndent <= indent) offenders.push(`line ${i + 1}: ${line}`);
      }
    }
  });
  for (const s of allSteps) {
    if ('with' in s && (s.with === null || s.with === undefined)) {
      offenders.push(`${s.job}/${s.name ?? s.uses}: empty "with:"`);
    }
    assert.ok(s.uses || s.run, `${s.job}: step without uses|run`);
    assert.notEqual(s.run, null, `${s.job}: step with empty run`);
  }
  assert.deepEqual(offenders, [], `workflow has empty mapping keys: ${offenders.join(' | ')}`);
});

test('every action is version-pinned and jobs have a timeout', () => {
  for (const s of allSteps.filter((x) => x.uses)) {
    const [, ref] = s.uses.split('@');
    assert.ok(ref, `unpinned action: ${s.uses}`);
    assert.match(ref, /^(v\d+|stable|\d+(\.\d+)*)$/, `non-pinned ref: ${s.uses}`);
  }
  for (const [name, j] of jobs) {
    assert.ok(j['runs-on'], `${name}: no runs-on`);
    assert.ok(Number(j['timeout-minutes']) > 0, `${name}: missing timeout-minutes`);
  }
});

test('CI permissions are read-only and triggers cover push/PR/manual', () => {
  assert.equal(wf.permissions?.contents, 'read');
  // YAML 1.1 resolves the bare key `on:` to boolean true, so check both spellings, and note
  // that valueless triggers (`pull_request:`) parse to null - assert on key presence.
  const on = wf.on ?? wf[true];
  assert.ok(on && typeof on === 'object', 'workflow has no `on:` block');
  for (const trigger of ['push', 'pull_request', 'workflow_dispatch']) {
    assert.ok(trigger in on, `missing trigger: ${trigger}`);
  }
  assert.ok(Array.isArray(on.push.branches) && on.push.branches.length >= 2, 'push branches must include main + arena/**');
});

test('every npm script referenced by CI actually exists', () => {
  const refs = [];
  for (const s of allSteps.filter((x) => x.run)) {
    for (const m of String(s.run).matchAll(/npm run ([a-zA-Z0-9:_-]+)(?:\s+--?w(?:orkspace)?\s+(\S+))?/g)) {
      refs.push({ script: m[1], workspace: m[2] ?? null });
    }
  }
  assert.ok(refs.length >= 6, 'expected the workflow to call npm scripts');
  const root = pkg('.');
  for (const r of refs) {
    let target = root;
    if (r.workspace) {
      const dir = workspaceDirFor(r.workspace);
      assert.ok(dir, `unknown workspace ${r.workspace} referenced in CI`);
      target = pkg(dir);
    }
    assert.ok(
      target.scripts?.[r.script],
      `npm run ${r.script} not defined for ${r.workspace ?? 'root'}`,
    );
  }
});

test('jobs install from the lockfile at the repo root (npm workspaces)', () => {
  for (const [name, j] of jobs) {
    const installs = (j.steps ?? [])
      .filter((s) => s.run && /npm (ci|install)/.test(String(s.run)))
      .map((s) => String(s.run).trim());
    assert.ok(installs.length >= 1, `${name}: job installs nothing, yet runs npm scripts`);
    for (const line of installs) {
      assert.match(line, /^npm ci --no-audit --no-fund$/, `${name}: must use root npm ci, got: ${line}`);
      assert.ok(!/-w|--workspace/.test(line), `${name}: per-workspace npm ci breaks workspaces`);
    }
    assert.ok(!(j['defaults']?.['run']?.['shell'] === 'pwsh'), `${name}: windows shell must be bash for these steps`);
  }
});

test('android job installs a gradle distribution (runner images have none, wrapper is uncommitted)', () => {
  const uses = wf.jobs.android.steps.map((s) => s.uses ?? '');
  assert.ok(
    uses.some((u) => /gradle\/actions\/setup-gradle/.test(u)),
    'CI must pin a Gradle distribution: ubuntu-24.04 images ship no standalone gradle and apps/android/gradle/wrapper is not committed',
  );
  const gradleVer = wf.jobs.android.steps.find((s) => /setup-gradle/.test(s.uses ?? ''))?.with?.['gradle-version'];
  assert.equal(String(gradleVer), '8.7', 'CI gradle must match docs/BUILD-ANDROID.md');
  const runs = wf.jobs.android.steps.map((s) => String(s.run ?? ''));
  assert.ok(!runs.some((r) => r.includes('./gradlew')), 'no ./gradlew before a wrapper exists');
  assert.ok(runs.some((r) => /gradle :app:testDebugUnitTest/.test(r)), 'kotlin unit tests must run');
});

test('cargo and gradle failures are surfaced through ci-report.sh, and the exit code survives', () => {
  for (const job of ['desktop', 'android']) {
    const runs = wf.jobs[job].steps.map((s) => String(s.run ?? '')).join('\n');
    assert.match(runs, /scripts\/ci-report\.sh/, `${job}: must annotate compiler diagnostics (runner logs are not fetchable from here)`);
    assert.match(runs, /status=\$\?/, `${job}: must capture the tool exit code before annotating`);
    assert.match(runs, /exit \$status/, `${job}: must fail the step with the tool exit code`);
    assert.ok(/> ?\/tmp\//.test(runs), `${job}: must write the tool output to a log file`);
  }
  // rustc colours its diagnostics; a naive `grep '^error'` matched nothing in run 52372139548.
  assert.match(wf.jobs.desktop.steps.map((s) => String(s.run ?? '')).join('\n'), /--color never/);
  assert.match(wf.jobs.android.steps.map((s) => String(s.run ?? '')).join('\n'), /--console=plain/);
});

test('scripts/ci-report.sh turns ANSI compiler output into safe annotations', () => {
  const script = readFileSync(path.join(ROOT, 'scripts/ci-report.sh'), 'utf8');
  assert.match(script, /^#!\/usr\/bin\/env bash/, 'needs a bash shebang (also runs under Git Bash on Windows)');
  assert.ok(script.includes('x1b'), 'must strip ANSI colour escapes');
  assert.ok(script.includes('sub(/^:+/,"",line)'), 'must neutralise a leading :: so logs cannot forge workflow commands');
  const log = path.join(tmpdir(), `ci-report-${process.pid}.log`);
  writeFileSync(log, [
    'warning: unused import',
    '\u001b[1m\u001b[38;5;9merror[E0432]\u001b[0m: unresolved import `windows::Win32::X`',
    '  --> src\\audio\\wasapi.rs:120:9',
    '::error::forged-command-should-not-survive',
    'error: aborting due to 7 previous errors',
    'test result: FAILED. 37 passed; 7 failed',
  ].join('\n'));
  const out = execFileSync('bash', [path.join(ROOT, 'scripts/ci-report.sh'), 'cargo', log, '^error'], { encoding: 'utf8' });
  const lines = out.split('\n').filter(Boolean);
  assert.ok(lines.some((l) => l.startsWith('::error::cargo|') && l.includes('E0432')), 'rustc error must become an annotation');
  assert.ok(lines.some((l) => l.includes('windows::Win32::X')), 'colons inside the message must survive');
  assert.ok(!/^::error::forged/m.test(out), 'a leading :: in the log must not be emitted verbatim');
  assert.ok(lines.some((l) => l.includes('test result: FAILED')), 'the summary line must be reported');
  assert.ok(lines.some((l) => l.startsWith('::notice::cargo tail|')), 'a log tail must always be reported');
  rmSync(log);
});

test('failing native jobs publish their compiler log through git (runner logs are unreachable)', () => {
  for (const job of ['desktop', 'android']) {
    const step = wf.jobs[job].steps.find((x) => /Commit .*diagnostics/.test(String(x.name ?? '')));
    assert.ok(step, `${job}: needs a diagnostics step`);
    assert.equal(step.if, 'failure()', `${job}: diagnostics must only run on failure`);
    assert.match(String(step.run), /scripts\/ci-log\.sh/, `${job}: must use scripts/ci-log.sh`);
    assert.equal(wf.jobs[job].permissions?.contents, 'write', `${job}: needs contents:write to publish ci-logs/`);
  }
  // the always-green job must stay read-only
  assert.equal(wf.jobs.web.permissions, undefined);
  assert.equal(wf.permissions.contents, 'read');
});

test('scripts/ci-log.sh commits a sanitized log and cannot loop CI', () => {
  const script = readFileSync(path.join(ROOT, 'scripts/ci-log.sh'), 'utf8');
  assert.ok(script.includes('[skip ci]'), 'the commit must not re-trigger CI');
  assert.ok(script.includes('x1b'), 'ANSI colours must be stripped');
  assert.ok(/git push[^\n]*\|\|/.test(script), 'a rejected push must not fail the job');
  assert.ok(script.includes('tail -400'), 'the log must be bounded');
  assert.ok(script.includes('git add -f'), 'ci-logs/ must survive any ignore rule');

  // functional: real git repo, real push to a local remote
  const work = mkdtempSync(path.join(tmpdir(), 'milog-'));
  const remote = path.join(work, 'remote.git');
  const clone = path.join(work, 'clone');
  execFileSync('git', ['init', '-q', '--bare', remote]);
  execFileSync('git', ['clone', '-q', remote, clone]);
  execFileSync('git', ['-C', clone, 'config', 'user.email', 't@example.com']);
  execFileSync('git', ['-C', clone, 'config', 'user.name', 'test']);
  writeFileSync(path.join(clone, 'seed.txt'), 'seed\n');
  execFileSync('git', ['-C', clone, 'checkout', '-qb', 'arena/log-test']);
  execFileSync('git', ['-C', clone, 'add', '-A']);
  execFileSync('git', ['-C', clone, 'commit', '-qm', 'init']);
  execFileSync('git', ['-C', clone, 'push', '-q', 'origin', 'arena/log-test']);
  const log = path.join(work, 'cargo.log');
  writeFileSync(log, 'warning: unused\n\u001b[31merror[E0432]\u001b[0m: unresolved import\n  --> src/lib.rs:3:9\ntest result: FAILED. 40 passed; 4 failed\n');
  const out = execFileSync('bash', [path.join(ROOT, 'scripts/ci-log.sh'), 'desktop', log, 'cargo test --lib'], {
    cwd: clone,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_RUN_ID: '42', GITHUB_SHA: 'abc', GITHUB_REF_NAME: 'arena/log-test' },
  });
  const committed = readFileSync(path.join(clone, 'ci-logs', 'desktop.md'), 'utf8');
  assert.match(committed, /# CI desktop: cargo test --lib/);
  assert.match(committed, /run: `42`/);
  assert.match(committed, /error\[E0432\]: unresolved import/);
  assert.ok(!committed.includes('\u001b['), 'no ANSI escapes may reach the committed log');
  const tip = execFileSync('git', ['-C', clone, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  execFileSync('git', ['-C', clone, 'fetch', '-q', 'origin', 'arena/log-test']);
  const remoteTip = execFileSync('git', ['-C', clone, 'rev-parse', 'FETCH_HEAD'], { encoding: 'utf8' }).trim();
  assert.equal(remoteTip, tip, 'the diagnostic commit must land on the remote branch');
  const subject = execFileSync('git', ['-C', clone, 'log', '-1', '--pretty=%s'], { encoding: 'utf8' });
  assert.match(subject, /\[skip ci\]/);
  rmSync(work, { recursive: true, force: true });
  assert.ok(!out.includes('fatal'), 'push failures must be warnings, not fatal');
});

test('the desktop job materialises gitignored inputs before cargo runs', () => {
  const steps = wf.jobs.desktop.steps.map((x) => String(x.name ?? x.uses ?? ''));
  const icons = steps.findIndex((n) => /Generate placeholder Tauri icons/.test(n));
  const cargo = steps.findIndex((n) => /cargo test/.test(n));
  assert.ok(icons >= 0, 'src-tauri/icons/ is gitignored; CI must generate it (run 52375398321)');
  assert.ok(cargo > icons, 'icons must exist before build.rs reads bundle.icon');
  const npmIcons = String(wf.jobs.desktop.steps[icons].run);
  assert.match(npmIcons, /npm run icons -w @meeting-intel\/desktop/);
});

test('root build/typecheck/test scripts are topological, not alphabetical', () => {
  // Regression for CI run 52370977955: `npm run build --workspaces` built ai-adapters before
  // contracts, so tsc failed with "Cannot find module '@meeting-intel/contracts'".
  const root = pkg('.');
  for (const script of ['build', 'typecheck']) {
    const calls = [...String(root.scripts[script]).matchAll(/npm run [a-z]+ -w (\S+) --if-present/g)].map((m) => m[1]);
    assert.ok(calls.length >= 9, `${script}: expected all workspaces, got ${calls.length}`);
    const idx = Object.fromEntries(calls.map((c, i) => [c, i]));
    for (const [dependent, deps] of Object.entries(DEPENDS_ON)) {
      assert.ok(idx[dependent] !== undefined, `${script}: ${dependent} missing`);
      for (const dep of deps) {
        assert.ok(idx[dep] !== undefined && idx[dep] < idx[dependent],
          `${script}: ${dep} must be built before ${dependent}`);
      }
    }
    assert.ok(!/npm run build --workspaces/.test(root.scripts[script]), `${script}: --workspaces is alphabetical`);
  }
  assert.match(root.scripts.test, /node --test test\/\*\.test\.mjs$/, 'repo-level tests must run in npm test');
});

test('steps that need a toolchain declare it', () => {
  const uses = wf.jobs.desktop.steps.map((s) => s.uses ?? '');
  assert.ok(uses.some((u) => /rust-toolchain/.test(u)), 'desktop job needs the Rust toolchain');
  const desktopPkg = pkg('apps/desktop');
  assert.ok(
    desktopPkg.devDependencies?.['@tauri-apps/cli'],
    'CI runs tauri:build, so @tauri-apps/cli must be a devDependency (it is not installed globally)',
  );
  const androidUses = wf.jobs.android.steps.map((s) => s.uses ?? '');
  assert.ok(androidUses.some((u) => /setup-java/.test(u)), 'android job needs a JDK');
});

test('CI keeps the spec artifacts honest', () => {
  const runs = wf.jobs.web.steps.map((s) => String(s.run ?? '')).join('\n');
  assert.match(runs, /npm run openapi && git diff --exit-code docs\/openapi\.json/, 'openapi drift guard');
  assert.match(runs, /npm run check:native/, 'native structure guard');
  assert.match(runs, /npm run models:report/, 'model/license gate report');
  assert.match(runs, /npm audit --audit-level=high/, 'dependency scan');
  assert.match(runs, /npm run typecheck/, 'typecheck');
});

test('the honesty note about never-executed jobs is still in the file', () => {
  // docs/ACCEPTANCE.md and docs/BLOCKERS.md §16 claim CI has not been proven green;
  // if someone deletes the workflow comment while that claim stands, fail loudly.
  assert.match(
    raw,
    /FIRST FULLY GREEN RUN|Still NOT verified here/i,
    'the workflow must keep a truthful status note about what the runners did and did not prove',
  );
  assert.match(raw, /52380885329/, 'the green run id must be recorded in the file');
});
