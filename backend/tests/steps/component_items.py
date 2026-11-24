from __future__ import annotations

from pytest_bdd import parsers, then, when

from tests.steps.api_lifecycle import LifecycleContext, _body
from tests.steps.network_versions import VersionsContext


@when(parsers.parse('the version the body reports is remembered as "{label}"'))
def _(lifecycle_context: LifecycleContext, versions_context: VersionsContext, label: str) -> None:
    versions_context.by_label[label] = _body(lifecycle_context)["version_id"]


@then(parsers.parse('the refusal locates "{location}"'))
def _(lifecycle_context: LifecycleContext, location: str) -> None:
    errors = _body(lifecycle_context)["errors"]
    assert [error["location"] for error in errors] == [location], errors


@then(parsers.parse("the refusal locates {locations} in that order"))
def _(lifecycle_context: LifecycleContext, locations: str) -> None:
    expected = [location.strip().strip('"') for location in locations.split(",")]
    errors = _body(lifecycle_context)["errors"]
    assert [error["location"] for error in errors] == expected, errors
