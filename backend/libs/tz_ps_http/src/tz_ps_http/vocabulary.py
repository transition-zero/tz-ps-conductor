"""Translation between the public component-type names and the data model's.

The API spells a component type in the plural (``buses``); the data model uses the
singular class name (``Bus``). Every name here is read from the registry at call time,
so a framework that adds or renames a component type changes what the API accepts with
no change to this package.
"""

from __future__ import annotations

from dataclasses import dataclass

from tz_ps_models import ComponentType, Framework, UnknownComponentTypeError


@dataclass(frozen=True)
class Vocabulary:
    """The component types one framework declares, reachable from either spelling."""

    declared_types: tuple[ComponentType, ...]

    @classmethod
    def of(cls, framework_name: str) -> Vocabulary:
        """Raises UnknownFrameworkError when this deployment does not register the
        framework, so a missing framework is not reported as a missing component type."""
        return cls(Framework.get(framework_name).component_types)

    @classmethod
    def of_registered(cls, framework_name: str) -> Vocabulary | None:
        """None where `of` would raise, for a caller with an answer for a framework
        this deployment does not register."""
        if not Framework.is_registered(framework_name):
            return None
        return cls.of(framework_name)

    @property
    def segments(self) -> list[str]:
        return sorted(each.list_name for each in self.declared_types)

    def component_type_for(self, segment: str) -> ComponentType:
        matching = next((each for each in self.declared_types if each.list_name == segment), None)
        if matching is None:
            raise UnknownComponentTypeError(f"no component type {segment!r}")
        return matching

    def segment_for(self, type_name: str) -> str:
        matching = next((each for each in self.declared_types if each.name == type_name), None)
        if matching is None:
            raise UnknownComponentTypeError(f"no component type named {type_name!r}")
        return matching.list_name


def every_segment() -> list[str]:
    """The public names across every registered framework, deduplicated."""
    vocabularies = (Vocabulary(each.component_types) for each in Framework.get_all())
    return sorted({segment for each in vocabularies for segment in each.segments})
