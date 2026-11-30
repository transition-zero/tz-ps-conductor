"""One formula worked out by each adapter where it keeps the values.

This suite asserts the answers and not how they are reached. That the answers equal the
expression engine's is `tz_ps_expression_sql`'s own conformance suite, which runs both ways
over one version; here each backend is held to the same numbers.
"""

from __future__ import annotations

from collections.abc import Sequence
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
from tz_ps_datawarehouse.config import DEFAULT_MAX_INLINE_SERIES_LENGTH
from tz_ps_expression_sql import AggregatePlan, UnsupportedPart, build_aggregate_plan
from tz_ps_expressions import DivisionByZeroError, Measure, parse_derived_value
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    Framework,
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

FRAMEWORK = "expression_aggregate_fw"

KEY = NetworkKey(project="acme", name="baseline")

RUN = "run-1"

LOADS = ("north", "south", "east")

CAPABLE = frozenset({"p_set"})

LONG = DEFAULT_MAX_INLINE_SERIES_LENGTH + 1
"""One value longer than the limit, so a version keeps each series apart from its
document."""

_WEIGHTING = "loads"

# north holds a series, south holds one number, and east holds neither.
_SERIES = {"north": None}

_CONSTANTS: dict[tuple[str, str], float] = {
    ("north", "p_nom"): 2.0,
    ("south", "p_nom"): 4.0,
    ("east", "p_nom"): 0.0,
    ("south", "p_set"): 5.0,
}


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
                ),
            ),
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


class _Facts:
    """What a plan reads of this version besides its stored values."""

    def __init__(self, length: int) -> None:
        self._length = length

    @property
    def timestep_count(self) -> int:
        return self._length

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        if component_type != "Load":
            return None
        if attribute == "p_set":
            return AttributeFacts(AttributeKind.INPUT, True)
        if attribute == "p_nom":
            return AttributeFacts(AttributeKind.INPUT, False)
        return None

    def has_network(self) -> bool:
        return True

    def list_matches(self, reference: Quantity | Selection) -> list[str]:
        return list(LOADS)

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
    """north's p_set rises from one; south holds one number for it and east holds none."""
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
    return network


@pytest.fixture()
def stored(networks: NetworkWarehouse, projects: ProjectWarehouse, length: int) -> NetworkWarehouse:
    projects.create(ProjectModel(name=KEY.project))
    networks.add(_build_network(length), "create network")
    return networks


def _build_plan(text: str, length: int) -> AggregatePlan:
    plan = build_aggregate_plan(parse_derived_value(text), _Facts(length))
    assert not isinstance(plan, UnsupportedPart), plan.reason
    return plan


def _read(networks: NetworkWarehouse, text: str, length: int) -> tuple[float | None, bool]:
    answer = networks.read_expression_aggregate(KEY, _build_plan(text, length))
    return answer.value, answer.is_held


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
    assert value == pytest.approx(6.0)


def test_a_mean_divides_by_the_cells_it_counted(stored: NetworkWarehouse, length: int) -> None:
    value, is_held = _read(stored, "mean(Load.p_nom)", length)

    assert is_held
    assert value == pytest.approx(2.0)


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
    assert value == pytest.approx(2.0)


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
