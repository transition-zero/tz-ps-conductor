"""A multi-port component admits the port family its registry declares, and nothing else.

PyPSA grows `bus2`, `efficiency2` and so on per network instance. A multi-port
model therefore allows extras and refuses the undeclared ones itself, so a
mistyped `p_nomm` is caught by the validator rather than by pydantic.
"""

from __future__ import annotations

import re
from typing import Any

import pytest
from pydantic import ValidationError
from tz_ps_models import ComponentType
from tz_ps_pypsa.models import Link, Process, component_types


def _error_types(excinfo: pytest.ExceptionInfo[ValidationError]) -> set[str]:
    return {error["type"] for error in excinfo.value.errors()}


def _locations(excinfo: pytest.ExceptionInfo[ValidationError]) -> set[str]:
    # One error per refused attribute, each under its own name, so a transport can
    # report it as a per-field failure rather than leave the caller reading prose.
    return {".".join(str(part) for part in error["loc"]) for error in excinfo.value.errors()}


_PORTS: dict[str, Any] = {"bus0": "a", "bus1": "b"}
"""A plain ComponentModel takes its attributes as extras, which mypy cannot check."""


def _message(excinfo: pytest.ExceptionInfo[ValidationError]) -> str:
    """The wording, which names the base attribute rather than the refused one - the
    refused one is the location."""
    return " ".join(error["msg"] for error in excinfo.value.errors())


def test_the_electrolyser_is_accepted_and_survives_serialize_write_body() -> None:
    link = Link(
        name="electrolyser",
        bus0="elec",
        bus1="h2",
        bus2="heat",
        efficiency=0.7,
        efficiency2=0.2,
        p_nom=100,
    )

    wire = link.serialize_write_body()
    assert wire["bus2"] == "heat"
    assert wire["efficiency2"] == 0.2


def test_a_multi_port_process_is_accepted() -> None:
    process = Process(name="chp", bus0="gas", bus1="elec", bus2="heat", rate1=0.4, rate2=0.45)

    wire = process.serialize_write_body()
    assert wire["bus2"] == "heat"
    assert wire["rate2"] == 0.45


def test_a_mistyped_attribute_is_still_refused() -> None:
    with pytest.raises(ValidationError) as excinfo:
        Link(name="x", bus0="a", bus1="b", p_nomm=5)

    assert _error_types(excinfo) == {"extra_forbidden"}
    assert _locations(excinfo) == {"p_nomm"}


@pytest.mark.parametrize("field", ["bus2", "bus9", "bus1000"])
def test_a_declared_port_number_is_admitted(field: str) -> None:
    link = Link(name="x", bus0="a", bus1="b", **{field: "c"})  # type: ignore[arg-type]
    assert link.serialize_write_body()[field] == "c"


@pytest.mark.parametrize("field", ["bus1", "bus0", "bus02", "bus1x", "bus"])
def test_anything_outside_the_declared_numbering_is_refused(field: str) -> None:
    # bus0 and bus1 are real fields, so supplying them again is not an extra;
    # they are here to pin that they are never treated as *additional* ports.
    if field in Link.model_fields:
        pytest.skip(f"{field} is a declared field, not a candidate extra")
    with pytest.raises(ValidationError) as excinfo:
        Link(name="x", bus0="a", bus1="b", **{field: "c"})  # type: ignore[arg-type]

    assert _error_types(excinfo) == {"extra_forbidden"}
    assert _locations(excinfo) == {field}


def test_additional_ports_need_not_be_contiguous() -> None:
    link = Link(name="gap", bus0="a", bus1="b", bus5="c")

    assert link.serialize_write_body()["bus5"] == "c"


def test_an_additional_port_may_be_declared_but_unconnected() -> None:
    # PyPSA's consistency check tolerates an empty bus2 - the port exists in the
    # frame but is not connected, which is normal when one table covers several
    # links.
    link = Link(name="spare", bus0="a", bus1="b", bus2="")

    assert link.serialize_write_body()["bus2"] == ""


def test_an_admitted_attribute_is_typed_like_the_base_it_expands() -> None:
    with pytest.raises(ValidationError) as excinfo:
        Link(name="x", bus0="a", bus1="b", efficiency2="not-a-number")

    assert _error_types(excinfo) == {"port_attribute_type"}
    assert "efficiency" in _message(excinfo)


def test_an_unset_port_attribute_is_absent_rather_than_defaulted() -> None:
    # Registry defaults are documentation, never pydantic defaults, so an
    # unstated efficiency2 does not exist - it is not silently 1.
    link = Link(name="x", bus0="a", bus1="b", bus2="heat")

    assert "efficiency2" not in link.serialize_write_body()
    assert link.model_extra == {"bus2": "heat"}


def test_a_family_name_without_a_port_number_is_not_admitted() -> None:
    # A port attribute needs a number. A bare family name never matches the
    # pattern, whatever base the registry resolves for it.
    with pytest.raises(ValidationError) as excinfo:
        Process(name="p", bus0="a", bus1="b", delay=3)

    assert _error_types(excinfo) == {"extra_forbidden"}


def test_an_expanded_output_attribute_is_not_admitted_on_input() -> None:
    # p0 and p1 are outputs and appear in neither projection; p2 expands the same
    # family, so admitting it would make the expansion more permissive than the
    # attribute it expands.
    with pytest.raises(ValidationError) as excinfo:
        Link(name="x", bus0="a", bus1="b", p2=1.0)

    assert _error_types(excinfo) == {"extra_forbidden"}


def test_a_refused_assignment_leaves_the_component_untouched() -> None:
    # extra="allow" writes the value before the validator runs, so a refusal that
    # does not undo the write leaves the stray on the model: it reaches the wire,
    # and every later assignment fails again on the same stale value.
    link = Link(name="x", bus0="a", bus1="b")

    with pytest.raises(ValidationError):
        link.p_nomm = 5

    assert link.model_extra == {}
    assert "p_nomm" not in link.serialize_stored_body()
    link.bus2 = "heat"
    assert link.serialize_write_body()["bus2"] == "heat"


@pytest.mark.parametrize(
    "field,value,expected",
    [
        ("delay2", 3, 3),
        ("cyclic_delay2", False, False),
        ("efficiency2", "0.25", 0.25),
        ("efficiency2", 1, 1.0),
        ("delay2", "4", 4),
    ],
)
def test_every_admitted_family_is_coerced_to_its_base_type(
    field: str, value: object, expected: object
) -> None:
    # The declared families are bus, efficiency, delay and cyclic_delay; only the
    # first two were exercised, and coercion was only ever observed failing.
    link = Link(name="x", bus0="a", bus1="b", **{field: value})  # type: ignore[arg-type]

    carried = link.serialize_write_body()[field]
    assert carried == expected
    assert type(carried) is type(expected)


def test_a_process_admits_its_own_delay_family() -> None:
    # Process resolves delay2 from delay1, where Link resolves it from delay.
    process = Process(name="p", bus0="a", bus1="b", delay2=5)

    assert process.serialize_write_body()["delay2"] == 5


def test_model_copy_does_not_smuggle_an_undeclared_attribute_onto_the_wire() -> None:
    # model_copy is the documented way to update a frozen model, and pydantic
    # applies no validation to `update`. With extras allowed, an undeclared name
    # would otherwise reach the warehouse and fail only on the next load.
    link = Link(name="x", bus0="a", bus1="b")

    # Construction reports a ValidationError; model_copy runs the same check
    # outside pydantic's validator machinery, so it surfaces the underlying
    # error. Both are ValueError, which is what a caller can rely on.
    with pytest.raises(ValueError, match="p_nomm"):
        link.model_copy(update={"p_nomm": 5})


def test_model_copy_still_admits_a_declared_port_attribute() -> None:
    link = Link(name="x", bus0="a", bus1="b").model_copy(update={"bus2": "heat"})

    assert link.serialize_write_body()["bus2"] == "heat"


@pytest.mark.parametrize(
    "field,value", [("bus2", 17), ("efficiency2", "not-a-number"), ("delay2", "half")]
)
def test_a_badly_typed_port_attribute_is_named_in_the_error(field: str, value: object) -> None:
    # The coercion runs through a standalone TypeAdapter, whose error carries its
    # own loc rather than the attribute's - so without help the caller is told
    # "Input should be a valid string" with nothing naming the field.
    with pytest.raises(ValidationError) as excinfo:
        Link(name="x", bus0="a", bus1="b", **{field: value})  # type: ignore[arg-type]

    assert _locations(excinfo) == {field}


def test_a_port_attribute_carries_a_series_where_its_base_can() -> None:
    # PyPSA stores a time-varying efficiency2 in links_t, which is the
    # temperature-dependent heat-pump case the attribute's own docs cite.
    link = Link(name="x", bus0="a", bus1="b", bus2="heat", efficiency2=[0.2, 0.3])

    # A series is projected as a parameter, never into the wire body - the same
    # place the base attribute's series goes.
    assert [(p.attribute, p.values.tolist()) for p in link.parameters] == [
        ("efficiency2", [0.2, 0.3])
    ]
    assert "efficiency2" not in link.serialize_write_body()


def test_a_port_attribute_whose_base_takes_no_series_still_refuses_one() -> None:
    # bus1 is a name, so bus2 is a name; extending capability to the family must
    # not extend it to families whose base never had it.
    with pytest.raises(ValueError, match="series-capable"):
        Link(name="x", bus0="a", bus1="b", bus2=["a", "b"])


def test_a_series_on_an_undeclared_attribute_is_still_refused() -> None:
    with pytest.raises(ValueError):
        Link(name="x", bus0="a", bus1="b", p_nomm=[1.0, 2.0])


@pytest.mark.parametrize(
    "component,port,value",
    [
        (Link, "bus2", 5),
        (Link, "bus2", None),
        (Link, "bus7", 5),
        (Link, "efficiency2", "high"),
        (Link, "efficiency7", "high"),
        (Link, "delay2", "half"),
        (Process, "rate2", "high"),
    ],
)
def test_a_badly_typed_port_attribute_is_refused_under_its_own_name(
    component: type[Link | Process], port: str, value: object
) -> None:
    with pytest.raises(ValidationError) as excinfo:
        component(name="x", bus0="a", bus1="b", **{port: value})  # type: ignore[arg-type]

    assert [error["loc"] for error in excinfo.value.errors()] == [(port,)]


def test_no_output_port_is_a_model_field() -> None:
    assert "p2" not in Link.model_fields
    assert "p2" not in Process.model_fields


@pytest.mark.parametrize("component", [Link, Process])
def test_a_multi_port_model_keeps_pydantic_s_own_constructor(
    component: type[Link | Process],
) -> None:
    assert "__init__" not in vars(component)
    assert component.__pydantic_custom_init__ is False


def _find_type(name: str) -> ComponentType:
    return next(component_type for component_type in component_types if component_type.name == name)


def test_every_port_family_declares_the_numbered_suffix_pattern() -> None:
    link_type = _find_type("Link")
    patterns = {family.name: family.pattern for family in link_type.port_families}

    assert patterns["bus"] == r"^bus(?:[2-9]|[1-9]\d+)(?![\s\S])"
    assert re.fullmatch(patterns["bus"], "bus2") is not None
    assert re.fullmatch(patterns["bus"], "bus10") is not None
    for component_type in component_types:
        for family in component_type.port_families:
            assert family.pattern == rf"^{family.name}(?:[2-9]|[1-9]\d+)(?![\s\S])"


class TestTheOutputPortFamily:
    """The other half of the port declaration: the write models carry the input
    families, and the output family names the flows a solve reports per instance."""

    def _link_type(self) -> ComponentType:
        return _find_type("Link")

    def test_a_single_port_type_declares_no_family(self) -> None:
        assert _find_type("Generator").port_families == ()

    def test_a_solved_port_flow_is_an_output_of_the_type(self) -> None:
        # p2 is grown per instance and p1 is a declared ParameterType, so the two
        # halves of the rule answer for one each.
        link_type = self._link_type()

        assert link_type.is_output_attribute("p2") is True
        assert link_type.is_output_attribute("p1") is True

    def test_an_input_port_attribute_is_not_an_output(self) -> None:
        # bus2 and efficiency2 are what a caller writes, not what a solve reports.
        link_type = self._link_type()

        assert link_type.is_output_attribute("bus2") is False
        assert link_type.is_output_attribute("efficiency2") is False


@pytest.mark.parametrize("model", [Link, Process], ids=["Link", "Process"])
def test_the_port_validator_agrees_with_every_input_port_familys_pattern(model: Any) -> None:
    # The validator and PortFamily.pattern are two declarations of one rule, so a name
    # one admits and the other refuses would be stored but never found by its family.
    validator: re.Pattern[str] = model._PORT_ATTRIBUTE
    for family in _find_type(model.__name__).port_families:
        if not family.input:
            continue
        for suffix in ("2", "10", "2\n", "1", "02", "2x", ""):
            name = f"{family.name}{suffix}"
            admitted = validator.match(name)

            assert (admitted is not None) is (re.match(family.pattern, name) is not None), name
            assert admitted is None or admitted.group("family") == family.name, name
