from __future__ import annotations

from tz_ps_models import (
    ComponentType,
    ComponentTypeDisplay,
    ComponentTypeSection,
    TypeGlyph,
    TypeSection,
    TypeVisibility,
)
from tz_ps_testing.type_sections import list_section_problems

_NODES = ComponentTypeSection(slug=TypeSection.NODES, rank=10)
_BRANCHES = ComponentTypeSection(slug=TypeSection.BRANCHES, rank=20)


def _component_type(
    url_token: str, section: ComponentTypeSection, parent: str | None = None
) -> ComponentType:
    return ComponentType(
        name=url_token,
        framework_name="stub",
        url_token=url_token,
        display=ComponentTypeDisplay(
            glyph=TypeGlyph.GENERIC,
            rank=0,
            visibility=TypeVisibility.ALWAYS,
            section=section,
            parent=parent,
        ),
    )


def test_types_whose_sections_agree_and_whose_parents_sit_beside_them_have_no_problem() -> None:
    # Arrange
    component_types = [
        _component_type("buses", _NODES),
        _component_type("lines", _BRANCHES),
        _component_type("line_types", _BRANCHES, parent="lines"),
    ]

    # Act
    problems = list_section_problems(component_types)

    # Assert
    assert problems == []


def test_a_section_slug_carrying_two_ranks_is_a_problem() -> None:
    # Arrange
    component_types = [
        _component_type("lines", _BRANCHES),
        _component_type("links", ComponentTypeSection(slug=TypeSection.BRANCHES, rank=30)),
    ]

    # Act
    problems = list_section_problems(component_types)

    # Assert
    assert problems == ["section 'branches' carries ranks [20, 30]"]


def test_a_parent_no_type_declares_is_a_problem() -> None:
    # Arrange
    component_types = [_component_type("line_types", _BRANCHES, parent="lines")]

    # Act
    problems = list_section_problems(component_types)

    # Assert
    assert problems == ["'line_types' is listed under 'lines', which no type declares"]


def test_a_parent_in_another_section_is_a_problem() -> None:
    # Arrange
    component_types = [
        _component_type("buses", _NODES),
        _component_type("line_types", _BRANCHES, parent="buses"),
    ]

    # Act
    problems = list_section_problems(component_types)

    # Assert
    assert problems == ["'line_types' is in 'branches' but its parent 'buses' is in 'nodes'"]
