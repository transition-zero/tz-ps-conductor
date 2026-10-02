"""Execute the example notebooks: every cell must run without error.

An example that has quietly stopped working is worse than no example, and nothing
else exercises `docs/examples/` - it is outside the backend package and its cells
are not imported by anything.
"""

from __future__ import annotations

from pathlib import Path

import nbformat
import pytest
from nbclient import NotebookClient

_ROOT = Path(__file__).resolve().parents[2]
_EXAMPLES = _ROOT / "docs" / "examples"
_KERNEL = "python3"
_EXECUTE_TIMEOUT_SECONDS = 900


def _notebooks() -> list[Path]:
    return sorted(_EXAMPLES.rglob("*.ipynb"))


def test_there_is_at_least_one_example_to_run() -> None:
    # rglob finding nothing would make the parametrised test below vacuous, and a
    # moved or renamed examples directory would look like a passing suite.
    assert _notebooks(), f"no notebooks under {_EXAMPLES}"


@pytest.mark.parametrize("notebook", _notebooks(), ids=lambda p: p.stem)
def test_an_example_notebook_runs_end_to_end(notebook: Path, tmp_path: Path) -> None:
    document = nbformat.read(notebook, as_version=4)
    # `allow_errors` keeps execution going past a failing cell, so one report names
    # every broken cell rather than only the first.
    client = NotebookClient(
        document,
        timeout=_EXECUTE_TIMEOUT_SECONDS,
        kernel_name=_KERNEL,
        allow_errors=True,
        resources={"metadata": {"path": str(notebook.parent)}},
    )
    client.execute()

    failures = [
        f"cell {index}: {output['ename']}: {output['evalue']}"
        for index, cell in enumerate(document.cells)
        for output in cell.get("outputs", [])
        if output.get("output_type") == "error"
    ]
    assert not failures, "\n".join(failures)


_DATA_CENTRE = _EXAMPLES / "pypsa" / "example-3" / "build_the_data_centre_network.ipynb"
_PRE_COMMIT_CONFIG = _ROOT / ".pre-commit-config.yaml"
_FRAMEWORK_IMPORTS = ("import pypsa", "from pypsa", "tz_ps_pypsa", "Parameter")


def test_the_data_centre_example_builds_with_the_composer_alone() -> None:
    cells = [
        "".join(cell.source)
        for cell in nbformat.read(_DATA_CENTRE, as_version=4).cells
        if cell.cell_type == "code"
    ]
    reads_objective = next(i for i, source in enumerate(cells) if "results.objective" in source)

    before_the_comparison = "\n".join(cells[: reads_objective + 1])
    assert not any(name in before_the_comparison for name in _FRAMEWORK_IMPORTS)
    assert "tz_ps_pypsa" not in "\n".join(cells)
    assert "Parameter" not in "\n".join(cells)
    assert not any("# type: ignore" in source for source in cells)
    assert _DATA_CENTRE.name in _PRE_COMMIT_CONFIG.read_text()
