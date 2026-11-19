#!/usr/bin/env bash
# Copies a nightly's update metadata in a release directory to the latest*.yml names, the
# only ones the private-feed updater of an app that predates src/update-providers.ts reads.
set -euo pipefail

directory=$1
channel=$2
shopt -s nullglob
files=("$directory/$channel"[.]yml "$directory/$channel"-*.yml)
if (( ${#files[@]} == 0 )); then
  echo "No $channel*.yml in $directory to copy." >&2
  exit 1
fi
for file in "${files[@]}"; do
  name=$(basename "$file")
  cp "$file" "$directory/latest${name#"$channel"}"
done
