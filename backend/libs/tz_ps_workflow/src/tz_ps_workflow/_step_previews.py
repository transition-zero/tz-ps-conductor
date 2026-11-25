from __future__ import annotations

from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass
from enum import Enum
from typing import Any, Final

from pydantic import BaseModel, JsonValue, TypeAdapter
from tz_ps_models import (
    PREVIEW_ROW_LIMIT,
    ComponentModel,
    ObjectKey,
    Parameter,
    PreviewTable,
    StepPreview,
    ValueKind,
)
from tz_ps_models.float_array import serialize_json_number, serialize_json_numbers
from tz_ps_ports import ObjectNotFoundError, ObjectStore

from tz_ps_conductor import Network
from tz_ps_workflow._step_objects import build_step_prefix
from tz_ps_workflow.errors import StepPreviewNotFoundError

_PREVIEW_FILE: Final = "preview.json"

_NAME_COLUMN: Final = "name"

_TIMESTEP_COLUMN: Final = "timestep"

_ANY: Final[TypeAdapter[Any]] = TypeAdapter(Any)


class StepPreviews:
    """The preview of each step of one run, at
    ``workflow-run/<run_id>/<step key>/preview.json``. A step id holds no ``.``, so no step
    can take that key."""

    def __init__(self, run_id: str, object_store: ObjectStore) -> None:
        self._run_id = run_id
        self._object_store = object_store

    def write_preview(self, step_key: str, output: object) -> None:
        preview = build_step_preview(step_key, output)
        with self._object_store.open_for_write(self._build_key(step_key)) as stream:
            stream.write(preview.model_dump_json().encode("utf-8"))

    def read_preview(self, step_key: str) -> StepPreview:
        """Raises ``StepPreviewNotFoundError`` when the step wrote no preview."""
        try:
            stream = self._object_store.open_for_read_seekable(self._build_key(step_key))
        except ObjectNotFoundError:
            raise _build_not_found_error(step_key) from None
        with stream:
            return StepPreview.model_validate_json(stream.read())

    def _build_key(self, step_key: str) -> ObjectKey:
        return ObjectKey(f"{build_step_prefix(self._run_id, step_key)}/{_PREVIEW_FILE}")


def build_step_preview(step_key: str, output: object) -> StepPreview:
    cut = _build_cut_value(output)
    found = list(_iterate_networks(output, ""))
    tables = tuple(
        table
        for path, network in found
        for table in _build_network_tables(network, f"{path}." if len(found) > 1 else "")
    )
    return StepPreview(step_key=step_key, value=cut.value, is_cut=cut.is_cut, tables=tables)


def _build_not_found_error(step_key: str) -> StepPreviewNotFoundError:
    return StepPreviewNotFoundError(
        f"the preview of the step {step_key!r} is absent: the step did not run, it failed, or "
        "it answered nothing"
    )


def _iterate_networks(value: object, path: str) -> Iterator[tuple[str, Network]]:
    """Each ``Network`` in the output, with the field path that holds it."""
    if isinstance(value, Network):
        yield path, value
    elif isinstance(value, BaseModel):
        for name in type(value).model_fields:
            yield from _iterate_networks(getattr(value, name), f"{path}.{name}".lstrip("."))


@dataclass(frozen=True)
class _Cut:
    value: JsonValue
    is_cut: bool


def _build_cut_value(value: object) -> _Cut:
    if isinstance(value, Network):
        return _Cut(None, False)
    if isinstance(value, BaseModel):
        return _build_cut_fields(value)
    return _build_cut_plain(value)


def _build_cut_fields(model: BaseModel) -> _Cut:
    """A ``Network`` field is in ``tables`` instead, so it is left out here."""
    cuts = {
        name: _build_cut_value(getattr(model, name))
        for name in type(model).model_fields
        if not isinstance(getattr(model, name), Network)
    }
    values: JsonValue = {name: cut.value for name, cut in cuts.items()}
    return _Cut(values, any(cut.is_cut for cut in cuts.values()))


def _build_cut_plain(value: object) -> _Cut:
    if isinstance(value, Enum):
        # An Enum member holds any plain value, and the cut applies to that value.
        return _build_cut_plain(value.value)
    if isinstance(value, Mapping):
        return _build_cut_entries({str(key): held for key, held in value.items()})
    if isinstance(value, tuple | list):
        return _build_cut_sequence(value)
    return _Cut(_serialize_cell(value), False)


def _build_cut_entries(entries: Mapping[str, object]) -> _Cut:
    kept = {key: _build_cut_plain(held) for key, held in list(entries.items())[:PREVIEW_ROW_LIMIT]}
    values: JsonValue = {key: cut.value for key, cut in kept.items()}
    is_cut = len(entries) > PREVIEW_ROW_LIMIT or any(cut.is_cut for cut in kept.values())
    return _Cut(values, is_cut)


def _build_cut_sequence(held: Sequence[object]) -> _Cut:
    kept = [_build_cut_plain(item) for item in held[:PREVIEW_ROW_LIMIT]]
    values: JsonValue = [cut.value for cut in kept]
    is_cut = len(held) > PREVIEW_ROW_LIMIT or any(cut.is_cut for cut in kept)
    return _Cut(values, is_cut)


def _serialize_cell(value: object) -> JsonValue:
    """A ``bool`` goes first, because it is also an ``int``, and a float before the dump,
    because pydantic writes a number that is not finite as ``null``."""
    if isinstance(value, bool):
        return value
    if isinstance(value, float):
        spelled: JsonValue = serialize_json_number(value)  # type: ignore[assignment]
        return spelled
    dumped: JsonValue = _ANY.dump_python(value, mode="json")
    return dumped


def _build_network_tables(network: Network, prefix: str) -> Iterator[PreviewTable]:
    timesteps = network.model.timesteps
    for component_type, held in _build_components_by_type(network).items():
        kept = held[:PREVIEW_ROW_LIMIT]
        yield _build_component_table(f"{prefix}{component_type}", kept, len(held))
        for attribute in _list_series_attributes(held):
            yield _build_series_table(f"{prefix}{component_type}", attribute, held, timesteps)


def _build_components_by_type(network: Network) -> dict[str, list[ComponentModel]]:
    """By the type's first appearance, and each type's components by name, as
    ``GET …/components`` lists them."""
    grouped: dict[str, list[ComponentModel]] = {}
    for component in network.components:
        grouped.setdefault(component.component_type, []).append(component)
    return {
        component_type: sorted(held, key=lambda component: component.name)
        for component_type, held in grouped.items()
    }


def _build_component_table(
    name: str, components: Sequence[ComponentModel], row_count: int
) -> PreviewTable:
    cells = [_build_static_cells(component) for component in components]
    columns = (_NAME_COLUMN, *_list_column_names(cells))
    rows = tuple(
        tuple(row.get(column) for column in columns)
        for component, row in zip(components, cells, strict=True)
    )
    return PreviewTable(name=name, columns=columns, rows=rows, row_count=row_count)


def _list_column_names(cells: Sequence[Mapping[str, JsonValue]]) -> list[str]:
    """In the order the components hold them, so a preview reads as the network does."""
    names: dict[str, None] = {}
    for row in cells:
        names.update(dict.fromkeys(row))
    names.pop(_NAME_COLUMN, None)
    return list(names)


def _build_static_cells(component: ComponentModel) -> dict[str, JsonValue]:
    """A series is in a table of its own, so it is not a cell here. The name goes in last,
    because a file may carry an unmapped column called ``name`` and the row is named for
    the component, not for that column."""
    held: dict[str, JsonValue] = {}
    for name, value in {**component.unmapped, **component.metadata}.items():
        held[name] = _serialize_cell(value)
    for parameter in component.parameters:
        if parameter.value_kind is not ValueKind.SERIES:
            held[parameter.attribute] = _build_static_cell(parameter)
    return {**held, _NAME_COLUMN: component.name}


def _build_static_cell(parameter: Parameter) -> JsonValue:
    if parameter.value_kind is ValueKind.CURVE:
        x_values = serialize_json_numbers(parameter.x_values)
        values = serialize_json_numbers(parameter.values)
        return [list(pair) for pair in zip(x_values, values, strict=True)]
    return serialize_json_numbers(parameter.values)[0]


def _list_series_attributes(components: Sequence[ComponentModel]) -> list[str]:
    names: dict[str, None] = {}
    for component in components:
        for parameter in component.parameters:
            if parameter.value_kind is ValueKind.SERIES:
                names[parameter.attribute] = None
    return list(names)


def _build_series_table(
    component_type: str,
    attribute: str,
    components: Sequence[ComponentModel],
    timesteps: Sequence[str],
) -> PreviewTable:
    """Its columns are every component of the type, and its rows are the first
    ``PREVIEW_ROW_LIMIT`` timesteps; decision 2 of
    ``docs/specs/2026-11-03-workflow-step-previews-design.md``."""
    held = [_find_series(component, attribute) for component in components]
    row_count = max((series.length for series in held if series is not None), default=0)
    rows = tuple(
        (_build_timestep_label(timesteps, index), *(_find_cell(series, index) for series in held))
        for index in range(min(row_count, PREVIEW_ROW_LIMIT))
    )
    columns = (_TIMESTEP_COLUMN, *(component.name for component in components))
    name = f"{component_type}.{attribute}"
    return PreviewTable(name=name, columns=columns, rows=rows, row_count=row_count)


@dataclass(frozen=True)
class _Series:
    """``length`` counts the whole series, and ``kept`` holds only the values a preview
    shows."""

    length: int
    kept: list[float | str]


def _find_series(component: ComponentModel, attribute: str) -> _Series | None:
    for parameter in component.parameters:
        if parameter.attribute == attribute and parameter.value_kind is ValueKind.SERIES:
            return _Series(
                length=len(parameter.values),
                kept=serialize_json_numbers(parameter.values[:PREVIEW_ROW_LIMIT]),
            )
    return None


def _find_cell(series: _Series | None, index: int) -> JsonValue:
    if series is None or index >= len(series.kept):
        return None
    return series.kept[index]


def _build_timestep_label(timesteps: Sequence[str], index: int) -> str:
    """A step's output is not validated against its time axis, so a series can be longer
    than the axis."""
    return timesteps[index] if index < len(timesteps) else str(index)
