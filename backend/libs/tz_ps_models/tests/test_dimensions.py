from __future__ import annotations

import copy
import pickle
from typing import Any

import pytest
from tz_ps_models import ComponentModel, Framework, NetworkModel, NetworkStatus, Parameter
from tz_ps_models.component import ComponentType, PortFamily
from tz_ps_models.dimensions import (
    DimensionLabel,
    DimensionRole,
    DimensionType,
    NetworkDimension,
    build_label_keys,
)
from tz_ps_models.errors import InvalidDimensionsError, InvalidNetworkValuesError
from tz_ps_models.expressions import AttributeKind
from tz_ps_models.framework import is_writable_outside_a_solve
from tz_ps_models.parameter import ParameterType, SeriesSupport, ValueKind, ValueType

FRAMEWORK = "stochastic_fw"
_TIMESTEPS = ("t0", "t1", "t2")


@pytest.fixture(autouse=True)
def clear_framework_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


def _parameter_type(name: str, *, is_output: bool = False) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=FRAMEWORK,
        value_type=ValueType.FLOAT,
        series_support=SeriesSupport.OPTIONAL,
        display_name=name,
        is_output_field=is_output,
        kind=AttributeKind.RESULT if is_output else AttributeKind.INPUT,
    )


_GENERATOR = ComponentType(
    name="Generator",
    framework_name=FRAMEWORK,
    url_token="generators",
    parameter_types=(
        _parameter_type("marginal_cost"),
        _parameter_type("p", is_output=True),
        _parameter_type("flow", is_output=True),
    ),
    port_families=(
        PortFamily(
            name="flow", base="flow", input=False, pattern=r"^flow\[carriers=[a-z]+\](?![\s\S])"
        ),
    ),
)


class _Framework(Framework):
    def __init__(self, dimension_types: tuple[DimensionType, ...]) -> None:
        self._dimension_types = dimension_types

    @property
    def name(self) -> str:
        return FRAMEWORK

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return (_GENERATOR,)

    @property
    def dimension_types(self) -> tuple[DimensionType, ...]:
        return self._dimension_types

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


_SCENARIO = DimensionType(name="scenario", role=DimensionRole.STOCHASTIC_SCENARIO)


def _register(*dimension_types: DimensionType) -> None:
    Framework.register(_Framework(dimension_types))


def _build_scenarios(
    weights: tuple[float, ...] = (0.4, 0.6),
    labels: tuple[tuple[str, str], ...] = (("low", "Low gas price"), ("high", "High gas price")),
    name: str = "scenario",
) -> NetworkDimension:
    return NetworkDimension(
        name=name,
        labels=tuple(DimensionLabel(key=key, name=label) for key, label in labels),
        data={"weight": weights},
    )


def _build_constant(attribute: str, value: float) -> Parameter:
    return Parameter(attribute=attribute, value_kind=ValueKind.CONSTANT, values=(value,))


def _build_network(*members: Parameter) -> NetworkModel:
    network = NetworkModel(name="n", framework_name=FRAMEWORK, timesteps=_TIMESTEPS)
    gas = ComponentModel(name="gas", component_type="Generator")
    for member in members:
        gas.set_parameter(member, check_capability=False)
    network.set_components([gas])
    return network


def _list_problems(refused: pytest.ExceptionInfo[InvalidDimensionsError]) -> list[tuple[str, str]]:
    return [(problem.location, problem.message) for problem in refused.value.problems]


class TestANetworkHoldsItsDimensions:
    def test_the_dimensions_and_the_members_come_back_from_a_dump(self) -> None:
        # Arrange
        _register(_SCENARIO)
        network = _build_network(
            _build_constant("marginal_cost[scenario=high]", 100.0),
            Parameter(attribute="marginal_cost[scenario=low]", values=(1.0, 2.0, 3.0)),
        )
        network.set_dimensions([_build_scenarios()])

        # Act
        loaded = NetworkModel.model_validate(network.model_dump(mode="json"))

        # Assert
        assert loaded.dimensions == (_build_scenarios(),)
        assert loaded == network

    def test_the_dump_holds_each_label_and_each_weight(self) -> None:
        _register(_SCENARIO)
        network = _build_network()
        network.set_dimensions([_build_scenarios()])

        assert network.model_dump(mode="json")["dimensions"] == [
            {
                "name": "scenario",
                "labels": [
                    {"key": "low", "name": "Low gas price"},
                    {"key": "high", "name": "High gas price"},
                ],
                "data": {"weight": [0.4, 0.6]},
            }
        ]

    def test_a_network_with_no_dimension_writes_no_key_for_them(self) -> None:
        _register(_SCENARIO)

        assert "dimensions" not in _build_network().model_dump(mode="json")

    def test_two_networks_that_differ_only_in_a_weight_are_not_equal(self) -> None:
        _register(_SCENARIO)
        one, other = _build_network(), _build_network()
        one.set_dimensions([_build_scenarios((0.4, 0.6))])
        other.set_dimensions([_build_scenarios((0.5, 0.5))])

        assert one != other

    def test_a_change_of_the_dimensions_drops_the_results(self) -> None:
        # Arrange
        _register(_SCENARIO)
        network = _build_network()
        network.status = NetworkStatus.SUCCEEDED

        # Act
        network.set_dimensions([_build_scenarios()])

        # Assert
        assert network.status is NetworkStatus.NOT_RUN

    def test_the_dimensions_already_held_keep_the_results(self) -> None:
        # Arrange
        _register(_SCENARIO)
        network = _build_network()
        network.set_dimensions([_build_scenarios()])
        network.status = NetworkStatus.SUCCEEDED

        # Act
        network.set_dimensions([_build_scenarios()])

        # Assert
        assert network.status is NetworkStatus.SUCCEEDED


class TestADimensionCannotChangeInPlace:
    def test_the_label_data_takes_no_write(self) -> None:
        dimension = _build_scenarios()

        with pytest.raises(TypeError):
            dimension.data["weight"] = (0.9, 0.9)
        with pytest.raises(TypeError):
            dimension.data.update(weight=(0.9, 0.9))
        with pytest.raises(TypeError):
            del dimension.data["weight"]

        assert dimension == _build_scenarios()

    def test_a_copy_given_new_data_holds_it_apart_from_the_mapping_it_was_given(self) -> None:
        # Arrange
        weights = {"weight": (0.5, 0.5)}

        # Act
        copied = _build_scenarios().model_copy(update={"data": weights})
        weights["weight"] = (0.9, 0.9)

        # Assert
        assert copied.data == {"weight": (0.5, 0.5)}
        with pytest.raises(TypeError):
            copied.data["weight"] = (0.9, 0.9)

    def test_equal_dimensions_have_one_hash(self) -> None:
        assert hash(_build_scenarios()) == hash(_build_scenarios())
        assert hash(_build_scenarios()) != hash(_build_scenarios((0.5, 0.5)))

    def test_a_copy_and_a_pickle_give_the_dimension_back(self) -> None:
        dimension = _build_scenarios()

        assert copy.deepcopy(dimension) == dimension
        assert pickle.loads(pickle.dumps(dimension)) == dimension  # noqa: S301
        assert pickle.loads(pickle.dumps(dimension)).data == {"weight": (0.4, 0.6)}  # noqa: S301


class TestTheDimensionRules:
    def test_a_dimension_the_framework_does_not_declare_is_refused(self) -> None:
        _register()
        network = _build_network()

        with pytest.raises(InvalidDimensionsError) as refused:
            network.set_dimensions([_build_scenarios()])

        assert _list_problems(refused) == [
            ("scenario", f"a {FRAMEWORK} network takes no dimension 'scenario'")
        ]

    def test_a_refused_set_changes_nothing(self) -> None:
        _register(_SCENARIO)
        network = _build_network()
        network.set_dimensions([_build_scenarios()])

        with pytest.raises(InvalidDimensionsError):
            network.set_dimensions([_build_scenarios((0.5, 0.6))])

        assert network.dimensions == (_build_scenarios(),)

    def test_weights_that_do_not_sum_to_1_are_refused(self) -> None:
        _register(_SCENARIO)

        with pytest.raises(InvalidDimensionsError) as refused:
            _build_network().set_dimensions([_build_scenarios((0.4, 0.5))])

        assert _list_problems(refused) == [
            ("scenario.data.weight", "the weights must sum to 1, and they sum to 0.9")
        ]

    @pytest.mark.parametrize("weights", [(0.4, 0.600001), (0.25, 0.75), (1.0, 0.0)])
    def test_weights_that_sum_to_1_within_the_tolerance_are_taken(
        self, weights: tuple[float, ...]
    ) -> None:
        _register(_SCENARIO)
        network = _build_network()

        network.set_dimensions([_build_scenarios(weights)])

        assert network.dimensions[0].data["weight"] == weights

    def test_weights_just_past_the_tolerance_are_refused(self) -> None:
        _register(_SCENARIO)

        with pytest.raises(InvalidDimensionsError):
            _build_network().set_dimensions([_build_scenarios((0.4, 0.60002))])

    def test_a_weight_below_0_is_refused(self) -> None:
        _register(_SCENARIO)

        with pytest.raises(InvalidDimensionsError) as refused:
            _build_network().set_dimensions([_build_scenarios((1.5, -0.5))])

        assert _list_problems(refused) == [
            ("scenario.data.weight[1]", "each weight must be 0 or more")
        ]

    def test_a_weight_that_is_not_finite_is_refused(self) -> None:
        _register(_SCENARIO)

        with pytest.raises(InvalidDimensionsError) as refused:
            _build_network().set_dimensions([_build_scenarios((float("inf"), 0.0))])

        assert _list_problems(refused) == [
            ("scenario.data.weight[0]", "each weight must be a finite number")
        ]

    def test_weights_whose_sum_overflows_are_refused(self) -> None:
        _register(_SCENARIO)

        with pytest.raises(InvalidDimensionsError) as refused:
            _build_network().set_dimensions([_build_scenarios((1e308, 1e308))])

        assert _list_problems(refused) == [
            ("scenario.data.weight", "the weights must sum to 1, and they sum to inf")
        ]

    def test_a_count_of_weights_that_is_not_the_count_of_labels_is_refused(self) -> None:
        _register(_SCENARIO)

        with pytest.raises(InvalidDimensionsError) as refused:
            _build_network().set_dimensions([_build_scenarios((1.0,))])

        assert _list_problems(refused) == [
            ("scenario.data.weight", "the dimension has 1 weight for 2 labels")
        ]

    def test_stochastic_scenarios_with_no_weights_are_refused(self) -> None:
        _register(_SCENARIO)
        without = NetworkDimension(name="scenario", labels=(DimensionLabel(key="a", name="A"),))

        with pytest.raises(InvalidDimensionsError) as refused:
            _build_network().set_dimensions([without])

        assert _list_problems(refused) == [
            ("scenario.data.weight", "stochastic scenarios need a weight for each label")
        ]

    def test_label_data_under_any_other_name_is_refused(self) -> None:
        _register(_SCENARIO)
        extra = _build_scenarios().model_copy(
            update={"data": {"weight": (0.4, 0.6), "colour": (1.0, 2.0)}}
        )

        with pytest.raises(InvalidDimensionsError) as refused:
            _build_network().set_dimensions([extra])

        assert _list_problems(refused) == [
            ("scenario.data.colour", "stochastic scenarios take no label data but weight")
        ]

    @pytest.mark.parametrize("key", ["High", "a b", "a=b", "é", "", "x" * 41])
    def test_a_key_outside_the_key_rule_is_refused(self, key: str) -> None:
        _register(_SCENARIO)
        dimension = _build_scenarios(labels=(("low", "Low"), (key, "High")))

        with pytest.raises(InvalidDimensionsError) as refused:
            _build_network().set_dimensions([dimension])

        assert _list_problems(refused) == [
            (
                "scenario.labels[1].key",
                f"the key {key!r} must hold 1 to 40 of a-z, 0-9, '-' and '_'",
            )
        ]

    def test_a_key_of_40_characters_is_taken(self) -> None:
        _register(_SCENARIO)
        network = _build_network()

        network.set_dimensions([_build_scenarios(labels=(("low", "Low"), ("x" * 40, "High")))])

        assert network.dimensions[0].labels[1].key == "x" * 40

    def test_a_key_held_twice_is_refused(self) -> None:
        _register(_SCENARIO)
        dimension = _build_scenarios(labels=(("low", "Low"), ("low", "High")))

        with pytest.raises(InvalidDimensionsError) as refused:
            _build_network().set_dimensions([dimension])

        assert _list_problems(refused) == [
            ("scenario.labels[1].key", "another label of the dimension has the key 'low'")
        ]

    def test_a_display_name_held_twice_is_refused(self) -> None:
        _register(_SCENARIO)
        dimension = _build_scenarios(labels=(("low", "Gas"), ("high", "Gas")))

        with pytest.raises(InvalidDimensionsError) as refused:
            _build_network().set_dimensions([dimension])

        assert _list_problems(refused) == [
            ("scenario.labels[1].name", "another label of the dimension has the name 'Gas'")
        ]

    def test_a_dimension_held_twice_is_refused(self) -> None:
        _register(_SCENARIO)

        with pytest.raises(InvalidDimensionsError) as refused:
            _build_network().set_dimensions([_build_scenarios(), _build_scenarios()])

        assert _list_problems(refused) == [
            ("scenario", "the network holds the dimension 'scenario' twice")
        ]

    def test_every_problem_is_named_in_one_refusal(self) -> None:
        _register(_SCENARIO)
        dimension = _build_scenarios((0.4, 0.5), labels=(("low", "Gas"), ("high", "Gas")))

        with pytest.raises(InvalidDimensionsError) as refused:
            _build_network().set_dimensions([dimension])

        assert [location for location, _ in _list_problems(refused)] == [
            "scenario.labels[1].name",
            "scenario.data.weight",
        ]

    def test_a_stored_network_that_breaks_a_rule_still_loads_and_is_refused_at_the_check(
        self,
    ) -> None:
        # Arrange
        _register(_SCENARIO)
        document = _build_network().model_dump(mode="json")
        document["dimensions"] = [_build_scenarios((0.4, 0.5)).model_dump(mode="json")]

        # Act
        loaded = NetworkModel.model_validate(document)

        # Assert
        assert loaded.dimensions[0].data["weight"] == (0.4, 0.5)
        with pytest.raises(InvalidDimensionsError):
            loaded.validate_dimensions()

    def test_a_network_whose_framework_is_not_registered_is_checked_against_no_rule(self) -> None:
        network = _build_network()

        network.set_dimensions([_build_scenarios((0.4, 0.5))])
        network.validate_dimensions()

        assert network.dimensions[0].data["weight"] == (0.4, 0.5)


class TestTheMemberRules:
    def test_a_member_of_a_label_the_network_holds_is_valid(self) -> None:
        _register(_SCENARIO)
        network = _build_network(_build_constant("marginal_cost[scenario=high]", 100.0))
        network.set_dimensions([_build_scenarios()])

        network.validate_values()

    def test_a_member_that_names_an_unknown_label_is_refused(self) -> None:
        _register(_SCENARIO)
        network = _build_network(_build_constant("marginal_cost[scenario=medium]", 80.0))
        network.set_dimensions([_build_scenarios()])

        with pytest.raises(InvalidNetworkValuesError) as refused:
            network.validate_values()

        assert [tuple(problem) for problem in refused.value.problems] == [
            (
                "Generator",
                "gas",
                "marginal_cost[scenario=medium]",
                "names the label 'medium', which the dimension 'scenario' does not hold",
            )
        ]

    def test_a_series_member_that_names_an_unknown_label_is_refused(self) -> None:
        _register(_SCENARIO)
        network = _build_network(
            Parameter(attribute="marginal_cost[scenario=medium]", values=(1.0, 2.0, 3.0))
        )
        network.set_dimensions([_build_scenarios()])

        with pytest.raises(InvalidNetworkValuesError) as refused:
            network.validate_values()

        assert [problem.attribute for problem in refused.value.problems] == [
            "marginal_cost[scenario=medium]"
        ]

    def test_a_member_on_a_network_that_holds_no_such_dimension_is_refused(self) -> None:
        _register(_SCENARIO)
        network = _build_network(_build_constant("marginal_cost[scenario=high]", 100.0))

        with pytest.raises(InvalidNetworkValuesError) as refused:
            network.validate_values()

        assert [problem.message for problem in refused.value.problems] == [
            "names the dimension 'scenario', which the network does not hold"
        ]

    def test_a_stored_network_whose_member_breaks_a_rule_still_loads(self) -> None:
        # Arrange
        _register(_SCENARIO)
        network = _build_network(_build_constant("marginal_cost[scenario=medium]", 80.0))
        network.set_dimensions([_build_scenarios()])

        # Act
        loaded = NetworkModel.model_validate(network.model_dump(mode="json"))

        # Assert
        assert loaded == network

    def test_a_name_whose_dimension_the_framework_does_not_declare_is_no_member(self) -> None:
        _register(_SCENARIO)
        network = _build_network(_build_constant("marginal_cost[region=north]", 80.0))

        network.validate_values()

    def test_a_network_whose_framework_is_not_registered_is_checked_against_no_rule(self) -> None:
        network = _build_network(_build_constant("marginal_cost[scenario=medium]", 80.0))

        network.validate_values()


class TestWhatAMemberNameReadsAs:
    def test_a_member_takes_the_parameter_type_of_its_attribute(self) -> None:
        _register(_SCENARIO)

        found = _GENERATOR.find_parameter_type("marginal_cost[scenario=high]")

        assert found is _GENERATOR.find_parameter_type("marginal_cost")

    def test_a_member_of_an_output_is_an_output(self) -> None:
        _register(_SCENARIO)

        assert _GENERATOR.is_output_attribute("p[scenario=high]")
        assert not is_writable_outside_a_solve("Generator", "p[scenario=high]", FRAMEWORK)

    def test_a_member_of_an_input_is_writable_outside_a_solve(self) -> None:
        _register(_SCENARIO)

        assert is_writable_outside_a_solve("Generator", "marginal_cost[scenario=high]", FRAMEWORK)

    def test_a_member_of_an_attribute_the_type_does_not_declare_has_no_parameter_type(self) -> None:
        _register(_SCENARIO)

        assert _GENERATOR.find_parameter_type("nonesuch[scenario=high]") is None

    def test_a_name_in_brackets_is_no_member_while_the_framework_declares_no_dimension(
        self,
    ) -> None:
        _register()

        assert _GENERATOR.find_parameter_type("marginal_cost[scenario=high]") is None

    def test_a_port_family_name_still_reads_as_its_family(self) -> None:
        _register(_SCENARIO)

        assert _GENERATOR.find_parameter_type("flow[carriers=power]") is not None
        assert _GENERATOR.is_output_attribute("flow[carriers=power]")

    def test_a_name_on_a_port_familys_base_that_the_family_does_not_match_stays_undeclared(
        self,
    ) -> None:
        _register(_SCENARIO)

        assert _GENERATOR.find_parameter_type("flow[carriers=Power]") is None
        assert is_writable_outside_a_solve("Generator", "flow[carriers=Power]", FRAMEWORK)

    def test_a_name_that_mixes_a_dimension_with_a_port_key_is_no_member(self) -> None:
        _register(_SCENARIO)

        assert _GENERATOR.find_parameter_type("flow[carriers=Power,scenario=high]") is None

    def test_a_member_asked_about_before_its_framework_registers_is_an_output_after(
        self,
    ) -> None:
        # Arrange
        # A new tuple, so the copy answers from no name an earlier test asked about.
        generator = _GENERATOR.model_copy(
            update={"parameter_types": (*_GENERATOR.parameter_types,)}
        )
        assert not generator.is_output_attribute("p[scenario=high]")

        # Act
        _register(_SCENARIO)

        # Assert
        assert generator.is_output_attribute("p[scenario=high]")

    def test_a_type_whose_framework_is_not_registered_reads_no_member(self) -> None:
        assert _GENERATOR.find_parameter_type("marginal_cost[scenario=high]") is None


class TestALabelKeyBuiltFromItsName:
    @pytest.mark.parametrize(
        ("name", "key"),
        [
            ("low", "low"),
            ("High gas price", "high-gas-price"),
            ("Low (base) / 2030", "low-base-2030"),
            ("under_score-d", "under_score-d"),
            ("  Wet year  ", "wet-year"),
            ("Año húmedo", "a-o-h-medo"),
        ],
    )
    def test_the_key_is_the_name_in_lower_case_with_a_dash_for_each_other_run(
        self, name: str, key: str
    ) -> None:
        assert build_label_keys([name], ())[0] == key

    def test_a_key_another_label_holds_takes_the_next_free_number(self) -> None:
        assert build_label_keys(["High"], ("high",))[0] == "high-2"
        assert build_label_keys(["High"], ("high", "high-2"))[0] == "high-3"

    @pytest.mark.parametrize("name", ["", "   ", "???", "É"])
    def test_a_name_that_leaves_no_key_takes_a_number_alone(self, name: str) -> None:
        assert build_label_keys([name], ())[0] == "1"
        assert build_label_keys([name], ("1",))[0] == "2"

    def test_a_long_name_is_cut_to_40_characters(self) -> None:
        assert build_label_keys(["a" * 60], ())[0] == "a" * 40

    def test_a_long_name_is_cut_before_its_number_so_the_key_stays_inside_40(self) -> None:
        # Act
        key = build_label_keys(["a" * 60], ("a" * 40,))[0]

        # Assert
        assert key == "a" * 38 + "-2"

    def test_a_cut_that_ends_on_a_dash_drops_the_dash(self) -> None:
        assert build_label_keys(["a" * 39 + " b"], ())[0] == "a" * 39

    def test_every_built_key_passes_the_key_rule(self) -> None:
        # Arrange
        _register(_SCENARIO)
        names = ["Low", "low", "LOW", "", "?", "x" * 80, "x" * 80]
        keys: list[str] = []
        for name in names:
            keys.extend(build_label_keys([name], keys))
        network = _build_network()
        count = len(keys)

        # Act
        network.set_dimensions(
            [
                NetworkDimension(
                    name="scenario",
                    labels=tuple(
                        DimensionLabel(key=key, name=f"label {index}")
                        for index, key in enumerate(keys)
                    ),
                    data={"weight": (1.0, *([0.0] * (count - 1)))},
                )
            ]
        )

        # Assert
        assert len(set(keys)) == count


class _CountedKeys(set[str]):
    def __init__(self) -> None:
        super().__init__()
        self.lookups = 0

    def __contains__(self, key: object) -> bool:
        self.lookups += 1
        return super().__contains__(key)


class TestKeysBuiltForManyLabels:
    def test_labels_of_one_name_take_the_base_then_each_next_number(self) -> None:
        # Act
        keys = build_label_keys(["x"] * 2000, set())

        # Assert
        assert keys == ["x", *(f"x-{number}" for number in range(2, 2001))]

    def test_a_key_already_taken_is_passed_over(self) -> None:
        # Act
        keys = build_label_keys(["High", "high", "HIGH", ""], {"high", "high-3", "1"})

        # Assert
        assert keys == ["high-2", "high-4", "high-5", "2"]

    def test_only_the_first_label_of_a_name_passes_over_the_keys_taken(self) -> None:
        # Arrange
        taken = _CountedKeys()
        taken.update(["x", *(f"x-{number}" for number in range(2, 1001))])

        # Act
        keys = build_label_keys(["x"] * 1000, taken)

        # Assert
        assert keys == [f"x-{number}" for number in range(1001, 2001)]
        assert taken.lookups <= 3 * 2000

    def test_names_that_share_a_cut_key_do_not_each_count_up_from_the_first(self) -> None:
        # Arrange
        tails = "abcdefghijklmnopqrstuvwxyz0123456789"
        names = ["a" * 38 + first + second for first in tails for second in tails][:1000]
        taken = _CountedKeys()
        taken.update(names)
        for number in range(2, 1000):
            suffix = f"-{number}"
            taken.add("a" * (40 - len(suffix)) + suffix)

        # Act
        keys = build_label_keys(names, taken)

        # Assert
        assert len({*keys, *taken}) == len(keys) + len(taken)
        assert all(len(key) <= 40 for key in keys)
        assert taken.lookups <= 20 * len(names)
