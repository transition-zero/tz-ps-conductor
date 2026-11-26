from typing import Any
from urllib.parse import urlsplit

import httpx
import pytest
import yaml
from tz_ps_testing.paths import REPOSITORY

_CONTRACT = REPOSITORY / "contracts" / "openapi" / "core-api.yaml"
_METHODS = ("get", "post", "put", "patch", "delete")
_SUCCESS = ("200", "201", "202")
_JSON = "application/json"
_SENTINELS = {"Infinity", "-Infinity", "NaN"}
_SERIES_SCHEMAS = ("SeriesPatch", "NetworkSeries")
_FIELD_LIMITS = ("pattern", "minLength", "maxLength", "format", "enum")

Spec = dict[str, Any]


@pytest.fixture(scope="module")
def contract() -> Spec:
    published: Spec = yaml.safe_load(_CONTRACT.read_text(encoding="utf-8"))
    # The contract's paths are relative to its server URL; the app's include that prefix.
    base = urlsplit(published["servers"][0]["url"]).path
    published["paths"] = {base + path: item for path, item in published["paths"].items()}
    return published


@pytest.fixture
def served(client: httpx.Client) -> Spec:
    response = client.get("/openapi.json")
    assert response.status_code == httpx.codes.OK, response.text
    description: Spec = response.json()
    return description


def _list_operations(spec: Spec) -> dict[tuple[str, str], Spec]:
    return {
        (path, method): operation
        for path, item in spec["paths"].items()
        for method, operation in item.items()
        if method in _METHODS
    }


def _find_resolved(spec: Spec, schema: Spec) -> Spec | None:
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


def _find_required(spec: Spec, schema: Spec) -> set[str] | None:
    node = _find_resolved(spec, schema)
    if node is None:
        return None
    if node.get("type") == "array":
        return _find_required(spec, node.get("items", {}))
    return set(node.get("required", ()))


def _find_success_schema(operation: Spec, status: str) -> Spec | None:
    content = operation["responses"][status].get("content", {})
    schema: Spec | None = content.get(_JSON, {}).get("schema")
    return schema


def _list_references(node: Any) -> list[str]:
    if isinstance(node, dict):
        own = [node["$ref"]] if isinstance(node.get("$ref"), str) else []
        return own + [ref for value in node.values() for ref in _list_references(value)]
    if isinstance(node, list):
        return [ref for value in node for ref in _list_references(value)]
    return []


def _get_series_values(spec: Spec, name: str) -> Spec:
    """The schema of one value of a series, three maps below the series mapping."""
    node = spec["components"]["schemas"][name]
    if name == "NetworkSeries":
        node = node["properties"]["series"]
    for _ in range(3):
        node = node["additionalProperties"]
    array = next((branch for branch in node.get("anyOf", []) if "items" in branch), node)
    items: Spec = array["items"]
    return items


def _read_request_bodies(operation: Spec) -> dict[str, Spec]:
    content = operation.get("requestBody", {}).get("content", {})
    return {media: body["schema"] for media, body in content.items()}


def _list_paired_request_bodies(contract: Spec, served: Spec) -> list[tuple[str, str, Spec, Spec]]:
    serving_operations = _list_operations(served)
    pairs = []
    for key, operation in _list_operations(contract).items():
        assert key in serving_operations, f"the contract operation {key!r} is not served"
        serving = _read_request_bodies(serving_operations[key])
        for media, schema in _read_request_bodies(operation).items():
            operation_id = operation["operationId"]
            documented = _find_resolved(contract, schema)
            assert documented is not None, f"{operation_id} {media} body is in another document"
            assert media in serving, f"{operation_id} serves no {media} body"
            described = _find_resolved(served, serving[media])
            assert described is not None, f"{operation_id} {media} body names nothing served"
            pairs.append((operation_id, media, documented, described))
    return pairs


def _read_path_parameters(spec: Spec, parameters: list[Any]) -> dict[str, Any]:
    resolved = [_find_resolved(spec, parameter) or {} for parameter in parameters]
    return {
        parameter["name"]: _find_resolved(spec, parameter["schema"])
        for parameter in resolved
        if parameter.get("in") == "path"
    }


def _is_different(documented: Spec | None, serving: Spec) -> bool:
    return (
        documented is None
        or documented.get("type") != serving.get("type")
        or ("enum" in documented and "enum" not in serving)
    )


def _build_limit_differences(
    contract: Spec, served: Spec, path: str, method: str
) -> dict[str, tuple[Spec, Spec]]:
    documented = _build_field_limits(contract, path, method)
    serving = _build_field_limits(served, path, method)
    return {
        field_name: (documented[field_name], serving[field_name])
        for field_name in documented.keys() & serving.keys()
        if documented[field_name] != serving[field_name]
    }


def _build_field_limits(spec: Spec, path: str, method: str) -> dict[str, Spec]:
    operation = spec["paths"][path][method]
    schemas = {
        **_build_parameter_schemas(spec, path, operation),
        **_build_body_property_schemas(spec, operation),
    }
    return {field_name: _build_limits(spec, schema) for field_name, schema in schemas.items()}


def _build_limits(spec: Spec, schema: Spec) -> Spec:
    node = _normalise_nullable(spec, schema)
    return {keyword: node[keyword] for keyword in _FIELD_LIMITS if keyword in node}


def _build_parameter_schemas(spec: Spec, path: str, operation: Spec) -> dict[str, Spec]:
    parameters = [*spec["paths"][path].get("parameters", []), *operation.get("parameters", [])]
    resolved = [_find_resolved(spec, parameter) or {} for parameter in parameters]
    return {
        f"{parameter['in']}.{parameter['name']}": parameter.get("schema", {})
        for parameter in resolved
        if "name" in parameter
    }


def _build_body_property_schemas(spec: Spec, operation: Spec) -> dict[str, Spec]:
    return {
        f"{media} body.{name}": schema
        for media, body in _read_request_bodies(operation).items()
        for name, schema in _normalise_nullable(spec, body).get("properties", {}).items()
    }


def _normalise_nullable(spec: Spec, schema: Spec) -> Spec:
    node = _find_resolved(spec, schema) or {}
    branches = [branch for branch in node.get("anyOf", ()) if branch.get("type") != "null"]
    return _normalise_nullable(spec, branches[0]) if len(branches) == 1 else node


def test_every_operation_the_contract_defines_is_served(contract: Spec, served: Spec) -> None:
    # Act
    documented, serving = _list_operations(contract), _list_operations(served)

    # Assert
    missing = set(documented) - set(serving)
    assert not missing, f"the contract defines operations the app does not serve: {missing}"
    mismatched = {
        key: (operation["operationId"], serving[key]["operationId"])
        for key, operation in documented.items()
        if operation["operationId"] != serving[key]["operationId"]
    }
    assert not mismatched, f"contract and served operation ids differ: {mismatched}"
    unpublished = set(serving) - set(documented)
    assert not unpublished, f"the app serves operations the contract does not define: {unpublished}"


def test_every_response_status_the_contract_documents_is_described(
    contract: Spec, served: Spec
) -> None:
    # Act
    serving = _list_operations(served)

    # Assert
    undescribed = {
        operation["operationId"]: sorted(
            set(operation["responses"]) - set(serving[key]["responses"])
        )
        for key, operation in _list_operations(contract).items()
        if set(operation["responses"]) - set(serving[key]["responses"])
    }
    assert not undescribed, f"the app describes no response for: {undescribed}"


def test_every_response_status_the_app_describes_is_published(contract: Spec, served: Spec) -> None:
    # Act
    documented = _list_operations(contract)

    # Assert
    unpublished = {
        operation["operationId"]: sorted(
            set(operation["responses"]) - set(documented[key]["responses"])
        )
        for key, operation in _list_operations(served).items()
        if key in documented and set(operation["responses"]) - set(documented[key]["responses"])
    }
    assert not unpublished, f"the contract documents no response for: {unpublished}"


def test_every_required_field_of_a_success_body_is_present(contract: Spec, served: Spec) -> None:
    # Act
    serving = _list_operations(served)

    # Assert
    for key, operation in _list_operations(contract).items():
        for status in set(operation["responses"]) & set(_SUCCESS):
            schema = _find_success_schema(operation, status)
            if schema is None:
                continue
            operation_id = operation["operationId"]
            required = _find_required(contract, schema)
            assert required is not None, f"{operation_id} {status} body is in another document"
            served_schema = _find_success_schema(serving[key], status)
            assert served_schema is not None, f"{operation_id} {status} serves no {_JSON} body"
            assert required <= (_find_required(served, served_schema) or set()), (
                f"{operation_id} {status} does not require {required}"
            )


def test_the_contract_is_one_document(contract: Spec) -> None:
    # Act
    references = _list_references(contract)

    # Assert
    external = sorted({ref for ref in references if not ref.startswith("#/")})
    assert not external, f"the contract refers to other documents: {external}"


def test_every_reference_the_app_serves_names_a_schema_it_files(served: Spec) -> None:
    # Act
    references = _list_references(served)

    # Assert
    dangling = sorted({ref for ref in references if _find_resolved(served, {"$ref": ref}) is None})
    assert not dangling, f"the app's description names what it does not file: {dangling}"


def test_a_series_value_is_described_as_an_extended_float_by_both(
    contract: Spec, served: Spec
) -> None:
    # Act
    documented = {name: _get_series_values(contract, name) for name in _SERIES_SCHEMAS}

    # Assert
    expected = {"$ref": "#/components/schemas/ExtendedFloat"}
    assert all(values == expected for values in documented.values()), documented
    for name in _SERIES_SCHEMAS:
        branches = _get_series_values(served, name)["anyOf"]
        assert {"type": "number"} in branches, (name, branches)
        assert any(set(branch.get("enum", ())) == _SENTINELS for branch in branches), (
            name,
            branches,
        )


def test_every_request_body_is_described_as_the_app_takes_it(contract: Spec, served: Spec) -> None:
    # Act
    pairs = _list_paired_request_bodies(contract, served)

    # Assert
    differing_required = {
        (operation_id, media): (
            sorted(documented.get("required", ())),
            sorted(serving.get("required", ())),
        )
        for operation_id, media, documented, serving in pairs
        if set(documented.get("required", ())) != set(serving.get("required", ()))
    }
    assert not differing_required, (
        f"contract and app require different request fields: {differing_required}"
    )
    differing_extra = {
        (operation_id, media): (
            documented.get("additionalProperties"),
            serving["additionalProperties"],
        )
        for operation_id, media, documented, serving in pairs
        if "additionalProperties" in serving
        and bool(documented.get("additionalProperties")) != bool(serving["additionalProperties"])
    }
    assert not differing_extra, (
        f"contract and app disagree on extra request members: {differing_extra}"
    )


def test_every_path_parameter_is_described_as_the_app_takes_it(
    contract: Spec, served: Spec
) -> None:
    # Act
    serving_operations = _list_operations(served)

    # Assert
    differing = {}
    for (path, method), operation in _list_operations(contract).items():
        shared = contract["paths"][path].get("parameters", [])
        documented = _read_path_parameters(contract, [*shared, *operation.get("parameters", [])])
        serving = _read_path_parameters(
            served, serving_operations[(path, method)].get("parameters", [])
        )
        for name, schema in documented.items():
            if _is_different(schema, serving.get(name) or {}):
                differing[(operation["operationId"], name)] = (schema, serving.get(name))
    assert not differing, f"contract and app describe path parameters differently: {differing}"


def test_every_request_field_is_limited_as_the_app_limits_it(contract: Spec, served: Spec) -> None:
    # Act
    shared = _list_operations(contract).keys() & _list_operations(served).keys()

    # Assert
    differing = {
        (contract["paths"][path][method]["operationId"], field_name): limits
        for path, method in shared
        for field_name, limits in _build_limit_differences(contract, served, path, method).items()
    }
    assert not differing, f"contract and app limit request fields differently: {differing}"


def _read_query_parameters(spec: Spec, path: str, method: str) -> dict[str, Spec]:
    operation = spec["paths"][path][method]
    parameters = [*spec["paths"][path].get("parameters", []), *operation.get("parameters", [])]
    resolved = [_find_resolved(spec, parameter) or {} for parameter in parameters]
    return {
        parameter["name"]: {
            "required": bool(parameter.get("required")),
            # A query string cannot carry a null; FastAPI adds one to every `X | None` default.
            "type": _build_types(spec, parameter.get("schema", {})) - {"null"},
        }
        for parameter in resolved
        if parameter.get("in") == "query"
    }


def _build_types(spec: Spec, schema: Spec) -> set[str]:
    node = _find_resolved(spec, schema) or {}
    if "anyOf" in node:
        return {kind for branch in node["anyOf"] for kind in _build_types(spec, branch)}
    kind = node.get("type")
    return set(kind) if isinstance(kind, list) else {kind} if kind else set()


def _build_query_parameter_pairs(
    contract: Spec, served: Spec
) -> dict[str, tuple[dict[str, Spec], dict[str, Spec]]]:
    return {
        contract["paths"][path][method]["operationId"]: (
            _read_query_parameters(contract, path, method),
            _read_query_parameters(served, path, method),
        )
        for path, method in _list_operations(contract).keys() & _list_operations(served).keys()
    }


def _get_schema(spec: Spec, name: str) -> Spec:
    found: Spec = spec["components"]["schemas"][name]
    return found


def _build_display_property_shape(spec: Spec, name: str) -> Spec:
    schema = _get_schema(spec, "ComponentTypeDisplay")["properties"][name]
    resolved = _find_resolved(spec, schema) or {}
    return {key: resolved.get(key) for key in ("type", "enum", "format")}


def test_every_operation_documents_the_query_parameters_the_app_takes_and_no_others(
    contract: Spec, served: Spec
) -> None:
    # Act
    pairs = _build_query_parameter_pairs(contract, served)

    # Assert
    differing = {
        operation_id: {
            "undocumented": sorted(serving.keys() - documented.keys()),
            "not taken": sorted(documented.keys() - serving.keys()),
        }
        for operation_id, (documented, serving) in pairs.items()
        if documented.keys() != serving.keys()
    }
    assert not differing, f"contract and app take different query parameters: {differing}"


def test_every_query_parameter_is_required_and_typed_as_the_app_requires_and_types_it(
    contract: Spec, served: Spec
) -> None:
    # Act
    pairs = _build_query_parameter_pairs(contract, served)

    # Assert
    differing = {
        (operation_id, name): (documented[name], serving[name])
        for operation_id, (documented, serving) in pairs.items()
        for name in documented.keys() & serving.keys()
        if documented[name] != serving[name]
    }
    assert not differing, f"contract and app describe query parameters differently: {differing}"


@pytest.mark.parametrize("body", ["ComponentTypeSummary", "ComponentTypeDescription"])
def test_both_component_type_bodies_require_a_display_in_the_contract_and_in_the_app(
    contract: Spec, served: Spec, body: str
) -> None:
    # Assert
    for spec in (contract, served):
        schema = _get_schema(spec, body)
        assert "display" in schema["required"], body
        assert schema["properties"]["display"] == {
            "$ref": "#/components/schemas/ComponentTypeDisplay"
        }, body


def test_the_display_s_glyphs_visibilities_and_required_fields_are_the_app_s(
    contract: Spec, served: Spec
) -> None:
    # Assert
    for name in ("TypeGlyph", "TypeVisibility"):
        assert _get_schema(contract, name)["enum"] == _get_schema(served, name)["enum"], name
    assert set(_get_schema(contract, "ComponentTypeDisplay")["required"]) == set(
        _get_schema(served, "ComponentTypeDisplay")["required"]
    )
    for name in ("glyph", "rank", "visibility"):
        assert _build_display_property_shape(contract, name) == _build_display_property_shape(
            served, name
        ), name
