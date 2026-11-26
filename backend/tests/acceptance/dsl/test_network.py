import pytest

from tests.acceptance.dsl.network import parse_changed_fields


def test_each_changed_field_is_read_in_order() -> None:
    assert parse_changed_fields(
        'expression from "sum(Generator.p)" to "max(Generator.p)" and unit from "MWh" to "MW"'
    ) == [("expression", "sum(Generator.p)", "max(Generator.p)"), ("unit", "MWh", "MW")]


def test_a_value_that_holds_a_quoted_selector_is_read_whole() -> None:
    assert parse_changed_fields(
        'expression from "sum(supply(Generator["gas"]))" to "capex()" and unit from "" to "MW"'
    ) == [("expression", 'sum(supply(Generator["gas"]))', "capex()"), ("unit", "", "MW")]


@pytest.mark.parametrize(
    "fields",
    [
        'expression from "a" to "b" and unit frm "MWh" to "MW"',
        'expression from "a" to "b" and',
        'expression from "a" to "b" and ',
    ],
)
def test_text_that_is_not_a_changed_field_is_refused(fields: str) -> None:
    with pytest.raises(ValueError, match="is not a field changed from one value to another"):
        parse_changed_fields(fields)
