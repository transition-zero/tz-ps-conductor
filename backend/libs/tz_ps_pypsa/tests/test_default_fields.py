from __future__ import annotations

import pytest
from tz_ps_pypsa import PyPSAFramework
from tz_ps_pypsa.registry import (
    DEFAULT_INPUTS,
    DEFAULT_OUTPUTS,
    load_registry_document,
    parse_attributes,
)


def _declared(is_input: bool) -> dict[str, set[str]]:
    components = load_registry_document()["components"]
    return {
        stem: {
            attribute.name
            for attribute in parse_attributes(stem, component)
            if attribute.is_input is is_input
        }
        for stem, component in components.items()
    }


@pytest.mark.parametrize(
    ("ranked", "is_input"), [(DEFAULT_INPUTS, True), (DEFAULT_OUTPUTS, False)], ids=["in", "out"]
)
def test_every_ranked_field_is_one_the_registry_declares_for_its_type(
    ranked: dict[str, tuple[str, ...]], is_input: bool
) -> None:
    # Arrange
    declared = _declared(is_input)

    # Act
    unknown = [
        (stem, name)
        for stem, names in ranked.items()
        for name in names
        if name not in declared.get(stem, set())
    ]

    # Assert
    assert unknown == []


@pytest.mark.parametrize("ranked", [DEFAULT_INPUTS, DEFAULT_OUTPUTS], ids=["in", "out"])
def test_no_type_ranks_a_field_twice(ranked: dict[str, tuple[str, ...]]) -> None:
    # Act
    repeated = {stem: names for stem, names in ranked.items() if len(set(names)) != len(names)}

    # Assert
    assert repeated == {}


def test_a_generators_quadratic_cost_is_offered_straight_after_its_marginal_cost() -> None:
    # Act
    ranks = {
        p.name: p.default_rank
        for p in PyPSAFramework().get_component_type("Generator").parameter_types
    }

    # Assert
    assert ranks["marginal_cost"] is not None
    assert ranks["marginal_cost_quadratic"] == ranks["marginal_cost"] + 1
