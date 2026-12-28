import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OPENAPI_SPEC } from './openapi.js';

/** `npm run openapi -w @meeting-intel/api` -> committed contract snapshot. */
const here = dirname(fileURLToPath(import.meta.url)); // services/api/dist
const apiRoot = resolve(here, '..');
const repoRoot = resolve(apiRoot, '../..');

const targets = [
  resolve(apiRoot, 'openapi.json'),
  resolve(repoRoot, 'docs/openapi.json'),
];

const serialized = JSON.stringify(OPENAPI_SPEC, null, 2) + '\n';
for (const target of targets) {
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, serialized, 'utf8');
  console.log(`[openapi] wrote ${target} (${Buffer.byteLength(serialized)} bytes)`);
}
console.log(`[openapi] paths: ${Object.keys(OPENAPI_SPEC.paths).length}`);
