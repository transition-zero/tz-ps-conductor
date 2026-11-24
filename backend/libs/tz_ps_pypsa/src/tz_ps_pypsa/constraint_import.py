from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any

from pydantic import ValidationError
from tz_ps_models import CustomConstraint, NetworkFileWarning, NetworkModel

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
        _warn(f"`{key}` must be an object holding `constraints`.")
        return
    if "constraints" not in conductor:
        return
    held = conductor["constraints"]
    if not isinstance(held, list):
        _warn(f"`{key}.constraints` must be a list of constraint objects.")
        return
    model.constraints = tuple(_read_candidates(held))


def _read_candidates(held: list[Any]) -> list[CustomConstraint]:
    candidates: list[CustomConstraint] = []
    names: set[str] = set()
    for number, item in enumerate(held, start=1):
        try:
            constraint = CustomConstraint.model_validate(item)
        except ValidationError as refusal:
            _warn(f"Constraint {number} was left out: {_describe(refusal)}.")
            continue
        if constraint.name.lower() in names:
            _warn(f"Constraint {number} repeats the name `{constraint.name}`, so it is left out.")
            continue
        names.add(constraint.name.lower())
        candidates.append(constraint)
    return candidates


def _describe(refusal: ValidationError) -> str:
    first = refusal.errors()[0]
    field = ".".join(str(part) for part in first["loc"])
    return f"`{field}` {first['msg']}" if field else str(first["msg"])


def _warn(message: str, name: str | None = None, attribute: str | None = None) -> None:
    logger.warning(
        "%s",
        message,
        extra=NetworkFileWarning.build_log_extra(_LOCATION, name, attribute),
    )
