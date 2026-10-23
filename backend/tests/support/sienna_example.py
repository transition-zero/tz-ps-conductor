"""Runs the Sienna example notebook once per test process and reports what it computed.

The notebook runs in a kernel that inherits this process's environment, so HOME names the
home the runtime was provisioned in while it runs: the autouse isolated_home fixture has
pointed it at an empty directory.
"""

from __future__ import annotations

import copy
import functools
import json
import os
from pathlib import Path
from typing import Any, Final, NoReturn
from unittest import mock

import nbformat
import pytest
from nbclient import NotebookClient

from tests.support.sienna_provisioned import NOT_PROVISIONED, PROVISIONED_HOME

EXAMPLES: Final = Path(__file__).resolve().parents[3] / "docs" / "examples"
NOTEBOOK: Final = EXAMPLES / "sienna" / "c_sys5_in_sienna_and_pypsa.ipynb"
_KERNEL: Final = "python3"
_EXECUTE_TIMEOUT_SECONDS: Final = 1800

# Appended to an in-memory copy, so the notebook itself carries nothing for the tests.
_REPORT_CELL: Final = """
import json
print(json.dumps({
    'objective': float(objective),
    'written_document': str(written_document),
    'sienna_generators': list(sienna_dispatch.columns),
    'pypsa_generators': list(pypsa_dispatch.columns),
    'sienna_index_name': sienna_dispatch.index.name,
    'pypsa_index_name': pypsa_dispatch.index.name,
    'same_snapshots': bool(sienna_dispatch.index.equals(pypsa_dispatch.index)),
    'comparison_index': list(comparison.index.names),
    'comparison_columns': list(comparison.columns),
    'joined_rows': int(len(comparison)),
    'complete_rows': int(comparison.notna().all(axis=1).sum()),
    'snapshots': int(len(sienna_dispatch.index)),
    'largest_dispatch_difference_mw': float(
        (comparison['sienna'] - comparison['pypsa']).abs().max()),
    'largest_flow_difference_mw': float(largest_flow_difference),
    'pypsa_objective': float(pypsa_objective),
}))
"""


def skip_without_a_runtime() -> NoReturn:
    """The sienna-runtime workflow provisions the runtime first, so a missing one there is a
    broken provision, not a machine without Julia."""
    if os.environ.get("GITHUB_ACTIONS"):
        pytest.fail(NOT_PROVISIONED)
    pytest.skip(NOT_PROVISIONED)


@functools.cache
def report_the_example() -> dict[str, Any]:
    document = nbformat.read(NOTEBOOK, as_version=4)
    document = copy.deepcopy(document)
    document.cells.append(nbformat.v4.new_code_cell(_REPORT_CELL))
    home = {"HOME": str(PROVISIONED_HOME), "USERPROFILE": str(PROVISIONED_HOME)}
    with mock.patch.dict(os.environ, home):
        NotebookClient(
            document,
            timeout=_EXECUTE_TIMEOUT_SECONDS,
            kernel_name=_KERNEL,
            resources={"metadata": {"path": str(NOTEBOOK.parent)}},
        ).execute()
    printed = "".join(
        output["text"]
        for output in document.cells[-1].get("outputs", [])
        if output.get("output_type") == "stream" and output.get("name") == "stdout"
    )
    report: dict[str, Any] = json.loads(printed)
    return report
