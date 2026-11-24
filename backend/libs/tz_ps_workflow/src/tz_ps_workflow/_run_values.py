from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from pydantic import JsonValue, TypeAdapter, ValidationError
from tz_ps_datawarehouse import NetworkNotFoundError, ProjectNotFoundError
from tz_ps_models import NetworkRef

from tz_ps_conductor import Network, Project
from tz_ps_workflow._frameworks import is_other_framework
from tz_ps_workflow._graph import Variable, WorkflowGraph
from tz_ps_workflow._types import build_type_text
from tz_ps_workflow._values import validate_plain_value, validate_value_type
from tz_ps_workflow.errors import (
    FrameworkMismatchError,
    InvalidRunValuesError,
    MissingArgumentError,
    RunValueFailure,
    TypeMismatchError,
    UnsavedNetworkError,
    WorkflowError,
)


def build_run_values(graph: WorkflowGraph, given: Mapping[str, object]) -> dict[str, object]:
    """A value for every variable, a default included, with each network variable pinned to a
    version, so a run reads what was current when it started."""
    for name in given:
        graph.get_variable(name)
    return {variable.name: _build_value(variable, given) for variable in graph.variables}


def build_stored_run_values(graph: WorkflowGraph, given: Mapping[str, object]) -> dict[str, object]:
    """The values of a run of a stored workflow, with every refused variable in one
    ``InvalidRunValuesError``. A ``NetworkRef`` that names a version that is not current, or
    a network no project holds, is refused, so the run runs the version the modeller saw:
    decision 1 of #1439."""
    values: dict[str, object] = {}
    failures = [
        RunValueFailure(name, f"the workflow {graph.name!r} has no variable {name!r}")
        for name in given
        if graph.find_variable(name) is None
    ]
    for variable in graph.variables:
        try:
            values[variable.name] = _build_current_value(variable, given)
        except (WorkflowError, NetworkNotFoundError, ProjectNotFoundError) as refused:
            failures.append(RunValueFailure(variable.name, _read_message(refused)))
    if failures:
        raise InvalidRunValuesError(failures)
    return values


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


def _parse_earlier_value(variable: Variable, serialized: JsonValue) -> object:
    try:
        return _build_adapter(variable).validate_python(serialized)
    except ValidationError as error:
        raise TypeMismatchError(
            f"the earlier run gives the variable {variable.name!r} the value {serialized!r}, "
            f"which is not {build_type_text(variable.value_type)}"
        ) from error


def _serialize_value(variable: Variable, value: object) -> JsonValue:
    serialized: JsonValue = _build_adapter(variable).dump_python(value, mode="json")
    return serialized


def _build_value(variable: Variable, given: Mapping[str, object]) -> object:
    value = _get_given_value(variable, given)
    if variable.framework is not None:
        return _get_pinned_network(variable, value)
    return _validate_plain_value(variable, value)


def _validate_plain_value(variable: Variable, value: object) -> object:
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
    _validate_framework(variable, network, record.framework_name)
    return network.model_copy(update={"version_id": record.version.version_id})


def _validate_framework(variable: Variable, network: NetworkRef, framework_name: str) -> None:
    if is_other_framework(framework_name, variable.framework):
        raise FrameworkMismatchError(
            f"the variable {variable.name!r} must be a {variable.framework} network; "
            f"{network.name!r} is {framework_name}"
        )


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


def _build_current_value(variable: Variable, given: Mapping[str, object]) -> object:
    value = _parse_json_value(variable, _get_given_value(variable, given))
    if variable.framework is None:
        return _validate_plain_value(variable, value)
    return _get_current_network(variable, _build_network_ref(variable.name, value))


def _parse_json_value(variable: Variable, value: object) -> object:
    """A value the HTTP route took from JSON becomes the variable's own type, so a mapping
    becomes a ``NetworkRef``. A value the type refuses is answered unchanged, so the checks
    below raise this package's own error rather than pydantic's."""
    try:
        return _build_adapter(variable).validate_python(value)
    except ValidationError:
        return value


def _get_current_network(variable: Variable, network: NetworkRef) -> NetworkRef:
    record = Project.get(network.project).get_network_record(network.name)
    current = record.version.version_id
    if network.version_id not in (None, current):
        raise TypeMismatchError(
            f"the variable {variable.name!r} names the version {network.version_id!r} of the "
            f"network {network.name!r}, which is not its current version {current!r}; "
            "reload the network, or give no version"
        )
    _validate_framework(variable, network, record.framework_name)
    return network.model_copy(update={"version_id": current})


def _read_message(refused: Exception) -> str:
    """A KeyError's ``str`` is the repr of its argument, so it would carry quotes."""
    if isinstance(refused, KeyError):
        return str(refused.args[0])
    return str(refused)
