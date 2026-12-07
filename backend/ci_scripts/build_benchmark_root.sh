#!/usr/bin/env bash
# The storage root the formula query benchmark reads, built only when its key changes.
#
# Usage: build_benchmark_root.sh <roots directory>
#
# The key digests build_elec_scale_fixture.py and the lock file, so a change to the shape,
# to a series, or to a package that writes the network makes a new root, and a night that
# changes neither reads the root the last night built. Building takes far longer than the
# benchmark, so this is what makes a nightly comparison affordable.
#
# Two roots are kept, not one: the leg that measures a release tag reads the tag's lock
# file and so a key of its own, and a sweep down to one root would make each leg build
# again every time the other ran. The root is answered as the step output `root`.
set -euo pipefail

roots="$1"
kept=2
key=$(cat ci_scripts/build_elec_scale_fixture.py uv.lock | shasum -a 256 | cut -c1-16)
root="$roots/$key"

mkdir -p "$roots"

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

# The newest by the time it was last read, so the root this run holds is never a candidate.
# `stat -f` is the BSD spelling, which is the one the self-hosted macOS runner has.
while IFS= read -r held; do
  echo "removing a root no recent run read: $held"
  rm -rf "$held"
done < <(find "$roots" -mindepth 1 -maxdepth 1 -print0 |
  xargs -0 stat -f '%m %N' 2>/dev/null |
  sort --reverse --numeric-sort |
  tail -n "+$((kept + 1))" |
  cut -d' ' -f2-)

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "root=$root" >>"$GITHUB_OUTPUT"
fi
