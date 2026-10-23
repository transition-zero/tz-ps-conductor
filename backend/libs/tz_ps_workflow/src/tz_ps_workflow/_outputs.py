from __future__ import annotations

import types
from dataclasses import dataclass, field
from enum import Enum
from typing import Final, Literal, Union, get_args, get_origin

from pydantic import BaseModel

from tz_ps_composer import Network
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
        if annotation is None or annotation in _SCALAR_TYPES or annotation is Network:
            return True
        origin = get_origin(annotation)
        if origin in _UNION_ORIGINS:
            return all(self.is_output(member) for member in get_args(annotation))
        if origin in _COLLECTION_ORIGINS:
            return self._is_output_collection(annotation)
        if origin is Literal:
            return all(isinstance(value, _LITERAL_TYPES) for value in get_args(annotation))
        return isinstance(annotation, type) and self._is_output_class(annotation)

    def _is_output_collection(self, annotation: object) -> bool:
        items = [item for item in get_args(annotation) if item is not Ellipsis]
        return bool(items) and all(self.is_output(item) for item in items)

    def _is_output_class(self, output_class: type) -> bool:
        if issubclass(output_class, Enum):
            return is_step_enum(output_class) or output_class.__module__ == self.step_module
        if issubclass(output_class, BaseModel):
            return self._is_output_model(output_class)
        # A str subclass, such as VersionId, is written and read as a str.
        return issubclass(output_class, str)

    def _is_output_model(self, model: type[BaseModel]) -> bool:
        if model in self.checked_models:
            return True
        self.checked_models.add(model)
        if model.model_config.get("frozen") is not True:
            return False
        return all(self.is_output(held.annotation) for held in model.model_fields.values())
