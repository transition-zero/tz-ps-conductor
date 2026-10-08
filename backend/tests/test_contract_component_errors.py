from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
import yaml

CONTRACT = Path(__file__).resolve().parents[2] / "contracts" / "openapi" / "core-api.yaml"
CREATE_COMPONENT = "/projects/{project}/networks/{name}/components/{type}"
EDIT_COMPONENTS = "/projects/{project}/networks/{name}/components:batch"


@pytest.fixture(scope="module")
def contract() -> dict[str, Any]:
    document: dict[str, Any] = yaml.safe_load(CONTRACT.read_text(encoding="utf-8"))
    return document


def _description(node: dict[str, Any]) -> str:
    return " ".join(str(node["description"]).split())


def test_a_missing_reference_is_documented_as_422(contract: dict[str, Any]) -> None:
    responses = contract["paths"][CREATE_COMPONENT]["post"]["responses"]

    description = _description(responses["422"])

    assert "/problems/invalid-network-values" in description
    assert "a required reference that names no component" in description
    assert "one entry per problem" in description
    assert "<component_type>.<name>.<attribute>" in description
    assert "reference" not in _description(responses["409"])


def test_the_network_values_problem_is_documented_as_carrying_errors(
    contract: dict[str, Any],
) -> None:
    errors = contract["components"]["schemas"]["Error"]["properties"]["errors"]

    assert "/problems/invalid-network-values" in _description(errors)


def test_a_batch_documents_where_it_locates_a_problem(contract: dict[str, Any]) -> None:
    responses = contract["paths"][EDIT_COMPONENTS]["post"]["responses"]

    assert "operations[n].<attribute>" in _description(responses["422"])
