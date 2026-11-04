from __future__ import annotations

import re

import pytest
from tz_ps_expressions import (
    Constant,
    Filter,
    LinearConstraint,
    ParsedConstraint,
    Quantity,
    Sense,
    Term,
    normalise_constraint,
    parse_constraint,
)


def _build_quantity(
    text: str, component_type: str, attribute: str, *filters: Filter, start: int = 0
) -> Quantity:
    pattern = rf"sum\s*\(\s*({component_type})\b.*?\.\s*({attribute})\b"
    matched = re.compile(pattern, re.DOTALL).search(text, start)
    assert matched is not None
    return Quantity(
        component_type=component_type,
        filters=filters,
        attribute=attribute,
        position=matched.start(),
        component_type_position=matched.start(1),
        attribute_position=matched.start(2),
    )


def test_a_number_times_a_quantity_carries_the_number_as_its_coefficient() -> None:
    # Arrange
    text = "0.3 * sum(Load.p_set) <= sum(Generator.p)"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert parsed == ParsedConstraint(
        left=(Term(0.3, _build_quantity(text, "Load", "p_set")),),
        sense=Sense.LESS_EQUAL,
        right=(Term(1.0, _build_quantity(text, "Generator", "p")),),
    )


def test_minus_negates_the_term_after_it_and_plus_keeps_it() -> None:
    # Arrange
    text = "sum(A.x) - 2 * sum(B.x) + 3 - 4 + sum(C.x) - sum(D.x) >= 0"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert parsed.left == (
        Term(1.0, _build_quantity(text, "A", "x")),
        Term(-2.0, _build_quantity(text, "B", "x")),
        Constant(3.0),
        Constant(-4.0),
        Term(1.0, _build_quantity(text, "C", "x")),
        Term(-1.0, _build_quantity(text, "D", "x")),
    )


def test_a_minus_before_sum_negates_the_quantity_as_minus_one_times_it() -> None:
    # Arrange
    text = "-sum(A.x) >= 1 - -sum(B.x)"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert parsed == ParsedConstraint(
        left=(Term(-1.0, _build_quantity(text, "A", "x")),),
        sense=Sense.GREATER_EQUAL,
        right=(Constant(1.0), Term(1.0, _build_quantity(text, "B", "x"))),
    )


@pytest.mark.parametrize(
    ("symbol", "sense"),
    [("==", Sense.EQUAL), ("<=", Sense.LESS_EQUAL), (">=", Sense.GREATER_EQUAL)],
)
def test_each_sense_parses(symbol: str, sense: Sense) -> None:
    # Arrange
    text = f"sum(A.x) {symbol} 1"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert parsed.sense is sense


def test_an_equals_filter_holds_its_one_value() -> None:
    # Arrange
    text = "sum(Link[carrier=wind].p_nom) >= 1"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert parsed.left == (
        Term(
            1.0,
            _build_quantity(
                text, "Link", "p_nom", Filter("carrier", ("wind",), position=text.index("carrier"))
            ),
        ),
    )


def test_an_in_filter_holds_every_value_in_order() -> None:
    # Arrange
    text = 'sum(Generator[carrier in (wind, "battery charger", solar)].p_nom) >= 1'

    # Act
    parsed = parse_constraint(text)

    # Assert
    term = parsed.left[0]
    assert isinstance(term, Term)
    assert term.quantity.filters == (
        Filter("carrier", ("wind", "battery charger", "solar"), position=text.index("carrier")),
    )


def test_filters_are_separated_by_commas_and_keep_their_order() -> None:
    # Arrange
    text = (
        'sum(Link[carrier="battery charger", bus="VIC"].p_nom) == '
        '0.95 * sum(Link[carrier="battery discharger", bus="VIC battery"].p_nom)'
    )
    second = text.index("0.95")

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert parsed == ParsedConstraint(
        left=(
            Term(
                1.0,
                _build_quantity(
                    text,
                    "Link",
                    "p_nom",
                    Filter("carrier", ("battery charger",), position=text.index("carrier")),
                    Filter("bus", ("VIC",), position=text.index("bus")),
                ),
            ),
        ),
        sense=Sense.EQUAL,
        right=(
            Term(
                0.95,
                _build_quantity(
                    text,
                    "Link",
                    "p_nom",
                    Filter(
                        "carrier",
                        ("battery discharger",),
                        position=text.index("carrier", second),
                    ),
                    Filter("bus", ("VIC battery",), position=text.index("bus", second)),
                    start=second,
                ),
            ),
        ),
    )


@pytest.mark.parametrize(
    ("written", "value"),
    [
        ('"battery charger"', "battery charger"),
        ("'VIC battery'", "VIC battery"),
        ('"  padded  "', "  padded  "),
        ('"in"', "in"),
        ("VIC", "VIC"),
        ('"node.1"', "node.1"),
        ("2030", "2030"),
        (r'"say \"hi\""', 'say "hi"'),
        (r"'it\'s'", "it's"),
        (r'"back\\slash"', "back\\slash"),
        (r'"C:\path"', r"C:\path"),
    ],
)
def test_a_value_is_quoted_or_bare_and_a_quoted_one_keeps_its_spaces(
    written: str, value: str
) -> None:
    # Arrange
    text = f"sum(Link[bus={written}].p_nom) >= 1"

    # Act
    parsed = parse_constraint(text)

    # Assert
    term = parsed.left[0]
    assert isinstance(term, Term)
    assert term.quantity.filters[0].values == (value,)


def test_whitespace_between_tokens_is_ignored() -> None:
    # Arrange
    text = '  2 *sum ( Link [ bus = "VIC" ,\n\tcarrier in( a ,b ) ] . p_nom )>=-1 '

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert parsed == ParsedConstraint(
        left=(
            Term(
                2.0,
                _build_quantity(
                    text,
                    "Link",
                    "p_nom",
                    Filter("bus", ("VIC",), position=text.index("bus")),
                    Filter("carrier", ("a", "b"), position=text.index("carrier")),
                ),
            ),
        ),
        sense=Sense.GREATER_EQUAL,
        right=(Constant(-1.0),),
    )


@pytest.mark.parametrize(
    ("written", "value"),
    [
        ("42", 42.0),
        ("0.95", 0.95),
        (".5", 0.5),
        ("7.", 7.0),
        ("1e3", 1000.0),
        ("2.5E-2", 0.025),
        ("1e+2", 100.0),
        ("-3", -3.0),
        ("-1.5e2", -150.0),
    ],
)
def test_a_number_may_be_an_integer_a_decimal_an_exponent_or_negative(
    written: str, value: float
) -> None:
    # Arrange
    text = f"{written} * sum(A.x) >= {written}"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert parsed.left == (Term(value, _build_quantity(text, "A", "x")),)
    assert parsed.right == (Constant(value),)


def test_the_type_and_attribute_are_kept_as_written_for_the_framework_to_resolve() -> None:
    # Arrange
    text = "sum(TechNode[techs=ccgt, nodes in (A, B)].flow_cap) <= sum(Any.at_all)"

    # Act
    parsed = parse_constraint(text)

    # Assert
    names = [
        (term.quantity.component_type, term.quantity.attribute)
        for term in (*parsed.left, *parsed.right)
        if isinstance(term, Term)
    ]
    assert names == [("TechNode", "flow_cap"), ("Any", "at_all")]


def test_normalising_moves_every_term_left_and_every_constant_right() -> None:
    # Arrange
    text = "sum(A.x) + 5 == 0.95 * sum(B.x) - 2"
    parsed = parse_constraint(text)

    # Act
    normalised = normalise_constraint(parsed)

    # Assert
    assert normalised == LinearConstraint(
        terms=(
            Term(1.0, _build_quantity(text, "A", "x")),
            Term(-0.95, _build_quantity(text, "B", "x")),
        ),
        sense=Sense.EQUAL,
        constant=-7.0,
    )


def test_normalising_keeps_the_sense_when_the_terms_start_on_the_right() -> None:
    # Arrange
    text = "10 <= sum(A.x)"
    parsed = parse_constraint(text)

    # Act
    normalised = normalise_constraint(parsed)

    # Assert
    assert normalised == LinearConstraint(
        terms=(Term(-1.0, _build_quantity(text, "A", "x")),),
        sense=Sense.LESS_EQUAL,
        constant=-10.0,
    )
