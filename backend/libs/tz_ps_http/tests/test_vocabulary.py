from __future__ import annotations

from typing import Any

import pytest
from tz_ps_http.vocabulary import Vocabulary, every_segment
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    Framework,
    NetworkModel,
    UnknownComponentTypeError,
    UnknownFrameworkError,
)

FRAMEWORK_NAME = "stub-fw"


def _component_type(name: str, list_name: str) -> ComponentType:
    return ComponentType(name=name, list_name=list_name, framework_name=FRAMEWORK_NAME)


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

    def make_component(self, data: dict[str, Any]) -> ComponentModel:
        raise NotImplementedError("`make_component` not implemented")

    def import_network(self, network: Any) -> NetworkModel:
        raise NotImplementedError("`import_network` not implemented")


@pytest.fixture
def registered(monkeypatch: pytest.MonkeyPatch) -> _StubFramework:
    framework = _StubFramework(FRAMEWORK_NAME, (_component_type("Bus", "buses"),))
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {FRAMEWORK_NAME: framework})
    return framework


def test_the_plural_segment_resolves_to_the_class_name(registered: _StubFramework) -> None:
    assert Vocabulary.of(FRAMEWORK_NAME).component_type_for("buses").name == "Bus"


def test_the_class_name_resolves_to_the_plural_segment(registered: _StubFramework) -> None:
    assert Vocabulary.of(FRAMEWORK_NAME).segment_for("Bus") == "buses"


def test_a_segment_nothing_declares_is_refused(registered: _StubFramework) -> None:
    with pytest.raises(UnknownComponentTypeError, match="widgets"):
        Vocabulary.of(FRAMEWORK_NAME).component_type_for("widgets")


def test_a_class_name_nothing_declares_is_refused(registered: _StubFramework) -> None:
    with pytest.raises(UnknownComponentTypeError, match="Widget"):
        Vocabulary.of(FRAMEWORK_NAME).segment_for("Widget")


def test_an_unregistered_framework_is_refused_by_name(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    with pytest.raises(UnknownFrameworkError, match="nobody-registered"):
        Vocabulary.of("nobody-registered")


def test_of_registered_answers_none_for_an_unregistered_framework(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    assert Vocabulary.of_registered("nobody-registered") is None


def test_of_registered_answers_the_vocabulary_for_a_registered_one(
    registered: _StubFramework,
) -> None:
    assert Vocabulary.of_registered(FRAMEWORK_NAME) == Vocabulary.of(FRAMEWORK_NAME)


def test_every_segment_spans_the_registered_frameworks(monkeypatch: pytest.MonkeyPatch) -> None:
    one = _StubFramework("one", (_component_type("Bus", "buses"),))
    two = _StubFramework("two", (_component_type("Load", "loads"),))
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {"one": one, "two": two})
    assert every_segment() == ["buses", "loads"]


def test_a_segment_two_frameworks_share_is_reported_once(monkeypatch: pytest.MonkeyPatch) -> None:
    one = _StubFramework("one", (_component_type("Bus", "buses"),))
    two = _StubFramework("two", (_component_type("Node", "buses"),))
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {"one": one, "two": two})
    assert every_segment() == ["buses"]


def test_one_url_token_naming_two_types_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    # `every_segment` collapses a shared segment because the two strings are equal and
    # nothing is lost. A shared segment naming *different* types cannot collapse: one
    # name would be dropped, and which one depended on registration order.
    one = _StubFramework("one", (_component_type("Bus", "buses"),))
    two = _StubFramework("two", (_component_type("Node", "buses"),))
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {"one": one, "two": two})

    from tz_ps_http.errors import AmbiguousComponentTypeError
    from tz_ps_http.vocabulary import every_spelling

    with pytest.raises(AmbiguousComponentTypeError) as raised:
        every_spelling()

    assert "buses" in str(raised.value)
    assert "Bus" in str(raised.value) and "Node" in str(raised.value)


def test_the_same_type_declared_twice_is_not_ambiguous(monkeypatch: pytest.MonkeyPatch) -> None:
    # Two frameworks agreeing on both spellings is a duplicate, not a conflict.
    one = _StubFramework("one", (_component_type("Bus", "buses"),))
    two = _StubFramework("two", (_component_type("Bus", "buses"),))
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {"one": one, "two": two})

    from tz_ps_http.vocabulary import every_spelling

    assert every_spelling() == [("buses", "Bus")]
