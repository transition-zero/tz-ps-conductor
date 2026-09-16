"""Shared pytest fixtures.

Fixtures defined here are available to every test in the suite without importing.
Add module-scoped `conftest.py` files in subdirectories for narrower fixtures.
"""

import json
from collections.abc import Callable, Generator
from pathlib import Path
from typing import TYPE_CHECKING

import pytest

from tz_ps_composer import logging_config
from tz_ps_composer.dependencies import ENV_VAR, reset_dependencies

if TYPE_CHECKING:
    from tz_ps_composer.project import Project


@pytest.fixture(autouse=True)
def _release_the_ambient_runner() -> Generator[None, None, None]:
    """DBOS is a process-wide singleton and the ambient runner always launches one, so
    a test that reaches for it would otherwise strand it and break the next suite."""
    yield
    reset_dependencies()


@pytest.fixture
def write_config() -> Callable[[Path, dict[str, object]], Path]:
    def _write(directory: Path, sections: dict[str, object]) -> Path:
        config_file = directory / "config.json"
        config_file.write_text(json.dumps(sections), encoding="utf-8")
        return config_file

    return _write


@pytest.fixture(autouse=True)
def isolated_dependencies(isolated_home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The env var must be cleared, not just left to a test's own value: a developer
    running the suite locally may have it set for a real deployment."""
    monkeypatch.delenv(ENV_VAR, raising=False)
    reset_dependencies()


@pytest.fixture(autouse=True)
def reset_warehouse_logging() -> Generator[None, None, None]:
    """Fresh logging_config state and "tz_ps_datawarehouse" handlers per test."""
    logging_config.reset_for_tests()
    yield
    logging_config.reset_for_tests()


def _make_registry_row(**overrides: str) -> dict[str, str]:
    """A raw registry attribute row with sensible, overridable defaults."""
    row = {
        "attribute": "p_nom",
        "type": "float",
        "unit": "MW",
        "default": "0",
        "description": "Nominal power.",
        "status": "Input (optional)",
    }
    row.update(overrides)
    return row


@pytest.fixture
def registry_row() -> Callable[..., dict[str, str]]:
    """Factory for raw registry attribute rows, defined locally in this conftest."""
    return _make_registry_row


@pytest.fixture
def solved_project() -> "Project":
    """A project with one network: a hand-saved version, then a SUCCEEDED version a
    run authored off it - mirroring TestListVersionsFilters.solved_once, built through
    Project's own public surface."""
    from tz_ps_models import NetworkModel, NetworkStatus, RunAttempt

    from tz_ps_composer.dependencies import get_warehouse
    from tz_ps_composer.network import Network
    from tz_ps_composer.project import Project

    project = Project.create("acme")
    info = project.save_network(Network(name="baseline", framework="acme-fw"), title="v1")

    solved = NetworkModel(
        project_name="acme",
        name="baseline",
        framework_name="acme-fw",
        status=NetworkStatus.SUCCEEDED,
    )
    get_warehouse().networks.update(
        solved,
        "results of run-1",
        parent_version_id=info.version_id,
        authored_by=RunAttempt(run_id="run-1", attempt_id="job-1"),
    )
    return project


@pytest.fixture(scope="session")
def generated_network_file(tmp_path_factory: pytest.TempPathFactory) -> Path:
    from tests.generated_networks import representative

    return representative(tmp_path_factory.mktemp("generated") / "representative.nc")


@pytest.fixture(scope="session")
def generated_network_file_at_scale(tmp_path_factory: pytest.TempPathFactory) -> Path:
    from tests.generated_networks import at_scale

    return at_scale(tmp_path_factory.mktemp("generated") / "at_scale.nc")
