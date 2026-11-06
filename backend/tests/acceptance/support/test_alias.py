import itertools

from tests.acceptance.support.alias import Aliases, optional, optional_list


def test_an_alias_is_the_same_on_a_second_call_in_one_scenario() -> None:
    # Arrange
    scenario = Aliases(run_id="r1", worker="gw0")

    # Act
    first = scenario.alias("acme")
    second = scenario.alias("acme")

    # Assert
    assert first == second
    assert first.startswith("acme-")


def test_two_scenarios_on_two_workers_get_different_aliases() -> None:
    # Arrange
    on_gw0 = Aliases(run_id="r1", worker="gw0", counter=itertools.count(1))
    on_gw1 = Aliases(run_id="r1", worker="gw1", counter=itertools.count(1))

    # Act
    first = on_gw0.alias("acme")
    second = on_gw1.alias("acme")

    # Assert
    assert first != second
    assert first == on_gw0.alias("acme")
    assert second == on_gw1.alias("acme")


def test_two_scenarios_on_one_worker_get_different_aliases() -> None:
    # Arrange
    first_scenario = Aliases(run_id="r1", worker="gw0")
    second_scenario = Aliases(run_id="r1", worker="gw0")

    # Act
    first = first_scenario.alias("acme")
    second = second_scenario.alias("acme")

    # Assert
    assert first != second


def test_one_scenario_in_two_runs_gets_different_aliases() -> None:
    # Arrange
    first_run = Aliases(run_id="r1", worker="gw0", counter=itertools.count(1))
    second_run = Aliases(run_id="r2", worker="gw0", counter=itertools.count(1))

    # Act
    first = first_run.alias("acme")
    second = second_run.alias("acme")

    # Assert
    assert first != second


def test_two_names_in_one_scenario_get_different_aliases() -> None:
    # Arrange
    scenario = Aliases(run_id="r1", worker="gw0")

    # Act
    project = scenario.alias("acme")
    other = scenario.alias("globex")

    # Assert
    assert project.startswith("acme-")
    assert other.startswith("globex-")


def test_optional_answers_the_value_given() -> None:
    assert optional(0, default=3) == 0


def test_optional_answers_the_default_for_none() -> None:
    assert optional(None, default=3) == 3


def test_optional_list_answers_the_values_given_as_a_list() -> None:
    assert optional_list((1, 2)) == [1, 2]


def test_optional_list_answers_the_default_for_none() -> None:
    assert optional_list(None, default=(3,)) == [3]
    assert optional_list(None) == []
