from __future__ import annotations

import unicodedata
from collections.abc import Iterable
from dataclasses import dataclass

from tz_ps_models.component import ComponentKey
from tz_ps_models.errors import InvalidComponentSelectionError
from tz_ps_models.types import NamedModel

_TYPE_LABEL = "component type"


def normalise_name_for_search(name: str) -> str:
    """NFKC, then casefold, so a prefix matches full- and half-width forms and any case."""
    return unicodedata.normalize("NFKC", name).casefold()


@dataclass(frozen=True)
class ComponentKeyPage:
    keys: tuple[ComponentKey, ...]
    total: int
    """How many components matched, before the offset and the limit."""


@dataclass(frozen=True)
class ComponentSelection:
    """The components of one type whose name starts with ``name_prefix``, by name in
    code-point order, from ``offset``, at most ``limit`` of them, or every one when
    ``limit`` is None.

    The type matches after ``NamedModel.normalise_name``, and the prefix after
    ``normalise_name_for_search``.
    """

    component_type: str
    name_prefix: str = ""
    limit: int | None = None
    offset: int = 0

    def __post_init__(self) -> None:
        if self.offset < 0:
            raise InvalidComponentSelectionError(f"offset must be 0 or more, not {self.offset}")
        if self.limit is not None and self.limit < 1:
            raise InvalidComponentSelectionError(f"limit must be 1 or more, not {self.limit}")

    def is_type_selected(self, component_type: str) -> bool:
        return _normalise_type(component_type) == _normalise_type(self.component_type)

    def build_page(self, keys: Iterable[ComponentKey]) -> ComponentKeyPage:
        wanted_type = _normalise_type(self.component_type)
        prefix = normalise_name_for_search(self.name_prefix)
        matched = sorted(
            key
            for key in keys
            if _normalise_type(key.component_type) == wanted_type
            and normalise_name_for_search(key.name).startswith(prefix)
        )
        end = None if self.limit is None else self.offset + self.limit
        return ComponentKeyPage(tuple(matched[self.offset : end]), len(matched))


def _normalise_type(component_type: str) -> str:
    return NamedModel.normalise_name(component_type, _TYPE_LABEL)
