from __future__ import annotations

from pathlib import Path
from typing import Any

import yaml

from tests.support.sienna_provisioned import RUNTIME_REQUIRED_VARIABLE

_WORKFLOW = Path(__file__).resolve().parents[2] / ".github" / "workflows" / "sienna-runtime.yml"


def _load() -> dict[str, Any]:
    loaded: dict[str, Any] = yaml.safe_load(_WORKFLOW.read_text(encoding="utf-8"))
    return loaded


def _runs(job: dict[str, Any]) -> list[str]:
    return [step["run"] for step in job["steps"] if "run" in step]


def _index_of(job: dict[str, Any], text: str) -> int:
    return next(index for index, run in enumerate(_runs(job)) if text in run)


def test_the_runtime_suite_runs_on_macos_arm_linux_and_windows() -> None:
    # Arrange
    jobs = _load()["jobs"]

    # Act
    runtime = jobs["runtime"]
    image = jobs["image"]

    # Assert
    assert set(runtime["strategy"]["matrix"]["os"]) == {
        "macos-self-hosted",
        "ubuntu-24.04",
        "windows-2025",
    }
    assert '["self-hosted", "macOS", "ARM64"]' in runtime["runs-on"]
    provision = _index_of(runtime, "tz-ps-composer provision sienna")
    suite = _index_of(runtime, "runtimes/sienna/test/runtests.jl")
    memory = _index_of(runtime, "tests/test_sienna_runtime_memory_limit.py")
    solves = _index_of(runtime, "tests/test_features.py")
    assert provision < suite < memory < solves
    assert "-m julia" in _runs(runtime)[memory]
    assert "-m julia" in _runs(runtime)[solves]
    assert runtime["env"][RUNTIME_REQUIRED_VARIABLE] == "1"
    assert not any("tests/test_examples_notebooks.py" in run for run in _runs(runtime))
    build = "\n".join(run for run in _runs(image) if "docker build" in run)
    assert "--target sienna" in build
    assert '-sienna"' in build
    tests = _runs(image)[_index_of(image, "tests/test_container_image.py")]
    assert "TZ_PS_IMAGE=" in str(image) and "TZ_PS_SIENNA_IMAGE=" in str(image)
    assert "pytest" in tests
