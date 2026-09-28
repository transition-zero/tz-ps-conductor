from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import pytest
import yaml
from pytest_bdd import given, then
from tz_ps_http.app import build_app

CONTRACT = Path(__file__).resolve().parents[3] / "contracts" / "openapi" / "core-api.yaml"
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
    """None for a reference into another document, which is not comparable here."""
    reference = schema.get("$ref")
    if reference is None:
        return schema
    if not reference.startswith("#/"):
        return None
    node: Any = spec
    for part in reference.removeprefix("#/").split("/"):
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


@then("each documented success body requires the fields the contract requires")
def _(conformance_context: ConformanceContext) -> None:
    served = _operations(conformance_context.served)
    for key, operation in _operations(conformance_context.contract).items():
        for status in set(operation["responses"]) & set(_SUCCESS):
            _assert_required(conformance_context, operation, served[key], status)


def _assert_required(
    context: ConformanceContext, documented: dict[str, Any], serving: dict[str, Any], status: str
) -> None:
    schema = _success_schema(documented, status)
    if schema is None:
        return
    required = _required_of(context.contract, schema)
    if required is None:
        # A reference into components.gen.yaml: the app cannot import the generated
        # component union, so its body stays a free-form object (see routes.py).
        assert schema["$ref"].startswith("./components.gen.yaml#"), schema
        return
    operation_id = documented["operationId"]
    served_schema = _success_schema(serving, status)
    assert served_schema is not None, f"{operation_id} {status} serves no {_JSON} body"
    assert required <= (_required_of(context.served, served_schema) or set()), (
        f"{operation_id} {status} does not require {required}"
    )
