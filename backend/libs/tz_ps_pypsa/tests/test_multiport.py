"""A multi-port component admits the port family its registry declares, and nothing else.

A port attribute is a runtime extra rather than a field, so it is invisible to the
type checker - which is the thing under test. Hence the `call-arg` ignores.

PyPSA grows `bus2`, `efficiency2` and so on per network instance. The generated
models forbid extras, which is what catches a mistyped `p_nomm` - so the port
family has to be admitted deliberately rather than by loosening that.
"""

from __future__ import annotations

import pytest
from pydantic import ValidationError
from tz_ps_pypsa.models import Link, Process


def _error_types(excinfo: pytest.ExceptionInfo[ValidationError]) -> set[str]:
    return {error["type"] for error in excinfo.value.errors()}


def _message(excinfo: pytest.ExceptionInfo[ValidationError]) -> str:
    # A model-level validator reports no `loc`, so the offending names live in
    # the message.
    return " ".join(error["msg"] for error in excinfo.value.errors())


# MPX-B1
def test_the_electrolyser_is_accepted_and_survives_to_wire() -> None:
    link = Link(  # type: ignore[call-arg]
        name="electrolyser",
        bus0="elec",
        bus1="h2",
        bus2="heat",
        efficiency=0.7,
        efficiency2=0.2,
        p_nom=100,
    )

    wire = link.to_wire()
    assert wire["bus2"] == "heat"
    assert wire["efficiency2"] == 0.2


# MPX-B2
def test_a_multi_port_process_is_accepted() -> None:
    process = Process(  # type: ignore[call-arg]
        name="chp", bus0="gas", bus1="elec", bus2="heat", rate1=0.4, rate2=0.45
    )

    wire = process.to_wire()
    assert wire["bus2"] == "heat"
    assert wire["rate2"] == 0.45


# MPX-B3
def test_a_mistyped_attribute_is_still_refused() -> None:
    with pytest.raises(ValidationError) as excinfo:
        Link(name="x", bus0="a", bus1="b", p_nomm=5)  # type: ignore[call-arg]

    assert _error_types(excinfo) == {"extra_forbidden"}
    assert "p_nomm" in _message(excinfo)


# MPX-B4
@pytest.mark.parametrize("field", ["bus2", "bus9", "bus1000"])
def test_a_declared_port_number_is_admitted(field: str) -> None:
    link = Link(name="x", bus0="a", bus1="b", **{field: "c"})  # type: ignore[arg-type]
    assert link.to_wire()[field] == "c"


# MPX-B4
@pytest.mark.parametrize("field", ["bus1", "bus0", "bus02", "bus1x", "bus"])
def test_anything_outside_the_declared_numbering_is_refused(field: str) -> None:
    # bus0 and bus1 are real fields, so supplying them again is not an extra;
    # they are here to pin that they are never treated as *additional* ports.
    if field in Link.model_fields:
        pytest.skip(f"{field} is a declared field, not a candidate extra")
    with pytest.raises(ValidationError) as excinfo:
        Link(name="x", bus0="a", bus1="b", **{field: "c"})  # type: ignore[arg-type]

    assert _error_types(excinfo) == {"extra_forbidden"}
    assert field in _message(excinfo)


# MPX-B4a
def test_additional_ports_need_not_be_contiguous() -> None:
    link = Link(name="gap", bus0="a", bus1="b", bus5="c")  # type: ignore[call-arg]

    assert link.to_wire()["bus5"] == "c"


# MPX-B4b
def test_an_additional_port_may_be_declared_but_unconnected() -> None:
    # PyPSA's consistency check tolerates an empty bus2 - the port exists in the
    # frame but is not connected, which is normal when one table covers several
    # links.
    link = Link(name="spare", bus0="a", bus1="b", bus2="")  # type: ignore[call-arg]

    assert link.to_wire()["bus2"] == ""


# MPX-B5
def test_an_admitted_attribute_is_typed_like_the_base_it_expands() -> None:
    with pytest.raises(ValidationError) as excinfo:
        Link(name="x", bus0="a", bus1="b", efficiency2="not-a-number")  # type: ignore[call-arg]

    assert "extra_forbidden" not in _error_types(excinfo)


# MPX-B6
def test_an_admitted_attribute_takes_the_bases_default_when_unset() -> None:
    link = Link(name="x", bus0="a", bus1="b", bus2="heat")  # type: ignore[call-arg]

    assert link.efficiency == Link.model_fields["efficiency"].default


# MPX-B7
def test_a_family_member_with_no_base_attribute_is_not_admitted() -> None:
    # Process declares delay0/delay1, never an unsuffixed delay, so a bare
    # "delay" expands nothing.
    with pytest.raises(ValidationError) as excinfo:
        Process(name="p", bus0="a", bus1="b", delay=3)  # type: ignore[call-arg]

    assert _error_types(excinfo) == {"extra_forbidden"}


# MPX-B8
def test_an_expanded_output_attribute_is_not_admitted_on_input() -> None:
    # p0 and p1 are outputs and appear in neither projection; p2 expands the same
    # family, so admitting it would make the expansion more permissive than the
    # attribute it expands.
    with pytest.raises(ValidationError) as excinfo:
        Link(name="x", bus0="a", bus1="b", p2=1.0)  # type: ignore[call-arg]

    assert _error_types(excinfo) == {"extra_forbidden"}
