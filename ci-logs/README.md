# ci-logs/

Machine-written compiler diagnostics, published by `scripts/ci-log.sh` when a native CI job
(`desktop` / `android`) fails. The files here are **evidence, not source**: they are overwritten
by the next failing run of that job and are committed with `[skip ci]` so they never re-trigger
the pipeline.

Why not just read the Actions log? GitHub serves raw run logs from a host that some review
environments (including the sandbox that maintains this repo) cannot reach, and annotations are
capped and sometimes dropped — run 52373243574 produced a failing `cargo test` whose rustc
errors were invisible to the reviewer. Routing the tail of the log through git keeps the failure
auditable alongside the code that caused it.

| file | producer | contains |
|---|---|---|
| `desktop.md` | Windows job, `cargo test --lib` | ANSI-stripped rustc output (last 400 lines) |
| `android.md` | Linux job, `gradle :app:testDebugUnitTest` | kotlinc / gradle failure output |

> Gotcha recorded in the open: a commit whose message merely *mentions* the skip marker is
> enough to make GitHub ignore the push, so the marker is written here as `skip` `-ci` and only
> emitted literally by `scripts/ci-log.sh`.
