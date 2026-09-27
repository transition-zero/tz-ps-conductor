#!/usr/bin/env bash
# Installs the GitHub CLI into ~/.local/bin when it is missing. The cloud environment sets
# GH_TOKEN, which gh reads, so no login step follows.
set -euo pipefail

command -v gh >/dev/null && exit 0

case "$(uname -m)" in
x86_64) arch=amd64 ;;
aarch64 | arm64) arch=arm64 ;;
*)
	echo "setup-gh: unsupported architecture $(uname -m)" >&2
	exit 1
	;;
esac

version=$(curl -fsSL https://api.github.com/repos/cli/cli/releases/latest | python3 -c 'import json, sys; print(json.load(sys.stdin)["tag_name"].lstrip("v"))')
dir=$(mktemp -d)
curl -fsSL "https://github.com/cli/cli/releases/download/v${version}/gh_${version}_linux_${arch}.tar.gz" | tar -xz -C "$dir"
mkdir -p "$HOME/.local/bin"
install "$dir/gh_${version}_linux_${arch}/bin/gh" "$HOME/.local/bin/gh"
rm -rf "$dir"

case ":$PATH:" in
*":$HOME/.local/bin:"*) ;;
*) echo "setup-gh: add \$HOME/.local/bin to PATH" >&2 ;;
esac
"$HOME/.local/bin/gh" --version
