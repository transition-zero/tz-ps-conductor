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
from pydantic import ValidationError
from tz_ps_pypsa.models import Link

SPEC = Path(__file__).resolve().parents[2] / "contracts" / "openapi" / "components.gen.yaml"


@pytest.fixture(scope="module")
def schemas() -> dict[str, Any]:
    loaded: dict[str, Any] = yaml.safe_load(SPEC.read_text(encoding="utf-8"))
    return loaded


def _validator(schemas: dict[str, Any], name: str) -> Draft202012Validator:
    # Resolved against the whole document: half of Link's properties are
    # `$ref: '#/ExtendedFloat'`, and a schema lifted out on its own raises a
    # referencing error instead of answering.
    return Draft202012Validator({"$ref": f"#/{name}", **schemas})


def _valid(schemas: dict[str, Any], name: str, payload: dict[str, Any]) -> bool:
    accepted: bool = _validator(schemas, name).is_valid(payload)
    return accepted


_ELECTROLYSER = {
    "name": "electrolyser",
    "component_type": "Link",
    "bus0": "elec",
    "bus1": "h2",
    "bus2": "heat",
    "efficiency2": 0.2,
}
_TYPO = {"name": "x", "component_type": "Link", "bus0": "a", "bus1": "b", "p_nomm": 5}


def test_the_generated_schema_admits_the_declared_family(schemas: dict[str, Any]) -> None:
    assert _valid(schemas, "LinkInput", _ELECTROLYSER)


def test_a_body_is_refused_for_the_undeclared_field_not_the_discriminator(
    schemas: dict[str, Any],
) -> None:
    # _TYPO differs from a good body in two ways at once - the field AND, before
    # this change, the discriminator. A control differing only by the field is
    # what proves additionalProperties is still doing the work.
    good = {"name": "x", "component_type": "Link", "bus0": "a", "bus1": "b"}
    assert _valid(schemas, "LinkInput", good)
    assert not _valid(schemas, "LinkInput", {**good, "p_nomm": 5})


def test_the_generated_schema_no_longer_accepts_anything_at_all(
    schemas: dict[str, Any],
) -> None:
    assert not _valid(schemas, "LinkInput", _TYPO)


def test_the_process_schema_admits_its_own_family(schemas: dict[str, Any]) -> None:
    payload = {
        "name": "chp",
        "component_type": "Process",
        "bus0": "gas",
        "bus1": "elec",
        "bus2": "heat",
        "rate2": 0.45,
    }
    assert _valid(schemas, "ProcessInput", payload)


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
    except ValidationError:
        pydantic_accepts = False

    assert pydantic_accepts is expected
    assert _valid(schemas, "LinkInput", payload) is expected


# a single-port type gains the closed door but no family
def test_a_single_port_schema_is_closed_and_declares_no_family(
    schemas: dict[str, Any],
) -> None:
    assert schemas["GeneratorInput"].get("additionalProperties") is False
    assert "patternProperties" not in schemas["GeneratorInput"]


@pytest.mark.parametrize(
    "extra",
    [
        pytest.param({"bus2": "heat"}, id="bus-a-name"),
        pytest.param({"efficiency2": 0.2}, id="efficiency-a-float"),
        pytest.param({"efficiency2": 1}, id="efficiency-a-whole-number"),
        pytest.param({"delay2": 3}, id="delay-an-integer"),
        pytest.param({"cyclic_delay2": True}, id="cyclic-delay-a-boolean"),
    ],
)
def test_every_declared_family_is_admitted_by_both_projections(
    schemas: dict[str, Any], extra: dict[str, Any]
) -> None:
    # Each family carries its own base's schema. Sharing one schema across the
    # whole family types bus2 as a number and delay2 as a string, and rejects any
    # value that fits more than one of them.
    payload = {"name": "x", "component_type": "Link", "bus0": "a", "bus1": "b", **extra}
    assert _valid(schemas, "LinkInput", payload)

    Link(name="x", bus0="a", bus1="b", **extra)


def _published_curve_attributes(schemas: dict[str, Any], stem: str) -> set[str]:
    """The attributes the contract lets a client send a curve on."""
    return {
        name
        for name, published in schemas[f"{stem}Input"]["properties"].items()
        if any(option.get("type") == "object" for option in published.get("oneOf", ()))
    }


def test_both_projections_agree_on_curve_capability(schemas: dict[str, Any]) -> None:
    """The contract must admit a curve exactly where the model accepts one.

    The two are generated from one `curves` block, and each worked out the
    answer separately. A curve declared on a port family is the case that
    diverges: upstream declares `rate` on Process, whose fields are `rate0` and
    `rate1`.
    """
    from tz_ps_pypsa import models as generated

    for component_type in generated.component_types:
        stem = component_type.name
        model = getattr(generated, stem)
        assert _published_curve_attributes(schemas, stem) == set(model.curve_fields), stem
