"""Print the next release version, given the repository's tag names on stdin.

    git ls-remote --tags --refs origin 'v*' | sed 's#.*refs/tags/##' \\
        | python ci_scripts/next_version.py --bump patch

Only a plain ``vX.Y.Z`` tag is a release; a nightly ``vX.Y.Z-nightly.YYYYMMDD`` is not.
``--bump none`` prints the newest release itself, or ``0.0.0`` before the first one. Each
bump moves on from that ``0.0.0``, so the first release is ``1.0.0``, ``0.1.0`` or
``0.0.1``, by the bump.
"""

from __future__ import annotations

import argparse
import re
import sys
from collections.abc import Iterable, Sequence

NO_RELEASE = (0, 0, 0)

_RELEASE_TAG = re.compile(r"v(\d+)\.(\d+)\.(\d+)")

Version = tuple[int, int, int]


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--bump", choices=["major", "minor", "patch", "none"], required=True)
    args = parser.parse_args(argv)
    print(".".join(map(str, next_version(sys.stdin, args.bump))))
    return 0


def next_version(tags: Iterable[str], bump: str) -> Version:
    releases = [_parse(tag.strip()) for tag in tags]
    newest = max((release for release in releases if release is not None), default=None)
    if bump == "none":
        return newest or NO_RELEASE
    major, minor, patch = newest or NO_RELEASE
    if bump == "major":
        return major + 1, 0, 0
    if bump == "minor":
        return major, minor + 1, 0
    return major, minor, patch + 1


def _parse(tag: str) -> Version | None:
    match = _RELEASE_TAG.fullmatch(tag)
    if match is None:
        return None
    major, minor, patch = (int(part) for part in match.groups())
    return major, minor, patch


if __name__ == "__main__":
    sys.exit(main())
