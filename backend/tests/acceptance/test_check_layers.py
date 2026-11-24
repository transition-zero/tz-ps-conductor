from pathlib import Path

import pytest

from tests.acceptance.check_layers import ACCEPTANCE, list_violations

_CLEAN_SCENARIO = """Feature: Renames
  Scenario: A renamed bus keeps its generator
    Given a project with the dispatch network
    When the modeller renames bus "zone_1" to "north"
    Then generator "gas" is connected to bus "north"
"""


def _write(root: Path, relative: str, text: str) -> Path:
    path = root / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def test_the_suite_as_committed_breaks_no_layer() -> None:
    assert list_violations(ACCEPTANCE) == []


def test_a_clean_scenario_and_dsl_break_no_layer(tmp_path: Path) -> None:
    # Arrange
    _write(tmp_path, "features/renames.feature", _CLEAN_SCENARIO)
    _write(tmp_path, "dsl/component.py", "def rename(driver):\n    driver.rename('zone_1')\n")

    # Act
    violations = list_violations(tmp_path)

    # Assert
    assert violations == []


@pytest.mark.parametrize(
    ("step", "named"),
    [
        ("Then the API answers 200", "a status code"),
        ("Then the response has status 404", "a status code"),
        ('When "buses/zone_1" is patched with {"name": "north"}', "a JSON body"),
        ("When the client reads /api/projects", "a URL path"),
    ],
)
def test_a_scenario_that_names_http_detail_is_refused_at_its_line(
    tmp_path: Path, step: str, named: str
) -> None:
    # Arrange
    path = _write(tmp_path, "features/renames.feature", f"{_CLEAN_SCENARIO}    {step}\n")

    # Act
    violations = list_violations(tmp_path)

    # Assert
    assert len(violations) == 1
    assert violations[0].startswith(f"{path}:6: a scenario names {named}")


def test_a_number_that_is_not_a_status_code_is_allowed(tmp_path: Path) -> None:
    # Arrange
    _write(
        tmp_path,
        "features/expansion.feature",
        f"{_CLEAN_SCENARIO}    And the solver builds 200 MW of wind\n",
    )

    # Act
    violations = list_violations(tmp_path)

    # Assert
    assert violations == []


@pytest.mark.parametrize(
    ("body", "found"),
    [
        ("def confirm(found):\n    assert found == 3\n", "the DSL asserts"),
        ("def confirm(response):\n    expect(response, 200)\n", "the DSL calls expect()"),
        ("def confirm(found):\n    found.should_equal(3)\n", "the DSL calls should_equal()"),
    ],
)
def test_a_dsl_that_makes_a_check_is_refused_at_its_line(
    tmp_path: Path, body: str, found: str
) -> None:
    # Arrange
    path = _write(tmp_path, "dsl/component.py", body)

    # Act
    violations = list_violations(tmp_path)

    # Assert
    assert violations == [f"{path}:2: {found}; a driver makes checks"]


def test_a_dsl_module_s_own_tests_may_assert(tmp_path: Path) -> None:
    # Arrange
    _write(tmp_path, "dsl/test_component.py", "def test_rename():\n    assert True\n")

    # Act
    violations = list_violations(tmp_path)

    # Assert
    assert violations == []
