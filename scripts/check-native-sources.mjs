import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Resolve from the script location, never from cwd: `npm test` runs workspaces from their
// own directory, and a cwd-relative walk would silently find nothing.
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Cheap structural linter for the native sources that no toolchain in this sandbox can
 * compile: Rust (apps/desktop) and Kotlin (apps/android). It tokenizes strings and
 * comments properly (unlike a `grep | tr` count) and reports unbalanced delimiters,
 * leftover markers and file-level sanity. Run it from `npm run check:native`.
 *
 * This is NOT a substitute for `cargo check` / `./gradlew build`; it only catches the
 * class of mistakes that a source-only review would otherwise ship: an unclosed brace,
 * a stray merge marker, a `todo!()` left behind.
 */

const roots = [
  path.join(repo, 'apps/desktop/src-tauri/src'),
  path.join(repo, 'apps/android/app/src'),
];

function walk(dir, out = []) {
  if (!readdirSyncExists(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(rs|kt)$/.test(entry)) out.push(full);
  }
  return out;
}

function readdirSyncExists(dir) {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/** Strip string/char literals and comments, replacing them with spaces. */
export function blankNonCode(src, lang) {
  const out = src.split('');
  let i = 0;
  const blank = (from, to) => {
    for (let k = from; k < to; k += 1) if (out[k] !== '\n') out[k] = ' ';
  };
  while (i < src.length) {
    const two = src.slice(i, i + 2);
    if (two === '//') {
      let end = src.indexOf('\n', i);
      if (end === -1) end = src.length;
      blank(i, end);
      i = end;
      continue;
    }
    if (two === '/*') {
      let depth = 0;
      let j = i;
      while (j < src.length) {
        if (src.slice(j, j + 2) === '/*') depth += 1;
        else if (src.slice(j, j + 2) === '*/') {
          depth -= 1;
          j += 2;
          if (depth === 0) break;
          continue;
        }
        j += 1;
      }
      blank(i, Math.min(j, src.length));
      i = j;
      continue;
    }
    if (lang === 'kt' && src.slice(i, i + 3) === '"""') {
      const end = src.indexOf('"""', i + 3);
      const stop = end === -1 ? src.length : end + 3;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (lang === 'rs' && (src[i] === 'r' && '"'.includes(src[i + 1] ?? ''))) {
      const hashes = /^r(#*)"/.exec(src.slice(i))?.[1].length ?? 0;
      const close = `"${'#'.repeat(hashes)}`;
      const end = src.indexOf(close, i + 1 + hashes);
      const stop = end === -1 ? src.length : end + close.length;
      blank(i, stop);
      i = stop;
      continue;
    }
    // Rust lifetimes (`&'static str`) use the same quote as char literals: only treat
    // `'` as a char literal when it actually closes within a few characters.
    const charLiteral = lang === 'kt'
      ? src[i] === "'"
      : lang === 'rs' && src[i] === "'" && /^'(\\.|[^'\\]{1,3})'/.test(src.slice(i));
    if (src[i] === '"' || charLiteral) {
      const quote = src[i];
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === '\\') {
          j += 2;
          continue;
        }
        if (src[j] === quote) {
          j += 1;
          break;
        }
        if (src[j] === '\n' && quote === "'") break;
        j += 1;
      }
      blank(i, j);
      i = j;
      continue;
    }
    i += 1;
  }
  return out.join('');
}

const FORBIDDEN = [
  [/<<<<<<</, 'merge conflict marker'],
  [/>>>>>>>/, 'merge conflict marker'],
  [/\btodo!\(/, 'todo!() left in source'],
  [/\bunimplemented!\(/, 'unimplemented!() left in source'],
  [/TODO|FIXME/, 'unfinished marker'],
  [/PLACEHOLDER_IMPLEMENT/, 'placeholder implementation'],
];

const files = [];
for (const root of roots) files.push(...walk(root));

let problems = 0;
for (const file of files) {
  const src = readFileSync(file, 'utf8');
  const lang = file.endsWith('.kt') ? 'kt' : 'rs';
  const code = blankNonCode(src, lang);
  const pairs = [['{', '}'], ['(', ')'], ['[', ']']];
  for (const [open, close] of pairs) {
    let depth = 0;
    let min = 0;
    for (const ch of code) {
      if (ch === open) depth += 1;
      else if (ch === close) {
        depth -= 1;
        if (depth < min) min = depth;
      }
    }
    if (depth !== 0 || min < 0) {
      console.error(`${file}: unbalanced '${open}${close}' (end ${depth}, min ${min})`);
      problems += 1;
    }
  }
  if (lang === 'rs' && !/\n(fn|mod|use|pub|impl|struct|enum|const|type)\b/.test(code)) {
    console.error(`${file}: no Rust items found`);
    problems += 1;
  }
  if (lang === 'kt' && !/^package\s+com\.meetingintel/m.test(src)) {
    console.error(`${file}: missing com.meetingintel package declaration`);
    problems += 1;
  }
  if (lang === 'kt' && !/^import|^$/m.test(src)) {
    console.error(`${file}: suspicious imports block`);
    problems += 1;
  }
  for (const [pattern, label] of FORBIDDEN) {
    if (pattern.test(src)) {
      console.error(`${file}: ${label}`);
      problems += 1;
    }
  }
  // Rust: every file with tests must assert something, not just call into the API.
  if (lang === 'rs' && src.includes('#[cfg(test)]') && !/assert!|assert_eq|is_err|is_ok|matches!/m.test(src)) {
    console.error(`${file}: test module without assertions`);
    problems += 1;
  }
}

const rust = files.filter((f) => f.endsWith('.rs')).length;
const kotlin = files.filter((f) => f.endsWith('.kt')).length;
// A vacuous pass is worse than no check at all.
if (rust < 12 || kotlin < 16) {
  console.error(`native sources: only ${rust} Rust + ${kotlin} Kotlin files found — the tree moved`);
  process.exit(1);
}
if (problems) {
  console.error(`native sources: ${problems} structural problem(s) across ${files.length} files`);
  process.exit(1);
}
console.log(`native sources: ${rust} Rust + ${kotlin} Kotlin files structurally balanced`);
