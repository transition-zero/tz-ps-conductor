from __future__ import annotations

import math
from typing import Any, ClassVar, Literal

import numpy as np
import pytest
from pydantic import ValidationError
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    FloatArray,
    NetworkAwaitingSeries,
    NetworkModel,
    Parameter,
    SeriesIdentity,
    SeriesLengthMismatchError,
    ValueKind,
)
from tz_ps_models.float_array import serialize_json_numbers

_GAS = SeriesIdentity("Generator", "gas", "p_max_pu")
_CITY = SeriesIdentity("Load", "city", "p_set")


class _Generator(ComponentModel):
    component_type: Literal["Generator"] = "Generator"
    series_fields: ClassVar[frozenset[str]] = frozenset({"p_max_pu"})
    p_max_pu: float | FloatArray | None = None
    p_nom: float | None = None


def _build_network() -> NetworkModel:
    network = NetworkModel(name="grid", framework_name="unregistered", timesteps=("a", "b", "c"))
    generator = _Generator(name="gas", p_max_pu=np.array([0.5, math.nan, math.inf]), p_nom=100.0)
    generator.set_parameter(
        Parameter(attribute="efficiency", value_kind=ValueKind.CONSTANT, values=[-math.inf]),
        check_capability=False,
    )
    generator.set_parameter(
        Parameter(
            attribute="capital_cost",
            value_kind=ValueKind.CURVE,
            x_values=[0.0, 1.0],
            values=[10.0, 12.0],
        ),
        check_capability=False,
    )
    city = ComponentModel(component_type="Load", name="city")
    city.set_parameter(Parameter(attribute="p_set", values=[1.0, 2.0, 3.0]), check_capability=False)
    network.set_components([generator, city])
    return network


def _find_parameter(document: dict[str, Any], identity: SeriesIdentity) -> dict[str, Any]:
    found: dict[str, Any]
    (found,) = (
        parameter
        for parameter in document["parameters"]
        if (parameter["component_type"], parameter["component_name"], parameter["attribute"])
        == identity
    )
    return found


class TestTheDumpWithSeriesLengths:
    def test_a_series_is_its_identity_and_its_length(self) -> None:
        document = _build_network().serialize_with_series_lengths()

        assert _find_parameter(document, _GAS) == {
            "component_type": "Generator",
            "component_name": "gas",
            "attribute": "p_max_pu",
            "length": 3,
        }

    def test_a_constant_and_a_curve_keep_their_values(self) -> None:
        document = _build_network().serialize_with_series_lengths()

        constant = _find_parameter(document, SeriesIdentity("Generator", "gas", "efficiency"))
        curve = _find_parameter(document, SeriesIdentity("Generator", "gas", "capital_cost"))
        assert constant["values"] == ["-Infinity"]
        assert curve["x_values"] == [0.0, 1.0]
        assert curve["values"] == [10.0, 12.0]

    def test_with_each_series_put_back_it_is_the_json_dump(self) -> None:
        # Arrange
        network = _build_network()
        values = dict(network.iterate_series_values())

        # Act
        document = network.serialize_with_series_lengths()

        # Assert
        for parameter in document["parameters"]:
            if "length" in parameter:
                identity = SeriesIdentity(
                    parameter["component_type"], parameter["component_name"], parameter["attribute"]
                )
                assert parameter.pop("length") == values[identity].size
                parameter["values"] = serialize_json_numbers(values[identity])
        assert document == network.model_dump(mode="json")


class TestTheSeriesValues:
    def test_each_series_is_given_once_and_no_constant_or_curve(self) -> None:
        identities = [identity for identity, _ in _build_network().iterate_series_values()]

        assert sorted(identities) == sorted([_GAS, _CITY])

    def test_a_series_is_the_array_the_model_holds(self) -> None:
        network = _build_network()
        held = network.find_component(ComponentKey(name="gas", component_type="Generator"))
        assert isinstance(held, _Generator)

        values = dict(network.iterate_series_values())

        assert values[_GAS] is held.p_max_pu


def _spell_series_values(network: NetworkModel) -> dict[SeriesIdentity, list[float | str]]:
    """As JSON spells them, so NaN matches NaN."""
    return {
        identity: serialize_json_numbers(values)
        for identity, values in network.iterate_series_values()
    }


class TestTheModelOfADumpWithSeriesLengths:
    def test_each_series_takes_its_values_from_the_mapping(self) -> None:
        # Arrange
        network = _build_network()
        document = network.serialize_with_series_lengths()

        # Act
        parsed = NetworkModel.parse_with_series_values(
            document, dict(network.iterate_series_values())
        )

        # Assert
        assert _spell_series_values(parsed) == _spell_series_values(network)
        assert parsed.serialize_with_series_lengths() == document

    def test_a_series_holds_a_read_only_copy_of_the_array_it_was_given(self) -> None:
        # Arrange
        network = _build_network()
        given = {_GAS: np.array([0.1, 0.2, 0.3]), _CITY: np.array([1.0, 2.0, 3.0])}

        # Act
        parsed = NetworkModel.parse_with_series_values(
            network.serialize_with_series_lengths(), given
        )

        # Assert
        held = dict(parsed.iterate_series_values())[_GAS]
        assert not np.shares_memory(held, given[_GAS])
        assert not held.flags.writeable

    def test_a_series_whose_values_are_absent_is_refused(self) -> None:
        network = _build_network()
        values = dict(network.iterate_series_values())
        del values[_CITY]

        with pytest.raises(SeriesLengthMismatchError, match="'p_set' of Load 'city' holds 0 value"):
            NetworkModel.parse_with_series_values(network.serialize_with_series_lengths(), values)

    def test_a_series_whose_values_hold_another_count_is_refused(self) -> None:
        network = _build_network()
        values = {**dict(network.iterate_series_values()), _CITY: np.array([1.0, 2.0])}

        with pytest.raises(SeriesLengthMismatchError, match="'p_set' of Load 'city' holds 2 value"):
            NetworkModel.parse_with_series_values(network.serialize_with_series_lengths(), values)


def _parse_awaiting_series(network: NetworkModel) -> NetworkAwaitingSeries:
    return NetworkAwaitingSeries.parse(network.serialize_with_series_lengths())


class TestTheModelOfADumpWithSeriesInParts:
    def test_each_series_takes_its_values_from_the_part_that_holds_it(self) -> None:
        # Arrange
        network = _build_network()
        awaiting = _parse_awaiting_series(network)

        # Act
        for identity, values in network.iterate_series_values():
            awaiting.add_series_values({identity: values})

        # Assert
        parsed = awaiting.build_network()
        assert _spell_series_values(parsed) == _spell_series_values(network)
        assert parsed.serialize_with_series_lengths() == network.serialize_with_series_lengths()

    def test_a_series_holds_a_read_only_copy_of_its_part(self) -> None:
        # Arrange
        awaiting = _parse_awaiting_series(_build_network())
        part = {_GAS: np.array([0.1, 0.2, 0.3]), _CITY: np.array([1.0, 2.0, 3.0])}

        # Act
        awaiting.add_series_values(part)

        # Assert
        held = dict(awaiting.build_network().iterate_series_values())[_GAS]
        assert not np.shares_memory(held, part[_GAS])
        assert not held.flags.writeable

    def test_a_big_endian_part_is_held_as_native_numbers(self) -> None:
        # Arrange
        awaiting = _parse_awaiting_series(_build_network())
        part = {
            _GAS: np.array([0.1, math.nan, -0.0], dtype=">f8"),
            _CITY: np.array([1.0, 2.0, 3.0], dtype=">f8"),
        }

        # Act
        awaiting.add_series_values(part)

        # Assert
        held = dict(awaiting.build_network().iterate_series_values())[_GAS]
        assert held.dtype == np.dtype(np.float64)
        assert np.array_equal(held, [0.1, math.nan, -0.0], equal_nan=True)

    def test_a_series_no_part_holds_is_refused(self) -> None:
        # Arrange
        awaiting = _parse_awaiting_series(_build_network())
        awaiting.add_series_values({_GAS: np.array([0.1, 0.2, 0.3])})

        # Act / Assert
        with pytest.raises(SeriesLengthMismatchError, match="'p_set' of Load 'city' holds 0 value"):
            awaiting.build_network()

    def test_a_part_holding_another_count_is_refused(self) -> None:
        awaiting = _parse_awaiting_series(_build_network())

        with pytest.raises(SeriesLengthMismatchError, match="'p_set' of Load 'city' holds 2 value"):
            awaiting.add_series_values({_CITY: np.array([1.0, 2.0])})

    def test_a_series_the_document_does_not_hold_apart_is_left_out(self) -> None:
        # Arrange
        network = _build_network()
        awaiting = _parse_awaiting_series(network)
        stranger = SeriesIdentity("Load", "city", "q_set")

        # Act
        awaiting.add_series_values(
            {**dict(network.iterate_series_values()), stranger: np.array([1.0, 2.0, 3.0])}
        )

        # Assert
        assert stranger not in dict(awaiting.build_network().iterate_series_values())

    def test_a_series_held_apart_twice_is_refused(self) -> None:
        # Arrange
        document = _build_network().serialize_with_series_lengths()
        document["parameters"].append(dict(_find_parameter(document, _GAS)))

        # Act / Assert
        with pytest.raises(ValidationError, match="duplicate parameter for attribute 'p_max_pu'"):
            NetworkAwaitingSeries.parse(document)

    def test_a_series_a_part_gives_twice_is_refused(self) -> None:
        # Arrange
        awaiting = _parse_awaiting_series(_build_network())
        awaiting.add_series_values({_GAS: np.array([0.1, 0.2, 0.3])})

        # Act / Assert
        with pytest.raises(ValidationError, match="duplicate parameter for attribute 'p_max_pu'"):
            awaiting.add_series_values({_GAS: np.array([0.1, 0.2, 0.3])})

    def test_a_series_of_a_component_the_network_lacks_is_refused_as_the_model_refuses_it(
        self,
    ) -> None:
        """A reader of a stored network reports a ValidationError as a corrupt record."""
        # Arrange
        document = _build_network().serialize_with_series_lengths()
        ghost = {**_find_parameter(document, _GAS), "component_name": "ghost"}
        document["parameters"].append(ghost)

        # Act / Assert
        with pytest.raises(ValidationError, match="no component 'ghost' of type 'Generator'"):
            NetworkModel.parse_with_series_values(
                document,
                {
                    **dict(_build_network().iterate_series_values()),
                    SeriesIdentity("Generator", "ghost", "p_max_pu"): np.array([1.0, 2.0, 3.0]),
                },
            )
