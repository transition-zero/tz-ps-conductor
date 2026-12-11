from __future__ import annotations

import logging
from collections.abc import Callable

import pytest
from tz_ps_workflow import Recovery, StepDescription, list_steps

# Defined out of the order of their names, so a listing that keeps this order is not sorted.
_COST_STEPS = """\
from tz_ps_workflow import Recovery, step


@step(name="costs.subtract_one", version=1)
def subtract_one(value: float) -> float:
    return value - 1.0


@step(
    name="costs.add_one",
    version=2,
    recovery=Recovery.RECOMPUTE,
    label="Add one",
    group="Costs",
    description="Adds one to the cost.",
)
def add_one(value: float) -> float:
    return value + 1.0
"""

_OTHER_COST_STEPS = """\
from tz_ps_workflow import step


@step(name="costs.add_one", version=1)
def add_one_again(value: float) -> float:
    return value + 1.0
"""

_RE_EXPORTING_STEPS = """\
from my_cost_steps.steps import add_one
"""

_BROKEN_STEPS = """\
raise RuntimeError("the cost table is missing")
"""


def _install_cost_steps(install_step_package: Callable[..., None]) -> None:
    install_step_package(
        "my-cost-steps", {"my_cost_steps.steps": _COST_STEPS}, {"costs": "my_cost_steps.steps"}
    )


def _list_step_names() -> list[str]:
    return [description.name for description in list_steps()]


def test_a_step_of_an_installed_package_is_listed(
    install_step_package: Callable[..., None],
) -> None:
    _install_cost_steps(install_step_package)

    listed = {description.name: description for description in list_steps()}

    assert listed["costs.add_one"] == StepDescription(
        name="costs.add_one",
        version=2,
        recovery=Recovery.RECOMPUTE,
        label="Add one",
        group="Costs",
        description="Adds one to the cost.",
        package="my-cost-steps",
        module="my_cost_steps.steps",
        function_name="add_one",
        function=listed["costs.add_one"].function,
    )


def test_a_step_with_no_label_or_description_is_listed_with_none_for_each(
    install_step_package: Callable[..., None],
) -> None:
    _install_cost_steps(install_step_package)

    listed = {description.name: description for description in list_steps()}

    subtract_one = listed["costs.subtract_one"]
    assert (subtract_one.label, subtract_one.description) == (None, None)


def test_the_steps_are_listed_by_name(install_step_package: Callable[..., None]) -> None:
    _install_cost_steps(install_step_package)

    names = _list_step_names()

    assert names == sorted(names)


def test_a_step_that_a_module_only_imports_is_not_listed_again(
    install_step_package: Callable[..., None],
) -> None:
    _install_cost_steps(install_step_package)
    install_step_package(
        "re-exporting-steps",
        {"re_exporting_steps.steps": _RE_EXPORTING_STEPS},
        {"again": "re_exporting_steps.steps"},
    )

    descriptions = [step for step in list_steps() if step.name == "costs.add_one"]

    assert [description.module for description in descriptions] == ["my_cost_steps.steps"]


def test_a_module_that_fails_to_import_is_logged_and_the_other_steps_are_listed(
    install_step_package: Callable[..., None], caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    install_step_package(
        "broken-steps", {"broken_steps.steps": _BROKEN_STEPS}, {"broken": "broken_steps.steps"}
    )
    _install_cost_steps(install_step_package)

    # Act
    with caplog.at_level(logging.ERROR, logger="tz_ps_workflow"):
        names = _list_step_names()

    # Assert
    assert "costs.add_one" in names
    assert "broken_steps.steps" in caplog.text
    assert "the cost table is missing" in caplog.text


@pytest.mark.parametrize(
    ("name", "version"),
    [("17", "1"), ('"odd.text_version"', '"v1"')],
    ids=["number_name", "text_version"],
)
def test_a_step_whose_name_or_version_has_the_wrong_type_is_logged_and_the_others_are_listed(
    install_step_package: Callable[..., None],
    caplog: pytest.LogCaptureFixture,
    name: str,
    version: str,
) -> None:
    # Arrange
    source = f"""\
from tz_ps_workflow import step


@step(name={name}, version={version})
def odd(value: float) -> float:
    return value
"""
    install_step_package("odd-steps", {"odd_steps": source}, {"odd": "odd_steps"})
    _install_cost_steps(install_step_package)

    # Act
    with caplog.at_level(logging.WARNING, logger="tz_ps_workflow"):
        steps = list_steps()

    # Assert
    assert [step.name for step in steps if step.module == "odd_steps"] == []
    assert "costs.add_one" in [step.name for step in steps]
    assert "'odd' of 'odd-steps'" in caplog.text


def test_a_step_name_that_two_packages_announce_is_listed_by_neither(
    install_step_package: Callable[..., None],
) -> None:
    _install_cost_steps(install_step_package)
    install_step_package(
        "other-cost-steps",
        {"other_cost_steps.steps": _OTHER_COST_STEPS},
        {"costs": "other_cost_steps.steps"},
    )

    assert "costs.add_one" not in _list_step_names()


_ALIASING_STEPS = """\
from tz_ps_workflow import step


@step(name="aliases.add_one", version=1)
def add_one(value: float) -> float:
    return value + 1.0


add_one_v0 = add_one
"""


def test_a_step_that_its_module_holds_under_two_names_is_listed_once(
    install_step_package: Callable[..., None],
) -> None:
    install_step_package(
        "aliasing-steps",
        {"aliasing_steps.steps": _ALIASING_STEPS},
        {"aliases": "aliasing_steps.steps"},
    )

    listed = [step for step in list_steps() if step.name == "aliases.add_one"]

    assert [step.function_name for step in listed] == ["add_one"]


def test_the_built_in_steps_are_listed_as_the_steps_of_a_package() -> None:
    listed = {description.name: description for description in list_steps()}

    names = (
        "load",
        "check",
        "change",
        "add_constraint",
        "update_constraint",
        "remove_constraint",
        "list_years",
        "slice_year",
        "add_built_assets",
        "calculate",
        "save",
    )
    built_in = [listed[f"workflow.{name}"] for name in names]
    assert [(step.label, step.group, step.recovery) for step in built_in] == [
        ("Load", "Storage", Recovery.RECORD),
        ("Check", "Model", Recovery.RECOMPUTE),
        ("Change", "Model", Recovery.RECOMPUTE),
        ("Add constraint", "Model", Recovery.RECOMPUTE),
        ("Change constraint", "Model", Recovery.RECOMPUTE),
        ("Remove constraint", "Model", Recovery.RECOMPUTE),
        ("List years", "Model", Recovery.RECOMPUTE),
        ("Slice year", "Model", Recovery.RECOMPUTE),
        ("Add built assets", "Model", Recovery.RECOMPUTE),
        ("Calculate", "Calculate", Recovery.RECORD),
        ("Save", "Storage", Recovery.RECORD),
    ]
    assert {step.package for step in built_in} == {"tz-ps-workflow"}


def test_each_built_in_step_has_a_description() -> None:
    built_in = [step for step in list_steps() if step.package == "tz-ps-workflow"]

    assert {step.name for step in built_in} == {
        "workflow.load",
        "workflow.check",
        "workflow.solve",
        "workflow.change",
        "workflow.add_constraint",
        "workflow.update_constraint",
        "workflow.remove_constraint",
        "workflow.list_years",
        "workflow.slice_year",
        "workflow.add_built_assets",
        "workflow.calculate",
        "workflow.save",
    }
    assert [step.name for step in built_in if not step.description] == []


def test_a_module_that_two_entry_points_announce_is_listed_once(
    install_step_package: Callable[..., None],
) -> None:
    install_step_package(
        "my-cost-steps",
        {"my_cost_steps.steps": _COST_STEPS},
        {"costs": "my_cost_steps.steps", "costs_alias": "my_cost_steps.steps"},
    )

    costs = [name for name in _list_step_names() if name.startswith("costs.")]
    assert costs == ["costs.add_one", "costs.subtract_one"]
