"""Calliope's whole-network rules, which ``validate()`` runs at every save.

A component that failed to build its class is a generic ``ComponentModel`` holding any
value of any kind, and these rules must not raise for it, so every value is read as held
and checked for its kind before use.
"""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from typing import Any, Final

import yaml
from tz_ps_models import ComponentModel, NetworkModel
from tz_ps_models.errors import Inconsistency
from tz_ps_models.values import is_series_value

from tz_ps_calliope.attribute_names import AttributeName, AttributeNameError, parse_attribute_name
from tz_ps_calliope.component_types import FREE_TEXT, GLOBAL, NODE, TECH, TECH_NODE
from tz_ps_calliope.math_yaml import load_calliope_yaml
from tz_ps_calliope.registry import load_registry

GLOBAL_NAME: Final = "global"
TRANSMISSION: Final = "transmission"
_LINKS: Final = ("link_from", "link_to")
_TIMESTEP_WEIGHTS: Final = "timestep_weights"
# A TechNode's values are its Tech's at one node, so the two are one level.
_LEVELS: Final = {TECH: TECH, TECH_NODE: TECH, NODE: NODE, GLOBAL: GLOBAL}
_MOST_SPECIFIC_FIRST: Final = (TECH, NODE, GLOBAL)
# Calliope's AttrStr, the names its maths files take.
_MATH_NAME: Final = re.compile(r"[^_^\d]\w*")
CONSTRAINTS_MATH_NAME: Final = "composer_constraints"
"""The maths name a solve applies the network's custom constraints under, after every file
of `Global.math`, which therefore may not hold it."""

_Components = Mapping[str, Sequence[ComponentModel]]
# (type, name, attribute, dimension names) of one held family member. A tuple, so holders
# sort by type, name and attribute, which is where the dimension-set and level checks
# locate a problem.
_Holder = tuple[str, str, str, frozenset[str]]


def list_network_problems(model: NetworkModel) -> list[Inconsistency]:
    components = _group_by_type(model)
    return [
        *_list_global_problems(components),
        *_list_timestep_weight_problems(components),
        *_list_tech_node_problems(components),
        *_list_link_problems(model, components),
        *_list_math_problems(model, components),
        *_list_dimension_set_problems(model, components),
        *_list_level_problems(model),
    ]


def _group_by_type(model: NetworkModel) -> _Components:
    grouped: defaultdict[str, list[ComponentModel]] = defaultdict(list)
    for component in model.components:
        grouped[component.component_type].append(component)
    return grouped


def _list_inputs(model: NetworkModel, component: ComponentModel) -> list[tuple[str, AttributeName]]:
    """Every input the component holds, as a constant or a series, parsed, custom inputs in
    ``unmapped`` included. A name that does not parse is refused when the component is
    written, so it is left out here."""
    declared = model.find_component_type(component.component_type)
    held = dict.fromkeys(
        [
            *component.metadata,
            *(parameter.attribute for parameter in component.parameters),
            *(key for key in component.unmapped if key not in FREE_TEXT),
        ]
    )
    inputs: list[tuple[str, AttributeName]] = []
    for attribute in held:
        if declared is not None and declared.is_output_attribute(attribute):
            continue
        try:
            inputs.append((attribute, parse_attribute_name(attribute)))
        except AttributeNameError:
            continue
    return inputs


def _build_problem(component: ComponentModel, attribute: str, message: str) -> Inconsistency:
    return Inconsistency(component.component_type, component.name, attribute, message)


def _list_global_problems(components: _Components) -> list[Inconsistency]:
    return [
        _build_problem(
            held,
            "name",
            f'a network holds at most one Global, named "{GLOBAL_NAME}"; rename it to '
            f'"{GLOBAL_NAME}" or remove it',
        )
        for held in components.get(GLOBAL, ())
        if held.name != GLOBAL_NAME
    ]


# Calliope 0.7.0 weighs every timestep of a model that is not clustered 1, and drops the
# weights it is given without a word; Composer refuses clustering.
def _list_timestep_weight_problems(components: _Components) -> list[Inconsistency]:
    return [
        _build_problem(held, _TIMESTEP_WEIGHTS, "a Calliope network weighs every timestep 1")
        for held in components.get(GLOBAL, ())
        if not all(_is_one(value) for value in _list_timestep_weights(held))
    ]


def _list_timestep_weights(component: ComponentModel) -> list[object]:
    held = component.metadata.get(_TIMESTEP_WEIGHTS)
    values: list[object] = [] if held is None else list(held) if is_series_value(held) else [held]
    for parameter in component.parameters:
        if parameter.attribute == _TIMESTEP_WEIGHTS:
            values.extend(parameter.values)
    return values


def _is_one(value: object) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool) and value == 1


def _list_tech_node_problems(components: _Components) -> list[Inconsistency]:
    techs = {tech.name: tech for tech in components.get(TECH, ())}
    problems: list[Inconsistency] = []
    for held in components.get(TECH_NODE, ()):
        tech, node = held.metadata.get("tech"), held.metadata.get("node")
        if isinstance(tech, str) and isinstance(node, str) and held.name != f"{tech}@{node}":
            message = f'a TechNode is named tech@node; rename it to "{tech}@{node}"'
            problems.append(_build_problem(held, "name", message))
        # A tech that does not exist is the reference check's problem, not this rule's.
        if isinstance(tech, str) and tech in techs and _is_transmission(techs[tech]):
            message = (
                f'"{tech}" is a transmission tech, which has no TechNode; '
                f'set the value on Tech "{tech}" instead'
            )
            problems.append(_build_problem(held, "tech", message))
    return problems


def _is_transmission(tech: ComponentModel) -> bool:
    return tech.metadata.get("base_tech") == TRANSMISSION


def _list_link_problems(model: NetworkModel, components: _Components) -> list[Inconsistency]:
    problems: list[Inconsistency] = []
    for tech in components.get(TECH, ()):
        if _is_transmission(tech):
            problems.extend(_list_transmission_link_problems(tech))
        else:
            problems.extend(_list_stray_link_problems(tech))
        problems.extend(
            _build_problem(
                tech,
                attribute,
                'a Tech input may not name "nodes"; a value at one node belongs on that '
                "node's TechNode",
            )
            for attribute, parsed in _list_inputs(model, tech)
            if "nodes" in parsed.dimension_names
        )
    return problems


def _list_transmission_link_problems(tech: ComponentModel) -> list[Inconsistency]:
    held = {link: tech.metadata.get(link) for link in _LINKS}
    missing = [link for link, node in held.items() if node is None]
    if missing:
        return [
            _build_problem(
                tech,
                link,
                f'a transmission tech sets link_from and link_to; "{tech.name}" sets no {link}',
            )
            for link in missing
        ]
    if held["link_from"] == held["link_to"]:
        message = (
            f'link_to names "{held["link_to"]}", as link_from does; a transmission tech links '
            "two different nodes"
        )
        return [_build_problem(tech, "link_to", message)]
    return []


def _list_stray_link_problems(tech: ComponentModel) -> list[Inconsistency]:
    base_tech = tech.metadata.get("base_tech")
    return [
        _build_problem(
            tech,
            link,
            f'only a transmission tech sets {link}; "{tech.name}" is a {base_tech!r} tech',
        )
        for link in _LINKS
        if tech.metadata.get(link) is not None
    ]


def _list_math_problems(model: NetworkModel, components: _Components) -> list[Inconsistency]:
    problems: list[Inconsistency] = []
    declared = {
        dimension
        for math_file in load_registry().math_files.values()
        for dimension in math_file.dimensions
    }
    is_readable = True
    for held in components.get(GLOBAL, ()):
        math = held.metadata.get("math")
        if math is None:
            continue
        content = _read_math(math)
        if isinstance(content, str):
            problems.append(_build_problem(held, "math", content))
            is_readable = False
            continue
        problems.extend(_build_problem(held, "math", reason) for reason in _check_entries(content))
        declared |= _list_custom_dimensions(content)
    # Unreadable maths may declare any dimension, so none can be called undeclared.
    if is_readable:
        problems.extend(_list_dimension_problems(model.components, declared))
    return problems


def _read_math(math: object) -> Mapping[Any, Any] | str:
    """The maths as a mapping, or why it is not one."""
    if not isinstance(math, str):
        return "is a YAML document held as a string"
    try:
        content = load_calliope_yaml(math)
    except (yaml.YAMLError, ValueError) as error:
        return f"is not valid YAML: {str(error).splitlines()[0]}"
    if not isinstance(content, Mapping):
        return "is a mapping from a maths name to that file's content, or to null"
    return content


def _check_entries(content: Mapping[Any, Any]) -> list[str]:
    built_in = load_registry().math_files
    reasons: list[str] = []
    for name, entry in content.items():
        if not isinstance(name, str) or not _MATH_NAME.fullmatch(name):
            reasons.append(f"names {name!r}, which is not a maths name (one word in snake_case)")
        elif name == CONSTRAINTS_MATH_NAME:
            reasons.append(
                f'names "{name}", but Composer applies the network\'s custom constraints under '
                "that name; rename it"
            )
        elif entry is None and name not in built_in:
            reasons.append(
                f'sets "{name}" to null, which applies a built-in maths file, but none is '
                f"named so; the built-in files are {', '.join(sorted(built_in))}"
            )
        elif entry is not None and not isinstance(entry, Mapping):
            reasons.append(f'sets "{name}" to neither a maths file\'s content nor null')
    return reasons


def _list_custom_dimensions(content: Mapping[Any, Any]) -> set[str]:
    return {
        dimension
        for entry in content.values()
        if isinstance(entry, Mapping) and isinstance(entry.get("dimensions"), Mapping)
        for dimension in entry["dimensions"]
        if isinstance(dimension, str)
    }


def _list_dimension_problems(
    components: Iterable[ComponentModel], declared: set[str]
) -> list[Inconsistency]:
    problems: list[Inconsistency] = []
    for component in components:
        held = [
            *component.metadata,
            *(parameter.attribute for parameter in component.parameters),
            *component.unmapped,
        ]
        for attribute in dict.fromkeys(held):
            undeclared = sorted(_list_dimensions(attribute) - declared)
            if undeclared:
                named = ", ".join(f'"{dimension}"' for dimension in undeclared)
                message = (
                    f"names the dimension {named}, which no maths declares; declare it under "
                    "dimensions in the Global's math"
                )
                problems.append(_build_problem(component, attribute, message))
    return problems


def _list_dimensions(attribute: str) -> frozenset[str]:
    try:
        return parse_attribute_name(attribute).dimension_names
    except AttributeNameError:
        return frozenset()


def _list_dimension_set_problems(
    model: NetworkModel, components: _Components
) -> list[Inconsistency]:
    by_tech: defaultdict[str, list[ComponentModel]] = defaultdict(list)
    for tech in components.get(TECH, ()):
        by_tech[tech.name].append(tech)
    for tech_node in components.get(TECH_NODE, ()):
        named = tech_node.metadata.get("tech")
        if isinstance(named, str):
            by_tech[named].append(tech_node)
    return [
        problem
        for held in by_tech.values()
        for family, holders in _group_by_family(model, held).items()
        if (problem := _find_mixed_dimensions(family, holders)) is not None
    ]


def _group_by_family(
    model: NetworkModel, components: Iterable[ComponentModel]
) -> dict[str, list[_Holder]]:
    families: defaultdict[str, list[_Holder]] = defaultdict(list)
    for component in components:
        for attribute, parsed in _list_inputs(model, component):
            holder = (component.component_type, component.name, attribute, parsed.dimension_names)
            families[parsed.family].append(holder)
    return {family: sorted(holders) for family, holders in families.items()}


def _find_mixed_dimensions(family: str, holders: Sequence[_Holder]) -> Inconsistency | None:
    first = holders[0][3]
    located = next((holder for holder in holders if holder[3] != first), None)
    if located is None:
        return None
    component_type, name, attribute, dimensions = located
    others = ", ".join(
        f'{other_type} "{other_name}" holds "{other_attribute}"'
        for other_type, other_name, other_attribute, other_dimensions in holders
        if other_dimensions != dimensions
    )
    message = (
        f'"{family}" names {_describe_dimensions(dimensions)} here, but {others}; one tech '
        "names one set of dimensions per family across its Tech and TechNodes"
    )
    return Inconsistency(component_type, name, attribute, message)


def _describe_dimensions(dimensions: frozenset[str]) -> str:
    if not dimensions:
        return "no dimension"
    return "the dimensions " + ", ".join(f'"{dimension}"' for dimension in sorted(dimensions))


def _list_level_problems(model: NetworkModel) -> list[Inconsistency]:
    placed = [component for component in model.components if component.component_type in _LEVELS]
    return [
        problem
        for family, holders in _group_by_family(model, placed).items()
        if (problem := _find_mixed_levels(family, holders)) is not None
    ]


def _find_mixed_levels(family: str, holders: Sequence[_Holder]) -> Inconsistency | None:
    by_level: dict[str, _Holder] = {}
    for holder in holders:
        by_level.setdefault(_LEVELS[holder[0]], holder)
    if len(by_level) < 2:
        return None
    levels = [level for level in _MOST_SPECIFIC_FIRST if level in by_level]
    component_type, name, attribute, _ = by_level[levels[0]]
    others = ", ".join(f'{by_level[level][0]} "{by_level[level][1]}"' for level in levels[1:])
    message = (
        f'"{family}" is held at more than one level, here and on {others}; a family is held '
        "on the Global, on Nodes, or on Techs and their TechNodes"
    )
    return Inconsistency(component_type, name, attribute, message)
