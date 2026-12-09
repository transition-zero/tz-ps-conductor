from __future__ import annotations

import importlib
import importlib.metadata

import pytest
from pytest_bdd import given, parsers, then, when

from tests.steps.api_client import get
from tests.steps.api_lifecycle import LifecycleContext, _body, _client

_DISTRIBUTION = "tz-ps-conductor"


def _stand_in_for_the_installed_distribution(
    monkeypatch: pytest.MonkeyPatch, version: str | None
) -> None:
    real = importlib.metadata.version

    def fake(name: str) -> str:
        if name != _DISTRIBUTION:
            return real(name)
        if version is None:
            raise importlib.metadata.PackageNotFoundError(name)
        return version

    monkeypatch.setattr(importlib.metadata, "version", fake)


@given(parsers.parse('the tz-ps-conductor distribution is installed at version "{version}"'))
def _(monkeypatch: pytest.MonkeyPatch, version: str) -> None:
    _stand_in_for_the_installed_distribution(monkeypatch, version)


@given("no tz-ps-conductor distribution is installed")
def _(monkeypatch: pytest.MonkeyPatch) -> None:
    _stand_in_for_the_installed_distribution(monkeypatch, None)


@when("the version is read")
def _(lifecycle_context: LifecycleContext) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), "/api/version")


@when("the API description is read")
def _(lifecycle_context: LifecycleContext) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), "/api/openapi.json")


@then(parsers.parse('the version is "{version}" on the "{channel}" channel'))
def _(lifecycle_context: LifecycleContext, version: str, channel: str) -> None:
    body = _body(lifecycle_context)
    assert (body["version"], body["channel"]) == (version, channel)


@then(parsers.parse('the description\'s version is "{version}"'))
def _(lifecycle_context: LifecycleContext, version: str) -> None:
    assert _body(lifecycle_context)["info"]["version"] == version
