from __future__ import annotations

import numpy as np
import pytest
from tz_ps_models import ComponentModel, DimensionLabel, NetworkDimension, Parameter
from tz_ps_models.effective_values import (
    build_effective_names,
    build_member_value,
    find_effective_name,
    find_effective_value,
    validate_coordinates,
    validate_one_label_for_each_dimension,
)
from tz_ps_models.errors import (
    LabelNamedTwiceError,
    LabelRequiredError,
    UnknownDimensionError,
    UnknownLabelError,
)
from tz_ps_models.parameter import ValueKind, ValueType

_SCENARIOS = NetworkDimension(
    name="scenario",
    labels=(DimensionLabel(key="low", name="Low"), DimensionLabel(key="high", name="High")),
    data={"weight": (0.4, 0.6)},
)


def _build_constant(attribute: str, value: float) -> Parameter:
    return Parameter(attribute=attribute, value_kind=ValueKind.CONSTANT, values=(value,))


def _build_gas() -> ComponentModel:
    """A cost of 60.0 that is 100.0 in "high", a limit only "high" holds, and a result
    for each label."""
    gas = ComponentModel.model_validate(
        {"name": "gas", "component_type": "Generator", "marginal_cost": 60.0}
    )
    members = (
        _build_constant("marginal_cost[scenario=high]", 100.0),
        _build_constant("p_nom_max[scenario=high]", 7.0),
        _build_constant("p_nom_opt[scenario=low]", 1.0),
        _build_constant("p_nom_opt[scenario=high]", 2.0),
        Parameter(attribute="p[scenario=low]", values=(0.1, 0.2)),
        Parameter(attribute="p[scenario=high]", values=(0.3, 0.4)),
    )
    for member in members:
        gas.set_parameter(member, check_capability=False)
    return gas


class TestTheNameAValueIsHeldUnder:
    def test_a_member_for_the_label_is_read_before_the_plain_value(self) -> None:
        held = {"marginal_cost", "marginal_cost[scenario=high]"}

        found = find_effective_name("marginal_cost", {"scenario": "high"}, held, ["scenario"])

        assert found == "marginal_cost[scenario=high]"

    def test_a_label_with_no_member_reads_the_plain_value(self) -> None:
        held = {"marginal_cost", "marginal_cost[scenario=high]"}

        found = find_effective_name("marginal_cost", {"scenario": "low"}, held, ["scenario"])

        assert found == "marginal_cost"

    def test_no_coordinate_reads_the_plain_value(self) -> None:
        held = {"marginal_cost", "marginal_cost[scenario=high]"}

        assert find_effective_name("marginal_cost", {}, held, ["scenario"]) == "marginal_cost"

    def test_members_alone_read_with_no_coordinate_are_refused_naming_the_dimension(self) -> None:
        held = {"p_nom_opt[scenario=low]", "p_nom_opt[scenario=high]"}

        with pytest.raises(LabelRequiredError, match="'scenario'") as refused:
            find_effective_name("p_nom_opt", {}, held, ["scenario"])

        assert refused.value.attribute == "p_nom_opt"
        assert refused.value.dimension == "scenario"

    def test_the_refusal_of_a_member_one_label_holds_claims_no_value_for_each_label(self) -> None:
        with pytest.raises(LabelRequiredError) as refused:
            find_effective_name("p_nom_max", {}, {"p_nom_max[scenario=high]"}, ["scenario"])

        assert str(refused.value) == (
            "'p_nom_max' has no value of its own, so a read of it must name a label of the "
            "dimension 'scenario'"
        )

    def test_a_label_with_no_member_and_no_plain_value_reads_nothing(self) -> None:
        held = {"p_nom_max[scenario=high]"}

        assert find_effective_name("p_nom_max", {"scenario": "low"}, held, ["scenario"]) is None

    def test_an_attribute_held_under_no_name_reads_nothing(self) -> None:
        assert (
            find_effective_name("p_nom", {"scenario": "low"}, {"p_nom_max"}, ["scenario"]) is None
        )

    def test_a_member_of_another_attribute_is_not_read(self) -> None:
        held = {"p_nom", "p_nom_max[scenario=high]"}

        assert find_effective_name("p_nom", {"scenario": "high"}, held, ["scenario"]) == "p_nom"

    def test_a_name_in_brackets_that_names_no_dimension_of_the_network_is_no_member(self) -> None:
        held = {"flow_cap", "flow_cap[carriers=power]"}

        found = find_effective_name("flow_cap", {"carriers": "power"}, held, ["scenario"])

        assert found == "flow_cap"

    def test_a_member_of_two_dimensions_is_read_when_both_are_named(self) -> None:
        held = {"cost[period=2030,scenario=low]"}
        coordinates = {"scenario": "low", "period": "2030"}

        found = find_effective_name("cost", coordinates, held, ["scenario", "period"])

        assert found == "cost[period=2030,scenario=low]"

    def test_a_member_of_two_dimensions_read_with_one_named_is_refused_naming_the_other(
        self,
    ) -> None:
        held = {"cost[period=2030,scenario=low]"}

        with pytest.raises(LabelRequiredError) as refused:
            find_effective_name("cost", {"scenario": "low"}, held, ["scenario", "period"])

        assert refused.value.dimension == "period"

    def test_a_member_of_one_dimension_is_read_when_a_second_is_named_too(self) -> None:
        held = {"cost", "cost[scenario=low]"}
        coordinates = {"scenario": "low", "period": "2030"}

        found = find_effective_name("cost", coordinates, held, ["scenario", "period"])

        assert found == "cost[scenario=low]"


class TestTheNamesAComponentIsReadUnder:
    def test_each_attribute_names_the_member_or_the_plain_name_that_holds_it(self) -> None:
        held = {"cost[scenario=high]", "cost", "limit", "flow[scenario=low]", "flow[scenario=high]"}

        names = build_effective_names(held, {"scenario": "high"}, ["scenario"])

        assert list(names.items()) == [
            ("cost", "cost[scenario=high]"),
            ("flow", "flow[scenario=high]"),
            ("limit", "limit"),
        ]

    def test_an_attribute_that_holds_no_value_at_the_label_is_left_out(self) -> None:
        names = build_effective_names({"cost[scenario=high]"}, {"scenario": "low"}, ["scenario"])

        assert names == {}

    def test_members_alone_read_with_no_coordinate_are_refused(self) -> None:
        with pytest.raises(LabelRequiredError):
            build_effective_names({"flow[scenario=low]"}, {}, ["scenario"])


class TestTheValueAMemberHoldsForItsAttribute:
    @pytest.mark.parametrize(
        ("held", "value_type", "answered"),
        [
            (2.0, ValueType.INT, 2),
            (2.0, ValueType.FLOAT, 2.0),
            (2.5, ValueType.FLOAT, 2.5),
            (1.0, ValueType.BOOL, True),
            (0.0, ValueType.BOOL, False),
            (2.0, None, 2.0),
            (float("inf"), ValueType.INT, float("inf")),
        ],
    )
    def test_a_member_s_float_is_read_as_its_attribute_s_type(
        self, held: float, value_type: ValueType | None, answered: object
    ) -> None:
        value = build_member_value(held, value_type)

        assert value == answered
        assert type(value) is type(answered)


class TestTheCoordinatesOfARead:
    def test_a_label_the_dimension_holds_is_taken(self) -> None:
        validate_coordinates({"scenario": "high"}, [_SCENARIOS])

    def test_no_coordinate_is_taken_by_a_network_with_no_dimension(self) -> None:
        validate_coordinates({}, [])

    def test_a_label_the_dimension_does_not_hold_is_refused(self) -> None:
        with pytest.raises(UnknownLabelError, match="'medium'") as refused:
            validate_coordinates({"scenario": "medium"}, [_SCENARIOS])

        assert (refused.value.dimension, refused.value.key) == ("scenario", "medium")

    def test_a_dimension_the_network_does_not_hold_is_refused(self) -> None:
        with pytest.raises(UnknownDimensionError, match="'period'") as refused:
            validate_coordinates({"period": "2030"}, [_SCENARIOS])

        assert refused.value.dimension == "period"

    def test_a_coordinate_on_a_network_with_no_dimension_is_refused(self) -> None:
        with pytest.raises(UnknownDimensionError, match="'scenario'"):
            validate_coordinates({"scenario": "high"}, [])


class TestAnAttributeReadBesideCoordinates:
    def test_a_member_of_a_dimension_a_coordinate_names_is_refused(self) -> None:
        with pytest.raises(LabelNamedTwiceError, match="which a coordinate names too") as refused:
            validate_one_label_for_each_dimension(
                ["cost", "cost[scenario=high]"], {"scenario": "low"}
            )

        assert (refused.value.attribute, refused.value.dimension) == (
            "cost[scenario=high]",
            "scenario",
        )

    def test_a_member_of_a_dimension_no_coordinate_names_is_taken(self) -> None:
        validate_one_label_for_each_dimension(["cost[scenario=high]"], {"period": "2030"})

    def test_a_plain_name_is_taken(self) -> None:
        validate_one_label_for_each_dimension(["cost"], {"scenario": "low"})


class TestTheValueAComponentHoldsForALabel:
    def test_a_member_for_the_label_is_its_value(self) -> None:
        found = find_effective_value(
            _build_gas(), "marginal_cost", {"scenario": "high"}, ["scenario"]
        )

        assert found == 100.0

    def test_a_label_with_no_member_takes_the_plain_value(self) -> None:
        found = find_effective_value(
            _build_gas(), "marginal_cost", {"scenario": "low"}, ["scenario"]
        )

        assert found == 60.0

    def test_a_series_member_is_read_whole(self) -> None:
        found = find_effective_value(_build_gas(), "p", {"scenario": "high"}, ["scenario"])

        np.testing.assert_array_equal(found, [0.3, 0.4])

    def test_a_member_held_as_a_field_of_the_component_is_read(self) -> None:
        held = ComponentModel.model_validate(
            {"name": "x", "component_type": "Thing", "cost": 60.0, "cost[scenario=high]": 100.0}
        )

        found = [
            find_effective_value(held, "cost", {"scenario": key}, ["scenario"])
            for key in ("low", "high")
        ]

        assert found == [60.0, 100.0]

    def test_a_result_read_with_no_coordinate_is_refused(self) -> None:
        with pytest.raises(LabelRequiredError, match="p_nom_opt"):
            find_effective_value(_build_gas(), "p_nom_opt", {}, ["scenario"])

    def test_a_member_held_with_no_plain_value_reads_nothing_for_another_label(self) -> None:
        found = find_effective_value(_build_gas(), "p_nom_max", {"scenario": "low"}, ["scenario"])

        assert found is None

    def test_a_plain_value_is_read_on_a_network_with_no_dimension(self) -> None:
        assert find_effective_value(_build_gas(), "marginal_cost", {}, []) == 60.0

    def test_a_result_read_on_a_network_with_no_dimension_reads_nothing(self) -> None:
        assert find_effective_value(_build_gas(), "p_nom_opt", {}, []) is None


class TestAComponentReadByALabel:
    def test_the_member_the_coordinates_name_is_read(self) -> None:
        assert _build_gas().find_value("marginal_cost", {"scenario": "high"}) == 100.0

    def test_a_label_with_no_member_reads_the_plain_value(self) -> None:
        assert _build_gas().find_value("marginal_cost", {"scenario": "low"}) == 60.0

    def test_a_result_read_with_no_coordinate_finds_nothing(self) -> None:
        assert _build_gas().find_value("p_nom_opt") is None
        assert _build_gas().find_value("p_nom_opt", {}) is None

    def test_a_result_is_read_at_its_label(self) -> None:
        assert _build_gas().find_value("p_nom_opt", {"scenario": "low"}) == 1.0
