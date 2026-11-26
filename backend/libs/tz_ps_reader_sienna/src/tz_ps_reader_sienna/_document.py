from __future__ import annotations

import json
from collections.abc import Mapping
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Any, Final

from power_openapi_models.document import SchemaVersionError, read_document
from pydantic import ValidationError
from tz_ps_ports import LoadFailureReason, NetworkLoadError
from tz_ps_reader_support import as_load_failure, validate_path_is_openable

from tz_ps_reader_sienna._checks import (
    build_validation_error_text,
    validate_modelled_components,
    validate_time_axes,
    validate_unique_names,
)

SERIES_FILE: Final = "time_series_storage_file"


def load_document(path: Path) -> dict[str, Any]:
    """The document's JSON, once ``power-openapi-models`` accepts its schema version, its
    shape and each modelled component."""
    validate_path_is_openable(path)
    try:
        raw = json.loads(path.read_bytes())
    except (OSError, ValueError) as error:
        reason, detail = as_load_failure(error)
        raise NetworkLoadError(reason, detail) from error
    if not isinstance(raw, dict):
        raise NetworkLoadError(
            LoadFailureReason.UNREADABLE_CONTENT,
            f"{path} is not a Sienna system document: it is not a JSON object",
        )
    _validate_document(path)
    validate_modelled_components(raw)
    validate_unique_names(raw)
    validate_time_axes(raw)
    return raw


def find_series_file_name(raw: Mapping[str, Any]) -> str | None:
    """The basename the document gives its series file. A name that would reach another
    directory is refused before any file is opened."""
    name = raw.get(SERIES_FILE)
    if name is None:
        return None
    is_basename = (
        isinstance(name, str)
        and name not in ("", ".", "..")
        and PurePosixPath(name).name == name
        and PureWindowsPath(name).name == name
    )
    if not is_basename:
        raise NetworkLoadError(
            LoadFailureReason.UNREADABLE_CONTENT,
            f"the document's {SERIES_FILE} is {name!r}, which is not a file name alone",
        )
    return str(name)


def _validate_document(path: Path) -> None:
    try:
        read_document(path)
    except SchemaVersionError as error:
        raise NetworkLoadError(
            LoadFailureReason.UNREADABLE_CONTENT, f"unsupported-schema-version: {error}"
        ) from error
    except ValidationError as error:
        raise NetworkLoadError(
            LoadFailureReason.UNREADABLE_CONTENT,
            f"{path} is not a Sienna system document: {build_validation_error_text(error)}",
        ) from error
