from __future__ import annotations

import json
import shutil
from dataclasses import dataclass
from pathlib import Path

import pytest

# Imported here, at collection, for its effect: PostgresServer fixes its socket directory
# from HOME when first imported, and isolated_home's HOME makes that path too long for a
# socket, so a server first imported inside a scenario cannot start.
import tz_ps_testing.postgresql  # noqa: F401
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse import WarehouseKind

from tests.steps.api_client import build_client, build_client_on, build_config
from tests.steps.api_lifecycle import LifecycleContext, _body, _start
from tests.steps.framework_description import FrameworkReadContext, _first_etag, _send
from tests.support.stand_in_mac import MAC_STUB_GIT, pretend_to_be_a_mac
from tz_ps_composer import dependencies
from tz_ps_composer.dependencies import ENV_VAR, clear_dependencies

CAPABILITIES_URL = "/api/capabilities"


@dataclass
class RunHistoryContext:
    failure: Exception | None = None


@pytest.fixture
def run_history_context() -> RunHistoryContext:
    return RunHistoryContext()


@given("a running API whose config names no warehouse kind, on a machine without git")
def _(lifecycle_context: LifecycleContext, monkeypatch: pytest.MonkeyPatch) -> None:
    which = shutil.which
    monkeypatch.setattr(shutil, "which", lambda name: None if name == "git" else which(name))
    monkeypatch.delenv(ENV_VAR, raising=False)
    clear_dependencies()
    _start(lifecycle_context, build_client(lifecycle_context.stack))


@given(
    parsers.parse(
        "a running API whose config names no warehouse kind and holds the warehouse settings "
        "{settings}, on a machine without git"
    )
)
def _(lifecycle_context: LifecycleContext, monkeypatch: pytest.MonkeyPatch, settings: str) -> None:
    which = shutil.which
    monkeypatch.setattr(shutil, "which", lambda name: None if name == "git" else which(name))
    storage = {"warehouse_settings": json.loads(settings)}
    _start(lifecycle_context, build_client_on(lifecycle_context.stack, monkeypatch, storage))


@given("a running API whose config names no warehouse kind, on a machine with git")
def _(lifecycle_context: LifecycleContext, monkeypatch: pytest.MonkeyPatch) -> None:
    which = shutil.which
    monkeypatch.setattr(
        shutil, "which", lambda name: "/usr/local/bin/git" if name == "git" else which(name)
    )
    monkeypatch.delenv(ENV_VAR, raising=False)
    clear_dependencies()
    _start(lifecycle_context, build_client(lifecycle_context.stack))


@given(
    "a running API whose config names no warehouse kind, on a Mac whose only git is the stub "
    "without the Command Line Tools"
)
def _(lifecycle_context: LifecycleContext, monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    pretend_to_be_a_mac(monkeypatch, tmp_path, git=MAC_STUB_GIT, has_command_line_tools=False)
    monkeypatch.delenv(ENV_VAR, raising=False)
    clear_dependencies()
    _start(lifecycle_context, build_client(lifecycle_context.stack))


@given("a running API against an empty warehouse that keeps no run values")
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    request: pytest.FixtureRequest,
) -> None:
    storage = {
        "warehouse_kind": WarehouseKind.POSTGRESQL.value,
        "warehouse_settings": {"url": request.getfixturevalue("postgresql_url")},
    }
    _start(lifecycle_context, build_client_on(lifecycle_context.stack, monkeypatch, storage))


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
    storage_by_backend: dict[str, dict[str, object]],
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


@then(parsers.parse('run measures are available, because "{reason}"'))
def _(lifecycle_context: LifecycleContext, reason: str) -> None:
    measures = _body(lifecycle_context)["run_measures"]
    assert (measures["is_available"], measures["reason"]) == (True, reason), measures


@then(parsers.parse('run measures are not available, because "{reason}"'))
def _(lifecycle_context: LifecycleContext, reason: str) -> None:
    measures = _body(lifecycle_context)["run_measures"]
    assert (measures["is_available"], measures["reason"]) == (False, reason), measures


@then(parsers.parse('the run measures detail is "{detail}"'))
def _(lifecycle_context: LifecycleContext, detail: str) -> None:
    assert _body(lifecycle_context)["run_measures"]["detail"] == detail


@given("a running API against an empty versioned warehouse, with no workflow engine")
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, str]],
) -> None:
    """No package announces the engine, as an image without `tz-ps-workflow` leaves it."""
    monkeypatch.setattr(dependencies, "discover_workflow_runs", lambda *_: None)
    _start(
        lifecycle_context,
        build_client_on(lifecycle_context.stack, monkeypatch, storage_by_backend["versioned"]),
    )


@then(parsers.parse('workflow runs are available, because "{reason}"'))
def _(lifecycle_context: LifecycleContext, reason: str) -> None:
    runs = _body(lifecycle_context)["workflow_runs"]
    assert (runs["is_available"], runs["reason"]) == (True, reason), runs


@then(parsers.parse('workflow runs are not available, because "{reason}"'))
def _(lifecycle_context: LifecycleContext, reason: str) -> None:
    runs = _body(lifecycle_context)["workflow_runs"]
    assert (runs["is_available"], runs["reason"]) == (False, reason), runs


@then(parsers.parse('the workflow runs detail is "{detail}"'))
def _(lifecycle_context: LifecycleContext, detail: str) -> None:
    assert _body(lifecycle_context)["workflow_runs"]["detail"] == detail


@given("a running API that keeps every run of each workflow")
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, object],
) -> None:
    config = build_config(default_storage, {"run_history": {"kept_runs": "every"}})
    monkeypatch.setenv(ENV_VAR, json.dumps(config))
    clear_dependencies()
    _start(lifecycle_context, build_client(lifecycle_context.stack))


@given(parsers.parse('a config that keeps "{kept_runs}" runs'))
def _(
    run_history_context: RunHistoryContext,
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, object],
    kept_runs: str,
) -> None:
    config = build_config(default_storage, {"run_history": {"kept_runs": kept_runs}})
    monkeypatch.setenv(ENV_VAR, json.dumps(config))
    clear_dependencies()
    run_history_context.failure = None


@when("the API starts")
def _(run_history_context: RunHistoryContext, lifecycle_context: LifecycleContext) -> None:
    try:
        _start(lifecycle_context, build_client(lifecycle_context.stack))
    except Exception as error:  # noqa: BLE001
        run_history_context.failure = error


@then(parsers.parse('the start fails, naming the "{key}" config'))
def _(run_history_context: RunHistoryContext, key: str) -> None:
    failure = run_history_context.failure
    assert failure is not None, "the API started"
    assert key in str(failure), str(failure)


@then(parsers.parse('run history is available, because "{reason}"'))
def _(lifecycle_context: LifecycleContext, reason: str) -> None:
    history = _body(lifecycle_context)["run_history"]
    assert (history["is_available"], history["reason"]) == (True, reason), history


@then(parsers.parse('run history is not available, because "{reason}"'))
def _(lifecycle_context: LifecycleContext, reason: str) -> None:
    history = _body(lifecycle_context)["run_history"]
    assert (history["is_available"], history["reason"]) == (False, reason), history


@then(parsers.parse('the run history detail is "{detail}"'))
def _(lifecycle_context: LifecycleContext, detail: str) -> None:
    assert _body(lifecycle_context)["run_history"]["detail"] == detail
