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


def test_the_atlantis_example_asserts_it_matches_the_published_model() -> None:
    # The notebook's worth is in its assertions: without them it would print
    # plausible numbers and pass whatever the API did. Pin that they are there, so
    # removing one is a visible change rather than a silent weakening.
    source = (_EXAMPLES / "osemosys" / "atlantis" / "atlantis.ipynb").read_text(encoding="utf-8")

    assert source.count("shape_of(atlantis.model) == shape_of(source)") == 1
    assert source.count("shape_of(back.network) == shape_of(source)") == 1
    assert "validate_values()" in source
