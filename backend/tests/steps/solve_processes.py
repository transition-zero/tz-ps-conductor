from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass

import pytest
from pytest_bdd import given, parsers, then, when

from tests.steps.api_client import build_client, build_config, get, poll_until_terminal
from tests.steps.api_lifecycle import LifecycleContext, _body, _client, _start
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies

# Below every limit these scenarios set, so the start-up check passes.
_QUERY_LIMIT_BYTES = 67_108_864


@dataclass
class SolveProcessContext:
    start_error: Exception | None = None


@pytest.fixture
def solve_process_context() -> SolveProcessContext:
    return SolveProcessContext()


UseComputeConfig = Callable[[int, int], None]


@pytest.fixture
def use_compute_config(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> UseComputeConfig:
    def use(solve_limit_bytes: int, query_limit_bytes: int) -> None:
        compute = {
            "memory_limit_bytes": query_limit_bytes,
            "solve_memory_limit_bytes": solve_limit_bytes,
        }
        config = build_config(default_storage, {"compute": compute})
        monkeypatch.setenv(ENV_VAR, json.dumps(config))
        clear_dependencies()

    return use


@given(parsers.parse("a running API whose solves may use {limit:d} bytes"))
def _(
    lifecycle_context: LifecycleContext, use_compute_config: UseComputeConfig, limit: int
) -> None:
    use_compute_config(limit, _QUERY_LIMIT_BYTES)
    _start(lifecycle_context, build_client(lifecycle_context.stack))


@given(
    parsers.parse(
        "a running API whose solves may use {solve_limit:d} bytes and whose queries may use "
        "{query_limit:d} bytes"
    )
)
def _(
    lifecycle_context: LifecycleContext,
    use_compute_config: UseComputeConfig,
    solve_limit: int,
    query_limit: int,
) -> None:
    use_compute_config(solve_limit, query_limit)
    _start(lifecycle_context, build_client(lifecycle_context.stack))


@given(
    parsers.parse(
        "a deployment whose solves may use {solve_limit:d} bytes and whose queries may use "
        "{query_limit:d} bytes"
    )
)
def _(use_compute_config: UseComputeConfig, solve_limit: int, query_limit: int) -> None:
    use_compute_config(solve_limit, query_limit)


@when("the API is started")
def _(lifecycle_context: LifecycleContext, solve_process_context: SolveProcessContext) -> None:
    try:
        build_client(lifecycle_context.stack)
    except Exception as error:
        solve_process_context.start_error = error


@then(parsers.parse('the API does not start, and the error names "{setting}"'))
def _(solve_process_context: SolveProcessContext, setting: str) -> None:
    assert solve_process_context.start_error is not None, "the API started"
    assert setting in str(solve_process_context.start_error)


@then("the API answers the next request")
def _(lifecycle_context: LifecycleContext) -> None:
    response = get(_client(lifecycle_context), "/api/projects")
    assert response.status_code == 200, response.text


@then("every run submitted succeeds")
def _(lifecycle_context: LifecycleContext) -> None:
    client = _client(lifecycle_context)
    runs = [poll_until_terminal(client, run_id).json() for run_id in lifecycle_context.run_ids]
    assert [run["status"] for run in runs] == ["succeeded"] * len(runs), runs


@then("the log holds lines from the solver")
def _(lifecycle_context: LifecycleContext) -> None:
    lines = _body(lifecycle_context)["lines"]
    assert any(line["source"] == "solver" for line in lines), lines
