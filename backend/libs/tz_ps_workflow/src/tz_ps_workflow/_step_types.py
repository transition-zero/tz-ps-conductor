from __future__ import annotations

import functools
import inspect
import math
import operator
import types
from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass
from enum import Enum, StrEnum
from typing import Annotated, Any, Final, Union, get_args, get_origin

from pydantic import BaseModel, JsonValue
from tz_ps_models import NetworkRef

from tz_ps_conductor import Network
from tz_ps_workflow._changes import AttributeChange
from tz_ps_workflow._expressions import OneNumberOver
from tz_ps_workflow._graph import FunctionDefinition, Variable
from tz_ps_workflow._step_definition import is_step_enum
from tz_ps_workflow._types import get_annotations
from tz_ps_workflow._values import build_written_fields

_UNION_ORIGINS: Final = frozenset({Union, types.UnionType})
_KEYWORDLESS_KINDS: Final = frozenset(
    {inspect.Parameter.VAR_POSITIONAL, inspect.Parameter.VAR_KEYWORD}
)


class StepValueKind(StrEnum):
    NETWORK = "network"
    NETWORK_REF = "network_ref"
    BOOLEAN = "boolean"
    INTEGER = "integer"
    NUMBER = "number"
    STRING = "string"
    ENUM = "enum"
    TUPLE = "tuple"
    LIST = "list"
    MAPPING = "mapping"
    ATTRIBUTE_CHANGES = "attribute_changes"
    BOUND_CHANGE = "bound_change"
    EXPRESSION = "expression"
    MODEL = "model"
    UNKNOWN = "unknown"


@dataclass(frozen=True)
class StepField:
    name: str
    type: StepValueType


@dataclass(frozen=True)
class StepValueType:
    kind: StepValueKind
    is_nullable: bool = False
    allowed_values: tuple[str, ...] | None = None
    items: tuple[StepValueType, ...] | None = None
    fields: tuple[StepField, ...] | None = None


@dataclass(frozen=True)
class StepParameter:
    name: str
    type: StepValueType
    is_required: bool
    is_keyword_only: bool
    has_default: bool = False
    default: object = None


@dataclass(frozen=True)
class FunctionSignature:
    """Each parameter but a ``Network`` first is keyword only, as a call passes it."""

    name: str
    parameters: tuple[StepParameter, ...]
    output: StepValueType


@dataclass(frozen=True)
class StepSignature:
    parameters: tuple[StepParameter, ...]
    output: StepValueType
    is_editable: bool


# The largest integer that JSON.parse reads exactly.
_MAX_SAFE_INTEGER: Final = 2**53 - 1
# Margins well inside the depth that response serialisation accepts.
_MAX_DEFAULT_DEPTH: Final = 64
_MAX_DEFAULT_NODES: Final = 2_000
_MAX_TYPE_DEPTH: Final = 32
# Models that each hold another twice describe in time and size exponential in their depth.
_MAX_TYPE_NODES: Final = 2_000
_UNKNOWN: Final = StepValueType(kind=StepValueKind.UNKNOWN)
_UNREADABLE: Final = StepSignature(parameters=(), output=_UNKNOWN, is_editable=False)


class _TypeTooLargeError(Exception):
    pass


@dataclass
class _TypeBudget:
    remaining: int = _MAX_TYPE_NODES

    def record_node(self) -> None:
        self.remaining -= 1
        if self.remaining < 0:
            raise _TypeTooLargeError


def build_step_signature(function: Callable[..., object]) -> StepSignature:
    try:
        return _build_signature(function)
    # One step must not fail the catalog or the run-graph read, and an annotation or default
    # from a step package can raise anything.
    except Exception:
        return _UNREADABLE


def build_function_signature(
    function: FunctionDefinition, result_type: object
) -> FunctionSignature:
    budget = _TypeBudget()
    parameters = tuple(
        _build_function_parameter(parameter, index == 0, budget)
        for index, parameter in enumerate(function.parameters)
    )
    return FunctionSignature(function.name, parameters, _build_guarded_type(result_type, budget))


def _build_function_parameter(
    parameter: Variable, is_first: bool, budget: _TypeBudget
) -> StepParameter:
    is_readable, default = (
        _read_default(parameter.default) if parameter.has_default else (True, None)
    )
    keeps_default = parameter.has_default and is_readable
    return StepParameter(
        name=parameter.name,
        type=_build_guarded_type(parameter.value_type, budget),
        is_required=not parameter.has_default,
        is_keyword_only=not (is_first and parameter.value_type is Network),
        has_default=keeps_default,
        default=default if keeps_default else None,
    )


def _build_signature(function: Callable[..., object]) -> StepSignature:
    annotations = get_annotations(function)
    budget = _TypeBudget()
    parameters = tuple(
        _build_parameter(parameter, annotations.get(parameter.name), budget)
        for parameter in inspect.signature(function).parameters.values()
    )
    output = _build_guarded_type(annotations.get("return"), budget)
    # The output needs no control, so a step whose output has none is still one the editor
    # builds: a modeller edits the parameters alone.
    editable = not any(_holds_unknown(parameter.type) for parameter in parameters)
    return StepSignature(parameters, output, editable)


def _build_parameter(
    parameter: inspect.Parameter, annotation: object, budget: _TypeBudget
) -> StepParameter:
    has_default = parameter.default is not inspect.Parameter.empty
    is_readable, default = _read_default(parameter.default) if has_default else (True, None)
    value_type = (
        _build_guarded_parameter_type(parameter, annotation, budget) if is_readable else _UNKNOWN
    )
    keeps_default = has_default and is_readable and value_type.kind is not StepValueKind.UNKNOWN
    return StepParameter(
        name=parameter.name,
        type=value_type,
        is_required=not has_default and parameter.kind not in _KEYWORDLESS_KINDS,
        is_keyword_only=parameter.kind
        in {inspect.Parameter.KEYWORD_ONLY, inspect.Parameter.VAR_KEYWORD},
        has_default=keeps_default,
        default=default if keeps_default else None,
    )


def _read_default(value: object) -> tuple[bool, object]:
    try:
        return _build_default(value, _TypeBudget(_MAX_DEFAULT_NODES))
    except Exception:
        return False, None


def _build_guarded_type(annotation: object, budget: _TypeBudget) -> StepValueType:
    try:
        return _build_type(annotation, frozenset(), 0, budget)
    except Exception:
        return _UNKNOWN


def _build_guarded_parameter_type(
    parameter: inspect.Parameter, annotation: object, budget: _TypeBudget
) -> StepValueType:
    try:
        return _build_parameter_type(parameter, annotation, budget)
    except Exception:
        return _UNKNOWN


def _build_parameter_type(
    parameter: inspect.Parameter, annotation: object, budget: _TypeBudget
) -> StepValueType:
    # Only a ``**`` parameter of attribute changes has a control; any other ``*`` or ``**``
    # parameter is a name the editor cannot ask for.
    if parameter.kind is inspect.Parameter.VAR_KEYWORD and _is_change(annotation):
        return StepValueType(kind=StepValueKind.ATTRIBUTE_CHANGES)
    if parameter.kind in _KEYWORDLESS_KINDS:
        return _UNKNOWN
    # The form replay refuses a tuple literal, and a network reaches a step only as a
    # reference, never inside a list or a model, so no control can write either.
    value_type = _build_type(annotation, frozenset(), 0, budget)
    if _holds_tuple(value_type) or _holds_unknown(value_type):
        return _UNKNOWN
    if any(map(_holds_non_json, _iterate_held(value_type))):
        return _UNKNOWN
    return value_type


def _build_type(
    annotation: object, seen: frozenset[type], depth: int, budget: _TypeBudget
) -> StepValueType:
    budget.record_node()
    if depth > _MAX_TYPE_DEPTH:
        raise _TypeTooLargeError
    if _is_expression(annotation):
        _, is_nullable = _build_without_none(_remove_annotation(annotation))
        return StepValueType(kind=StepValueKind.EXPRESSION, is_nullable=is_nullable)
    plain, is_nullable = _build_without_none(_remove_annotation(annotation))
    if is_nullable and _is_expression(plain):
        return StepValueType(kind=StepValueKind.EXPRESSION, is_nullable=True)
    core = _remove_annotation(plain)
    built = _build_core(core, seen, depth, budget)
    if built is None:
        return StepValueType(kind=StepValueKind.UNKNOWN, is_nullable=is_nullable)
    return StepValueType(
        kind=built.kind,
        is_nullable=is_nullable,
        allowed_values=built.allowed_values,
        items=built.items,
        fields=built.fields,
    )


def _build_core(
    annotation: object, seen: frozenset[type], depth: int, budget: _TypeBudget
) -> StepValueType | None:
    scalar = _build_scalar(annotation)
    if scalar is not None:
        return scalar
    collection = _build_collection(annotation, seen, depth, budget)
    if collection is not None:
        return collection
    if isinstance(annotation, type) and issubclass(annotation, BaseModel):
        return _build_model(annotation, seen, depth, budget)
    return None


def _build_scalar(annotation: object) -> StepValueType | None:
    # NetworkRef is a pydantic model, so this table is read before the model branch.
    for held, kind in _SCALAR_KINDS:
        if annotation is held:
            return StepValueType(kind=kind)
    if _is_change(annotation):
        return StepValueType(kind=StepValueKind.BOUND_CHANGE)
    if isinstance(annotation, type) and issubclass(annotation, Enum) and is_step_enum(annotation):
        return _build_enum(annotation)
    return None


def _build_enum(annotation: type[Enum]) -> StepValueType | None:
    values = tuple(member.value for member in annotation)
    if not all(isinstance(value, str) and is_utf8(value) for value in values):
        return None
    return StepValueType(kind=StepValueKind.ENUM, allowed_values=values)


def _build_collection(
    annotation: object, seen: frozenset[type], depth: int, budget: _TypeBudget
) -> StepValueType | None:
    origin, arguments = get_origin(annotation), get_args(annotation)
    if origin is tuple:
        # A tuple of any length, tuple[float, ...], has no one control: its members are a list.
        if Ellipsis in arguments:
            return None
        return _build_items(StepValueKind.TUPLE, arguments, seen, depth, budget)
    if origin is list:
        return _build_items(StepValueKind.LIST, arguments, seen, depth, budget)
    if origin is dict and arguments[:1] == (str,):
        return _build_mapping(arguments[1:], seen, depth, budget)
    return None


def _build_mapping(
    values: tuple[object, ...], seen: frozenset[type], depth: int, budget: _TypeBudget
) -> StepValueType | None:
    # A JSON control gives JSON, so a dict of anything else has no control.
    if values and values[0] is not JsonValue:
        held = _build_type(values[0], seen, depth + 1, budget)
        if _holds_unknown(held) or _holds_tuple(held) or _holds_non_json(held):
            return None
    return StepValueType(kind=StepValueKind.MAPPING)


def _build_items(
    kind: StepValueKind,
    members: tuple[object, ...],
    seen: frozenset[type],
    depth: int,
    budget: _TypeBudget,
) -> StepValueType | None:
    if not members:
        return None
    return StepValueType(
        kind=kind, items=tuple(_build_type(held, seen, depth + 1, budget) for held in members)
    )


def _build_model(
    annotation: type[BaseModel], seen: frozenset[type], depth: int, budget: _TypeBudget
) -> StepValueType | None:
    if annotation in seen:
        return None
    deeper = seen | {annotation}
    fields = tuple(
        StepField(name=name, type=_build_type(held.annotation, deeper, depth + 1, budget))
        for name, held in annotation.model_fields.items()
    )
    return StepValueType(kind=StepValueKind.MODEL, fields=fields)


def _is_change(annotation: object) -> bool:
    members = get_args(annotation) if get_origin(annotation) in _UNION_ORIGINS else (annotation,)
    return bool(members) and all(
        isinstance(member, type) and issubclass(member, AttributeChange) for member in members
    )


def _is_expression(annotation: object) -> bool:
    if get_origin(annotation) is not Annotated:
        return False
    return any(isinstance(held, OneNumberOver) for held in get_args(annotation)[1:])


def _remove_annotation(annotation: object) -> object:
    return get_args(annotation)[0] if get_origin(annotation) is Annotated else annotation


def _build_without_none(annotation: object) -> tuple[object, bool]:
    if get_origin(annotation) not in _UNION_ORIGINS:
        return annotation, False
    members = [held for held in get_args(annotation) if held is not type(None)]
    is_nullable = len(members) < len(get_args(annotation))
    return functools.reduce(operator.or_, members), is_nullable


def _holds_unknown(value_type: StepValueType) -> bool:
    if value_type.kind is StepValueKind.UNKNOWN:
        return True
    return any(map(_holds_unknown, _iterate_held(value_type)))


def _holds_tuple(value_type: StepValueType) -> bool:
    if value_type.kind is StepValueKind.TUPLE:
        return True
    return any(map(_holds_tuple, _iterate_held(value_type)))


def _holds_non_json(value_type: StepValueType) -> bool:
    if value_type.kind in _NON_JSON_KINDS:
        return True
    return any(map(_holds_non_json, _iterate_held(value_type)))


def _iterate_held(value_type: StepValueType) -> Iterator[StepValueType]:
    yield from value_type.items or ()
    yield from (field.type for field in value_type.fields or ())


def _build_default(value: object, budget: _TypeBudget, depth: int = 0) -> tuple[bool, object]:
    budget.record_node()
    if depth > _MAX_DEFAULT_DEPTH:
        return False, None
    match value:
        # Before str and int, which a StrEnum or an IntEnum member also is.
        case Enum():
            return _build_default(value.value, budget, depth)
        case None | bool():
            return True, value
        case int():
            return (True, value) if abs(value) <= _MAX_SAFE_INTEGER else (False, None)
        case str():
            return (True, value) if is_utf8(value) else (False, None)
        case float():
            return (True, value) if math.isfinite(value) else (False, None)
        case BaseModel():
            return _build_default_entries(build_written_fields(value), budget, depth)
        case list():
            return _build_default_members(value, budget, depth)
        case dict():
            return _build_default_entries(value, budget, depth)
        case _:
            return False, None


def is_utf8(value: str) -> bool:
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


def _build_default_members(
    values: list[object], budget: _TypeBudget, depth: int
) -> tuple[bool, object]:
    built = [_build_default(member, budget, depth + 1) for member in values]
    if not all(is_readable for is_readable, _ in built):
        return False, None
    return True, [member for _, member in built]


def _build_default_entries(
    entries: Mapping[Any, object], budget: _TypeBudget, depth: int
) -> tuple[bool, object]:
    # A key that is not a str would write as one, and WorkflowValue reserves a leading ``$``.
    if not all(type(key) is str and is_utf8(key) and not key.startswith("$") for key in entries):
        return False, None
    built = {key: _build_default(entry, budget, depth + 1) for key, entry in entries.items()}
    if not all(is_readable for is_readable, _ in built.values()):
        return False, None
    return True, {key: entry for key, (_, entry) in built.items()}


_NON_JSON_KINDS: Final = frozenset(
    {
        StepValueKind.NETWORK,
        StepValueKind.ATTRIBUTE_CHANGES,
        StepValueKind.BOUND_CHANGE,
    }
)

_SCALAR_KINDS: Final[tuple[tuple[object, StepValueKind], ...]] = (
    (Network, StepValueKind.NETWORK),
    (NetworkRef, StepValueKind.NETWORK_REF),
    (bool, StepValueKind.BOOLEAN),
    (int, StepValueKind.INTEGER),
    (float, StepValueKind.NUMBER),
    (str, StepValueKind.STRING),
)
