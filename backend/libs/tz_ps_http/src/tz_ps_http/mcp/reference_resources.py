from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager

from mcp.server import MCPServer
from mcp.server.mcpserver.exceptions import ResourceNotFoundError
from pydantic import BaseModel
from tz_ps_models import ComponentType, Framework, UnknownComponentTypeError, UnknownFrameworkError

from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.dependencies import get_runner
from tz_ps_http import schemas
from tz_ps_http.framework_bodies import (
    build_component_type_description,
    build_component_type_summary,
    build_constraint_vocabulary,
    build_run_method,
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
    def component_types(framework: str) -> str:
        found = _get_framework(framework)
        declared = sorted(
            found.component_types, key=lambda component_type: component_type.url_token
        )
        return _serialize(
            schemas.ComponentTypeSummaryPage(
                items=[
                    build_component_type_summary(component_type, True)
                    for component_type in declared
                ]
            )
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
    def component_type(framework: str, component_type: str) -> str:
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
            "The catalogue the framework ships for one component type, such as PyPSA's line "
            "types, which a field may name in place of a component."
        ),
        mime_type=_JSON,
    )
    def standard_types(framework: str, component_type: str) -> str:
        found = _get_framework(framework)
        declared = _get_component_type(found, component_type)
        return _serialize(
            schemas.StandardTypePage(
                items=[
                    schemas.StandardType(name=standard_type.name, values=standard_type.values)
                    for standard_type in found.list_standard_types(declared.name)
                ]
            )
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
    def methods(framework: str) -> str:
        found = _get_framework(framework)
        return _serialize(
            schemas.RunMethodPage(
                items=[
                    build_run_method(method, descriptions=True)
                    for method in get_runner().list_methods(found.name)
                ]
            )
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
    def constraint_vocabulary(framework: str) -> str:
        return _serialize(build_constraint_vocabulary(_get_framework(framework)))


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
