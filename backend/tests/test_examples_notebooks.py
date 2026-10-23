"""Execute the example notebooks: every cell must run without error.

An example that has quietly stopped working is worse than no example, and nothing
else exercises `docs/examples/` - it is outside the backend package and its cells
are not imported by anything.
"""

from __future__ import annotations

import ast
import importlib.util
import json
import math
from pathlib import Path
from typing import Any

import nbformat
import pandas as pd
import pytest
from nbclient import NotebookClient

from tests.support import sienna_example
from tests.support.sienna_example import report_the_example, skip_without_a_runtime
from tests.support.sienna_provisioned import (
    find_provisioned_runtime,
    hold_the_runtime,
    solve_directly,
)

_ROOT = Path(__file__).resolve().parents[2]
_EXAMPLES = _ROOT / "docs" / "examples"
_KERNEL = "python3"
_EXECUTE_TIMEOUT_SECONDS = 900


def _notebooks() -> list[Path]:
    return sorted(_EXAMPLES.rglob("*.ipynb"))


def _list_generic_notebooks() -> list[Path]:
    """The Sienna notebook runs in its own test, which gives its kernel the home the runtime
    is provisioned in."""
    return [notebook for notebook in _notebooks() if _example_of(notebook) != "sienna"]


def _example_of(notebook: Path) -> str:
    return notebook.relative_to(_EXAMPLES).parts[0]


def _list_notebook_params(*, is_calliope_installed: bool) -> list[Any]:
    """Each notebook as a test case. A Calliope notebook solves through Calliope, so on a
    host without the calliope extra it is skipped rather than failed. A PyPSA notebook is
    not marked, so a host without pypsa still fails it."""
    skip = pytest.mark.skip(reason="calliope runtime required")
    return [
        pytest.param(
            notebook,
            id=notebook.stem,
            marks=() if is_calliope_installed or not _is_calliope_example(notebook) else skip,
        )
        for notebook in _list_generic_notebooks()
    ]


def _is_calliope_example(notebook: Path) -> bool:
    return _example_of(notebook) == "calliope"


def test_there_is_at_least_one_example_to_run() -> None:
    # rglob finding nothing would make the parametrised test below vacuous, and a
    # moved or renamed examples directory would look like a passing suite.
    assert _notebooks(), f"no notebooks under {_EXAMPLES}"


@pytest.mark.parametrize("is_calliope_installed", [True, False])
def test_only_the_calliope_notebooks_skip_without_the_calliope_extra(
    is_calliope_installed: bool,
) -> None:
    params = _list_notebook_params(is_calliope_installed=is_calliope_installed)

    skipped = {_example_of(Path(str(param.values[0]))) for param in params if param.marks}
    assert [Path(str(param.values[0])) for param in params] == _list_generic_notebooks()
    assert skipped == (set() if is_calliope_installed else {"calliope"})


@pytest.mark.parametrize(
    "notebook",
    _list_notebook_params(is_calliope_installed=importlib.util.find_spec("calliope") is not None),
)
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
_FRAMEWORK_IMPORTS = ("import pypsa", "from pypsa")


def _code_cells() -> list[str]:
    return [
        "".join(cell.source)
        for cell in nbformat.read(_DATA_CENTRE, as_version=4).cells
        if cell.cell_type == "code"
    ]


def _reads_objective(cells: list[str]) -> int | None:
    return next((i for i, source in enumerate(cells) if "results.objective" in source), None)


def _composer_alone_problems(cells: list[str]) -> list[str]:
    reads_objective = _reads_objective(cells)
    if reads_objective is None:
        return ["no cell reads results.objective"]

    problems = [
        f"cell {index} contains {name!r} before the comparison"
        for index, source in enumerate(cells[: reads_objective + 1])
        for name in _FRAMEWORK_IMPORTS
        if name in source
    ]
    problems += [
        f"cell {index} contains {name!r}"
        for index, source in enumerate(cells)
        for name in ("tz_ps_pypsa", "Parameter", "# type: ignore")
        if name in source
    ]
    after = cells[reads_objective + 1 :]
    if not any("np.allclose(" in source and "reference.objective" in source for source in after):
        problems.append("no cell after the one that reads results.objective compares with PyPSA")
    return problems


def _assert_without_message(source: str) -> list[int]:
    return [
        node.lineno
        for node in ast.walk(ast.parse(source))
        if isinstance(node, ast.Assert) and node.msg is None
    ]


def test_the_data_centre_example_builds_with_the_composer_alone() -> None:
    assert _composer_alone_problems(_code_cells()) == []
    assert _DATA_CENTRE.name in _PRE_COMMIT_CONFIG.read_text()


def test_the_composer_alone_check_flags_a_notebook_that_drifts() -> None:
    cells = _code_cells()
    comparison = next(
        i
        for i, source in enumerate(cells)
        if "reference.objective" in source and "np.allclose(" in source
    )
    without_comparison = [source for i, source in enumerate(cells) if i != comparison]
    with_import = [*cells[:2], "import pypsa", *cells[2:]]

    assert _composer_alone_problems(without_comparison)
    assert _composer_alone_problems(with_import)
    assert _composer_alone_problems(["print(1)"]) == ["no cell reads results.objective"]


def test_every_assertion_after_the_solve_says_what_differs() -> None:
    cells = _code_cells()
    start = _reads_objective(cells)
    assert start is not None, "no cell reads results.objective"

    unexplained = {
        i: lines
        for i, source in enumerate(cells[start:], start)
        if (lines := _assert_without_message(source))
    }
    assert unexplained == {}, f"assertions with no message, by cell index and line: {unexplained}"


_UNSUPPORTED_FRAMEWORK = (
    _EXAMPLES / "unsupported-framework" / "build_a_network_on_an_unsupported_framework.ipynb"
)


def test_the_unsupported_framework_example_imports_no_framework_package() -> None:
    cells = [
        "".join(cell.source)
        for cell in nbformat.read(_UNSUPPORTED_FRAMEWORK, as_version=4).cells
        if cell.cell_type == "code"
    ]

    problems = [
        f"cell {index} contains {name!r}"
        for index, source in enumerate(cells)
        for name in (*_FRAMEWORK_IMPORTS, "tz_ps_pypsa", "# type: ignore")
        if name in source
    ]
    assert problems == []
    assert _UNSUPPORTED_FRAMEWORK.name in _PRE_COMMIT_CONFIG.read_text()


_CALLIOPE_EXAMPLE = _EXAMPLES / "calliope" / "build_a_two_region_calliope_network.ipynb"
_CALLIOPE_IMPORTS = ("import calliope", "from calliope", "tz_ps_calliope")

requires_calliope = pytest.mark.skipif(
    importlib.util.find_spec("calliope") is None, reason="calliope runtime required"
)

# Appended to an in-memory copy, so the notebook itself carries nothing for the test.
_REPORT_CELL = """
import json
print(json.dumps({
    'capacities': {str(name): float(value) for name, value in capacities.items()},
    'objective': float(objective),
}))
"""


def _report_the_calliope_example() -> dict[str, Any]:
    document = nbformat.read(_CALLIOPE_EXAMPLE, as_version=4)
    document.cells.append(nbformat.v4.new_code_cell(_REPORT_CELL))
    NotebookClient(
        document,
        timeout=_EXECUTE_TIMEOUT_SECONDS,
        kernel_name=_KERNEL,
        resources={"metadata": {"path": str(_CALLIOPE_EXAMPLE.parent)}},
    ).execute()
    printed = "".join(
        output["text"]
        for output in document.cells[-1].get("outputs", [])
        if output.get("output_type") == "stream" and output.get("name") == "stdout"
    )
    report: dict[str, Any] = json.loads(printed)
    return report


def _solve_the_calliope_example_directly() -> dict[str, Any]:
    import calliope.model

    monetary = {"index": "monetary", "dims": "costs"}
    definition = {
        "config": {
            "init": {"name": "two-region", "mode": "base"},
            "build": {"ensure_feasibility": False},
        },
        "techs": {
            "ccgt": {
                "base_tech": "supply",
                "carrier_out": "power",
                "flow_out_eff": 0.5,
                "flow_cap_max": 3000.0,
                "cost_flow_cap": {"data": 750.0, **monetary},
                "cost_source_use": {"data": 0.02, **monetary},
            },
            "demand_power": {"base_tech": "demand", "carrier_in": "power"},
            "ac": {
                "base_tech": "transmission",
                "carrier_in": "power",
                "carrier_out": "power",
                "link_from": "region1",
                "link_to": "region2",
                "flow_cap_max": 2000.0,
            },
        },
        "nodes": {
            "region1": {"latitude": 40.0, "longitude": -2.0, "techs": {"ccgt": None}},
            "region2": {"latitude": 40.5, "longitude": -1.0, "techs": {"demand_power": None}},
        },
        "data_tables": {
            "demand": {
                "table": "demand",
                "rows": "timesteps",
                "columns": ["nodes", "techs"],
                "add_dims": {"inputs": "sink_use_equals"},
            }
        },
    }
    demand = pd.DataFrame(
        1000.0,
        index=pd.date_range("2005-01-01", periods=48, freq="h", name="timesteps"),
        columns=pd.MultiIndex.from_tuples([("region2", "demand_power")], names=["nodes", "techs"]),
    )
    model = calliope.model.read_dict(definition, data_table_dfs={"demand": demand})
    model.build(backend="highs")
    model.solve(solver_options={"output_flag": False})
    assert model.runtime.termination_condition == "optimal"

    flow_cap = model.results["flow_cap"].sel(carriers="power").to_series().dropna()
    return {
        "capacities": {
            f"{tech}@{node}": float(value)
            for (node, tech), value in flow_cap.items()
            if tech != "ac"
        },
        "objective": float(model.results[model.config.build.objective]),
    }


@requires_calliope
def test_the_calliope_example_matches_a_direct_calliope_solve() -> None:
    composed = _report_the_calliope_example()
    direct = _solve_the_calliope_example_directly()

    assert composed["capacities"] == pytest.approx(direct["capacities"], rel=1e-6)
    assert composed["objective"] == pytest.approx(direct["objective"], rel=1e-6)
    assert sorted(direct["capacities"]) == ["ccgt@region1", "demand_power@region2"]


def test_the_calliope_example_imports_no_calliope_and_suppresses_no_type() -> None:
    cells = [
        "".join(cell.source)
        for cell in nbformat.read(_CALLIOPE_EXAMPLE, as_version=4).cells
        if cell.cell_type == "code"
    ]

    problems = [
        f"cell {index} contains {name!r}"
        for index, source in enumerate(cells)
        for name in (*_CALLIOPE_IMPORTS, "# type: ignore")
        if name in source
    ]
    assert cells, "the notebook has no code cells"
    assert problems == []
    assert _CALLIOPE_EXAMPLE.name in _PRE_COMMIT_CONFIG.read_text()


_OUTPUT_ATTRIBUTES = frozenset(
    {
        "active_power_dispatch",
        "flow",
        "unserved_power",
        "excess_power",
        "charge_power",
        "discharge_power",
        "energy_stored",
    }
)
_EDITED_LOAD = ("Bus2", 3.3)


def test_the_sienna_notebook_test_skips_on_ci_with_no_runtime(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setenv("GITHUB_ACTIONS", "true")

    # Act
    with pytest.raises((pytest.fail.Exception, pytest.skip.Exception)) as reported:
        skip_without_a_runtime()

    # Assert
    assert reported.type is pytest.skip.Exception


@pytest.mark.julia
def test_the_sienna_c_sys5_notebook_runs_end_to_end(tmp_path: Path) -> None:
    # Arrange
    with hold_the_runtime():
        if find_provisioned_runtime() is None:
            skip_without_a_runtime()

        # Act
        report = report_the_example()
        written = Path(report["written_document"])
        direct = solve_directly(written, tmp_path, use_slacks=False)

    # Assert
    assert math.isclose(report["objective"], direct["objective"], rel_tol=1e-6), (
        report["objective"],
        direct["objective"],
    )
    document = json.loads(written.read_text(encoding="utf-8"))
    name, expected = _EDITED_LOAD
    (edited,) = (r for r in document["components"]["PowerLoad"] if r["name"] == name)
    assert edited["max_active_power"] == expected
    held = {key for records in document["components"].values() for r in records for key in r}
    assert held.isdisjoint(_OUTPUT_ATTRIBUTES)
    assert {row["name"] for row in document["time_series_associations"]}.isdisjoint(
        _OUTPUT_ATTRIBUTES
    )
    assert "objective" not in written.read_text(encoding="utf-8")


def test_the_sienna_notebook_is_listed_in_the_notebook_type_check() -> None:
    assert sienna_example.NOTEBOOK.name in _PRE_COMMIT_CONFIG.read_text()
