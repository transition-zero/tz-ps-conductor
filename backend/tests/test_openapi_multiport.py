"""The OpenAPI projection admits the same port family the Pydantic one does.

The two are generated from the same registry declaration, so they must agree
about what a client may send. They did not before: the schemas declared no
`additionalProperties` at all, so every undeclared field passed unchecked.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
import yaml
from jsonschema import Draft202012Validator
from tz_ps_pypsa.models import Link

SPEC = Path(__file__).resolve().parents[2] / "contracts" / "openapi" / "components.gen.yaml"


@pytest.fixture(scope="module")
def schemas() -> dict[str, Any]:
    loaded: dict[str, Any] = yaml.safe_load(SPEC.read_text(encoding="utf-8"))
    return loaded


def _validator(schemas: dict[str, Any], name: str) -> Draft202012Validator:
    schema = {k: v for k, v in schemas[name].items()}
    return Draft202012Validator(schema)


def _valid(schemas: dict[str, Any], name: str, payload: dict[str, Any]) -> bool:
    accepted: bool = _validator(schemas, name).is_valid(payload)
    return accepted


# The two projections spell the discriminator differently - the schema uses the
# list_name, the Pydantic model the stem - so each payload is built for its own.
_ELECTROLYSER = {
    "name": "electrolyser",
    "component_type": "links",
    "bus0": "elec",
    "bus1": "h2",
    "bus2": "heat",
    "efficiency2": 0.2,
}
_TYPO = {"name": "x", "component_type": "links", "bus0": "a", "bus1": "b", "p_nomm": 5}


# MPX-C1
def test_the_generated_schema_admits_the_declared_family(schemas: dict[str, Any]) -> None:
    assert _valid(schemas, "LinkInput", _ELECTROLYSER)


# MPX-C1
def test_the_generated_schema_no_longer_accepts_anything_at_all(
    schemas: dict[str, Any],
) -> None:
    assert not _valid(schemas, "LinkInput", _TYPO)


# MPX-C1
def test_the_process_schema_admits_its_own_family(schemas: dict[str, Any]) -> None:
    payload = {
        "name": "chp",
        "component_type": "processes",
        "bus0": "gas",
        "bus1": "elec",
        "bus2": "heat",
        "rate2": 0.45,
    }
    assert _valid(schemas, "ProcessInput", payload)


# MPX-C2
@pytest.mark.parametrize(
    "payload,expected", [(_ELECTROLYSER, True), (_TYPO, False)], ids=["port-family", "typo"]
)
def test_both_projections_agree(
    schemas: dict[str, Any], payload: dict[str, Any], expected: bool
) -> None:
    fields = {k: v for k, v in payload.items() if k != "component_type"}
    try:
        Link(**fields)
        pydantic_accepts = True
    except Exception:
        pydantic_accepts = False

    assert pydantic_accepts is expected
    assert _valid(schemas, "LinkInput", payload) is expected


# MPX-C1 - a single-port type gains the closed door but no family
def test_a_single_port_schema_is_closed_and_declares_no_family(
    schemas: dict[str, Any],
) -> None:
    assert schemas["GeneratorInput"].get("additionalProperties") is False
    assert "patternProperties" not in schemas["GeneratorInput"]
