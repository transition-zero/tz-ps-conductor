from __future__ import annotations

from typing import Final, NamedTuple

from tz_ps_models import (
    DimensionRole,
    DimensionType,
    MethodPrecondition,
    MethodWarning,
    NetworkDimension,
    NetworkModel,
)
from tz_ps_models.attribute_names import build_member_name, find_member_name

SCENARIO: Final = "scenario"
DIMENSION_TYPES: Final = (DimensionType(name=SCENARIO, role=DimensionRole.STOCHASTIC_SCENARIO),)

NO_STOCHASTIC_SCENARIOS: Final = MethodPrecondition(
    name="no_stochastic_scenarios",
    unmet_detail=(
        "This network holds stochastic scenarios, and this method cannot run on such a "
        "network. Remove the stochastic scenarios, or run optimize."
    ),
)

NO_CONSTRAINTS_WITH_STOCHASTIC_SCENARIOS: Final = MethodPrecondition(
    name="no_constraints_with_stochastic_scenarios",
    unmet_detail=(
        "This network holds stochastic scenarios and custom constraints, and a solve cannot "
        "apply a custom constraint to such a network. Remove the custom constraints or the "
        "stochastic scenarios."
    ),
)


class ScenarioMember(NamedTuple):
    family: str
    key: str


def find_stochastic_scenarios(model: NetworkModel) -> NetworkDimension | None:
    return next((held for held in model.dimensions if held.name == SCENARIO), None)


def find_scenario_member(attribute: str) -> ScenarioMember | None:
    """The attribute and the label's key of a name written ``attribute[scenario=key]``, and
    None for any other name."""
    if "[" not in attribute:
        return None
    member = find_member_name(attribute)
    if member is None or len(member.coordinates) != 1:
        return None
    dimension, key = member.coordinates[0]
    return ScenarioMember(member.family, key) if dimension == SCENARIO else None


def build_scenario_member_name(attribute: str, key: str) -> str:
    return build_member_name(attribute, {SCENARIO: key})


def find_stochastic_precondition_answer(
    precondition: MethodPrecondition, model: NetworkModel
) -> bool | None:
    """Whether ``model`` meets ``precondition``, and None for a precondition that is not
    about stochastic scenarios."""
    if precondition.name == NO_STOCHASTIC_SCENARIOS.name:
        return find_stochastic_scenarios(model) is None
    if precondition.name == NO_CONSTRAINTS_WITH_STOCHASTIC_SCENARIOS.name:
        return not model.constraints or find_stochastic_scenarios(model) is None
    return None


CAPACITY_LIMIT_BY_SCENARIO: Final = "capacity_limit_by_stochastic_scenario"
IMPEDANCE_BY_SCENARIO: Final = "impedance_by_stochastic_scenario"
STANDARD_TYPE_BY_SCENARIO: Final = "standard_type_by_stochastic_scenario"

_CAPACITY_LIMIT_ENDINGS: Final = ("_nom_max", "_nom_min")
_IMPEDANCES: Final = {"Line": frozenset({"x", "r"})}


def list_stochastic_method_warnings(model: NetworkModel) -> list[MethodWarning]:
    """One warning for each way PyPSA reads a value that a stochastic scenario holds for
    itself other than once for each scenario."""
    scenarios = find_stochastic_scenarios(model)
    if scenarios is None or not scenarios.labels:
        return []
    held = {
        (component.component_type, member.family)
        for component in model.components
        for parameter in component.parameters
        if (member := find_scenario_member(parameter.attribute)) is not None
    }
    first = scenarios.labels[0].name
    warnings: list[MethodWarning] = []
    limits = sorted({family for _, family in held if family.endswith(_CAPACITY_LIMIT_ENDINGS)})
    if limits:
        warnings.append(
            MethodWarning(
                type=CAPACITY_LIMIT_BY_SCENARIO,
                detail=(
                    f"This version holds a capacity limit ({', '.join(limits)}) with a value "
                    "of its own in a stochastic scenario. PyPSA sizes a component once for "
                    "every stochastic scenario, so the strictest of the limits holds in each "
                    "of them."
                ),
            )
        )
    impedances = sorted(
        {family for component_type, family in held if family in _IMPEDANCES.get(component_type, ())}
    )
    if impedances:
        warnings.append(
            MethodWarning(
                type=IMPEDANCE_BY_SCENARIO,
                detail=(
                    f"This version holds a line impedance ({', '.join(impedances)}) with a "
                    "value of its own in a stochastic scenario. PyPSA uses the value of the "
                    f"first stochastic scenario, {first}, in every stochastic scenario."
                ),
            )
        )
    # Imported here, as import_network imports statics: the package imports this module,
    # and statics pulls in pandas.
    from tz_ps_pypsa.statics import STANDARD_TYPE_COMPONENTS

    if any(component_type in STANDARD_TYPE_COMPONENTS for component_type, _ in held):
        warnings.append(
            MethodWarning(
                type=STANDARD_TYPE_BY_SCENARIO,
                detail=(
                    "This version holds a standard type with a value of its own in a "
                    "stochastic scenario. PyPSA uses the type of the first stochastic "
                    f"scenario, {first}, in every stochastic scenario."
                ),
            )
        )
    return warnings
