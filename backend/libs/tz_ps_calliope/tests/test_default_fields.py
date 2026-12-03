from __future__ import annotations

from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.registry.default_fields import DEFAULT_INPUTS


def _build_declared_input_names(type_name: str) -> set[str]:
    return {
        p.name
        for p in CalliopeFramework().get_component_type(type_name).parameter_types
        if not p.is_output_field
    }


def test_every_ranked_field_is_an_input_its_type_declares() -> None:
    # Act
    unknown = [
        (type_name, name)
        for type_name, names in DEFAULT_INPUTS.items()
        for name in names
        if name not in _build_declared_input_names(type_name)
    ]

    # Assert
    assert unknown == []


def test_no_type_ranks_a_field_twice() -> None:
    # Act
    repeated = {
        type_name: names
        for type_name, names in DEFAULT_INPUTS.items()
        if len(set(names)) != len(names)
    }

    # Assert
    assert repeated == {}
