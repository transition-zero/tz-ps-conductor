"""What a document must hold for Composer to import it, checked before anything is built."""

from __future__ import annotations

import importlib
import re
from collections import Counter
from collections.abc import Mapping
from functools import cache
from typing import Any, Final

from pydantic import BaseModel, ValidationError
from tz_ps_models.time_axis import parse_fixed_duration
from tz_ps_ports import LoadFailureReason, NetworkLoadError
from tz_ps_sienna.component_types import SERIES_FAMILY
from tz_ps_sienna.registry import list_modelled_types
from tz_ps_sienna.series import build_series_name, list_modelled_series_rows

_SERIES_MEMBER: Final = re.compile(SERIES_FAMILY.pattern)


def validate_modelled_components(raw: Mapping[str, Any]) -> None:
    """Each component of a modelled type must be one ``power-openapi-models`` reads: one it
    cannot read is refused rather than carried."""
    modelled = list_modelled_types()
    for component_type, records in raw.get("components", {}).items():
        if component_type not in modelled:
            continue
        model = _find_model(component_type, modelled[component_type]["groups"][0])
        for record in records:
            try:
                model.model_validate(record)
            except ValidationError as error:
                raise NetworkLoadError(
                    LoadFailureReason.UNREADABLE_CONTENT,
                    f"{component_type} {_build_label(record)} is not one the Sienna models read: "
                    f"{build_validation_error_text(error)}",
                ) from error


def validate_unique_names(raw: Mapping[str, Any]) -> None:
    """Composer identifies a component by its name within its type."""
    modelled = list_modelled_types()
    for component_type, records in raw.get("components", {}).items():
        if component_type not in modelled:
            continue
        counts = Counter(record.get("name") for record in records if "name" in record)
        repeated = sorted(str(name) for name, count in counts.items() if count > 1)
        if repeated:
            raise NetworkLoadError(
                LoadFailureReason.UNREADABLE_CONTENT,
                f"duplicate-component-name: the document holds more than one {component_type} "
                f"named {', '.join(repr(name) for name in repeated)}",
            )


def validate_time_axes(raw: Mapping[str, Any]) -> None:
    """Every modelled series is on one regular axis, which becomes the network's. A carried
    series takes no part."""
    rows = list_modelled_series_rows(raw)
    if not rows:
        return
    owners = _find_owner_names(raw)
    for row in rows:
        _validate_series(row, owners)
    _validate_one_series_per_name(rows, owners)
    first, *others = rows
    disagreeing = [row for row in others if _find_axis(row) != _find_axis(first)]
    if disagreeing:
        described = ", and ".join(_build_axis_text(row, owners) for row in [first, *disagreeing])
        raise NetworkLoadError(
            LoadFailureReason.UNREADABLE_CONTENT,
            f"mixed-time-axes: the modelled series are not on one time axis: {described}",
        )


def _validate_series(row: Mapping[str, Any], owners: Mapping[int, str]) -> None:
    """A series is held as ``series[name=<series>]``, and its steps last its resolution."""
    if _SERIES_MEMBER.fullmatch(build_series_name(str(row.get("name")))) is None:
        raise NetworkLoadError(
            LoadFailureReason.UNREADABLE_CONTENT,
            f"{row.get('owner_type')} {owners.get(row['owner_id'])} has a series named "
            f"{row.get('name')!r}, and a series name holds no '[', ']', ',', '=' or whitespace",
        )
    resolution = str(row.get("resolution"))
    if parse_fixed_duration(resolution) is None:
        raise NetworkLoadError(
            LoadFailureReason.UNREADABLE_CONTENT,
            f"unsupported-resolution: {_build_axis_text(row, owners)}, and {resolution!r} is not a "
            "fixed duration of days, hours, minutes and seconds",
        )


def _validate_one_series_per_name(rows: list[Mapping[str, Any]], owners: Mapping[int, str]) -> None:
    """A component holds one series per name, so two that differ only by their features
    could not both be held."""
    counts = Counter((row["owner_id"], row.get("name")) for row in rows)
    repeated = sorted((key for key, count in counts.items() if count > 1), key=str)
    if repeated:
        owner_id, name = repeated[0]
        raise NetworkLoadError(
            LoadFailureReason.UNREADABLE_CONTENT,
            f"{owners.get(owner_id, f'id {owner_id}')} has more than one SingleTimeSeries "
            f"named {name!r}, and a component holds one series per name",
        )


def _find_axis(row: Mapping[str, Any]) -> tuple[object, object, object]:
    return row.get("initial_timestamp"), row.get("resolution"), row.get("length")


def _build_axis_text(row: Mapping[str, Any], owners: Mapping[int, str]) -> str:
    start, resolution, length = _find_axis(row)
    owner = owners.get(row["owner_id"], f"id {row['owner_id']}")
    return (
        f"{row.get('owner_type')} {owner} {row.get('name')} runs {length} steps of "
        f"{resolution} from {start}"
    )


def _find_owner_names(raw: Mapping[str, Any]) -> dict[int, str]:
    return {
        record["id"]: str(record.get("name", f"id {record['id']}"))
        for records in raw.get("components", {}).values()
        for record in records
        if isinstance(record.get("id"), int)
    }


def build_validation_error_text(error: ValidationError) -> str:
    first = error.errors()[0]
    return f"{'.'.join(str(part) for part in first['loc'])}: {first['msg']}"


@cache
def _find_model(component_type: str, group: str) -> type[BaseModel]:
    found: type[BaseModel] = getattr(
        importlib.import_module(f"power_openapi_models.{group}.models"), component_type
    )
    return found


def _build_label(record: Mapping[str, Any]) -> str:
    name = record.get("name")
    return repr(name) if isinstance(name, str) else f"id {record.get('id')!r}"
