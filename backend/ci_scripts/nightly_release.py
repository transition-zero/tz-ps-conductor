"""Plan tonight's nightly pre-release from the remote's tags, as ``key=value`` lines.

A nightly follows the newest release, so after ``v1.2.3`` it is the tag
``v1.2.4-nightly.YYYYMMDD`` and the wheel version ``1.2.4.devYYYYMMDD``. Both sort after
``1.2.3`` and before ``1.2.4``: PEP 440 for pip, semver for electron-updater.

``previous`` is the newest nightly before ``--date``, empty when there is none.
``app_version`` is the desktop app's, the tag without its ``v``. ``macos`` says whether
the nightly builds the macOS app: once a week, on the Tuesday ``--date`` names, or on any
day with ``--every-target``.

    git ls-remote --tags origin 'refs/tags/v*' \\
        | python ci_scripts/nightly_release.py --base 0.1.0 --head "$GITHUB_SHA" --date 20261001

Only a ``vX.Y.Z-nightly.YYYYMMDD`` tag is a nightly, so ``prune`` never names a release.
"""

from __future__ import annotations

import argparse
import re
import sys
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import datetime

KEEP = 7
# Tuesday: its nightly holds Monday's work, where a Monday one is often skipped as
# unchanged after a weekend, which would leave the macOS app a further week old.
MACOS_WEEKDAY = 1

_NIGHTLY_TAG = re.compile(r"v(\d+)\.(\d+)\.(\d+)-nightly\.(\d{8})")
_PEELED = "^{}"


@dataclass(frozen=True)
class NightlyPlan:
    skip: bool
    version: str
    tag: str
    previous: str
    prune: list[str]

    @property
    def app_version(self) -> str:
        return self.tag.removeprefix("v")


class SameDateNightlyError(Exception):
    pass


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--base", required=True, help="the newest release, X.Y.Z")
    parser.add_argument("--head", required=True, help="the commit tonight's nightly is built from")
    parser.add_argument("--date", required=True, type=_parse_date, help="YYYYMMDD, in UTC")
    parser.add_argument(
        "--dry-run", action="store_true", help="publishes nothing, so a nightly on --date is no bar"
    )
    parser.add_argument(
        "--every-target", action="store_true", help="builds the macOS app whatever the day"
    )
    args = parser.parse_args(argv)
    try:
        plan = build_nightly_plan(
            _parse_ls_remote(sys.stdin), args.base, args.head, args.date, dry_run=args.dry_run
        )
    except SameDateNightlyError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    print(f"skip={str(plan.skip).lower()}")
    print(f"version={plan.version}")
    print(f"tag={plan.tag}")
    print(f"previous={plan.previous}")
    print(f"prune={' '.join(plan.prune)}")
    print(f"app_version={plan.app_version}")
    print(f"macos={str(args.every_target or _is_macos_day(args.date)).lower()}")
    return 0


def build_nightly_plan(
    commits_by_tag: dict[str, str], base: str, head: str, date: str, *, dry_run: bool = False
) -> NightlyPlan:
    nightlies = sorted(
        (tag for tag in commits_by_tag if _NIGHTLY_TAG.fullmatch(tag)), key=_nightly_order
    )
    following = _following_patch(base)
    version, tag = f"{following}.dev{date}", f"v{following}-nightly.{date}"
    earlier = [t for t in nightlies if _nightly_order(t)[0] < date]
    previous = earlier[-1] if earlier else ""
    if nightlies and commits_by_tag[nightlies[-1]] == head:
        return NightlyPlan(skip=True, version=version, tag=tag, previous=previous, prune=[])
    if not dry_run:
        _validate_no_nightly_on(date, nightlies)
    kept_after_tonight = KEEP - 1
    prune = nightlies[: max(len(nightlies) - kept_after_tonight, 0)]
    return NightlyPlan(skip=False, version=version, tag=tag, previous=previous, prune=prune)


def _following_patch(release: str) -> str:
    major, minor, patch = release.split(".")
    return f"{major}.{minor}.{int(patch) + 1}"


def _validate_no_nightly_on(date: str, nightlies: Iterable[str]) -> None:
    for tag in nightlies:
        if _nightly_order(tag)[0] == date:
            raise SameDateNightlyError(f"{tag} already holds the nightly for {date}")


def _nightly_order(tag: str) -> tuple[str, tuple[int, int, int]]:
    match = _NIGHTLY_TAG.fullmatch(tag)
    assert match is not None
    major, minor, patch, date = match.groups()
    return date, (int(major), int(minor), int(patch))


def _parse_ls_remote(lines: Iterable[str]) -> dict[str, str]:
    commits_by_tag: dict[str, str] = {}
    for line in lines:
        commit, _, ref = line.strip().partition("\t")
        tag = ref.removeprefix("refs/tags/")
        if tag.endswith(_PEELED):
            commits_by_tag[tag.removesuffix(_PEELED)] = commit
        else:
            commits_by_tag.setdefault(tag, commit)
    return commits_by_tag


def _is_macos_day(date: str) -> bool:
    return datetime.strptime(date, "%Y%m%d").weekday() == MACOS_WEEKDAY


def _parse_date(text: str) -> str:
    return datetime.strptime(text, "%Y%m%d").strftime("%Y%m%d")


if __name__ == "__main__":
    sys.exit(main())
