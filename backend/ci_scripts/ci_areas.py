"""Say which of backend.yml's optional jobs a run needs, as GITHUB_OUTPUT lines.

    git diff --name-only HEAD^1 HEAD | python3 backend/ci_scripts/ci_areas.py \\
        --event pull_request --action synchronize --labels '["calliope"]'

stdin lists the paths the pull request changes, one per line. A run that is not a pull
request needs every job. A `labeled` run needs only the job its label opts into, and only
when the paths did not already run it.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Callable, Iterable, Sequence

# A change to how CI chooses its jobs runs every job, so the change is tested by what it
# would skip.
_EVERY = {
    ".github/workflows/backend.yml",
    ".github/workflows/backend-tests.yml",
    ".github/workflows/backend-drift.yml",
    "backend/ci_scripts/ci_areas.py",
}

_POSTGRESQL = (
    "backend/libs/tz_ps_datawarehouse/",
    "backend/libs/tz_ps_durable_runner/",
    "backend/libs/tz_ps_testing/",
    "backend/uv.lock",
    "backend/alembic.ini",
    "backend/tests/conftest.py",
    "backend/tests/postgresql_expected_failures.txt",
)

# Calliope's own libraries, scripts, fixtures and example notebooks carry its name, and
# the version it runs is pinned in the lock and in backend/pyproject.toml. A Calliope test
# in a file without the name, or a `@calliope` scenario, runs on a PR only with the label.
_CALLIOPE_FILES = (
    "backend/uv.lock",
    "backend/pyproject.toml",
    "backend/conftest.py",
)

_PYPSA_DRIFT = (
    "backend/uv.lock",
    "backend/Makefile",
    "backend/release/",
    "backend/libs/tz_ps_pypsa/",
    "backend/ci_scripts/generate_registry.py",
    "backend/ci_scripts/check_registry_narrowing.py",
    "backend/ci_scripts/generate_release_manifest.py",
)

_CALLIOPE_DRIFT_FILES = (
    "backend/Makefile",
    "backend/libs/tz_ps_models/src/tz_ps_models/values.py",
)

_GRAMMAR_DRIFT = (
    "contracts/grammar/",
    "backend/libs/tz_ps_expressions/src/tz_ps_expressions/_generated/",
    "backend/ci_scripts/generate_grammar.py",
    "backend/Makefile",
)

_LABELLED = {"postgresql", "calliope"}


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--event", required=True)
    parser.add_argument("--action", default="")
    parser.add_argument("--label", default="", help="the label a `labeled` run added")
    parser.add_argument("--labels", default="[]", type=json.loads, help="the PR's labels")
    args = parser.parse_args(argv)
    paths = [line.strip() for line in sys.stdin if line.strip()]
    areas = choose_areas(args.event, args.action, args.label, args.labels, paths)
    for name, needed in areas.items():
        print(f"{name}={str(needed).lower()}")
    return 0


def choose_areas(
    event: str, action: str, label: str, labels: Iterable[str], paths: Sequence[str]
) -> dict[str, bool]:
    names = ["common", "postgresql", "calliope", "pypsa_drift", "calliope_drift", "grammar_drift"]
    if event != "pull_request":
        return dict.fromkeys(names, True)

    every = any(path in _EVERY for path in paths)

    def touched(matches: Callable[[str], bool]) -> bool:
        return every or any(matches(path) for path in paths)

    by_paths = {
        "postgresql": touched(_under(_POSTGRESQL)),
        "calliope": touched(_is_calliope),
        "pypsa_drift": touched(_is_pypsa_drift),
        "calliope_drift": touched(
            lambda path: (
                (_is_calliope(path) and path.startswith("backend/"))
                or path in _CALLIOPE_DRIFT_FILES
            )
        ),
        "grammar_drift": touched(_under(_GRAMMAR_DRIFT)),
    }
    if action == "labeled":
        areas = dict.fromkeys(names, False)
        if label in _LABELLED and not by_paths[label]:
            areas[label] = True
        return areas

    opted_in = _LABELLED.intersection(labels)
    return {
        "common": True,
        **by_paths,
        **{name: by_paths[name] or name in opted_in for name in _LABELLED},
    }


def _under(entries: Sequence[str]) -> Callable[[str], bool]:
    def matches(path: str) -> bool:
        return any(
            path.startswith(entry) if entry.endswith("/") else path == entry for entry in entries
        )

    return matches


def _is_calliope(path: str) -> bool:
    return path in _CALLIOPE_FILES or (
        path.startswith(("backend/", "docs/examples/")) and "calliope" in path.lower()
    )


def _is_pypsa_drift(path: str) -> bool:
    # The release manifest lists every workspace member, read from their pyproject files.
    return _under(_PYPSA_DRIFT)(path) or (
        path.startswith("backend/") and path.endswith("/pyproject.toml")
    )


if __name__ == "__main__":
    sys.exit(main())
