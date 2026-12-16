"""One formula worked out by each adapter where it keeps the values.

This suite asserts the answers and not how they are reached. That the answers equal the
expression engine's is `tz_ps_expression_sql`'s own conformance suite, which runs both ways
over one version; here each backend is held to the same numbers.
"""

from __future__ import annotations

import json
import math
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

import numpy as np
import numpy.typing as npt
import pytest
from tz_ps_datawarehouse import (
    NetworkNotFoundError,
    NetworkWarehouse,
    ProjectWarehouse,
    RunValuesNotKeptError,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.adapters.outbound import _series_files
from tz_ps_datawarehouse.adapters.outbound._series_files import GroupFile, find_group_file
from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
    _expression_aggregates,
    _mirrored_series,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    SERIES_DIRECTORY,
    build_aggregates_path,
    build_network_record_path,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.stored_network import (
    SERIES_KEY,
    StoredNetwork,
)
from tz_ps_datawarehouse.config import DEFAULT_MAX_INLINE_SERIES_LENGTH
from tz_ps_expression_sql import AggregatePlan, UnsupportedPart, build_aggregate_plan
from tz_ps_expressions import (
    parse_derived_value,
)
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    ComponentType,
    DivisionByZeroError,
    Framework,
    Measure,
    NetworkKey,
    NetworkModel,
    Parameter,
    ParameterType,
    ProjectModel,
    SeriesSupport,
    ValueKind,
    ValueType,
    VersionId,
)
from tz_ps_models.expressions import AttributeFacts, AttributeKind, Cells, Quantity, Selection
from tz_ps_pypsa import PyPSAFramework

FRAMEWORK = "expression_aggregate_fw"

KEY = NetworkKey(project="acme", name="baseline")

RUN = "run-1"

LOADS = ("north", "south", "east", "west")

CAPABLE = frozenset({"p_set"})

LONG = DEFAULT_MAX_INLINE_SERIES_LENGTH + 1
"""One value longer than the limit, so a version keeps each series apart from its
document."""

_WEIGHTING = "loads"

# north holds a series, south holds one number, east holds neither, and west holds a
# series of nothing but gaps beside a number of its own.
_SERIES = {"north": None}

_CONSTANTS: dict[tuple[str, str], float] = {
    ("north", "p_nom"): 2.0,
    ("south", "p_nom"): 4.0,
    ("east", "p_nom"): 0.0,
    ("west", "p_nom"): 3.0,
    ("south", "p_set"): 5.0,
    ("west", "p_set"): 7.0,
}

_TIMESTAMP_ATTRIBUTE = "epoch"
"""DuckDB reads this folder name as a timestamp, unless told to keep it as text."""

INFINITE_KEY = NetworkKey(project="acme", name="infinite")

INFINITE_LOAD = "far"


def _parameter_type(name: str, *, is_output: bool) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=FRAMEWORK,
        value_type=ValueType.FLOAT,
        series_support=SeriesSupport.OPTIONAL,
        display_name=name,
        is_output_field=is_output,
        kind=AttributeKind.RESULT if is_output else AttributeKind.INPUT,
    )


class _AggregatingFramework(Framework):
    @property
    def name(self) -> str:
        return FRAMEWORK

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return (
            ComponentType(
                name="Load",
                framework_name=FRAMEWORK,
                url_token="loads",
                parameter_types=(
                    _parameter_type("p_set", is_output=False),
                    _parameter_type("p_nom", is_output=False),
                    _parameter_type(_TIMESTAMP_ATTRIBUTE, is_output=False),
                ),
            ),
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


_FRAMEWORK = PyPSAFramework()


class _Facts:
    """What a plan reads of this version besides its stored values."""

    def __init__(self, length: int, names: Sequence[str] = LOADS) -> None:
        self._length = length
        self._names = tuple(names)

    first_timestep = 0

    @property
    def timestep_count(self) -> int:
        return self._length

    @property
    def framework(self) -> Framework:
        return _FRAMEWORK

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        if component_type != "Load":
            return None
        if attribute in ("p_set", _TIMESTAMP_ATTRIBUTE):
            return AttributeFacts(AttributeKind.INPUT, True)
        if attribute == "p_nom":
            return AttributeFacts(AttributeKind.INPUT, False)
        return None

    def has_network(self) -> bool:
        return True

    def list_matches(self, reference: Quantity | Selection) -> list[str]:
        return list(self._names)

    @property
    def objective(self) -> float | None:
        return None

    @property
    def energy_weighting_name(self) -> str | None:
        return _WEIGHTING

    def build_snapshot_weighting(self, name: str | None) -> npt.NDArray[np.float64]:
        return np.ones(self._length)

    def read_values(
        self,
        component_type: str,
        attribute: str,
        names: Sequence[str | None],
        is_over_time: bool,
    ) -> tuple[npt.NDArray[np.float64], npt.NDArray[np.bool_]]:
        width = self._length if is_over_time else 1
        values = np.zeros((len(names), width))
        is_held = np.zeros((len(names), width), dtype=np.bool_)
        for row, name in enumerate(names):
            found = _CONSTANTS.get((name or "", attribute))
            if found is None:
                continue
            values[row] = found
            is_held[row] = True
        return values, is_held

    def read_references(
        self, component_type: str, attribute: str, names: Sequence[str]
    ) -> list[str | None]:
        return [None for _ in names]

    def list_measure_components(self, measure: Measure) -> list[tuple[str, str]]:
        raise AssertionError("a plan reads a measure from storage, never from here")

    def read_measure(self, measure: Measure, selection: Selection | None) -> Cells:
        raise AssertionError("a plan reads a measure from storage, never from here")


pytestmark = pytest.mark.usefixtures("needs_series")


@pytest.fixture(autouse=True)
def framework(monkeypatch: pytest.MonkeyPatch) -> Framework:
    """A registry of this module's own, so no test depends on what another module's
    import left behind."""
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    return Framework.register(_AggregatingFramework())


@pytest.fixture(params=[LONG, 3], ids=["held-apart", "inline"])
def length(request: pytest.FixtureRequest) -> int:
    value: int = request.param
    return value


def _build_network(length: int) -> NetworkModel:
    """north's p_set rises from one, south holds one number for it, east holds none, and
    west stores a series of nothing but gaps."""
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=tuple(f"t{index}" for index in range(length)),
    )
    rising = tuple(float(step + 1) for step in range(length))
    for name in LOADS:
        component = ComponentModel(name=name, component_type="Load")
        network.add_or_replace(component)
        component.set_parameter(
            Parameter(
                attribute="p_nom",
                values=(_CONSTANTS[(name, "p_nom")],),
                value_kind=ValueKind.CONSTANT,
            ),
            capable=CAPABLE,
        )
        if name == "north":
            component.set_parameter(Parameter(attribute="p_set", values=rising), capable=CAPABLE)
        if name == "south":
            component.set_parameter(
                Parameter(attribute="p_set", values=(5.0,), value_kind=ValueKind.CONSTANT),
                capable=CAPABLE,
            )
        if name == "west":
            component.set_parameter(
                Parameter(attribute="p_set", values=(math.nan,) * length), capable=CAPABLE
            )
    return network


def _build_infinite_network(length: int) -> NetworkModel:
    """One load whose p_set holds an infinity, which a stored document spells as a string
    and a parquet keeps as a number."""
    network = NetworkModel(
        project_name=INFINITE_KEY.project,
        name=INFINITE_KEY.name,
        framework_name=FRAMEWORK,
        timesteps=tuple(f"t{index}" for index in range(length)),
    )
    component = ComponentModel(name=INFINITE_LOAD, component_type="Load")
    network.add_or_replace(component)
    component.set_parameter(
        Parameter(attribute="p_set", values=(math.inf,) + (1.0,) * (length - 1)),
        capable=CAPABLE,
    )
    return network


@pytest.fixture()
def stored(networks: NetworkWarehouse, projects: ProjectWarehouse, length: int) -> NetworkWarehouse:
    projects.create(ProjectModel(name=KEY.project))
    networks.add(_build_network(length), "create network")
    return networks


def _build_plan(text: str, length: int, names: Sequence[str] = LOADS) -> AggregatePlan:
    plan = build_aggregate_plan(parse_derived_value(text), _Facts(length, names))
    assert not isinstance(plan, UnsupportedPart), plan.reason
    return plan


def _read(networks: NetworkWarehouse, text: str, length: int) -> tuple[float | None, bool]:
    answer = networks.read_expression_aggregate(KEY, _build_plan(text, length))
    cell = answer.cells.read_one()
    return cell.value, cell.is_held


def test_a_sum_of_a_series_adds_every_value_each_component_holds(
    stored: NetworkWarehouse, length: int
) -> None:
    """north rises from one to ``length``; south holds 5 at every timestep; east holds
    none."""
    rising = length * (length + 1) / 2

    value, is_held = _read(stored, "sum(Load.p_set)", length)

    assert is_held
    assert value == pytest.approx(rising + 5.0 * length)


def test_a_component_with_one_number_holds_it_at_every_timestep(
    stored: NetworkWarehouse, length: int
) -> None:
    value, _ = _read(stored, "max(Load.p_set)", length)

    assert value == pytest.approx(max(float(length), 5.0))


def test_a_sum_of_a_constant_adds_one_value_for_each_component(
    stored: NetworkWarehouse, length: int
) -> None:
    value, is_held = _read(stored, "sum(Load.p_nom)", length)

    assert is_held
    assert value == pytest.approx(9.0)


def test_a_mean_divides_by_the_cells_it_counted(stored: NetworkWarehouse, length: int) -> None:
    value, is_held = _read(stored, "mean(Load.p_nom)", length)

    assert is_held
    assert value == pytest.approx(2.25)


def test_a_stored_series_of_nothing_but_gaps_holds_nothing(
    stored: NetworkWarehouse, length: int
) -> None:
    """west stores a p_set series of nothing but gaps, and holds one number of its own as
    well. A stored series is read as it is, so west reaches no cell and never falls back to
    that number, which is how the engine reads it."""
    west = "Load.p_nom > 2.5 and Load.p_nom < 3.5"

    value, is_held = _read(stored, f"max(where({west}, Load.p_set))", length)

    assert not is_held
    assert value is None


def test_an_infinity_is_held_as_a_number(
    networks: NetworkWarehouse, projects: ProjectWarehouse, length: int
) -> None:
    """A version of its own, because an infinity would reach every other formula's sum."""
    projects.create(ProjectModel(name=INFINITE_KEY.project))
    networks.add(_build_infinite_network(length), "create network")

    answer = networks.read_expression_aggregate(
        INFINITE_KEY, _build_plan("max(Load.p_set)", length, (INFINITE_LOAD,))
    )

    cell = answer.cells.read_one()
    assert cell.is_held
    assert cell.value == math.inf


def test_a_sum_over_nothing_answers_zero_and_holds_it(
    stored: NetworkWarehouse, length: int
) -> None:
    value, is_held = _read(stored, "sum(where(Load.p_nom > 99, Load.p_set))", length)

    assert is_held
    assert value == pytest.approx(0.0)


def test_a_maximum_over_nothing_holds_no_value(stored: NetworkWarehouse, length: int) -> None:
    value, is_held = _read(stored, "max(where(Load.p_nom > 99, Load.p_set))", length)

    assert not is_held
    assert value is None


def test_a_zero_divisor_refuses_the_whole_formula(stored: NetworkWarehouse, length: int) -> None:
    """east holds a p_nom of zero, and a p_set of its own at no timestep, so only a
    formula whose other side holds east's cells meets the zero."""
    with pytest.raises(DivisionByZeroError):
        _read(stored, "sum(Load.p_nom / Load.p_nom)", length)


def test_a_where_keeps_a_zero_divisor_from_refusing(stored: NetworkWarehouse, length: int) -> None:
    value, is_held = _read(stored, "sum(where(Load.p_nom > 0, Load.p_nom / Load.p_nom))", length)

    assert is_held
    assert value == pytest.approx(3.0)


def test_a_measure_is_refused_where_the_warehouse_keeps_none(
    stored: NetworkWarehouse, length: int
) -> None:
    if stored.keeps_run_values:
        pytest.skip("this warehouse keeps run values, so a measure reads as a gap instead")
    with pytest.raises(RunValuesNotKeptError):
        _read(stored, "sum(supply(Load))", length)


def test_an_absent_network_is_refused(networks: NetworkWarehouse, length: int) -> None:
    with pytest.raises(NetworkNotFoundError):
        _read(networks, "sum(Load.p_nom)", length)


def test_a_version_the_network_has_not_got_is_refused(
    stored: NetworkWarehouse, length: int
) -> None:
    with pytest.raises(VersionNotFoundError):
        stored.read_expression_aggregate(
            KEY, _build_plan("sum(Load.p_nom)", length), version_id=VersionId("no-such-version")
        )


@pytest.fixture()
def split_stored(
    networks: NetworkWarehouse, projects: ProjectWarehouse, monkeypatch: pytest.MonkeyPatch
) -> NetworkWarehouse:
    """north's and west's p_set series each fill a file, so their partition is split in
    two, and the two names hash to different files."""
    monkeypatch.setattr(
        "tz_ps_datawarehouse.adapters.outbound._series_files.TARGET_FILE_BYTES", LONG * 8
    )
    projects.create(ProjectModel(name=KEY.project))
    networks.add(_build_network(LONG), "create network")
    return networks


def test_a_formula_over_one_component_opens_no_file_of_another_group(
    split_stored: NetworkWarehouse,
    writes_json_records: bool,
    keeps_every_version: bool,
    corrupt_every_file_of_another_group: Callable[[str, str], int],
) -> None:
    if not writes_json_records or keeps_every_version:
        pytest.skip("only NON_VERSIONED reads a formula from files on disk")
    corrupted = corrupt_every_file_of_another_group("p_set", "north")

    answer = split_stored.read_expression_aggregate(
        KEY, _build_plan("sum(Load.p_set)", LONG, ("north",))
    )

    assert corrupted
    cell = answer.cells.read_one()
    assert cell.value == pytest.approx(LONG * (LONG + 1) / 2)


def test_a_formula_over_one_component_extracts_the_files_of_its_group(
    split_stored: NetworkWarehouse,
    writes_json_records: bool,
    keeps_every_version: bool,
    is_in_the_group_of: Callable[[str, str], bool],
    request: pytest.FixtureRequest,
) -> None:
    """The git backend reads the current version from its mirror, so the read is of an
    earlier version, which only the commit holds."""
    if not writes_json_records:
        pytest.skip("this backend stores rows, not parquet files")
    read_at = split_stored.get_record(KEY).version.version_id if keeps_every_version else None
    if read_at is not None:
        split_stored.update(KEY, _build_network(LONG), "an edit of its own")
    extracted = request.getfixturevalue("extracted")

    answer = split_stored.read_expression_aggregate(
        KEY, _build_plan("sum(Load.p_set)", LONG, ("north",)), version_id=read_at
    )

    cell = answer.cells.read_one()
    assert cell.value == pytest.approx(LONG * (LONG + 1) / 2)
    if not keeps_every_version:
        assert extracted == []
        return
    assert extracted
    assert all(is_in_the_group_of(name, "north") for name in extracted)


def test_the_network_writes_its_series_partition_as_two_files(
    split_stored: NetworkWarehouse, tmp_path: Path, writes_json_records: bool
) -> None:
    """The split must happen, or the tests of a formula over a split partition pass over
    one file."""
    if not writes_json_records:
        pytest.skip("this backend stores rows, not parquet files")

    found = {find_group_file(file.name) for file in tmp_path.rglob("attribute=p_set/*.parquet")}

    assert found == {GroupFile(0, 2), GroupFile(1, 2)}


def test_a_formula_answers_the_whole_series_where_its_group_file_holds_another(
    split_stored: NetworkWarehouse, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The read looks for north in west's file, as it would in files no plan of this
    document wrote."""
    calculate = _series_files.calculate_group

    def _calculate_the_next(component_name: str, group_count: int) -> int:
        return (calculate(component_name, group_count) + 1) % group_count

    monkeypatch.setattr(_series_files, "calculate_group", _calculate_the_next)

    answer = split_stored.read_expression_aggregate(
        KEY, _build_plan("sum(Load.p_set)", LONG, ("north",))
    )

    cell = answer.cells.read_one()
    assert cell.value == pytest.approx(LONG * (LONG + 1) / 2)


def test_a_formula_over_an_attribute_whose_name_reads_as_a_timestamp_reads_its_series(
    networks: NetworkWarehouse, projects: ProjectWarehouse
) -> None:
    network = _build_network(LONG)
    north = network.find_component(ComponentKey("north", "Load"))
    assert north is not None
    north.set_parameter(
        Parameter(attribute=_TIMESTAMP_ATTRIBUTE, values=(2.0,) * LONG),
        capable=frozenset({_TIMESTAMP_ATTRIBUTE}),
    )
    projects.create(ProjectModel(name=KEY.project))
    networks.add(network, "create network")

    answer = networks.read_expression_aggregate(
        KEY, _build_plan(f"sum(Load.{_TIMESTAMP_ATTRIBUTE})", LONG, ("north",))
    )

    cell = answer.cells.read_one()
    assert cell.value == pytest.approx(2.0 * LONG)


@pytest.fixture()
def shape_checks(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """One entry for each time a read checks series rows for a repeated timestep."""
    checked: list[int] = []
    real = _expression_aggregates._validate_no_repeated_timestep

    def _count(found: Sequence[Sequence[object]]) -> None:
        checked.append(len(found))
        real(found)

    monkeypatch.setattr(_expression_aggregates, "_validate_no_repeated_timestep", _count)
    return checked


@pytest.mark.parametrize("version", ["current", "earlier"])
def test_a_saved_version_reads_its_series_with_no_shape_check(
    networks: NetworkWarehouse,
    projects: ProjectWarehouse,
    writes_json_records: bool,
    keeps_every_version: bool,
    shape_checks: list[int],
    version: str,
) -> None:
    """The save stored the aggregates file, which proves north's series. On git the current
    version reads the mirror's file and an earlier one the commit's."""
    if not writes_json_records:
        pytest.skip("this backend stores rows, not parquet files")
    if version == "earlier" and not keeps_every_version:
        pytest.skip("only a versioned backend reads an earlier version")
    projects.create(ProjectModel(name=KEY.project))
    networks.add(_build_network(LONG), "create network")
    read_at = networks.get_record(KEY).version.version_id if version == "earlier" else None
    if read_at is not None:
        networks.update(KEY, _build_network(LONG), "an edit of its own")

    answer = networks.read_expression_aggregate(
        KEY, _build_plan("sum(Load.p_set)", LONG, ("north",)), version_id=read_at
    )

    assert answer.cells.read_one().value == pytest.approx(LONG * (LONG + 1) / 2)
    assert shape_checks == []


def _write_earlier_aggregates(root: Path) -> None:
    """The current version's aggregates file as a release before the distinct count wrote
    it."""
    import duckdb

    record = build_network_record_path(root, KEY.project, KEY.name)
    name = str(json.loads(record.read_text()).get(SERIES_KEY, SERIES_DIRECTORY))
    held = build_aggregates_path(record, name)
    earlier = held.with_name("earlier.parquet")
    with duckdb.connect() as connection:
        connection.execute(
            "COPY (SELECT * EXCLUDE (distinct_timesteps) "
            f"FROM read_parquet('{held.as_posix()}')) TO '{earlier.as_posix()}' (FORMAT PARQUET)"
        )
    earlier.replace(held)


def test_a_version_an_earlier_release_saved_reads_with_no_shape_check_after_a_restart(
    networks: NetworkWarehouse,
    projects: ProjectWarehouse,
    open_projects_again: Callable[[], ProjectWarehouse],
    writes_json_records: bool,
    keeps_every_version: bool,
    shape_checks: list[int],
    tmp_path: Path,
) -> None:
    """Opening the warehouse again stands in for the restart that runs the rewrite."""
    if not writes_json_records:
        pytest.skip("this backend stores rows, not parquet files")
    if keeps_every_version and not _mirrored_series.READS_THE_MIRROR:
        pytest.skip("this platform reads the commit's file, which this release wrote")
    projects.create(ProjectModel(name=KEY.project))
    networks.add(_build_network(LONG), "create network")
    _write_earlier_aggregates(tmp_path)
    plan = _build_plan("sum(Load.p_set)", LONG, ("north",))
    networks.read_expression_aggregate(KEY, plan)
    assert shape_checks == [1]

    open_projects_again()
    answer = networks.read_expression_aggregate(KEY, plan)

    assert answer.cells.read_one().value == pytest.approx(LONG * (LONG + 1) / 2)
    assert shape_checks == [1]


def test_an_empty_series_directory_does_not_make_each_start_parse_the_record(
    networks: NetworkWarehouse,
    projects: ProjectWarehouse,
    open_projects_again: Callable[[], ProjectWarehouse],
    writes_json_records: bool,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """A save that stopped before it wrote leaves an empty directory, which no write
    names, so the rewrite has nothing to prove in it."""
    if not writes_json_records:
        pytest.skip("this backend stores rows, not parquet files")
    projects.create(ProjectModel(name=KEY.project))
    networks.add(_build_network(LONG), "create network")
    record = build_network_record_path(tmp_path, KEY.project, KEY.name)
    (record.parent / f"{SERIES_DIRECTORY}_stopped").mkdir()
    parsed: list[Path] = []
    payload_in = StoredNetwork.payload_in

    def count_parse(path: Path) -> dict[str, Any]:
        parsed.append(path)
        return payload_in(path)

    monkeypatch.setattr(StoredNetwork, "payload_in", count_parse)

    open_projects_again()

    assert record not in parsed
