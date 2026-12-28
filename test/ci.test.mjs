import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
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

test('android job generates the uncommitted gradle wrapper before ./gradlew', () => {
  const steps = wf.jobs.android.steps.map((s) => String(s.run ?? ''));
  const wrapper = steps.findIndex((r) => /gradle wrapper/.test(r));
  const usesWrapper = steps.findIndex((r) => r.includes('./gradlew'));
  assert.ok(wrapper >= 0, 'no `gradle wrapper` step (wrapper jar is not committed)');
  assert.ok(usesWrapper > wrapper, './gradlew used before the wrapper is generated');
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
  assert.match(raw, /have therefore STILL never run|never executed/i);
});
