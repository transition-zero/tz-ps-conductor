"""Execute test_book.ipynb end to end and assert the dispatch it reports.

Complements the static nbqa/mypy notebook check: this runs every cell through a
real kernel, so it catches runtime drift the type-check cannot, and verifies the
solved dispatch printed by the final cell. The solve is a deterministic LP, so
the dispatch is fixed: gen_1 covers its 500 MW local load plus the 400 MW the
line can export, and gen_2 supplies the rest.
"""

from __future__ import annotations

import ast
from pathlib import Path

import nbformat
import pytest
from nbclient import NotebookClient

_NOTEBOOK = Path(__file__).resolve().parents[1] / "test_book.ipynb"
_KERNEL = "python3"
_EXECUTE_TIMEOUT_SECONDS = 120
_EXPECTED_DISPATCH = {"gen_1": 900.0, "gen_2": 1100.0}


def _execute(notebook_path: Path) -> nbformat.NotebookNode:
    """Run the notebook in a fresh kernel; raises if any cell errors."""
    notebook = nbformat.read(notebook_path, as_version=4)
    NotebookClient(notebook, timeout=_EXECUTE_TIMEOUT_SECONDS, kernel_name=_KERNEL).execute()
    return notebook


def _last_result(notebook: nbformat.NotebookNode) -> object:
    """The value of the notebook's final `execute_result`, parsed from its repr."""
    for cell in reversed(notebook.cells):
        for output in reversed(cell.get("outputs", [])):
            if output.get("output_type") == "execute_result":
                return ast.literal_eval(output["data"]["text/plain"])
    raise AssertionError("notebook produced no execute_result output")


def test_notebook_runs_and_reports_the_expected_dispatch() -> None:
    dispatch = _last_result(_execute(_NOTEBOOK))
    assert dispatch == pytest.approx(_EXPECTED_DISPATCH)
