"""A ``ComponentsChange`` checked against its parent, and the document it makes of a stored
document."""

from __future__ import annotations

from collections.abc import Iterable, Iterator, Mapping, Set
from typing import Any, NamedTuple

from tz_ps_expressions import ChangedInputs, build_carried_figures
from tz_ps_models import (
    ComponentKey,
    SeriesIdentity,
    ValueKind,
    build_document_with_constraints,
    document_without_results,
    list_component_keys,
    list_input_parameters,
)

from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    build_version_to_write,
    is_a_series,
    parse_partition_pairs,
)
from tz_ps_datawarehouse.errors import ComponentsChangeRefusedError
from tz_ps_datawarehouse.warehouse import ComponentsChange, PutComponent

_PARQUET = "parquet"
_METADATA = "metadata"
_FRAMEWORK_NAME = "framework_name"


class ParentHoldings(NamedTuple):
    components: Set[ComponentKey]
    input_series: Set[SeriesIdentity]


def build_parent_holdings(document: Mapping[str, Any]) -> ParentHoldings:
    """``document`` is a stored document."""
    components = {
        ComponentKey(name=name, component_type=component_type)
        for component_type, name in list_component_keys(document)
    }
    return ParentHoldings(components, set(_list_identities(list_input_parameters(document))))


def validate_components_change(key: Any, change: ComponentsChange, parent: ParentHoldings) -> None:
    """Raises ComponentsChangeRefusedError, naming every reason, for a change that does not
    fit ``parent``."""
    reasons = [
        *_list_key_reasons(change, parent),
        *(reason for put in change.put_components for reason in _list_put_reasons(put, parent)),
    ]
    if reasons:
        raise ComponentsChangeRefusedError(key, reasons)


def _list_key_reasons(change: ComponentsChange, parent: ParentHoldings) -> Iterator[str]:
    put = [put.component.component_key for put in change.put_components]
    for twice in sorted({held for held in put if put.count(held) > 1}):
        yield f"{_build_label(twice)} is put twice"
    for both in sorted(change.removed_components & set(put)):
        yield f"{_build_label(both)} is both removed and put"
    for absent in sorted(change.removed_components - parent.components):
        yield f"{_build_label(absent)} is removed, and the parent holds no such component"


def _list_put_reasons(put: PutComponent, parent: ParentHoldings) -> Iterator[str]:
    component = put.component
    named = _build_label(component.component_key)
    for parameter in component.parameters:
        if parameter.value_kind is ValueKind.SERIES:
            yield f"{named} holds the series {parameter.attribute!r}, which no put component may"
    held = set(component.list_held_attributes())
    attributes = [identity.attribute for identity in put.kept_series]
    for identity in sorted(put.kept_series):
        if identity not in parent.input_series:
            yield f"{named} keeps the series {identity.identifier}, which the parent does not hold"
        if identity.component_type != component.component_type:
            yield f"{named} keeps the series {identity.identifier} of another component type"
        if attributes.count(identity.attribute) > 1:
            yield f"{named} keeps two series {identity.attribute!r}"
        if identity.attribute in held:
            yield f"{named} keeps the series {identity.attribute!r} and holds it itself"
    for attribute in sorted(put.replaced_series):
        if attribute in attributes:
            yield f"{named} replaces the series {attribute!r} and keeps it"
        if attribute not in held:
            yield f"{named} replaces the series {attribute!r} with no value of its own"


def _build_label(key: ComponentKey) -> str:
    return f"{key.component_type} {key.name!r}"


def build_document_with_components(
    document: Mapping[str, Any], change: ComponentsChange
) -> dict[str, Any]:
    """``document`` is the parent's stored document. The answer holds no output, and a kept
    series keeps the form and the length the parent stored it in."""
    put = {put.component.component_key: put for put in change.put_components}
    replaced = put.keys() | change.removed_components
    parameters = list(document.get("parameters") or [])
    by_identity = {_build_identity(parameter): parameter for parameter in parameters}
    kept = [
        body for body in document.get("components") or [] if _build_body_key(body) not in replaced
    ]
    held_bodies = _read_held_bodies(document, put.keys())
    put_bodies = {key: held.component.serialize_stored_body("json") for key, held in put.items()}
    edited = {
        **document,
        "components": sorted([*kept, *put_bodies.values()], key=_build_body_key),
        "parameters": sorted(
            [
                *(entry for entry in parameters if _build_parameter_key(entry) not in replaced),
                *(
                    entry
                    for held in put.values()
                    for entry in _list_put_parameters(held, by_identity)
                ),
            ],
            key=_build_parameter_sort_key,
        ),
    }
    if change.network_description is not None:
        edited["description"] = change.network_description
    if change.constraints is not None:
        edited = build_document_with_constraints(edited, change.constraints)
    cleared = document_without_results(edited)
    return _build_document_with_carried_figures(
        cleared, document, _build_changed_inputs(change, held_bodies, put_bodies)
    )


def _read_held_bodies(
    document: Mapping[str, Any], wanted: Set[ComponentKey]
) -> dict[ComponentKey, Mapping[str, Any]]:
    """The parent's body of each component in ``wanted``, to compare a put component
    against."""
    return {
        key: body
        for body in document.get("components") or []
        if (key := _build_body_key(body)) in wanted
    }


def _build_document_with_carried_figures(
    cleared: dict[str, Any], parent: Mapping[str, Any], changed: ChangedInputs
) -> dict[str, Any]:
    """``cleared`` with each figure answer of ``parent`` that this change cannot have
    moved, which ``document_without_results`` has just taken out with the outputs.

    The figure step keeps an answer the document already holds, so a change that moves no
    figure stores the version without parsing the document once.
    """
    carried = build_carried_figures(
        parent.get(_METADATA) or {}, str(parent.get(_FRAMEWORK_NAME) or ""), changed
    )
    if not carried:
        return cleared
    return {**cleared, _METADATA: {**(cleared.get(_METADATA) or {}), **carried}}


def _build_changed_inputs(
    change: ComponentsChange,
    held_bodies: Mapping[ComponentKey, Mapping[str, Any]],
    put_bodies: Mapping[ComponentKey, Mapping[str, Any]],
) -> ChangedInputs:
    """What this change does to the values a figure reads: each attribute it writes another
    value to, and each component type it adds a component to or takes one from.

    An attribute a put component holds apart from its body, as a constant, a curve or a
    kept series, counts as changed whatever its numbers are. It is read from the body
    alone otherwise, and the parent may hold the same attribute apart: only a document
    that holds a static attribute apart hides a change here, which the framework's own
    capability check refuses at the write that would store it.

    This form holds no timesteps, so no figure over the timestep set moves.
    """
    changed_types = {key.component_type for key in change.removed_components}
    changed_attributes: set[tuple[str, str]] = set()
    for put in change.put_components:
        key = put.component.component_key
        held = held_bodies.get(key)
        if held is None:
            changed_types.add(key.component_type)
            continue
        changed_attributes |= _list_changed_attributes(key, held, put_bodies[key])
        changed_attributes |= {
            (key.component_type, attribute) for attribute in _list_attributes_held_apart(put)
        }
    return ChangedInputs(changed_attributes, changed_types)


def _list_changed_attributes(
    key: ComponentKey, held: Mapping[str, Any], put: Mapping[str, Any]
) -> set[tuple[str, str]]:
    return {
        (key.component_type, attribute)
        for attribute in held.keys() | put.keys()
        if held.get(attribute) != put.get(attribute)
    }


def _list_attributes_held_apart(put: PutComponent) -> set[str]:
    own = {parameter.attribute for parameter in put.component.parameters}
    return own | {identity.attribute for identity in put.kept_series}


def _list_put_parameters(
    put: PutComponent, by_identity: Mapping[SeriesIdentity, Mapping[str, Any]]
) -> Iterable[dict[str, Any]]:
    """A put component's own constants and curves, tagged as the split tags them, then each
    series it keeps under its own key."""
    component = put.component
    owner = {"component_type": component.component_type, "component_name": component.name}
    own = [{**owner, **body} for body in component.serialize_parameters("json")]
    yield from build_version_to_write({"parameters": own}).document["parameters"]
    for identity in sorted(put.kept_series):
        yield {**by_identity[identity], **owner}


def holds_changes(change: ComponentsChange | None) -> bool:
    return change is not None and bool(
        change.removed_components
        or change.put_components
        or change.network_description is not None
        or change.constraints is not None
    )


def build_replaced_series(change: ComponentsChange | None) -> frozenset[SeriesIdentity]:
    if change is None:
        return frozenset()
    return frozenset(
        SeriesIdentity(put.component.component_type, put.component.name, attribute)
        for put in change.put_components
        for attribute in put.replaced_series
    )


def list_renamed_series(change: ComponentsChange) -> dict[SeriesIdentity, SeriesIdentity]:
    """Each kept series that takes another component's rows, by the identity it takes."""
    renamed: dict[SeriesIdentity, SeriesIdentity] = {}
    for put in change.put_components:
        for source in put.kept_series:
            target = source._replace(component_name=put.component.name)
            if target != source:
                renamed[target] = source
    return renamed


def is_kept_in_place(
    parent_parameters: Iterable[Mapping[str, Any]],
    written: Mapping[str, Any],
    change: ComponentsChange,
) -> bool:
    """Whether ``written`` can hold the parent's partitions as they are: no series it holds
    in parquet takes another series' rows, and it drops no series from a partition it still
    names. A partition is named by any parameter of its pair, as ``parse_partition_pairs``
    names the partitions that a write keeps.

    ``parent_parameters`` are the parent's parameters without its results, which is all of
    the parent this reads.
    """
    held = _list_parquet_series_of(parent_parameters)
    if any(source in held for source in list_renamed_series(change).values()):
        return False
    kept = _list_parquet_series(written)
    if not kept <= held:
        return False
    named = parse_partition_pairs(dict(written))
    return not any(
        (identity.component_type, identity.attribute) in named for identity in held - kept
    )


def _list_parquet_series(document: Mapping[str, Any]) -> set[SeriesIdentity]:
    return _list_parquet_series_of(document.get("parameters") or [])


def _list_parquet_series_of(parameters: Iterable[Mapping[str, Any]]) -> set[SeriesIdentity]:
    return {
        _build_identity(parameter) for parameter in parameters if parameter.get("form") == _PARQUET
    }


def _list_identities(parameters: Iterable[Mapping[str, Any]]) -> Iterator[SeriesIdentity]:
    for parameter in parameters:
        if is_a_series(parameter):
            yield _build_identity(parameter)


def _build_body_key(body: Mapping[str, Any]) -> ComponentKey:
    return ComponentKey(name=body["name"], component_type=body["component_type"])


def _build_parameter_key(parameter: Mapping[str, Any]) -> ComponentKey:
    return ComponentKey(
        name=parameter["component_name"], component_type=parameter["component_type"]
    )


def _build_parameter_sort_key(parameter: Mapping[str, Any]) -> tuple[ComponentKey, str]:
    return _build_parameter_key(parameter), str(parameter["attribute"])


def _build_identity(parameter: Mapping[str, Any]) -> SeriesIdentity:
    return SeriesIdentity(
        str(parameter.get("component_type", "")),
        str(parameter.get("component_name", "")),
        str(parameter.get("attribute", "")),
    )
