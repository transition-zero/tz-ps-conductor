from __future__ import annotations

import tomllib
from pathlib import Path
from typing import Any

import pytest
import yaml
from tz_ps_solver_sienna.pins import read_pins
from tz_ps_solver_sienna.runtime import PROJECT

from tests.support.sienna_provisioned import RUNTIME_REQUIRED_VARIABLE

_WORKFLOW = Path(__file__).resolve().parents[2] / ".github" / "workflows" / "sienna-runtime.yml"
_CONTAINERFILE = PROJECT / "Containerfile"


def _load() -> dict[str, Any]:
    loaded: dict[str, Any] = yaml.safe_load(_WORKFLOW.read_text(encoding="utf-8"))
    return loaded


def _runs(job: dict[str, Any]) -> list[str]:
    return [step["run"] for step in job["steps"] if "run" in step]


def _index_of(job: dict[str, Any], text: str) -> int:
    return next(index for index, run in enumerate(_runs(job)) if text in run)


def test_the_runtime_image_is_built_and_tested_on_hosted_linux_runners_of_each_architecture() -> (
    None
):
    # Arrange
    job = _load()["jobs"]["runtime-image"]

    # Act
    legs = {(leg["platform"], leg["runner"]) for leg in job["strategy"]["matrix"]["include"]}

    # Assert
    assert legs == {("linux/amd64", "ubuntu-24.04"), ("linux/arm64", "ubuntu-24.04-arm")}
    build = _index_of(job, "backend/runtimes/sienna/Containerfile")
    suite = _index_of(job, "runtimes/sienna/test/runtests.jl")
    assert build < suite
    assert "docker run" in _runs(job)[suite]


def test_one_multi_architecture_manifest_is_pushed_to_ghcr_on_dispatch_only() -> None:
    # Arrange
    jobs = _load()["jobs"]

    # Act
    manifest = jobs["runtime-manifest"]

    # Assert
    assert manifest["needs"] == "runtime-image"
    assert manifest["if"] == "github.event_name == 'workflow_dispatch'"
    assert manifest["permissions"] == {"contents": "read", "packages": "write"}
    assert "docker buildx imagetools create" in "\n".join(_runs(manifest))
    assert read_pins().image in str(_load()["env"])


def test_the_solves_leg_provisions_the_runtime_and_solves_through_composer() -> None:
    # Arrange
    solves = _load()["jobs"]["solves"]

    # Act
    provision = _index_of(solves, "tz-ps-composer provision sienna")
    memory = _index_of(solves, "tests/test_sienna_runtime_memory_limit.py")
    features = _index_of(solves, "tests/test_features.py")

    # Assert
    assert provision < memory < features
    assert "-m julia" in _runs(solves)[memory]
    assert "-m julia" in _runs(solves)[features]
    assert solves["env"][RUNTIME_REQUIRED_VARIABLE] == "1"
    assert not any("tests/test_examples_notebooks.py" in run for run in _runs(solves))


def test_the_solves_leg_logs_in_to_ghcr_before_it_provisions_the_runtime() -> None:
    # Arrange
    solves = _load()["jobs"]["solves"]

    # Act
    login = _index_of(solves, "docker login ghcr.io")
    provision = _index_of(solves, "tz-ps-composer provision sienna")

    # Assert
    assert solves["permissions"] == {"contents": "read", "packages": "read"}
    assert login < provision


def test_the_image_leg_builds_the_sienna_image_and_runs_the_image_tests() -> None:
    # Arrange
    image = _load()["jobs"]["image"]

    # Act
    build = "\n".join(run for run in _runs(image) if "docker build" in run)

    # Assert
    assert "--target sienna" in build
    assert "SIENNA_RUNTIME" in build
    tests = _runs(image)[_index_of(image, "tests/test_container_image.py")]
    assert "pytest" in tests
    assert "TZ_PS_IMAGE=" in str(image) and "TZ_PS_SIENNA_IMAGE=" in str(image)


def test_the_image_leg_logs_in_to_ghcr_before_it_pulls_the_runtime() -> None:
    # Arrange
    image = _load()["jobs"]["image"]

    # Act
    login = _index_of(image, "docker login ghcr.io")
    build = _index_of(image, "docker build")

    # Assert
    assert image["permissions"] == {"contents": "read", "packages": "read"}
    assert login < build


def test_the_image_leg_frees_disk_space_before_it_builds() -> None:
    # Arrange
    image = _load()["jobs"]["image"]

    # Act
    free = _index_of(image, "sudo rm -rf /usr/local/lib/android")
    build = _index_of(image, "docker build")

    # Assert
    assert free < build


def test_the_image_leg_frees_the_build_cache_before_it_installs_the_test_environment() -> None:
    # Arrange
    image = _load()["jobs"]["image"]

    # Act
    build = _index_of(image, "docker build")
    prune = _index_of(image, "docker builder prune")
    sync = _index_of(image, "uv sync")

    # Assert
    assert build < prune < sync


@pytest.mark.parametrize(
    ("architecture", "cpu_target"),
    [
        (
            "amd64",
            "generic;sandybridge,-xsaveopt,clone_all;haswell,-rdrnd,base(1);x86-64-v4,-rdrnd,base(1)",
        ),
        (
            "arm64",
            "generic;cortex-a57;thunderx2t99;carmel,clone_all;apple-m1,base(3);"
            "neoverse-512tvb,-rand,-fpac,base(3)",
        ),
    ],
)
def test_the_runtime_image_precompiles_for_the_cpu_targets_of_the_julia_binary(
    architecture: str, cpu_target: str
) -> None:
    # Act
    text = _CONTAINERFILE.read_text(encoding="utf-8")

    # Assert
    precompile = next(run for run in text.split("\nRUN ") if "Pkg.precompile()" in run)
    assert "ARG TARGETARCH" in text
    assert f"{architecture}) cpu_target='{cpu_target}'" in precompile
    assert 'JULIA_CPU_TARGET="$cpu_target"' in precompile


def test_the_runtime_image_uses_the_manifest_julia_and_builds_no_sysimage() -> None:
    # Arrange
    with (PROJECT / "Manifest.toml").open("rb") as file:
        julia_version = tomllib.load(file)["julia_version"]

    # Act
    lines = _CONTAINERFILE.read_text(encoding="utf-8").splitlines()
    base = next(line for line in lines if line.startswith("FROM ")).split()[1]

    # Assert
    assert base.startswith(f"julia:{julia_version}-")
    assert "@sha256:" in base
    text = "\n".join(lines)
    assert "Pkg.instantiate()" in text
    assert "PackageCompiler" not in text
    assert "build_sysimage" not in text
    assert not (PROJECT / "build_sysimage.jl").exists()
    assert not (PROJECT / "sysimage").exists()
