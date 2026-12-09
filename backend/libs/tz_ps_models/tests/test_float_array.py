from __future__ import annotations

import copy
import math
import pickle
import sys
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from types import FrameType
from typing import Any, ClassVar, Literal

import numpy as np
import pytest
from pydantic import ValidationError
from tz_ps_models import (
    ComponentModel,
    FloatArray,
    NetworkModel,
    Parameter,
    RunAttribute,
    ValueKind,
)


class _Generator(ComponentModel):
    component_type: Literal["Generator"] = "Generator"
    series_fields: ClassVar[frozenset[str]] = frozenset({"p_max_pu"})
    p_max_pu: float | FloatArray | None = None
    p_nom: float | None = None


def _is_read_only_float64(array: object) -> bool:
    return (
        isinstance(array, np.ndarray)
        and array.dtype == np.float64
        and array.ndim == 1
        and not array.flags.writeable
    )


def _build_generator(**attributes: Any) -> _Generator:
    return _Generator(name="gas", **attributes)


def _build_network(*components: ComponentModel, timestep_count: int = 3) -> NetworkModel:
    network = NetworkModel(
        name="grid",
        framework_name="unregistered",
        timesteps=tuple(f"t{index}" for index in range(timestep_count)),
    )
    network.set_components(list(components))
    return network


_COPIES: dict[str, Callable[[Any], Any]] = {
    "deepcopy": copy.deepcopy,
    "model_copy_deep": lambda model: model.model_copy(deep=True),
    "pickle": lambda model: pickle.loads(pickle.dumps(model)),
}

_HOLDERS: dict[str, Callable[[Any], Any]] = {"original": lambda model: model, **_COPIES}


class TestAParameterHoldsAReadOnlyFloat64Array:
    def test_the_three_strings_load_as_floats(self) -> None:
        parameter = Parameter(attribute="p_max_pu", values=[1.0, "NaN", "Infinity", "-Infinity"])

        assert _is_read_only_float64(parameter.values)
        np.testing.assert_array_equal(parameter.values, [1.0, math.nan, math.inf, -math.inf])

    @pytest.mark.parametrize(
        "written",
        [[0.5, 1], (0.5, 1), np.array([0.5, 1.0]), np.array([1, 2], dtype=np.int64) / 2],
        ids=["list", "tuple", "array", "computed array"],
    )
    def test_a_list_a_tuple_and_an_array_load_alike(self, written: Any) -> None:
        parameter = Parameter(attribute="p_max_pu", values=written)

        assert _is_read_only_float64(parameter.values)
        np.testing.assert_array_equal(parameter.values, np.asarray(written, dtype=np.float64))

    def test_the_array_is_a_copy_the_caller_can_still_change(self) -> None:
        written = np.array([0.5, 1.0])

        parameter = Parameter(attribute="p_max_pu", values=written)
        written[0] = 9.0

        assert written.flags.writeable
        assert parameter.values[0] == 0.5

    def test_text_that_is_not_a_number_is_refused(self) -> None:
        with pytest.raises(ValidationError, match="high"):
            Parameter(attribute="p_max_pu", values=["high"])

    def test_a_complex_array_is_refused_rather_than_cut_to_its_real_part(self) -> None:
        with pytest.raises(ValidationError, match="valid number"):
            Parameter(attribute="p_max_pu", values=np.array([1.0 + 2.0j, 3.0 + 0.0j]))

    def test_a_list_of_complex_numbers_is_refused_rather_than_cut_to_its_real_part(self) -> None:
        with pytest.raises(ValidationError, match="valid number"):
            Parameter(attribute="p_max_pu", values=[np.complex128(1.0 + 2.0j), np.complex128(3.0)])

    @pytest.mark.parametrize(
        "written",
        [
            np.array(["2020-01-01", "2020-01-02"], dtype="datetime64[ns]"),
            np.array([1, 2], dtype="timedelta64[s]"),
            np.array([1, 2], dtype="timedelta64[ns]"),
            [np.datetime64("2020-01-01", "ns")],
        ],
        ids=["dates", "durations", "nanosecond durations", "a list of dates"],
    )
    def test_a_time_is_refused_rather_than_cut_to_its_count_of_units(self, written: Any) -> None:
        with pytest.raises(ValidationError, match="valid number"):
            Parameter(attribute="p_max_pu", values=written)

    def test_a_table_of_values_is_refused(self) -> None:
        with pytest.raises(ValidationError, match="one-dimensional"):
            Parameter(attribute="p_max_pu", values=[[1.0, 2.0]])

    def test_a_curve_holds_both_halves_as_read_only_arrays(self) -> None:
        curve = Parameter(
            attribute="efficiency",
            value_kind=ValueKind.CURVE,
            x_values=(0.0, 1.0),
            values=(0.0, 0.6),
        )

        assert _is_read_only_float64(curve.x_values)
        assert _is_read_only_float64(curve.values)

    def test_a_series_holds_no_x_values(self) -> None:
        parameter = Parameter(attribute="p_max_pu", values=[1.0])

        assert _is_read_only_float64(parameter.x_values)
        assert parameter.x_values.size == 0

    @pytest.mark.parametrize("build_copy", _COPIES.values(), ids=_COPIES.keys())
    def test_every_copy_holds_read_only_arrays(self, build_copy: Callable[[Any], Any]) -> None:
        curve = Parameter(
            attribute="efficiency",
            value_kind=ValueKind.CURVE,
            x_values=(0.0, 1.0),
            values=(0.0, 0.6),
        )

        copied = build_copy(curve)

        assert _is_read_only_float64(copied.values)
        assert _is_read_only_float64(copied.x_values)
        assert copied == curve

    @pytest.mark.parametrize("build_copy", _HOLDERS.values(), ids=_HOLDERS.keys())
    def test_no_holder_lets_writes_be_turned_back_on(
        self, build_copy: Callable[[Any], Any]
    ) -> None:
        held = build_copy(Parameter(attribute="p_max_pu", values=[0.5, 1.0])).values

        with pytest.raises(ValueError, match="WRITEABLE"):
            held.flags.writeable = True


class TestTwoParametersAreEqualWhenTheirValuesAre:
    def test_nan_equals_nan(self) -> None:
        assert Parameter(attribute="p", values=[math.nan, 1.0]) == Parameter(
            attribute="p", values=["NaN", 1.0]
        )

    def test_minus_zero_equals_zero(self) -> None:
        assert Parameter(attribute="p", values=[-0.0]) == Parameter(attribute="p", values=[0.0])

    def test_other_values_are_not_equal(self) -> None:
        assert Parameter(attribute="p", values=[1.0, 2.0]) != Parameter(
            attribute="p", values=[1.0, 3.0]
        )

    def test_other_lengths_are_not_equal(self) -> None:
        assert Parameter(attribute="p", values=[1.0]) != Parameter(attribute="p", values=[1.0, 1.0])

    def test_other_kinds_are_not_equal(self) -> None:
        assert Parameter(attribute="p", values=[1.0]) != Parameter(
            attribute="p", value_kind=ValueKind.CONSTANT, values=[1.0]
        )

    def test_a_parameter_is_not_hashable(self) -> None:
        with pytest.raises(TypeError, match="unhashable"):
            hash(Parameter(attribute="p", values=[1.0]))


class TestAJsonDumpSpellsEachNonFiniteNumber:
    def test_a_parameter(self) -> None:
        parameter = Parameter(attribute="p", values=[1.0, math.nan, math.inf, -math.inf])

        assert parameter.model_dump(mode="json")["values"] == [1.0, "NaN", "Infinity", "-Infinity"]

    def test_a_python_dump_gives_the_array(self) -> None:
        parameter = Parameter(attribute="p", values=[1.0, math.nan])

        assert parameter.model_dump()["values"] is parameter.values

    def test_a_component(self) -> None:
        component = _build_generator(p_max_pu=[0.5, math.nan], p_nom=math.inf)
        component.unmapped = {"availability": -math.inf}

        dumped = component.model_dump(mode="json")

        assert dumped["p_max_pu"] == [0.5, "NaN"]
        assert dumped["p_nom"] == "Infinity"
        assert dumped["unmapped"] == {"availability": "-Infinity"}

    def test_a_component_s_write_body(self) -> None:
        body = _build_generator(p_nom=math.nan).serialize_write_body()

        assert body["p_nom"] == "NaN"

    def test_a_network(self) -> None:
        network = _build_network(_build_generator(p_max_pu=[0.5, math.nan, 1.0], p_nom=math.inf))
        network.metadata = {"objective": math.nan}

        dumped = network.model_dump(mode="json")

        assert dumped["metadata"] == {"objective": "NaN"}
        assert dumped["components"][0]["p_nom"] == "Infinity"
        assert dumped["parameters"][0]["values"] == [0.5, "NaN", 1.0]

    def test_a_run_attribute(self) -> None:
        assert RunAttribute(name="objective", value=math.inf).model_dump(mode="json") == {
            "name": "objective",
            "value": "Infinity",
        }


class TestASingleNumberIsAFloat:
    def test_a_component_field_written_as_a_string(self) -> None:
        assert _build_generator(p_nom="Infinity").p_nom == math.inf

    def test_an_unmapped_value_written_as_a_string(self) -> None:
        component = _build_generator(unmapped={"availability": "NaN"})

        assert math.isnan(component.unmapped["availability"])  # type: ignore[arg-type]

    def test_an_extra_attribute_of_a_generic_component(self) -> None:
        component = ComponentModel.model_validate(
            {"name": "gas", "component_type": "Generator", "cost": "-Infinity"}
        )

        assert component.find_value("cost") == -math.inf
        component.cost = "NaN"
        assert math.isnan(component.find_value("cost"))  # type: ignore[arg-type]

    def test_network_metadata_written_as_a_string(self) -> None:
        network = NetworkModel(
            name="grid",
            framework_name="unregistered",
            metadata={"objective": "NaN", "bound": "Infinity"},
        )

        assert math.isnan(network.metadata["objective"])  # type: ignore[arg-type]
        assert network.metadata["bound"] == math.inf

    def test_a_constant_reads_as_a_python_float(self) -> None:
        component = _build_generator()
        component.set_parameter(
            Parameter(attribute="p_nom", value_kind=ValueKind.CONSTANT, values=["Infinity"])
        )

        held = component.find_value("p_nom")

        assert type(held) is float
        assert held == math.inf


class TestAComponentHoldsEachSeriesAsAReadOnlyArray:
    def test_a_series_written_as_a_list(self) -> None:
        assert _is_read_only_float64(_build_generator(p_max_pu=[0.5, "NaN"]).p_max_pu)

    def test_a_series_assigned_as_an_array_is_copied(self) -> None:
        component = _build_generator()
        written = np.array([0.5, 1.0])

        component.p_max_pu = written
        written[0] = 9.0

        assert _is_read_only_float64(component.p_max_pu)
        np.testing.assert_array_equal(component.p_max_pu, [0.5, 1.0])

    def test_a_series_on_a_generic_component(self) -> None:
        component = ComponentModel(name="gas", component_type="Generator")
        component.set_parameter(
            Parameter(attribute="p_max_pu", values=[0.5]), check_capability=False
        )

        assert _is_read_only_float64(component.find_value("p_max_pu"))

    def test_a_read_gives_the_array_the_component_holds(self) -> None:
        component = _build_generator(p_max_pu=[0.5, 1.0])

        assert component.find_value("p_max_pu") is component.p_max_pu
        assert component.parameters[0].values is component.p_max_pu

    @pytest.mark.parametrize("build_copy", _COPIES.values(), ids=_COPIES.keys())
    def test_every_copy_holds_read_only_arrays(self, build_copy: Callable[[Any], Any]) -> None:
        component = _build_generator(p_max_pu=[0.5, 1.0])
        component.set_parameter(
            Parameter(attribute="p_nom", value_kind=ValueKind.CONSTANT, values=[1.0])
        )

        copied = build_copy(component)

        assert _is_read_only_float64(copied.p_max_pu)
        assert _is_read_only_float64(copied.find_parameter("p_nom").values)

    @pytest.mark.parametrize("build_copy", _HOLDERS.values(), ids=_HOLDERS.keys())
    def test_no_holder_lets_writes_be_turned_back_on(
        self, build_copy: Callable[[Any], Any]
    ) -> None:
        held = build_copy(_build_generator(p_max_pu=[0.5, 1.0])).find_value("p_max_pu")

        with pytest.raises(ValueError, match="WRITEABLE"):
            held.flags.writeable = True

    def test_every_copy_of_a_network_holds_read_only_arrays(self) -> None:
        network = _build_network(_build_generator(p_max_pu=[0.5, 1.0, 1.0]))

        copied = copy.deepcopy(network)

        assert _is_read_only_float64(copied.parameters[0].values)


class TestTwoComponentsAreEqualWhenTheirValuesAre:
    def test_nan_in_a_series_a_field_and_unmapped(self) -> None:
        def build() -> _Generator:
            return _build_generator(
                p_max_pu=[0.5, float("nan")],
                p_nom=float("nan"),
                unmapped={"availability": float("nan")},
            )

        assert build() == build()

    def test_another_series_is_not_equal(self) -> None:
        assert _build_generator(p_max_pu=[0.5, 1.0]) != _build_generator(p_max_pu=[0.5, 0.9])

    def test_a_series_is_not_equal_to_a_single_number(self) -> None:
        assert _build_generator(p_max_pu=[0.5]) != _build_generator(p_max_pu=0.5)

    def test_two_networks_holding_nan(self) -> None:
        def build() -> NetworkModel:
            return _build_network(
                _build_generator(p_max_pu=[0.5, float("nan"), 1.0], p_nom=float("nan"))
            )

        assert build() == build()

    def test_a_network_equals_itself_after_a_json_round_trip(self) -> None:
        component = ComponentModel.model_validate(
            {
                "name": "gas",
                "component_type": "Generator",
                "p_nom": math.inf,
                "unmapped": {"x": math.nan},
            }
        )
        component.set_parameter(
            Parameter(attribute="p_max_pu", values=[0.5, math.nan, -math.inf]),
            check_capability=False,
        )
        network = _build_network(component)

        loaded = NetworkModel.model_validate(network.model_dump(mode="json"))

        assert loaded == network


@contextmanager
def _count_python_steps() -> Iterator[list[int]]:
    """Each call and each line a Python frame runs, so that each pass of a loop counts."""
    counted = [0]

    def count(frame: FrameType, event: str, argument: Any) -> Any:
        counted[0] += 1
        return count

    previous = sys.gettrace()
    sys.settrace(count)
    try:
        yield counted
    finally:
        sys.settrace(previous)


@pytest.mark.inspects_code
def test_no_read_or_check_visits_a_series_one_value_at_a_time() -> None:
    timestep_count = 100_000
    numbers = np.linspace(0.0, 1.0, timestep_count)
    numbers[::20_000] = math.nan
    written = numbers.tolist()
    network = _build_network(timestep_count=timestep_count)
    other = _build_network(timestep_count=timestep_count)

    with _count_python_steps() as counted:
        network.add_or_replace(_build_generator(p_max_pu=written))
        other.add_or_replace(_build_generator(p_max_pu=numbers))
        network.validate_values()
        same = network == other
        dumped = network.model_dump(mode="json")
        Parameter.model_validate(
            {"attribute": "p_max_pu", "values": dumped["parameters"][0]["values"]}
        )

    assert same
    assert counted[0] < timestep_count / 10
