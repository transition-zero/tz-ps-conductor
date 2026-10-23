from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any, Final

from pydantic import BaseModel, ConfigDict, JsonValue, TypeAdapter
from tz_ps_models import HandoverKeys, ObjectKey
from tz_ps_ports import ObjectNotFoundError, ObjectStore

from tz_ps_composer import Network
from tz_ps_workflow._step_objects import build_handover_keys, build_step_prefix
from tz_ps_workflow.errors import StepOutputNotRecordedError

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

    def write_output(self, step_key: str, output: object) -> None:
        prefix = self._build_prefix(step_key)
        record = {_VALUE: _encode(output, f"{prefix}/{_VALUE}")}
        with self._object_store.open_for_write(ObjectKey(f"{prefix}/{_RECORD_FILE}")) as stream:
            stream.write(json.dumps(record).encode("utf-8"))

    def read_output(self, step_key: str) -> object:
        """Raises StepOutputNotRecordedError when the step kept no output."""
        node = self._read_record(step_key)[_VALUE]
        # Only a step of this run's workflow keeps an output, and its last key part is its id.
        adapter = _build_adapter(self._output_types[step_key.rsplit("/", 1)[-1]])
        (output,) = adapter.validate_python((_decode(node),))
        return output

    def _read_record(self, step_key: str) -> dict[str, JsonValue]:
        key = ObjectKey(f"{self._build_prefix(step_key)}/{_RECORD_FILE}")
        try:
            stream = self._object_store.open_for_read_seekable(key)
        except ObjectNotFoundError:
            raise _build_not_recorded_error(step_key) from None
        with stream:
            record: dict[str, JsonValue] = json.loads(stream.read().decode("utf-8"))
        return record

    def _build_prefix(self, step_key: str) -> str:
        return f"{build_step_prefix(self._run_id, step_key)}/{_RECORDED}"


def _build_adapter(output_type: Any) -> TypeAdapter[tuple[Any]]:
    return TypeAdapter(tuple[output_type], config=_ARBITRARY_TYPES)


def _build_not_recorded_error(step_key: str) -> StepOutputNotRecordedError:
    return StepOutputNotRecordedError(
        f"the step {step_key!r} has no recorded output: a RECOMPUTE step keeps none, and a "
        "RECORD step keeps one when it answers"
    )


def _encode(value: object, prefix: str) -> JsonValue:
    if isinstance(value, Network):
        return {_NETWORK: _write_network(value, prefix)}
    if isinstance(value, BaseModel):
        return {_MODEL: _encode_fields(value, prefix)}
    plain: JsonValue = _ANY.dump_python(value, mode="json")
    return {_PLAIN: plain}


def _write_network(network: Network, prefix: str) -> JsonValue:
    keys = build_handover_keys(prefix)
    network.write_handover(keys)
    dumped: JsonValue = keys.model_dump(mode="json")
    return dumped


def _encode_fields(model: BaseModel, prefix: str) -> JsonValue:
    return {
        name: _encode(getattr(model, name), f"{prefix}/{name}") for name in type(model).model_fields
    }


def _decode(node: JsonValue) -> object:
    """A model's fields come back as a mapping, which the output type then validates."""
    assert isinstance(node, Mapping)
    ((kind, held),) = node.items()
    if kind == _NETWORK:
        return Network.load_handover(HandoverKeys.model_validate(held))
    if kind == _MODEL:
        assert isinstance(held, Mapping)
        return {name: _decode(field) for name, field in held.items()}
    return held
