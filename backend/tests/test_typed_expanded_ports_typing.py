"""Each construction here is also a mypy assertion: a line with no `type: ignore` must
type-check, and a line with `type: ignore[code]` must be refused with that code, since
strict mypy reports an ignore that suppresses nothing.
"""

from __future__ import annotations

import pytest
import tz_ps_pypsa
from pydantic import ValidationError
from tz_ps_pypsa.models import Bus, Link, Process

from tz_ps_conductor.network import Network


def test_a_three_port_link_type_checks_and_holds_its_ports() -> None:
    link = Link(name="l3", bus0="a", bus1="b", bus2="c", efficiency2=[0.9, 0.9, 0.9])

    assert link.serialize_write_body()["bus2"] == "c"
    assert [(p.attribute, p.values.tolist()) for p in link.parameters] == [
        ("efficiency2", [0.9, 0.9, 0.9])
    ]


def test_a_three_port_process_type_checks_and_holds_its_ports() -> None:
    process = Process(name="chp", bus0="gas", bus1="elec", bus2="heat", rate1=0.4, rate2=0.45)

    wire = process.serialize_write_body()
    assert wire["bus2"] == "heat"
    assert wire["rate2"] == 0.45


def test_a_three_port_link_added_to_a_network_keeps_its_class() -> None:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = ("t0", "t1", "t2")
    for name in ("a", "b", "c"):
        network.add_component(Bus(name=name))

    network.add_component(
        Link(name="l3", bus0="a", bus1="b", bus2="c", efficiency2=[0.9, 0.9, 0.9])
    )
    found: Link | None = network.find_component(Link, "l3")

    assert found is not None and found.name == "l3"
    assert found.serialize_write_body()["bus2"] == "c"


def test_a_high_or_skipped_port_number_type_checks() -> None:
    skipped = Link(name="x", bus0="a", bus1="b", bus3="c")
    with_efficiency = Link(name="x", bus0="a", bus1="b", bus7="g", efficiency7=0.5)
    high = Link(name="x", bus0="a", bus1="b", bus1000="z")

    assert skipped.serialize_write_body()["bus3"] == "c"
    assert "bus2" not in skipped.serialize_write_body()
    assert with_efficiency.serialize_write_body()["bus7"] == "g"
    assert with_efficiency.serialize_write_body()["efficiency7"] == 0.5
    assert high.serialize_write_body()["bus1000"] == "z"


def test_an_empty_port_type_checks() -> None:
    link = Link(name="spare", bus0="a", bus1="b", bus2="")

    assert link.serialize_write_body()["bus2"] == ""


def test_a_wrongly_typed_port_value_passes_mypy_and_is_refused_at_runtime() -> None:
    with pytest.raises(ValidationError):
        Link(name="x", bus0="a", bus1="b", bus2=5)
    with pytest.raises(ValidationError):
        Link(name="x", bus0="a", bus1="b", efficiency2="high")


def test_the_output_p2_passes_mypy_and_is_refused_at_runtime() -> None:
    with pytest.raises(ValidationError):
        Link(name="x", bus0="a", bus1="b", p2=1.0)


def test_a_mistyped_attribute_passes_mypy_and_is_refused_at_runtime() -> None:
    with pytest.raises(ValidationError):
        Link(name="x", bus0="a", bus1="b", p_nomm=5)


def test_a_declared_field_keeps_its_type_under_mypy() -> None:
    with pytest.raises(ValidationError):
        Link(name="x", bus0=1, bus1="b")  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        Link(name="x", bus0="a", bus1="b", carrier=5)  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        Link(name="x", bus0="a", bus1="b", unmapped=5)  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        Link(name="x", bus0="a")  # type: ignore[call-arg]
    with pytest.raises(ValidationError):
        Link(name="x", bus0="a", bus1="b", component_type="Process")  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        Process(name="x", bus0="a", bus1="b", carrier=5)  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        Bus(name="b", bus2="c")  # type: ignore[call-arg]
