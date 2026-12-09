"""A ReadModel placed on Calliope's four component types.

Calliope copies a tech-level value to every node once any node overrides it, so a value
over nodes and techs goes back on the Tech when every active node of the tech holds it
and all are exactly equal. Otherwise each active node's value stays on its TechNode.
"""

from __future__ import annotations

import logging
from collections import defaultdict
from collections.abc import Callable, Hashable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Final

import numpy as np
import numpy.typing as npt
import pandas as pd
import yaml
from pydantic import ValidationError
from tz_ps_models import (
    ComponentModel,
    InvalidNetworkFileError,
    NetworkFileWarning,
    NetworkModel,
)
from tz_ps_models.float_array import is_same_value
from tz_ps_models.network import normalise_timesteps
from tz_ps_models.validation_summary import build_validation_summary
from tz_ps_models.values import MetadataValue, normalise_series

from tz_ps_calliope._constants import FRAMEWORK_NAME
from tz_ps_calliope.attribute_names import build_attribute_name
from tz_ps_calliope.component_types import (
    FREE_TEXT,
    GLOBAL,
    NODE,
    TECH,
    TECH_NODE,
    TECH_ONLY_INPUTS,
)
from tz_ps_calliope.conductor_attribute import (
    import_constraints,
    import_derived_values,
    import_description,
    read_kept_timesteps,
)
from tz_ps_calliope.read_model import ReadModel, list_dimensions
from tz_ps_calliope.rules import GLOBAL_NAME, TRANSMISSION

SETTINGS: Final = ("mode", "ensure_feasibility", "objective")

_COMPONENT_DIMENSIONS: Final = frozenset({"nodes", "techs"})
_UNSET: Final = object()

logger = logging.getLogger(__name__)

_Value = MetadataValue | npt.NDArray[np.float64]
_Key = tuple[str, str]


@dataclass
class _Held:
    attributes: dict[str, _Value] = field(default_factory=dict)
    unmapped: dict[str, MetadataValue] = field(default_factory=dict)

    def put(self, attribute: str, value: _Value, *, is_unmapped: bool) -> None:
        if is_unmapped:
            self.unmapped[attribute] = value  # type: ignore[assignment]
        else:
            self.attributes[attribute] = value


@dataclass(frozen=True)
class _PerNode:
    """One input attribute over nodes for one tech, before it is lifted or not."""

    tech: str
    family: str
    attribute: str
    is_unmapped: bool


def import_read_model(
    read: ReadModel,
    build_component: Callable[[dict[str, Any]], ComponentModel],
    *,
    name: str | None = None,
) -> NetworkModel:
    transmission = _find_transmission_techs(read)
    held: defaultdict[_Key, _Held] = defaultdict(_Held)
    per_node: defaultdict[_PerNode, dict[str, _Value]] = defaultdict(dict)
    for input_name, values in read.inputs.items():
        _place_input(read, input_name, values, held, per_node)
    _lift(read, transmission, per_node, held)
    _warn_on_undeclared_inputs(read, held)
    _place_settings(read, held[(GLOBAL, GLOBAL_NAME)])
    model = NetworkModel(
        name=read.name if name is None else name,
        framework_name=FRAMEWORK_NAME,
        timesteps=read_kept_timesteps(read.conductor, normalise_timesteps(read.timesteps)),
    )
    model.set_components(
        [
            _build_refused_component_or_raise(build_component, key, held[key], references)
            for key, references in _list_components(read, transmission)
        ]
    )
    import_description(model, read.conductor)
    import_derived_values(model, read.conductor)
    import_constraints(model, read.conductor)
    return model


def _find_transmission_techs(read: ReadModel) -> frozenset[str]:
    base_tech = read.inputs.get("base_tech")
    if base_tech is None:
        return frozenset()
    return frozenset(str(tech) for tech, value in base_tech.items() if value == TRANSMISSION)


def _place_input(
    read: ReadModel,
    name: str,
    values: pd.Series,
    held: defaultdict[_Key, _Held],
    per_node: defaultdict[_PerNode, dict[str, _Value]],
) -> None:
    is_unmapped = (
        name in FREE_TEXT or name in read.custom_parameters or name in read.undeclared_inputs
    )
    for coordinates, value in _iterate_values(values, read.timesteps):
        labels = {d: label for d, label in coordinates.items() if d not in _COMPONENT_DIMENSIONS}
        attribute = build_attribute_name(name, labels)
        node, tech = coordinates.get("nodes"), coordinates.get("techs")
        if node is not None and tech is not None:
            per_node[_PerNode(tech, name, attribute, is_unmapped)][node] = value
            continue
        key = (TECH, tech) if tech is not None else (NODE, node) if node is not None else None
        held[key or (GLOBAL, GLOBAL_NAME)].put(attribute, value, is_unmapped=is_unmapped)


def _iterate_values(
    values: pd.Series, timesteps: pd.DatetimeIndex
) -> Iterator[tuple[dict[str, str], _Value]]:
    """Each value with its coordinates; a value over timesteps is one array per
    combination of its other labels, with NaN where a timestep holds nothing."""
    dimensions = list_dimensions(values)
    if not dimensions:
        yield {}, _normalise(values.iloc[0])
        return
    if "timesteps" not in dimensions:
        for index, value in values.items():
            yield _label(dimensions, index), _normalise(value)
        return
    others: list[Hashable] = [dimension for dimension in dimensions if dimension != "timesteps"]
    if not others:
        yield {}, _build_series(values, timesteps)
        return
    for index, group in values.groupby(level=others, sort=True):
        yield _label(others, index), _build_series(group.droplevel(others), timesteps)


def _label(dimensions: Sequence[Hashable], index: Any) -> dict[str, str]:
    labels = index if isinstance(index, tuple) else (index,)
    return {str(d): str(label) for d, label in zip(dimensions, labels, strict=True)}


def _build_series(values: pd.Series, timesteps: pd.DatetimeIndex) -> npt.NDArray[np.float64]:
    return normalise_series(values.reindex(timesteps).to_numpy())


def _normalise(value: Any) -> MetadataValue:
    # A NumPy scalar becomes the Python value it holds.
    plain = value.item() if hasattr(value, "item") else value
    if isinstance(plain, bool | str):
        return plain
    return float(plain)


def list_tech_level_conflicts(read: ReadModel) -> list[str]:
    """One message for each value a tech holds at tech level only, a transmission tech's
    value or a Tech-only input, that its active nodes do not all hold equally.

    The reader calls this to refuse such a file before ``import_read_model`` runs.
    """
    transmission = _find_transmission_techs(read)
    held: defaultdict[_Key, _Held] = defaultdict(_Held)
    per_node: defaultdict[_PerNode, dict[str, _Value]] = defaultdict(dict)
    for name, values in read.inputs.items():
        if name in TECH_ONLY_INPUTS or _holds_any_tech(values, transmission):
            _place_input(read, name, values, held, per_node)
    active = _list_active_nodes(read)
    return [
        _describe_conflict(placed)
        for placed, by_node in per_node.items()
        if _is_tech_level_only(placed, transmission)
        and active[placed.tech]
        and not _is_uniform(by_node, active[placed.tech])
    ]


def list_tech_node_name_conflicts(read: ReadModel) -> list[str]:
    """One message for each TechNode name that two active pairs compose to, because a
    tech or node name may hold "@".

    The reader calls this to refuse such a file before ``import_read_model`` runs.
    """
    transmission = _find_transmission_techs(read)
    by_name: defaultdict[str, list[tuple[str, str]]] = defaultdict(list)
    for node, tech in read.active_pairs:
        if tech not in transmission:
            by_name[f"{tech}@{node}"].append((tech, node))
    return [
        f"{name!r} is the name of "
        + " and of ".join(f"tech {tech!r} at node {node!r}" for tech, node in pairs)
        for name, pairs in by_name.items()
        if len(pairs) > 1
    ]


def _holds_any_tech(values: pd.Series, techs: frozenset[str]) -> bool:
    if not techs or "techs" not in list_dimensions(values):
        return False
    return not techs.isdisjoint(str(tech) for tech in values.index.unique(level="techs"))


def _list_active_nodes(read: ReadModel) -> defaultdict[str, list[str]]:
    active: defaultdict[str, list[str]] = defaultdict(list)
    for node, tech in read.active_pairs:
        active[tech].append(node)
    return active


def _is_tech_level_only(placed: _PerNode, transmission: frozenset[str]) -> bool:
    return placed.tech in transmission or placed.family in TECH_ONLY_INPUTS


def _is_uniform(by_node: Mapping[str, _Value], nodes: Sequence[str]) -> bool:
    found = [by_node.get(node, _UNSET) for node in nodes]
    return all(value is not _UNSET and is_same_value(value, found[0]) for value in found)


def _describe_conflict(placed: _PerNode) -> str:
    return (
        f"{placed.attribute!r} differs between the nodes of tech {placed.tech!r}, "
        "which holds it at tech level only"
    )


def _lift(
    read: ReadModel,
    transmission: frozenset[str],
    per_node: Mapping[_PerNode, dict[str, _Value]],
    held: defaultdict[_Key, _Held],
) -> None:
    active = _list_active_nodes(read)
    for placed, by_node in per_node.items():
        nodes = active[placed.tech]
        if not nodes:
            # Calliope reads no value of a tech active nowhere.
            continue
        if _is_uniform(by_node, nodes):
            target = held[(TECH, placed.tech)]
            target.put(placed.attribute, by_node[nodes[0]], is_unmapped=placed.is_unmapped)
        elif _is_tech_level_only(placed, transmission):
            # The reader refuses such a file (list_tech_level_conflicts); this guards a
            # ReadModel built by hand.
            raise InvalidNetworkFileError(detail=_describe_conflict(placed))
        else:
            for node in nodes:
                if node in by_node:
                    target = held[(TECH_NODE, f"{placed.tech}@{node}")]
                    target.put(placed.attribute, by_node[node], is_unmapped=placed.is_unmapped)


def _build_refused_component_or_raise(
    build_component: Callable[[dict[str, Any]], ComponentModel],
    key: _Key,
    held: _Held,
    references: Mapping[str, str],
) -> ComponentModel:
    """A component class refuses a bracketed attribute name inside a pydantic validator,
    and pydantic answers a ``ValueError`` raised there as a ``ValidationError``, so the
    translate step types it here instead."""
    try:
        return build_component(_build_body(key, held, references))
    except ValidationError as refused:
        raise InvalidNetworkFileError(detail=build_validation_summary(refused)) from refused


def _warn_on_undeclared_inputs(read: ReadModel, held: Mapping[_Key, _Held]) -> None:
    """One warning for each place an undeclared input landed, so a person can find it."""
    if not read.undeclared_inputs:
        return
    for (component_type, name), placed in held.items():
        for attribute in placed.unmapped:
            if attribute.partition("[")[0] in read.undeclared_inputs:
                logger.warning(
                    "%r is declared neither by Calliope nor by the model's custom maths; "
                    "it is imported into `unmapped` as it stands",
                    attribute,
                    extra=NetworkFileWarning.build_log_extra(component_type, name, attribute),
                )


def _place_settings(read: ReadModel, held: _Held) -> None:
    held.attributes["mode"] = "base"
    for setting in SETTINGS[1:]:
        if setting in read.settings:
            held.attributes[setting] = read.settings[setting]
    if read.math:
        held.attributes["math"] = yaml.safe_dump(dict(read.math), sort_keys=False)


def _list_components(
    read: ReadModel, transmission: frozenset[str]
) -> list[tuple[_Key, dict[str, str]]]:
    """Each component's key with the references it holds. A TechNode's tech and node are
    carried from the active pair, because a tech or node name may hold "@"."""
    nodes = {node for node, _ in read.active_pairs} | _list_labels(read, "nodes")
    techs = {tech for _, tech in read.active_pairs} | _list_labels(read, "techs")
    return [
        ((GLOBAL, GLOBAL_NAME), {}),
        *(((NODE, node), {}) for node in sorted(nodes)),
        *(((TECH, tech), {}) for tech in sorted(techs)),
        *(
            ((TECH_NODE, f"{tech}@{node}"), {"tech": tech, "node": node})
            for node, tech in sorted(read.active_pairs, key=lambda pair: (pair[1], pair[0]))
            if tech not in transmission
        ),
    ]


def _list_labels(read: ReadModel, dimension: str) -> set[str]:
    return {
        str(label)
        for values in read.inputs.values()
        if dimension in list_dimensions(values)
        for label in values.index.unique(level=dimension)
    }


def _build_body(key: _Key, held: _Held, references: Mapping[str, str]) -> dict[str, Any]:
    component_type, name = key
    body: dict[str, Any] = {
        "component_type": component_type,
        "name": name,
        **held.attributes,
        **references,
    }
    if held.unmapped:
        body["unmapped"] = held.unmapped
    return body
