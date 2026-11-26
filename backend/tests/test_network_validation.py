from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field

import pytest
import tz_ps_calliope
import tz_ps_pypsa
from tz_ps_models import ComponentKey, ComponentModel, Framework, InvalidNetworkValuesError
from tz_ps_models.parameter import Parameter, ReferenceStrength, ValueKind

from tz_ps_conductor.network import Network

RegisterStub = Callable[[str], Framework]
Unregister = Callable[[str], None]

_STUB = "stub-fw"


@dataclass
class _Document:
    """A stored document, built as a network would never let it be: a series of the wrong
    length, a series where the framework holds a constant, a curve where it takes none."""

    framework: str
    timesteps: Sequence[str]
    components: list[tuple[str, str, dict[str, object]]] = field(default_factory=list)
    series: list[tuple[str, str, str, tuple[float, ...]]] = field(default_factory=list)
    curves: list[tuple[str, str, str, tuple[float, ...], tuple[float, ...]]] = field(
        default_factory=list
    )

    def add(self, component_type: str, name: str, **attributes: object) -> _Document:
        self.components.append((component_type, name, attributes))
        return self

    def set_series(
        self, component_type: str, name: str, attribute: str, values: Sequence[float]
    ) -> _Document:
        self.series.append((component_type, name, attribute, tuple(values)))
        return self

    def set_curve(
        self, component_type: str, name: str, attribute: str, points: Sequence[tuple[float, float]]
    ) -> _Document:
        x_values = tuple(x for x, _ in points)
        values = tuple(y for _, y in points)
        self.curves.append((component_type, name, attribute, x_values, values))
        return self


@pytest.fixture
def parse_document(
    register_stub_framework: RegisterStub, unregister_framework: Unregister
) -> Callable[[_Document], Network]:
    def _parse(document: _Document) -> Network:
        registered = Framework.is_registered(document.framework)
        framework: str | Framework = (
            document.framework if registered else register_stub_framework(document.framework)
        )
        builder = Network(name="doc", framework=framework)
        builder.set_timesteps(list(document.timesteps))
        for component_type, name, attributes in document.components:
            builder.add_component(component_type, name, **attributes)
        for component_type, name, attribute, values in document.series:
            _find(builder, component_type, name).set_parameter(
                Parameter(attribute=attribute, values=values), check_capability=False
            )
        for component_type, name, attribute, x_values, values in document.curves:
            _find(builder, component_type, name).set_parameter(
                Parameter(
                    attribute=attribute,
                    value_kind=ValueKind.CURVE,
                    x_values=x_values,
                    values=values,
                ),
                check_capability=False,
            )
        dumped = builder.model_dump()
        if not registered:
            unregister_framework(document.framework)
        return Network.parse_model(dumped)

    return _parse


def _find(network: Network, component_type: str, name: str) -> ComponentModel:
    found = network.model.find_component(ComponentKey(component_type=component_type, name=name))
    assert found is not None
    return found


def _build_network(timesteps: int = 0) -> Network:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.set_timesteps([f"t{index}" for index in range(timesteps)])
    return network


def _pypsa_document(timesteps: int) -> _Document:
    return _Document(tz_ps_pypsa.FRAMEWORK_NAME, [f"t{index}" for index in range(timesteps)])


def _get_problems(network: Network) -> list[tuple[str, str]]:
    with pytest.raises(InvalidNetworkValuesError) as raised:
        network.validate()
    assert type(raised.value) is InvalidNetworkValuesError
    return [(problem.location, problem.message) for problem in raised.value.problems]


def _assert_one_problem(network: Network, location: str, *fragments: str) -> str:
    ((found_location, message),) = _get_problems(network)
    assert found_location == location
    for fragment in fragments:
        assert fragment in message, (fragment, message)
    return message


def test_a_consistent_network_passes_the_check() -> None:
    # Arrange
    network = _build_network(3)
    network.add_component("Bus", "seville")
    network.add_component("Load", "demand", bus="seville")
    network.add_component("Generator", "grid", bus="seville", p_nom=100.0)

    # Act / Assert
    network.validate()


def test_a_reference_to_a_component_that_does_not_exist_is_reported() -> None:
    # Arrange
    network = _build_network()
    network.add_component("Generator", "wind", bus="ghost")

    # Act / Assert
    _assert_one_problem(network, "Generator.wind.bus", "'ghost'")


def test_a_calliope_tech_node_naming_a_tech_the_network_does_not_hold_is_reported() -> None:
    # Arrange
    network = Network(name="n", framework=tz_ps_calliope.FRAMEWORK_NAME)
    network.add_component("Node", "region1")
    network.add_component("TechNode", "ccgt@region1", tech="ccgt", node="region1")

    # Act / Assert
    _assert_one_problem(network, "TechNode.ccgt@region1.tech", "'ccgt'")


def test_a_series_of_the_wrong_length_is_reported(
    parse_document: Callable[[_Document], Network],
) -> None:
    # Arrange
    document = _pypsa_document(3).add("Bus", "a").add("Generator", "solar", bus="a")
    network = parse_document(document.set_series("Generator", "solar", "p_max_pu", [0.1, 0.4]))

    # Act / Assert
    _assert_one_problem(network, "Generator.solar.p_max_pu", "2 values", "3 timesteps")


def test_a_value_kind_the_framework_contradicts_is_reported_alone(
    parse_document: Callable[[_Document], Network],
) -> None:
    # Arrange
    document = _pypsa_document(3).add("Bus", "a").add("Generator", "g", bus="a")
    network = parse_document(document.set_series("Generator", "g", "p_nom", [1.0, 2.0]))

    # Act
    message = _assert_one_problem(network, "Generator.g.p_nom", "it is a constant")

    # Assert
    assert "2 values" not in message
    assert "3 timesteps" not in message


def test_the_curve_rules_are_part_of_the_check() -> None:
    # Arrange
    network = _build_network()
    network.add_component("Bus", "a")
    network.add_component("Generator", "coal", bus="a", p_nom=100.0)
    network.get_component_handle("Generator", "coal").set_curve(
        marginal_cost={"0": 0.0, "0.5": 50.0}
    )

    # Act / Assert
    _assert_one_problem(network, "Generator.coal.marginal_cost")


def test_every_problem_on_one_curve_is_listed_in_order() -> None:
    # Arrange
    network = _build_network()
    network.add_component("Bus", "a")
    network.add_component("Generator", "coal", bus="a", p_nom=100.0, p_nom_extendable=True)
    network.get_component_handle("Generator", "coal").set_curve(
        marginal_cost={"0.5": 50.0, "0.8": 80.0}
    )

    # Act
    problems = _get_problems(network)

    # Assert
    assert [location for location, _ in problems] == ["Generator.coal.marginal_cost"] * 3
    for (_, message), fragment in zip(
        problems, ["start at 0", "reach 1", "must be fixed"], strict=True
    ):
        assert fragment in message, (fragment, message)


def test_a_conversion_curve_that_crosses_zero_is_reported() -> None:
    # Arrange
    network = _build_network()
    network.add_component("Bus", "a")
    network.add_component("Bus", "b")
    network.add_component("Link", "ccgt", bus0="a", bus1="b", p_nom=100.0)
    network.get_component_handle("Link", "ccgt").set_curve(efficiency={"0": -0.2, "1": 0.6})

    # Act / Assert
    _assert_one_problem(network, "Link.ccgt.efficiency", "one sign")


def test_a_curve_scaled_by_a_capacity_of_zero_is_reported() -> None:
    # Arrange
    network = _build_network()
    network.add_component("Bus", "a")
    network.add_component("Generator", "coal", bus="a", p_nom=0.0)
    network.get_component_handle("Generator", "coal").set_curve(marginal_cost={"0": 0.0, "1": 50.0})

    # Act / Assert
    _assert_one_problem(network, "Generator.coal.marginal_cost", "must be a positive finite number")


def test_a_curve_on_an_attribute_that_takes_no_curve_is_reported_alone(
    parse_document: Callable[[_Document], Network],
) -> None:
    # Arrange
    document = _pypsa_document(0).add("Bus", "a").add("Generator", "coal", bus="a", p_nom=100.0)
    network = parse_document(
        document.set_curve("Generator", "coal", "p_max_pu", [(0.5, 0.0), (0.8, 1.0)])
    )

    # Act
    message = _assert_one_problem(network, "Generator.coal.p_max_pu", "not curve-capable")

    # Assert
    assert "start at 0" not in message


def test_every_problem_is_named_in_one_error_in_order(
    parse_document: Callable[[_Document], Network],
) -> None:
    # Arrange
    document = (
        _pypsa_document(3)
        .add("Bus", "a")
        .add("Generator", "wind", bus="ghost")
        .add("Generator", "solar", bus="a")
        .set_series("Generator", "solar", "p_max_pu", [0.1, 0.4])
    )
    network = parse_document(document)

    # Act
    problems = _get_problems(network)

    # Assert
    assert [location for location, _ in problems] == [
        "Generator.solar.p_max_pu",
        "Generator.wind.bus",
    ]
    assert "2 values" in problems[0][1]
    assert "3 timesteps" in problems[0][1]
    assert "ghost" in problems[1][1]


def test_every_kind_of_problem_is_listed_in_one_error(
    parse_document: Callable[[_Document], Network],
) -> None:
    # Arrange
    document = (
        _pypsa_document(3)
        .add("Bus", "a")
        .add("Generator", "wind", bus="ghost")
        .add("Generator", "solar", bus="a")
        .set_series("Generator", "solar", "p_max_pu", [0.1, 0.4])
        .add("Generator", "g", bus="a")
        .set_series("Generator", "g", "p_nom", [1.0, 2.0, 3.0])
        .add("Generator", "coal", bus="a", p_nom=100.0)
        .set_curve("Generator", "coal", "marginal_cost", [(0.0, 0.0), (0.5, 50.0)])
    )
    network = parse_document(document)

    # Act
    problems = _get_problems(network)

    # Assert
    assert [location for location, _ in problems] == [
        "Generator.coal.marginal_cost",
        "Generator.g.p_nom",
        "Generator.solar.p_max_pu",
        "Generator.wind.bus",
    ]


def test_problems_are_listed_by_type_name_and_attribute_whatever_the_order_of_addition(
    parse_document: Callable[[_Document], Network],
) -> None:
    # Arrange
    document = (
        _pypsa_document(3)
        .add("Bus", "a")
        .add("Link", "l", bus0="a", bus1="ghost")
        .add("Generator", "zeta", bus="ghost")
        .set_series("Generator", "zeta", "p_max_pu", [0.1, 0.4])
        .add("Generator", "alpha", bus="ghost")
    )
    network = parse_document(document)

    # Act
    problems = _get_problems(network)

    # Assert
    assert [location for location, _ in problems] == [
        "Generator.alpha.bus",
        "Generator.zeta.bus",
        "Generator.zeta.p_max_pu",
        "Link.l.bus1",
    ]


def test_a_loaded_network_on_an_unregistered_framework_is_checked_for_series_lengths(
    parse_document: Callable[[_Document], Network],
) -> None:
    # Arrange
    document = _Document(_STUB, ["t0", "t1", "t2"]).add("Generator", "g")
    network = parse_document(document.set_series("Generator", "g", "p_max_pu", [0.1, 0.4]))

    # Act / Assert
    assert not Framework.is_registered(_STUB)
    _assert_one_problem(network, "Generator.g.p_max_pu", "2 values", "3 timesteps")


def test_a_loaded_network_on_an_unregistered_framework_is_checked_for_where_a_curve_starts(
    parse_document: Callable[[_Document], Network],
) -> None:
    # Arrange
    document = _Document(_STUB, ["t0", "t1"]).add("Generator", "g")
    network = parse_document(
        document.set_curve("Generator", "g", "capital_cost", [(100.0, 0.0), (500.0, 4.0)])
    )

    # Act / Assert
    _assert_one_problem(network, "Generator.g.capital_cost", "start at 0")


def test_a_loaded_network_on_an_unregistered_framework_skips_the_checks_that_need_one(
    parse_document: Callable[[_Document], Network],
) -> None:
    # Arrange
    document = _Document(_STUB, ["t0", "t1"]).add("Generator", "g", bus="ghost")
    network = parse_document(document.set_series("Generator", "g", "p_nom", [1.0, 2.0]))

    # Act / Assert
    network.validate()


def test_a_carrier_that_names_no_carrier_component_is_an_advisory_reference() -> None:
    # Arrange
    network = _build_network(3)
    network.add_component("Bus", "seville")
    network.add_component("Generator", "grid", bus="seville", carrier="grid", p_nom=100.0)

    # Act
    network.validate()

    # Assert
    (reference,) = network.list_unresolved_references()
    assert reference.location == "Generator.grid.carrier"
    assert reference.strength is ReferenceStrength.ADVISORY


def test_an_advisory_reference_that_names_nothing_does_not_make_the_network_invalid() -> None:
    # Arrange
    network = _build_network()
    network.add_component("Bus", "a")
    network.add_component("GlobalConstraint", "co2", sense="<=", constant=0.0, bus="nowhere")

    # Act
    network.validate()

    # Assert
    (reference,) = network.list_unresolved_references()
    assert reference.location == "GlobalConstraint.co2.bus"
    assert reference.strength is ReferenceStrength.ADVISORY


def test_an_optional_reference_that_is_absent_is_not_checked() -> None:
    # Arrange
    network = _build_network()
    network.add_component("Bus", "a")
    network.add_component("GlobalConstraint", "co2", sense="<=", constant=0.0)

    # Act
    network.validate()

    # Assert
    assert network.list_unresolved_references() == []


def test_an_empty_required_reference_is_not_checked() -> None:
    # Arrange
    network = _build_network()
    network.add_component("Generator", "wind", bus="")

    # Act / Assert
    network.validate()


def test_a_reference_that_names_a_component_of_another_type_is_reported() -> None:
    # Arrange
    network = _build_network()
    network.add_component("Bus", "a")
    network.add_component("Generator", "wind", bus="a")
    network.add_component("Generator", "solar", bus="wind")

    # Act / Assert
    _assert_one_problem(network, "Generator.solar.bus", "'wind'")


def test_an_expanded_bus_port_that_names_no_bus_is_reported() -> None:
    # Arrange
    network = _build_network()
    network.add_component("Bus", "a")
    network.add_component("Bus", "b")
    network.add_component("Link", "l3", bus0="a", bus1="b", bus2="c")

    # Act / Assert
    _assert_one_problem(network, "Link.l3.bus2", "'c'")


def test_a_line_type_that_names_a_standard_type_the_framework_ships_passes_the_check() -> None:
    # Arrange
    network = _build_network()
    network.add_component("Bus", "x")
    network.add_component("Bus", "y")
    network.add_component("Line", "l", bus0="x", bus1="y", type="Al/St 240/40 2-bundle 220.0")

    # Act / Assert
    assert network.list_components("LineType") == []
    network.validate()


def test_a_line_type_that_names_neither_a_standard_type_nor_a_line_type_is_reported() -> None:
    # Arrange
    network = _build_network()
    network.add_component("Bus", "x")
    network.add_component("Bus", "y")
    network.add_component("Line", "l", bus0="x", bus1="y", type="no such type")

    # Act / Assert
    _assert_one_problem(network, "Line.l.type", "no such type")
