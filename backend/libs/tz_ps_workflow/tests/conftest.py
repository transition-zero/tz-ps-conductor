from __future__ import annotations

import importlib
import json
import subprocess
import sys
import types
from collections.abc import Callable, Iterator, Mapping
from pathlib import Path

import pytest
from tz_ps_models import NetworkRef
from tz_ps_testing.workflow_steps import list_component_names, set_marginal_cost
from tz_ps_workflow import LoopBody, LoopInput, LoopItem, Output, Var, Workflow
from tz_ps_workflow.steps import Scale, load, solve, update_component

from tz_ps_composer.dependencies import ENV_VAR, clear_dependencies

_NOTEBOOK_CELL = """\
from enum import Enum

from tz_ps_composer import Network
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
"""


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


InstallStepPackage = Callable[[str, Mapping[str, str], Mapping[str, str]], None]


@pytest.fixture
def install_step_package(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[InstallStepPackage]:
    """Installs a distribution as pip leaves one, its modules and the
    ``tz_ps_workflow.steps`` entry points that announce some of them, and makes the next
    registry read discover the steps again."""
    site = tmp_path / "site-packages"
    site.mkdir()
    monkeypatch.syspath_prepend(str(site))
    written: list[str] = []

    def install(name: str, modules: Mapping[str, str], entry_points: Mapping[str, str]) -> None:
        for module, source in modules.items():
            _write_module(site, module, source)
            written.append(module)
        _write_metadata(site, name, entry_points)
        importlib.invalidate_caches()
        monkeypatch.setattr("tz_ps_workflow._registry._announced", None)
        monkeypatch.setattr("tz_ps_workflow._registry._discovered", None)

    yield install
    # A package left in sys.modules keeps this folder as its path, so a later test reads it.
    for module in written:
        parts = module.split(".")
        for depth in range(len(parts), 0, -1):
            sys.modules.pop(".".join(parts[:depth]), None)


def _write_metadata(site: Path, name: str, entry_points: Mapping[str, str]) -> None:
    metadata = site / f"{name.replace('-', '_')}-1.0.dist-info"
    metadata.mkdir()
    (metadata / "METADATA").write_text(
        f"Metadata-Version: 2.1\nName: {name}\nVersion: 1.0\n", encoding="utf-8"
    )
    lines = [f"{entry} = {module}" for entry, module in entry_points.items()]
    (metadata / "entry_points.txt").write_text(
        "\n".join(["[tz_ps_workflow.steps]", *lines, ""]), encoding="utf-8"
    )


def _write_module(site: Path, module: str, source: str) -> None:
    *packages, leaf = module.split(".")
    for depth in range(1, len(packages) + 1):
        folder = site.joinpath(*packages[:depth])
        folder.mkdir(exist_ok=True)
        (folder / "__init__.py").touch()
    site.joinpath(*packages, f"{leaf}.py").write_text(source, encoding="utf-8")


@pytest.fixture
def set_recursion_limit() -> Iterator[Callable[[int], None]]:
    """The limit is process-wide, so it is put back after the test."""
    previous = sys.getrecursionlimit()
    yield sys.setrecursionlimit
    sys.setrecursionlimit(previous)


@pytest.fixture(autouse=True)
def _release_the_ambient_dependencies() -> Iterator[None]:
    """A run reads and writes the workflow run store under this test's home, which the next
    test must not inherit."""
    clear_dependencies()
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


_YEARLY_STEPS = """\
from tz_ps_composer import Network
from tz_ps_workflow import Recovery, step


@step(name="yearly.list_years", version=1, recovery=Recovery.RECOMPUTE)
def list_years(net: Network) -> tuple[int, ...]:
    return tuple(sorted({int(stamp[:4]) for stamp in net.timesteps}))


@step(name="yearly.slice_year", version=1, recovery=Recovery.RECOMPUTE)
def slice_year(net: Network, year: int) -> Network:
    return net


@step(name="yearly.add_built_assets", version=1, recovery=Recovery.RECOMPUTE)
def add_built_assets(net: Network, solved: Network, year: int) -> Network:
    return net
"""


@pytest.fixture
def yearly_steps(install_step_package: InstallStepPackage) -> types.ModuleType:
    """The three steps of the design's sample, whose own work sub-issue #1844 builds. A body
    here answers its input, because no test of this part runs a step."""
    install_step_package(
        "yearly-steps", {"yearly_steps.steps": _YEARLY_STEPS}, {"yearly": "yearly_steps.steps"}
    )
    return importlib.import_module("yearly_steps.steps")


@pytest.fixture
def ten_years_workflow(yearly_steps: types.ModuleType) -> Workflow:
    """The proving workflow of the design, which loops over the years of its network."""
    return (
        Workflow("ten-years")
        .add_variable("base", NetworkRef)
        .add_variable("load_growth", float, default=1.05)
        .add_step("load", load, Var("base"))
        .add_step("years-of-base", yearly_steps.list_years, Output("load"))
        .add_for_each(
            "years",
            start=Output("load"),
            items=Output("years-of-base"),
            body=(
                LoopBody()
                .add_step("cut-year", yearly_steps.slice_year, LoopInput(), year=LoopItem())
                .add_step("solve", solve)
                .add_step(
                    "carry",
                    yearly_steps.add_built_assets,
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
            ),
        )
    )


@pytest.fixture
def each_generator_workflow() -> Workflow:
    """A loop over a list whose item is the name of a generator, so its item is a str."""
    return (
        Workflow("each-generator")
        .add_variable("base", NetworkRef)
        .add_variable("cost", float, default=5.0)
        .add_step("load", load, Var("base"))
        .add_step("names", list_component_names, Output("load"), "Generator")
        .add_for_each(
            "each-name",
            start=Output("load"),
            items=Output("names"),
            body=LoopBody().add_step(
                "cheaper", set_marginal_cost, LoopInput(), LoopItem(), Var("cost")
            ),
        )
    )
