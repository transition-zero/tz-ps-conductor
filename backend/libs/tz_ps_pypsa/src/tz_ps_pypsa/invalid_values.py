"""How the import leaves out a value the framework refuses, and says so."""

from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence
from typing import Any

import numpy.typing as npt
from pydantic import ValidationError
from tz_ps_models import NetworkFileWarning
from tz_ps_models.network_import import build_diagnosis

logger = logging.getLogger(__name__)

# Long enough to recognise a value, short enough that a warning stays one line.
_SHOWN_VALUE_LENGTH = 40
_IDENTITY_FIELDS = frozenset({"name", "component_type", "unmapped"})


def find_invalid_fields(
    refused: ValidationError, component_type: str, metadata: Mapping[str, Any]
) -> dict[str, str]:
    """Each field of ``metadata`` the framework refused, with its first reason in the
    reader's own words. An error located at no single field the row holds is not one of
    them.

    This is where a pydantic message enters the import, so it is cleaned here: a caller
    quotes the reason inside a sentence of its own, where no later pass could tell the
    library's wording from the file's."""
    invalid: dict[str, str] = {}
    for error in refused.errors():
        location = error["loc"]
        # The component union is tagged by type, so a field's error sits under the tag.
        if len(location) < 2 or location[0] != component_type:
            continue
        field = location[1]
        if isinstance(field, str) and field in metadata and field not in _IDENTITY_FIELDS:
            invalid.setdefault(field, build_diagnosis(error["msg"]))
    return invalid


def find_missing_fields(
    refused: ValidationError, component_type: str, fields: Mapping[str, Any]
) -> list[str]:
    """Those of ``fields`` the component cannot be built without."""
    return [
        field
        for field in fields
        if any(
            error["type"] == "missing" and tuple(error["loc"][:2]) == (component_type, field)
            for error in refused.errors()
        )
    ]


def show_value(value: Any) -> str:
    shown = repr(value)
    if len(shown) <= _SHOWN_VALUE_LENGTH:
        return shown
    return shown[: _SHOWN_VALUE_LENGTH - 3] + "..."


def build_refusal_reason(attribute: str, refused: ValueError) -> str:
    """The first reason a refusal gives, in the reader's own words, as a clause a caller
    joins to "because". A ``Parameter`` opens its reason with the attribute, which a
    warning's location carries already, so that opening becomes "it"."""
    said = refused.errors()[0]["msg"] if isinstance(refused, ValidationError) else str(refused)
    reason = build_diagnosis(said)
    named = f"{attribute!r} "
    return f"it {reason.removeprefix(named)}" if reason.startswith(named) else reason


def log_value_left_out(
    component_type: str, name: str, attribute: str, value: Any, reason: str
) -> None:
    logger.warning(
        "The value %s is not valid, so it was left unset: %s",
        show_value(value),
        reason,
        extra=NetworkFileWarning.build_log_extra(
            component_type, name, attribute, value_left_out=True
        ),
    )


def log_series_left_out(
    component_type: str,
    name: str,
    attribute: str,
    values: npt.NDArray[Any],
    timesteps: Sequence[Any],
    refused: ValidationError,
) -> None:
    error = refused.errors()[0]
    position = error["loc"][1] if len(error["loc"]) > 1 else None
    if isinstance(position, int) and position < len(values):
        where = f"{show_value(values[position])} at {timesteps[position]}"
    else:
        where = "a value"
    logger.warning(
        "The series holds %s, which is not valid, so the series was left out: %s",
        where,
        error["msg"],
        extra=NetworkFileWarning.build_log_extra(
            component_type, name, attribute, value_left_out=True
        ),
    )
