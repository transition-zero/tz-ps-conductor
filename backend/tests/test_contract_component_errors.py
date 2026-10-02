from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
import yaml

CONTRACT = Path(__file__).resolve().parents[2] / "contracts" / "openapi" / "core-api.yaml"
CREATE_COMPONENT = "/projects/{project}/networks/{name}/components/{type}"


@pytest.fixture(scope="module")
def responses() -> dict[str, Any]:
    document = yaml.safe_load(CONTRACT.read_text(encoding="utf-8"))
    loaded: dict[str, Any] = document["paths"][CREATE_COMPONENT]["post"]["responses"]
    return loaded


def _description(responses: dict[str, Any], status: str) -> str:
    return " ".join(str(responses[status]["description"]).split())


def test_a_missing_reference_is_documented_as_422(responses: dict[str, Any]) -> None:
    assert "a referenced component that does not exist" in _description(responses, "422")
    assert "referenced component" not in _description(responses, "409")


def test_the_network_values_problem_is_documented_as_carrying_errors() -> None:
    document = yaml.safe_load(CONTRACT.read_text(encoding="utf-8"))
    errors = document["components"]["schemas"]["Error"]["properties"]["errors"]
    assert "/problems/invalid-network-values" in errors["description"]
