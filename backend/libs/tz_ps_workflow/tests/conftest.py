from __future__ import annotations

import subprocess
import sys
import types
from collections.abc import Callable
from pathlib import Path

import pytest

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
def run_ruff() -> Callable[..., subprocess.CompletedProcess[str]]:
    """Runs ruff over a folder of generated modules."""

    def run(folder: Path, *arguments: str) -> subprocess.CompletedProcess[str]:
        # The working directory and --isolated keep the backend's own ruff settings away.
        command = [sys.executable, "-m", "ruff", *arguments]
        options = ["--isolated", "--line-length", "100", "--target-version", "py313"]
        return subprocess.run(
            [*command, *options, "."], cwd=folder, capture_output=True, text=True, check=False
        )

    return run
