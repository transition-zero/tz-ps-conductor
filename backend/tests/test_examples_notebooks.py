"""Execute the example notebooks: every cell must run without error.

An example that has quietly stopped working is worse than no example, and nothing
else exercises `docs/examples/` - it is outside the backend package and its cells
are not imported by anything.
"""

from __future__ import annotations

import ast
import json
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import nbformat
import pandas as pd
import pytest
from nbclient import NotebookClient

from tz_ps_conductor.dependencies import ENV_VAR

_ROOT = Path(__file__).resolve().parents[2]
_EXAMPLES = _ROOT / "docs" / "examples"
_KERNEL = "python3"
_EXECUTE_TIMEOUT_SECONDS = 900


def _notebooks() -> list[Path]:
    return sorted(_EXAMPLES.rglob("*.ipynb"))


def _list_notebook_params() -> list[Any]:
    """Each notebook as a test case. A Calliope notebook solves through Calliope, so it is
    a Calliope test. A PyPSA notebook is not marked for pypsa, so a host without pypsa
    still fails it. A PyPSA coverage notebook is marked, and tests/conftest.py skips it unless
    --pypsa-coverage is given."""
    return [
        pytest.param(
            notebook,
            id=notebook.stem,
            marks=_build_marks(notebook),
        )
        for notebook in _notebooks()
    ]


def _build_marks(notebook: Path) -> tuple[Any, ...]:
    if _is_pypsa_coverage_port(notebook):
        if notebook.parent.name in _WEIGHTED_PORTS:
            return (pytest.mark.pypsa_coverage, pytest.mark.pypsa_weightings)
        return (pytest.mark.pypsa_coverage,)
    if _is_calliope_example(notebook):
        return (pytest.mark.calliope,)
    return ()


def _is_calliope_example(notebook: Path) -> bool:
    return notebook.relative_to(_EXAMPLES).parts[0] == "calliope"


def _is_pypsa_coverage_port(notebook: Path) -> bool:
    # example-3 predates the coverage report and stays in CI.
    parts = notebook.relative_to(_EXAMPLES).parts
    return parts[0] == "pypsa" and parts[1] != "example-3"


# The coverage ports whose only gap was snapshot weightings. Each solves with a weighting
# other than 1, so each fails if a PyPSA solve stops using the weightings. CI's
# `pypsa-weightings` job runs them; the other ports run on demand only.
_WEIGHTED_PORTS = (
    "capacity-expansion-planning-single-node",
    "islanded-methanol-production",
    "demand-elasticity",
    "generation-investment-screening-curve",
    "modular-expansion",
    "maintenance-scheduling",
    "transport-delay",
)


def test_there_is_at_least_one_example_to_run() -> None:
    # rglob finding nothing would make the parametrised test below vacuous, and a
    # moved or renamed examples directory would look like a passing suite.
    assert _notebooks(), f"no notebooks under {_EXAMPLES}"


def _list_config_variables(cells: list[str]) -> set[str]:
    """Each environment variable a cell writes whose name ends in _CONFIG. A notebook that
    writes another name leaves the config unread, and the run then goes to the reader's own
    warehouse rather than to the notebook's temporary folder."""
    return set(_CONFIG_VARIABLE.findall("\n".join(cells)))


def test_every_example_notebook_sets_the_config_variable_the_code_reads() -> None:
    written = {
        notebook.relative_to(_EXAMPLES).as_posix(): _list_config_variables(
            _read_code_cells(notebook)
        )
        for notebook in _notebooks()
    }
    wrong = {name: variables - {ENV_VAR} for name, variables in written.items()}
    assert not any(wrong.values()), f"notebooks that set another config variable: {wrong}"


def test_the_config_variable_check_flags_a_notebook_that_drifts() -> None:
    assert _list_config_variables(["os.environ['TZ_PS_COMPOSER_CONFIG'] = json.dumps({})"]) == {
        "TZ_PS_COMPOSER_CONFIG"
    }


def test_only_the_calliope_notebooks_are_calliope_tests() -> None:
    params = _list_notebook_params()

    marked = {
        Path(str(param.values[0])).relative_to(_EXAMPLES).parts[0]
        for param in params
        if any(mark.name == "calliope" for mark in param.marks)
    }
    assert [Path(str(param.values[0])) for param in params] == _notebooks()
    assert marked == {"calliope"}


def test_only_the_pypsa_coverage_ports_wait_for_the_flag() -> None:
    marked = {
        Path(str(param.values[0])).relative_to(_EXAMPLES).parent.as_posix()
        for param in _list_notebook_params()
        if any(mark.name == "pypsa_coverage" for mark in param.marks)
    }

    assert "pypsa/example-3" not in marked
    assert marked == {
        notebook.relative_to(_EXAMPLES).parent.as_posix()
        for notebook in _UPSTREAM_PORTS
        if notebook.parent.name != "example-3"
    }
    assert len(marked) == 39


def test_only_the_weighted_pypsa_ports_are_marked_pypsa_weightings() -> None:
    marked = {
        Path(str(param.values[0])).relative_to(_EXAMPLES).parent.as_posix()
        for param in _list_notebook_params()
        if any(mark.name == "pypsa_weightings" for mark in param.marks)
    }

    assert marked == {f"pypsa/{port}" for port in _WEIGHTED_PORTS}


@pytest.mark.parametrize("notebook", _list_notebook_params())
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

_CONFIG_VARIABLE = re.compile(r"os\.environ\[[\"\']([A-Z_]+_CONFIG)[\"\']\]")


def _read_code_cells(notebook: Path) -> list[str]:
    return [
        "".join(cell.source)
        for cell in nbformat.read(notebook, as_version=4).cells
        if cell.cell_type == "code"
    ]


def _reads_objective(cells: list[str]) -> int | None:
    return next((i for i, source in enumerate(cells) if "results.objective" in source), None)


def _conductor_alone_problems(cells: list[str]) -> list[str]:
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


def test_the_data_centre_example_builds_with_the_conductor_alone() -> None:
    assert _conductor_alone_problems(_read_code_cells(_DATA_CENTRE)) == []
    assert _DATA_CENTRE.name in _PRE_COMMIT_CONFIG.read_text()


def test_the_conductor_alone_check_flags_a_notebook_that_drifts() -> None:
    cells = _read_code_cells(_DATA_CENTRE)
    comparison = next(
        i
        for i, source in enumerate(cells)
        if "reference.objective" in source and "np.allclose(" in source
    )
    without_comparison = [source for i, source in enumerate(cells) if i != comparison]
    with_import = [*cells[:2], "import pypsa", *cells[2:]]

    assert _conductor_alone_problems(without_comparison)
    assert _conductor_alone_problems(with_import)
    assert _conductor_alone_problems(["print(1)"]) == ["no cell reads results.objective"]


def test_every_assertion_after_the_solve_says_what_differs() -> None:
    cells = _read_code_cells(_DATA_CENTRE)
    start = _reads_objective(cells)
    assert start is not None, "no cell reads results.objective"

    unexplained = {
        i: lines
        for i, source in enumerate(cells[start:], start)
        if (lines := _assert_without_message(source))
    }
    assert unexplained == {}, f"assertions with no message, by cell index and line: {unexplained}"


_REFERENCE_HEADING = re.compile(r"^## \d+\. The same .+ in PyPSA\b")
_GAP_HEADING = re.compile(r"^## \d+\. Gap: ")
# Ports of PyPSA's own examples, which build in the conductor and then compare with PyPSA.
# import_a_preconstructed_model reads a file PyPSA wrote, so it imports PyPSA from the start.
_UPSTREAM_PORTS = sorted(
    notebook
    for notebook in (_EXAMPLES / "pypsa").rglob("*.ipynb")
    if notebook.name != "import_a_preconstructed_model.ipynb"
)


def _heading(cell: Any) -> str:
    return "".join(cell.source).lstrip() if cell.cell_type == "markdown" else ""


def _upstream_port_problems(cells: list[Any]) -> list[str]:
    reference = next(
        (i for i, cell in enumerate(cells) if _REFERENCE_HEADING.match(_heading(cell))), None
    )
    if reference is None:
        return ["no '## N. The same ... in PyPSA' section"]

    sources = ["".join(cell.source) if cell.cell_type == "code" else "" for cell in cells]
    problems = [
        f"cell {index} contains {name!r} before the PyPSA section"
        for index, source in enumerate(sources[:reference])
        for name in (*_FRAMEWORK_IMPORTS, "tz_ps_pypsa")
        if name in source
    ]
    problems += [
        f"cell {index} contains '# type: ignore'"
        for index, source in enumerate(sources)
        if "# type: ignore" in source
    ]
    problems += [
        f"cell {index}, line {line}: an assertion with no message"
        for index, source in enumerate(sources[reference:], reference)
        for line in _assert_without_message(source)
    ]
    problems += [
        f"gap section at cell {index} has no code cell that asserts it"
        for index, cell in enumerate(cells)
        if _GAP_HEADING.match(_heading(cell)) and not _asserts_before_next_heading(cells, index)
    ]
    return problems


def _asserts_before_next_heading(cells: list[Any], start: int) -> bool:
    for cell in cells[start + 1 :]:
        if _heading(cell).startswith("## "):
            return False
        if cell.cell_type == "code" and _asserts(cell.source):
            return True
    return False


def _asserts(source: str) -> bool:
    """Parsed, not searched, so a comment or a string that says "assert" does not count."""
    return any(
        isinstance(node, ast.Assert)
        or (
            isinstance(node, ast.Raise)
            and node.exc is not None
            and "AssertionError" in ast.unparse(node.exc)
        )
        for node in ast.walk(ast.parse(source))
    )


@pytest.mark.parametrize("notebook", _UPSTREAM_PORTS, ids=lambda path: path.parent.name)
def test_an_upstream_port_builds_in_the_conductor_then_compares_with_pypsa(
    notebook: Path,
) -> None:
    cells = nbformat.read(notebook, as_version=4).cells

    assert _upstream_port_problems(cells) == []
    # as_posix: the hook names each notebook with "/", and str() gives "\" on Windows.
    assert notebook.relative_to(_ROOT).as_posix() in _PRE_COMMIT_CONFIG.read_text()


def test_the_upstream_port_check_flags_a_notebook_that_drifts() -> None:
    markdown, code = nbformat.v4.new_markdown_cell, nbformat.v4.new_code_cell
    reference = markdown("## 3. The same model in PyPSA")
    gap = markdown("## 4. Gap: snapshot weightings")

    assert _upstream_port_problems([code("net.solve()")]) == [
        "no '## N. The same ... in PyPSA' section"
    ]
    assert _upstream_port_problems([code("import pypsa"), reference]) == [
        "cell 0 contains 'import pypsa' before the PyPSA section"
    ]
    assert _upstream_port_problems([reference, code("assert x == 1")]) == [
        "cell 1, line 1: an assertion with no message"
    ]
    assert _upstream_port_problems([reference, gap, code("print(1)")]) == [
        "gap section at cell 1 has no code cell that asserts it"
    ]
    assert _upstream_port_problems([reference, gap, code("# assert this gap remains")]) == [
        "gap section at cell 1 has no code cell that asserts it"
    ]
    assert _upstream_port_problems([reference, gap, code("assert x, 'gap closed'")]) == []
    assert (
        _upstream_port_problems([reference, gap, code("raise AssertionError('gap closed')")]) == []
    )


_UNSUPPORTED_FRAMEWORK = (
    _EXAMPLES / "unsupported-framework" / "build_a_network_on_an_unsupported_framework.ipynb"
)


def test_the_unsupported_framework_example_imports_no_framework_package() -> None:
    cells = _read_code_cells(_UNSUPPORTED_FRAMEWORK)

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


@pytest.mark.calliope
def test_the_calliope_example_matches_a_direct_calliope_solve() -> None:
    composed = _report_the_calliope_example()
    direct = _solve_the_calliope_example_directly()

    assert composed["capacities"] == pytest.approx(direct["capacities"], rel=1e-6)
    assert composed["objective"] == pytest.approx(direct["objective"], rel=1e-6)
    assert sorted(direct["capacities"]) == ["ccgt@region1", "demand_power@region2"]


def test_the_calliope_example_imports_no_calliope_and_suppresses_no_type() -> None:
    cells = _read_code_cells(_CALLIOPE_EXAMPLE)

    problems = [
        f"cell {index} contains {name!r}"
        for index, source in enumerate(cells)
        for name in (*_CALLIOPE_IMPORTS, "# type: ignore")
        if name in source
    ]
    assert cells, "the notebook has no code cells"
    assert problems == []
    assert _CALLIOPE_EXAMPLE.name in _PRE_COMMIT_CONFIG.read_text()


_RAISE_GAS = _EXAMPLES / "workflow" / "raise_the_gas_until_the_solve_is_feasible.ipynb"
_CUT_GAS = _EXAMPLES / "workflow" / "cut_the_gas_until_the_wind_capacity_settles.ipynb"
_TEN_YEARS = _EXAMPLES / "workflow" / "solve_the_data_centre_one_year_at_a_time.ipynb"
_GRID_PRICE_SWEEP = _EXAMPLES / "workflow" / "sweep_the_grid_price_of_the_data_centre.ipynb"
_WORKFLOW_EXAMPLES = [
    pytest.param(_RAISE_GAS, id="raise-gas"),
    pytest.param(_CUT_GAS, id="cut-gas"),
    pytest.param(_TEN_YEARS, id="ten-years"),
    pytest.param(_GRID_PRICE_SWEEP, id="grid-price-sweep"),
]


@dataclass(frozen=True)
class _PlainPypsaRule:
    """``numbers`` holds a value of the proving data that the notebook must keep, beside the
    tolerances."""

    tolerances: dict[str, float]
    comparisons: tuple[frozenset[str], ...]
    quantities: str
    loop_texts: tuple[str, ...]
    numbers: dict[str, float] = field(default_factory=dict)

    @property
    def wrong_tolerances(self) -> str:
        return f"the notebook does not set the tolerances {self.tolerances}"

    @property
    def wrong_numbers(self) -> str:
        return f"the notebook does not set the numbers {self.numbers}"

    @property
    def no_comparison(self) -> str:
        return f"no cell from the plain PyPSA loop on asserts {self.quantities}"

    @property
    def no_plain_loop(self) -> str:
        texts = ", ".join(repr(text) for text in self.loop_texts)
        return f"no cell after the workflow run solves the same loop in plain PyPSA with {texts}"


# The rule of #817, as decision 30 of docs/specs/2026-10-22-workflow-fluent-api-design.md
# sets it for the proving workflow.
_PYPSA_TOLERANCES = {
    "OBJECTIVE_TOLERANCE_EUR": 0.01,
    "CAPACITY_TOLERANCE_MW": 1e-6,
    "DISPATCH_TOLERANCE_MW": 1e-6,
}
_RAISE_GAS_RULE = _PlainPypsaRule(
    tolerances=_PYPSA_TOLERANCES,
    comparisons=(
        frozenset({"objective_gap", "OBJECTIVE_TOLERANCE_EUR"}),
        frozenset({"capacity_gaps", "CAPACITY_TOLERANCE_MW"}),
        frozenset({"dispatch_gap", "DISPATCH_TOLERANCE_MW"}),
    ),
    quantities="the objective, the gas p_nom and the hourly gas dispatch within their tolerances",
    loop_texts=("import pypsa", ".optimize("),
)
# The "Done when" of milestone 1c in docs/specs/2026-11-09-workflow-expressions-design.md, with
# the tolerances of decision 30.
_CUT_GAS_RULE = _PlainPypsaRule(
    tolerances={
        name: _PYPSA_TOLERANCES[name]
        for name in ("OBJECTIVE_TOLERANCE_EUR", "CAPACITY_TOLERANCE_MW")
    },
    comparisons=(
        frozenset({"reference_passes", "workflow_passes"}),
        frozenset({"bounds", "reference_bounds", "halved_bounds"}),
        frozenset({"objective_gaps", "OBJECTIVE_TOLERANCE_EUR"}),
        frozenset({"wind_gaps", "CAPACITY_TOLERANCE_MW"}),
        frozenset({"list_saving_steps", "reference_step"}),
    ),
    quantities=(
        "the stop pass, the bound of each pass, the objective and the wind capacity of each pass "
        "within their tolerances, and the path of the condition"
    ),
    loop_texts=("import pypsa", ".optimize(", "extra_functionality", ".model.add_constraints("),
)
# The "Done when" of milestone 2 in docs/specs/2026-11-11-workflow-loop-over-a-list-design.md,
# with the comparison of decision 13 and the grid of decision 14.
_TEN_YEARS_RULE = _PlainPypsaRule(
    tolerances={
        name: _PYPSA_TOLERANCES[name]
        for name in ("OBJECTIVE_TOLERANCE_EUR", "CAPACITY_TOLERANCE_MW")
    },
    numbers={"GRID_MW": 90.0},
    comparisons=(
        frozenset({"objective_gaps", "OBJECTIVE_TOLERANCE_EUR"}),
        frozenset({"capacity_gaps", "CAPACITY_TOLERANCE_MW"}),
        frozenset({"asset_gaps", "CAPACITY_TOLERANCE_MW"}),
        frozenset({"workflow_asset_names", "reference_asset_names"}),
        frozenset({"build_years", "reference_build_years"}),
        frozenset({"first_year_battery_mw", "MINIMUM_BATTERY_MW"}),
        frozenset({"battery_2025_passes", "reference_battery_2025_passes", "BATTERY_2025_PASSES"}),
        frozenset({"reused_passes", "FROM_PASS"}),
        frozenset({"solved_steps", "YEAR_COUNT", "FROM_PASS"}),
    ),
    quantities=(
        "the objective and the built solar and battery of each year within their tolerances, "
        "the name, the capacity, the build year and the lifetime of each asset of each year, "
        "the battery that year 1 built, the years that hold 'battery-2025', and the passes "
        "that the run from year 8 reuses and solves"
    ),
    loop_texts=("import pypsa", ".optimize("),
)
# The "Done when" of milestone 3 in docs/specs/2026-11-14-workflow-branches-design.md: four
# rows, each equal to PyPSA, and a failed branch that leaves the others to finish.
_GRID_PRICE_SWEEP_RULE = _PlainPypsaRule(
    tolerances={
        name: _PYPSA_TOLERANCES[name]
        for name in ("OBJECTIVE_TOLERANCE_EUR", "CAPACITY_TOLERANCE_MW")
    },
    numbers={"GRID_MW": 90.0},
    comparisons=(
        frozenset({"objective_gaps", "OBJECTIVE_TOLERANCE_EUR"}),
        frozenset({"capacity_gaps", "CAPACITY_TOLERANCE_MW"}),
        frozenset({"workflow_prices", "reference_prices"}),
    ),
    quantities=(
        "the cost and the built solar and battery of each branch within their tolerances, "
        "and the price of each row"
    ),
    loop_texts=("import pypsa", ".optimize("),
)
_WRONG_TOLERANCES = _RAISE_GAS_RULE.wrong_tolerances
_NO_COMPARISON = _RAISE_GAS_RULE.no_comparison
_NO_AWAIT = "no cell awaits the workflow run"


def _find_cell(cells: list[str], start: int, *texts: str) -> int | None:
    return next(
        (i for i, source in enumerate(cells) if i >= start and all(t in source for t in texts)),
        None,
    )


def _find_awaiting_cell(cells: list[str]) -> int | None:
    return _find_cell(cells, 0, "await run")


def _parse_asserted_names(source: str) -> set[str]:
    return {
        child.id
        for node in ast.walk(ast.parse(source))
        if isinstance(node, ast.Assert)
        for child in ast.walk(node.test)
        if isinstance(child, ast.Name)
    }


def _parse_asserted_comparisons(source: str) -> list[set[str]]:
    return [
        {child.id for child in ast.walk(comparison) if isinstance(child, ast.Name)}
        for node in ast.walk(ast.parse(source))
        if isinstance(node, ast.Assert)
        for comparison in ast.walk(node.test)
        if isinstance(comparison, ast.Compare)
    ]


def _list_plain_pypsa_problems(cells: list[str], rule: _PlainPypsaRule) -> list[str]:
    awaits = _find_awaiting_cell(cells)
    if awaits is None:
        return [_NO_AWAIT]
    plain_loop = _find_cell(cells, awaits + 1, *rule.loop_texts)
    if plain_loop is None:
        return [rule.no_plain_loop]
    problems = _list_framework_problems(cells[:plain_loop])
    problems += _list_tolerance_problems(cells, rule)
    problems += _list_comparison_problems(cells[plain_loop:], rule)
    return problems


def _list_framework_problems(cells_before_plain_loop: list[str]) -> list[str]:
    return [
        f"cell {index} contains {name!r} before the plain PyPSA loop"
        for index, source in enumerate(cells_before_plain_loop)
        for name in (*_FRAMEWORK_IMPORTS, "tz_ps_pypsa", "# type: ignore")
        if name in source
    ]


def _list_tolerance_problems(cells: list[str], rule: _PlainPypsaRule) -> list[str]:
    problems = []
    if _parse_assigned_numbers(cells, rule.tolerances) != rule.tolerances:
        problems.append(rule.wrong_tolerances)
    if _parse_assigned_numbers(cells, rule.numbers) != rule.numbers:
        problems.append(rule.wrong_numbers)
    return problems


def _list_comparison_problems(cells: list[str], rule: _PlainPypsaRule) -> list[str]:
    return [] if _is_each_comparison_asserted(cells, rule) else [rule.no_comparison]


def _parse_assigned_numbers(cells: list[str], wanted: Mapping[str, float]) -> dict[str, object]:
    return {
        target.id: node.value.value
        for source in cells
        for node in ast.walk(ast.parse(source))
        if isinstance(node, ast.Assign) and isinstance(node.value, ast.Constant)
        for target in node.targets
        if isinstance(target, ast.Name) and target.id in wanted
    }


def _is_each_comparison_asserted(cells: list[str], rule: _PlainPypsaRule) -> bool:
    comparisons = [names for source in cells for names in _parse_asserted_comparisons(source)]
    return all(any(pair <= names for names in comparisons) for pair in rule.comparisons)


@pytest.mark.parametrize(
    ("notebook", "rule"),
    [
        pytest.param(_RAISE_GAS, _RAISE_GAS_RULE, id="raise-gas"),
        pytest.param(_CUT_GAS, _CUT_GAS_RULE, id="cut-gas"),
        pytest.param(_TEN_YEARS, _TEN_YEARS_RULE, id="ten-years"),
        pytest.param(_GRID_PRICE_SWEEP, _GRID_PRICE_SWEEP_RULE, id="grid-price-sweep"),
    ],
)
def test_a_workflow_example_checks_its_answer_against_plain_pypsa(
    notebook: Path, rule: _PlainPypsaRule
) -> None:
    assert _list_plain_pypsa_problems(_read_code_cells(notebook), rule) == []
    assert notebook.name in _PRE_COMMIT_CONFIG.read_text(encoding="utf-8")


@pytest.mark.parametrize(
    ("loop_text", "replacement"),
    [
        pytest.param(".model.add_constraints(", ".model.add_variables(", id="add-constraints"),
        pytest.param("extra_functionality", "constraint_hook", id="extra-functionality"),
    ],
)
def test_the_plain_pypsa_check_flags_a_cut_gas_loop_that_adds_no_custom_constraint(
    loop_text: str, replacement: str
) -> None:
    cells = _read_code_cells(_CUT_GAS)
    without_constraint = [source.replace(loop_text, replacement) for source in cells]

    assert any(loop_text in source for source in cells), f"no cell holds {loop_text!r}"
    assert _list_plain_pypsa_problems(without_constraint, _CUT_GAS_RULE) == [
        _CUT_GAS_RULE.no_plain_loop
    ]


def _find_comparison_cell(cells: list[str], rule: _PlainPypsaRule) -> int:
    return next(
        i for i, source in enumerate(cells) if set(rule.tolerances) <= _parse_asserted_names(source)
    )


def test_the_plain_pypsa_check_flags_a_cut_gas_example_that_drifts() -> None:
    cells = _read_code_cells(_CUT_GAS)
    comparison = _find_comparison_cell(cells, _CUT_GAS_RULE)
    without_comparison = [source for i, source in enumerate(cells) if i != comparison]
    looser = [
        source.replace("CAPACITY_TOLERANCE_MW = 1e-6", "CAPACITY_TOLERANCE_MW = 1e-3")
        for source in cells
    ]

    assert looser != cells
    assert _list_plain_pypsa_problems(without_comparison, _CUT_GAS_RULE) == [
        _CUT_GAS_RULE.wrong_tolerances,
        _CUT_GAS_RULE.no_comparison,
    ]
    assert _list_plain_pypsa_problems(looser, _CUT_GAS_RULE) == [_CUT_GAS_RULE.wrong_tolerances]


def _replace_assertion(source: str, opening: str) -> str:
    return "\n".join(
        "assert True" if line.startswith(opening) else line for line in source.splitlines()
    )


@pytest.mark.parametrize(
    "opening",
    [
        pytest.param("assert len(reference_passes) == len(workflow_passes)", id="stop-pass"),
        pytest.param("assert bounds == reference_bounds == halved_bounds", id="bound"),
        pytest.param("assert max(objective_gaps) <=", id="objective"),
        pytest.param("assert max(wind_gaps) <=", id="wind"),
        pytest.param("assert list_saving_steps(run) == [reference_step]", id="path"),
    ],
)
def test_the_plain_pypsa_check_flags_a_cut_gas_example_that_drops_a_comparison(
    opening: str,
) -> None:
    cells = _read_code_cells(_CUT_GAS)
    dropped = [_replace_assertion(source, opening) for source in cells]

    assert any(opening in source for source in cells), f"no line opens with {opening!r}"
    assert _list_plain_pypsa_problems(dropped, _CUT_GAS_RULE) == [_CUT_GAS_RULE.no_comparison]


@pytest.mark.parametrize(
    "opening",
    [
        pytest.param("assert max(objective_gaps) <=", id="objective"),
        pytest.param("assert max(capacity_gaps) <=", id="capacity"),
        pytest.param("assert max(asset_gaps) <=", id="asset-capacity"),
        pytest.param("assert workflow_asset_names == reference_asset_names", id="asset-names"),
        pytest.param("assert build_years == reference_build_years", id="build-years"),
        pytest.param("assert first_year_battery_mw >", id="first-battery"),
        pytest.param("assert battery_2025_passes ==", id="retirement"),
        pytest.param("assert reused_passes ==", id="reused-passes"),
        pytest.param("assert len(solved_steps) ==", id="solved-steps"),
    ],
)
def test_the_plain_pypsa_check_flags_a_ten_years_example_that_drops_a_comparison(
    opening: str,
) -> None:
    cells = _read_code_cells(_TEN_YEARS)
    dropped = [_replace_assertion(source, opening) for source in cells]

    assert any(opening in source for source in cells), f"no line opens with {opening!r}"
    assert _list_plain_pypsa_problems(dropped, _TEN_YEARS_RULE) == [_TEN_YEARS_RULE.no_comparison]


def test_the_plain_pypsa_check_flags_a_ten_years_example_that_moves_the_grid() -> None:
    cells = _read_code_cells(_TEN_YEARS)
    raised = [source.replace("GRID_MW = 90.0", "GRID_MW = 100.0") for source in cells]

    assert raised != cells, "no cell sets GRID_MW = 90.0"
    assert _list_plain_pypsa_problems(raised, _TEN_YEARS_RULE) == [_TEN_YEARS_RULE.wrong_numbers]


def _keep_tolerance_lines(source: str) -> str:
    return "\n".join(
        line for line in source.splitlines() if line.split(" =")[0] in _PYPSA_TOLERANCES
    )


def test_the_plain_pypsa_check_flags_a_workflow_example_that_drifts() -> None:
    cells = _read_code_cells(_RAISE_GAS)
    comparison = _find_comparison_cell(cells, _RAISE_GAS_RULE)
    without_comparison = [source for i, source in enumerate(cells) if i != comparison]
    with_import = ["import pypsa", *cells]
    looser = [source.replace("= 1e-6", "= 1e-3") for source in cells]

    assert _list_plain_pypsa_problems(without_comparison, _RAISE_GAS_RULE) == [
        _WRONG_TOLERANCES,
        _NO_COMPARISON,
    ]
    assert _list_plain_pypsa_problems(with_import, _RAISE_GAS_RULE) == [
        "cell 0 contains 'import pypsa' before the plain PyPSA loop"
    ]
    assert _list_plain_pypsa_problems(looser, _RAISE_GAS_RULE) == [_WRONG_TOLERANCES]
    assert _list_plain_pypsa_problems(["print(1)"], _RAISE_GAS_RULE) == [_NO_AWAIT]


def test_the_plain_pypsa_check_flags_a_comparison_cell_that_asserts_nothing() -> None:
    cells = _read_code_cells(_RAISE_GAS)
    comparison = _find_comparison_cell(cells, _RAISE_GAS_RULE)
    without_asserts = [
        _keep_tolerance_lines(source) if i == comparison else source
        for i, source in enumerate(cells)
    ]

    assert _list_plain_pypsa_problems(without_asserts, _RAISE_GAS_RULE) == [_NO_COMPARISON]


def test_the_plain_pypsa_check_flags_tolerances_compared_to_no_saved_result_gap() -> None:
    cells = _read_code_cells(_RAISE_GAS)
    comparison = _find_comparison_cell(cells, _RAISE_GAS_RULE)
    unrelated = (
        "assert OBJECTIVE_TOLERANCE_EUR <= 1 and CAPACITY_TOLERANCE_MW <= 1 "
        "and DISPATCH_TOLERANCE_MW <= 1, 'the tolerances are small'"
    )
    with_unrelated_asserts = [
        f"{_keep_tolerance_lines(source)}\n{unrelated}" if i == comparison else source
        for i, source in enumerate(cells)
    ]

    assert _list_plain_pypsa_problems(with_unrelated_asserts, _RAISE_GAS_RULE) == [_NO_COMPARISON]


@pytest.mark.parametrize("notebook", _WORKFLOW_EXAMPLES)
def test_every_assertion_after_the_workflow_run_says_what_differs(notebook: Path) -> None:
    cells = _read_code_cells(notebook)
    start = _find_awaiting_cell(cells)
    assert start is not None, _NO_AWAIT

    unexplained = {
        i: lines
        for i, source in enumerate(cells[start:], start)
        if (lines := _assert_without_message(source))
    }
    assert unexplained == {}, f"assertions with no message, by cell index and line: {unexplained}"


_STATUS_READS = ("list_node_statuses", "list_pass_statuses")


def _parse_names_bound_to(source: str, method: str) -> set[str]:
    return {
        target.id
        for node in ast.walk(ast.parse(source))
        if isinstance(node, ast.Assign)
        and isinstance(node.value, ast.Call)
        and isinstance(node.value.func, ast.Attribute)
        and node.value.func.attr == method
        for target in node.targets
        if isinstance(target, ast.Name)
    }


def _list_status_read_problems(cells: list[str]) -> list[str]:
    awaits = _find_awaiting_cell(cells)
    if awaits is None:
        return [_NO_AWAIT]
    after = cells[awaits + 1 :]
    asserted = {name for source in after for name in _parse_asserted_names(source)}
    return [
        f"no cell after the workflow run asserts what run.{method}() answers"
        for method in _STATUS_READS
        if not any(_parse_names_bound_to(source, method) & asserted for source in after)
    ]


def _remove_top_level_asserts(source: str) -> str:
    module = ast.parse(source)
    module.body = [node for node in module.body if not isinstance(node, ast.Assert)]
    return ast.unparse(module)


@pytest.mark.parametrize("notebook", _WORKFLOW_EXAMPLES)
def test_the_workflow_example_asserts_the_node_and_pass_statuses_that_the_browser_shows(
    notebook: Path,
) -> None:
    assert _list_status_read_problems(_read_code_cells(notebook)) == []


def test_the_status_read_check_flags_a_workflow_example_that_drifts() -> None:
    cells = _read_code_cells(_RAISE_GAS)
    without_asserts = [_remove_top_level_asserts(source) for source in cells]
    without_pass_read = [source.replace("run.list_pass_statuses()", "[]") for source in cells]

    assert _list_status_read_problems(without_asserts) == [
        "no cell after the workflow run asserts what run.list_node_statuses() answers",
        "no cell after the workflow run asserts what run.list_pass_statuses() answers",
    ]
    assert _list_status_read_problems(without_pass_read) == [
        "no cell after the workflow run asserts what run.list_pass_statuses() answers"
    ]
    assert _list_status_read_problems(["print(1)"]) == [_NO_AWAIT]


_STEP_PREVIEWS = _EXAMPLES / "workflow" / "preview_a_step_and_save_its_output.ipynb"

# The three done-when claims of milestone 7, each with the call that proves it and a name
# the notebook must assert on after that call.
_DONE_WHEN = (
    ("get_step_preview", "preview", "previews the solve"),
    ("save_step_output", "info", "saves the output and reads the run and the step back"),
    ("discard_unused_outputs", "deleted", "deletes the outputs after the cache time"),
)

_NO_EXPIRED_READ = (
    "no cell catches StepOutputExpiredError, so nothing shows that the preview is gone"
)

_NO_SAVED_NETWORK = (
    "no cell after the deletion reads the saved network, so nothing shows that it stays"
)


def _list_done_when_problems(cells: list[str]) -> list[str]:
    problems = [
        f"no cell calls {call} and then asserts on {name!r}: {claim}"
        for call, name, claim in _DONE_WHEN
        if not _is_asserted_after(cells, call, name)
    ]
    swept = _find_cell(cells, 0, "discard_unused_outputs")
    if swept is None:
        return problems
    after = cells[swept:]
    # Both in one cell: the name alone is satisfied by the import that catches it.
    if not any(
        "get_step_preview" in source and "StepOutputExpiredError" in source for source in after
    ):
        problems.append(_NO_EXPIRED_READ)
    if not any("still_there" in _parse_asserted_names(source) for source in after):
        problems.append(_NO_SAVED_NETWORK)
    return problems


def _is_asserted_after(cells: list[str], call: str, name: str) -> bool:
    called = _find_cell(cells, 0, call)
    if called is None:
        return False
    return any(name in _parse_asserted_names(source) for source in cells[called:])


def test_the_step_preview_example_proves_each_done_when_of_milestone_7() -> None:
    assert _list_done_when_problems(_read_code_cells(_STEP_PREVIEWS)) == []
    assert _STEP_PREVIEWS.name in _PRE_COMMIT_CONFIG.read_text(encoding="utf-8")


def test_the_done_when_check_flags_a_step_preview_example_that_drifts() -> None:
    cells = _read_code_cells(_STEP_PREVIEWS)
    without_asserts = [_remove_top_level_asserts(source) for source in cells]
    without_sweep = [source.replace("discard_unused_outputs", "run_id") for source in cells]

    assert _list_done_when_problems(without_asserts) == [
        f"no cell calls {call} and then asserts on {name!r}: {claim}"
        for call, name, claim in _DONE_WHEN
    ] + [_NO_SAVED_NETWORK]
    assert _list_done_when_problems(without_sweep) == [
        "no cell calls discard_unused_outputs and then asserts on 'deleted': "
        "deletes the outputs after the cache time"
    ]
    # Only the read after the deletion goes, and the import of the error stays, so a check
    # that reads the error's name alone passes.
    swept = _find_cell(cells, 0, "discard_unused_outputs")
    assert swept is not None
    without_expired_read = [
        source.replace("run.get_step_preview('solve')", "None") if at >= swept else source
        for at, source in enumerate(cells)
    ]
    assert _list_done_when_problems(without_expired_read) == [_NO_EXPIRED_READ]


def test_the_step_preview_example_checks_the_saved_network_against_plain_pypsa() -> None:
    # The notebook solves the same network in plain PyPSA, so it takes the raise-gas rule;
    # the loop runs before the run is awaited, so the search starts at the first cell.
    rule = _RAISE_GAS_RULE
    cells = _read_code_cells(_STEP_PREVIEWS)
    assert _list_tolerance_problems(cells, rule) == []
    plain_loop = _find_cell(cells, 0, *rule.loop_texts)
    assert plain_loop is not None, rule.no_plain_loop
    assert _list_comparison_problems(cells[plain_loop:], rule) == []
