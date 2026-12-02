from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
import yaml

_REPO = Path(__file__).parents[2]
_SCRIPT = _REPO / "backend" / "ci_scripts" / "ci_areas.py"
_NONE = {
    "common": False,
    "postgresql": False,
    "calliope": False,
    "pypsa_drift": False,
    "calliope_drift": False,
    "grammar_drift": False,
}


def _areas(
    *paths: str,
    event: str = "pull_request",
    action: str = "synchronize",
    label: str = "",
    labels: tuple[str, ...] = (),
) -> dict[str, bool]:
    completed = subprocess.run(
        [sys.executable, str(_SCRIPT), "--event", event, "--action", action]
        + ["--label", label, "--labels", json.dumps(list(labels))],
        input="\n".join(paths),
        capture_output=True,
        text=True,
        check=True,
    )
    lines = (line.partition("=") for line in completed.stdout.splitlines())
    return {name: value == "true" for name, _, value in lines}


@pytest.mark.parametrize(
    ("paths", "labels", "needed"),
    [
        (["backend/src/tz_ps_conductor/network.py"], (), set()),
        (["backend/libs/tz_ps_datawarehouse/src/x.py"], (), {"postgresql"}),
        (
            ["backend/libs/tz_ps_solver_calliope/src/x.py"],
            (),
            {"calliope", "calliope_drift"},
        ),
        (
            ["backend/libs/tz_ps_solver_calliope/pyproject.toml"],
            (),
            {"calliope", "calliope_drift", "pypsa_drift"},
        ),
        (["contracts/grammar/Expression.g4"], (), {"grammar_drift"}),
        (
            ["backend/src/tz_ps_conductor/network.py"],
            ("calliope", "postgresql"),
            {"calliope", "postgresql"},
        ),
        (
            ["backend/uv.lock"],
            (),
            {"postgresql", "calliope", "pypsa_drift", "calliope_drift"},
        ),
        (["backend/ci_scripts/ci_areas.py"], (), set(_NONE) - {"common"}),
    ],
)
def test_a_pull_request_runs_the_common_jobs_and_the_areas_it_touches(
    paths: list[str], labels: tuple[str, ...], needed: set[str]
) -> None:
    # Act
    areas = _areas(*paths, labels=labels)

    # Assert
    assert areas == {**_NONE, "common": True, **dict.fromkeys(needed, True)}


def test_a_push_runs_every_job() -> None:
    # Act
    areas = _areas(event="push", action="")

    # Assert
    assert areas == dict.fromkeys(_NONE, True)


@pytest.mark.parametrize(
    ("label", "paths", "needed"),
    [
        ("calliope", ["backend/src/tz_ps_conductor/network.py"], {"calliope"}),
        ("postgresql", ["backend/src/tz_ps_conductor/network.py"], {"postgresql"}),
        ("calliope", ["backend/libs/tz_ps_calliope/src/x.py"], set()),
        ("windows", ["backend/libs/tz_ps_calliope/src/x.py"], set()),
    ],
)
def test_a_labelled_run_runs_only_what_the_label_adds(
    label: str, paths: list[str], needed: set[str]
) -> None:
    # Act
    areas = _areas(*paths, action="labeled", label=label, labels=(label,))

    # Assert
    assert areas == {**_NONE, **dict.fromkeys(needed, True)}


def _jobs(workflow: str) -> dict[str, Any]:
    text = (_REPO / ".github" / "workflows" / workflow).read_text(encoding="utf-8")
    jobs: dict[str, Any] = yaml.safe_load(text)["jobs"]
    return jobs


def _compact(value: object) -> str:
    return "".join(str(value).split())


def test_every_area_the_script_names_switches_its_jobs() -> None:
    # Arrange
    jobs = _jobs("backend.yml")
    tests = jobs["tests"]["with"]
    drift = jobs["drift"]["with"]

    # Assert
    assert set(jobs["changes"]["outputs"]) == set(_NONE)
    wired = {
        "common": tests["common"],
        "postgresql": tests["postgresql"],
        "calliope": tests["calliope"],
        "pypsa_drift": drift["pypsa"],
        "calliope_drift": drift["calliope"],
        "grammar_drift": drift["grammar"],
    }
    for name, value in wired.items():
        assert _compact(value) == f"${{{{needs.changes.outputs.{name}=='true'}}}}", name


def test_the_nightly_runs_every_drift_check() -> None:
    # Act
    [drift] = [
        job
        for job in _jobs("nightly-release.yml").values()
        if job.get("uses") == "./.github/workflows/backend-drift.yml"
    ]

    # Assert
    assert set(drift["with"]) == {"python"}
    assert "drift" in _jobs("nightly-release.yml")["build"]["needs"]
