"""The DuckDB databases a git warehouse keeps open between formula reads."""

from __future__ import annotations

import threading
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, cast

import numpy as np
import numpy.typing as npt
import pytest
from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
    _mirrored_series,
    git_json_network_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._read_catalogs import (
    READ_CATALOG_LIMIT,
    CatalogKey,
    CatalogSource,
    ReadCatalog,
    ReadCatalogs,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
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
    VersionId,
)
from tz_ps_models.expressions import AttributeFacts, AttributeKind, Cells, Quantity, Selection
from tz_ps_pypsa import PyPSAFramework

KEY = NetworkKey(project="acme", name="baseline")

TIMESTEPS = 3

GENERATORS = ("gas", "wind")

_HELD_APART = 1
"""An inline limit of one value, so every series is in parquet."""

_NEEDS_THE_MIRROR = pytest.mark.skipif(
    not _mirrored_series.READS_THE_MIRROR,
    reason="this platform takes the commit for every read, so no read reaches the mirror",
)

_FRAMEWORK = PyPSAFramework()

_ROUNDS = 20
"""Enough reads at once in each thread that two of them overlap on any machine."""

_SERIES_ATTRIBUTES = frozenset({"p_max_pu", "p_min_pu"})


@dataclass(frozen=True)
class _Facts:
    timestep_count: int = TIMESTEPS
    generators: tuple[str, ...] = GENERATORS
    first_timestep = 0
    objective = None
    energy_weighting_name = None

    @property
    def framework(self) -> Framework:
        return _FRAMEWORK

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        if component_type == "Generator" and attribute in _SERIES_ATTRIBUTES:
            return AttributeFacts(AttributeKind.INPUT, True)
        return None

    def has_network(self) -> bool:
        return True

    def list_matches(self, reference: Quantity | Selection) -> list[str]:
        named = next((held for held in reference.filters if held.key == "name"), None)
        if named is None:
            return list(self.generators)
        return [name for name in self.generators if name in named.values]

    def build_snapshot_weighting(self, name: str | None) -> npt.NDArray[np.float64]:
        return np.ones(self.timestep_count)

    def read_values(
        self, component_type: str, attribute: str, names: Sequence[str | None], is_over_time: bool
    ) -> tuple[npt.NDArray[np.float64], npt.NDArray[np.bool_]]:
        width = self.timestep_count if is_over_time else 1
        return np.zeros((len(names), width)), np.zeros((len(names), width), dtype=np.bool_)

    def read_references(
        self, component_type: str, attribute: str, names: Sequence[str]
    ) -> list[str | None]:
        return [None for _ in names]

    def list_measure_components(self, measure: Measure) -> list[tuple[str, str]]:
        raise AssertionError("a plan reads a measure from storage, never from here")

    def read_measure(self, measure: Measure, selection: Selection | None) -> Cells:
        raise AssertionError("a plan reads a measure from storage, never from here")


@dataclass
class _CatalogLog:
    built: list[CatalogKey] = field(default_factory=list)
    stopped: list[CatalogKey] = field(default_factory=list)
    scratches: list[Path] = field(default_factory=list)


@pytest.fixture()
def catalogs(monkeypatch: pytest.MonkeyPatch) -> _CatalogLog:
    """Every catalog the warehouse builds and stops from now on."""
    log = _CatalogLog()

    class _Recording(ReadCatalog):
        def __init__(self, *arguments: Any) -> None:
            super().__init__(*arguments)
            log.built.append(self.key)
            log.scratches.append(self.scratch)

        def stop(self) -> None:
            log.stopped.append(self.key)
            super().stop()

    monkeypatch.setattr(git_json_network_warehouse, "ReadCatalog", _Recording)
    return log


def _build_network(scale: float) -> NetworkModel:
    """gas holds 1, 2, 3 and wind 10, 20, 30, each times ``scale``."""
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name="pypsa",
        timesteps=tuple(f"t{index}" for index in range(TIMESTEPS)),
    )
    network.add_or_replace(ComponentModel(name="north", component_type="Bus"))
    for name, base in zip(GENERATORS, (1.0, 10.0), strict=True):
        fields: dict[str, Any] = {"name": name, "component_type": "Generator", "bus": "north"}
        component = ComponentModel(**fields)
        values = tuple(base * (step + 1) * scale for step in range(TIMESTEPS))
        component.set_parameter(
            Parameter(attribute="p_max_pu", values=values), capable=frozenset({"p_max_pu"})
        )
        network.add_or_replace(component)
    return network


def _build_warehouse(root: Path) -> GitJsonNetworkWarehouse:
    warehouse = GitJsonNetworkWarehouse(root, _HELD_APART)
    GitJsonProjectWarehouse(root, warehouse).create(ProjectModel(name=KEY.project))
    return warehouse


def _save_versions(warehouse: GitJsonNetworkWarehouse, count: int) -> list[VersionId]:
    """Version ``n``, counted from one, holds the network scaled by ``n``."""
    saved = [warehouse.add(_build_network(1.0), "create network").version_id]
    for scale in range(2, count + 1):
        saved.append(warehouse.update(KEY, _build_network(float(scale)), "an edit").version_id)
    return saved


def _build_plan(text: str, facts: _Facts | None = None) -> AggregatePlan:
    plan = build_aggregate_plan(parse_derived_value(text), facts or _Facts())
    assert not isinstance(plan, UnsupportedPart), plan.reason
    return plan


def _read(
    warehouse: GitJsonNetworkWarehouse,
    text: str = "sum(Generator.p_max_pu)",
    version_id: VersionId | None = None,
) -> float | None:
    answer = warehouse.read_expression_aggregate(KEY, _build_plan(text), version_id=version_id)
    return answer.cells.read_one().value


def _calculate_sum(scale: float, names: Sequence[str] = GENERATORS) -> float:
    bases = {"gas": 1.0, "wind": 10.0}
    return sum(bases[name] * scale for name in names) * sum(range(1, TIMESTEPS + 1))


def test_a_third_version_stops_the_oldest_catalog(tmp_path: Path, catalogs: _CatalogLog) -> None:
    # Arrange
    warehouse = _build_warehouse(tmp_path)
    saved = _save_versions(warehouse, READ_CATALOG_LIMIT + 1)

    # Act
    found = [_read(warehouse, version_id=version_id) for version_id in saved]

    # Assert
    assert found == [pytest.approx(_calculate_sum(float(scale))) for scale in (1, 2, 3)]
    assert len(catalogs.built) == READ_CATALOG_LIMIT + 1
    assert catalogs.stopped == [catalogs.built[0]]
    assert not catalogs.scratches[0].exists()


@_NEEDS_THE_MIRROR
def test_a_republished_mirror_drops_its_catalog_and_answers_the_new_numbers(
    tmp_path: Path, catalogs: _CatalogLog
) -> None:
    """The first read opens the mirror of version one. The save of version two publishes a
    new mirror, so the catalog of the old one is stopped when a read next asks for it."""
    # Arrange
    warehouse = _build_warehouse(tmp_path)
    (first,) = _save_versions(warehouse, 1)
    before = _read(warehouse)
    warehouse.update(KEY, _build_network(2.0), "an edit")

    # Act
    current = _read(warehouse)
    earlier = _read(warehouse, version_id=first)

    # Assert
    assert before == pytest.approx(_calculate_sum(1.0))
    assert current == pytest.approx(_calculate_sum(2.0))
    assert earlier == pytest.approx(_calculate_sum(1.0))
    assert CatalogKey(str(first), None, CatalogSource.MIRROR) in catalogs.stopped


@_NEEDS_THE_MIRROR
def test_a_mirror_published_again_under_one_commit_is_opened_again(
    tmp_path: Path, catalogs: _CatalogLog
) -> None:
    """Figures added to the current version publish its mirror again into a fresh series
    directory, and the commit and the run values stay the same."""
    # Arrange
    warehouse = _build_warehouse(tmp_path)
    (first,) = _save_versions(warehouse, 1)
    _read(warehouse)
    warehouse.write_figures(KEY, {"chart": "{}"}, version_id=first)

    # Act
    found = _read(warehouse)

    # Assert
    assert found == pytest.approx(_calculate_sum(1.0))
    assert catalogs.built == [CatalogKey(str(first), None, CatalogSource.MIRROR)] * 2
    assert catalogs.stopped == [catalogs.built[0]]


def test_a_backfill_of_run_values_under_one_commit_answers_the_new_measures(
    tmp_path: Path, build_solved_handover: Callable[..., Any]
) -> None:
    """The first backfill adds revenue and the second adds opex, each under the same
    commit. A catalog opened after the first must not answer for the second."""
    # Arrange
    warehouse = _build_warehouse(tmp_path)
    (first,) = _save_versions(warehouse, 1)
    _backfill(warehouse, build_solved_handover, first, "revenue", 7.0)
    before = _read(warehouse, "sum(revenue(Generator))")
    _backfill(warehouse, build_solved_handover, first, "opex", 2.0)

    # Act
    after = _read(warehouse, "sum(revenue(Generator) + opex(Generator))")

    # Assert
    assert before == pytest.approx(7.0 * TIMESTEPS)
    assert after == pytest.approx(9.0 * TIMESTEPS)


def _backfill(
    warehouse: GitJsonNetworkWarehouse,
    build_solved_handover: Callable[..., Any],
    version_id: VersionId,
    measure: str,
    value: float,
) -> None:
    """``measure`` of gas at every timestep, as a measure backfill adds it."""
    added = build_solved_handover(
        run_values=[
            ("measure", measure, "Generator", "gas", None, step, value) for step in range(TIMESTEPS)
        ],
        computed_measures=(measure,),
        prefix=f"measures/{measure}",
    ).handover.run_values
    warehouse.update_run_values(KEY, added, version_id=version_id)


def test_stopping_the_warehouse_stops_every_catalog(tmp_path: Path, catalogs: _CatalogLog) -> None:
    # Arrange
    warehouse = _build_warehouse(tmp_path)
    saved = _save_versions(warehouse, READ_CATALOG_LIMIT)
    for version_id in saved:
        _read(warehouse, version_id=version_id)

    # Act
    warehouse.stop()

    # Assert
    assert sorted(catalogs.stopped, key=str) == sorted(catalogs.built, key=str)
    assert not any(scratch.exists() for scratch in catalogs.scratches)


def test_two_reads_in_two_threads_at_once_each_answer_their_own_formula(
    tmp_path: Path, catalogs: _CatalogLog
) -> None:
    # Arrange
    warehouse = _build_warehouse(tmp_path)
    _save_versions(warehouse, 1)
    _read(warehouse)
    formulas = {
        "gas": "sum(Generator[name in ('gas')].p_max_pu)",
        "wind": "sum(Generator[name in ('wind')].p_max_pu)",
    }
    start = threading.Barrier(len(formulas))
    found: dict[str, list[float | None]] = {name: [] for name in formulas}
    failures: list[BaseException] = []

    def _read_repeatedly(name: str) -> None:
        start.wait()
        try:
            found[name].extend(_read(warehouse, formulas[name]) for _ in range(_ROUNDS))
        except BaseException as failure:  # noqa: BLE001 - the main thread reports it
            failures.append(failure)

    threads = [threading.Thread(target=_read_repeatedly, args=(name,)) for name in formulas]

    # Act
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    # Assert
    assert failures == []
    assert found["gas"] == [pytest.approx(_calculate_sum(1.0, ("gas",)))] * _ROUNDS
    assert found["wind"] == [pytest.approx(_calculate_sum(1.0, ("wind",)))] * _ROUNDS
    assert len(catalogs.built) == 1


class _UncheckableCatalog:
    """A catalog whose check of its files raises once ``is_failing`` is set, as a publish
    ref that names a missing blob does."""

    def __init__(self) -> None:
        self.is_failing = False
        self.is_stopped = False

    def is_current(self) -> bool:
        if self.is_failing:
            raise OSError("the publish ref names a missing blob")
        return True

    def stop(self) -> None:
        self.is_stopped = True


def test_a_catalog_whose_check_raises_is_still_stopped_when_the_catalogs_stop() -> None:
    # Arrange
    held = ReadCatalogs()
    catalog = _UncheckableCatalog()
    key = CatalogKey("abc", None, CatalogSource.MIRROR)
    with held.open_catalog(key, lambda: cast("ReadCatalog", catalog)):
        pass
    catalog.is_failing = True

    # Act
    with (
        pytest.raises(OSError, match="missing blob"),
        held.open_catalog(key, lambda: cast("ReadCatalog", catalog)),
    ):
        pass
    held.stop()

    # Assert
    assert catalog.is_stopped


_HOURS = 8_760

_HOURLY_FACTS = _Facts(_HOURS, tuple(f"g{index}" for index in range(40)))

_SMALL_CAP = 128 * 1024 * 1024
"""128 MiB: twice what one read of these two hourly series needs, too little for six."""

_DASHBOARD_CHARTS = 6
"""How many charts a dashboard reads at once."""

_AVAILABLE, _FLOOR = 0.5, 0.25


def _build_hourly_network() -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name="pypsa",
        timesteps=tuple(f"t{index}" for index in range(_HOURS)),
    )
    network.add_or_replace(ComponentModel(name="north", component_type="Bus"))
    for name in _HOURLY_FACTS.generators:
        fields: dict[str, Any] = {"name": name, "component_type": "Generator", "bus": "north"}
        component = ComponentModel(**fields)
        for attribute, value in (("p_max_pu", _AVAILABLE), ("p_min_pu", _FLOOR)):
            component.set_parameter(
                Parameter(attribute=attribute, values=(value,) * _HOURS),
                capable=_SERIES_ATTRIBUTES,
            )
        network.add_or_replace(component)
    return network


def test_reads_of_two_hourly_series_of_one_version_at_once_each_answer(tmp_path: Path) -> None:
    # Arrange
    limits = DuckdbLimits(_SMALL_CAP, tmp_path / "duckdb-temp")
    warehouse = GitJsonNetworkWarehouse(tmp_path, _HELD_APART, limits)
    GitJsonProjectWarehouse(tmp_path, warehouse).create(ProjectModel(name=KEY.project))
    warehouse.add(_build_hourly_network(), "create network")
    plan = _build_plan("sum(Generator.p_max_pu * Generator.p_min_pu)", _HOURLY_FACTS)
    # The first read opens the catalog, so the six reads below all take the same one.
    warehouse.read_expression_aggregate(KEY, plan)
    start = threading.Barrier(_DASHBOARD_CHARTS)
    found: list[float | None] = []
    failures: list[BaseException] = []

    def _read_once() -> None:
        start.wait()
        try:
            found.append(warehouse.read_expression_aggregate(KEY, plan).cells.read_one().value)
        except BaseException as failure:  # noqa: BLE001 - the main thread reports it
            failures.append(failure)

    threads = [threading.Thread(target=_read_once) for _ in range(_DASHBOARD_CHARTS)]

    # Act
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    # Assert
    expected = _AVAILABLE * _FLOOR * _HOURS * len(_HOURLY_FACTS.generators)
    assert failures == []
    assert found == [pytest.approx(expected)] * _DASHBOARD_CHARTS
