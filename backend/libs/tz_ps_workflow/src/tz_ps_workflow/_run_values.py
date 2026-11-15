from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from pydantic import JsonValue, TypeAdapter, ValidationError
from tz_ps_models import NetworkRef

from tz_ps_composer import Network, Project
from tz_ps_workflow._frameworks import is_other_framework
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
    version, so a run reads what was current when it started."""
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


def build_run_from_values(
    graph: WorkflowGraph, earlier: Mapping[str, JsonValue], given: Mapping[str, object]
) -> dict[str, object]:
    """``given``, and the value that an earlier run of other code wrote for each other variable
    of ``graph``, through the type that ``graph`` gives it."""
    kept = {
        variable.name: _parse_earlier_value(variable, earlier[variable.name])
        for variable in graph.variables
        if variable.name in earlier and variable.name not in given
    }
    return {**kept, **given}


def _parse_earlier_value(variable: Variable, serialized: JsonValue) -> object:
    try:
        return _build_adapter(variable).validate_python(serialized)
    except ValidationError as error:
        raise TypeMismatchError(
            f"the earlier run gives the variable {variable.name!r} the value {serialized!r}, "
            f"which is not {build_type_text(variable.value_type)}"
        ) from error


def _build_adapter(variable: Variable) -> TypeAdapter[Any]:
    return TypeAdapter(variable.value_type)


def _serialize_value(variable: Variable, value: object) -> JsonValue:
    serialized: JsonValue = _build_adapter(variable).dump_python(value, mode="json")
    return serialized


def _build_value(variable: Variable, given: Mapping[str, object]) -> object:
    value = _get_given_value(variable, given)
    if variable.framework is not None:
        return _get_pinned_network(variable, value)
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


def _get_pinned_network(variable: Variable, value: object) -> NetworkRef:
    network = _build_network_ref(variable.name, value)
    record = Project.get(network.project).get_network_record(
        network.name, version_id=network.version_id
    )
    if is_other_framework(record.framework_name, variable.framework):
        raise FrameworkMismatchError(
            f"the variable {variable.name!r} must be a {variable.framework} network; "
            f"{network.name!r} is {record.framework_name}"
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
