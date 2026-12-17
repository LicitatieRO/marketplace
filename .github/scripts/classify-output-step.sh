#!/usr/bin/env bash
# Run only beside the classifier extracted from the base commit.
set -euo pipefail

classifier_out="$(node "$(dirname "$0")/classify-ci.mjs")" || exit 1
mapfile -t lines <<< "$classifier_out"
[[ "${#lines[@]}" -eq 6 && "${lines[3]}" == 'reason<<EOF' &&
  -n "${lines[4]}" && "${lines[4]}" != EOF && "${lines[5]}" == EOF ]] || exit 1
case "${lines[0]};${lines[1]};${lines[2]}" in
  'quality-mode=minimal;backend-mode=skip;tier=docs-only' | \
  'quality-mode=full;backend-mode=e2e;tier=app-only' | \
  'quality-mode=full;backend-mode=full;tier=full') ;;
  *) exit 1 ;;
esac
printf '%s\n' "$classifier_out" >> "$GITHUB_OUTPUT"
