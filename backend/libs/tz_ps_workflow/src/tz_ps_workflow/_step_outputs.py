from __future__ import annotations

import json
import math
from collections.abc import Mapping
from enum import Enum
from typing import Any, Final

from pydantic import BaseModel, ConfigDict, JsonValue, TypeAdapter
from tz_ps_models import HandoverKeys, ObjectKey
from tz_ps_ports import ObjectNotFoundError, ObjectStore

from tz_ps_composer import Network
from tz_ps_workflow._step_objects import build_handover_keys, build_step_prefix
from tz_ps_workflow.errors import StepOutputNotRecordedError, UnsupportedValueError

_RECORDED: Final = "recorded"

_RECORD_FILE: Final = "output.json"

_VALUE: Final = "value"

_NETWORK: Final = "network"

_MODEL: Final = "model"

_PLAIN: Final = "plain"

# A model's own config refuses a second one, so the annotation sits inside a tuple.
_ARBITRARY_TYPES: Final = ConfigDict(arbitrary_types_allowed=True)

_ANY: Final[TypeAdapter[Any]] = TypeAdapter(Any)


class StepOutputs:
    """The output of each RECORD step of one run, under
    ``workflow-run/<run_id>/<step key>/recorded/``: each ``Network`` as a handover, and the
    rest as one JSON object. Nothing is pickled."""

    def __init__(
        self, run_id: str, object_store: ObjectStore, output_types: Mapping[str, object]
    ) -> None:
        """``output_types`` holds the return type of each step, by step id."""
        self._run_id = run_id
        self._object_store = object_store
        self._output_types: dict[str, Any] = dict(output_types)

    def write_output(self, step_key: str, output: object) -> str:
        """Answers the JSON record that it wrote, which ``load_output`` reads back."""
        prefix = self._build_prefix(step_key)
        record = json.dumps({_VALUE: _write_value(output, f"{prefix}/{_VALUE}")})
        with self._object_store.open_for_write(ObjectKey(f"{prefix}/{_RECORD_FILE}")) as stream:
            stream.write(record.encode("utf-8"))
        return record

    def read_output(self, step_key: str) -> object:
        """Raises StepOutputNotRecordedError when the step kept no output."""
        return self.load_output(step_key, self._read_record(step_key))

    def load_output(self, step_key: str, record: str) -> object:
        node = json.loads(record)[_VALUE]
        # Only a step of this run's workflow keeps an output, and its last key part is its id.
        adapter = _build_adapter(self._output_types[step_key.rsplit("/", 1)[-1]])
        (output,) = adapter.validate_python((_load_value(node),))
        return output

    def _read_record(self, step_key: str) -> str:
        key = ObjectKey(f"{self._build_prefix(step_key)}/{_RECORD_FILE}")
        try:
            stream = self._object_store.open_for_read_seekable(key)
        except ObjectNotFoundError:
            raise _build_not_recorded_error(step_key) from None
        with stream:
            return stream.read().decode("utf-8")

    def _build_prefix(self, step_key: str) -> str:
        return f"{build_step_prefix(self._run_id, step_key)}/{_RECORDED}"


def _build_adapter(output_type: Any) -> TypeAdapter[tuple[Any]]:
    return TypeAdapter(tuple[output_type], config=_ARBITRARY_TYPES)


def _build_not_recorded_error(step_key: str) -> StepOutputNotRecordedError:
    return StepOutputNotRecordedError(
        f"the step {step_key!r} has no recorded output: a RECOMPUTE step keeps none, and a "
        "RECORD step keeps one when it answers"
    )


def _write_value(value: object, prefix: str) -> JsonValue:
    """Writes each ``Network`` in ``value`` as a handover under ``prefix``, and answers the
    JSON node that names it."""
    if isinstance(value, Network):
        return {_NETWORK: _write_network(value, prefix)}
    if isinstance(value, BaseModel):
        return {_MODEL: _write_fields(value, prefix)}
    return {_PLAIN: _serialize_plain_value(value, prefix)}


def _write_network(network: Network, prefix: str) -> JsonValue:
    keys = build_handover_keys(prefix)
    network.write_handover(keys)
    dumped: JsonValue = keys.model_dump(mode="json")
    return dumped


def _write_fields(model: BaseModel, prefix: str) -> JsonValue:
    return {
        name: _write_value(getattr(model, name), f"{prefix}/{name}")
        for name in type(model).model_fields
    }


def _serialize_plain_value(value: object, prefix: str) -> JsonValue:
    """JSON holds no infinity and no NaN, and pydantic writes either as null."""
    _validate_finite_numbers(value, prefix)
    plain: JsonValue = _ANY.dump_python(value, mode="json")
    return plain


def _validate_finite_numbers(value: object, prefix: str) -> None:
    if isinstance(value, Enum):
        _validate_finite_numbers(value.value, prefix)
    if isinstance(value, float) and not math.isfinite(value):
        raise UnsupportedValueError(
            f"the step output at {prefix!r} holds {value!r}, and a plain value holds only "
            "finite floats"
        )
    if isinstance(value, tuple | list):
        for held in value:
            _validate_finite_numbers(held, prefix)
    if isinstance(value, dict):
        for held in [*value, *value.values()]:
            _validate_finite_numbers(held, prefix)


def _load_value(node: JsonValue) -> object:
    """Reads each handover that ``node`` names. A model's fields come back as a mapping,
    which the output type then validates."""
    assert isinstance(node, Mapping)
    ((kind, held),) = node.items()
    if kind == _NETWORK:
        return Network.load_handover(HandoverKeys.model_validate(held))
    if kind == _MODEL:
        assert isinstance(held, Mapping)
        return {name: _load_value(field) for name, field in held.items()}
    return held
