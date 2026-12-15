from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager

from mcp.server import MCPServer
from mcp.server.mcpserver.exceptions import ResourceNotFoundError
from pydantic import BaseModel
from tz_ps_models import ComponentType, Framework, UnknownComponentTypeError, UnknownFrameworkError

from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.dependencies import get_runner
from tz_ps_http.framework_bodies import (
    build_component_type_description,
    build_component_type_summary_page,
    build_constraint_vocabulary,
    build_run_method_page,
    build_standard_type_page,
)
from tz_ps_http.mcp.workflow_guide import WORKFLOW_GUIDE, WORKFLOWS_URI
from tz_ps_http.workflow_reads import (
    build_workflow_parameter_type_page,
    build_workflow_step_page,
    build_workflow_variable_type_page,
)

FRAMEWORKS_URI = "conductor://frameworks"
_JSON = "application/json"


def add_reference_resources(server: MCPServer) -> None:
    @server.resource(
        f"{FRAMEWORKS_URI}/{{framework}}/component-types",
        name="component_types",
        title="Component types",
        description=(
            "Every component type the framework declares, by url token, with its description "
            "and how many fields it has."
        ),
        mime_type=_JSON,
    )
    def serialize_component_types(framework: str) -> str:
        return _serialize(
            build_component_type_summary_page(_get_framework(framework), descriptions=True)
        )

    @server.resource(
        f"{FRAMEWORKS_URI}/{{framework}}/component-types/{{component_type}}",
        name="component_type",
        title="Component type",
        description=(
            "One component type: each field's description, unit, default, whether it takes a "
            "series, and what it references. Name the type by any spelling."
        ),
        mime_type=_JSON,
    )
    def get_component_type(framework: str, component_type: str) -> str:
        found = _get_framework(framework)
        declared = _get_component_type(found, component_type)
        return _serialize(
            build_component_type_description(declared, found.component_types, descriptions=True)
        )

    @server.resource(
        f"{FRAMEWORKS_URI}/{{framework}}/component-types/{{component_type}}/standard-types",
        name="standard_types",
        title="Standard types",
        description=(
            "The catalogue the framework ships for one component type, which a field may "
            "name in place of a component."
        ),
        mime_type=_JSON,
    )
    def serialize_standard_types(framework: str, component_type: str) -> str:
        found = _get_framework(framework)
        return _serialize(
            build_standard_type_page(found, _get_component_type(found, component_type))
        )

    @server.resource(
        f"{FRAMEWORKS_URI}/{{framework}}/methods",
        name="methods",
        title="Solve methods",
        description=(
            "The methods solve_network may run, the default first, each with the options it "
            "takes in solve_params. A solver choice offers only what this machine can solve with."
        ),
        mime_type=_JSON,
    )
    def serialize_methods(framework: str) -> str:
        found = _get_framework(framework)
        return _serialize(
            build_run_method_page(get_runner().list_methods(found.name), descriptions=True)
        )

    @server.resource(
        f"{FRAMEWORKS_URI}/{{framework}}/constraint-vocabulary",
        name="constraint_vocabulary",
        title="Constraint vocabulary",
        description=(
            "The quantities a custom constraint may name, each with the filter keys it takes, "
            "and the keys a run's measures may be grouped and filtered by."
        ),
        mime_type=_JSON,
    )
    def get_constraint_vocabulary(framework: str) -> str:
        return _serialize(build_constraint_vocabulary(_get_framework(framework)))

    @server.resource(
        f"{FRAMEWORKS_URI}/{{framework}}/guide",
        name="guide",
        title="Framework guide",
        description=(
            "What is true only of this framework, by workflow: editing, building, solving and "
            "importing a network, and the docs of the version this server runs."
        ),
        mime_type=_JSON,
    )
    def get_guide(framework: str) -> str:
        return _serialize(_get_framework(framework).guide)

    @server.resource(
        f"{WORKFLOWS_URI}/steps",
        name="workflow_steps",
        title="Workflow steps",
        description=(
            "Every step a workflow on this server can run, by name, with the type of each "
            "parameter and of its output."
        ),
        mime_type=_JSON,
    )
    def serialize_workflow_steps() -> str:
        return _serialize(build_workflow_step_page())

    @server.resource(
        f"{WORKFLOWS_URI}/variable-types",
        name="workflow_variable_types",
        title="Workflow input types",
        description="Every type a workflow's input may take, with the label the editor shows.",
        mime_type=_JSON,
    )
    def serialize_workflow_variable_types() -> str:
        return _serialize(build_workflow_variable_type_page())

    @server.resource(
        f"{WORKFLOWS_URI}/parameter-types",
        name="workflow_parameter_types",
        title="Workflow function parameter types",
        description=(
            "Every type a parameter of a workflow's function may take, with the label the "
            "editor shows."
        ),
        mime_type=_JSON,
    )
    def serialize_workflow_parameter_types() -> str:
        return _serialize(build_workflow_parameter_type_page())

    @server.resource(
        f"{WORKFLOWS_URI}/guide",
        name="workflow_guide",
        title="Workflow guide",
        description=(
            "How a workflow's form is written: its nodes, how a node reads by position, its "
            "values, functions and calls, and worked forms."
        ),
        mime_type="text/markdown",
    )
    def get_workflow_guide() -> str:
        return WORKFLOW_GUIDE


def _get_framework(name: str) -> Framework:
    with _raise_unknown_as_not_found():
        return Framework.get(name)


def _get_component_type(framework: Framework, spelling: str) -> ComponentType:
    with _raise_unknown_as_not_found():
        return ComponentTypeSpellings(framework.component_types).get_component_type_by_any_spelling(
            spelling
        )


@contextmanager
def _raise_unknown_as_not_found() -> Iterator[None]:
    try:
        yield
    except (UnknownFrameworkError, UnknownComponentTypeError) as error:
        raise ResourceNotFoundError(str(error)) from error


def _serialize(body: BaseModel) -> str:
    return body.model_dump_json(by_alias=True)
