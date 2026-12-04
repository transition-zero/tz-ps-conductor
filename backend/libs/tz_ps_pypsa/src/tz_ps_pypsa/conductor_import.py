from __future__ import annotations

import logging
from typing import Any

from pydantic import ValidationError
from tz_ps_models import (
    NetworkFileWarning,
    NetworkModel,
    build_refusal_detail,
    parse_derived_values,
)

from tz_ps_pypsa.conductor_meta import CONDUCTOR_META_KEY, find_conductor_block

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
    """Reads ``meta["conductor"]["derived_values"]`` onto ``model``. A malformed one, or
    one whose name an earlier one holds in any case, is reported and left out. The
    expressions are checked above this package, by the caller that imported the file."""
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
    model.derived_values = parse_derived_values(held, _log_derived_value_warning)


def _log_derived_value_warning(message: str) -> None:
    _log_warning(message, _DERIVED_VALUES)


def _log_warning(message: str, location: str) -> None:
    logger.warning("%s", message, extra=NetworkFileWarning.build_log_extra(location))
