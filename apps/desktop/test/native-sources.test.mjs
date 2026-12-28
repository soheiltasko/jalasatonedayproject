import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/**
 * There is no Rust/Kotlin toolchain in this sandbox (docs/BLOCKERS.md §10), so the one
 * class of defect we *can* still catch cheaply is structural: an unbalanced brace from an
 * edited source string, a leftover `todo!()`, a merge marker, a Kotlin file missing its
 * package declaration. This test runs the shared linter over both native trees.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const linter = path.join(repo, 'scripts/check-native-sources.mjs');

test('native source linter exists and reports the expected file counts', () => {
  assert.ok(existsSync(linter), 'scripts/check-native-sources.mjs is missing');
});

test('all Rust and Kotlin sources are structurally sound', () => {
  const out = execFileSync(process.execPath, [linter], { encoding: 'utf8' });
  const match = /(\d+) Rust \+ (\d+) Kotlin files structurally balanced/.exec(out.trim());
  assert.ok(match, `unexpected linter output: ${out}`);
  assert.ok(Number(match[1]) >= 12, `expected 12+ Rust files, got ${match[1]}`);
  assert.ok(Number(match[2]) >= 16, `expected 16+ Kotlin files, got ${match[2]}`);
});

test('rust modules declared in lib.rs all exist on disk', () => {
  const lib = readFileSync(path.join(repo, 'apps/desktop/src-tauri/src/lib.rs'), 'utf8');
  const mods = [...lib.matchAll(/^mod (\w+);$/gm)].map((m) => m[1]);
  assert.ok(mods.length >= 8, `expected 8+ modules, got ${mods.join(', ')}`);
  for (const name of mods) {
    const file = path.join(repo, 'apps/desktop/src-tauri/src', `${name}.rs`);
    const dir = path.join(repo, 'apps/desktop/src-tauri/src', name, 'mod.rs');
    assert.ok(existsSync(file) || existsSync(dir), `declared module ${name} has no source`);
  }
  // every declared command must be registered, or the UI gets "command not found"
  const commands = [...lib.matchAll(/#\[tauri::command\]\nfn (\w+)/g)].map((m) => m[1]);
  const registry = /generate_handler!\[([\s\S]*?)\]/.exec(lib);
  assert.ok(registry, 'invoke_handler registry not found');
  for (const command of commands) {
    assert.ok(registry[1].includes(command), `${command} declared but not registered`);
  }
});

test('queue errors are stringified before propagating out of capture', () => {
  const capture = readFileSync(path.join(repo, 'apps/desktop/src-tauri/src/capture.rs'), 'utf8');
  // QueueError has no From<String>, so every fallible queue call must map_err explicitly
  // or the crate will not compile on the first `cargo check`.
  const queueCalls = capture.match(/(queue|Queue)[\s\S]{0,80}?\.(enqueue|recover|mark_flushed|open|ensure_disk_headroom)\(/g) ?? [];
  assert.ok(queueCalls.length >= 4, `expected queue call sites, found ${queueCalls.length}`);
  const statements = capture
    .split(';')
    .map((part) => part.trim())
    .filter((part) => /\.(enqueue|recover|mark_flushed|ensure_disk_headroom)\(|CaptureQueue::open\(/.test(part));
  for (const statement of statements) {
    if (!statement.includes('?')) continue;
    assert.ok(
      statement.includes('map_err') || statement.includes('map('),
      `queue call propagates a non-String error: ${statement.slice(0, 120)}...`,
    );
  }
  // and nothing may return QueueError from a Result<_, String> fn
  const stringFns = capture.match(/pub fn \w+[^\n]*-> Result<[^,>]+, String> \{[\s\S]*?\n\}/g) ?? [];
  for (const fn of stringFns) {
    assert.ok(!/QueueError::[A-Z]/.test(fn), 'QueueError variant constructed inside a String-error fn');
  }
});
