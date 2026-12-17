from __future__ import annotations

import types
from dataclasses import dataclass, field
from enum import Enum
from typing import Final, Literal, Union, get_args, get_origin

from pydantic import BaseModel
from tz_ps_models import NetworkRef

from tz_ps_conductor import Network
from tz_ps_workflow._step_definition import is_step_enum

_SCALAR_TYPES: Final = frozenset({type(None), bool, int, float})
_LITERAL_TYPES: Final = (type(None), bool, int, float, str)
_COLLECTION_ORIGINS: Final = frozenset({tuple, list, dict})
_UNION_ORIGINS: Final = frozenset({Union, types.UnionType})


def is_step_output_type(annotation: object, step_module: str) -> bool:
    """A Network, a plain value, or a frozen pydantic model whose fields are of these. An
    Enum that ``step_module`` defines counts as one that a step module defines."""
    return _OutputTypes(step_module).is_output(annotation)


@dataclass
class _OutputTypes:
    step_module: str
    checked_models: set[type[BaseModel]] = field(default_factory=set)

    def is_output(self, annotation: object) -> bool:
        if annotation is Network:
            return True
        if get_origin(annotation) in _UNION_ORIGINS:
            return all(self.is_output(member) for member in get_args(annotation))
        if isinstance(annotation, type) and issubclass(annotation, BaseModel):
            return self._is_output_model(annotation)
        if get_origin(annotation) is tuple:
            return self._is_output_tuple(annotation)
        return self._is_plain_type(annotation)

    def _is_output_tuple(self, annotation: object) -> bool:
        """Only a tuple takes a network or a model; a list or a dict holds plain values."""
        members = [member for member in get_args(annotation) if member is not Ellipsis]
        return bool(members) and all(self.is_output(member) for member in members)

    def _is_plain_type(self, annotation: object) -> bool:
        """A tuple, list or dict holds plain values alone, never a network or a model."""
        if annotation is None or annotation in _SCALAR_TYPES:
            return True
        origin = get_origin(annotation)
        if origin in _UNION_ORIGINS:
            return all(self._is_plain_type(member) for member in get_args(annotation))
        if origin in _COLLECTION_ORIGINS:
            arguments = [argument for argument in get_args(annotation) if argument is not Ellipsis]
            return bool(arguments) and all(self._is_plain_type(argument) for argument in arguments)
        if origin is Literal:
            return all(isinstance(value, _LITERAL_TYPES) for value in get_args(annotation))
        return isinstance(annotation, type) and self._is_plain_class(annotation)

    def _is_plain_class(self, plain_class: type) -> bool:
        if issubclass(plain_class, Enum):
            return is_step_enum(plain_class) or plain_class.__module__ == self.step_module
        # A str subclass, such as VersionId, is written and read as a str; a NetworkRef is plain.
        return issubclass(plain_class, str | NetworkRef)

    def _is_output_model(self, model: type[BaseModel]) -> bool:
        if model in self.checked_models:
            return True
        self.checked_models.add(model)
        if model.model_config.get("frozen") is not True:
            return False
        return all(self.is_output(held.annotation) for held in model.model_fields.values())
