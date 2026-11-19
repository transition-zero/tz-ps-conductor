from __future__ import annotations

import math

import pytest
import tz_ps_pypsa
from tz_ps_models import CustomConstraint, InvalidConstraintsError
from tz_ps_workflow.errors import (
    BoundNotFoundError,
    ConstraintNotFoundError,
    DuplicateConstraintError,
    InvalidOperandError,
    MalformedConstraintError,
)
from tz_ps_workflow.steps import (
    Add,
    Scale,
    Set,
    add_constraint,
    remove_constraint,
    update_constraint,
)

from tz_ps_conductor.network import Network

_GAS_CAP_EXPRESSION = 'sum(Generator[carrier="gas"].p) <= 1800'
_WIND_FLOOR = CustomConstraint(name="wind-floor", expression="sum(Generator.p_nom) >= 10")


def _build_network(*constraints: CustomConstraint) -> Network:
    network = Network(name="one-bus", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.constraints = constraints
    return network


def _build_capped_network(expression: str = _GAS_CAP_EXPRESSION) -> Network:
    held = CustomConstraint(name="gas-cap", expression=expression, description="the gas limit")
    return _build_network(held, _WIND_FLOOR)


def test_add_constraint_adds_a_custom_constraint_after_those_that_the_network_holds() -> None:
    # Arrange
    network = _build_network(_WIND_FLOOR)

    # Act
    changed = add_constraint(
        network, name="gas-cap", expression=_GAS_CAP_EXPRESSION, description="the gas limit"
    )

    # Assert
    assert changed.constraints == (
        _WIND_FLOOR,
        CustomConstraint(
            name="gas-cap", expression=_GAS_CAP_EXPRESSION, description="the gas limit"
        ),
    )


@pytest.mark.parametrize("name", ["wind-floor", "WIND-FLOOR"])
def test_add_constraint_refuses_a_name_that_the_network_holds_in_any_case(name: str) -> None:
    # Arrange
    network = _build_network(_WIND_FLOOR)

    # Act and assert
    with pytest.raises(DuplicateConstraintError, match="'wind-floor'"):
        add_constraint(network, name=name, expression=_GAS_CAP_EXPRESSION)
    assert network.constraints == (_WIND_FLOOR,)


@pytest.mark.parametrize(
    ("name", "expression"),
    [("", _GAS_CAP_EXPRESSION), (" gas-cap", _GAS_CAP_EXPRESSION), ("gas-cap", "")],
    ids=["empty-name", "name-with-a-space-before-it", "empty-expression"],
)
def test_add_constraint_refuses_a_constraint_that_no_network_can_hold(
    name: str, expression: str
) -> None:
    # Arrange
    network = _build_network(_WIND_FLOOR)

    # Act and assert
    with pytest.raises(MalformedConstraintError, match=f"{name!r}"):
        add_constraint(network, name=name, expression=expression)
    assert network.constraints == (_WIND_FLOOR,)


@pytest.mark.parametrize(
    ("expression", "changed", "expected"),
    [
        (_GAS_CAP_EXPRESSION, Scale(0.5), 'sum(Generator[carrier="gas"].p) <= 900'),
        (_GAS_CAP_EXPRESSION, Add(-100.0), 'sum(Generator[carrier="gas"].p) <= 1700'),
        (_GAS_CAP_EXPRESSION, Set(2400), 'sum(Generator[carrier="gas"].p) <= 2400'),
        (_GAS_CAP_EXPRESSION, Add(0.5), 'sum(Generator[carrier="gas"].p) <= 1800.5'),
        (_GAS_CAP_EXPRESSION, Add(0.1234567), 'sum(Generator[carrier="gas"].p) <= 1800.1234567'),
        (
            '1800 >= sum(Generator[carrier="gas"].p)',
            Scale(0.5),
            '900 >= sum(Generator[carrier="gas"].p)',
        ),
        (
            '2*sum( Generator["gas"].p )+sum(Generator["coal"].p)  <=  1800 ',
            Scale(0.5),
            '2*sum( Generator["gas"].p )+sum(Generator["coal"].p)  <=  900 ',
        ),
        ("sum(Generator.p_nom) >= 50", Add(-100.0), "sum(Generator.p_nom) >= -50"),
        ("sum(Generator.p_nom) >= -50", Scale(2.0), "sum(Generator.p_nom) >= -100"),
        ("sum(Generator.p_nom) >= (40)", Add(10.0), "sum(Generator.p_nom) >= 50"),
        ("sum(Generator.p_nom) == 1e3", Scale(1e20), "sum(Generator.p_nom) == 1e+23"),
    ],
    ids=[
        "scale",
        "add",
        "set",
        "add-a-fraction",
        "add-a-fraction-of-many-digits",
        "bound-on-the-left",
        "layout-kept",
        "to-a-negative-bound",
        "from-a-negative-bound",
        "bound-in-brackets",
        "large-bound",
    ],
)
def test_update_constraint_changes_the_bound_alone_and_keeps_the_rest_as_written(
    expression: str, changed: Set | Add | Scale, expected: str
) -> None:
    # Arrange
    network = _build_capped_network(expression)

    # Act
    update_constraint(network, name="gas-cap", bound=changed)

    # Assert
    assert network.constraints == (
        CustomConstraint(name="gas-cap", expression=expected, description="the gas limit"),
        _WIND_FLOOR,
    )


def test_update_constraint_finds_the_name_in_any_case() -> None:
    # Arrange
    network = _build_capped_network()

    # Act
    update_constraint(network, name="GAS-CAP", bound=Scale(0.5))

    # Assert
    assert network.constraints[0].expression == 'sum(Generator[carrier="gas"].p) <= 900'


@pytest.mark.parametrize(
    "expression",
    [
        "sum(Generator.p) <= sum(Load.p_set)",
        "sum(Generator.p) <= 1800 + 0",
        "-sum(Generator.p) >= -2 * 900",
    ],
    ids=["no-number", "a-sum-of-numbers", "a-product-of-numbers"],
)
def test_update_constraint_refuses_a_constraint_with_no_side_that_is_one_number(
    expression: str,
) -> None:
    # Arrange
    network = _build_capped_network(expression)

    # Act and assert
    with pytest.raises(BoundNotFoundError, match="'gas-cap'.* has 0$"):
        update_constraint(network, name="gas-cap", bound=Scale(0.5))
    assert network.constraints[0].expression == expression


def test_update_constraint_refuses_a_constraint_whose_two_sides_are_numbers() -> None:
    # Arrange
    network = _build_capped_network("1800 <= 2400")

    # Act and assert
    with pytest.raises(BoundNotFoundError, match="'gas-cap'.* has 2$"):
        update_constraint(network, name="gas-cap", bound=Scale(0.5))
    assert network.constraints[0].expression == "1800 <= 2400"


def test_update_constraint_refuses_a_constraint_that_does_not_parse_and_names_it() -> None:
    # Arrange
    network = _build_capped_network("sum(Generator.p <= 1800")

    # Act and assert
    with pytest.raises(InvalidConstraintsError, match="'gas-cap'"):
        update_constraint(network, name="gas-cap", bound=Scale(0.5))


@pytest.mark.parametrize(
    "changed",
    [Set("900"), Set(None), Set(True), Set(10**400), Add(math.nan), Scale(math.inf)],
    ids=[
        "set-a-str",
        "set-none",
        "set-a-bool",
        "set-an-int-too-large-for-a-float",
        "add-nan",
        "scale-infinity",
    ],
)
def test_update_constraint_refuses_an_operand_that_is_no_finite_number(
    changed: Set | Add | Scale,
) -> None:
    # Arrange
    network = _build_capped_network()

    # Act and assert
    with pytest.raises(InvalidOperandError, match="holds no finite number"):
        update_constraint(network, name="gas-cap", bound=changed)
    assert network.constraints[0].expression == _GAS_CAP_EXPRESSION


def test_update_constraint_refuses_a_change_whose_bound_is_no_finite_number() -> None:
    # Arrange
    network = _build_capped_network()

    # Act and assert
    with pytest.raises(InvalidOperandError, match="'gas-cap'"):
        update_constraint(network, name="gas-cap", bound=Scale(1e308))
    assert network.constraints[0].expression == _GAS_CAP_EXPRESSION


def test_remove_constraint_removes_the_named_constraint_and_keeps_the_others() -> None:
    # Arrange
    network = _build_capped_network()

    # Act
    changed = remove_constraint(network, name="wind-floor")

    # Assert
    assert changed.constraints == (
        CustomConstraint(
            name="gas-cap", expression=_GAS_CAP_EXPRESSION, description="the gas limit"
        ),
    )


def test_remove_constraint_finds_the_name_in_any_case() -> None:
    # Arrange
    network = _build_capped_network()

    # Act
    remove_constraint(network, name="Gas-Cap")

    # Assert
    assert network.constraints == (_WIND_FLOOR,)


@pytest.mark.parametrize(
    "change",
    [
        lambda network: update_constraint(network, name="coal-cap", bound=Scale(0.5)),
        lambda network: remove_constraint(network, name="coal-cap"),
    ],
    ids=["update", "remove"],
)
def test_a_step_refuses_a_name_that_the_network_does_not_hold(change: object) -> None:
    # Arrange
    network = _build_capped_network()
    assert callable(change)

    # Act and assert
    with pytest.raises(ConstraintNotFoundError, match="'coal-cap'"):
        change(network)
    assert [held.name for held in network.constraints] == ["gas-cap", "wind-floor"]
