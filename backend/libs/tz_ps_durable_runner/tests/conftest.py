"""Shared fixtures for the durable-runner suite.

Fixtures only, no shared classes: every `tests/` dir in the workspace resolves to
the bare module `tests`, so importing across them picks up the app's conftest
instead of this one. Test modules define their own doubles and hand them to
`launch_durable`.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from tz_ps_durable_runner import SolveWork, launch, shutdown
from tz_ps_models import NetworkModel


@pytest.fixture
def launch_durable(tmp_path: Path) -> Iterator[Callable[[SolveWork], None]]:
    """Launch DBOS against a throwaway state dir, and always tear it down —
    it is a process-wide singleton, so a leak would break the next test."""

    def _launch(work: SolveWork) -> None:
        launch(f"sqlite:///{tmp_path / 'dbos.sqlite'}", work)

    yield _launch
    shutdown()


@pytest.fixture
def state_dir(tmp_path: Path) -> Path:
    return tmp_path


@pytest.fixture
def network() -> NetworkModel:
    """A model with no framework package behind it — this member depends only on
    the contracts, so `framework_name` is just a normalised string here."""
    return NetworkModel(name="example-1", framework_name="test-framework")
