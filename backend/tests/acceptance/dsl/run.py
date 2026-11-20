from __future__ import annotations

import math
import re
from collections.abc import Mapping
from typing import TYPE_CHECKING

from pydantic import JsonValue

from tests.acceptance.drivers.interfaces import (
    CancelRefusal,
    CellDimension,
    ConstraintNumbers,
    ConstraintRow,
    DerivedValueCells,
    ExpressionProblem,
    GlobalConstraintNumbers,
    ResultsRefusal,
    RunDriver,
    SeriesKey,
    SubmissionRefusal,
    VersionFinding,
)
from tests.acceptance.dsl.component import COMPONENT_TYPES
from tests.acceptance.dsl.network import (
    CELL_DIMENSIONS,
    parse_cell_rows,
    parse_derived_values,
    parse_names,
)
from tests.acceptance.dsl.templates import TEMPLATES, Reference
from tests.acceptance.support.alias import optional
from tests.acceptance.support.clock import wait_for_next_second

if TYPE_CHECKING:
    from collections.abc import Sequence

    from tests.acceptance.dsl.root import Dsl
    from tests.acceptance.dsl.templates import NetworkTemplate

_SOLVER_BY_FRAMEWORK: Mapping[str, Mapping[str, JsonValue]] = {
    "PyPSA": {"solver": "highs"},
    "Calliope": {},
}

_COMPONENT = re.compile(r'(?P<component_type>\w+) "(?P<name>[^"]+)"')

_COMPONENT_TYPES = {"generator": "Generator", "load": "Load", "bus": "Bus", "link": "Link"}

_BUILT_INS = frozenset({"capacity_factor", "curtailment"})
"""Derived values PyPSA reports as statistics, which a scenario can name as it names a
measure."""

_RESULTS = _BUILT_INS | {
    "supply",
    "withdrawal",
    "revenue",
    "opex",
    "capex",
    "optimal_capacity",
    "load_weighted_price",
}

_TERM = re.compile(r"(?<![\w.])[a-z_]\w*(?:\.\w+)*\b(?!\s*\()")
"""A word of an expression that is not a function's name: a result, an attribute, or a
word of ``over=``."""

_OVER_WORDS = frozenset({"over", "time", "components"})

_OUTPUTS: Mapping[str, tuple[SeriesKey, ...]] = {
    "wind": (("Generator", "wind", "p"),),
    "load": (("Load", "demand", "p"),),
}
"""The outputs each word of a share names, in the networks of the templates."""

_FINDINGS: Mapping[str, VersionFinding] = {
    "solved versions": "solved",
    "succeeded versions": "succeeded",
    "versions by the run": "by run",
    "versions saved from the version solved": "by version solved",
}

_RUN_POSITIONS: Mapping[str, tuple[int, ...]] = {
    "no runs": (),
    "the first run": (0,),
    "the second run": (1,),
    "the second run and then the first run": (1, 0),
}

_SUBMISSION_REFUSALS: Mapping[str, SubmissionRefusal] = {
    "the framework has no such method": "unknown method",
    "the project does not exist": "no project",
    "the network does not exist": "no network",
    "its key was used for another run": "key used",
    "the version holds no results": "no results",
}

_RESULTS_REFUSALS: Mapping[str, ResultsRefusal] = {
    "the run has not succeeded": "not succeeded",
    "its method changes the inputs": "inputs changed",
    "the run was cancelled": "cancelled",
}

_CANCEL_REFUSALS: Mapping[str, CancelRefusal] = {"the run has finished": "finished"}

_PRECONDITIONS = {"the version holds no results": "has_results"}

_FAILURE_REASONS = {
    "infeasible": "infeasible",
    "a solver error": "solver_error",
    "invalid": "invalid",
}

_LOG_SOURCES = {"the solver": "solver", "PyPSA": "pypsa", "Conductor": "conductor"}

_WARNINGS = {"the power flow did not converge": "pf-not-converged"}

_FLAGS = {"yes": True, "no": False}

_CONSTRAINT_RESULTS = ("value", "slack", "dual", "binding")

_CELLS_BY: Mapping[str, tuple[CellDimension, ...]] = {
    "generator": ("components",),
    "snapshot": ("time",),
    "generator and snapshot": ("components", "time"),
}

_NARROWINGS: Mapping[str, Mapping[str, str]] = {
    "the generators": {"component_type": "Generator"},
    "the links": {"component_type": "Link"},
}

_CARRIER = re.compile(r'carrier "(?P<carrier>[^"]+)"')

_CALLIOPE_NARROWING = re.compile(r'(?:at|of) (?P<word>node|tech) "(?P<label>[^"]+)"')
_CALLIOPE_NARROWING_KEYS = {"node": "nodes", "tech": "techs"}

_CALLIOPE_CAPACITY_FACTOR = "systemwide_capacity_factor[carriers=power]"
"""The capacity factor Calliope reports for each tech, on its one carrier in the notebook
network."""

_SNAPSHOT_WEIGHTINGS = {"objective weighting": "objective", "generators weighting": "generators"}
_UNWEIGHTED = "every snapshot weighted 1"


class RunDsl:
    def __init__(self, root: Dsl) -> None:
        self._root = root
        self._template: NetworkTemplate | None = None
        self._framework = "PyPSA"
        self._snapshots: Sequence[str] = ()
        self._solve_params: Mapping[str, JsonValue] = {}

    @property
    def _driver(self) -> RunDriver:
        return self._root.drivers.run

    def hold_template(self, template: NetworkTemplate) -> None:
        self._template = template
        self._framework = template.framework

    def hold_framework(self, framework: str) -> None:
        self._framework = framework

    def hold_snapshots(self, snapshots: Sequence[str]) -> None:
        self._snapshots = snapshots

    def solve(self, *, later: bool = False) -> None:
        if later:
            wait_for_next_second()
        self._driver.solve(*self._build_submission())

    def _build_submission(self) -> tuple[str, str, str, Mapping[str, JsonValue]]:
        held: Mapping[str, JsonValue] = (
            {} if self._template is None else self._template.solve_params
        )
        return (
            self._root.project.name,
            self._root.project.network_name,
            self._framework,
            {**_get_solver_params(self._framework), **held},
        )

    def solve_with_unsaved_component(self, component_type: str, name: str, bus: str) -> None:
        self._driver.solve_with_unsaved_component(
            *self._build_submission(), (_COMPONENT_TYPES[component_type], name, {"bus": bus})
        )

    def solve_with_unsaved_tech_node(self, name: str) -> None:
        """The tech node names the tech and the node its name joins."""
        tech, node = name.split("@", 1)
        self._driver.solve_with_unsaved_component(
            *self._build_submission(), ("TechNode", name, {"tech": tech, "node": node})
        )

    def confirm_no_new_version(self) -> None:
        self._driver.confirm_no_new_version()

    def confirm_solve_refused_as_unresolved(
        self, component_type: str, name: str, referred_type: str, referred: str
    ) -> None:
        """The reference is the attribute named for the type it refers to, as ``bus``."""
        self._driver.confirm_solve_refused(
            f"{COMPONENT_TYPES[component_type]}.{name}.{referred_type}", referred
        )

    def has_solver_reporting(self, component: str, dispatch: float) -> None:
        key = (*_parse_component(component), "p")
        self._driver.has_solver_reporting({key: [dispatch] * len(self._snapshots)})

    def has_solver_solving_until_cancelled(self) -> None:
        self._driver.has_solver_solving_until_cancelled()

    def submit(
        self,
        *,
        network: str | None = None,
        project: str | None = None,
        method: str | None = None,
        idempotency_key: str | None = None,
        solve_params: Mapping[str, JsonValue] | None = None,
    ) -> None:
        """None for ``network`` or ``project`` is the scenario's own. None for
        ``solve_params`` sends only a template's own solve params, never the framework's
        chosen solver, so a submission naming the default method is the same request as one
        naming none. A run of a method the scenario names takes no solve params, as each
        method takes options of its own."""
        held_project, held_network, framework, _ = self._build_submission()
        held: Mapping[str, JsonValue] = (
            {} if self._template is None or method is not None else self._template.solve_params
        )
        if solve_params is not None:
            held = solve_params
        self._solve_params = held
        self._driver.submit(
            held_project if project is None else self._root.alias(project),
            optional(network, default=held_network),
            framework,
            held,
            method=method,
            idempotency_key=None if idempotency_key is None else self._root.alias(idempotency_key),
        )

    def submit_with_options(
        self, options: Sequence[tuple[str, JsonValue]], method: str | None = None
    ) -> None:
        """An option inside another is named by its dotted path, as
        ``solver_options.presolve``."""
        self.submit(method=method, solve_params=_build_solve_params(options))

    def confirm_names_submitted_version(self) -> None:
        self._driver.confirm_names_submitted_version()

    def confirm_method(self, method: str) -> None:
        self._driver.confirm_method(method)

    def confirm_submission_refused(self, reason: str) -> None:
        self._driver.confirm_submission_refused(_SUBMISSION_REFUSALS[reason])

    def confirm_results_refused(self, reason: str) -> None:
        self._driver.confirm_results_refused(_RESULTS_REFUSALS[reason])

    def confirm_failed(self, reason: str, detail: str | None = None) -> None:
        """``reason`` is the modeller's words, as ``a solver error``."""
        self._driver.confirm_failed(_FAILURE_REASONS[reason], detail)

    def confirm_times_in_order(self) -> None:
        self._driver.confirm_times_in_order()

    def confirm_measurements(self, objective: float) -> None:
        self._driver.confirm_measurements(objective)

    def confirm_no_measurements(self) -> None:
        self._driver.confirm_no_measurements()

    def confirm_no_failure(self) -> None:
        self._driver.confirm_no_failure()

    def confirm_second_is_first(self) -> None:
        self._driver.confirm_second_is_first()

    def confirm_second_is_new(self) -> None:
        self._driver.confirm_second_is_new()

    def confirm_solve_params_kept(self) -> None:
        self._driver.confirm_solve_params(self._solve_params)

    def confirm_no_solve_params(self) -> None:
        self._driver.confirm_solve_params({})

    def confirm_solve_params_refused(self, params: Sequence[str]) -> None:
        self._driver.confirm_solve_params_refused(params)

    def confirm_output_reported(self, component: str, attribute: str) -> None:
        self._driver.confirm_output_reported(*_parse_component(component), attribute)

    def confirm_no_output(self, component_type: str, attribute: str) -> None:
        self._driver.confirm_no_output(_COMPONENT_TYPES[component_type], attribute)

    def confirm_second_solved_version_first_saved(self) -> None:
        self._driver.confirm_second_solved_version_first_saved()

    def confirm_each_run_saved_own_results(self) -> None:
        self._driver.confirm_each_run_saved_own_results()

    def cancel(self) -> None:
        self._driver.cancel()

    def confirm_cancel_refused(self, reason: str) -> None:
        self._driver.confirm_cancel_refused(_CANCEL_REFUSALS[reason])

    def confirm_every_cancel_accepted(self) -> None:
        self._driver.confirm_every_cancel_accepted()

    def confirm_results_readable(self) -> None:
        self._driver.confirm_results_readable()

    def confirm_every_run_succeeded(self) -> None:
        self._driver.confirm_every_run_succeeded()

    def confirm_log_lines(self, count: str, source: str, text: str) -> None:
        """``count`` is ``a`` for at least one, ``no`` or a number, and ``source`` the
        modeller's words, as ``the solver``."""
        self._driver.confirm_log_lines(_LOG_SOURCES[source], text, _parse_line_count(count))

    def confirm_no_warnings(self) -> None:
        self._driver.confirm_warnings([])

    def confirm_only_warning(self, warning: str, detail: str) -> None:
        self._driver.confirm_warnings([(_WARNINGS[warning], detail)])

    def confirm_method_available(self, method: str) -> None:
        project = self._root.project
        self._driver.confirm_method_available(project.name, project.network_name, method)

    def confirm_method_unavailable(self, method: str, reason: str) -> None:
        project = self._root.project
        self._driver.confirm_method_unavailable(
            project.name, project.network_name, method, _PRECONDITIONS[reason]
        )

    def confirm_succeeded(self) -> None:
        self._driver.confirm_succeeded()

    def confirm_dispatch(self, component: str, dispatch: float) -> None:
        self.confirm_output(component, "p", [dispatch] * len(self._snapshots))

    def confirm_cancelled(self) -> None:
        self._driver.confirm_cancelled()

    def wait_until_solving(self) -> None:
        self._driver.wait_until_solving()

    def cancel_first(self) -> None:
        self._driver.cancel_first()

    def confirm_first_cancelled(self) -> None:
        self._driver.confirm_first_cancelled()

    def confirm_found_only_the_saved_version(self, finding: str) -> None:
        self._driver.confirm_found_only_the_saved_version(_FINDINGS[finding])

    def confirm_unsolved_versions_name_no_run(self) -> None:
        self._driver.confirm_unsolved_versions_name_no_run()

    def confirm_no_failed_solved_version(self) -> None:
        self._driver.confirm_no_failed_solved_version()

    def confirm_no_solved_version(self) -> None:
        self._driver.confirm_no_solved_version()

    def confirm_listed_as_updated_by_run(self) -> None:
        self._driver.confirm_listed_as_updated_by_run()

    def confirm_runs_listed(
        self, runs: str, network: str | None = None, *, old_project: bool = False
    ) -> None:
        """None for ``network`` lists every run of the project."""
        project = self._root.project.name_before_rename if old_project else self._root.project.name
        self._driver.confirm_runs_listed(project, network, _RUN_POSITIONS[runs])

    def confirm_objective_matches_reference(
        self, template: str, constraints: Sequence[str] = ()
    ) -> None:
        reference = _get_reference(template)
        objective = (
            reference.constrained_objectives.get(tuple(constraints))
            if constraints
            else reference.objective
        )
        if objective is None:
            raise ValueError(
                f"template {template!r} records no reference objective with constraints "
                f"{list(constraints)}"
            )
        self._driver.confirm_objective_matches_reference(objective)

    def confirm_constraint_binding(self, name: str) -> None:
        self._driver.confirm_constraint_binding(name)

    def confirm_constraint_not_binding(self, name: str) -> None:
        self._driver.confirm_constraint_not_binding(name)

    def confirm_constraint_dual(self, name: str) -> None:
        self._driver.confirm_constraint_dual(name)

    def confirm_constraint_value(self, name: str, value: float, slack: float) -> None:
        self._driver.confirm_constraint_value(name, value, slack)

    def confirm_constraint_slack_below(self, name: str, bound: float) -> None:
        self._driver.confirm_constraint_slack_below(name, bound)

    def confirm_constraint_value_in_each_snapshot(
        self, name: str, value: float, slack: float, snapshots: int
    ) -> None:
        self._driver.confirm_constraint_value_in_each_snapshot(name, value, slack, snapshots)

    def confirm_constraint_binding_in(self, name: str, binding: int, snapshots: int) -> None:
        self._driver.confirm_constraint_binding_in(name, binding, snapshots)

    def confirm_constraint_without_cells(self, name: str) -> None:
        self._driver.confirm_constraint_without_cells(name)

    def confirm_constraints(self, table: Sequence[Sequence[str]]) -> None:
        """``table`` names its columns in its first row: ``name``, ``value``, ``slack``,
        ``dual`` and ``binding``, which is ``yes`` or ``no``."""
        self._driver.confirm_constraints(
            [
                ConstraintNumbers(
                    row["name"],
                    _parse_number(row["value"]),
                    _parse_number(row["slack"]),
                    _parse_number(row["dual"]),
                    _FLAGS[row["binding"]],
                )
                for row in _parse_rows(table)
            ]
        )

    def confirm_global_constraints(self, table: Sequence[Sequence[str]]) -> None:
        """As ``confirm_constraints``, with ``applied``, ``yes`` or ``no``, and ``detail``,
        empty where there is none. An empty number is one the result holds none of."""
        self._driver.confirm_global_constraints(
            [
                GlobalConstraintNumbers(
                    row["name"],
                    _parse_number(row["value"]),
                    _parse_number(row["slack"]),
                    _parse_number(row["dual"]),
                    _FLAGS[row["binding"]],
                    _FLAGS[row["applied"]],
                    row["detail"] or None,
                )
                for row in _parse_rows(table)
            ]
        )

    def confirm_no_constraints(self) -> None:
        self._driver.confirm_constraints([])

    def confirm_no_global_constraints(self) -> None:
        self._driver.confirm_global_constraints([])

    def confirm_constraint_cells(self, name: str, by: str, table: Sequence[Sequence[str]]) -> None:
        """``by`` is the modeller's words, as ``generator and snapshot``. ``table`` names its
        columns in its first row: ``result``, then ``generator`` where the constraint has a
        row per generator, then ``total``, then a column for each snapshot where it keeps
        time. An empty snapshot cell is a gap."""
        dimensions = _CELLS_BY[by]
        header, *rows = table
        rows_by_result = {row[0]: dict(zip(header, row, strict=True)) for row in rows}
        if sorted(rows_by_result) != sorted(_CONSTRAINT_RESULTS):
            raise ValueError(f"expected a row for each of {_CONSTRAINT_RESULTS}, found {table}")
        snapshots = header[3:] if "components" in dimensions else header[2:]
        self._driver.confirm_constraint_cells(
            name,
            dimensions,
            {
                result: ConstraintRow(
                    ("Generator", row["generator"]) if "components" in dimensions else None,
                    float(row["total"]),
                    tuple(_parse_number(row[snapshot]) for snapshot in snapshots)
                    if "time" in dimensions
                    else None,
                )
                for result, row in rows_by_result.items()
            },
        )

    def confirm_constraint_component_value(
        self, name: str, component: str, value: float, slack: float
    ) -> None:
        held = _parse_component(component)
        self._driver.confirm_constraint_cells(
            name,
            ("components",),
            {
                "value": ConstraintRow(held, value, None),
                "slack": ConstraintRow(held, slack, None),
            },
        )

    def confirm_saved_version_invalid(self) -> None:
        self._driver.confirm_saved_version_invalid()

    def confirm_built(self, component: str, capacity: float) -> None:
        self._driver.confirm_output(*_parse_component(component), "p_nom_opt", [capacity])

    def confirm_network_output(self, attribute: str) -> None:
        self._driver.confirm_network_output(attribute)

    def confirm_no_component_added(self) -> None:
        self._driver.confirm_no_component_added()

    def confirm_outputs_differ(
        self, component_type: str, name: str, first: str, second: str
    ) -> None:
        self._driver.confirm_outputs_differ(COMPONENT_TYPES[component_type], name, first, second)

    def confirm_output_nodes(self, component_type: str, name: str, nodes: Sequence[str]) -> None:
        self._driver.confirm_output_nodes(COMPONENT_TYPES[component_type], name, frozenset(nodes))

    def confirm_output_exceeds(
        self, component_type: str, name: str, attribute: str, floor: float
    ) -> None:
        self._driver.confirm_output_exceeds(COMPONENT_TYPES[component_type], name, attribute, floor)

    def confirm_share(self, supply: str, demand: str, share: float, weighting: str) -> None:
        self._driver.confirm_share(
            _OUTPUTS[supply], _OUTPUTS[demand], self._read_weights(weighting), share
        )

    def confirm_not_share(self, supply: str, demand: str, share: float, weighting: str) -> None:
        self._driver.confirm_not_share(
            _OUTPUTS[supply], _OUTPUTS[demand], self._read_weights(weighting), share
        )

    def confirm_prices_match_reference(self, template: str) -> None:
        prices = _get_reference(template).prices
        if not prices:
            raise ValueError(f"template {template!r} records no reference prices")
        self._driver.confirm_prices_match_reference(prices)

    def confirm_measure_matches_reference(
        self, measure: str, component: str, template: str
    ) -> None:
        if measure in _BUILT_INS:
            self.confirm_derived_value_matches_reference(measure, component, template)
            return
        component_type, name = _parse_component(component)
        values = _get_reference(template).measures.get((measure, component_type, name))
        if values is None:
            raise ValueError(f"template {template!r} records no {measure} of {component}")
        self._driver.confirm_measure(measure, component_type, name, values)

    def confirm_measure_groups(
        self, measure: str, narrowing: str, keys: str, table: Sequence[Sequence[str]]
    ) -> None:
        """``narrowing`` and ``keys`` are the modeller's words, as ``the generators`` and
        ``carrier and bus``. ``table`` names the keys and then the measure in its first
        row, and each group's total over the run in each row after it."""
        group_by = _parse_keys(keys)
        groups = _parse_groups(measure, group_by, table)
        self._driver.confirm_measure_groups(
            measure,
            _parse_narrowing(narrowing),
            group_by,
            {group: float(total) for group, total in groups.items()},
        )

    def confirm_measure_groups_in_each_snapshot(
        self, measure: str, narrowing: str, keys: str, table: Sequence[Sequence[str]]
    ) -> None:
        """As ``confirm_measure_groups``, with each group's values in each snapshot written
        as ``20, 20``."""
        group_by = _parse_keys(keys)
        groups = _parse_groups(measure, group_by, table)
        self._driver.confirm_measure_groups_over_time(
            measure,
            _parse_narrowing(narrowing),
            group_by,
            {
                group: [float(value) for value in values.split(",")]
                for group, values in groups.items()
            },
        )

    def confirm_measure_not_over_time(self, measure: str) -> None:
        self._driver.confirm_measure_not_over_time(measure)

    def confirm_results_name_run(self) -> None:
        self._driver.confirm_results_name_run()

    def confirm_objective(self, objective: float) -> None:
        self._driver.confirm_objective_matches_reference(objective)

    def confirm_output(self, component: str, attribute: str, values: Sequence[float]) -> None:
        self._driver.confirm_output(*_parse_component(component), attribute, values)

    def confirm_measure_sums_to_total(self, measure: str, component: str) -> None:
        self._driver.confirm_measure_sums_to_total(measure, *_parse_component(component))

    def confirm_derived_value_matches_reference(
        self, expression: str, component: str, template: str
    ) -> None:
        component_type, name = _parse_component(component)
        values = _get_reference(template).derived_values.get((expression, component_type, name))
        if values is None:
            raise ValueError(f"template {template!r} records no {expression} of {component}")
        self._driver.confirm_derived_value_matches(_build_relative(expression, component), values)

    def confirm_derived_value(self, expression: str, component: str | None, value: float) -> None:
        """None for ``component`` takes ``expression`` as written."""
        written = expression if component is None else _build_relative(expression, component)
        self._driver.confirm_derived_value_matches(written, [value])

    def confirm_derived_value_is_measure_total(
        self, expression: str, component: str, measure: str, measured: str
    ) -> None:
        self._driver.confirm_derived_value_is_measure_total(
            _build_relative(expression, component), measure, *_parse_component(measured)
        )

    def confirm_derived_value_is_measure_mean(
        self, expression: str, component: str, measure: str, measured: str
    ) -> None:
        if self._template is None:
            raise ValueError("only a scenario's template records a measure's mean")
        constraints = tuple(self._root.network.list_constraint_names())
        key = (constraints, measure, *_parse_component(measured))
        mean = self._template.reference.measure_means.get(key)
        if mean is None:
            raise ValueError(f"the template records no mean {measure} of {measured} for {key}")
        self._driver.confirm_derived_value_matches(_build_relative(expression, component), [mean])

    def confirm_derived_value_total_is_measure_total(
        self, expression: str, component: str, measure: str, measured: str
    ) -> None:
        self._driver.confirm_derived_value_total_is_measure_total(
            _build_relative(expression, component), measure, *_parse_component(measured)
        )

    def confirm_derived_value_refused(self, expression: str, component: str, reason: str) -> None:
        self._driver.confirm_derived_value_refused(_build_relative(expression, component), reason)

    def calculate_derived_values(self) -> None:
        self._driver.calculate_derived_values()

    def draft_derived_values(self, table: Sequence[Sequence[str]]) -> None:
        self._driver.calculate_derived_values(parse_derived_values(table))

    def calculate_results_derived_values(self) -> None:
        project, network, *_ = self._build_submission()
        self._driver.calculate_results_derived_values(project, network)

    def confirm_calculated_number(self, name: str, value: float) -> None:
        self._driver.confirm_calculated_cells(name, DerivedValueCells((), {None: [value]}))

    def confirm_calculated_over_time(self, name: str, values: Sequence[float]) -> None:
        self._driver.confirm_calculated_cells(name, DerivedValueCells(("time",), {None: values}))

    def confirm_calculated_rows(self, name: str, listed: str, dimensions: str) -> None:
        """``listed`` names each row that holds a value, as ``gas: 20 then 20, wind: 0 then
        0``, and ``dimensions`` the modeller's words, as ``over components and time``."""
        self._driver.confirm_calculated_cells(
            name, DerivedValueCells(CELL_DIMENSIONS[dimensions], parse_cell_rows(listed))
        )

    def confirm_calculated_gap(self, name: str) -> None:
        self._driver.confirm_calculated_cells(name, DerivedValueCells((), {}))

    def confirm_calculated_not_a_number(self, name: str) -> None:
        self._driver.confirm_calculated_total(name, math.nan)

    def confirm_calculated_unit(self, name: str, unit: str) -> None:
        self._driver.confirm_calculated_unit(name, unit)

    def confirm_calculated_is_calliope_capacity_factor(
        self, name: str, component: str, tech: str
    ) -> None:
        self._driver.confirm_calculated_is_output(
            name, component, ("Tech", tech, _CALLIOPE_CAPACITY_FACTOR)
        )

    def confirm_calculated_is_objective(self, name: str) -> None:
        self._driver.confirm_calculated_is_objective(name)

    def confirm_measure_group_names(
        self, measure: str, narrowing: str, key: str, over_time: bool, groups: str
    ) -> None:
        """``narrowing`` is the modeller's words, as ``at node "region1"``, or empty."""
        self._driver.confirm_measure_group_names(
            measure,
            _parse_calliope_narrowing(narrowing),
            key,
            parse_names(groups),
            over_time=over_time,
        )

    def confirm_calculated_problem(self, name: str, position: int, end: int, message: str) -> None:
        self._driver.confirm_calculated_problem(
            name, ExpressionProblem("error", message, position, end)
        )

    def confirm_calculated_names(self, names: str) -> None:
        self._driver.confirm_calculated_names(parse_names(names))

    def confirm_calculated_over_each_snapshot(self) -> None:
        self._driver.confirm_calculated_snapshots(self._root.network.snapshots)

    def confirm_calculated_at_current_version(self) -> None:
        self._driver.confirm_calculated_at_current_version()

    def confirm_calculation_refused_as_unsolved(self) -> None:
        self._driver.confirm_calculation_refused_as_unsolved()

    def confirm_idle_snapshots(self, generator: str, count: int) -> None:
        self._driver.confirm_idle_snapshots(generator, count)

    def confirm_link_delay(self, link: str, snapshots: int) -> None:
        self._driver.confirm_link_delay(link, snapshots)

    def confirm_solve_refused(self, weighting: str, position: int) -> None:
        if not 1 <= position <= len(self._snapshots):
            raise ValueError(
                f"the scenario's network has {len(self._snapshots)} snapshots, not a "
                f"snapshot {position}"
            )
        index = position - 1
        self._driver.confirm_solve_refused(f"{weighting}[{index}]", self._snapshots[index])

    def _read_weights(self, weighting: str) -> list[float]:
        """``weighting`` is the modeller's words, as ``generators weighting``."""
        network = self._root.network
        if weighting in _SNAPSHOT_WEIGHTINGS:
            return network.read_weighting(_SNAPSHOT_WEIGHTINGS[weighting])
        if weighting == _UNWEIGHTED:
            return [1.0] * network.count_snapshots()
        raise ValueError(f"{weighting!r} names no weighting")


def _get_solver_params(framework: str) -> Mapping[str, JsonValue]:
    """A framework name is matched whatever its case, as Conductor matches it."""
    for name, params in _SOLVER_BY_FRAMEWORK.items():
        if name.casefold() == framework.casefold():
            return params
    raise ValueError(f"{framework!r} names no framework the run DSL solves")


def _build_solve_params(options: Sequence[tuple[str, JsonValue]]) -> dict[str, JsonValue]:
    params: dict[str, JsonValue] = {}
    for path, value in options:
        *parents, name = path.split(".")
        held = params
        for parent in parents:
            inner = held.setdefault(parent, {})
            if not isinstance(inner, dict):
                raise ValueError(f"solve option {parent!r} holds {inner!r}, not options")
            held = inner
        held[name] = value
    return params


def _parse_rows(table: Sequence[Sequence[str]]) -> list[dict[str, str]]:
    header, *rows = table
    return [dict(zip(header, row, strict=True)) for row in rows]


def _parse_number(written: str) -> float | None:
    """An empty cell is no number."""
    return None if written == "" else float(written)


def _parse_line_count(count: str) -> int | None:
    if count == "a":
        return None
    if count == "no":
        return 0
    return int(count)


def _parse_keys(keys: str) -> tuple[str, ...]:
    return tuple(keys.split(" and "))


def _parse_calliope_narrowing(narrowing: str) -> Mapping[str, str]:
    if not narrowing:
        return {}
    if narrowing == "of the tech nodes":
        return {"component_type": "TechNode"}
    found = _CALLIOPE_NARROWING.fullmatch(narrowing)
    if found is None:
        raise ValueError(f"{narrowing!r} names no narrowing the run DSL reads")
    return {_CALLIOPE_NARROWING_KEYS[found["word"]]: found["label"]}


def _parse_narrowing(narrowing: str) -> Mapping[str, str]:
    if narrowing in _NARROWINGS:
        return _NARROWINGS[narrowing]
    carrier = _CARRIER.fullmatch(narrowing)
    if carrier is None:
        raise ValueError(f"{narrowing!r} names no components a measure is narrowed to")
    return {"carrier": carrier["carrier"]}


def _parse_groups(
    measure: str, group_by: Sequence[str], table: Sequence[Sequence[str]]
) -> dict[tuple[str, ...], str]:
    header, *rows = table
    if list(header) != [*group_by, measure]:
        raise ValueError(f"expected the columns {[*group_by, measure]}, found {list(header)}")
    return {tuple(row[:-1]): row[-1] for row in rows}


def _get_reference(template: str) -> Reference:
    return TEMPLATES[template].reference


def _build_selection(component_type: str, name: str) -> str:
    return f'{component_type}["{name}"]'


def _build_relative(expression: str, component: str) -> str:
    """``expression`` is written relative to ``component``: ``sum(supply * bus.marginal_price)``
    of generator "wind" reads ``supply(Generator["wind"])`` and
    ``Generator["wind"].bus.marginal_price``."""
    selection = _build_selection(*_parse_component(component))

    def build_term(found: re.Match[str]) -> str:
        term = found[0]
        if term in _OVER_WORDS:
            return term
        return f"{term}({selection})" if term in _RESULTS else f"{selection}.{term}"

    return _TERM.sub(build_term, expression)


def _parse_component(component: str) -> tuple[str, str]:
    """``component`` is the modeller's words, as ``generator "gas"``."""
    parsed = _COMPONENT.fullmatch(component)
    if parsed is None or parsed["component_type"] not in _COMPONENT_TYPES:
        raise ValueError(f"{component!r} names no component")
    return _COMPONENT_TYPES[parsed["component_type"]], parsed["name"]
