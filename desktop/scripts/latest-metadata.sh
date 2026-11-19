#!/usr/bin/env bash
# Copies a pre-release channel's update metadata in a release directory to the latest*.yml
# names, the only ones the app's update providers read: the app picks the release for its
# channel itself (src/update-providers.ts), so a stable user never reaches these copies.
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
