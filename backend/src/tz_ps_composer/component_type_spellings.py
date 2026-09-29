"""Translation between the public component-type names and the data model's.

A URL addresses the collection in the plural (``buses``); a request or response body
names the type in the singular (``Bus``), which is also what the data model stores.
Every name here is read from the registry at call time, so a framework that adds or
renames a component type changes what the API accepts with no change to this package.
"""

from __future__ import annotations

from dataclasses import dataclass

from tz_ps_models import ComponentType, Framework, NamedModel, UnknownComponentTypeError

from tz_ps_composer.errors import AmbiguousComponentTypeError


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
        importer chooses the casing - and ``list_components_of_type`` finds it, so reading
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


def list_component_type_spellings() -> list[tuple[str, str]]:
    """Both spellings of every registered component type, as (url token, type name).

    Each entry carries both spellings of a component type. PyPSA's own pairs happen to
    follow one rule, snake_case the type name and pluralise it, but that is PyPSA's
    business rather than the API's: a framework may pair them any way it likes, and a
    client must not have to implement a pluralisation rule to address a collection.

    Raises AmbiguousComponentTypeError when the two spellings do not pair up one to one,
    in either direction. A client builds a map each way, so either clash would leave one
    entry decided by registration order.
    """
    spellings: dict[str, str] = {}
    by_token: dict[str, str] = {}
    by_name: dict[str, str] = {}
    for framework in Framework.list_frameworks():
        for component_type in framework.component_types:
            # Keyed lowercased so spellings that differ only by case land in the same
            # bucket, but compared exactly: a client writes the published spelling back
            # and the write path compares it with ==, so `Bus` and `bus` are a clash,
            # not a match.
            held_name = by_token.setdefault(
                _normalise_type_name(component_type.url_token), component_type.name
            )
            if held_name != component_type.name:
                raise AmbiguousComponentTypeError(
                    f"url token {component_type.url_token!r} names both {held_name!r} and "
                    f"{component_type.name!r}; the catalogue cannot answer for both"
                )
            held_token = by_name.setdefault(
                _normalise_type_name(component_type.name), component_type.url_token
            )
            if held_token != component_type.url_token:
                raise AmbiguousComponentTypeError(
                    f"component type {component_type.name!r} is addressed by both {held_token!r} "
                    f"and {component_type.url_token!r}; the catalogue cannot answer for both"
                )
            spellings[component_type.url_token] = component_type.name
    return sorted(spellings.items())
