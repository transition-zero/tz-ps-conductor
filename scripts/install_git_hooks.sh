#!/usr/bin/env bash
#
# Installs pre-commit's git hooks when they are missing, so a fresh clone or an
# agent session signs its commits off without anyone running `make install`
# first. Does nothing when both hooks are already there, so it is safe to run on
# every session.
#
# The install runs from the main checkout, never from a worktree: every
# checkout shares one hooks directory, and the hook script pre-commit writes
# names the interpreter that installed it, so installing from a worktree would
# break every checkout's commits once that worktree is deleted.
#
# Never fails a caller that only wanted the hooks in place: with no pre-commit
# and no uv to reach one, it says what to run and exits 0.
set -euo pipefail

common_dir="$(git rev-parse --git-common-dir)"
case "$common_dir" in
  /*) ;;
  *) common_dir="$(git rev-parse --show-toplevel)/${common_dir}" ;;
esac

hooks_path="$(git config core.hooksPath || true)"
[ -n "$hooks_path" ] || hooks_path="${common_dir}/hooks"

if [ -f "${hooks_path}/pre-commit" ] && [ -f "${hooks_path}/prepare-commit-msg" ]; then
  exit 0
fi

checkout="$(dirname "$common_dir")"
[ -f "${checkout}/.pre-commit-config.yaml" ] || checkout="$(git rev-parse --show-toplevel)"

if [ -x "${checkout}/backend/.venv/bin/pre-commit" ]; then
  pre_commit=("${checkout}/backend/.venv/bin/pre-commit")
elif command -v uv >/dev/null 2>&1; then
  pre_commit=(uv run --project "${checkout}/backend" pre-commit)
else
  echo "No pre-commit and no uv: run 'make -C backend install' to install the git hooks." >&2
  exit 0
fi

echo "Installing the git hooks into ${hooks_path}."
"${pre_commit[@]}" install --config "${checkout}/.pre-commit-config.yaml"
