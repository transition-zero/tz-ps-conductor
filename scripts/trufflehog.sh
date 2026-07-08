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
# Pin a specific version by exporting TRUFFLEHOG_VERSION=3.x.y (default: latest,
# resolved and cached on first install).
set -euo pipefail

TRUFFLEHOG_VERSION="${TRUFFLEHOG_VERSION:-latest}"
CACHE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/trufflehog/${TRUFFLEHOG_VERSION}"
BIN="${CACHE_DIR}/trufflehog"

# Prefer a trufflehog already on PATH (e.g. installed via Homebrew).
if command -v trufflehog >/dev/null 2>&1; then
  BIN="$(command -v trufflehog)"
elif [ ! -x "$BIN" ]; then
  echo "trufflehog (${TRUFFLEHOG_VERSION}) not found — installing to ${CACHE_DIR} ..." >&2
  mkdir -p "$CACHE_DIR"
  if [ "$TRUFFLEHOG_VERSION" = "latest" ]; then
    curl -sSfL https://raw.githubusercontent.com/trufflesecurity/trufflehog/main/scripts/install.sh \
      | sh -s -- -b "$CACHE_DIR" >&2
  else
    curl -sSfL https://raw.githubusercontent.com/trufflesecurity/trufflehog/main/scripts/install.sh \
      | sh -s -- -b "$CACHE_DIR" "v${TRUFFLEHOG_VERSION}" >&2
  fi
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
exec "$BIN" filesystem "${keep[@]}" \
  --results=verified,unknown,unverified \
  --fail \
  --no-update
