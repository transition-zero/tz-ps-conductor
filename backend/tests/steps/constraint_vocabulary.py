from __future__ import annotations

from dataclasses import dataclass

import pytest
from httpx2 import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_models import Framework

from tests.steps.api_client import get
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_constraints import _PlainFramework


@dataclass
class ConstraintVocabularyContext:
    first: Response | None = None


@pytest.fixture
def constraint_vocabulary_context() -> ConstraintVocabularyContext:
    return ConstraintVocabularyContext()


def _vocabulary_url(framework: str) -> str:
    return f"/api/frameworks/{framework}/constraint-vocabulary"


def _split(listed: str) -> list[str]:
    return [item.strip() for item in listed.split(",") if item.strip()]


@given(parsers.parse('a stub framework "{framework}" that takes no constraints is installed'))
def _(monkeypatch: pytest.MonkeyPatch, framework: str) -> None:
    stub = _PlainFramework(framework)
    installed = {item.normalised_name: item for item in Framework.list_frameworks()}
    monkeypatch.setattr(
        "tz_ps_models.framework._frameworks", {**installed, stub.normalised_name: stub}
    )


@when(parsers.parse('the constraint vocabulary of framework "{framework}" is read'))
def _(
    lifecycle_context: LifecycleContext,
    constraint_vocabulary_context: ConstraintVocabularyContext,
    framework: str,
) -> None:
    response = get(_client(lifecycle_context), _vocabulary_url(framework))
    lifecycle_context.response = response
    constraint_vocabulary_context.first = response


@when(
    parsers.parse(
        'the constraint vocabulary of framework "{framework}" is read again with the ETag '
        "it was served"
    )
)
def _(
    lifecycle_context: LifecycleContext,
    constraint_vocabulary_context: ConstraintVocabularyContext,
    framework: str,
) -> None:
    assert constraint_vocabulary_context.first is not None, "nothing was read first"
    etag = constraint_vocabulary_context.first.headers["ETag"]
    lifecycle_context.response = _client(lifecycle_context).get(
        _vocabulary_url(framework), headers={"If-None-Match": etag}
    )


@then("the framework takes custom constraints")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["supports_constraints"] is True, _body(lifecycle_context)


@then("the framework takes no custom constraints")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["supports_constraints"] is False, _body(lifecycle_context)


@then("the vocabulary lists these quantities in this order")
def _(lifecycle_context: LifecycleContext, datatable: list[list[str]]) -> None:
    header, *rows = datatable
    assert header == ["name", "kind", "filter_keys"], header
    expected = [
        {"name": name, "kind": kind, "filter_keys": _split(keys)} for name, kind, keys in rows
    ]
    assert _body(lifecycle_context)["quantities"] == expected, _body(lifecycle_context)


@then("the vocabulary includes these quantities")
def _(lifecycle_context: LifecycleContext, datatable: list[list[str]]) -> None:
    header, *rows = datatable
    assert header == ["name", "kind", "filter_keys"], header
    listed = {quantity["name"]: quantity for quantity in _body(lifecycle_context)["quantities"]}
    for name, kind, keys in rows:
        expected = {"name": name, "kind": kind, "filter_keys": _split(keys)}
        assert listed.get(name) == expected, (expected, listed.get(name))


@then(parsers.parse('the vocabulary lists none of "{names}"'))
def _(lifecycle_context: LifecycleContext, names: str) -> None:
    listed = {quantity["name"] for quantity in _body(lifecycle_context)["quantities"]}
    assert listed.isdisjoint(_split(names)), listed & set(_split(names))


@then(
    "the vocabulary lists each type's variables before its inputs, in the order the types "
    "are declared"
)
def _(lifecycle_context: LifecycleContext) -> None:
    quantities = _body(lifecycle_context)["quantities"]
    declared = [component_type.name for component_type in Framework.get("pypsa").component_types]
    order = [
        (declared.index(quantity["name"].split(".")[0]), quantity["kind"] != "variable")
        for quantity in quantities
    ]
    assert order == sorted(order), quantities


@then(parsers.parse('the vocabulary\'s filter keys are "{keys}"'))
def _(lifecycle_context: LifecycleContext, keys: str) -> None:
    assert _body(lifecycle_context)["filter_keys"] == _split(keys), _body(lifecycle_context)


@then(parsers.parse('the vocabulary\'s measure keys are "{keys}"'))
def _(lifecycle_context: LifecycleContext, keys: str) -> None:
    assert _body(lifecycle_context)["measure_keys"] == _split(keys), _body(lifecycle_context)


@then("the vocabulary lists no quantities and no keys")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context) == {"quantities": [], "filter_keys": [], "measure_keys": []}
