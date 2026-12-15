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
from tz_ps_testing.paths import REPOSITORY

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
        "tz-ps-conductor": "tz_ps_app.__main__:main",
        "tz-ps-http": "tz_ps_http.__main__:main",
    }
    assert project["entry-points"] == {
        "tz_ps_conductor.frameworks": {"tz-ps-pypsa": "tz_ps_pypsa:PyPSAFramework"},
        "tz_ps_conductor.network_file_formats": {"pypsa-netcdf": "tz_ps_files_pypsa:PyPSANetCDF"},
        "tz_ps_conductor.demo_data": {"conductor": "tz_ps_demo_data:build_demo_project"},
        "tz_ps_runner.solvers": {"pypsa": "tz_ps_solver_pypsa:PyPSASolver"},
        "tz_ps_conductor.solve_runtimes": {"pypsa": "tz_ps_solver_pypsa.solve"},
        "tz_ps_conductor.library_loggers": {"pypsa": "pypsa", "linopy": "linopy"},
        "tz_ps_workflow.steps": {"workflow": "tz_ps_workflow.steps"},
        "tz_ps_conductor.workflow_runs": {"engine": "tz_ps_workflow._durable_runs:WorkflowEngine"},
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


_NOT_RELEASED = {
    "tz-ps-testing",
    "tz-ps-calliope",
    "tz-ps-files-calliope",
    "tz-ps-solver-calliope",
}


def _not_released_directories() -> set[str]:
    return {name.replace("-", "_") for name in _NOT_RELEASED}


def test_the_wheel_holds_every_shipped_package_and_the_frontend() -> None:
    hatch = _committed()["tool"]["hatch"]["build"]
    shipped = sorted(
        path.parent.relative_to(_BACKEND).as_posix() + f"/src/{path.parent.name}"
        for path in _BACKEND.glob("libs/*/pyproject.toml")
        if path.parent.name not in _not_released_directories()
    )

    assert hatch["targets"]["wheel"]["packages"] == ["src/tz_ps_conductor", *shipped]
    assert hatch["artifacts"] == ["libs/tz_ps_app/src/tz_ps_app/static"]


def test_the_released_members_listed_are_every_member_but_those_that_say_they_are_not(
    capsys: pytest.CaptureFixture[str],
) -> None:
    assert gen.main(["--list-released"]) == 0

    assert set(capsys.readouterr().out.split()) == _workspace_distributions() - _NOT_RELEASED


def test_a_member_that_says_it_is_not_released_leaves_the_wheel(tmp_path: Path) -> None:
    # Arrange
    workspace = _copy_workspace(tmp_path)
    member = workspace / "libs" / "tz_ps_solver_pypsa" / "pyproject.toml"
    with member.open("a", encoding="utf-8") as file:
        file.write("\n[tool.tz-ps-conductor]\nreleased = false\n")

    # Act
    manifest = gen.build_manifest(workspace)

    # Assert
    packages = manifest["tool"]["hatch"]["build"]["targets"]["wheel"]["packages"]
    assert "libs/tz_ps_solver_pypsa/src/tz_ps_solver_pypsa" not in packages
    solvers = manifest["project"]["entry-points"].get("tz_ps_runner.solvers", {})
    assert "pypsa" not in solvers


def test_a_released_value_that_is_not_a_boolean_is_refused(tmp_path: Path) -> None:
    # Arrange
    workspace = _copy_workspace(tmp_path)
    member = workspace / "libs" / "tz_ps_solver_pypsa" / "pyproject.toml"
    with member.open("a", encoding="utf-8") as file:
        file.write('\n[tool.tz-ps-conductor]\nreleased = "false"\n')

    # Act / Assert
    with pytest.raises(ValueError, match="tz-ps-solver-pypsa: released"):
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


def test_the_manifest_declares_the_licence_and_its_files() -> None:
    # Act
    project = _committed()["project"]

    # Assert
    assert project["license"] == "Apache-2.0 AND MIT"
    assert project["license-files"] == ["LICENSE", "NOTICE", "LICENSES/MIT.txt"]


def _load_python_versions() -> ModuleType:
    path = _BACKEND / "ci_scripts" / "python_versions.py"
    spec = importlib.util.spec_from_file_location("python_versions", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def test_the_manifest_carries_what_the_pypi_page_shows() -> None:
    # Act
    project = _committed()["project"]

    # Assert
    assert project["readme"] == "README.md"
    assert project["authors"] == [{"name": "TransitionZero", "email": "info@transitionzero.org"}]
    assert project["keywords"]
    assert project["urls"]["Repository"] == "https://github.com/transition-zero/tz-ps-conductor"
    assert all(url.startswith("https://") for url in project["urls"].values())


def test_a_pre_release_and_its_release_carry_one_development_status() -> None:
    # PyPI refuses a classifier it does not know, and a release's upload cannot be made
    # again, so the release candidate must have sent the line the release sends. Staging
    # changes the version alone, so the committed line is every version's.
    statuses = [c for c in _committed()["project"]["classifiers"] if c.startswith("Development")]

    assert statuses == ["Development Status :: 5 - Production/Stable"]


def test_the_python_classifiers_are_the_versions_requires_python_admits() -> None:
    # Arrange
    project = _committed()["project"]
    prefix = "Programming Language :: Python :: "

    # Act
    named = [c.removeprefix(prefix) for c in project["classifiers"] if c.startswith(prefix)]

    # Assert
    supported = _load_python_versions().list_supported_versions(project["requires-python"])
    assert named == supported


def test_staging_copies_the_readme_the_manifest_names(tmp_path: Path) -> None:
    # Arrange
    destination = tmp_path / "release"

    # Act
    gen.main(["--stage", str(destination), "--version", "1.2.3"])

    # Assert
    # hatchling fails the build when `project.readme` names a file the staged folder lacks.
    staged = destination / _committed()["project"]["readme"]
    assert staged.read_text(encoding="utf-8") == gen.README.read_text(encoding="utf-8")


def test_every_link_and_image_of_the_readme_is_a_whole_url() -> None:
    # PyPI resolves no path against the repository, so a relative link or image breaks.
    readme = gen.README.read_text(encoding="utf-8")

    # Act
    inline = re.findall(r"\]\(([^)\s]+)", readme)
    references = re.findall(r"^\s*\[[^\]]+\]:\s*(\S+)", readme, re.MULTILINE)
    html = re.findall(r"(?:href|src)=[\"']([^\"']+)", readme)

    # Assert
    assert inline
    targets = [*inline, *references, *html]
    assert [target for target in targets if not target.startswith("https://")] == []
    assert "<img" not in readme


def test_the_image_build_copies_every_licence_file() -> None:
    # No CI job builds the Dockerfile, so a licence file it does not copy fails only there.
    dockerfile = (REPOSITORY / "Dockerfile").read_text(encoding="utf-8")
    wheel_stage = dockerfile.partition(" AS wheel\n")[2].partition("\nFROM ")[0]

    # Act
    copied = {
        source
        for line in wheel_stage.splitlines()
        if line.startswith("COPY ") and "--from" not in line
        for source in line.split()[1:-1]
    }

    # Assert
    assert set(gen.LICENCE_FILES) <= copied


def test_staging_ships_the_pypsa_and_calliope_credits(tmp_path: Path) -> None:
    # Arrange
    destination = tmp_path / "release"

    # Act
    gen.main(["--stage", str(destination), "--version", "1.2.3"])

    # Assert
    mit = (destination / "LICENSES" / "MIT.txt").read_text(encoding="utf-8")
    assert "Copyright (c) 2015-2026 PyPSA contributors" in mit
    assert "The above copyright notice and this permission notice shall be included" in mit
    notice = (destination / "NOTICE").read_text(encoding="utf-8")
    assert "PyPSA v1.4.0" in notice
    assert "Copyright since 2013 Calliope contributors listed in AUTHORS" in notice


def test_the_manifest_requires_a_hatchling_that_writes_the_licence_expression() -> None:
    # Act
    requires = _committed()["build-system"]["requires"]

    # Assert
    # 1.27 is the first hatchling that writes `project.license` as `License-Expression`.
    # A measured build of the staged manifest on 1.26 carries no licence in its metadata,
    # or carries the old free-text `License` field, so the wheel loses the declaration
    # this file exists to make.
    assert requires == ["hatchling>=1.27"]


def test_staging_copies_every_licence_file_the_manifest_declares(tmp_path: Path) -> None:
    # Arrange
    destination = tmp_path / "release"

    # Act
    gen.main(["--stage", str(destination), "--version", "1.2.3"])

    # Assert
    # PEP 639 resolves each glob against the project root, which is the staged folder, so
    # a declared file that is not copied there fails the build.
    declared = _committed()["project"]["license-files"]
    assert [name for name in declared if not (destination / name).is_file()] == []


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


@pytest.mark.parametrize(
    "version", ["1.2.3", "0.1.1.dev20261005", "1.3.0rc1", "1.3.0b12", "0.0.0+pr459.596f3f9"]
)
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

    workflow = REPOSITORY / ".github" / "workflows" / "backend-drift.yml"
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

    assert holders, "no step in backend-drift.yml runs release-manifest-check"
    for name in holders:
        job = jobs[name]
        assert job["if"] == "inputs.pypsa", f"{name} runs the check but is conditionally disabled"
        assert "needs" not in job
        assert all("if" not in step for step in running[name])
