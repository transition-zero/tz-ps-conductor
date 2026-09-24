from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
import tz_ps_pypsa
import yaml
from jsonschema import Draft202012Validator
from pydantic import ValidationError
from pytest_bdd import given, parsers, then, when
from tz_ps_models import ComponentModel

from tz_ps_composer.errors import InvalidComponentAttributesError
from tz_ps_composer.network import Network

_SPEC = Path(__file__).resolve().parents[3] / "contracts" / "openapi" / "components.gen.yaml"

_MULTI_PORT = {"bus0": "elec", "bus1": "h2", "bus2": "heat", "efficiency2": 0.2}
_MISTYPED = {"bus0": "elec", "bus1": "h2", "p_nomm": 5}


@dataclass
class MultiPortContext:
    network: Network | None = None
    attached: ComponentModel | None = None
    refusal: Exception | None = None
    schemas: dict[str, Any] = field(default_factory=dict)
    last_attribute: str = ""
    verdicts: list[bool] = field(default_factory=list)


@pytest.fixture
def multi_port_context() -> MultiPortContext:
    return MultiPortContext()


def _add_component(
    context: MultiPortContext, component_type: str, name: str, **attributes: Any
) -> None:
    assert context.network is not None
    try:
        context.attached = context.network.add_component_by_name(component_type, name, **attributes)
    except Exception as refusal:  # noqa: BLE001 - the refusal is what a scenario asserts
        context.refusal = refusal


@given(parsers.parse('a PyPSA network with buses "{first}", "{second}" and "{third}"'))
def _(multi_port_context: MultiPortContext, first: str, second: str, third: str) -> None:
    network = Network(name="sector-coupling", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    for bus in (first, second, third):
        network.add_component_by_name("Bus", bus)
    multi_port_context.network = network


@given(parsers.parse("the network has {count:d} timesteps"))
def _(multi_port_context: MultiPortContext, count: int) -> None:
    assert multi_port_context.network is not None
    multi_port_context.network.timesteps = tuple(f"t{index}" for index in range(count))


@given("the generated OpenAPI component schemas")
def _(multi_port_context: MultiPortContext) -> None:
    multi_port_context.schemas = yaml.safe_load(_SPEC.read_text(encoding="utf-8"))


@when(parsers.parse('a link "{name}" is attached from "{source}" to "{sink}" and on to "{extra}"'))
def _(multi_port_context: MultiPortContext, name: str, source: str, sink: str, extra: str) -> None:
    _add_component(
        multi_port_context,
        "Link",
        name,
        bus0=source,
        bus1=sink,
        bus2=extra,
        efficiency=0.7,
        efficiency2=0.2,
    )


@when(
    parsers.parse('a process "{name}" is attached from "{source}" to "{sink}" and on to "{extra}"')
)
def _(multi_port_context: MultiPortContext, name: str, source: str, sink: str, extra: str) -> None:
    _add_component(
        multi_port_context,
        "Process",
        name,
        bus0=source,
        bus1=sink,
        bus2=extra,
        rate1=0.4,
        rate2=0.45,
    )


_PER_TIMESTEP_EFFICIENCY = [0.1, 0.2, 0.3]


@when(parsers.parse('a link "{name}" is attached with a per-timestep efficiency2'))
def _(multi_port_context: MultiPortContext, name: str) -> None:
    _add_component(
        multi_port_context,
        "Link",
        name,
        bus0="elec",
        bus1="h2",
        bus2="heat",
        efficiency=0.7,
        efficiency2=list(_PER_TIMESTEP_EFFICIENCY),
    )


@when(parsers.parse('a link is attached with an attribute named "{attribute}"'))
def _(multi_port_context: MultiPortContext, attribute: str) -> None:
    multi_port_context.last_attribute = attribute
    _add_component(
        multi_port_context, "Link", "candidate", bus0="elec", bus1="h2", **{attribute: "heat"}
    )


@when(parsers.parse('a link "{name}" is attached with an empty bus2'))
def _(multi_port_context: MultiPortContext, name: str) -> None:
    _add_component(multi_port_context, "Link", name, bus0="elec", bus1="h2", bus2="")


_PAYLOADS = {"multi-port": _MULTI_PORT, "mistyped": _MISTYPED}


@when(parsers.parse("a {payload} link body is checked against both projections"))
def _(multi_port_context: MultiPortContext, payload: str) -> None:
    # Looked up rather than branched on, so a new row in the Examples table
    # fails loudly instead of silently reusing the mistyped body.
    fields = _PAYLOADS[payload]
    schemas = multi_port_context.schemas
    schema_accepts = Draft202012Validator({"$ref": "#/LinkInput", **schemas}).is_valid(
        {"name": "candidate", "component_type": "Link", **fields}
    )
    try:
        # A port attribute is a runtime extra, so it is invisible to the type
        # checker - which is the thing under test.
        tz_ps_pypsa.models.Link(name="candidate", **fields)  # type: ignore[arg-type]
        model_accepts = True
    except ValidationError:
        model_accepts = False
    multi_port_context.verdicts = [schema_accepts, model_accepts]


@then(parsers.parse("the {noun} is attached"))
def _(multi_port_context: MultiPortContext, noun: str) -> None:
    assert multi_port_context.refusal is None, multi_port_context.refusal
    assert multi_port_context.attached is not None


@then(parsers.parse('its wire body carries bus2 as "{bus}" and {family}2 as {value:g}'))
def _(multi_port_context: MultiPortContext, bus: str, family: str, value: float) -> None:
    assert multi_port_context.attached is not None
    wire = multi_port_context.attached.serialize_write_body()
    assert wire["bus2"] == bus
    assert wire[f"{family}2"] == value


@then("its efficiency2 is held as a series, one value per timestep")
def _(multi_port_context: MultiPortContext) -> None:
    link = multi_port_context.attached
    network = multi_port_context.network
    assert link is not None and network is not None
    parameter = link.find_parameter("efficiency2")
    assert parameter is not None
    assert parameter.values == tuple(_PER_TIMESTEP_EFFICIENCY)
    assert len(parameter.values) == len(network.timesteps)
    # A series lives in the parameter, not the field, so the two cannot disagree.
    assert link.serialize_write_body().get("efficiency2") is None


@then("its wire body carries bus2 as an empty name")
def _(multi_port_context: MultiPortContext) -> None:
    assert multi_port_context.attached is not None
    assert multi_port_context.attached.serialize_write_body()["bus2"] == ""


@then("the attach is refused as an attribute the component does not have")
def _(multi_port_context: MultiPortContext) -> None:
    # Asserting the reason, not merely that something raised: a refusal for any
    # other reason would let the port rule rot without a scenario noticing.
    refusal = multi_port_context.refusal
    assert isinstance(refusal, InvalidComponentAttributesError), refusal
    assert refusal.failures
    assert all("Extra inputs are not permitted" in each.message for each in refusal.failures)


@then(parsers.parse('the refusal names "{attribute}"'))
def _(multi_port_context: MultiPortContext, attribute: str) -> None:
    refusal = multi_port_context.refusal
    assert isinstance(refusal, InvalidComponentAttributesError), refusal
    assert [failure.attribute for failure in refusal.failures] == [attribute]


@then("the attach is accepted")
def _(multi_port_context: MultiPortContext) -> None:
    assert multi_port_context.refusal is None, multi_port_context.refusal
    # Without this a silently dropped port attribute would still pass.
    assert multi_port_context.attached is not None
    assert (
        multi_port_context.attached.serialize_write_body()[multi_port_context.last_attribute]
        == "heat"
    )


@then(parsers.parse("both {verdict} it"))
def _(multi_port_context: MultiPortContext, verdict: str) -> None:
    expected = {"accept": True, "reject": False}[verdict]
    assert multi_port_context.verdicts == [expected, expected]
