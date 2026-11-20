from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest
from tz_ps_models import VersionId

from tests.acceptance.drivers.interfaces import SeriesNarrowing
from tests.acceptance.drivers.python_api import series
from tests.acceptance.drivers.python_api.series import PythonSeriesDriver
from tz_ps_conductor.series_patch import SeriesItem


class _Project:
    """Holds two networks, and makes a new version of the one a change names."""

    def __init__(self) -> None:
        self.versions = {"changed": VersionId("changed-1"), "read": VersionId("read-1")}

    def get_network_record(self, network: str) -> Any:
        return SimpleNamespace(
            framework_name="PyPSA", version=SimpleNamespace(version_id=self.versions[network])
        )

    def write_series(self, network: str, patch: Any, *, title: str) -> Any:
        parent = self.versions[network]
        self.versions[network] = VersionId(f"{network}-2")
        version = SimpleNamespace(parent_version_id=parent, version_id=self.versions[network])
        return SimpleNamespace(
            created=True,
            version=version,
            changed=[SeriesItem("loads", "p_set", "demand")],
            unchanged=[],
        )

    def read_series(self, network: str, **narrowing: Any) -> Any:
        return SimpleNamespace(iterate_json=lambda: [b"{}"])


def test_a_change_is_confirmed_on_its_network_after_a_read_of_another(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    project = _Project()
    monkeypatch.setattr(series, "get_project", lambda name: project)
    driver = PythonSeriesDriver()
    driver.sets("acme", "changed", {("Load", "demand", "p_set"): [30.0, 20.0]})

    # Act
    driver.read("acme", "read", SeriesNarrowing(), None, None)

    # Assert
    driver.confirm_new_version()
