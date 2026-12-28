import { DEFAULT_MODEL_MANIFESTS, checkModelManifest, isAutoDownloadAllowed, modelReadiness } from '../dist/index.js';

/**
 * `npm run models:report` — prints the model/license gate state from the compiled package,
 * never from a hand-maintained table. Used by docs/MODELS.md and by release checks: if a
 * manifest is shipped with an unmeasured hash, the report says so instead of pretending the
 * model is ready (Section 5 / 13 of the master plan).
 */

const readiness = modelReadiness();
console.log(
  `models: total ${readiness.total} · installable ${readiness.installable} · ` +
    `awaiting measured hash ${readiness.awaiting_hash} · needing licence confirmation ${readiness.needs_license_confirmation}`,
);

for (const manifest of DEFAULT_MODEL_MANIFESTS) {
  const check = checkModelManifest(manifest);
  const status = check.ok ? (isAutoDownloadAllowed(manifest.license) ? 'AUTO' : 'CONFIRM') : `BLOCKED:${check.reason}`;
  console.log(
    `  - ${manifest.id.padEnd(18)} ${manifest.backend.padEnd(12)} ${(manifest.size_bytes / 1024 / 1024).toFixed(0).padStart(4)}MiB ` +
      `ram>=${String(manifest.min_ram_mb).padStart(4)}MB license=${manifest.license.padEnd(8)} ${status}`,
  );
}
