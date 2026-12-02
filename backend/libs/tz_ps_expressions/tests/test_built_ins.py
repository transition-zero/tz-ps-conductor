from __future__ import annotations

import pytest
from tz_ps_calliope import CalliopeFramework
from tz_ps_expressions import (
    ConstraintCheckError,
    build_derived_shape,
    list_built_ins,
    parse_derived_value,
)
from tz_ps_models import Framework
from tz_ps_pypsa import PyPSAFramework


def _describe(framework: Framework) -> list[tuple[str, str, bool]]:
    return [
        (built_in.name, built_in.unit, built_in.is_over_time)
        for built_in in list_built_ins(framework)
    ]


def test_each_built_in_pypsa_has_checks_against_its_declarations() -> None:
    # Act
    described = _describe(PyPSAFramework())

    # Assert
    assert described == [
        ("capacity_factor", "p.u.", False),
        ("curtailment", "MWh", True),
        ("market_value", "currency/MWh", False),
    ]


def test_calliope_has_the_generic_capacity_factor_in_per_unit_and_no_market_value() -> None:
    # Act
    described = _describe(CalliopeFramework())

    # Assert
    assert described == [("capacity_factor", "p.u.", False)]


def test_pypsa_s_curtailment_is_declared_for_each_type_that_holds_what_it_reads() -> None:
    # Arrange
    framework = PyPSAFramework()

    # Act
    curtailment = framework.find_built_in("curtailment")

    # Assert
    assert curtailment is not None
    assert curtailment.component_types == frozenset({"Generator", "Link"})


@pytest.mark.parametrize("framework", [PyPSAFramework(), CalliopeFramework()])
def test_each_formula_a_framework_declares_parses_and_passes_the_check(
    framework: Framework,
) -> None:
    # Arrange
    lookup = framework.find_value_lookup(None)
    assert lookup is not None

    # Act
    refused = []
    for built_in in framework.built_ins:
        for component_type in sorted(built_in.component_types):
            try:
                build_derived_shape(
                    parse_derived_value(f"{built_in.name}({component_type})"), lookup, framework
                )
            except ConstraintCheckError as raised:
                refused.append((built_in.name, component_type, raised.message))

    # Assert
    assert refused == []
