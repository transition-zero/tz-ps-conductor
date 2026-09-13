from __future__ import annotations

from typing import Any

import pytest
from tz_ps_http.vocabulary import Vocabulary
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

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        raise NotImplementedError("`build_component` not implemented")

    def import_network(self, network: Any) -> NetworkModel:
        raise NotImplementedError("`import_network` not implemented")


@pytest.fixture
def registered(monkeypatch: pytest.MonkeyPatch) -> _StubFramework:
    framework = _StubFramework(FRAMEWORK_NAME, (_component_type("Bus", "buses"),))
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {FRAMEWORK_NAME: framework})
    return framework


def test_the_plural_segment_resolves_to_the_class_name(registered: _StubFramework) -> None:
    assert Vocabulary.of(FRAMEWORK_NAME).component_type_for("buses").name == "Bus"


def test_the_class_name_resolves_to_the_declared_type(registered: _StubFramework) -> None:
    assert Vocabulary.of(FRAMEWORK_NAME).declared_type_for("Bus").list_name == "buses"


def test_a_blank_type_name_is_refused_as_an_unknown_type(registered: _StubFramework) -> None:
    # Nothing constrains `component_type` to be non-empty on ComponentModel, and the
    # name tidier raises a plain ValueError that no transport maps - which would answer
    # a 500 where every other unknown type answers 422.
    with pytest.raises(UnknownComponentTypeError):
        Vocabulary.of(FRAMEWORK_NAME).declared_type_for("   ")


def test_a_segment_nothing_declares_is_refused(registered: _StubFramework) -> None:
    with pytest.raises(UnknownComponentTypeError, match="widgets"):
        Vocabulary.of(FRAMEWORK_NAME).component_type_for("widgets")


def test_a_class_name_nothing_declares_is_refused(registered: _StubFramework) -> None:
    with pytest.raises(UnknownComponentTypeError, match="Widget"):
        Vocabulary.of(FRAMEWORK_NAME).declared_type_for("Widget")


def test_a_stored_name_differing_only_by_case_resolves_to_the_declared_type(
    registered: _StubFramework,
) -> None:
    # The data model compares component type names lowercased, so a network can hold a
    # component stored as `bus` against a framework declaring `Bus`. Reading it back has
    # to find the declared type, not refuse it.
    vocabulary = Vocabulary.of(FRAMEWORK_NAME)
    assert vocabulary.declared_type_for("bus").name == "Bus"
    assert vocabulary.declared_type_for("bus").list_name == "buses"


def test_a_type_name_two_url_tokens_address_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    # The mirror of one token naming two types. A client building a type name to url
    # token map would keep whichever framework registered last.
    one = _StubFramework("one", (_component_type("Bus", "buses"),))
    two = _StubFramework("two", (_component_type("Bus", "nodes"),))
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {"one": one, "two": two})

    from tz_ps_http.errors import AmbiguousComponentTypeError
    from tz_ps_http.vocabulary import every_spelling

    with pytest.raises(AmbiguousComponentTypeError) as raised:
        every_spelling()

    assert "Bus" in str(raised.value)
    assert "buses" in str(raised.value) and "nodes" in str(raised.value)


def test_one_framework_declaring_a_clash_is_reported_without_naming_a_second(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A single framework can declare the clash, so the message must not send the reader
    # looking for a framework that does not exist.
    solo = _StubFramework(
        "solo", (_component_type("Bus", "buses"), _component_type("Node", "buses"))
    )
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {"solo": solo})

    from tz_ps_http.errors import AmbiguousComponentTypeError
    from tz_ps_http.vocabulary import every_spelling

    with pytest.raises(AmbiguousComponentTypeError) as raised:
        every_spelling()

    message = str(raised.value)
    assert "Bus" in message and "Node" in message
    assert "framework" not in message and "solo" not in message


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


def test_every_spelling_spans_the_registered_frameworks(monkeypatch: pytest.MonkeyPatch) -> None:
    one = _StubFramework("one", (_component_type("Bus", "buses"),))
    two = _StubFramework("two", (_component_type("Load", "loads"),))
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {"one": one, "two": two})

    from tz_ps_http.vocabulary import every_spelling

    assert every_spelling() == [("buses", "Bus"), ("loads", "Load")]


def test_one_url_token_naming_two_types_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    # Two frameworks sharing a url token for different types cannot collapse: one name
    # would be dropped, and which one depended on registration order.
    one = _StubFramework("one", (_component_type("Bus", "buses"),))
    two = _StubFramework("two", (_component_type("Node", "buses"),))
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {"one": one, "two": two})

    from tz_ps_http.errors import AmbiguousComponentTypeError
    from tz_ps_http.vocabulary import every_spelling

    with pytest.raises(AmbiguousComponentTypeError) as raised:
        every_spelling()

    assert "buses" in str(raised.value)
    assert "Bus" in str(raised.value) and "Node" in str(raised.value)


def test_a_body_carries_the_declared_spelling_not_the_stored_one(
    registered: _StubFramework,
) -> None:
    # A stored casing the framework did not declare (`bus` against `Bus`) still goes out
    # as `Bus`, because the write path compares the discriminator exactly - a body read
    # back has to be one the same API would accept back. Asserting it differs from
    # `serialize_write_body` is what stops the translation being quietly dropped as redundant.
    from tz_ps_http.routes import _component_body

    component = ComponentModel(name="b1", component_type="bus")
    body = _component_body(component, Vocabulary.of(FRAMEWORK_NAME))

    assert body["component_type"] == "Bus"
    assert component.serialize_write_body()["component_type"] == "bus"


def test_the_revision_changes_when_a_type_name_changes() -> None:
    # Clients cache on this, so a catalogue that changed while the digest did not would
    # leave them holding a stale vocabulary indefinitely.
    from tz_ps_http.routes import _revision_of

    assert _revision_of([("buses", "Bus")]) != _revision_of([("buses", "Node")])


def test_the_revision_changes_when_a_type_is_added() -> None:
    from tz_ps_http.routes import _revision_of

    assert _revision_of([("buses", "Bus")]) != _revision_of([("buses", "Bus"), ("loads", "Load")])


def test_the_revision_is_stable_for_the_same_catalogue() -> None:
    from tz_ps_http.routes import _revision_of

    assert _revision_of([("buses", "Bus")]) == _revision_of([("buses", "Bus")])


def test_a_clash_differing_only_by_case_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    # The lookup matches type names lowercased, so a guard comparing them raw would let
    # `bus` and `Bus` past and leave a client's map decided by registration order.
    one = _StubFramework("one", (_component_type("Bus", "buses"),))
    two = _StubFramework("two", (_component_type("bus", "nodes"),))
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {"one": one, "two": two})

    from tz_ps_http.errors import AmbiguousComponentTypeError
    from tz_ps_http.vocabulary import every_spelling

    with pytest.raises(AmbiguousComponentTypeError):
        every_spelling()


def test_one_token_named_in_two_casings_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    # The wire spelling has to be exact: `create_component` compares the discriminator
    # to the declared name with ==. Two frameworks spelling one type `Bus` and `bus`
    # are not interchangeable, so publishing either would hand some clients a value the
    # write path rejects, chosen by whichever framework registered last.
    one = _StubFramework("one", (_component_type("Bus", "buses"),))
    two = _StubFramework("two", (_component_type("bus", "buses"),))
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {"one": one, "two": two})

    from tz_ps_http.errors import AmbiguousComponentTypeError
    from tz_ps_http.vocabulary import every_spelling

    with pytest.raises(AmbiguousComponentTypeError):
        every_spelling()


def test_one_type_addressed_by_two_token_casings_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    one = _StubFramework("one", (_component_type("Bus", "buses"),))
    two = _StubFramework("two", (_component_type("Bus", "Buses"),))
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {"one": one, "two": two})

    from tz_ps_http.errors import AmbiguousComponentTypeError
    from tz_ps_http.vocabulary import every_spelling

    with pytest.raises(AmbiguousComponentTypeError):
        every_spelling()


def test_the_same_type_declared_twice_is_not_ambiguous(monkeypatch: pytest.MonkeyPatch) -> None:
    # Two frameworks agreeing on both spellings is a duplicate, not a conflict.
    one = _StubFramework("one", (_component_type("Bus", "buses"),))
    two = _StubFramework("two", (_component_type("Bus", "buses"),))
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {"one": one, "two": two})

    from tz_ps_http.vocabulary import every_spelling

    assert every_spelling() == [("buses", "Bus")]
