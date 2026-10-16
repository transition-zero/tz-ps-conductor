"""Refuse a Calliope registry bump that makes stored data unreadable.

A stored network holds Calliope parameters and lookups as attributes, and settings as
attributes of its Global, so five changes break one written before the bump:

  - a removed parameter, lookup or setting: the attribute is no longer declared;
  - one whose kind changed, such as a parameter that became an output: it is no longer
    accepted as written;
  - a lookup or setting whose dtype changed, or a parameter whose recorded dtype changed:
    a stored value of the old dtype no longer validates;
  - a parameter that loses its resample_method, or its series capability: a stored
    series on it is no longer accepted.

A removed output is reported but does not block: no stored input holds it. A token the
parser does not know stops the bump too, because `parse_registry` raises on it.

Usage:
    uv run python ci_scripts/check_calliope_registry_narrowing.py                     # origin/main
    uv run python ci_scripts/check_calliope_registry_narrowing.py --require-baseline  # CI
    uv run python ci_scripts/check_calliope_registry_narrowing.py A.json B.json
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from typing import Any

from tz_ps_calliope.registry import EntryKind, Registry, parse_registry

BACKEND_DIR = Path(__file__).resolve().parent.parent
ARTEFACT = Path("backend/libs/tz_ps_calliope/src/tz_ps_calliope/registry/calliope.gen.json")
BASE_REF = "origin/main"

_STORED = (EntryKind.PARAMETER, EntryKind.LOOKUP, EntryKind.SETTING)


def compare(before: Registry, after: Registry) -> tuple[list[str], list[str]]:
    """The blocking findings, then the ones only worth reporting."""
    blocking: list[str] = []
    reported: list[str] = []
    for name, old in sorted(before.entries.items()):
        new = after.entries.get(name)
        if new is None:
            if old.kind in _STORED:
                blocking.append(f"REMOVED   {old.kind} {name}")
            else:
                reported.append(f"OUTPUT GONE {old.kind} {name}")
            continue
        if old.kind in _STORED and new.kind is not old.kind:
            blocking.append(f"KIND      {name}: {old.kind} -> {new.kind}")
            continue
        # No parameter records a dtype in Calliope 0.7.0, so one is compared only when the
        # old entry has one.
        records_dtype = old.kind in (EntryKind.LOOKUP, EntryKind.SETTING) or (
            old.kind is EntryKind.PARAMETER and old.dtype is not None
        )
        if records_dtype and new.dtype != old.dtype:
            blocking.append(f"DTYPE     {old.kind} {name}: {old.dtype} -> {new.dtype}")
        if old.kind is EntryKind.PARAMETER and old.resample_method and not new.resample_method:
            blocking.append(f"RESAMPLE  parameter {name} lost its resample_method")
        elif old.kind is EntryKind.PARAMETER and old.series and not new.series:
            blocking.append(f"SERIES    parameter {name} no longer accepts a series")
    return blocking, reported


def _report(blocking: list[str], reported: list[str]) -> tuple[int, list[str]]:
    for line in reported:
        print(f"  {line}")
    if blocking:
        print("This bump makes stored networks unreadable. Decide what happens to them first:")
        for line in blocking:
            print(f"  {line}")
        return 1, blocking
    print("No narrowing: every stored parameter, lookup and setting stays readable.")
    return 0, []


def _parse(text: str) -> Registry:
    document: dict[str, Any] = json.loads(text)
    return parse_registry(document)


def run(before_path: str, after_path: str) -> tuple[int, list[str]]:
    before = _parse(Path(before_path).read_text(encoding="utf-8"))
    after = _parse(Path(after_path).read_text(encoding="utf-8"))
    return _report(*compare(before, after))


def _git(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        cwd=BACKEND_DIR.parent,
    )


def _main_against_the_base_ref(require_baseline: bool) -> int:
    if _git("rev-parse", "--verify", "--quiet", f"{BASE_REF}^{{commit}}").returncode != 0:
        print(f"cannot read {BASE_REF}; nothing to compare.")
        return 1 if require_baseline else 0
    shown = _git("show", f"{BASE_REF}:{ARTEFACT.as_posix()}")
    if shown.returncode != 0:
        # The artefact's first commit: there is no earlier version to narrow.
        print(f"{BASE_REF} holds no {ARTEFACT}; nothing to compare.")
        return 0
    current = (BACKEND_DIR.parent / ARTEFACT).read_text(encoding="utf-8")
    if shown.stdout == current:
        print(f"registry artefact is unchanged against {BASE_REF}; nothing to compare.")
        return 0
    return _report(*compare(_parse(shown.stdout), _parse(current)))[0]


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    # A local run without the base ref says so and passes; CI passes --require-baseline,
    # so an unreachable ref fails the build rather than switching the gate off.
    require_baseline = "--require-baseline" in args
    if require_baseline:
        args.remove("--require-baseline")
    unknown = [arg for arg in args if arg.startswith("-")]
    if unknown or len(args) not in (0, 2):
        print(f"unusable arguments: {' '.join(args)}")
        print(__doc__.split("Usage:")[1].strip())
        return 2
    if len(args) == 2:
        return run(args[0], args[1])[0]
    return _main_against_the_base_ref(require_baseline)


if __name__ == "__main__":
    sys.exit(main())
