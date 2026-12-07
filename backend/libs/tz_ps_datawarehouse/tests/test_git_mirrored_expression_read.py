"""Which of the two places a git formula read takes its series from.

Each test here refuses every git extract, so a read that answers took the mirror and a read
that raises took git.
"""

from __future__ import annotations

import os
from collections.abc import Sequence
from pathlib import Path
from typing import Any, NoReturn

import numpy as np
import numpy.typing as npt
import pytest
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git, _mirrored_series
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_network_record_path,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.config import DEFAULT_MAX_INLINE_SERIES_LENGTH
from tz_ps_expression_sql import AggregatePlan, UnsupportedPart, build_aggregate_plan
from tz_ps_expressions import parse_derived_value
from tz_ps_models import (
    ComponentModel,
    Framework,
    Measure,
    NetworkKey,
    NetworkModel,
    Parameter,
    ProjectModel,
    VersionInfo,
)
from tz_ps_models.expressions import AttributeFacts, AttributeKind, Cells, Quantity, Selection
from tz_ps_pypsa import PyPSAFramework

KEY = NetworkKey(project="acme", name="baseline")

_VALUES = (0.1, 0.25, 0.5)

_HELD_APART = 1
"""An inline limit of one value, so this short series is in parquet and the mirror holds
a partition to read."""

_NEEDS_THE_MIRROR = pytest.mark.skipif(
    not _mirrored_series.READS_THE_MIRROR,
    reason="this platform takes the commit for every read, so no read reaches the mirror",
)

_A_LATER_WRITE = 1_000_000
"""One millisecond in nanoseconds, enough that no filesystem reads the stamp as the one
the publish left."""

_FRAMEWORK = PyPSAFramework()

_GAS: dict[str, Any] = {"name": "gas", "component_type": "Generator", "bus": "north"}


class _ExtractRefused(Exception):
    pass


class _Facts:
    """What a plan reads of this version besides its stored values: one generator whose
    ``p_max_pu`` is a series."""

    first_timestep = 0
    objective = None
    energy_weighting_name = None

    @property
    def timestep_count(self) -> int:
        return len(_VALUES)

    @property
    def framework(self) -> Framework:
        return _FRAMEWORK

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        if (component_type, attribute) == ("Generator", "p_max_pu"):
            return AttributeFacts(AttributeKind.INPUT, True)
        return None

    def has_network(self) -> bool:
        return True

    def list_matches(self, reference: Quantity | Selection) -> list[str]:
        return ["gas"]

    def build_snapshot_weighting(self, name: str | None) -> npt.NDArray[np.float64]:
        return np.ones(len(_VALUES))

    def read_values(
        self, component_type: str, attribute: str, names: Sequence[str | None], is_over_time: bool
    ) -> tuple[npt.NDArray[np.float64], npt.NDArray[np.bool_]]:
        width = len(_VALUES) if is_over_time else 1
        return np.zeros((len(names), width)), np.zeros((len(names), width), dtype=np.bool_)

    def read_references(
        self, component_type: str, attribute: str, names: Sequence[str]
    ) -> list[str | None]:
        return [None for _ in names]

    def list_measure_components(self, measure: Measure) -> list[tuple[str, str]]:
        raise AssertionError("this formula reads no measure")

    def read_measure(self, measure: Measure, selection: Selection | None) -> Cells:
        raise AssertionError("this formula reads no measure")


def _refuse_every_extract(patch: pytest.MonkeyPatch) -> None:
    def _refuse(*arguments: Any, **keywords: Any) -> NoReturn:
        raise _ExtractRefused

    patch.setattr(_git, "extract_series", _refuse)
    patch.setattr(_git, "extract_series_holding", _refuse)


def _build_network() -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name="pypsa",
        timesteps=tuple(f"t{index}" for index in range(len(_VALUES))),
    )
    network.add_or_replace(ComponentModel(name="north", component_type="Bus"))
    component = ComponentModel(**_GAS)
    component.set_parameter(
        Parameter(attribute="p_max_pu", values=_VALUES), capable=frozenset({"p_max_pu"})
    )
    network.add_or_replace(component)
    return network


def _build_warehouse(root: Path, inline_limit: int = _HELD_APART) -> GitJsonNetworkWarehouse:
    return _build_warehouse_and_version(root, inline_limit)[0]


def _build_warehouse_and_version(
    root: Path, inline_limit: int = _HELD_APART
) -> tuple[GitJsonNetworkWarehouse, VersionInfo]:
    warehouse = GitJsonNetworkWarehouse(root, inline_limit)
    GitJsonProjectWarehouse(root, warehouse).create(ProjectModel(name=KEY.project))
    return warehouse, warehouse.add(_build_network(), "create network")


def _build_plan() -> AggregatePlan:
    plan = build_aggregate_plan(parse_derived_value("sum(Generator.p_max_pu)"), _Facts())
    assert not isinstance(plan, UnsupportedPart), plan.reason
    return plan


def _read_sum(warehouse: GitJsonNetworkWarehouse, **version: Any) -> float | None:
    return warehouse.read_expression_aggregate(KEY, _build_plan(), **version).cells.read_one().value


def _touch_the_mirror(root: Path) -> None:
    """A write the adapter did not make, which is what the publish marker's mtime catches.
    The mtime is set by hand, so a filesystem whose timestamps move in milliseconds cannot
    stamp this write with the publish's own mtime."""
    path = build_network_record_path(root, KEY.project, KEY.name)
    path.write_text(path.read_text(encoding="utf-8"), encoding="utf-8")
    moved = path.stat().st_mtime_ns + _A_LATER_WRITE
    os.utime(path, ns=(moved, moved))


@_NEEDS_THE_MIRROR
def test_a_formula_over_the_current_version_runs_no_git_extract(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse = _build_warehouse(tmp_path)
    _refuse_every_extract(monkeypatch)

    # Act
    found = _read_sum(warehouse)

    # Assert
    assert found == pytest.approx(sum(_VALUES))


@_NEEDS_THE_MIRROR
def test_a_formula_over_a_series_the_mirror_holds_inline_is_answered(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse = _build_warehouse(tmp_path, DEFAULT_MAX_INLINE_SERIES_LENGTH)
    _refuse_every_extract(monkeypatch)

    # Act
    found = _read_sum(warehouse)

    # Assert
    assert found == pytest.approx(sum(_VALUES))


def test_a_formula_over_an_earlier_version_extracts_it_from_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse, first = _build_warehouse_and_version(tmp_path)
    warehouse.update(KEY, _build_network(), "an edit of its own")
    _refuse_every_extract(monkeypatch)

    # Act and assert
    with pytest.raises(_ExtractRefused):
        _read_sum(warehouse, version_id=first.version_id)


def test_a_formula_whose_mirror_was_edited_extracts_it_from_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse = _build_warehouse(tmp_path)
    _touch_the_mirror(tmp_path)
    _refuse_every_extract(monkeypatch)

    # Act and assert
    with pytest.raises(_ExtractRefused):
        _read_sum(warehouse)


def test_a_formula_whose_mirror_was_edited_still_answers_the_commits_series(
    tmp_path: Path,
) -> None:
    # Arrange
    warehouse = _build_warehouse(tmp_path)
    _touch_the_mirror(tmp_path)

    # Act
    found = _read_sum(warehouse)

    # Assert
    assert found == pytest.approx(sum(_VALUES))
