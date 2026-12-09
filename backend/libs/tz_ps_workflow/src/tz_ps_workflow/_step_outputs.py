from __future__ import annotations

import functools
import json
import logging
import math
import numbers
import pkgutil
import types
from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass
from enum import Enum
from typing import Any, Final, Union, get_args, get_origin

from pydantic import BaseModel, ConfigDict, JsonValue, TypeAdapter
from tz_ps_models import HandoverKeys, ObjectKey
from tz_ps_ports import ObjectNotFoundError, ObjectStore

from tz_ps_conductor import Network
from tz_ps_workflow._loops import LoopResult
from tz_ps_workflow._step_keys import is_pass_number, parse_step_key
from tz_ps_workflow._step_objects import (
    build_handover_keys,
    build_handover_keys_with_run_values,
    build_step_prefix,
)
from tz_ps_workflow._types import build_type_text
from tz_ps_workflow.errors import (
    StepOutputNotKeptError,
    StepOutputNotRecordedError,
    TypeMismatchError,
    UnreadableOutputError,
    UnsupportedValueError,
)

_RECORDED: Final = "recorded"

_RECORD_FILE: Final = "output.json"

_VALUE: Final = "value"

# Where a solve of the step writes its target, which the step's record may name.
_OUTPUT: Final = "output"

_NETWORK: Final = "network"

_MODEL: Final = "model"

_CLASS: Final = "class"

_FIELDS: Final = "fields"

_PLAIN: Final = "plain"

_LOOP_RESULT: Final = "loop_result"

_TUPLE: Final = "tuple"

_IS_CONVERGED: Final = "is_converged"

# A model's own config refuses a second one, so the annotation sits inside a tuple.
_ARBITRARY_TYPES: Final = ConfigDict(arbitrary_types_allowed=True)

_ANY: Final[TypeAdapter[Any]] = TypeAdapter(Any)

_UNION_ORIGINS: Final = frozenset({Union, types.UnionType})

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class OutputTypes:
    """``outputs`` holds, by id, the return type of each step and the output type of each
    loop, and ``passed`` holds, by the id of each loop, the type that it passes from pass to
    pass."""

    outputs: Mapping[str, object]
    passed: Mapping[str, object]

    def get_output_type(self, step_key: str) -> Any:
        *owners, last = parse_step_key(step_key)
        if is_pass_number(last):
            return self.passed[owners[-1]]
        return self.outputs[last]


class StepOutputs:
    """The output of each RECORD step, each pass and each loop of one run, under
    ``workflow-run/<run_id>/<step key>/recorded/``: each ``Network`` as a handover, and the
    rest as one JSON object. Nothing is pickled."""

    def __init__(
        self,
        run_id: str,
        object_store: ObjectStore,
        output_types: OutputTypes,
        read_recording_run_id: Callable[[str], str] | None = None,
    ) -> None:
        """``read_recording_run_id`` answers the run that recorded the output of a step key,
        which for a reused row is an earlier run. With none, this run recorded each output."""
        self._run_id = run_id
        self._object_store = object_store
        self._output_types = output_types
        self._read_recording_run_id = read_recording_run_id

    def write_output(self, step_key: str, output: object) -> str:
        """Answers the JSON record that it wrote, which ``load_output`` reads back."""
        place = _Place(
            f"{self._build_prefix(step_key)}/{_VALUE}",
            build_step_prefix(self._run_id, step_key),
            [],
        )
        try:
            return self._write_record(step_key, output, place)
        except BaseException:
            # No record names a handover of a write that did not finish, so nothing frees it.
            self._discard_handovers(place.written)
            raise

    def _write_record(self, step_key: str, output: object, place: _Place) -> str:
        record = json.dumps({_VALUE: _write_value(output, self._get_output_type(step_key), place)})
        key = ObjectKey(f"{self._build_prefix(step_key)}/{_RECORD_FILE}")
        with self._object_store.open_for_write(key) as stream:
            stream.write(record.encode("utf-8"))
        return record

    def _discard_handovers(self, written: list[HandoverKeys]) -> None:
        for keys in written:
            self._discard_object(keys.topology)
            self._discard_object(keys.series)

    def read_output(self, step_key: str) -> object:
        """Raises StepOutputNotRecordedError when the step kept no output."""
        return self.read_output_of_run(self._read_run_id(step_key), step_key)

    def read_output_of_run(self, run_id: str, step_key: str) -> object:
        """Raises StepOutputNotRecordedError when that run kept no output of the step."""
        return self.load_output(step_key, self._read_record(run_id, step_key))

    def has_output_of_run(self, run_id: str, step_key: str) -> bool:
        """The record and every object that it names, because a run of a release that kept the
        network of a solve alone holds a record whose network is gone, and a start that read
        the record alone would fail at its first reuse."""
        try:
            record = self._read_record(run_id, step_key)
        except StepOutputNotRecordedError:
            return False
        return self._has_every_network(json.loads(record)[_VALUE])

    def _has_every_network(self, node: JsonValue) -> bool:
        return all(
            self._object_store.exists(key)
            for keys in _iterate_network_keys(node)
            for key in (keys.topology, keys.series)
        )

    def load_output(self, step_key: str, record: str) -> object:
        node = json.loads(record)[_VALUE]
        try:
            return _load_value(node, self._get_output_type(step_key))
        except Exception:
            self._validate_networks_kept(node)
            raise

    def _validate_networks_kept(self, node: JsonValue) -> None:
        """Asked after a read failed: a discard that took one object of a handover and left
        the other answers with an error of the parquet reader's own, not with an absence. A
        handover that is whole leaves the read's own error to the caller."""
        for keys in _iterate_network_keys(node):
            for key in (keys.topology, keys.series):
                if not self._object_store.exists(key):
                    raise _build_not_kept_error(keys)

    def read_output_field(self, step_key: str, attributes: tuple[str, ...]) -> object:
        """Loads the field alone, so a field of an output that holds a network reads no
        handover. Raises StepOutputNotRecordedError when the step kept no output."""
        node = json.loads(self._read_record(self._read_run_id(step_key), step_key))[_VALUE]
        return _load_field(node, self._get_output_type(step_key), attributes)

    def normalise_output(self, step_key: str, output: object) -> object:
        """A numpy number becomes the ``float`` or ``int`` that the step declares, as a replay
        reads it, so a division by zero in a condition raises."""
        return _normalise_number(output, self._get_output_type(step_key))

    def _get_output_type(self, step_key: str) -> Any:
        return self._output_types.get_output_type(step_key)

    def _read_run_id(self, step_key: str) -> str:
        if self._read_recording_run_id is None:
            return self._run_id
        return self._read_recording_run_id(step_key)

    def _read_record(self, run_id: str, step_key: str) -> str:
        try:
            stream = self._object_store.open_for_read_seekable(_build_record_key(run_id, step_key))
        except ObjectNotFoundError:
            raise _build_not_recorded_error(step_key) from None
        with stream:
            return stream.read().decode("utf-8")

    def _discard_object(self, key: ObjectKey) -> None:
        try:
            self._object_store.discard(key)
        except Exception:
            logger.exception("a write that failed could not discard the object %s", key)

    def _build_prefix(self, step_key: str) -> str:
        return f"{build_step_prefix(self._run_id, step_key)}/{_RECORDED}"


@dataclass(frozen=True)
class _Place:
    """Where a value's objects go, the prefix of the step that owns them, and the handovers
    this write wrote, which a write that fails frees."""

    prefix: str
    step_prefix: str
    written: list[HandoverKeys]

    def build_inside(self, part: str) -> _Place:
        return _Place(f"{self.prefix}/{part}", self.step_prefix, self.written)

    def holds(self, keys: HandoverKeys) -> bool:
        """Only a handover this step owns. A record must name no object that another step,
        another run or a failed write can free: the solve step frees its own input while the
        run is live, and a step key is a prefix of the keys of the steps inside it."""
        return keys.topology.startswith(_build_owned_prefixes(self.step_prefix))


def _build_record_key(run_id: str, step_key: str) -> ObjectKey:
    return ObjectKey(f"{_build_prefix(run_id, step_key)}/{_RECORD_FILE}")


def _build_prefix(run_id: str, step_key: str) -> str:
    return f"{build_step_prefix(run_id, step_key)}/{_RECORDED}"


def _build_owned_prefixes(step_prefix: str) -> tuple[str, str]:
    """The step's own record, and the target of a solve that ran under the step's own key.
    The step's input is left out: the solve step frees it once the solve has an outcome."""
    return (f"{step_prefix}/{_RECORDED}/", f"{step_prefix}/{_OUTPUT}/")


def _iterate_network_keys(node: JsonValue) -> Iterator[HandoverKeys]:
    """Walks every node kind that can hold a network: a model's fields, a tuple's members
    and a loop result's value."""
    if isinstance(node, list):
        for member in node:
            yield from _iterate_network_keys(member)
        return
    if not isinstance(node, Mapping):
        return
    ((kind, held),) = node.items()
    if kind == _NETWORK:
        yield HandoverKeys.model_validate(held)
    elif kind == _MODEL:
        assert isinstance(held, Mapping)
        fields = held[_FIELDS]
        assert isinstance(fields, Mapping)
        for field in fields.values():
            yield from _iterate_network_keys(field)
    elif kind == _TUPLE:
        yield from _iterate_network_keys(held)
    elif kind == _LOOP_RESULT:
        assert isinstance(held, Mapping)
        yield from _iterate_network_keys(held[_VALUE])


def _normalise_number(value: object, output_type: object) -> object:
    if isinstance(value, bool) or not isinstance(value, numbers.Real):
        return value
    if output_type is float:
        return float(value)
    if output_type is int and isinstance(value, numbers.Integral):
        return int(value)
    return value


def _build_adapter(output_type: Any) -> TypeAdapter[tuple[Any]]:
    return TypeAdapter(tuple[output_type], config=_ARBITRARY_TYPES)


def _build_not_recorded_error(step_key: str) -> StepOutputNotRecordedError:
    if is_pass_number(parse_step_key(step_key)[-1]):
        return StepOutputNotRecordedError(
            f"the pass {step_key!r} has no recorded output: a pass keeps one when it ends, and a "
            "run from an earlier release keeps none"
        )
    return StepOutputNotRecordedError(
        f"the step {step_key!r} has no recorded output: a RECOMPUTE step keeps none, a RECORD "
        "step keeps one when it answers, and a loop keeps one when it ends"
    )


def _write_value(value: object, declared_type: Any, place: _Place) -> JsonValue:
    """Writes each ``Network`` in ``value`` as a handover at ``place``, and answers the JSON
    node that names it."""
    if isinstance(value, Network):
        return {_NETWORK: _write_network(value, place)}
    if isinstance(value, BaseModel):
        return {_MODEL: _write_model(value, declared_type, place)}
    if isinstance(value, LoopResult):
        return {_LOOP_RESULT: _write_loop_result(value, declared_type, place)}
    if isinstance(value, tuple) and _holds_a_network_or_a_model(value):
        return {_TUPLE: _write_tuple(value, declared_type, place)}
    return {_PLAIN: serialize_plain_value(value, f"the step output at {place.prefix!r}")}


def _holds_a_network_or_a_model(value: tuple[object, ...]) -> bool:
    """A tuple of plain values stays a plain node, so a record written before a tuple could
    hold a network still reads back. A tuple of tuples is read to its deepest member."""
    return any(
        _holds_a_network_or_a_model(member)
        if isinstance(member, tuple)
        else isinstance(member, Network | BaseModel)
        for member in value
    )


def _write_tuple(value: tuple[object, ...], declared_type: Any, place: _Place) -> JsonValue:
    types = _list_member_types(declared_type, len(value))
    return [
        _write_value(member, member_type, place.build_inside(str(position)))
        for position, (member, member_type) in enumerate(zip(value, types, strict=True))
    ]


def _list_member_types(declared_type: Any, count: int) -> list[Any]:
    """``tuple[X, ...]`` declares one type for every member, and ``tuple[X, Y]`` one each."""
    arguments = get_args(_find_tuple_type(declared_type))
    if arguments[-1:] == (Ellipsis,):
        return [arguments[0]] * count
    return list(arguments)


def _find_tuple_type(declared_type: Any) -> Any:
    """``tuple[X, ...] | None`` declares the members of its tuple alternative, not of the
    union, whose arguments are the tuple itself and NoneType."""
    if get_origin(declared_type) not in _UNION_ORIGINS:
        return declared_type
    tuples = [member for member in get_args(declared_type) if get_origin(member) is tuple]
    return tuples[0] if len(tuples) == 1 else declared_type


def _write_loop_result(result: LoopResult[object], declared_type: Any, place: _Place) -> JsonValue:
    (value_type,) = get_args(declared_type)
    value = _write_value(result.value, value_type, place.build_inside(_VALUE))
    return {_VALUE: value, _IS_CONVERGED: result.is_converged}


def _write_network(network: Network, place: _Place) -> JsonValue:
    """A network that still holds the content of a handover of this step names that
    handover, so a solved network is kept once and not twice."""
    keys = network.find_unchanged_handover()
    if keys is None or not place.holds(keys):
        keys = _build_network_handover_keys(network, place.prefix)
        network.write_handover(keys)
        place.written.append(keys)
    dumped: JsonValue = keys.model_dump(mode="json")
    return dumped


def _build_network_handover_keys(network: Network, prefix: str) -> HandoverKeys:
    if network.has_run_values:
        return build_handover_keys_with_run_values(prefix)
    return build_handover_keys(prefix)


def _write_model(model: BaseModel, declared_type: Any, place: _Place) -> JsonValue:
    recorded = _find_parametrised_member(type(model), declared_type) or type(model)
    _validate_readable_class(recorded, declared_type, place.prefix)
    return {_CLASS: _build_class_name(recorded), _FIELDS: _write_fields(model, recorded, place)}


def _find_parametrised_member(
    model_class: type[BaseModel], declared_type: Any
) -> type[BaseModel] | None:
    """The one parametrisation of ``model_class`` that ``declared_type`` holds, for a generic
    model built with no type argument, such as ``BranchResults(outcomes=...)``. Its own name
    names no class that an import resolves, and its fields keep their type parameters."""
    if model_class.__pydantic_generic_metadata__["parameters"] == ():
        return None
    origin = _find_generic_origin(model_class)
    members = [
        member
        for member in _list_model_classes(declared_type).values()
        if _find_generic_origin(member) is origin
    ]
    return members[0] if len(members) == 1 else None


def _find_generic_origin(model_class: type[BaseModel]) -> type[BaseModel]:
    origin: type[BaseModel] | None = model_class.__pydantic_generic_metadata__["origin"]
    return origin or model_class


def _validate_readable_class(model_class: type[BaseModel], declared_type: Any, prefix: str) -> None:
    """The read imports a class that is not a member by its name, and the name of a
    parametrised generic class holds its arguments, so no import resolves it."""
    is_parametrised = model_class.__pydantic_generic_metadata__["origin"] is not None
    if is_parametrised and _build_class_name(model_class) not in _list_model_classes(declared_type):
        raise UnsupportedValueError(
            f"the step output at {prefix!r} holds the parametrised generic model "
            f"{model_class.__qualname__!r}, and only a declared member can be one"
        )


def _build_class_name(model_class: type[BaseModel]) -> str:
    return f"{model_class.__module__}.{model_class.__qualname__}"


def _write_fields(model: BaseModel, recorded: type[BaseModel], place: _Place) -> JsonValue:
    """``recorded`` is the class the record names, whose annotations hold the type argument
    of a generic model that was built with none."""
    return {
        name: _write_value(getattr(model, name), field.annotation, place.build_inside(name))
        for name, field in recorded.model_fields.items()
    }


def serialize_plain_value(value: object, place: str) -> JsonValue:
    """JSON holds no infinity and no NaN, and pydantic writes either as null. ``place`` opens
    the message of the error, as ``the item of the pass 'years/2'``."""
    _validate_finite_numbers(value, place)
    _validate_dict_keys(value, place)
    plain: JsonValue = _ANY.dump_python(value, mode="json")
    return plain


def _validate_finite_numbers(value: object, place: str) -> None:
    for held in _iterate_held_values(value):
        if isinstance(held, float) and not math.isfinite(held):
            raise UnsupportedValueError(
                f"{place} holds {held!r}, and a plain value holds only finite floats"
            )


def _validate_dict_keys(value: object, place: str) -> None:
    """JSON writes a tuple key as a string, which no read turns back into a tuple."""
    for held in _iterate_held_values(value):
        if isinstance(held, dict) and any(isinstance(key, tuple) for key in held):
            raise UnsupportedValueError(
                f"{place} holds a dict with a tuple key, and a plain value holds no tuple key"
            )


def _iterate_held_values(value: object) -> Iterator[object]:
    yield value
    if isinstance(value, Enum):
        yield from _iterate_held_values(value.value)
    if isinstance(value, tuple | list):
        for held in value:
            yield from _iterate_held_values(held)
    if isinstance(value, dict):
        for held in [*value, *value.values()]:
            yield from _iterate_held_values(held)


def _load_value(node: JsonValue, output_type: Any) -> object:
    assert isinstance(node, Mapping)
    ((kind, held),) = node.items()
    if kind == _NETWORK:
        _validate_the_type_takes_a_network(output_type)
        return _load_network(HandoverKeys.model_validate(held))
    if kind == _MODEL:
        assert isinstance(held, Mapping)
        return _load_model(held, output_type)
    if kind == _LOOP_RESULT:
        return _load_loop_result(held, output_type)
    if kind == _TUPLE:
        return _load_tuple(held, output_type)
    (plain,) = _build_adapter(output_type).validate_python((held,))
    return plain


def _load_tuple(held: JsonValue, output_type: Any) -> tuple[object, ...]:
    assert isinstance(held, list)
    types = _list_member_types(output_type, len(held))
    return tuple(
        _load_value(member, member_type) for member, member_type in zip(held, types, strict=True)
    )


def _validate_the_type_takes_a_network(output_type: Any) -> None:
    """A run from a step reads the earlier run's record through the type that the new code
    gives the step, so a step replaced by one that answers something else would otherwise
    hand a network to a condition that reads a bool."""
    if Network not in _list_type_members(output_type):
        raise TypeMismatchError(
            f"the recorded output is a network, and the step that reads it answers "
            f"{build_type_text(output_type)}"
        )


def _load_loop_result(held: JsonValue, output_type: Any) -> LoopResult[object]:
    assert isinstance(held, Mapping) and isinstance(held[_IS_CONVERGED], bool)
    (value_type,) = get_args(output_type)
    return LoopResult(_load_value(held[_VALUE], value_type), held[_IS_CONVERGED])


def _load_network(keys: HandoverKeys) -> Network:
    try:
        return Network.load_handover(keys)
    except ObjectNotFoundError:
        raise _build_not_kept_error(keys) from None


def _build_not_kept_error(keys: HandoverKeys) -> StepOutputNotKeptError:
    return StepOutputNotKeptError(
        f"the network at {keys.topology!r} is gone: a run of a release before this one kept "
        "only the network of a solve once it ended, so save an output you want to keep"
    )


def _load_field(node: JsonValue, output_type: Any, attributes: tuple[str, ...]) -> object:
    """Walks the model nodes to the field, and reads the rest of the path from the first node
    that is not a model."""
    for index, name in enumerate(attributes):
        assert isinstance(node, Mapping)
        ((kind, held),) = node.items()
        if kind != _MODEL:
            return functools.reduce(getattr, attributes[index:], _load_value(node, output_type))
        node, output_type = _get_model_field(held, output_type, name)
    return _load_value(node, output_type)


def _get_model_field(held: JsonValue, output_type: Any, name: str) -> tuple[JsonValue, Any]:
    """The stored node of the field ``name`` of a model node, and the type that it declares."""
    assert isinstance(held, Mapping) and isinstance(held[_CLASS], str)
    model_class = _get_model_class(held[_CLASS], output_type)
    fields = held[_FIELDS]
    assert isinstance(fields, Mapping)
    return fields[name], model_class.model_fields[name].annotation


def _load_model(node: Mapping[str, JsonValue], output_type: Any) -> BaseModel:
    """Does not validate, as a field validator must not run a second time and a field is
    stored by its name, not by its alias."""
    assert isinstance(node, Mapping)
    class_name, fields = node[_CLASS], node[_FIELDS]
    assert isinstance(class_name, str) and isinstance(fields, Mapping)
    model_class = _get_model_class(class_name, output_type)
    values: dict[str, Any] = {
        name: _load_value(field, model_class.model_fields[name].annotation)
        for name, field in fields.items()
    }
    return model_class.model_construct(**values)


def _get_model_class(class_name: str, output_type: Any) -> type[BaseModel]:
    members = _list_model_classes(output_type)
    if class_name in members:
        return members[class_name]
    return _load_subclass(class_name, tuple(members.values()))


def _load_subclass(class_name: str, members: tuple[type[BaseModel], ...]) -> type[BaseModel]:
    """Imports the module that ``class_name`` names, so its top-level code runs before the
    subclass check."""
    try:
        found: object = pkgutil.resolve_name(class_name)
    except (ImportError, AttributeError, ValueError) as error:
        raise _build_unreadable_error(class_name, members) from error
    if not (isinstance(found, type) and issubclass(found, members)):
        raise _build_unreadable_error(class_name, members)
    return found


def _build_unreadable_error(
    class_name: str, members: tuple[type[BaseModel], ...]
) -> UnreadableOutputError:
    declared = ", ".join(_build_class_name(member) for member in members) or "no model"
    return UnreadableOutputError(
        f"the recorded model {class_name!r} cannot be imported, or is not a subclass of the "
        f"declared {declared}"
    )


def _list_model_classes(output_type: Any) -> dict[str, type[BaseModel]]:
    return {
        _build_class_name(member): member
        for member in _list_type_members(output_type)
        if isinstance(member, type) and issubclass(member, BaseModel)
    }


def _list_type_members(output_type: Any) -> tuple[Any, ...]:
    return get_args(output_type) if get_origin(output_type) in _UNION_ORIGINS else (output_type,)
