from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from tz_ps_testing.supply_study import build_two_zone_network

from tz_ps_conductor import Network
from tz_ps_conductor.dependencies import clear_dependencies


@pytest.fixture(autouse=True)
def pypsa_framework() -> None:
    """This package's tests need PyPSA alone, so they do not take
    ``registered_frameworks``, which also imports Calliope."""
    from tz_ps_models.framework import Framework
    from tz_ps_pypsa import PyPSAFramework

    Framework.register(PyPSAFramework())


@pytest.fixture(autouse=True)
def _release_the_ambient_dependencies(isolated_home: Path) -> Iterator[None]:
    """A run reads and writes under this test's home, which the next test must not
    inherit. It takes ``isolated_home`` so that it tears down first, while the home is
    still redirected; a memoised warehouse left behind would answer the next test from
    the folder this one used.
    """
    clear_dependencies()
    yield
    clear_dependencies()


@pytest.fixture(autouse=True)
def _create_the_run_project(request: pytest.FixtureRequest) -> None:
    """Only a module that names RUN_PROJECT_NAME starts runs, and the storage that the
    project creates leaks SQLite connections, which warn inside a later test."""
    if hasattr(request.module, "RUN_PROJECT_NAME"):
        request.getfixturevalue("run_project")


@pytest.fixture
def grid() -> Network:
    return build_two_zone_network()
