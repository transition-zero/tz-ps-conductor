from __future__ import annotations

from dataclasses import dataclass, field
from typing import Annotated, get_args, get_origin

from pydantic import BaseModel
from tz_ps_models import NamedModel, NetworkRef
from tz_ps_models.framework import Framework

from tz_ps_conductor import Network
from tz_ps_workflow.errors import MalformedNameError, TypeMismatchError, UnknownFrameworkError


@dataclass(frozen=True)
class OfFramework:
    """The framework of a network variable, in its type:
    ``Annotated[NetworkRef, OfFramework("pypsa")]``."""

    name: str


def validate_framework(variable_name: str, framework: object) -> str:
    if not isinstance(framework, str):
        raise TypeMismatchError(
            f"the framework of the variable {variable_name!r} is {framework!r}, which is not a str"
        )
    if not framework.strip():
        raise MalformedNameError(
            f"the framework of the variable {variable_name!r} is {framework!r}, which names no "
            "framework"
        )
    _validate_registered_framework(variable_name, framework)
    # The author's spelling, not the registered one: the generated module must give the same text.
    return framework


def _validate_registered_framework(variable_name: str, framework: str) -> None:
    if Framework.is_registered(framework):
        return
    registered = ", ".join(repr(name) for name in sorted(Framework.list_framework_names()))
    raise UnknownFrameworkError(
        f"the framework of the variable {variable_name!r} is {framework!r}, which this process "
        f"does not register; it registers {registered or 'no framework'}"
    )


def is_other_framework(first: str | None, second: str | None) -> bool:
    """None, no declared framework, is other than every declared framework."""
    if first is None or second is None:
        return first is not second
    return not _is_same_framework(first, second)


def _is_same_framework(first: str, second: str) -> bool:
    """A framework's name ignores case and the spaces around it, as the registry reads it."""
    label = "framework name"
    return NamedModel.normalise_name(first, label) == NamedModel.normalise_name(second, label)


def holds_network(annotation: object) -> bool:
    return _NetworkSearch((Network,)).holds(annotation)


def holds_network_or_network_ref(annotation: object) -> bool:
    return _NetworkSearch((Network, NetworkRef)).holds(annotation)


@dataclass
class _NetworkSearch:
    held_classes: tuple[type, ...]
    checked_models: set[type[BaseModel]] = field(default_factory=set)

    def holds(self, annotation: object) -> bool:
        if get_origin(annotation) is Annotated:
            return self.holds(get_args(annotation)[0])
        if any(self.holds(argument) for argument in get_args(annotation)):
            return True
        if not isinstance(annotation, type):
            return False
        if issubclass(annotation, self.held_classes):
            return True
        return issubclass(annotation, BaseModel) and self._holds_in_fields(annotation)

    def _holds_in_fields(self, model: type[BaseModel]) -> bool:
        if model in self.checked_models:
            return False
        self.checked_models.add(model)
        return any(self.holds(held.annotation) for held in model.model_fields.values())
