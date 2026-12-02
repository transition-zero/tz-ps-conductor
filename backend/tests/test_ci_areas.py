from __future__ import annotations

import json
import subprocess
import sys
from typing import Any

import pytest
import yaml
from tz_ps_testing.paths import REPOSITORY

_SCRIPT = REPOSITORY / "backend" / "ci_scripts" / "ci_areas.py"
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
    labels: tuple[str, ...] = (),
) -> dict[str, bool]:
    completed = subprocess.run(
        [sys.executable, str(_SCRIPT), "--event", event, "--labels", json.dumps(list(labels))],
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
        (["backend/Makefile"], (), {"pypsa_drift", "calliope_drift", "grammar_drift"}),
        (["docs/examples/calliope/a.ipynb"], (), {"calliope"}),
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
        ([".github/workflows/ci.yml"], (), set(_NONE) - {"common"}),
        (["backend/ci_scripts/ci_changes.py"], (), set(_NONE) - {"common"}),
        ([".github/workflows/backend-main.yml"], (), set(_NONE) - {"common"}),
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
    areas = _areas(event="push")

    # Assert
    assert areas == dict.fromkeys(_NONE, True)


@pytest.mark.parametrize("labels", [("windows",), ("calliope",), ("PR Ready", "postgresql")])
def test_a_label_never_turns_the_common_jobs_off(labels: tuple[str, ...]) -> None:
    # A run after a label is added must test as much as the run it cancelled, or a red
    # `tests` could turn green on the same commit.
    # Act
    areas = _areas("backend/src/tz_ps_conductor/network.py", labels=labels)

    # Assert
    assert areas["common"] is True


def test_the_workflow_passes_the_script_only_the_event_and_the_labels() -> None:
    # Arrange
    steps = _jobs("backend.yml")["changes"]["steps"]
    [step] = [step for step in steps if step.get("id") == "choose"]

    # Assert
    assert '--event "$EVENT" --labels "$LABELS"' in step["run"]
    assert "--action" not in step["run"]
    assert "--label " not in step["run"]


def _jobs(workflow: str) -> dict[str, Any]:
    text = (REPOSITORY / ".github" / "workflows" / workflow).read_text(encoding="utf-8")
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
    # Arrange
    jobs = _jobs("nightly-release.yml")
    callee = REPOSITORY / ".github" / "workflows" / "backend-drift.yml"
    inputs = yaml.safe_load(callee.read_text(encoding="utf-8"))[True]["workflow_call"]["inputs"]

    # Act
    [drift] = [
        job for job in jobs.values() if job.get("uses") == "./.github/workflows/backend-drift.yml"
    ]

    # Assert
    assert "if" not in drift
    assert set(drift["with"]) == {"python"}
    assert all(spec["default"] is True for name, spec in inputs.items() if name != "python")
    assert "drift" in jobs["build"]["needs"]
