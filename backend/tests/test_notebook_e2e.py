"""Execute test_book.ipynb end to end: every cell must run without error, and the
solve must dispatch both generators to meet the network's total load."""

from __future__ import annotations

import ast
import json
import os
from pathlib import Path
from unittest import mock

import nbformat
import pytest
from nbclient import NotebookClient

from tz_ps_conductor.dependencies import ENV_VAR

_NOTEBOOK = Path(__file__).resolve().parents[1] / "test_book.ipynb"
_KERNEL = "python3"
_EXECUTE_TIMEOUT_SECONDS = 600
_TOTAL_LOAD_MW = 2000.0  # load_1 (500) + load_2 (1500)


@pytest.fixture(scope="module")
def executed_notebook(tmp_path_factory: pytest.TempPathFactory) -> nbformat.NotebookNode:
    """The notebook after running every cell once in a fresh kernel.

    ``allow_errors`` keeps execution going past a failing cell so the whole
    notebook is exercised and every error is reported at once, rather than
    stopping at the first.

    The kernel is a subprocess and so misses the suite's autouse config fixture;
    without its own the notebook solves against the real ``~/tz-ps-conductor``. It
    inherits this process's environment, which is why the env var is patched here.
    """
    state = tmp_path_factory.mktemp("notebook-state")
    notebook = nbformat.read(_NOTEBOOK, as_version=4)
    with mock.patch.dict(
        os.environ,
        {ENV_VAR: json.dumps({"storage": {"root_path": str(state)}})},
    ):
        NotebookClient(
            notebook, timeout=_EXECUTE_TIMEOUT_SECONDS, kernel_name=_KERNEL, allow_errors=True
        ).execute()
    return notebook


def _cell_errors(notebook: nbformat.NotebookNode) -> list[str]:
    """One ``"<ename>: <evalue>"`` per cell output that raised."""
    return [
        f"cell {index}: {output['ename']}: {output['evalue']}"
        for index, cell in enumerate(notebook.cells)
        for output in cell.get("outputs", [])
        if output.get("output_type") == "error"
    ]


def _last_result(notebook: nbformat.NotebookNode) -> object:
    """The value of the notebook's final `execute_result`, parsed from its repr."""
    for cell in reversed(notebook.cells):
        for output in reversed(cell.get("outputs", [])):
            if output.get("output_type") == "execute_result":
                return ast.literal_eval(output["data"]["text/plain"])
    raise AssertionError("notebook produced no execute_result output")


def test_every_cell_runs_without_error(executed_notebook: nbformat.NotebookNode) -> None:
    errors = _cell_errors(executed_notebook)
    assert not errors, "notebook cells raised:\n" + "\n".join(errors)


def test_dispatch_meets_total_load(executed_notebook: nbformat.NotebookNode) -> None:
    dispatch = _last_result(executed_notebook)
    assert isinstance(dispatch, dict)
    assert set(dispatch) == {"gen_1", "gen_2"}
    assert sum(dispatch.values()) == pytest.approx(_TOTAL_LOAD_MW)
