"""Plan a release or a pre-release from the repository's tag names on stdin, as
``key=value`` lines.

    git ls-remote --tags --refs origin 'v*' | sed 's#.*refs/tags/##' \\
        | python ci_scripts/release_plan.py --bump minor --prerelease rc

The version is the newest release's, bumped. A pre-release is numbered on from the
newest of its label on that version: after ``v1.2.3``, ``--bump minor --prerelease rc``
gives the tag ``v1.3.0-rc.1``, then ``v1.3.0-rc.2``, and the wheel version ``1.3.0rc1``.
Semver sorts the tag below ``1.3.0`` for electron-updater, as PEP 440 sorts the wheel's
for pip.

``previous`` is the tag the release notes start from: the pre-release before this one,
else the newest release. ``prune`` lists a release's own pre-releases, deleted once it
is published.
"""

from __future__ import annotations

import argparse
import re
import sys
from collections.abc import Sequence
from dataclasses import dataclass

from next_version import next_version

# The tag's label, then the wheel's PEP 440 spelling of it.
LABELS = {"rc": "rc", "beta": "b"}

_RELEASE_TAG = re.compile(r"v(\d+\.\d+\.\d+)")
_PRERELEASE_TAG = re.compile(r"v(\d+\.\d+\.\d+)-(rc|beta)\.(\d+)")


@dataclass(frozen=True)
class ReleasePlan:
    tag: str
    version: str
    app_version: str
    previous: str
    prune: list[str]


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--bump", choices=["major", "minor", "patch"], required=True)
    parser.add_argument("--prerelease", choices=["none", *LABELS], required=True)
    args = parser.parse_args(argv)
    plan = build_release_plan([line.strip() for line in sys.stdin], args.bump, args.prerelease)
    print(f"tag={plan.tag}")
    print(f"version={plan.version}")
    print(f"app_version={plan.app_version}")
    print(f"previous={plan.previous}")
    print(f"prune={' '.join(plan.prune)}")
    return 0


def build_release_plan(tags: list[str], bump: str, prerelease: str) -> ReleasePlan:
    newest = next_version(tags, "none")
    newest_tag = "" if newest == (0, 0, 0) else "v" + ".".join(map(str, newest))
    version = ".".join(map(str, next_version(tags, bump)))
    prereleases = sorted(
        (match.group(2), int(match.group(3)), tag)
        for tag in tags
        if (match := _PRERELEASE_TAG.fullmatch(tag)) and match.group(1) == version
    )
    if prerelease == "none":
        tag = f"v{version}"
        return ReleasePlan(tag, version, version, newest_tag, [t for _, _, t in prereleases])
    numbers = [number for label, number, _ in prereleases if label == prerelease]
    number = max(numbers, default=0) + 1
    tag = f"v{version}-{prerelease}.{number}"
    previous = f"v{version}-{prerelease}.{number - 1}" if numbers else newest_tag
    wheel = f"{version}{LABELS[prerelease]}{number}"
    return ReleasePlan(tag, wheel, tag.removeprefix("v"), previous, [])


if __name__ == "__main__":
    sys.exit(main())
