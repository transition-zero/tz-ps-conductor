"""Compute the PyPSA reference values of the acceptance templates, with PyPSA alone.

Each `BuiltTemplate` in `tests/acceptance/dsl/templates.py` is built with `Network.add`,
its weightings set on `n.snapshot_weightings`, and solved with HiGHS and its own solve
options. Every value the template records is computed again under the key it is recorded
under, from PyPSA 1.4.0's `n.statistics` with `round=0` and `drop_zero=False`, weighted per
decision 6 of `docs/specs/2026-11-06-snapshot-weightings-design.md`. Nothing here uses
Conductor.

    uv run python -m ci_scripts.compute_template_references          # print them
    uv run python -m ci_scripts.compute_template_references --check  # compare with the recorded
"""

from __future__ import annotations

import argparse
import logging
import math
import sys
from collections.abc import Callable, Mapping
from dataclasses import fields
from pathlib import Path
from typing import TYPE_CHECKING, Any

import pandas as pd
import pypsa

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tests.acceptance.drivers.solved_values import TOLERANCE  # noqa: E402
from tests.acceptance.dsl.templates import (  # noqa: E402
    TEMPLATES,
    BuiltTemplate,
    Reference,
    build_snapshots,
)

if TYPE_CHECKING:
    from collections.abc import Sequence

_STATISTICS = {"round": 0, "drop_zero": False, "groupby": False}
_OBJECTIVE_COST_TYPES = (
    "marginal_cost",
    "marginal_cost_quadratic",
    "marginal_cost_storage",
    "spill_cost",
    "stand_by_cost",
)
_ONCE_COST_TYPES = ("start_up_cost", "shut_down_cost")
_WEIGHTING_OF_MEASURE = {"supply": "generators", "withdrawal": "generators", "revenue": "objective"}

Constraints = tuple[str, ...]


def _constrain_wind_share(network: pypsa.Network, snapshots: pd.Index) -> None:
    weights = network.snapshot_weightings.generators
    wind = network.generators.index[network.generators.carrier == "wind"]
    supplied = network.model["Generator-p"].loc[snapshots, wind] * weights.loc[snapshots]
    demanded = float(
        (network.get_switchable_as_dense("Load", "p_set").mul(weights, axis=0)).sum().sum()
    )
    network.model.add_constraints(supplied.sum() >= 0.3 * demanded, name="wind share")


_CONSTRAINTS: Mapping[str, Callable[[pypsa.Network, pd.Index], None]] = {
    "wind share": _constrain_wind_share,
}


def build_network(template: BuiltTemplate) -> pypsa.Network:
    network = pypsa.Network()
    network.set_snapshots(
        pd.to_datetime(build_snapshots(template.snapshots, template.spacing_hours))
    )
    for component in template.components:
        network.add(component.component_type, component.name, **component.attributes)
    for name, values in template.expand_weightings().items():
        network.snapshot_weightings[name] = values
    return network


def solve(template: BuiltTemplate, constraints: Constraints) -> pypsa.Network:
    network = build_network(template)

    def add_constraints(n: pypsa.Network, snapshots: pd.Index) -> None:
        for name in constraints:
            _CONSTRAINTS[name](n, snapshots)

    params = dict(template.solve_params)
    if (algorithm := params.pop("algorithm", None)) is not None:
        params["solver_options"] = {"solver": algorithm}
    status, _ = network.optimize(
        solver_name="highs",
        extra_functionality=add_constraints,
        include_objective_constant=False,
        log_to_console=False,
        **params,
    )
    if status != "ok":
        raise RuntimeError(f"PyPSA did not solve the template with constraints {constraints}")
    return network


def _per_snapshot(
    network: pypsa.Network, measure: str, component_type: str, name: str
) -> tuple[float, ...]:
    statistics = network.statistics
    weightings = network.snapshot_weightings
    call = getattr(statistics, measure)
    if measure == "opex":
        total = pd.Series(0.0, index=weightings.index)
        for cost_type in (*_OBJECTIVE_COST_TYPES, *_ONCE_COST_TYPES):
            frame = call(cost_types=[cost_type], groupby_time=False, **_STATISTICS)
            if (component_type, name) in frame.index:
                weights = 1.0 if cost_type in _ONCE_COST_TYPES else weightings.objective
                total = total + frame.loc[(component_type, name)] * weights
        return tuple(float(value) for value in total)
    frame = call(groupby_time=False, **_STATISTICS)
    series = frame.loc[(component_type, name)] * weightings[_WEIGHTING_OF_MEASURE[measure]]
    return tuple(float(value) for value in series)


def _measure_mean(network: pypsa.Network, measure: str, component_type: str, name: str) -> float:
    frame = getattr(network.statistics, measure)(groupby_time="mean", **_STATISTICS)
    return float(frame.loc[(component_type, name)])


def _derived(
    network: pypsa.Network, expression: str, component_type: str, name: str
) -> tuple[float, ...]:
    statistics = network.statistics
    if expression == "capacity_factor":
        return (float(statistics.capacity_factor(**_STATISTICS).loc[(component_type, name)]),)
    if expression == "curtailment":
        frame = statistics.curtailment(groupby_time=False, **_STATISTICS)
        series = frame.loc[(component_type, name)] * network.snapshot_weightings.generators
        return tuple(float(value) for value in series)
    weighting = {"mean(marginal_price)": "time", "load_weighted_price": "load"}[expression]
    return (float(statistics.prices(weighting=weighting, round=0, drop_zero=False).loc[name]),)


def compute_reference(template: BuiltTemplate) -> Reference:
    recorded = template.reference
    if recorded == Reference():
        return recorded
    solved: dict[Constraints, pypsa.Network] = {}

    def solution(constraints: Constraints) -> pypsa.Network:
        if constraints not in solved:
            solved[constraints] = solve(template, constraints)
        return solved[constraints]

    base = solution(())
    return Reference(
        objective=None if recorded.objective is None else float(base.objective),
        prices={
            bus: tuple(
                float(v)
                for v in base.statistics.prices(groupby_time=False, round=0, drop_zero=False).loc[
                    bus
                ]
            )
            for bus in recorded.prices
        },
        measures={key: _per_snapshot(base, *key) for key in recorded.measures},
        constrained_objectives={
            constraints: float(solution(constraints).objective)
            for constraints in recorded.constrained_objectives
        },
        derived_values={key: _derived(base, *key) for key in recorded.derived_values},
        measure_means={
            key: _measure_mean(solution(key[0]), *key[1:]) for key in recorded.measure_means
        },
    )


def _agree(found: Any, expected: Any) -> bool:
    if isinstance(expected, tuple):
        return len(found) == len(expected) and all(
            _agree(f, e) for f, e in zip(found, expected, strict=True)
        )
    return math.isclose(found, expected, rel_tol=TOLERANCE, abs_tol=TOLERANCE)


def list_differences(template: BuiltTemplate) -> list[str]:
    computed = compute_reference(template)
    differences: list[str] = []
    for field in fields(Reference):
        recorded = getattr(template.reference, field.name)
        found = getattr(computed, field.name)
        if field.name == "objective":
            pairs: Mapping[Any, Any] = {} if recorded is None else {"objective": recorded}
            found = {"objective": found}
        else:
            pairs = recorded
        for key, expected in pairs.items():
            if not _agree(found[key], expected):
                differences.append(
                    f"{field.name} {key!r}: recorded {expected!r}, computed {found[key]!r}"
                )
    return differences


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--check", action="store_true", help="fail on a recorded value that differs"
    )
    arguments = parser.parse_args(argv)
    logging.disable(logging.WARNING)

    failed = False
    for name, template in TEMPLATES.items():
        if not isinstance(template, BuiltTemplate):
            continue
        if arguments.check:
            for difference in list_differences(template):
                failed = True
                print(f"{name}: {difference}", file=sys.stderr)
        else:
            print(f"{name}: {compute_reference(template)!r}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
