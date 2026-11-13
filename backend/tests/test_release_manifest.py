from __future__ import annotations

import importlib.util
import re
import shutil
import sys
import tomllib
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

_BACKEND = Path(__file__).parents[1]


def _load_generator() -> ModuleType:
    path = _BACKEND / "ci_scripts" / "generate_release_manifest.py"
    spec = importlib.util.spec_from_file_location("generate_release_manifest", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


gen = _load_generator()


def _committed() -> dict[str, Any]:
    with gen.MANIFEST.open("rb") as file:
        loaded: dict[str, Any] = tomllib.load(file)
    return loaded


def _name(requirement: str) -> str:
    match = re.match(r"[A-Za-z0-9][A-Za-z0-9._-]*", requirement)
    assert match is not None
    return re.sub(r"[-_.]+", "-", match.group()).lower()


def _workspace_distributions() -> set[str]:
    pyprojects = [_BACKEND / "pyproject.toml", *_BACKEND.glob("libs/*/pyproject.toml")]
    return {_name(tomllib.loads(path.read_text("utf-8"))["project"]["name"]) for path in pyprojects}


def _copy_workspace(destination: Path) -> Path:
    for pyproject in [_BACKEND / "pyproject.toml", *_BACKEND.glob("libs/*/pyproject.toml")]:
        target = destination / pyproject.relative_to(_BACKEND)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(pyproject, target)
    shutil.copy(gen.MANIFEST, destination / "release.toml")
    return destination


def test_the_committed_manifest_matches_the_generator() -> None:
    assert gen.main(["--check"]) == 0


def test_a_member_dependency_added_without_regenerating_fails_the_check(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    workspace = _copy_workspace(tmp_path)
    member = workspace / "libs" / "tz_ps_models" / "pyproject.toml"
    member.write_text(
        member.read_text("utf-8").replace('"pydantic>=2.12"', '"pydantic>=2.12", "rich>=13"'),
        encoding="utf-8",
    )
    monkeypatch.setattr(gen, "BACKEND_DIR", workspace)
    monkeypatch.setattr(gen, "MANIFEST", workspace / "release.toml")

    # Act
    exit_code = gen.main(["--check"])

    # Assert
    assert exit_code == 1
    assert "make release-manifest" in capsys.readouterr().out


def test_the_manifest_names_no_workspace_distribution() -> None:
    named = {_name(requirement) for requirement in _committed()["project"]["dependencies"]}

    assert named & _workspace_distributions() == set()


def test_the_manifest_ships_nothing_from_the_test_fixtures() -> None:
    text = gen.MANIFEST.read_text("utf-8")

    assert "tz_ps_testing" not in text
    assert "tz-ps-testing" not in text
    assert "pytest" not in text


def test_a_workspace_extra_a_member_needs_is_folded_in() -> None:
    dependencies = _committed()["project"]["dependencies"]

    assert "sqlalchemy>=2" in dependencies
    assert "alembic>=1.19.1" in dependencies


def test_the_postgresql_driver_installs_only_with_its_extra() -> None:
    project = _committed()["project"]

    assert not any(_name(requirement) == "asyncpg" for requirement in project["dependencies"])
    assert "asyncpg>=0.30" in project["optional-dependencies"]["postgresql"]


def test_the_manifest_carries_every_entry_point_and_both_scripts() -> None:
    project = _committed()["project"]

    assert project["scripts"] == {
        "tz-ps-composer": "tz_ps_app.__main__:main",
        "tz-ps-http": "tz_ps_http.__main__:main",
    }
    assert project["entry-points"] == {
        "tz_ps_composer.frameworks": {"tz-ps-pypsa": "tz_ps_pypsa:PyPSAFramework"},
        "tz_ps_composer.file_loaders": {"pypsa": "tz_ps_reader_pypsa.loader:load_pypsa_network"},
        "tz_ps_runner.solvers": {"pypsa": "tz_ps_solver_pypsa:PyPSASolver"},
        "tz_ps_composer.solve_runtimes": {"pypsa": "tz_ps_solver_pypsa.solve"},
        "tz_ps_composer.library_loggers": {"pypsa": "pypsa", "linopy": "linopy"},
        "tz_ps_workflow.steps": {"workflow": "tz_ps_workflow.steps"},
        "tz_ps_composer.workflow_runs": {"engine": "tz_ps_workflow._durable_runs:WorkflowEngine"},
        "tz_ps_datawarehouse.warehouses": {
            "GIT": "tz_ps_datawarehouse.adapters.outbound.git_document_store.backends:GitBackend",
            "NON_VERSIONED": (
                "tz_ps_datawarehouse.adapters.outbound.git_document_store.backends"
                ":NonVersionedBackend"
            ),
            "POSTGRESQL": (
                "tz_ps_datawarehouse.adapters.outbound.postgresql.backend:PostgresqlBackend"
            ),
        },
    }


@pytest.mark.parametrize(
    ("table", "name"),
    [
        ('[project.entry-points."tz_ps_runner.solvers"]', "pypsa"),
        ("[project.scripts]", "tz-ps-http"),
    ],
)
def test_a_name_two_members_point_at_different_targets_fails_the_build(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, table: str, name: str
) -> None:
    # Arrange
    workspace = _copy_workspace(tmp_path)
    member = workspace / "libs" / "tz_ps_models" / "pyproject.toml"
    member.write_text(
        member.read_text("utf-8") + f'\n{table}\n{name} = "tz_ps_models:Elsewhere"\n',
        encoding="utf-8",
    )
    monkeypatch.setattr(gen, "BACKEND_DIR", workspace)

    # Act / Assert
    with pytest.raises(ValueError, match=name):
        gen.build_manifest(workspace)


def test_a_name_two_members_point_at_the_same_target_is_kept_once(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    workspace = _copy_workspace(tmp_path)
    member = workspace / "libs" / "tz_ps_models" / "pyproject.toml"
    member.write_text(
        member.read_text("utf-8")
        + '\n[project.entry-points."tz_ps_runner.solvers"]\n'
        + 'pypsa = "tz_ps_solver_pypsa:PyPSASolver"\n',
        encoding="utf-8",
    )

    # Act
    manifest = gen.build_manifest(workspace)

    # Assert
    assert manifest["project"]["entry-points"] == _committed()["project"]["entry-points"]


def _not_released_directories() -> set[str]:
    return {name.replace("-", "_") for name in gen._NOT_RELEASED}


def test_the_wheel_holds_every_shipped_package_and_the_frontend() -> None:
    hatch = _committed()["tool"]["hatch"]["build"]
    shipped = sorted(
        path.parent.relative_to(_BACKEND).as_posix() + f"/src/{path.parent.name}"
        for path in _BACKEND.glob("libs/*/pyproject.toml")
        if path.parent.name not in _not_released_directories()
    )

    assert hatch["targets"]["wheel"]["packages"] == ["src/tz_ps_composer", *shipped]
    assert hatch["artifacts"] == ["libs/tz_ps_app/src/tz_ps_app/static"]


def test_no_package_in_the_not_released_set_is_shipped() -> None:
    # Arrange
    packages = _committed()["tool"]["hatch"]["build"]["targets"]["wheel"]["packages"]
    shipped = {Path(package).name for package in packages}

    # Assert
    assert {
        "tz-ps-testing",
        "tz-ps-calliope",
        "tz-ps-reader-calliope",
        "tz-ps-solver-calliope",
        "tz-ps-sienna",
        "tz-ps-reader-sienna",
        "tz-ps-writer-sienna",
        "tz-ps-sienna-hdf5",
        "tz-ps-solver-sienna",
    } == gen._NOT_RELEASED
    assert shipped & _not_released_directories() == set()
    assert "tz_ps_calliope" in {
        path.parent.name for path in _BACKEND.glob("libs/*/pyproject.toml")
    }, "the set is checked against nothing unless a Calliope member exists"


def test_no_sienna_package_is_in_the_release_wheel() -> None:
    # Arrange
    project = _committed()["project"]
    packages = _committed()["tool"]["hatch"]["build"]["targets"]["wheel"]["packages"]
    sienna = {path.parent.name for path in _BACKEND.glob("libs/*sienna*/pyproject.toml")}

    # Assert
    assert {"tz_ps_sienna", "tz_ps_reader_sienna", "tz_ps_writer_sienna"} <= sienna, (
        "a Sienna member is missing"
    )
    assert {Path(package).name for package in packages} & sienna == set()
    named = {_name(requirement) for requirement in project["dependencies"]}
    assert named & {"power-openapi-models", "h5py"} == set()
    # The committed manifest could be stale; the one the members build now must agree.
    built = gen.build_manifest(_BACKEND)["tool"]["hatch"]["build"]["targets"]["wheel"]
    assert {Path(package).name for package in built["packages"]} & sienna == set()


@pytest.mark.parametrize("dependency", ["power-openapi-models==0.2.0", "h5py>=3"])
def test_a_shipped_member_depending_on_a_sienna_library_fails_the_build(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, dependency: str
) -> None:
    # Arrange
    workspace = _copy_workspace(tmp_path)
    member = workspace / "libs" / "tz_ps_models" / "pyproject.toml"
    member.write_text(
        member.read_text("utf-8").replace('"pydantic>=2.12"', f'"pydantic>=2.12", "{dependency}"'),
        encoding="utf-8",
    )
    monkeypatch.setattr(gen, "BACKEND_DIR", workspace)

    # Act / Assert
    with pytest.raises(ValueError, match=_name(dependency)):
        gen.build_manifest(workspace)


def test_the_committed_manifest_carries_no_version() -> None:
    assert "version" not in _committed()["project"]


def test_staging_stamps_the_version_beside_every_package(tmp_path: Path) -> None:
    # Arrange
    destination = tmp_path / "release"

    # Act
    gen.main(["--stage", str(destination), "--version", "1.2.3"])

    # Assert
    staged = tomllib.loads((destination / "pyproject.toml").read_text("utf-8"))
    assert staged["project"].pop("version") == "1.2.3"
    assert staged == _committed()
    packages = staged["tool"]["hatch"]["build"]["targets"]["wheel"]["packages"]
    assert all((destination / package / "__init__.py").is_file() for package in packages)
    assert not list(destination.rglob("__pycache__"))


@pytest.mark.parametrize(
    "version", ["1 2", "1.2", "v1.2.3", "1.2.3-rc1", "1.2.3+", "1.2.3.dev", "1.2.3.dev1x", "$(rm)"]
)
def test_staging_refuses_a_version_the_release_flow_does_not_make(
    tmp_path: Path, version: str
) -> None:
    # Arrange
    destination = tmp_path / "release"

    # Act / Assert
    with pytest.raises(SystemExit):
        gen.main(["--stage", str(destination), "--version", version])
    assert not destination.exists()


@pytest.mark.parametrize("version", ["1.2.3", "0.1.1.dev20261005", "0.0.0+pr459.596f3f9"])
def test_the_version_check_accepts_every_version_the_release_flow_makes(version: str) -> None:
    assert gen.main(["--validate-version", version]) == 0


def test_the_version_check_refuses_a_bad_version_before_the_stage_is_removed() -> None:
    recipe = (_BACKEND / "Makefile").read_text("utf-8").split("\nrelease:\n", 1)[1]
    lines = [line.strip() for line in recipe.splitlines()]

    assert lines.index(
        "uv run python ci_scripts/generate_release_manifest.py --validate-version '$(VERSION)'"
    ) < lines.index("rm -rf build/release")
    assert (
        "uv run python ci_scripts/generate_release_manifest.py"
        " --stage build/release --version '$(VERSION)'"
    ) in lines


def test_staging_refuses_a_destination_that_is_not_empty(tmp_path: Path) -> None:
    # Arrange
    destination = tmp_path / "release"
    destination.mkdir()
    (destination / "stale.py").write_text("", encoding="utf-8")

    # Act / Assert
    with pytest.raises(FileExistsError):
        gen.main(["--stage", str(destination), "--version", "1.2.3"])
    assert not (destination / "pyproject.toml").exists()


def test_the_drift_check_runs_in_ci() -> None:
    import yaml

    workflow = _BACKEND.parent / ".github" / "workflows" / "backend.yml"
    jobs = yaml.safe_load(workflow.read_text(encoding="utf-8"))["jobs"]
    running = {
        name: [
            step
            for step in job.get("steps", [])
            if "release-manifest-check" in str(step.get("run"))
        ]
        for name, job in jobs.items()
    }
    holders = [name for name, steps in running.items() if steps]

    assert holders, "no step in backend.yml runs release-manifest-check"
    for name in holders:
        job = jobs[name]
        assert "if" not in job, f"{name} runs the check but is conditionally disabled"
        assert all("if" not in jobs[needed] for needed in _needs(job))
        assert all("if" not in step for step in running[name])


def _needs(job: dict[str, Any]) -> list[str]:
    needs = job.get("needs", [])
    return [needs] if isinstance(needs, str) else list(needs)
