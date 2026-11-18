from __future__ import annotations

from dataclasses import dataclass

import pytest
import tz_ps_pypsa
from pytest_bdd import given, then, when
from tz_ps_models import ComponentModel

from tz_ps_conductor.errors import InvalidComponentAttributesError
from tz_ps_conductor.network import Network


@dataclass
class WriteContext:
    network: Network | None = None
    created: ComponentModel | None = None
    refusal: Exception | None = None


@pytest.fixture
def write_context() -> WriteContext:
    return WriteContext()


def _create(
    write_context: WriteContext, component_type: str, name: str, **attributes: object
) -> None:
    assert write_context.network is not None
    try:
        write_context.network.add_component(component_type, name, **attributes)
        write_context.created = write_context.network.find_component(component_type, name)
    except Exception as refusal:  # noqa: BLE001 - the refusal is what a scenario asserts
        write_context.refusal = refusal


@given("a PyPSA network with no components")
def _(write_context: WriteContext) -> None:
    write_context.network = Network(name="write-requirements", framework=tz_ps_pypsa.FRAMEWORK_NAME)


@when("a transformer is created naming only its two buses")
def _(write_context: WriteContext) -> None:
    _create(write_context, "Transformer", "t1", bus0="a", bus1="b")


@then("the transformer is created")
def _(write_context: WriteContext) -> None:
    assert write_context.refusal is None, write_context.refusal
    assert write_context.created is not None
    assert write_context.created.component_type == "Transformer"


@then("its write body carries only its name, its type and its two buses")
def _(write_context: WriteContext) -> None:
    component = write_context.created
    assert component is not None
    assert component.serialize_write_body() == {
        "name": "t1",
        "component_type": "Transformer",
        "bus0": "a",
        "bus1": "b",
    }


@when("a transformer is created naming only one of its two buses")
def _(write_context: WriteContext) -> None:
    _create(write_context, "Transformer", "t2", bus0="a")


@then("the creation is refused, naming the bus that is missing")
def _(write_context: WriteContext) -> None:
    refusal = write_context.refusal
    assert isinstance(refusal, InvalidComponentAttributesError), refusal
    assert any(failure.attribute == "bus1" for failure in refusal.failures)


@when("a generator is created without a nominal power")
def _(write_context: WriteContext) -> None:
    _create(write_context, "Generator", "g1", bus="a")


@then("the generator reports no nominal power")
def _(write_context: WriteContext) -> None:
    assert write_context.refusal is None, write_context.refusal
    component = write_context.created
    assert component is not None
    # The field name goes through a local because the two linters disagree on a
    # literal-string getattr: mypy reads it as attribute access and reports
    # attr-defined, since the declared type here is the base ComponentModel;
    # ruff's B009 autofix rewrites it back into component.p_nom.
    attribute = "p_nom"
    assert getattr(component, attribute) is None


@then("its write body carries none")
def _(write_context: WriteContext) -> None:
    component = write_context.created
    assert component is not None
    assert "p_nom" not in component.serialize_write_body()
