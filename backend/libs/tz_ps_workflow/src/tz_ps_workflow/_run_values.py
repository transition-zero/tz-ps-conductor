from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from pydantic import JsonValue, TypeAdapter
from tz_ps_models import NetworkRef

from tz_ps_composer import Network, Project
from tz_ps_workflow._frameworks import is_same_framework
from tz_ps_workflow._graph import Variable, WorkflowGraph
from tz_ps_workflow._types import build_type_text
from tz_ps_workflow._values import validate_plain_value, validate_value_type
from tz_ps_workflow.errors import (
    FrameworkMismatchError,
    MissingArgumentError,
    TypeMismatchError,
    UnsavedNetworkError,
)


def build_run_values(graph: WorkflowGraph, given: Mapping[str, object]) -> dict[str, object]:
    """A value for every variable, a default included, with each network variable pinned to a
    version, so a run reads what was current when it started. Refuses a network of another
    framework than its variable's."""
    for name in given:
        graph.get_variable(name)
    return {variable.name: _build_value(variable, given) for variable in graph.variables}


def serialize_run_values(
    graph: WorkflowGraph, values: Mapping[str, object]
) -> dict[str, JsonValue]:
    return {
        variable.name: _serialize_value(variable, values[variable.name])
        for variable in graph.variables
    }


def parse_run_values(
    graph: WorkflowGraph, serialized: Mapping[str, JsonValue]
) -> dict[str, object]:
    """The values that ``serialize_run_values`` wrote, each through its variable's type."""
    return {
        variable.name: _build_adapter(variable).validate_python(serialized[variable.name])
        for variable in graph.variables
    }


def _build_adapter(variable: Variable) -> TypeAdapter[Any]:
    return TypeAdapter(variable.value_type)


def _serialize_value(variable: Variable, value: object) -> JsonValue:
    serialized: JsonValue = _build_adapter(variable).dump_python(value, mode="json")
    return serialized


def _build_value(variable: Variable, given: Mapping[str, object]) -> object:
    value = _get_given_value(variable, given)
    if variable.framework is not None:
        return _get_pinned_network(variable.name, variable.framework, value)
    place = f"the variable {variable.name!r}"
    validate_plain_value(value, place)
    validate_value_type(value, variable.value_type, place)
    return value


def _get_given_value(variable: Variable, given: Mapping[str, object]) -> object:
    if variable.name in given:
        return given[variable.name]
    if variable.has_default:
        return variable.default
    raise MissingArgumentError(
        f"the run gives the variable {variable.name!r} no value, and it has no default"
    )


def _get_pinned_network(name: str, framework: str, value: object) -> NetworkRef:
    network = _build_network_ref(name, value)
    record = Project.get(network.project).get_network_record(
        network.name, version_id=network.version_id
    )
    if not is_same_framework(record.framework_name, framework):
        raise FrameworkMismatchError(
            f"the variable {name!r} must be a {framework} network; {network.name!r} is "
            f"{record.framework_name}"
        )
    return network.model_copy(update={"version_id": record.version.version_id})


def _build_network_ref(name: str, value: object) -> NetworkRef:
    if isinstance(value, NetworkRef):
        return value
    if not isinstance(value, Network):
        raise TypeMismatchError(
            f"the variable {name!r} holds {value!r}, which is not "
            f"{build_type_text(NetworkRef)} or a saved Network"
        )
    if value.has_unsaved_changes:
        raise UnsavedNetworkError(
            f"the variable {name!r} holds the network {value.name!r}, which has "
            "changes that are not saved; save it, or give a NetworkRef"
        )
    return NetworkRef(project=value.project_name, name=value.name, version_id=value.version)
