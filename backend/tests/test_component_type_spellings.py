from __future__ import annotations

from typing import Any

import pytest
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    Framework,
    NetworkModel,
    UnknownComponentTypeError,
    UnknownFrameworkError,
)

from tz_ps_composer.component_type_spellings import ComponentTypeSpellings

FRAMEWORK_NAME = "stub-fw"


def _component_type(name: str, list_name: str) -> ComponentType:
    return ComponentType(name=name, url_token=list_name, framework_name=FRAMEWORK_NAME)


class _StubFramework(Framework):
    def __init__(self, name: str, declared: tuple[ComponentType, ...]) -> None:
        self._name = name
        self._declared = declared

    @property
    def name(self) -> str:
        return self._name

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return self._declared

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        raise NotImplementedError("`build_component` not implemented")

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError("`import_network` not implemented")


@pytest.fixture
def registered(monkeypatch: pytest.MonkeyPatch) -> _StubFramework:
    framework = _StubFramework(FRAMEWORK_NAME, (_component_type("Bus", "buses"),))
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {FRAMEWORK_NAME: framework})
    return framework


def test_the_plural_segment_resolves_to_the_class_name(registered: _StubFramework) -> None:
    assert (
        ComponentTypeSpellings.build_for_framework(FRAMEWORK_NAME)
        .get_component_type_by_url_token("buses")
        .name
        == "Bus"
    )


def test_the_class_name_resolves_to_the_declared_type(registered: _StubFramework) -> None:
    assert (
        ComponentTypeSpellings.build_for_framework(FRAMEWORK_NAME)
        .get_declared_type("Bus")
        .url_token
        == "buses"
    )


def test_a_blank_type_name_is_refused_as_an_unknown_type(registered: _StubFramework) -> None:
    # Nothing constrains `component_type` to be non-empty on ComponentModel, and the
    # name tidier raises a plain ValueError that no transport maps - which would answer
    # a 500 where every other unknown type answers 422.
    with pytest.raises(UnknownComponentTypeError):
        ComponentTypeSpellings.build_for_framework(FRAMEWORK_NAME).get_declared_type("   ")


def test_a_segment_nothing_declares_is_refused(registered: _StubFramework) -> None:
    with pytest.raises(UnknownComponentTypeError, match="widgets"):
        ComponentTypeSpellings.build_for_framework(FRAMEWORK_NAME).get_component_type_by_url_token(
            "widgets"
        )


def test_a_class_name_nothing_declares_is_refused(registered: _StubFramework) -> None:
    with pytest.raises(UnknownComponentTypeError, match="Widget"):
        ComponentTypeSpellings.build_for_framework(FRAMEWORK_NAME).get_declared_type("Widget")


def test_a_stored_name_differing_only_by_case_resolves_to_the_declared_type(
    registered: _StubFramework,
) -> None:
    # The data model compares component type names lowercased, so a network can hold a
    # component stored as `bus` against a framework declaring `Bus`. Reading it back has
    # to find the declared type, not refuse it.
    vocabulary = ComponentTypeSpellings.build_for_framework(FRAMEWORK_NAME)
    assert vocabulary.get_declared_type("bus").name == "Bus"
    assert vocabulary.get_declared_type("bus").url_token == "buses"


def test_an_unregistered_framework_is_refused_by_name(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    with pytest.raises(UnknownFrameworkError, match="nobody-registered"):
        ComponentTypeSpellings.build_for_framework("nobody-registered")


def test_of_registered_answers_none_for_an_unregistered_framework(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    assert ComponentTypeSpellings.find_for_framework("nobody-registered") is None


def test_of_registered_answers_the_vocabulary_for_a_registered_one(
    registered: _StubFramework,
) -> None:
    assert ComponentTypeSpellings.find_for_framework(
        FRAMEWORK_NAME
    ) == ComponentTypeSpellings.build_for_framework(FRAMEWORK_NAME)


def test_a_body_carries_the_declared_spelling_not_the_stored_one(
    registered: _StubFramework,
) -> None:
    # A stored casing the framework did not declare (`bus` against `Bus`) still goes out
    # as `Bus`, because the write path compares the discriminator exactly - a body read
    # back has to be one the same API would accept back. Asserting it differs from
    # `serialize_write_body` is what stops the translation being quietly dropped as redundant.
    from tz_ps_http.routes import _build_component_body

    component = ComponentModel(name="b1", component_type="bus")
    body = _build_component_body(
        component, ComponentTypeSpellings.build_for_framework(FRAMEWORK_NAME)
    )

    assert body["component_type"] == "Bus"
    assert component.serialize_write_body()["component_type"] == "bus"


def test_counts_add_casings_together_and_leave_out_blank_and_undeclared_types(
    registered: _StubFramework,
) -> None:
    # Arrange
    spellings = ComponentTypeSpellings.build_for_framework(FRAMEWORK_NAME)

    # Act
    counts = spellings.count_by_url_token({"Bus": 2, "bus": 1, "  ": 4, "Widget": 5})

    # Assert
    assert counts == {"buses": 3}
