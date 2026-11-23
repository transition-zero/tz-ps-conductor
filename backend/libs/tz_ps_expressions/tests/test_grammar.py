from __future__ import annotations

import pytest
from tz_ps_expressions import (
    Call,
    Negation,
    Number,
    Operation,
    Operator,
    Sense,
    iterate_references,
    parse_constraint,
)
from tz_ps_models.expressions import (
    Filter,
    FilterOperator,
    Quantity,
    Selection,
)


def _end_of(text: str, written: str, start: int = 0) -> int:
    return text.index(written, start) + len(written)


def _quantities(text: str) -> list[Quantity]:
    found = list(iterate_references(parse_constraint(text)))
    assert all(isinstance(reference, Quantity) for reference in found)
    return [reference for reference in found if isinstance(reference, Quantity)]


def _number_value(node: object) -> float:
    if isinstance(node, Negation):
        return -_number_value(node.operand)
    assert isinstance(node, Number)
    return node.value


def _sum_of(node: object) -> Quantity:
    assert isinstance(node, Call)
    assert node.function == "sum"
    (argument,) = node.arguments
    assert isinstance(argument, Quantity)
    return argument


def test_a_number_times_a_quantity_is_a_product_of_the_number_and_the_sum() -> None:
    # Arrange
    text = "0.3 * sum(Load.p_set) <= sum(Generator.p)"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert isinstance(parsed.left, Operation)
    assert parsed.left.operator is Operator.MULTIPLY
    assert parsed.left.left == Number(0.3, 0, end=3)
    assert _sum_of(parsed.left.right).attribute == "p_set"
    assert _sum_of(parsed.right).attribute == "p"
    assert parsed.sense is Sense.LESS_EQUAL


def test_minus_and_plus_group_to_the_left_with_products_binding_first() -> None:
    # Arrange
    text = "sum(A.x) - 2 * sum(B.x) + 3 >= 0"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert isinstance(parsed.left, Operation)
    assert parsed.left.operator is Operator.ADD
    assert parsed.left.right == Number(3.0, text.index("3"), end=text.index("3") + 1)
    minus = parsed.left.left
    assert isinstance(minus, Operation)
    assert minus.operator is Operator.SUBTRACT
    assert _sum_of(minus.left).component_type == "A"
    assert isinstance(minus.right, Operation)
    assert minus.right.operator is Operator.MULTIPLY
    assert minus.right.left == Number(2.0, text.index("2"), end=text.index("2") + 1)
    assert _sum_of(minus.right.right).component_type == "B"


def test_a_minus_before_sum_negates_that_sum() -> None:
    # Arrange
    text = "-sum(A.x) >= 1 - -sum(B.x)"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert isinstance(parsed.left, Negation)
    assert _sum_of(parsed.left.operand).component_type == "A"
    assert isinstance(parsed.right, Operation)
    assert parsed.right.operator is Operator.SUBTRACT
    assert parsed.right.left == Number(1.0, 13, end=14)
    assert isinstance(parsed.right.right, Negation)
    assert _sum_of(parsed.right.right.operand).component_type == "B"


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
    (quantity,) = _quantities(text)

    # Assert
    assert quantity.filters == (
        Filter(
            "carrier",
            ("wind",),
            position=text.index("carrier"),
            end=_end_of(text, "carrier=wind"),
        ),
    )


def test_an_in_filter_holds_every_value_in_order() -> None:
    # Arrange
    text = 'sum(Generator[carrier in (wind, "battery charger", solar)].p_nom) >= 1'

    # Act
    (quantity,) = _quantities(text)

    # Assert
    assert quantity.filters == (
        Filter(
            "carrier",
            ("wind", "battery charger", "solar"),
            position=text.index("carrier"),
            operator=FilterOperator.IN,
            end=_end_of(text, "solar)"),
        ),
    )


def test_filters_are_separated_by_commas_and_keep_their_order() -> None:
    # Arrange
    text = (
        'sum(Link[carrier="battery charger", bus="VIC"].p_nom) == '
        '0.95 * sum(Link[carrier="battery discharger", bus="VIC battery"].p_nom)'
    )
    second = text.index("0.95")

    # Act
    first, last = _quantities(text)

    # Assert
    assert first.filters == (
        Filter(
            "carrier",
            ("battery charger",),
            position=text.index("carrier"),
            end=_end_of(text, '"battery charger"'),
        ),
        Filter("bus", ("VIC",), position=text.index("bus"), end=_end_of(text, '"VIC"')),
    )
    assert last.filters == (
        Filter(
            "carrier",
            ("battery discharger",),
            position=text.index("carrier", second),
            end=_end_of(text, '"battery discharger"'),
        ),
        Filter(
            "bus",
            ("VIC battery",),
            position=text.index("bus", second),
            end=_end_of(text, '"VIC battery"'),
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
    (quantity,) = _quantities(text)

    # Assert
    assert quantity.filters[0].values == (value,)


def test_whitespace_between_tokens_is_ignored() -> None:
    # Arrange
    text = '  2 *sum ( Link [ bus = "VIC" ,\n\tcarrier in( a ,b ) ] . p_nom )>=-1 '

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert isinstance(parsed.left, Operation)
    assert parsed.left.left == Number(2.0, text.index("2"), end=text.index("2") + 1)
    quantity = _sum_of(parsed.left.right)
    assert (quantity.component_type, quantity.attribute) == ("Link", "p_nom")
    assert quantity.filters == (
        Filter("bus", ("VIC",), position=text.index("bus"), end=_end_of(text, '"VIC"')),
        Filter(
            "carrier",
            ("a", "b"),
            position=text.index("carrier"),
            operator=FilterOperator.IN,
            end=_end_of(text, "b )"),
        ),
    )
    assert parsed.sense is Sense.GREATER_EQUAL
    assert _number_value(parsed.right) == -1.0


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
    assert isinstance(parsed.left, Operation)
    assert _number_value(parsed.left.left) == value
    assert _number_value(parsed.right) == value


def test_the_type_and_attribute_are_kept_as_written_for_the_framework_to_resolve() -> None:
    # Arrange
    text = "sum(TechNode[techs=ccgt, nodes in (A, B)].flow_cap) <= sum(Any.at_all)"

    # Act
    quantities = _quantities(text)

    # Assert
    assert [(found.component_type, found.attribute) for found in quantities] == [
        ("TechNode", "flow_cap"),
        ("Any", "at_all"),
    ]


def test_the_name_shorthand_is_a_name_filter_with_one_value_or_several() -> None:
    # Arrange
    text = 'Link["charger"].p_nom == Link["a", "b"].p_nom'

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert isinstance(parsed.left, Quantity)
    assert isinstance(parsed.right, Quantity)
    assert parsed.left.filters == (Filter("name", ("charger",), position=5, end=14),)
    assert parsed.right.filters == (
        Filter(
            "name",
            ("a", "b"),
            position=text.index('"a"'),
            operator=FilterOperator.IN,
            end=_end_of(text, '"b"'),
        ),
    )


def test_a_reference_takes_one_step_in_its_value_and_in_a_filter_key() -> None:
    # Arrange
    text = 'Generator[bus.carrier != "AC"].bus.v_nom >= 1'

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert parsed.left == Quantity(
        component_type="Generator",
        filters=(
            Filter(
                "bus",
                ("AC",),
                10,
                operator=FilterOperator.NOT_EQUAL,
                step="carrier",
                end=_end_of(text, '"AC"'),
            ),
        ),
        attribute="v_nom",
        position=0,
        component_type_position=0,
        attribute_position=text.index("v_nom"),
        step="bus",
        step_position=text.index("bus", 20),
        end=_end_of(text, "v_nom"),
    )


@pytest.mark.parametrize(
    ("written", "operator", "values"),
    [
        ("k not in (a, b)", FilterOperator.NOT_IN, ("a", "b")),
        ('k like "w*"', FilterOperator.LIKE, ("w*",)),
        ("k < -1.5", FilterOperator.LESS, ("-1.5",)),
        ("k <= 2", FilterOperator.LESS_EQUAL, ("2",)),
        ("k > 3", FilterOperator.GREATER, ("3",)),
        ("k >= 4e2", FilterOperator.GREATER_EQUAL, ("4e2",)),
    ],
)
def test_each_filter_operator_holds_its_values(
    written: str, operator: FilterOperator, values: tuple[str, ...]
) -> None:
    # Arrange
    text = f"A[{written}].x >= 1"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert isinstance(parsed.left, Quantity)
    assert parsed.left.filters == (Filter("k", values, 2, operator=operator, end=2 + len(written)),)


def test_a_function_holds_its_arguments_and_over() -> None:
    # Arrange
    text = "sum(A.x / B.y, over=time) >= supply(G[carrier=wind])"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert parsed.left == Call(
        "sum",
        (
            Operation(
                Operator.DIVIDE,
                Quantity("A", (), "x", 4, 4, 6, end=7),
                Quantity("B", (), "y", 10, 10, 12, end=13),
                8,
                end=13,
            ),
        ),
        0,
        over="time",
        over_position=text.index("time"),
        end=25,
    )
    assert parsed.right == Call(
        "supply",
        (Selection("G", (Filter("carrier", ("wind",), 38, end=50),), 36, end=51),),
        29,
        end=52,
    )


def test_a_function_other_than_sum_holds_a_quantity_argument() -> None:
    # Arrange
    text = "mean(A.x) + 1 >= 0"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert parsed.left == Operation(
        Operator.ADD,
        Call("mean", (Quantity("A", (), "x", 5, 5, 7, end=8),), 0, end=9),
        Number(1.0, 12, end=13),
        10,
        end=13,
    )


def test_a_sum_may_be_the_left_side_of_a_product() -> None:
    # Arrange
    text = "sum(A.x) * 2 >= 1"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert parsed.left == Operation(
        Operator.MULTIPLY,
        Call("sum", (Quantity("A", (), "x", 4, 4, 6, end=7),), 0, end=8),
        Number(2.0, 11, end=12),
        9,
        end=12,
    )


def test_products_bind_before_sums() -> None:
    # Arrange
    text = "1 + 2 * A.x >= 0"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert parsed.left == Operation(
        Operator.ADD,
        Number(1.0, 0, end=1),
        Operation(
            Operator.MULTIPLY,
            Number(2.0, 4, end=5),
            Quantity("A", (), "x", 8, 8, 10, end=11),
            6,
            end=11,
        ),
        2,
        end=11,
    )
