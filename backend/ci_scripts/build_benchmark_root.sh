#!/usr/bin/env bash
# The storage root the formula query benchmark reads, built only when its key changes.
#
# Usage: build_benchmark_root.sh <roots directory>
#
# The key digests every file that decides the bytes in the root: the two builder scripts,
# the lock file for the third-party versions, and every package of the workspace. The
# workspace packages are installed as editable, so their code changes without the lock file
# changing: a key of the lock file alone would read back a root built by a write path that
# no longer exists. A night that changes none of them reads the root the last night built,
# and building takes far longer than the benchmark, so this is what makes a nightly
# comparison affordable.
#
# Every package, not a list of the ones that look relevant: the root holds what the
# builder, the warehouse, the DuckDB bridge, the framework's measure definitions and the
# expression engine each decide, and a list of those goes stale without failing.
#
# Every file of those packages, not the Python files alone: the framework's component
# registry and the expression function table are JSON data files, so a change to either one
# changes the root the builder writes while every Python file stays as it was.
# `__pycache__` is left out because the first run creates it, which would move the key.
#
# The files are digested, not `git rev-parse HEAD:<path>`: the release-tag leg restores
# today's scripts over a tag's checkout, which the tag's trees do not show.
#
# Two roots are kept, not one: the leg that measures a release tag reads the tag's own
# source and so a key of its own, and a sweep down to one root would make each leg build
# again every time the other ran. The root is answered as the step output `root`.
set -euo pipefail

roots="$1"
kept=2

# `stat -f` is the BSD spelling. On GNU coreutils `-f` reads the file system instead, so a
# move to a Linux runner must fail here rather than leave a prune that silently removes
# nothing and fills the disk.
if ! stat -f '%m' . >/dev/null 2>&1; then
  echo "this script needs BSD stat, which reads a modification time with -f" >&2
  exit 1
fi
key=$(
  {
    cat ci_scripts/build_elec_scale_fixture.py ci_scripts/synthetic_inputs.py uv.lock
    find src libs/*/src -type f -not -path '*/__pycache__/*' -print0 |
      sort --zero-terminated |
      xargs -0 shasum -a 256
  } | shasum -a 256 | cut -c1-16
)
root="$roots/$key"

mkdir -p "$roots"

prune_the_roots() {
  # The part-built root first: the script is on its way out, so if one is still there the
  # build failed, and a later run under another key would never remove it.
  rm -rf "$root.part"
  # The newest by the time it was last read, so the root this run holds is never a
  # candidate.
  while IFS= read -r held; do
    echo "removing a root no recent run read: $held"
    rm -rf "$held"
  done < <(find "$roots" -mindepth 1 -maxdepth 1 -print0 |
    xargs -0 stat -f '%m %N' 2>/dev/null |
    sort --reverse --numeric-sort |
    tail -n "+$((kept + 1))" |
    cut -d' ' -f2-)
}

# On the way out whatever happened, because a build that fails exits before any line below
# it and would otherwise leave its part-built root on the runner's disk for good.
trap prune_the_roots EXIT

# The build writes beside the root and the root is renamed into place, so a build that
# fails leaves no part-built root for a later run to read.
if [ -d "$root" ]; then
  echo "reading the root of key $key"
  touch "$root"
else
  echo "building the root of key $key"
  rm -rf "$root.part"
  uv run --no-sync python ci_scripts/build_elec_scale_fixture.py --root "$root.part"
  mv "$root.part" "$root"
fi

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "root=$root" >>"$GITHUB_OUTPUT"
fi
