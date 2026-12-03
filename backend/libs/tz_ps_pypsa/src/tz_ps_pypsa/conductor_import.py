from __future__ import annotations

import logging
from typing import Any

from pydantic import ValidationError
from tz_ps_models import DerivedValue, NetworkFileWarning, NetworkModel

from tz_ps_pypsa.conductor_meta import (
    CONDUCTOR_META_KEY,
    build_refusal_detail,
    find_conductor_block,
)

logger = logging.getLogger(__name__)

_DERIVED_VALUES = "derived_values"
_DESCRIPTION = "description"


def import_description(model: NetworkModel, meta: Any) -> None:
    """Reads ``meta["conductor"]["description"]`` onto ``model``. A value the model
    refuses is reported and left out."""
    block = find_conductor_block(meta)
    if block is None or _DESCRIPTION not in block:
        return
    try:
        model.description = block[_DESCRIPTION]
    except ValidationError as refusal:
        _log_warning(f"{build_refusal_detail(refusal)}, so it was left out.", _DESCRIPTION)


def import_derived_values(model: NetworkModel, meta: Any) -> None:
    """Reads ``meta["conductor"]["derived_values"]``, a list of ``{name, expression,
    unit?, description?}``, onto ``model``. A malformed one, or one whose name an earlier
    one holds in any case, is reported and left out. The expressions are checked above
    this package, by the caller that imported the file."""
    block = find_conductor_block(meta)
    if block is None or _DERIVED_VALUES not in block:
        return
    held = block[_DERIVED_VALUES]
    if not isinstance(held, list):
        _log_warning(
            f"`{CONDUCTOR_META_KEY}.{_DERIVED_VALUES}` must be a list of derived value objects.",
            _DERIVED_VALUES,
        )
        return
    model.derived_values = tuple(_read_candidates(held))


def _read_candidates(held: list[Any]) -> list[DerivedValue]:
    candidates: list[DerivedValue] = []
    names: set[str] = set()
    for number, entry in enumerate(held, start=1):
        derived_value = _build_candidate(number, entry)
        if derived_value is None:
            continue
        if derived_value.name.lower() in names:
            _log_warning(
                f"Derived value {number} repeats the name `{derived_value.name}`, "
                "so it is left out.",
                _DERIVED_VALUES,
            )
            continue
        names.add(derived_value.name.lower())
        candidates.append(derived_value)
    return candidates


def _build_candidate(number: int, entry: Any) -> DerivedValue | None:
    try:
        return DerivedValue.model_validate(entry)
    except ValidationError as refusal:
        _log_warning(
            f"Derived value {number} was left out: {build_refusal_detail(refusal)}.",
            _DERIVED_VALUES,
        )
        return None


def _log_warning(message: str, location: str) -> None:
    logger.warning("%s", message, extra=NetworkFileWarning.build_log_extra(location))
