"""Print a release's notes: download links to the desktop installers above the generated notes.

    python ci_scripts/release_notes.py --repo OWNER/NAME --tag TAG --notes generated.md desktop/*

Each path names a file to upload; the ones that are not installers are skipped.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from urllib.parse import quote

_INSTALLERS = (
    ("Windows", ".exe"),
    ("macOS (Apple silicon)", ".dmg"),
    ("Linux", ".AppImage"),
)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", required=True)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--notes", type=Path, required=True)
    parser.add_argument("files", nargs="*", type=Path)
    args = parser.parse_args()

    notes = args.notes.read_text(encoding="utf-8")
    sys.stdout.write(build_notes(args.repo, args.tag, [f.name for f in args.files], notes))
    return 0


def installers(names: list[str]) -> list[tuple[str, str]]:
    return [
        (label, name)
        for label, suffix in _INSTALLERS
        for name in sorted(names)
        if name.endswith(suffix)
    ]


def build_notes(repo: str, tag: str, names: list[str], notes: str) -> str:
    base = f"https://github.com/{repo}/releases/download/{quote(tag)}"
    links = [f"- [{label}]({base}/{quote(name)})" for label, name in installers(names)]
    if not links:
        return notes
    return "\n".join(["## Download", "", *links, "", notes])


if __name__ == "__main__":
    sys.exit(main())
