"""PyPSA's answers about one reference, given as a ``Quantity`` or a ``Selection`` with no
expression text, as the shared check gives them."""

from __future__ import annotations

from tz_ps_models import NetworkModel, ProblemSeverity
from tz_ps_models.expressions import Filter, FilterOperator, Quantity, Selection
from tz_ps_pypsa import PyPSAFramework
from tz_ps_pypsa.models import component_types
from tz_ps_pypsa.network_lookup import NetworkLookup


def _build_quantity(
    component_type: str = "Generator", attribute: str = "p_nom", *filters: Filter
) -> Quantity:
    return Quantity(
        component_type,
        filters,
        attribute,
        position=0,
        component_type_position=0,
        attribute_position=len(component_type) + 1,
        end=len(component_type) + 1 + len(attribute),
    )


def _build_network() -> NetworkModel:
    model = NetworkModel(name="one-bus", framework_name="pypsa")
    framework = PyPSAFramework()
    model.add_or_replace(framework.build_component({"component_type": "Bus", "name": "bus"}))
    model.add_or_replace(
        framework.build_component(
            {"component_type": "Generator", "name": "gas", "bus": "bus", "carrier": "gas"}
        )
    )
    return model


def test_an_unknown_attribute_is_refused_without_a_network() -> None:
    # Arrange
    lookup = NetworkLookup(None)

    # Act
    problems = lookup.list_reference_problems(_build_quantity(attribute="p_nmo"))

    # Assert
    assert [(problem.message, problem.severity) for problem in problems] == [
        (
            "`Generator.p_nmo` is not a quantity a constraint can use. Generator's "
            "quantities are `Generator.p_nom`, `Generator.p`, `Generator.q_set`, "
            "`Generator.marginal_cost`, `Generator.marginal_cost_quadratic`, "
            "`Generator.p_min_pu`, `Generator.p_max_pu`, `Generator.p_set`, "
            "`Generator.efficiency`, `Generator.ramp_limit_up`, "
            "`Generator.ramp_limit_down`, `Generator.start_up_cost`, "
            "`Generator.shut_down_cost` and `Generator.stand_by_cost`.",
            ProblemSeverity.ERROR,
        )
    ]


def test_an_unknown_filter_key_is_refused_without_a_network() -> None:
    # Arrange
    wanted = Filter("carier", ("gas",), 14, end=25)

    # Act
    problems = NetworkLookup(None).list_reference_problems(
        _build_quantity("Generator", "p", wanted)
    )

    # Assert
    assert [problem.message for problem in problems] == [
        "Generator cannot be filtered by `carier`. Use `name`, `carrier` or `bus`, "
        "or one of its inputs."
    ]


def test_an_unknown_component_type_is_refused_in_a_selection() -> None:
    # Arrange
    selection = Selection("Genorator", (), 4, end=13)

    # Act
    problems = NetworkLookup(None).list_reference_problems(selection)

    # Assert
    assert [problem.message for problem in problems] == ["PyPSA has no component type `Genorator`."]


def test_a_lookup_with_no_network_knows_it_has_none() -> None:
    # Arrange
    lookup = NetworkLookup(None)

    # Act / Assert
    assert not lookup.has_network()
    assert lookup.list_matches(_build_quantity()) == []


def test_a_framework_answers_a_lookup_for_no_network() -> None:
    # Act
    lookup = PyPSAFramework().find_value_lookup(None)

    # Assert
    assert not lookup.has_network()
    assert lookup.find_attribute("Generator", "p_nom") is not None


def test_a_selection_that_matches_nothing_warns() -> None:
    # Arrange
    lookup = NetworkLookup(_build_network())
    wanted = Filter("carrier", ("wind",), 10, end=24)

    # Act
    problems = lookup.list_matched_reference_problems(_build_quantity("Generator", "p_nom", wanted))

    # Assert
    assert [(problem.message, problem.severity) for problem in problems] == [
        ("No Generator matches all of these filters.", ProblemSeverity.WARNING)
    ]


def test_a_lookup_without_series_reports_no_unset_input() -> None:
    # Arrange
    quantity = _build_quantity("Generator", "ramp_limit_up")
    model = _build_network()

    # Act
    held = NetworkLookup(model).list_matched_reference_problems(quantity)
    without_series = NetworkLookup.build_without_series(model).list_matched_reference_problems(
        quantity
    )

    # Assert
    assert [problem.severity for problem in held] == [ProblemSeverity.ERROR]
    assert without_series == []


def test_a_match_count_splits_the_variables_from_the_constants() -> None:
    # Arrange
    model = _build_network()
    model.add_or_replace(
        PyPSAFramework().build_component(
            {
                "component_type": "Generator",
                "name": "wind",
                "bus": "bus",
                "carrier": "wind",
                "p_nom_extendable": True,
            }
        )
    )

    # Act
    count = NetworkLookup(model).calculate_match_count(_build_quantity("Generator", "p_nom"))

    # Assert
    assert (count.variables, count.constants) == (1, 1)


def test_a_filter_compares_a_number_s_text_default_as_the_number() -> None:
    # Arrange
    lookup = NetworkLookup(_build_network())
    wanted = Filter("p_nom_max", ("100",), 10, FilterOperator.GREATER, end=24)

    # Act
    matches = lookup.list_matches(_build_quantity("Generator", "p_nom_max", wanted))

    # Assert
    assert matches == ["gas"]


def test_only_a_capacity_names_a_solved_value_and_only_a_bus_price_is_money() -> None:
    # Arrange
    lookup = NetworkLookup(None)

    # Act
    facts = {
        (declared.name, parameter.name): lookup.find_attribute(declared.name, parameter.name)
        for declared in component_types
        for parameter in declared.parameter_types
    }

    # Assert
    assert {key: held.solved_name for key, held in facts.items() if held and held.solved_name} == {
        ("Generator", "p_nom"): "p_nom_opt",
        ("Line", "s_nom"): "s_nom_opt",
        ("Link", "p_nom"): "p_nom_opt",
        ("Process", "p_nom"): "p_nom_opt",
        ("StorageUnit", "p_nom"): "p_nom_opt",
        ("Store", "e_nom"): "e_nom_opt",
        ("Transformer", "s_nom"): "s_nom_opt",
    }
    assert [key for key, held in facts.items() if held and held.is_money] == [
        ("Bus", "marginal_price")
    ]
