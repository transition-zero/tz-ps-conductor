#!/usr/bin/env bash
# Installs the pinned TruffleHog into the cache ci_scripts/trufflehog.sh reads, so the
# pre-commit hook finds it there and never runs its own installer. That installer asks
# api.github.com for the release, which the cloud proxy refuses; the release assets
# themselves download, as they do for gh.
#
# The version is read from ci_scripts/trufflehog.sh, so the hook's pin stays the one
# place it is set. The checksum comes from the same release as the archive, so it
# catches a corrupt or truncated download, not a compromised release.
set -euo pipefail

root=$(git rev-parse --show-toplevel)
version=$(sed -n 's/^TRUFFLEHOG_VERSION="\${TRUFFLEHOG_VERSION:-\(.*\)}"$/\1/p' "$root/ci_scripts/trufflehog.sh")
if [ -z "$version" ]; then
	echo "setup-trufflehog: no pinned version found in ci_scripts/trufflehog.sh" >&2
	exit 1
fi

cache="${XDG_CACHE_HOME:-$HOME/.cache}/trufflehog/${version}"
if [ -x "$cache/trufflehog" ]; then
	"$cache/trufflehog" --version
	exit 0
fi

case "$(uname -s)" in
Linux) os=linux ;;
Darwin) os=darwin ;;
*)
	echo "setup-trufflehog: unsupported system $(uname -s)" >&2
	exit 1
	;;
esac
case "$(uname -m)" in
x86_64) arch=amd64 ;;
aarch64 | arm64) arch=arm64 ;;
*)
	echo "setup-trufflehog: unsupported architecture $(uname -m)" >&2
	exit 1
	;;
esac

archive="trufflehog_${version}_${os}_${arch}.tar.gz"
base="https://github.com/trufflesecurity/trufflehog/releases/download/v${version}"
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT

curl -fsSL -o "$dir/$archive" "$base/$archive"
curl -fsSL -o "$dir/checksums.txt" "$base/trufflehog_${version}_checksums.txt"
if command -v sha256sum >/dev/null; then
	(cd "$dir" && grep " ${archive}\$" checksums.txt | sha256sum -c -)
else
	(cd "$dir" && grep " ${archive}\$" checksums.txt | shasum -a 256 -c -)
fi

tar -xzf "$dir/$archive" -C "$dir" trufflehog
mkdir -p "$cache"
install "$dir/trufflehog" "$cache/trufflehog"
"$cache/trufflehog" --version
