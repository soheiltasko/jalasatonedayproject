#!/usr/bin/env bash
# Turn a build/test log into GitHub workflow annotations.
#
# WHY: the raw runner log is only reachable through a signed URL that many review
# environments (including this sandbox) cannot fetch, so compiler diagnostics have to be
# surfaced through the annotations API instead. rustc/gradle also emit ANSI escapes that break
# naive `grep '^error'` - hence the strip step. Used by .github/workflows/ci.yml.
#
# usage: ci-report.sh <label> <logfile> [grep-pattern]
set -uo pipefail

label="${1:-build}"
log="${2:?usage: ci-report.sh <label> <logfile> [pattern]}"
pattern="${3:-^error}"

[ -f "$log" ] || { echo "::error::${label}| log file $log is missing"; exit 0; }

plain="$(mktemp)"
sed -e 's/\x1b\[[0-9;]*m//g' -e 's/\r$//' "$log" > "$plain" 2>/dev/null || true

# Emit each diagnostic as its own annotation (workflow commands cannot carry newlines) and
# neutralise characters that would let a log line forge a workflow command.
annotate() {
  awk -v l="$label" -v tag="$2" '
    { line=$0; gsub(/\x1b\[[0-9;]*m/,"",line); sub(/^:+/,"",line); gsub(/%/,"",line);
      if (length(line) > 240) line = substr(line,1,240) "…";
      if (line ~ /[^ ]/ && line !~ /^--+$/) print "::error::" l "|" tag " " line }
  '
}

grep -A4 -E "$pattern" "$plain" | head -120 | annotate "$label" " "
grep -E "^(test result:|BUILD |FAILURE|Caused by:|> Task )" "$plain" | head -25 | annotate "$label" " summary| "

# Always-available context, even when the process was killed before printing an error.
echo "::notice::${label}| tail of $(basename "$log"):"
tail -20 "$plain" | awk -v l="$label" '{ line=$0; sub(/^:+/,"",line); gsub(/%/,"",line);
  if (line ~ /[^ ]/ && line !~ /^--+$/) print "::notice::" l " tail| " substr(line,1,240) }'

rm -f "$plain"
exit 0
