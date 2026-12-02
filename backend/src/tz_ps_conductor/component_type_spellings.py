"""Translation between the public component-type names and the data model's.

A URL addresses the collection in the plural (``buses``); a request or response body
names the type in the singular (``Bus``), which is also what the data model stores.
Every name here is read from the registry at call time, so a framework that adds or
renames a component type changes what the API accepts with no change to this package.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Mapping
from dataclasses import dataclass

from tz_ps_models import ComponentType, Framework, NamedModel, UnknownComponentTypeError


@dataclass(frozen=True)
class ComponentTypeSpellings:
    """The component types one framework declares, reachable from either spelling."""

    declared_types: tuple[ComponentType, ...]

    @classmethod
    def build_for_framework(cls, framework_name: str) -> ComponentTypeSpellings:
        """Raises UnknownFrameworkError when this deployment does not register the
        framework, so a missing framework is not reported as a missing component type."""
        return cls(Framework.get(framework_name).component_types)

    @classmethod
    def find_for_framework(cls, framework_name: str) -> ComponentTypeSpellings | None:
        """None where ``build_for_framework`` would raise."""
        if not Framework.is_registered(framework_name):
            return None
        return cls.build_for_framework(framework_name)

    def get_component_type_by_url_token(self, url_token: str) -> ComponentType:
        matching = next(
            (
                component_type
                for component_type in self.declared_types
                if component_type.url_token == url_token
            ),
            None,
        )
        if matching is None:
            raise UnknownComponentTypeError(f"no component type {url_token!r}")
        return matching

    def find_declared_type(self, type_name: str) -> ComponentType | None:
        """The declared type a stored ``component_type`` names, or None where this
        framework declares no such type — which a stored result can still name, because
        the registry it was solved against may have moved on.

        Matched the way the data model matches it, which is lowercased. A network can
        hold a component stored as ``bus`` against a framework declaring ``Bus`` - an
        importer chooses the casing - and ``list_components`` finds it, so reading
        it back must find it too rather than refuse a component the same request just listed.
        """
        wanted = _normalise_type_name(type_name)
        return next(
            (
                component_type
                for component_type in self.declared_types
                if _normalise_type_name(component_type.name) == wanted
            ),
            None,
        )

    def get_component_type_by_any_spelling(self, spelling: str) -> ComponentType:
        """The declared type a URL token (``generators``), a stored name (``bus``) or a
        declared name (``Bus``) names. Raises UnknownComponentTypeError."""
        found = self.find_component_type_by_any_spelling(spelling)
        if found is None:
            raise UnknownComponentTypeError(f"no component type {spelling!r}")
        return found

    def find_component_type_by_any_spelling(self, spelling: str) -> ComponentType | None:
        """As ``get_component_type_by_any_spelling``, answering None for a spelling this
        framework declares no type for."""
        declared = self.find_declared_type(spelling)
        if declared is not None:
            return declared
        return next(
            (
                component_type
                for component_type in self.declared_types
                if component_type.url_token == spelling
            ),
            None,
        )

    def count_by_url_token(self, counts_by_type_name: Mapping[str, int]) -> dict[str, int]:
        """The casings of one declared type are added together; a blank type, or one this
        framework does not declare, is left out, so the counts can total less than the
        components held."""
        counts: Counter[str] = Counter()
        for type_name, count in counts_by_type_name.items():
            declared = self.find_declared_type(type_name) if type_name.strip() else None
            if declared is not None:
                counts[declared.url_token] += count
        return dict(counts)

    def get_declared_type(self, type_name: str) -> ComponentType:
        """As ``find_declared_type``, for a caller that cannot go on without one."""
        matching = self.find_declared_type(type_name)
        if matching is None:
            raise UnknownComponentTypeError(f"no component type named {type_name!r}")
        return matching


def _normalise_type_name(name: str) -> str:
    """A blank name is refused as an unknown component type. ``normalise_name`` raises a
    plain ValueError for one, which nothing maps to a status code, so it would answer a
    500 where every other unrecognised type answers 422."""
    try:
        return NamedModel.normalise_name(name, "component type")
    except ValueError as blank:
        raise UnknownComponentTypeError(f"no component type named {name!r}") from blank
