#!/usr/bin/env bash
#
# Pre-commit secret scanner.
#
# Ensures a TruffleHog binary is available — installing it into a user cache on
# first use if it isn't — then scans the staged files pre-commit passes in.
# Exits non-zero if a verified/unknown secret is found, so the commit is blocked
# BEFORE the secret ever enters git history (and therefore before it could reach
# GitHub). CI re-scans on push as a backstop.
#
# Escape hatch (use sparingly, e.g. a known false positive or an offline commit):
#   SKIP=trufflehog git commit ...      # or  git commit --no-verify
#
# The version is pinned so every machine and CI run the same scanner. An
# unpinned "latest" silently drifts: a new release can start flagging things the
# cached local binary does not, so a commit passes locally and fails in CI with
# no code change. Keep this in step with the action SHA in
# .github/workflows/secret-scan.yml, and bump both deliberately.
# Override for a one-off with TRUFFLEHOG_VERSION=3.x.y.
set -euo pipefail

TRUFFLEHOG_VERSION="${TRUFFLEHOG_VERSION:-3.100.1}"
CACHE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/trufflehog/${TRUFFLEHOG_VERSION}"
BIN="${CACHE_DIR}/trufflehog"

# Use a trufflehog already on PATH (e.g. from Homebrew) only when it is exactly
# the pinned version, otherwise it would reintroduce the drift the pin exists to
# prevent. `trufflehog --version` writes "trufflehog <version>" to stderr, so
# take the last field of the first line and compare for equality: a substring
# test would also accept 3.100.1-beta and 3.100.11.
path_bin="$(command -v trufflehog 2>/dev/null || true)"
path_version=""
if [ -n "$path_bin" ]; then
  path_version="$("$path_bin" --version 2>&1 | head -1 | awk '{print $NF}')"
fi
if [ "$path_version" = "$TRUFFLEHOG_VERSION" ]; then
  BIN="$path_bin"
elif [ ! -x "$BIN" ]; then
  echo "trufflehog (${TRUFFLEHOG_VERSION}) not found — installing to ${CACHE_DIR} ..." >&2
  mkdir -p "$CACHE_DIR"
  release=()
  [ "$TRUFFLEHOG_VERSION" = "latest" ] || release=("v${TRUFFLEHOG_VERSION}")
  # GitHub's release downloads fail now and then with a passing error; one such failure
  # would otherwise fail the commit or the CI lint job with no secret found.
  for attempt in 1 2 3; do
    if curl -sSfL https://raw.githubusercontent.com/trufflesecurity/trufflehog/main/scripts/install.sh \
      | sh -s -- -b "$CACHE_DIR" ${release[@]+"${release[@]}"} >&2; then
      break
    fi
    if [ "$attempt" -eq 3 ]; then
      echo "trufflehog (${TRUFFLEHOG_VERSION}) could not be installed after 3 attempts" >&2
      exit 1
    fi
    echo "trufflehog install failed; trying again ..." >&2
    sleep $((attempt * 5))
  done
fi

# Keep only paths that still exist (skip deletions / renames' old paths).
files=()
for f in "$@"; do
  [ -f "$f" ] && files+=("$f")
done
[ "${#files[@]}" -eq 0 ] && exit 0

# Apply .trufflehogignore ourselves. TruffleHog's --exclude-paths only filters
# during git/directory traversal (as CI does); it is ignored when explicit file
# paths are passed, which is what pre-commit gives us. So drop any staged path
# matching a pattern (regex, one per line, matched against the repo-relative
# path) before scanning — keeping the ignore file identical for local and CI.
ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
patterns=""
if [ -f "$ROOT/.trufflehogignore" ]; then
  patterns="$(mktemp)"
  grep -vE '^[[:space:]]*(#|$)' "$ROOT/.trufflehogignore" > "$patterns" || true
  [ -s "$patterns" ] || { rm -f "$patterns"; patterns=""; }
fi

keep=()
for f in "${files[@]}"; do
  rel="${f#"$ROOT"/}"
  if [ -n "$patterns" ] && printf '%s\n' "$rel" | grep -Eq -f "$patterns"; then
    continue
  fi
  keep+=("$f")
done
[ -n "$patterns" ] && rm -f "$patterns"
[ "${#keep[@]}" -eq 0 ] && exit 0

# Strict policy: fail on ANY detected secret — verified, unknown, or merely
# unverified (well-formed but not confirmed live). This is the local prevention
# gate, so we err on the side of blocking; suppress genuine false positives with
# an inline `trufflehog:ignore` comment or a .trufflehogignore path entry.
#
# Lob is excluded because a Lob test-mode API key is literally "test_" followed
# by hex, so the detector matches ordinary pytest function names (test_foo_bar)
# across the whole suite. We do not use Lob, so nothing real is lost. Keep this
# in sync with extra_args in .github/workflows/secret-scan.yml.
exec "$BIN" filesystem "${keep[@]}" \
  --results=verified,unknown,unverified \
  --exclude-detectors=lob \
  --fail \
  --no-update
