"""The committed OSeMOSYS registry and its loader.

``osemosys.gen.json`` is generated from tz-osemosys and committed - never
hand-edited; ``make osemosys-registry-check`` fails if it drifts. It answers the
three questions a raw OSeMOSYS data file cannot: which entity owns a parameter,
what its index columns are, and what its default is. The runtime reads this JSON and
never imports tz-osemosys, whose solver pins conflict with this workspace's.
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any, NamedTuple

from tz_ps_osemosys.errors import AmbiguousOwnerError, UnreadableRegistryError

_ARTEFACT = Path(__file__).parent / "osemosys.gen.json"


REBUILD = "run `make osemosys-registry` to rebuild it from its pinned source"


def _unreadable(why: str) -> UnreadableRegistryError:
    return UnreadableRegistryError(f"{_ARTEFACT} {why}; {REBUILD}.")


@lru_cache(maxsize=1)
def load_registry() -> dict[str, Any]:
    """The parsed artefact, checked for the shape the generator writes."""
    try:
        data = json.loads(_ARTEFACT.read_text(encoding="utf-8"))
    except OSError as exc:
        raise _unreadable(f"could not be read ({exc})") from exc
    except json.JSONDecodeError as exc:
        raise _unreadable(f"is not valid JSON ({exc})") from exc

    entities = data.get("entities") if isinstance(data, dict) else None
    if not isinstance(entities, dict):
        raise _unreadable("has no 'entities' mapping")
    for component_type, parameters in entities.items():
        if not isinstance(parameters, dict):
            raise _unreadable(f"has a non-mapping entry for {component_type!r}")
        for name, meta in parameters.items():
            if not isinstance(meta, dict) or "columns" not in meta:
                raise _unreadable(f"has no columns for {component_type}.{name}")
            columns = meta["columns"]
            if columns is not None and not isinstance(columns, list):
                raise _unreadable(f"has non-list columns for {component_type}.{name}")
    parsed: dict[str, Any] = data
    return parsed


class _ParamFacts(NamedTuple):
    owners: tuple[str, ...]
    columns: tuple[str, ...] | None
    default: float | None


@lru_cache(maxsize=1)
def _by_parameter() -> dict[str, _ParamFacts]:
    """Raw OSeMOSYS parameter name -> what the registry records about it."""
    owners: dict[str, list[str]] = {}
    columns: dict[str, tuple[str, ...] | None] = {}
    defaults: dict[str, float | None] = {}
    for component_type, parameters in sorted(load_registry()["entities"].items()):
        for name, meta in parameters.items():
            owners.setdefault(name, []).append(component_type)
            # A stem with no declared columns stays None - "the registry does not
            # say" - rather than becoming an empty tuple, which would read as
            # "indexed by nothing" and make every valid declaration of it a
            # disagreement. Where two entities declare the same parameter they
            # agree on these, so the first is kept rather than arbitrated.
            declared = meta["columns"]
            columns.setdefault(name, tuple(declared) if declared else None)
            defaults.setdefault(name, meta.get("default"))
    return {
        name: _ParamFacts(tuple(entities), columns[name], defaults[name])
        for name, entities in owners.items()
    }


def owners_of_param(name: str) -> tuple[str, ...]:
    """Every component type declaring this parameter, in name order.

    Usually one. tz-osemosys declares a few on two classes at once, so this is a
    tuple rather than a single answer.
    """
    entry = _by_parameter().get(name)
    return entry.owners if entry else ()


def entity_for_param(name: str) -> str | None:
    """The one component type a parameter belongs to, or None if unknown here.

    Raises when more than one entity declares it: choosing silently would file
    the parameter on the wrong entity, which is the failure the registry exists
    to prevent. Callers that can resolve the ambiguity use ``owners_of_param``.
    """
    entities = owners_of_param(name)
    if len(entities) > 1:
        raise AmbiguousOwnerError(
            f"{name} is declared by {', '.join(entities)}; the caller must choose."
        )
    return entities[0] if entities else None


def default_for_param(name: str) -> float | None:
    """The value in force where a model states none, or None if it declares no default.

    OSeMOSYS data files are sparse - a default clause plus only the values that
    differ - so an unstated value is not missing data. It is read here rather
    than written onto a component.
    """
    entry = _by_parameter().get(name)
    return entry.default if entry else None


# otoole writes the value of a row in a column of this name, whatever the
# parameter is indexed by.
VALUE_COLUMN = "VALUE"


@lru_cache(maxsize=1)
def index_columns() -> frozenset[str]:
    """Every column any parameter is indexed by, `VALUE` excluded.

    This is the OSeMOSYS set vocabulary. Both the component types the framework
    declares and the sets a configuration may declare come from here, so the two
    cannot name different things.
    """
    return frozenset(
        column
        for entry in _by_parameter().values()
        # A parameter the artefact states without columns names no set.
        for column in entry.columns or ()
        if column != VALUE_COLUMN
    )


def columns_for_param(name: str) -> tuple[str, ...] | None:
    """A parameter's index columns, trailing ``VALUE`` included, or None.

    ``LINKED_REGION`` is the second region of a trade link. OSeMOSYS gives it no
    name - ``TradeRoute[r,rr,f,y]`` draws both from the single ``REGION`` set -
    so this is the name the importer uses as a coordinate.
    """
    entry = _by_parameter().get(name)
    return entry.columns if entry else None
