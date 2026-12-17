"""Reads the pages of ``gh api --paginate --slurp .../releases`` on stdin and prints
``{"text": ...}`` in Slack mrkdwn, for an incoming webhook.

Down counts the installers. Up counts the `.blockmap` files the updater fetches, a proxy for
upgrades. The macOS updater fetches the update zip with its blockmap, so the zip itself is not
counted, and never fetches the dmg's blockmap. An AppImage carries its blockmap inside it, so a
Linux upgrade counts as Down, as do the ranges the Windows updater fetches from a new installer.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from typing import Any

MAX_RELEASES = 10

_OSES = ("Windows", "macOS", "Linux")
_DOWN = {".exe": "Windows", ".dmg": "macOS", ".AppImage": "Linux"}
_UP = {".exe.blockmap": "Windows", ".zip.blockmap": "macOS"}
_LEGEND = (
    "_Down = installer downloads · Up = updater .blockmap downloads (upgrade proxy;"
    " Linux upgrades count as Down) · d/u = down/up_"
)

Tally = Counter[tuple[str, str]]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", required=True)
    args = parser.parse_args()

    pages = json.load(sys.stdin)
    releases = [release for page in pages for release in page]
    print(json.dumps({"text": build_message(args.repo, releases)}))
    return 0


def build_message(repo: str, releases: list[dict[str, Any]]) -> str:
    published = [r for r in releases if r["tag_name"].startswith("v") and not r.get("draft")]
    nightlies = [r for r in published if "-nightly." in r["tag_name"]]
    named = sorted(
        (r for r in published if r not in nightlies), key=lambda r: r["published_at"], reverse=True
    )[:MAX_RELEASES]

    rows = [(r["tag_name"], _tally(r)) for r in named]
    if nightlies:
        rows.append((f"Nightlies ({len(nightlies)})", sum(map(_tally, nightlies), Counter())))
    total = sum(map(_tally, published), Counter())

    width = max([len("Release"), len("All"), *(len(label) for label, _ in rows)])
    header = " ".join(
        ["Release".ljust(width), f"{'Total':>7}", f"{'Down':>6}", f"{'Up':>6}"]
        + [f"{f'{os} d/u':>12}" for os in _OSES]
    )
    lines = [_row(label, tally, width) for label, tally in rows]
    table = [header, *lines, "-" * len(header), _row("All", total, width)]
    return "\n".join(
        [
            f"*<https://github.com/{repo}/releases|{repo}> desktop downloads*",
            "```",
            *table,
            "```",
            _LEGEND,
        ]
    )


def _tally(release: dict[str, Any]) -> Tally:
    tally: Tally = Counter()
    for asset in release.get("assets", []):
        if kind := _classify(asset["name"]):
            tally[kind] += asset["download_count"]
    return tally


def _classify(name: str) -> tuple[str, str] | None:
    for direction, suffixes in (("up", _UP), ("down", _DOWN)):
        for suffix, os in suffixes.items():
            if name.endswith(suffix):
                return os, direction
    return None


def _row(label: str, tally: Tally, width: int) -> str:
    down = sum(n for (_, kind), n in tally.items() if kind == "down")
    up = sum(n for (_, kind), n in tally.items() if kind == "up")
    cells = [f"{tally[os, 'down']}/{tally[os, 'up']}" for os in _OSES]
    return " ".join(
        [label.ljust(width), f"{down + up:>7}", f"{down:>6}", f"{up:>6}"]
        + [f"{cell:>12}" for cell in cells]
    )


if __name__ == "__main__":
    sys.exit(main())
