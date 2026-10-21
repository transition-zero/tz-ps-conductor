"""Sienna's whole-network rules, which ``validate()`` runs at every save.

A component that failed to build its class is a generic ``ComponentModel`` holding any value
of any kind, and these rules must not raise for it, so every value is checked for its kind
before use.
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Final

from tz_ps_models import ComponentModel, NetworkModel
from tz_ps_models.errors import Inconsistency

from tz_ps_sienna.carried_references import list_carried_reference_problems
from tz_ps_sienna.ids import list_shared_id_problems
from tz_ps_sienna.limits import list_limit_problems
from tz_ps_sienna.operation_cost import list_operation_cost_problems

COMPONENT_BASE: Final = "COMPONENT_BASE"
BASE_POWER: Final = "base_power"
# The attributes that say which convention a component's values are held in.
UNITS_ATTRIBUTES: Final = ("power_units", "parameter_units", "admittance_units")


def list_network_problems(model: NetworkModel) -> list[Inconsistency]:
    return [
        *(
            problem
            for component in model.components
            for problem in (*_list_base_power(component), *_list_rating(component))
        ),
        *list_shared_id_problems(model),
        *list_carried_reference_problems(model),
        *list_limit_problems(model),
        *list_operation_cost_problems(model),
    ]


def _list_base_power(component: ComponentModel) -> Iterator[Inconsistency]:
    per_unit = next(
        (
            attribute
            for attribute in UNITS_ATTRIBUTES
            if component.metadata.get(attribute) == COMPONENT_BASE
        ),
        None,
    )
    if per_unit is None:
        return
    base = _find_number(component, BASE_POWER)
    reason = f"{per_unit} is {COMPONENT_BASE}, so every {per_unit.removesuffix('_units')} value"
    if base is None:
        yield _build_inconsistency(
            component, BASE_POWER, f"is missing, and {reason} is per unit of it"
        )
    elif base <= 0:
        yield _build_inconsistency(
            component, BASE_POWER, f"is not positive, and {reason} is per unit of it"
        )


def _list_rating(component: ComponentModel) -> Iterator[Inconsistency]:
    rating = _find_number(component, "rating")
    if rating is not None and rating <= 0:
        yield _build_inconsistency(component, "rating", "is not positive")
    # Zero means not set for these, so only a negative one is a mistake.
    for attribute in ("rating_b", "rating_c"):
        secondary = _find_number(component, attribute)
        if secondary is not None and secondary < 0:
            yield _build_inconsistency(component, attribute, "is negative")


def _find_number(component: ComponentModel, attribute: str) -> float | None:
    value = component.metadata.get(attribute)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def _build_inconsistency(component: ComponentModel, attribute: str, message: str) -> Inconsistency:
    return Inconsistency(component.component_type, component.name, attribute, message)
