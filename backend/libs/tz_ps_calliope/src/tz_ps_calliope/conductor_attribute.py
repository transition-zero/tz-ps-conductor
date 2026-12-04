"""The ``conductor`` attribute of a Calliope file's ``inputs`` group: JSON text of the
network's own facts, as Conductor writes them. It holds the custom constraints, the labels
the timesteps carry, the network's description and its derived values. The file also holds
the constraints as the ``conductor_constraints`` maths, which an import leaves out."""

from __future__ import annotations

import json
import logging
from collections.abc import Mapping
from typing import Any, Final

import pandas as pd
from pydantic import ValidationError
from tz_ps_models import (
    CustomConstraint,
    NetworkFileWarning,
    NetworkModel,
    build_refusal_detail,
    parse_derived_values,
)
from tz_ps_models.derived_values import serialize_derived_values
from tz_ps_models.values import normalise_timestep

CONDUCTOR_ATTRIBUTE: Final = "conductor"

logger = logging.getLogger(__name__)

_CONSTRAINTS: Final = "constraints"
_DERIVED_VALUES: Final = "derived_values"
_DESCRIPTION: Final = "description"
_TIMESTEPS: Final = "timesteps"


def serialize_conductor_attribute(model: NetworkModel) -> str:
    constraints = [constraint.model_dump() for constraint in model.constraints]
    return json.dumps(
        {
            _CONSTRAINTS: constraints,
            _TIMESTEPS: list(model.timesteps),
            _DESCRIPTION: model.description,
            _DERIVED_VALUES: serialize_derived_values(model.derived_values),
        }
    )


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
    block = _find_conductor_block(held)
    return None if block is None else block.get(key)


def _find_conductor_block(held: Any) -> Mapping[str, Any] | None:
    """The attribute as an object, without a word about its shape: a reader of the
    constraints reports that."""
    try:
        conductor = json.loads(held)
    except (TypeError, ValueError):
        return None
    return conductor if isinstance(conductor, Mapping) else None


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
    conductor = _parse_conductor(held)
    if conductor is None:
        return None
    listed = conductor.get(_CONSTRAINTS)
    if not isinstance(listed, list):
        _log_warning(
            f"`{CONDUCTOR_ATTRIBUTE}.{_CONSTRAINTS}` must be a list of constraint objects."
        )
        return None
    return listed


def has_constraints(conductor: Any) -> bool:
    """Whether the attribute holds a constraint, so a reader says what it leaves out only
    where there is something to leave out."""
    try:
        block = json.loads(conductor)
    except (TypeError, ValueError):
        return False
    return isinstance(block, Mapping) and bool(block.get(_CONSTRAINTS))


def build_attribute_without_constraints(conductor: Any) -> Any:
    """The attribute less its constraints, for a file whose maths no longer applies them.

    The description, the derived values and the timestep labels sit in the same attribute
    and are not the maths's to take with it. Text that does not parse passes through, so
    that ``import_constraints`` reports it once for the whole attribute.
    """
    try:
        block = json.loads(conductor)
    except (TypeError, ValueError):
        return conductor
    if not isinstance(block, Mapping):
        return conductor
    return json.dumps({**block, _CONSTRAINTS: []})


def _parse_conductor(held: Any) -> Mapping[str, Any] | None:
    try:
        conductor = json.loads(held)
    except (TypeError, ValueError):
        _log_unreadable_attribute()
        return None
    if not isinstance(conductor, Mapping):
        _log_warning(
            f"`{CONDUCTOR_ATTRIBUTE}` must be an object, so the constraints, the description, "
            "the derived values and the timestep labels it holds are left out."
        )
        return None
    return conductor


def import_description(model: NetworkModel, held: Any) -> None:
    """``held`` is the attribute as the file holds it, or None. A description the model
    refuses is reported and left out."""
    block = _find_conductor_block(held)
    if block is None or _DESCRIPTION not in block:
        return
    try:
        model.description = block[_DESCRIPTION]
    except ValidationError as refusal:
        _log_warning(f"{build_refusal_detail(refusal)}, so it was left out.", _DESCRIPTION)


def import_derived_values(model: NetworkModel, held: Any) -> None:
    """``held`` is the attribute as the file holds it, or None. A derived value of the
    wrong shape, or whose name an earlier one holds in any case, is reported and left out.
    The expression itself is checked once, by the caller of the import."""
    block = _find_conductor_block(held)
    if block is None or _DERIVED_VALUES not in block:
        return
    listed = block[_DERIVED_VALUES]
    if not isinstance(listed, list):
        _log_warning(
            f"`{CONDUCTOR_ATTRIBUTE}.{_DERIVED_VALUES}` must be a list of derived value objects.",
            _DERIVED_VALUES,
        )
        return
    model.derived_values = parse_derived_values(listed, _log_derived_value_warning)


def _log_derived_value_warning(message: str) -> None:
    _log_warning(message, _DERIVED_VALUES)


def _read_candidates(listed: list[Any]) -> list[CustomConstraint]:
    candidates: list[CustomConstraint] = []
    names: set[str] = set()
    for number, entry in enumerate(listed, start=1):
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


def _log_unreadable_attribute() -> None:
    logger.warning(
        "The file's `%s` attribute is not valid JSON, so the constraints, the description, "
        "the derived values and the timestep labels it holds are left out.",
        CONDUCTOR_ATTRIBUTE,
        extra=NetworkFileWarning.build_log_extra(CONDUCTOR_ATTRIBUTE),
    )


def _log_warning(message: str, location: str = _CONSTRAINTS) -> None:
    logger.warning("%s", message, extra=NetworkFileWarning.build_log_extra(location))
