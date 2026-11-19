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
# Never fails a caller that only wanted the hooks in place. Two states it cannot
# install from say what to do and exit 0: no pre-commit and no uv to reach one,
# and a `core.hooksPath` setting, which pre-commit refuses to install with.
set -euo pipefail

common_dir="$(git rev-parse --git-common-dir)"
case "$common_dir" in
  /*) ;;
  *) common_dir="$(git rev-parse --show-toplevel)/${common_dir}" ;;
esac

configured_hooks_path="$(git config core.hooksPath || true)"
hooks_path="${configured_hooks_path:-${common_dir}/hooks}"

if [ -f "${hooks_path}/pre-commit" ] && [ -f "${hooks_path}/prepare-commit-msg" ]; then
  exit 0
fi

# pre-commit refuses to install while core.hooksPath is set, wherever it is set, so
# calling it here would fail every session of anyone who configures one globally.
if [ -n "$configured_hooks_path" ]; then
  echo "core.hooksPath sends the hooks to ${hooks_path}, and pre-commit refuses to" >&2
  echo "install while it is set. Write a pre-commit and a prepare-commit-msg hook" >&2
  echo "there yourself, or remove the setting from wherever it comes from and run" >&2
  echo "'make -C backend install':" >&2
  echo "  git config --show-origin --get core.hooksPath" >&2
  echo "  git config --global --unset-all core.hooksPath   # --local for a repository's own" >&2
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

# Name both hook types rather than take the config's `default_install_hook_types`: the
# config is the main checkout's, which may be on a revision that declares only one.
echo "Installing the git hooks into ${hooks_path}."
if ! "${pre_commit[@]}" install --config "${checkout}/.pre-commit-config.yaml" \
  --hook-type pre-commit --hook-type prepare-commit-msg; then
  echo "pre-commit could not install the hooks: run 'make -C backend install' by hand." >&2
  exit 0
fi
