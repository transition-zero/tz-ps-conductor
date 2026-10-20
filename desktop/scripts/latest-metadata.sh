#!/usr/bin/env bash
# Copies a pre-release channel's update metadata in a release directory to the latest*.yml
# names: electron-updater's private GitHub provider reads latest*.yml from whichever
# release it picks, and with pre-releases allowed it picks the newest pre-release. A
# stable user is not affected: without pre-releases it asks GitHub for /releases/latest,
# which never answers a pre-release.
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
