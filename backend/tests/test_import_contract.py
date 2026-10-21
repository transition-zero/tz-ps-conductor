"""The import operation's form, as the contract publishes it and as the app describes it."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import yaml
from tz_ps_http.app import build_app

CONTRACT = Path(__file__).resolve().parents[2] / "contracts" / "openapi" / "core-api.yaml"
_FORM = "multipart/form-data"


def _find_form_parts(operation: dict[str, Any]) -> dict[str, Any]:
    parts: dict[str, Any] = operation["requestBody"]["content"][_FORM]["schema"]["properties"]
    return parts


def test_the_import_form_takes_a_series_file_part_in_the_contract_and_the_app() -> None:
    contract = yaml.safe_load(CONTRACT.read_text(encoding="utf-8"))
    served = build_app().openapi()
    binary = {"type": "string", "format": "binary"}

    published = _find_form_parts(contract["paths"]["/projects/{project}/networks:import"]["post"])
    described = _find_form_parts(served["paths"]["/api/projects/{project}/networks:import"]["post"])

    assert published == described == {"file": binary, "series_file": binary}
