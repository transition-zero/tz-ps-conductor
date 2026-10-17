from __future__ import annotations

import pytest
from tz_ps_constraints import (
    Constant,
    ConstraintSyntaxError,
    Filter,
    LinearConstraint,
    ParsedConstraint,
    Quantity,
    Sense,
    Term,
    normalise_constraint,
    parse_constraint,
)

STRICT_MESSAGE = (
    "Use `{sense}`. An optimiser can't hold a strict inequality, "
    "so the value at the boundary is allowed."
)


def _build_quantity(text: str, name: str, *filters: Filter, start: int = 0) -> Quantity:
    name_position = text.index(name, start)
    return Quantity(
        name=name,
        filters=filters,
        position=text.rindex("sum", 0, name_position),
        name_position=name_position,
    )


def test_a_quantity_alone_is_a_term_with_coefficient_one() -> None:
    # Arrange
    text = "sum(Load.p_set) >= 0"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert parsed == ParsedConstraint(
        left=(Term(1.0, _build_quantity(text, "Load.p_set")),),
        sense=Sense.GREATER_EQUAL,
        right=(Constant(0.0),),
    )


def test_a_number_times_a_quantity_carries_the_number_as_its_coefficient() -> None:
    # Arrange
    text = "0.3 * sum(Load.p_set) <= sum(Generator.p)"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert parsed == ParsedConstraint(
        left=(Term(0.3, _build_quantity(text, "Load.p_set")),),
        sense=Sense.LESS_EQUAL,
        right=(Term(1.0, _build_quantity(text, "Generator.p")),),
    )


def test_a_number_alone_is_a_constant() -> None:
    # Arrange
    text = "5000 == sum(Store.e_nom)"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert parsed.left == (Constant(5000.0),)


def test_minus_negates_the_term_after_it_and_plus_keeps_it() -> None:
    # Arrange
    text = "sum(a) - 2 * sum(b) + 3 - 4 + sum(c) - sum(d) >= 0"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert parsed.left == (
        Term(1.0, _build_quantity(text, "a")),
        Term(-2.0, _build_quantity(text, "b")),
        Constant(3.0),
        Constant(-4.0),
        Term(1.0, _build_quantity(text, "c")),
        Term(-1.0, _build_quantity(text, "d")),
    )


def test_a_minus_before_sum_negates_the_quantity_as_minus_one_times_it() -> None:
    # Arrange
    text = "-sum(a) >= 1 - -sum(b)"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert parsed == ParsedConstraint(
        left=(Term(-1.0, _build_quantity(text, "a")),),
        sense=Sense.GREATER_EQUAL,
        right=(Constant(1.0), Term(1.0, _build_quantity(text, "b"))),
    )


@pytest.mark.parametrize(
    ("symbol", "sense"),
    [("==", Sense.EQUAL), ("<=", Sense.LESS_EQUAL), (">=", Sense.GREATER_EQUAL)],
)
def test_each_sense_parses(symbol: str, sense: Sense) -> None:
    # Arrange
    text = f"sum(a) {symbol} 1"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert parsed.sense is sense


def test_an_equals_filter_holds_its_one_value() -> None:
    # Arrange
    text = "sum(Link.p_nom[carrier=wind]) >= 1"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert parsed.left == (
        Term(
            1.0,
            _build_quantity(
                text, "Link.p_nom", Filter("carrier", ("wind",), position=text.index("carrier"))
            ),
        ),
    )


def test_an_in_filter_holds_every_value_in_order() -> None:
    # Arrange
    text = 'sum(Generator.p_nom[carrier in (wind, "battery charger", solar)]) >= 1'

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
        'sum(Link.p_nom[carrier="battery charger", bus="VIC"]) == '
        '0.95 * sum(Link.p_nom[carrier="battery discharger", bus="VIC battery"])'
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
                    "Link.p_nom",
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
                    "Link.p_nom",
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
        ("node.1", "node.1"),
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
    text = f"sum(Link.p_nom[bus={written}]) >= 1"

    # Act
    parsed = parse_constraint(text)

    # Assert
    term = parsed.left[0]
    assert isinstance(term, Term)
    assert term.quantity.filters[0].values == (value,)


def test_whitespace_between_tokens_is_ignored() -> None:
    # Arrange
    text = '  2 *sum ( Link.p_nom [ bus = "VIC" ,\n\tcarrier in( a ,b ) ] )>=-1 '

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert parsed == ParsedConstraint(
        left=(
            Term(
                2.0,
                _build_quantity(
                    text,
                    "Link.p_nom",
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
    text = f"{written} * sum(a) >= {written}"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert parsed.left == (Term(value, _build_quantity(text, "a")),)
    assert parsed.right == (Constant(value),)


def test_the_quantity_name_is_kept_as_written_for_the_framework_to_resolve() -> None:
    # Arrange
    text = "sum(flow_cap[techs=ccgt, nodes in (A, B)]) <= sum(Any.Thing.at_all)"

    # Act
    parsed = parse_constraint(text)

    # Assert
    names = [term.quantity.name for term in (*parsed.left, *parsed.right) if isinstance(term, Term)]
    assert names == ["flow_cap", "Any.Thing.at_all"]


def test_normalising_moves_every_term_left_and_every_constant_right() -> None:
    # Arrange
    text = "sum(a) + 5 == 0.95 * sum(b) - 2"
    parsed = parse_constraint(text)

    # Act
    normalised = normalise_constraint(parsed)

    # Assert
    assert normalised == LinearConstraint(
        terms=(Term(1.0, _build_quantity(text, "a")), Term(-0.95, _build_quantity(text, "b"))),
        sense=Sense.EQUAL,
        constant=-7.0,
    )


def test_normalising_keeps_the_sense_when_the_terms_start_on_the_right() -> None:
    # Arrange
    text = "10 <= sum(a)"
    parsed = parse_constraint(text)

    # Act
    normalised = normalise_constraint(parsed)

    # Assert
    assert normalised == LinearConstraint(
        terms=(Term(-1.0, _build_quantity(text, "a")),),
        sense=Sense.LESS_EQUAL,
        constant=-10.0,
    )


@pytest.mark.parametrize(("strict", "allowed"), [(">", ">="), ("<", "<=")])
def test_a_strict_inequality_is_refused_with_the_sense_to_use(strict: str, allowed: str) -> None:
    # Arrange
    text = f"sum(a) {strict} 5"

    # Act
    with pytest.raises(ConstraintSyntaxError) as raised:
        parse_constraint(text)

    # Assert
    assert raised.value.message == STRICT_MESSAGE.format(sense=allowed)
    assert raised.value.position == text.index(strict)


@pytest.mark.parametrize(
    "text",
    ["sum(a) * sum(b) >= 0", "1 <= 2 * sum(a) * sum(b[k=v])"],
)
def test_a_product_of_two_quantities_is_refused_at_the_second_star(text: str) -> None:
    # Act
    with pytest.raises(ConstraintSyntaxError) as raised:
        parse_constraint(text)

    # Assert
    assert raised.value.message == (
        "Two quantities can't be multiplied: a constraint must be linear, "
        "so a quantity can only be multiplied by a number."
    )
    assert raised.value.position == text.rindex("*")


@pytest.mark.parametrize(
    ("text", "position"),
    [
        ("", 0),
        ("   ", 3),
        ("sum(a) >= ", 10),
        ("sum(a)", 6),
        ("sum(a) = 1", 7),
        ("sum(a) >= 1 <= 2", 12),
        ("sum(a) >= 1 @", 12),
        ("sum a) >= 1", 4),
        ("sum() >= 1", 4),
        ("sum(a >= 1", 6),
        ("sum(a[]) >= 1", 6),
        ("sum(a[k]) >= 1", 7),
        ("sum(a[k=]) >= 1", 8),
        ("sum(a[k=v k2=w]) >= 1", 10),
        ("sum(a[k in ()]) >= 1", 12),
        ("sum(a[k in (v w)]) >= 1", 14),
        ("sum(a[k in v]) >= 1", 11),
        ('sum(a[k="v]) >= 1', 8),
        ("sum(a[k=v) >= 1", 9),
        ("sum(a) * 2 >= 1", 7),
        ("2 * 3 >= 1", 4),
        ("2 sum(a) >= 1", 2),
        ("Link.p_nom >= 1", 0),
        ("1e400 * sum(a) >= 0", 0),
        ("sum(a) >= - x", 12),
    ],
)
def test_every_error_names_the_position_of_the_character_at_fault(text: str, position: int) -> None:
    # Act
    with pytest.raises(ConstraintSyntaxError) as raised:
        parse_constraint(text)

    # Assert
    assert raised.value.position == position
    assert raised.value.message
    assert str(raised.value) == f"{raised.value.message} (at position {position})"
