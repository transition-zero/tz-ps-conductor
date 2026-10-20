from __future__ import annotations

import shutil

import pytest
from pytest_bdd import given, parsers, then, when

from tests.steps.api_client import build_client, build_client_on
from tests.steps.api_lifecycle import LifecycleContext, _body, _start
from tests.steps.framework_description import FrameworkReadContext, _first_etag, _send
from tz_ps_composer.dependencies import ENV_VAR, clear_dependencies

CAPABILITIES_URL = "/api/capabilities"


@given("a running API whose config names no warehouse kind, on a machine without git")
def _(lifecycle_context: LifecycleContext, monkeypatch: pytest.MonkeyPatch) -> None:
    which = shutil.which
    monkeypatch.setattr(shutil, "which", lambda name: None if name == "git" else which(name))
    monkeypatch.delenv(ENV_VAR, raising=False)
    clear_dependencies()
    _start(lifecycle_context, build_client(lifecycle_context.stack))


@given("a running API whose config names no warehouse kind, on a machine with git")
def _(lifecycle_context: LifecycleContext, monkeypatch: pytest.MonkeyPatch) -> None:
    which = shutil.which
    monkeypatch.setattr(
        shutil, "which", lambda name: "/usr/bin/git" if name == "git" else which(name)
    )
    monkeypatch.delenv(ENV_VAR, raising=False)
    clear_dependencies()
    _start(lifecycle_context, build_client(lifecycle_context.stack))


@when("the capabilities are read")
def _(lifecycle_context: LifecycleContext, framework_read_context: FrameworkReadContext) -> None:
    framework_read_context.first = _send(lifecycle_context, CAPABILITIES_URL)


@when("the capabilities are read again with the ETag they were served")
def _(lifecycle_context: LifecycleContext, framework_read_context: FrameworkReadContext) -> None:
    _send(lifecycle_context, CAPABILITIES_URL, _first_etag(framework_read_context))


@when(parsers.parse("the server restarts against an empty {backend} warehouse"))
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, str]],
    backend: str,
) -> None:
    client = build_client_on(lifecycle_context.stack, monkeypatch, storage_by_backend[backend])
    _start(lifecycle_context, client)


@then(parsers.parse('network history is available, because "{reason}"'))
def _(lifecycle_context: LifecycleContext, reason: str) -> None:
    history = _body(lifecycle_context)["network_history"]
    assert (history["is_available"], history["reason"]) == (True, reason), history


@then(parsers.parse('network history is not available, because "{reason}"'))
def _(lifecycle_context: LifecycleContext, reason: str) -> None:
    history = _body(lifecycle_context)["network_history"]
    assert (history["is_available"], history["reason"]) == (False, reason), history


@then(parsers.parse('the network history detail is "{detail}"'))
def _(lifecycle_context: LifecycleContext, detail: str) -> None:
    assert _body(lifecycle_context)["network_history"]["detail"] == detail
