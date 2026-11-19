"""The ``composer`` attribute of a Calliope file's ``inputs`` group: JSON text of
``{"constraints": [{name, expression, description?}], "timesteps": [label, ...]}``, the
network's custom constraints and the labels its timesteps carry, as Conductor writes them.
The file also holds the constraints as the ``composer_constraints`` maths, which an import
leaves out."""

from __future__ import annotations

import json
import logging
from collections.abc import Mapping
from typing import Any, Final

import pandas as pd
from pydantic import ValidationError
from tz_ps_models import CustomConstraint, NetworkFileWarning, NetworkModel
from tz_ps_models.values import normalise_timestep

COMPOSER_ATTRIBUTE: Final = "composer"

logger = logging.getLogger(__name__)

_CONSTRAINTS: Final = "constraints"
_TIMESTEPS: Final = "timesteps"


def serialize_composer_attribute(model: NetworkModel) -> str:
    constraints = [constraint.model_dump() for constraint in model.constraints]
    return json.dumps({_CONSTRAINTS: constraints, _TIMESTEPS: list(model.timesteps)})


def read_kept_timesteps(held: Any, written: tuple[str, ...]) -> tuple[str, ...]:
    """The labels the attribute kept, when they still name the dates the file holds, else
    those dates. Calliope indexes by date, so a label such as ``2005-01-01T00:00:00`` comes
    back as ``2005-01-01 00:00:00`` and the network's own labels are only in the attribute.
    An edit of the file's dates leaves the attribute behind, and the dates then win."""
    kept = _read_quietly(held, _TIMESTEPS)
    if not isinstance(kept, list) or len(kept) != len(written):
        return written
    labels = tuple(str(label) for label in kept)
    pairs = zip(labels, written, strict=True)
    if any(not _is_the_same_date(label, date) for label, date in pairs):
        return written
    return labels


def _read_quietly(held: Any, key: str) -> Any:
    """What the attribute holds under ``key``, without a word about its shape: a reader of the
    constraints reports that."""
    try:
        composer = json.loads(held)
    except (TypeError, ValueError):
        return None
    return composer.get(key) if isinstance(composer, Mapping) else None


def _is_the_same_date(label: str, date: str) -> bool:
    try:
        return normalise_timestep(pd.Timestamp(label)) == date
    except ValueError:
        return False


def import_constraints(model: NetworkModel, held: Any) -> None:
    """``held`` is the attribute as the file holds it, or None. A constraint of the wrong
    shape, or whose name an earlier one holds in any case, is reported and left out. The
    expression itself is checked once, by the caller of the import."""
    if held is None:
        return
    listed = _read_listed_constraints(held)
    if listed is not None:
        model.constraints = tuple(_read_candidates(listed))


def _read_listed_constraints(held: Any) -> list[Any] | None:
    composer = _parse_composer(held)
    if composer is None:
        return None
    listed = composer.get(_CONSTRAINTS)
    if not isinstance(listed, list):
        _log_warning(f"`{COMPOSER_ATTRIBUTE}.{_CONSTRAINTS}` must be a list of constraint objects.")
        return None
    return listed


def _parse_composer(held: Any) -> Mapping[str, Any] | None:
    try:
        composer = json.loads(held)
    except (TypeError, ValueError):
        _log_unreadable_attribute()
        return None
    if not isinstance(composer, Mapping):
        _log_warning(f"`{COMPOSER_ATTRIBUTE}` must be an object holding `{_CONSTRAINTS}`.")
        return None
    return composer


def _read_candidates(listed: list[Any]) -> list[CustomConstraint]:
    candidates: list[CustomConstraint] = []
    names: set[str] = set()
    for number, item in enumerate(listed, start=1):
        try:
            constraint = CustomConstraint.model_validate(item)
        except ValidationError as refusal:
            _log_warning(f"Constraint {number} was left out: {_build_refusal_detail(refusal)}.")
            continue
        if constraint.name.lower() in names:
            _log_warning(
                f"Constraint {number} repeats the name `{constraint.name}`, so it is left out."
            )
            continue
        names.add(constraint.name.lower())
        candidates.append(constraint)
    return candidates


def _build_refusal_detail(refusal: ValidationError) -> str:
    first = refusal.errors()[0]
    field = ".".join(str(part) for part in first["loc"])
    return f"`{field}` {first['msg']}" if field else str(first["msg"])


def _log_unreadable_attribute() -> None:
    logger.warning(
        "The file's `%s` attribute is not valid JSON, so its constraints are left out.",
        COMPOSER_ATTRIBUTE,
        extra=NetworkFileWarning.build_log_extra(COMPOSER_ATTRIBUTE),
    )


def _log_warning(message: str, name: str | None = None, attribute: str | None = None) -> None:
    logger.warning(
        "%s", message, extra=NetworkFileWarning.build_log_extra(_CONSTRAINTS, name, attribute)
    )
