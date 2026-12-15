from __future__ import annotations

import json
import subprocess
import sys
import types
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
import tz_ps_workflow.steps
from tz_ps_workflow import LoopBody, LoopInput, LoopItem, Output, Var, Workflow
from tz_ps_workflow._engine import start_runs_in_this_process
from tz_ps_workflow.steps import (
    Scale,
    add_built_assets,
    list_years,
    load,
    slice_year,
    solve,
    update_component,
)

from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies

_NOTEBOOK_CELL = """\
from enum import Enum

from tz_ps_conductor import Network
from tz_ps_workflow import step


class Colour(Enum):
    RED = "red"


@step(name="notebook.passthrough", version=1)
def passthrough(net: Network) -> Network:
    return net
"""


_KEYWORDLESS_PARAMETER_STEPS = """\
from tz_ps_workflow import Recovery, step


@step(name="keywordless.add", version=1, recovery=Recovery.RECOMPUTE)
def add(value: float, /, **amounts: float) -> float:
    return value + sum(amounts.values())


@step(name="keywordless.add_to_one", version=1, recovery=Recovery.RECOMPUTE)
def add_to_one(value: float = 1.0, /, **amounts: float) -> float:
    return value + sum(amounts.values())


@step(name="keywordless.add_count", version=1, recovery=Recovery.RECOMPUTE)
def add_count(value: float, *names: str, **amounts: float) -> float:
    return value + len(names) + sum(amounts.values())


@step(name="keywordless.scale", version=1, recovery=Recovery.RECOMPUTE)
def scale(value: float, factor: float, /, **amounts: float) -> float:
    return value * factor + sum(amounts.values())
"""


@pytest.fixture(autouse=True)
def frameworks_of_network_variables(registered_frameworks: None) -> None: ...


@pytest.fixture
def notebook_cell(monkeypatch: pytest.MonkeyPatch) -> dict[str, object]:
    """What a notebook cell defines, held on ``__main__`` as a notebook holds it."""
    namespace: dict[str, object] = {"__name__": "__main__"}
    exec(_NOTEBOOK_CELL, namespace)
    defined = {name: value for name, value in namespace.items() if not name.startswith("__")}
    for name, value in defined.items():
        monkeypatch.setattr(sys.modules["__main__"], name, value, raising=False)
    return defined


@pytest.fixture
def build_step_module(monkeypatch: pytest.MonkeyPatch) -> Callable[[str, str], types.ModuleType]:
    """Builds a module from source and holds it in ``sys.modules``, as an installed package's
    module is held."""

    def build(name: str, source: str) -> types.ModuleType:
        module = types.ModuleType(name)
        monkeypatch.setitem(sys.modules, name, module)
        exec(source, module.__dict__)
        return module

    return build


@pytest.fixture
def keywordless_steps(
    build_step_module: Callable[[str, str], types.ModuleType],
) -> types.ModuleType:
    """Steps whose ``**`` parameter can take a keyword with the name of a parameter that takes
    no keyword."""
    return build_step_module("keywordless_steps", _KEYWORDLESS_PARAMETER_STEPS)


@pytest.fixture
def run_ruff() -> Callable[..., subprocess.CompletedProcess[str]]:
    def run(folder: Path, *arguments: str) -> subprocess.CompletedProcess[str]:
        # The working directory and --isolated keep the backend's own ruff settings away.
        command = [sys.executable, "-m", "ruff", *arguments]
        options = ["--isolated", "--line-length", "100", "--target-version", "py313"]
        return subprocess.run(
            [*command, *options, "."], cwd=folder, capture_output=True, text=True, check=False
        )

    return run


@pytest.fixture
def year_steps() -> types.ModuleType:
    return tz_ps_workflow.steps


@pytest.fixture
def ten_years() -> Workflow:
    """The proving workflow of docs/specs/2026-11-11-workflow-loop-over-a-list-design.md."""
    body = (
        LoopBody()
        .add_step("cut-year", slice_year, LoopInput(), year=LoopItem())
        .add_step("solve", solve)
        .add_step(
            "carry",
            add_built_assets,
            LoopInput(),
            Output("solve").network,
            year=LoopItem(),
        )
        .add_step(
            "grow-load",
            update_component,
            Output("carry"),
            "Load",
            "demand",
            p_set=Scale(Var("load_growth")),
        )
    )
    return (
        Workflow("ten-years")
        .add_network_variable("base", framework="pypsa")
        .add_variable("load_growth", float, default=1.05)
        .add_step("load", load, Var("base"))
        .add_step("years-of-base", list_years, Output("load"))
        .add_for_each("years", start=Output("load"), items=Output("years-of-base"), body=body)
    )


@pytest.fixture
def set_recursion_limit() -> Iterator[Callable[[int], None]]:
    """The limit is process-wide, so it is put back after the test."""
    previous = sys.getrecursionlimit()
    yield sys.setrecursionlimit
    sys.setrecursionlimit(previous)


@pytest.fixture(autouse=True)
def _release_the_ambient_dependencies() -> Iterator[None]:
    """A run reads and writes the workflow run store under this test's home, which the next
    test must not inherit. The clear stops the workflow runs of this process, and a stop
    refuses every later run until a start, so each test starts as a fresh process does."""
    clear_dependencies()
    start_runs_in_this_process()
    yield
    clear_dependencies()


@pytest.fixture(autouse=True)
def _create_the_run_project(request: pytest.FixtureRequest) -> None:
    """Only a module that names RUN_PROJECT starts runs, and the storage that the project
    creates leaks SQLite connections, which warn inside a later test."""
    if hasattr(request.module, "RUN_PROJECT"):
        request.getfixturevalue("run_project")


@pytest.fixture
def quick_take_over(monkeypatch: pytest.MonkeyPatch) -> float:
    """Sets a short beat and take-over limit, and answers the limit in seconds."""
    takeover_seconds = 1.0
    durable = {"heartbeat_seconds": 0.1, "takeover_seconds": takeover_seconds}
    monkeypatch.setenv(ENV_VAR, json.dumps({"durable": durable}))
    clear_dependencies()
    return takeover_seconds
