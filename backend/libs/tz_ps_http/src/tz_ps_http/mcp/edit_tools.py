from __future__ import annotations

import json
from collections import Counter
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Annotated, Any, NotRequired, TypedDict, cast

from mcp.server import MCPServer
from mcp.server.mcpserver import Context
from pydantic import Field
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    CustomConstraint,
    ValueKind,
    VersionId,
    VersionInfo,
)

from tz_ps_conductor import Project
from tz_ps_conductor.component_csv_file import read_component_csv
from tz_ps_conductor.component_edits import ComponentEdit, ComponentEditKind
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_http import schemas
from tz_ps_http.component_checks import (
    get_held_component,
    list_numbers_json_cannot_carry,
    validate_component_name,
    validate_no_series,
)
from tz_ps_http.constraint_check_bodies import build_constraint_check_body
from tz_ps_http.mcp.errors import (
    ComponentNamedTwiceError,
    ConstraintNamedTwiceError,
    ConstraintToRemoveNotFoundError,
    NoComponentsGivenError,
    UncopiedValueError,
    UnknownComponentFileTypeError,
)
from tz_ps_http.mcp.paths import validate_path_in_folder
from tz_ps_http.mcp.tool_support import (
    CREATES,
    REMOVES,
    REPLACES,
    SavedVersion,
    build_saved_version,
    build_version_description,
    get_declared_type,
    raise_refusals_as_tool_errors,
    validate_current_version,
)
from tz_ps_http.schemas import VersionTitle

_EXPRESSION_DESCRIPTION = (
    "conductor://frameworks/<framework>/expressions holds the grammar and examples; "
    "check a list with dry_run before you save it."
)


class ComponentToAdd(TypedDict):
    type: str
    name: str
    attributes: NotRequired[dict[str, Any]]


class ComponentFileToRead(TypedDict):
    path: str
    type: str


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
    warnings: list[str]


class NamedComponent(TypedDict):
    type: str
    name: str


SeriesValues = list[Any] | None
SeriesPatch = dict[str, dict[str, dict[str, SeriesValues]]]
_IDENTITY_FIELDS = frozenset({"name", "component_type"})
_COMPONENT_FILE_EXTENSION = ".csv"


class ConstraintToWrite(TypedDict):
    name: str
    expression: Annotated[str, Field(description=_EXPRESSION_DESCRIPTION)]
    description: NotRequired[str]


class CheckedConstraints(SavedVersion):
    """``checked`` is answered by a dry run alone, one entry for each constraint the edit
    would leave, in order."""

    checked: NotRequired[list[schemas.CheckedConstraint]]


class SlicedVersion(SavedVersion):
    warnings: list[str]


def add_edit_tools(server: MCPServer, import_folder: Path) -> None:
    @server.tool(annotations=CREATES)
    def add_components(
        ctx: Context,
        project: str,
        network: str,
        expected_version_id: str,
        components: list[ComponentToAdd] | None = None,
        files: list[ComponentFileToRead] | None = None,
        title: VersionTitle | None = None,
        description: str = "",
    ) -> SavedVersion:
        """Add a batch of components to a network, saved as one version.

        Give ``components``, ``files`` or both; every component they name is added
        together.

        Each ``components`` entry names its ``type`` (the type's name or its plural URL
        token, as the component-types resource lists both), a ``name`` free in that type,
        and the static ``attributes`` to set.

        A file keeps the values out of the conversation, so prefer one for more than a few
        components: write it with a script when you can run one, or pass the user's own file
        as it stands when it already has this shape; otherwise send components inline. Each
        ``files`` entry names a ``path`` to a ``.csv`` file in the import folder and the
        ``type`` of every component in it. The file has a ``name`` column and a column for
        each attribute to set, headed by the attribute's exact name, with one row for each
        component. A blank cell leaves its attribute unset, and a blank row is passed over.
        A cell is read as its attribute's own type: a bool is ``true`` or ``false``, an int
        a whole number, a float a number, and NaN or an infinity only where the attribute
        takes one. A comma, semicolon, tab or pipe splits the file, which its first lines
        show, and a semicolon file takes a decimal comma. From pandas, write an int
        attribute as whole numbers (``astype("Int64")`` before ``to_csv``), since a column
        with a blank is written as floats such as ``2030.0``, which an int attribute
        refuses, and pass ``index=False`` when ``name`` is already a column, or
        ``index_label="name"`` when the names are the index. A cell that holds a series or
        a curve is refused.

        A series goes through write_series once the component exists. A name repeated
        within the same type, in one list or across ``components`` and ``files``, is
        refused; a Bus and a Generator may share a name. A refusal of any
        component or row writes none of them. A type the UI keeps under Show advanced types
        is one to confirm with the user first when they may have meant a field of a type it
        lists by default.
        ``title`` and ``description`` name the version in the history.
        """
        with raise_refusals_as_tool_errors():
            if not components and not files:
                raise NoComponentsGivenError
            located = _validate_component_files(files or [], import_folder)
            owner = Project.get(project)
            before = validate_current_version(owner, network, expected_version_id)
            history = owner.list_versions(network)
            record = owner.get_network_record(network, version_id=before)
            spellings = ComponentTypeSpellings.build_for_framework(record.framework_name)
            edits = [_build_create(spellings, component) for component in components or []]
            for entry, path in located:
                edits.extend(_read_component_file(spellings, entry["type"], path))
            if not edits:
                raise NoComponentsGivenError
            saved = owner.update_components_from_edits(
                network,
                edits,
                title=title or f"add {len(edits)} component(s)",
                description=build_version_description(ctx, description),
                expected_version_id=before,
            )
        return build_saved_version(owner, network, saved.version, before, history)

    @server.tool(annotations=REPLACES)
    def update_components(
        ctx: Context,
        project: str,
        network: str,
        expected_version_id: str,
        components: list[ComponentToUpdate],
        title: VersionTitle | None = None,
        description: str = "",
    ) -> SavedVersion:
        """Change a batch of components a network holds, saved as one version.

        Each entry names the component's ``type`` and ``name``, the static ``attributes``
        to set, and the attributes to ``clear`` back to the framework's default. A
        ``name`` among the attributes renames the component. A series goes through
        write_series. A refusal of any entry writes none of them, and a batch that changes
        nothing writes no version. When the user may mean a field of a type the UI lists
        by default or one under Show advanced types, as list_components' ``advanced`` says,
        ask which before writing.
        ``title`` and ``description`` name the version in the history.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            before = validate_current_version(owner, network, expected_version_id)
            history = owner.list_versions(network)
            spellings = _build_spellings(owner, network, before)
            saved = owner.update_components_from_edits(
                network,
                [_build_update(spellings, component) for component in components],
                title=title or f"update {len(components)} component(s)",
                description=build_version_description(ctx, description),
                expected_version_id=before,
            )
        return build_saved_version(owner, network, saved.version, before, history)

    @server.tool(annotations=REMOVES)
    def remove_components(
        ctx: Context,
        project: str,
        network: str,
        expected_version_id: str,
        components: list[ComponentToRemove],
        cascade: bool = False,
        title: VersionTitle | None = None,
        description: str = "",
    ) -> RemovedComponents:
        """Remove a batch of components from a network, saved as one version.

        A component another one requires, such as the bus a load names, is refused unless
        the batch removes that one too, or ``cascade`` is true, which also removes every
        component that requires it. An entry an earlier entry's cascade already took out
        is passed over; one the network did not hold, or one named twice without
        ``cascade``, is refused. ``removed`` lists every component taken out, once, and
        ``warnings`` each advisory reference the removal leaves naming nothing.
        ``title`` and ``description`` name the version in the history.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            before = validate_current_version(owner, network, expected_version_id)
            history = owner.list_versions(network)
            spellings = _build_spellings(owner, network, before)
            edits = [
                ComponentEdit(
                    kind=ComponentEditKind.DELETE,
                    component_type=get_declared_type(spellings, component["type"]).name,
                    name=component["name"],
                    removes_dependents=cascade,
                )
                for component in components
            ]
            if not cascade:
                _validate_each_component_is_named_once(edits)
            outcome = owner.update_components_from_edits(
                network,
                edits,
                title=title or f"remove {len(components)} component(s)",
                description=build_version_description(ctx, description),
                expected_version_id=before,
            )
        return {
            **build_saved_version(owner, network, outcome.version, before, history),
            "removed": [
                {
                    "type": spellings.get_declared_type(gone.component_type).url_token,
                    "name": gone.name,
                }
                for gone in outcome.removed
            ],
            "warnings": [f"{warning.location}: {warning.message}" for warning in outcome.warnings],
        }

    @server.tool(annotations=REPLACES)
    def slice_timesteps(
        ctx: Context,
        project: str,
        network: str,
        expected_version_id: str,
        keep: list[str],
        title: VersionTitle | None = None,
        description: str = "",
    ) -> SlicedVersion:
        """Keep only the timesteps labelled ``keep``, in axis order, cutting every series
        and snapshot weighting to them, as one new version with no results. Keeping every
        label writes nothing. ``warnings`` says what the version holds that a solve may
        not expect, a custom constraint's warning on the kept timesteps included. A custom
        constraint that the kept timesteps break refuses the slice.
        ``title`` and ``description`` name the version in the history.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            before = validate_current_version(owner, network, expected_version_id)
            history = owner.list_versions(network)
            sliced = owner.slice_timesteps(
                network,
                keep,
                title=title or "slice timesteps",
                description=build_version_description(ctx, description),
                expected_version_id=before,
            )
        found = (sliced.part_year_investment, sliced.unscaled_investment, sliced.gaps)
        return {
            **build_saved_version(owner, network, sliced.version, before, history),
            "warnings": [
                *(warning.message for warning in found if warning is not None),
                *(f"`{held.name}`: {held.message}" for held in sliced.constraint_warnings),
            ],
        }

    @server.tool(annotations=REPLACES)
    def update_constraints(
        ctx: Context,
        project: str,
        network: str,
        expected_version_id: str,
        set: list[ConstraintToWrite] | None = None,
        remove: list[str] | None = None,
        title: VersionTitle | None = None,
        description: str = "",
        dry_run: bool = False,
    ) -> CheckedConstraints:
        """Change the network's custom constraints by name, as one new version with no
        results. Each entry of ``set`` adds a constraint, or replaces the one of that
        name where it stands; ``remove`` names the constraints to take out. A constraint
        that neither names stays as it is, so send only what changes. Omit ``description``
        to keep the held description, or give ``""`` to clear it.

        A name the network does not hold is refused in ``remove``, and so is a name sent
        twice across ``set`` and ``remove``. A refusal writes nothing, and a call that
        changes nothing writes no version. list_constraints reads the constraints.
        ``title`` and ``description`` name the version in the history.

        ``dry_run`` checks the list the edit would leave as a save would, writes nothing,
        and answers in ``checked`` each constraint's errors and warnings with their
        positions, and how many components each quantity matches.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            before = validate_current_version(owner, network, expected_version_id)
            history = owner.list_versions(network)
            record = owner.get_network_record(network, version_id=before)
            after = _build_constraints_after_edit(
                network, record.constraints, set or [], remove or []
            )
            if dry_run:
                check = owner.check_constraints(network, after, version_id=before)
                return {
                    **build_saved_version(owner, network, record.version, before, history),
                    "checked": build_constraint_check_body(after, check).constraints,
                }
            saved = owner.update_constraints(
                network,
                after,
                title=title or "update constraints",
                description=build_version_description(ctx, description),
                expected_version_id=before,
            )
        return cast(CheckedConstraints, build_saved_version(owner, network, saved, before, history))

    @server.tool(annotations=REPLACES)
    def copy_component_values(
        ctx: Context,
        project: str,
        network: str,
        expected_version_id: str,
        source: NamedComponent,
        targets: list[NamedComponent],
        attributes: list[str],
        title: VersionTitle | None = None,
        description: str = "",
    ) -> SavedVersion:
        """Copy the values ``attributes`` name from ``source`` onto each of ``targets``,
        static values and series alike, as one new version. The server copies them, so
        no value passes through the call. An attribute ``source`` leaves unset is cleared
        on each target, and a target's series is replaced by the source's constant or
        series. A curve, a ``name`` and an attribute a target's type does not declare are
        refused, and a refusal writes nothing.
        ``title`` and ``description`` name the version in the history.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            before = validate_current_version(owner, network, expected_version_id)
            history = owner.list_versions(network)
            held = owner.get_network_without_series_values(network, version_id=before)
            spellings = ComponentTypeSpellings.build_for_framework(held.framework_name)
            copied = get_held_component(
                held, get_declared_type(spellings, source["type"]), source["name"]
            )
            series = _read_held_series(owner, network, before, spellings, copied, attributes)
            patch: SeriesPatch = {}
            edits = [
                _build_copy(
                    get_held_component(
                        held, get_declared_type(spellings, target["type"]), target["name"]
                    ),
                    get_declared_type(spellings, target["type"]),
                    copied,
                    attributes,
                    series,
                    patch,
                )
                for target in targets
            ]
            title = title or f"copy {len(attributes)} value(s) from {copied.name}"
            saved: VersionInfo
            if not patch:
                saved = owner.update_components_from_edits(
                    network,
                    edits,
                    title=title,
                    description=build_version_description(ctx, description),
                    expected_version_id=before,
                ).version
            else:
                applied = owner.build_components_change_from_edits(
                    network, edits, defers_held_series=True
                )
                saved = owner.write_series(
                    network,
                    patch,
                    title=title,
                    description=build_version_description(ctx, description),
                    expected_version_id=before,
                    base_version_id=applied.read_version_id,
                    components_change=applied.change,
                    prepare_change=applied.prepare_series_change,
                ).version
        return build_saved_version(owner, network, saved, before, history)


def _validate_each_component_is_named_once(edits: Sequence[ComponentEdit]) -> None:
    """Without this the second removal of a component answers that the network holds no
    such component."""
    seen: set[tuple[str, str]] = set()
    for edit in edits:
        named = (edit.component_type, edit.name)
        if named in seen:
            raise ComponentNamedTwiceError(*named)
        seen.add(named)


def _build_constraints_after_edit(
    network: str,
    held: Sequence[CustomConstraint],
    to_set: Sequence[ConstraintToWrite],
    to_remove: Sequence[str],
) -> list[CustomConstraint]:
    """Names are compared ignoring case, as ``validate_distinct_constraint_names`` does."""
    descriptions = {constraint.name.lower(): constraint.description for constraint in held}
    written = [
        CustomConstraint.model_validate(
            {"description": descriptions.get(constraint["name"].lower(), ""), **constraint}
        )
        for constraint in to_set
    ]
    named = [*(constraint.name for constraint in written), *to_remove]
    name_counts = Counter(name.lower() for name in named)
    for name in named:
        if name_counts[name.lower()] > 1:
            raise ConstraintNamedTwiceError(name)
    held_names = [constraint.name for constraint in held]
    for name in to_remove:
        if name.lower() not in descriptions:
            raise ConstraintToRemoveNotFoundError(network, name, held_names)
    removed = {name.lower() for name in to_remove}
    by_name = {constraint.name.lower(): constraint for constraint in written}
    kept = [by_name.pop(constraint.name.lower(), constraint) for constraint in held]
    return [constraint for constraint in kept if constraint.name.lower() not in removed] + list(
        by_name.values()
    )


def _build_spellings(owner: Project, network: str, version_id: VersionId) -> ComponentTypeSpellings:
    record = owner.get_network_record(network, version_id=version_id)
    return ComponentTypeSpellings.build_for_framework(record.framework_name)


def _build_create(spellings: ComponentTypeSpellings, component: ComponentToAdd) -> ComponentEdit:
    declared = get_declared_type(spellings, component["type"])
    name = component["name"]
    attributes = component.get("attributes", {})
    validate_component_name(name)
    validate_no_series(attributes, f"{declared.name} {name!r}")
    return ComponentEdit(
        kind=ComponentEditKind.CREATE,
        component_type=declared.name,
        name=name,
        attributes=attributes,
        refused_attributes=tuple(list_numbers_json_cannot_carry(attributes)),
    )


def _validate_component_files(
    files: list[ComponentFileToRead], folder: Path
) -> list[tuple[ComponentFileToRead, Path]]:
    """A link is judged by its target's extension."""
    located = []
    for entry in files:
        path = validate_path_in_folder(entry["path"], folder)
        if path.suffix.lower() != _COMPONENT_FILE_EXTENSION:
            raise UnknownComponentFileTypeError(path, _COMPONENT_FILE_EXTENSION)
        located.append((entry, path))
    return located


def _read_component_file(
    spellings: ComponentTypeSpellings, type_name: str, path: Path
) -> list[ComponentEdit]:
    edits = read_component_csv(path, get_declared_type(spellings, type_name))
    for edit in edits:
        validate_component_name(edit.name)
    return edits


def _build_update(spellings: ComponentTypeSpellings, component: ComponentToUpdate) -> ComponentEdit:
    declared = get_declared_type(spellings, component["type"])
    attributes = dict(component.get("attributes", {}))
    new_name = attributes.pop("name", None)
    if new_name is not None:
        validate_component_name(new_name)
    validate_no_series(attributes, f"{declared.name} {component['name']!r}")
    return ComponentEdit(
        kind=ComponentEditKind.UPDATE,
        component_type=declared.name,
        name=component["name"],
        attributes={**attributes, **dict.fromkeys(component.get("clear", []))},
        new_name=new_name,
        refused_attributes=tuple(list_numbers_json_cannot_carry(attributes)),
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


def _build_copy(
    target: ComponentModel,
    declared: ComponentType,
    copied: ComponentModel,
    attributes: list[str],
    series: Mapping[str, SeriesValues],
    patch: SeriesPatch,
) -> ComponentEdit:
    """The edit that copies ``attributes`` onto ``target``. A series goes into ``patch``,
    as does the removal of a series ``target`` holds where the copy sets a static value."""
    body = copied.serialize_write_body()
    values: dict[str, Any] = {}
    for attribute in attributes:
        if attribute in _IDENTITY_FIELDS:
            raise UncopiedValueError(attribute, "it is the component's identity")
        if declared.find_parameter_type(attribute) is None:
            raise UncopiedValueError(attribute, f"{declared.name} declares no such attribute")
        written = patch.setdefault(declared.url_token, {})
        if attribute in series:
            written.setdefault(attribute, {})[target.name] = series[attribute]
            continue
        value = _find_static_value(copied, body, attribute)
        if isinstance(value, Mapping):
            raise UncopiedValueError(attribute, "it holds a curve")
        values[attribute] = value
        if _holds_series(target, attribute):
            written.setdefault(attribute, {})[target.name] = None
    if not patch.get(declared.url_token):
        patch.pop(declared.url_token, None)
    return ComponentEdit(
        kind=ComponentEditKind.UPDATE,
        component_type=declared.name,
        name=target.name,
        attributes=values,
        refused_attributes=tuple(list_numbers_json_cannot_carry(values)),
    )


def _find_static_value(copied: ComponentModel, body: Mapping[str, Any], attribute: str) -> Any:
    """A constant held as a parameter is not in the write body."""
    parameter = copied.find_parameter(attribute)
    if parameter is not None and parameter.value_kind is ValueKind.CONSTANT:
        return float(parameter.values[0])
    return body.get(attribute)
