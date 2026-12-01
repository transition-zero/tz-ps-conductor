from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any, NotRequired, TypedDict

from mcp.server import MCPServer
from mcp.server.mcpserver import Context
from tz_ps_models import ComponentModel, ComponentType, CustomConstraint, ValueKind, VersionId

from tz_ps_conductor import Project
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.network_without_series_values import NetworkWithoutSeriesValues
from tz_ps_http.component_checks import (
    get_held_component,
    list_held_series_named,
    validate_component_name,
    validate_component_numbers,
    validate_no_held_series_named,
    validate_no_series,
)
from tz_ps_http.mcp.errors import UncopiedValueError
from tz_ps_http.mcp.tool_support import (
    REMOVES,
    REPLACES,
    SavedVersion,
    build_saved_version,
    build_version_note,
    get_declared_type,
    raise_refusals_as_tool_errors,
    validate_current_version,
)


class ComponentToUpdate(TypedDict):
    type: str
    name: str
    attributes: NotRequired[dict[str, Any]]
    clear: NotRequired[list[str]]


class ComponentToRemove(TypedDict):
    type: str
    name: str


class RemovedComponent(TypedDict):
    type: str
    name: str


class RemovedComponents(SavedVersion):
    removed: list[RemovedComponent]


class NamedComponent(TypedDict):
    type: str
    name: str


SeriesValues = list[Any] | None
_IDENTITY_FIELDS = frozenset({"name", "component_type"})


class ConstraintToWrite(TypedDict):
    name: str
    expression: str
    description: NotRequired[str]


class SlicedVersion(SavedVersion):
    warnings: list[str]


def add_edit_tools(server: MCPServer) -> None:
    @server.tool(annotations=REPLACES)
    def update_components(
        ctx: Context,
        project: str,
        network: str,
        expected_version_id: str,
        components: list[ComponentToUpdate],
    ) -> SavedVersion:
        """Change a batch of components a network holds, saved as one version.

        Each entry names the component's ``type`` and ``name``, the static ``attributes``
        to set, and the attributes to ``clear`` back to the framework's default. A
        ``name`` among the attributes renames the component. A series goes through
        write_series. A refusal of any entry writes none of them, and a batch that changes
        nothing writes no version. When the user may mean a field of a type the UI lists
        by default or one under Advanced fields, as list_components' ``advanced`` says,
        ask which before writing.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            before = validate_current_version(owner, network, expected_version_id)
            held = owner.get_network_without_series_values(network, version_id=before)
            spellings = ComponentTypeSpellings.build_for_framework(held.framework_name)
            for component in components:
                declared = get_declared_type(spellings, component["type"])
                attributes = component.get("attributes", {})
                current = get_held_component(held, declared, component["name"])
                if "name" in attributes:
                    validate_component_name(attributes["name"])
                validate_no_series(attributes, f"{declared.name} {current.name!r}")
                validate_no_held_series_named(
                    current.component_type,
                    current.name,
                    list_held_series_named(
                        current, {**attributes, **dict.fromkeys(component.get("clear", []))}
                    ),
                    "change or remove it with write_series",
                )
                with validate_component_numbers(held, declared, current.name, attributes):
                    held.update_component(
                        current.component_type,
                        current.name,
                        set=attributes,
                        clear=component.get("clear", []),
                    )
            saved = held.save(
                title=f"update {len(components)} component(s)",
                description=build_version_note(ctx),
                expected_version_id=before,
            )
        return build_saved_version(owner.name, network, saved.version_id, before)

    @server.tool(annotations=REMOVES)
    def remove_components(
        ctx: Context,
        project: str,
        network: str,
        expected_version_id: str,
        components: list[ComponentToRemove],
        cascade: bool = False,
    ) -> RemovedComponents:
        """Remove a batch of components from a network, saved as one version.

        A component another one requires, such as the bus a load names, is refused unless
        the batch removes that one too, or ``cascade`` is true, which also removes every
        component that requires it. An entry an earlier entry's cascade already took out
        is passed over; one the network did not hold is refused. ``removed`` lists every
        component taken out, once.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            before = validate_current_version(owner, network, expected_version_id)
            held = owner.get_network_without_series_values(network, version_id=before)
            spellings = ComponentTypeSpellings.build_for_framework(held.framework_name)
            removed: list[ComponentModel] = []
            for component in components:
                declared = get_declared_type(spellings, component["type"])
                if _is_removed_by_cascade(removed, declared, component["name"]):
                    continue
                stored = get_held_component(held, declared, component["name"])
                if cascade:
                    removed.extend(
                        held.remove_component_and_dependents(stored.component_type, stored.name)
                    )
                else:
                    removed.append(held.remove_component(stored.component_type, stored.name))
            for gone in removed:
                held.validate_no_required_referrers(gone.component_type, gone.name)
            saved = held.save(
                title=f"remove {len(removed)} component(s)",
                description=build_version_note(ctx),
                expected_version_id=before,
            )
        return {
            **build_saved_version(owner.name, network, saved.version_id, before),
            "removed": [
                {
                    "type": spellings.get_declared_type(gone.component_type).url_token,
                    "name": gone.name,
                }
                for gone in removed
            ],
        }

    @server.tool(annotations=REPLACES)
    def slice_timesteps(
        ctx: Context,
        project: str,
        network: str,
        expected_version_id: str,
        keep: list[str],
    ) -> SlicedVersion:
        """Keep only the timesteps labelled ``keep``, in axis order, cutting every series
        and snapshot weighting to them, as one new version with no results. Keeping every
        label writes nothing. ``warnings`` says what the version holds that a solve may
        not expect.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            before = validate_current_version(owner, network, expected_version_id)
            sliced = owner.slice_timesteps(
                network,
                keep,
                title="slice timesteps",
                description=build_version_note(ctx),
                expected_version_id=before,
            )
        found = sliced.part_year_investment
        return {
            **build_saved_version(owner.name, network, sliced.version.version_id, before),
            "warnings": [] if found is None else [found.message],
        }

    @server.tool(annotations=REPLACES)
    def update_constraints(
        ctx: Context,
        project: str,
        network: str,
        expected_version_id: str,
        constraints: list[ConstraintToWrite],
    ) -> SavedVersion:
        """Replace the network's whole list of custom constraints with ``constraints``, as
        one new version with no results. Send the constraints to keep as well; an empty
        list removes them all. The list the network already holds writes nothing.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            before = validate_current_version(owner, network, expected_version_id)
            saved = owner.update_constraints(
                network,
                [CustomConstraint.model_validate(constraint) for constraint in constraints],
                title="replace constraints",
                description=build_version_note(ctx),
                expected_version_id=before,
            )
        return build_saved_version(owner.name, network, saved.version_id, before)

    @server.tool(annotations=REPLACES)
    def copy_component_values(
        ctx: Context,
        project: str,
        network: str,
        expected_version_id: str,
        source: NamedComponent,
        targets: list[NamedComponent],
        attributes: list[str],
    ) -> SavedVersion:
        """Copy the values ``attributes`` name from ``source`` onto each of ``targets``,
        static values and series alike, as one new version. The server copies them, so
        no value passes through the call. An attribute ``source`` leaves unset is cleared
        on each target, and a target's series is replaced by the source's constant or
        series. A curve, a ``name`` and an attribute a target's type does not declare are
        refused, and a refusal writes nothing.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            before = validate_current_version(owner, network, expected_version_id)
            held = owner.get_network_without_series_values(network, version_id=before)
            spellings = ComponentTypeSpellings.build_for_framework(held.framework_name)
            copied = get_held_component(
                held, get_declared_type(spellings, source["type"]), source["name"]
            )
            series = _read_held_series(owner, network, before, spellings, copied, attributes)
            patch: dict[str, dict[str, dict[str, SeriesValues]]] = {}
            for target in targets:
                declared = get_declared_type(spellings, target["type"])
                _copy_onto(held, declared, target["name"], copied, attributes, series, patch)
            title = f"copy {len(attributes)} value(s) from {copied.name}"
            if not patch:
                saved = held.save(
                    title=title, description=build_version_note(ctx), expected_version_id=before
                ).version_id
            else:
                saved = owner.write_series(
                    network,
                    patch,
                    title=title,
                    description=build_version_note(ctx),
                    expected_version_id=before,
                    base_version_id=before,
                    components_change=held.build_components_change(),
                ).version.version_id
        return build_saved_version(owner.name, network, saved, before)


def _is_removed_by_cascade(
    removed: list[ComponentModel], declared: ComponentType, name: str
) -> bool:
    """A batch may name a component an earlier entry's cascade already took out."""
    return any(
        gone.name == name and gone.component_type.casefold() == declared.name.casefold()
        for gone in removed
    )


def _holds_series(component: ComponentModel, attribute: str) -> bool:
    parameter = component.find_parameter(attribute)
    return parameter is not None and parameter.value_kind is ValueKind.SERIES


def _read_held_series(
    owner: Project,
    network: str,
    version_id: VersionId,
    spellings: ComponentTypeSpellings,
    component: ComponentModel,
    attributes: list[str],
) -> dict[str, SeriesValues]:
    held = [attribute for attribute in attributes if _holds_series(component, attribute)]
    if not held:
        return {}
    token = spellings.get_declared_type(component.component_type).url_token
    read = owner.read_series(
        network,
        version_id=version_id,
        url_tokens=[token],
        attributes=held,
        component_names=[component.name],
    )
    by_attribute = json.loads(b"".join(read.iterate_json()))["series"][token]
    return {attribute: by_attribute[attribute][component.name] for attribute in held}


def _copy_onto(
    held: NetworkWithoutSeriesValues,
    declared: ComponentType,
    name: str,
    copied: ComponentModel,
    attributes: list[str],
    series: Mapping[str, SeriesValues],
    patch: dict[str, dict[str, dict[str, SeriesValues]]],
) -> None:
    target = get_held_component(held, declared, name)
    constants = copied.serialize_write_body()
    changed: dict[str, Any] = {}
    cleared: list[str] = []
    for attribute in attributes:
        if attribute in _IDENTITY_FIELDS:
            raise UncopiedValueError(attribute, "it is the component's identity")
        if attribute in series:
            patch.setdefault(declared.url_token, {}).setdefault(attribute, {})[target.name] = (
                series[attribute]
            )
            continue
        if attribute not in constants:
            cleared.append(attribute)
        elif isinstance(constants[attribute], Mapping):
            raise UncopiedValueError(attribute, "it holds a curve")
        else:
            changed[attribute] = constants[attribute]
    with validate_component_numbers(held, declared, target.name, changed):
        held.update_component(target.component_type, target.name, set=changed, clear=cleared)
