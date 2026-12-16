from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any

from pydantic import ValidationError
from tz_ps_models import (
    CustomConstraint,
    NetworkFileWarning,
    NetworkModel,
    build_refusal_detail,
)

from tz_ps_pypsa.conductor_meta import find_conductor_meta

logger = logging.getLogger(__name__)

_LOCATION = "constraints"


def import_constraints(model: NetworkModel, meta: Any) -> None:
    """Reads ``meta["conductor"]["constraints"]``, a list of ``{name, expression,
    description?}``, onto ``model``. A malformed one, or one whose name an earlier one
    holds in any case, is reported and left out. The expressions are checked above this
    package, by the caller that imported the file."""
    found = find_conductor_meta(meta)
    if found is None:
        return
    key, conductor = found
    if not isinstance(conductor, Mapping):
        _log_warning(
            f"`{key}` must be an object, so the constraints, the description and the "
            "derived values it holds are left out."
        )
        return
    if "constraints" not in conductor:
        return
    held = conductor["constraints"]
    if not isinstance(held, list):
        _log_warning(f"`{key}.constraints` must be a list of constraint objects.")
        return
    model.constraints = tuple(_read_candidates(held))


def _read_candidates(held: list[Any]) -> list[CustomConstraint]:
    candidates: list[CustomConstraint] = []
    names: set[str] = set()
    for number, entry in enumerate(held, start=1):
        try:
            constraint = CustomConstraint.model_validate(entry)
        except ValidationError as refusal:
            _log_warning(f"Constraint {number} was left out: {build_refusal_detail(refusal)}.")
            continue
        if constraint.name.lower() in names:
            _log_warning(
                f"Constraint {number} repeats the name `{constraint.name}`, so it is left out."
            )
            continue
        names.add(constraint.name.lower())
        candidates.append(constraint)
    return candidates


def _log_warning(message: str) -> None:
    logger.warning("%s", message, extra=NetworkFileWarning.build_log_extra(_LOCATION))
