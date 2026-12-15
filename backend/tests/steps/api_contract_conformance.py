from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlsplit

import pytest
import yaml
from pytest_bdd import given, then
from tz_ps_http.app import build_app
from tz_ps_testing.paths import REPOSITORY

CONTRACT = REPOSITORY / "contracts" / "openapi" / "core-api.yaml"
_METHODS = ("get", "post", "put", "patch", "delete")
_SUCCESS = ("200", "201", "202")
_JSON = "application/json"


@dataclass
class ConformanceContext:
    contract: dict[str, Any] = field(default_factory=dict)
    served: dict[str, Any] = field(default_factory=dict)


@pytest.fixture
def conformance_context() -> ConformanceContext:
    return ConformanceContext()


def _operations(spec: dict[str, Any]) -> dict[tuple[str, str], dict[str, Any]]:
    return {
        (path, method): operation
        for path, item in spec["paths"].items()
        for method, operation in item.items()
        if method in _METHODS
    }


def _resolve(spec: dict[str, Any], schema: dict[str, Any]) -> dict[str, Any] | None:
    """None for a reference into another document, or one that names nothing."""
    reference = schema.get("$ref")
    if reference is None:
        return schema
    if not reference.startswith("#/"):
        return None
    node: Any = spec
    for part in reference.removeprefix("#/").split("/"):
        if part not in node:
            return None
        node = node[part]
    return {str(key): value for key, value in node.items()}


def _required_of(spec: dict[str, Any], schema: dict[str, Any]) -> set[str] | None:
    node = _resolve(spec, schema)
    if node is None:
        return None
    if node.get("type") == "array":
        return _required_of(spec, node.get("items", {}))
    return set(node.get("required", ()))


def _success_schema(operation: dict[str, Any], status: str) -> dict[str, Any] | None:
    content = operation["responses"][status].get("content", {})
    schema: dict[str, Any] | None = content.get(_JSON, {}).get("schema")
    return schema


@given("the published contract and the API's own description")
def _(conformance_context: ConformanceContext) -> None:
    contract = yaml.safe_load(CONTRACT.read_text(encoding="utf-8"))
    # The contract's paths are relative to its server URL; the app's include that prefix.
    base = urlsplit(contract["servers"][0]["url"]).path
    contract["paths"] = {base + path: item for path, item in contract["paths"].items()}
    conformance_context.contract = contract
    conformance_context.served = build_app().openapi()


@then("every path and method in the contract is served")
def _(conformance_context: ConformanceContext) -> None:
    missing = set(_operations(conformance_context.contract)) - set(
        _operations(conformance_context.served)
    )
    assert not missing, f"the contract defines operations the app does not serve: {missing}"


@then("no path and method is served that the contract does not define")
def _(conformance_context: ConformanceContext) -> None:
    unpublished = set(_operations(conformance_context.served)) - set(
        _operations(conformance_context.contract)
    )
    assert not unpublished, f"the app serves operations the contract does not define: {unpublished}"


@then("each is served under the operation id the contract gives it")
def _(conformance_context: ConformanceContext) -> None:
    served = _operations(conformance_context.served)
    mismatched = {
        key: (operation["operationId"], served[key]["operationId"])
        for key, operation in _operations(conformance_context.contract).items()
        if operation["operationId"] != served[key]["operationId"]
    }
    assert not mismatched, f"contract and served operation ids differ: {mismatched}"


@then("every status code the contract documents is described by the app")
def _(conformance_context: ConformanceContext) -> None:
    served = _operations(conformance_context.served)
    undescribed = {
        operation["operationId"]: sorted(
            set(operation["responses"]) - set(served[key]["responses"])
        )
        for key, operation in _operations(conformance_context.contract).items()
        if set(operation["responses"]) - set(served[key]["responses"])
    }
    assert not undescribed, f"the app describes no response for: {undescribed}"


@then("every status code the app describes is documented by the contract")
def _(conformance_context: ConformanceContext) -> None:
    documented = _operations(conformance_context.contract)
    unpublished = {
        operation["operationId"]: sorted(
            set(operation["responses"]) - set(documented[key]["responses"])
        )
        for key, operation in _operations(conformance_context.served).items()
        if key in documented and set(operation["responses"]) - set(documented[key]["responses"])
    }
    assert not unpublished, f"the contract documents no response for: {unpublished}"


@then("each documented success body has the media types the app gives it")
def _(conformance_context: ConformanceContext) -> None:
    served = _operations(conformance_context.served)
    differing = {
        (operation["operationId"], status): (sorted(documented), sorted(described))
        for key, operation in _operations(conformance_context.contract).items()
        for status in set(operation["responses"]) & set(_SUCCESS)
        if (documented := set(operation["responses"][status].get("content", {})))
        != (described := set(served[key]["responses"][status].get("content", {})))
    }
    assert not differing, f"contract and served media types differ: {differing}"


@then("each documented success body requires the fields the contract requires")
def _(conformance_context: ConformanceContext) -> None:
    served = _operations(conformance_context.served)
    for key, operation in _operations(conformance_context.contract).items():
        for status in set(operation["responses"]) & set(_SUCCESS):
            _assert_required(conformance_context, operation, served[key], status)


def _references(node: Any) -> list[str]:
    if isinstance(node, dict):
        own = [node["$ref"]] if isinstance(node.get("$ref"), str) else []
        return own + [ref for value in node.values() for ref in _references(value)]
    if isinstance(node, list):
        return [ref for value in node for ref in _references(value)]
    return []


@then("no reference in the contract leaves it")
def _(conformance_context: ConformanceContext) -> None:
    external = sorted(
        {ref for ref in _references(conformance_context.contract) if not ref.startswith("#/")}
    )
    assert not external, f"the contract refers to other documents: {external}"


@then("every reference in the API's own description resolves within it")
def _(conformance_context: ConformanceContext) -> None:
    served = conformance_context.served
    dangling = sorted(
        {ref for ref in _references(served) if _resolve(served, {"$ref": ref}) is None}
    )
    assert not dangling, f"the app's description names what it does not file: {dangling}"


_SENTINELS = {"Infinity", "-Infinity", "NaN"}

_SERIES_SCHEMAS = ("SeriesPatch", "NetworkSeries")


def _find_series_values(spec: dict[str, Any], name: str) -> dict[str, Any]:
    """The schema of one value of a series, three maps below the series mapping."""
    node = spec["components"]["schemas"][name]
    if name == "NetworkSeries":
        node = node["properties"]["series"]
    for _ in range(3):
        node = node["additionalProperties"]
    array = next((branch for branch in node.get("anyOf", []) if "items" in branch), node)
    items: dict[str, Any] = array["items"]
    return items


@then("the contract's series values are ExtendedFloat")
def _(conformance_context: ConformanceContext) -> None:
    found = {
        name: _find_series_values(conformance_context.contract, name) for name in _SERIES_SCHEMAS
    }
    expected = {"$ref": "#/components/schemas/ExtendedFloat"}
    assert all(values == expected for values in found.values()), found


@then("the app's series values take a number or an ExtendedFloat sentinel")
def _(conformance_context: ConformanceContext) -> None:
    for name in _SERIES_SCHEMAS:
        branches = _find_series_values(conformance_context.served, name)["anyOf"]
        assert {"type": "number"} in branches, (name, branches)
        assert any(set(branch.get("enum", ())) == _SENTINELS for branch in branches), (
            name,
            branches,
        )


def _request_bodies(operation: dict[str, Any]) -> dict[str, dict[str, Any]]:
    content = operation.get("requestBody", {}).get("content", {})
    return {media: body["schema"] for media, body in content.items()}


def _paired_request_bodies(
    context: ConformanceContext,
) -> list[tuple[str, str, dict[str, Any], dict[str, Any]]]:
    served = _operations(context.served)
    pairs = []
    for key, operation in _operations(context.contract).items():
        assert key in served, f"the contract operation {key!r} is not served"
        serving = _request_bodies(served[key])
        for media, schema in _request_bodies(operation).items():
            operation_id = operation["operationId"]
            documented = _resolve(context.contract, schema)
            assert documented is not None, f"{operation_id} {media} body is in another document"
            assert media in serving, f"{operation_id} serves no {media} body"
            described = _resolve(context.served, serving[media])
            assert described is not None, f"{operation_id} {media} body names nothing served"
            pairs.append((operation_id, media, documented, described))
    return pairs


@then("each documented request body requires the fields the app requires")
def _(conformance_context: ConformanceContext) -> None:
    differing = {
        (operation_id, media): (
            sorted(documented.get("required", ())),
            sorted(serving.get("required", ())),
        )
        for operation_id, media, documented, serving in _paired_request_bodies(conformance_context)
        if set(documented.get("required", ())) != set(serving.get("required", ()))
    }
    assert not differing, f"contract and app require different request fields: {differing}"


@then("each documented request body admits extra members exactly where the app does")
def _(conformance_context: ConformanceContext) -> None:
    differing = {
        (operation_id, media): (
            documented.get("additionalProperties"),
            serving["additionalProperties"],
        )
        for operation_id, media, documented, serving in _paired_request_bodies(conformance_context)
        if "additionalProperties" in serving
        and bool(documented.get("additionalProperties")) != bool(serving["additionalProperties"])
    }
    assert not differing, f"contract and app disagree on extra request members: {differing}"


def _path_parameters(spec: dict[str, Any], parameters: list[Any]) -> dict[str, Any]:
    resolved = [_resolve(spec, parameter) or {} for parameter in parameters]
    return {
        parameter["name"]: _resolve(spec, parameter["schema"])
        for parameter in resolved
        if parameter.get("in") == "path"
    }


def _differs(documented: dict[str, Any] | None, serving: dict[str, Any]) -> bool:
    return (
        documented is None
        or documented.get("type") != serving.get("type")
        or ("enum" in documented and "enum" not in serving)
    )


@then("each path parameter has the type the app gives it, and no list of values the app lacks")
def _(conformance_context: ConformanceContext) -> None:
    contract, served = conformance_context.contract, _operations(conformance_context.served)
    differing = {}
    for (path, method), operation in _operations(contract).items():
        shared = contract["paths"][path].get("parameters", [])
        documented = _path_parameters(contract, [*shared, *operation.get("parameters", [])])
        serving = _path_parameters(
            conformance_context.served, served[(path, method)].get("parameters", [])
        )
        for name, schema in documented.items():
            if _differs(schema, serving.get(name) or {}):
                differing[(operation["operationId"], name)] = (schema, serving.get(name))
    assert not differing, f"contract and app describe path parameters differently: {differing}"


def _query_parameters(spec: dict[str, Any], path: str, method: str) -> dict[str, dict[str, Any]]:
    operation = spec["paths"][path][method]
    parameters = [*spec["paths"][path].get("parameters", []), *operation.get("parameters", [])]
    resolved = [_resolve(spec, parameter) or {} for parameter in parameters]
    return {
        parameter["name"]: {
            "required": bool(parameter.get("required")),
            # A query string cannot carry a null; FastAPI adds one to every `X | None` default.
            "type": _types(spec, parameter.get("schema", {})) - {"null"},
        }
        for parameter in resolved
        if parameter.get("in") == "query"
    }


def _types(spec: dict[str, Any], schema: dict[str, Any]) -> set[str]:
    node = _resolve(spec, schema) or {}
    if "anyOf" in node:
        return {kind for branch in node["anyOf"] for kind in _types(spec, branch)}
    kind = node.get("type")
    return set(kind) if isinstance(kind, list) else {kind} if kind else set()


def _paired_query_parameters(
    context: ConformanceContext,
) -> dict[str, tuple[dict[str, dict[str, Any]], dict[str, dict[str, Any]]]]:
    contract, served = context.contract, context.served
    return {
        contract["paths"][path][method]["operationId"]: (
            _query_parameters(contract, path, method),
            _query_parameters(served, path, method),
        )
        for path, method in _operations(contract).keys() & _operations(served).keys()
    }


@then("each operation documents the query parameters the app takes, and no others")
def _(conformance_context: ConformanceContext) -> None:
    differing = {
        operation_id: {
            "undocumented": sorted(serving.keys() - documented.keys()),
            "not taken": sorted(documented.keys() - serving.keys()),
        }
        for operation_id, (documented, serving) in _paired_query_parameters(
            conformance_context
        ).items()
        if documented.keys() != serving.keys()
    }
    assert not differing, f"contract and app take different query parameters: {differing}"


@then("each query parameter is required and typed as the app requires and types it")
def _(conformance_context: ConformanceContext) -> None:
    differing = {
        (operation_id, name): (documented[name], serving[name])
        for operation_id, (documented, serving) in _paired_query_parameters(
            conformance_context
        ).items()
        for name in documented.keys() & serving.keys()
        if documented[name] != serving[name]
    }
    assert not differing, f"contract and app describe query parameters differently: {differing}"


@then("each header parameter both documents name is described the same way by both")
def _(conformance_context: ConformanceContext) -> None:
    """A header the contract marks required and the app serves as optional lets a client
    that was generated from the contract omit it and meet a refusal every time. The shape
    goes with it: a header the app describes as an array, where the contract declares one
    patterned string, makes a generated client send a field the route refuses."""
    contract, served = conformance_context.contract, conformance_context.served
    differing = {
        (contract["paths"][path][method]["operationId"], name): (documented[name], serving[name])
        for path, method in _operations(contract).keys() & _operations(served).keys()
        for documented, serving in [
            (
                _header_parameters(contract, path, method),
                _header_parameters(served, path, method),
            )
        ]
        for name in documented.keys() & serving.keys()
        if documented[name] != serving[name]
    }
    assert not differing, f"contract and app describe header parameters differently: {differing}"


def _header_parameters(
    spec: dict[str, Any], path: str, method: str
) -> dict[str, tuple[bool, frozenset[str], str | None]]:
    """Each header's required flag, the types its schema accepts, and its pattern."""
    operation = spec["paths"][path][method]
    parameters = [*spec["paths"][path].get("parameters", []), *operation.get("parameters", [])]
    resolved = [_resolve(spec, parameter) or {} for parameter in parameters]
    return {
        parameter["name"].lower(): (
            bool(parameter.get("required")),
            # A header cannot carry a null; FastAPI adds one to every `X | None` default.
            frozenset(_types(spec, parameter.get("schema", {})) - {"null"}),
            (_resolve(spec, parameter.get("schema", {})) or {}).get("pattern"),
        )
        for parameter in resolved
        if parameter.get("in") == "header"
    }


_FIELD_LIMITS = ("pattern", "minLength", "maxLength", "format", "enum")


@then("each request field has the pattern, length, format and values the app gives it")
def _(conformance_context: ConformanceContext) -> None:
    contract, served = conformance_context.contract, conformance_context.served
    differing = {
        (contract["paths"][path][method]["operationId"], field_name): limits
        for path, method in _operations(contract).keys() & _operations(served).keys()
        for field_name, limits in _build_limit_differences(contract, served, path, method).items()
    }
    assert not differing, f"contract and app limit request fields differently: {differing}"


def _build_limit_differences(
    contract: dict[str, Any], served: dict[str, Any], path: str, method: str
) -> dict[str, tuple[dict[str, Any], dict[str, Any]]]:
    documented = _build_field_limits(contract, path, method)
    serving = _build_field_limits(served, path, method)
    return {
        field_name: (documented[field_name], serving[field_name])
        for field_name in documented.keys() & serving.keys()
        if documented[field_name] != serving[field_name]
    }


def _build_field_limits(spec: dict[str, Any], path: str, method: str) -> dict[str, dict[str, Any]]:
    operation = spec["paths"][path][method]
    schemas = {
        **_build_parameter_schemas(spec, path, operation),
        **_build_body_property_schemas(spec, operation),
    }
    return {field_name: _build_limits(spec, schema) for field_name, schema in schemas.items()}


def _build_limits(spec: dict[str, Any], schema: dict[str, Any]) -> dict[str, Any]:
    node = _normalise_nullable(spec, schema)
    return {keyword: node[keyword] for keyword in _FIELD_LIMITS if keyword in node}


def _build_parameter_schemas(
    spec: dict[str, Any], path: str, operation: dict[str, Any]
) -> dict[str, dict[str, Any]]:
    parameters = [*spec["paths"][path].get("parameters", []), *operation.get("parameters", [])]
    resolved = [_resolve(spec, parameter) or {} for parameter in parameters]
    return {
        f"{parameter['in']}.{parameter['name']}": parameter.get("schema", {})
        for parameter in resolved
        if "name" in parameter
    }


def _build_body_property_schemas(
    spec: dict[str, Any], operation: dict[str, Any]
) -> dict[str, dict[str, Any]]:
    return {
        f"{media} body.{name}": schema
        for media, body in _request_bodies(operation).items()
        for name, schema in _normalise_nullable(spec, body).get("properties", {}).items()
    }


def _normalise_nullable(spec: dict[str, Any], schema: dict[str, Any]) -> dict[str, Any]:
    node = _resolve(spec, schema) or {}
    branches = [branch for branch in node.get("anyOf", ()) if branch.get("type") != "null"]
    return _normalise_nullable(spec, branches[0]) if len(branches) == 1 else node


def _assert_required(
    context: ConformanceContext, documented: dict[str, Any], serving: dict[str, Any], status: str
) -> None:
    schema = _success_schema(documented, status)
    if schema is None:
        return
    operation_id = documented["operationId"]
    required = _required_of(context.contract, schema)
    assert required is not None, f"{operation_id} {status} body is in another document"
    served_schema = _success_schema(serving, status)
    assert served_schema is not None, f"{operation_id} {status} serves no {_JSON} body"
    assert required <= (_required_of(context.served, served_schema) or set()), (
        f"{operation_id} {status} does not require {required}"
    )


def _schema(spec: dict[str, Any], name: str) -> dict[str, Any]:
    found: dict[str, Any] = spec["components"]["schemas"][name]
    return found


@then("both component type bodies require a display, in the contract and in the app")
def _(conformance_context: ConformanceContext) -> None:
    for spec in (conformance_context.contract, conformance_context.served):
        for body in ("ComponentTypeSummary", "ComponentTypeDescription"):
            schema = _schema(spec, body)
            assert "display" in schema["required"], body
            assert schema["properties"]["display"] == {
                "$ref": "#/components/schemas/ComponentTypeDisplay"
            }, body


@then("the display's glyphs, visibilities and required fields are the app's")
def _(conformance_context: ConformanceContext) -> None:
    contract, served = conformance_context.contract, conformance_context.served
    for name in ("TypeGlyph", "TypeVisibility"):
        assert _schema(contract, name)["enum"] == _schema(served, name)["enum"], name
    assert set(_schema(contract, "ComponentTypeDisplay")["required"]) == set(
        _schema(served, "ComponentTypeDisplay")["required"]
    )
    for name in ("glyph", "rank", "visibility"):
        assert _build_display_property_shape(contract, name) == _build_display_property_shape(
            served, name
        ), name


def _build_display_property_shape(spec: dict[str, Any], name: str) -> dict[str, Any]:
    schema = _resolve(spec, _schema(spec, "ComponentTypeDisplay")["properties"][name]) or {}
    return {key: schema.get(key) for key in ("type", "enum", "format")}


@then("the display's section is a slug and a rank, in the contract and in the app")
def _(conformance_context: ConformanceContext) -> None:
    contract, served = conformance_context.contract, conformance_context.served
    assert _schema(contract, "TypeSection")["enum"] == _schema(served, "TypeSection")["enum"]
    for spec in (contract, served):
        assert _build_display_property_shape(spec, "section") == {
            "type": "object",
            "enum": None,
            "format": None,
        }
        section = _schema(spec, "ComponentTypeSection")
        assert set(section["required"]) == {"slug", "rank"}
        assert section["properties"]["slug"] == {"$ref": "#/components/schemas/TypeSection"}
        assert section["properties"]["rank"].get("type") == "integer"


@then("the display's parent is a string or null, in the contract and in the app")
def _(conformance_context: ConformanceContext) -> None:
    for spec in (conformance_context.contract, conformance_context.served):
        parent = _schema(spec, "ComponentTypeDisplay")["properties"]["parent"]
        assert _build_admitted_types(parent) == {"string", "null"}


def _build_admitted_types(schema: dict[str, Any]) -> set[str]:
    if "anyOf" in schema:
        return {option["type"] for option in schema["anyOf"]}
    declared = schema["type"]
    return set(declared) if isinstance(declared, list) else {declared}


@then("a solve option requires its group, a slug and a label, in the contract and in the app")
def _(conformance_context: ConformanceContext) -> None:
    contract, served = conformance_context.contract, conformance_context.served
    for spec in (contract, served):
        option = _schema(spec, "SolveOption")
        assert "group" in option["required"]
        assert option["properties"]["group"] == {"$ref": "#/components/schemas/SolveOptionGroup"}
        group = _schema(spec, "SolveOptionGroup")
        assert set(group["required"]) == {"slug", "label"}
        slug = group["properties"]["slug"]
        assert (slug.get("type"), slug.get("pattern")) == ("string", "^[a-z][a-z0-9-]*$")
        assert group["properties"]["label"].get("type") == "string"
