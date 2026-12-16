from __future__ import annotations

import re
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import pypsa
import pytest
import xarray as xr
from pytest_bdd import given, parsers, then, when
from tz_ps_models import (
    InvalidDimensionsError,
    InvalidNetworkFileError,
    NetworkExport,
    NetworkStatus,
)
from tz_ps_pypsa.stochastic_scenarios import find_scenario_member
from tz_ps_runner import JobStatus

from tests.steps.network_dimensions import ScenariosContext
from tests.steps.pypsa_stochastic_solve import StochasticSolveContext
from tests.support.held_values import normalise_held_value
from tests.support.valley_network import (
    DRY,
    WET,
    build_valley,
    build_valley_with_investment_periods,
    solve_in_pypsa,
)
from tests.support.waits import wait_until
from tz_ps_conductor import Network, Project
from tz_ps_conductor.dependencies import build_network_exports

_PYPSA_NETCDF = "pypsa-netcdf"
_ERRORS: dict[str, type[Exception]] = {
    "InvalidDimensionsError": InvalidDimensionsError,
    "InvalidNetworkFileError": InvalidNetworkFileError,
}
_THREE_SCENARIOS = (
    r'"(?P<first>[^"]+)" at (?P<first_weight>[\d.]+), "(?P<second>[^"]+)" at '
    r'(?P<second_weight>[\d.]+) and "(?P<third>[^"]+)" at (?P<third_weight>[\d.]+)$'
)


@dataclass
class StochasticFileContext:
    project_name: str = ""
    path: Path | None = None
    exported_path: Path | None = None
    exported: NetworkExport | None = None
    errors: list[Exception] = field(default_factory=list)
    solved_objective: float | None = None


@dataclass
class _NoExecutor:
    """The export runs on the shared runtime; nothing is dispatched from here."""

    def submit_export(self, export_id: str) -> None:
        return None

    def cancel_export(self, export_id: str) -> None:
        return None


@pytest.fixture
def stochastic_file_context() -> StochasticFileContext:
    return StochasticFileContext()


def _held_series(value: object) -> np.ndarray:
    assert isinstance(value, np.ndarray), value
    return value


def _path_of(context: StochasticFileContext) -> Path:
    assert context.path is not None
    return context.path


def _read_first_file(context: StochasticFileContext) -> pypsa.Network:
    return pypsa.Network(str(_path_of(context)))


def _read_exported_file(context: StochasticFileContext) -> pypsa.Network:
    assert context.exported_path is not None, context.exported
    return pypsa.Network(str(context.exported_path))


def _stored(project: str, network: str) -> Network:
    return Project.get(project).get_network(network)


def _write(context: StochasticFileContext, network: pypsa.Network, tmp_path: Path) -> None:
    context.path = tmp_path / "written-by-pypsa.nc"
    network.export_to_netcdf(str(context.path))


def _export(context: StochasticFileContext, network: Network, tmp_path: Path) -> None:
    submitted = network.export(_PYPSA_NETCDF)
    exports = build_network_exports(_NoExecutor())
    wait_until(lambda: exports.get(submitted.export_id).outcome is not None, "the export to end")
    context.exported = exports.get(submitted.export_id)
    outcome = context.exported.outcome
    if outcome is None or outcome.file_key is None:
        return
    context.exported_path = tmp_path / "exported.nc"
    _, source = exports.open_file(submitted.export_id)
    with source, context.exported_path.open("wb") as target:
        shutil.copyfileobj(source, target)


@given("a file PyPSA wrote of the valley network")
def stochastic_file_given_the_valley(
    stochastic_file_context: StochasticFileContext, tmp_path: Path
) -> None:
    _write(stochastic_file_context, build_valley(), tmp_path)


@given("a file PyPSA wrote of the valley network it solved")
def stochastic_file_given_the_solved_valley(
    stochastic_file_context: StochasticFileContext, tmp_path: Path
) -> None:
    _write(stochastic_file_context, solve_in_pypsa(build_valley()), tmp_path)


@given(
    parsers.re(
        r"a file PyPSA wrote of the valley network with the stochastic scenarios "
        + _THREE_SCENARIOS
    )
)
def stochastic_file_given_three_scenarios(
    stochastic_file_context: StochasticFileContext,
    tmp_path: Path,
    first: str,
    first_weight: str,
    second: str,
    second_weight: str,
    third: str,
    third_weight: str,
) -> None:
    weights = {
        first: float(first_weight),
        second: float(second_weight),
        third: float(third_weight),
    }
    _write(stochastic_file_context, build_valley(weights), tmp_path)


@given(
    parsers.parse(
        'a file PyPSA wrote of the valley network with the stochastic scenarios "low", "high", '
        '"mid" and "base" at 0.25 each, where "{first}" and "{second}" differ'
    )
)
def stochastic_file_given_four_scenarios(
    stochastic_file_context: StochasticFileContext, tmp_path: Path, first: str, second: str
) -> None:
    weights = dict.fromkeys(("low", "high", "mid", "base"), 0.25)
    _write(stochastic_file_context, build_valley(weights, (first, second)), tmp_path)


@given(parsers.parse("a file of the valley network whose weights are {first:g} and {second:g}"))
def stochastic_file_given_weights(
    stochastic_file_context: StochasticFileContext, tmp_path: Path, first: float, second: float
) -> None:
    # PyPSA refuses such weights in set_scenarios, so they are written over its file.
    _write(stochastic_file_context, build_valley(), tmp_path)
    path = _path_of(stochastic_file_context)
    with xr.open_dataset(path) as dataset:
        loaded = dataset.load()
    loaded["scenario_weight"] = ("scenario", np.array([first, second]))
    stochastic_file_context.path = tmp_path / "weights-written-over.nc"
    loaded.to_netcdf(stochastic_file_context.path)


@given("a file PyPSA wrote with stochastic scenarios and investment periods")
def stochastic_file_given_investment_periods(
    stochastic_file_context: StochasticFileContext, tmp_path: Path
) -> None:
    _write(stochastic_file_context, build_valley_with_investment_periods(), tmp_path)


@given(
    parsers.parse(
        'a file PyPSA wrote of the valley network whose peaker is at bus "{bus}" in "Année Sèche"'
    )
)
def stochastic_file_given_a_text_difference(
    stochastic_file_context: StochasticFileContext, tmp_path: Path, bus: str
) -> None:
    network = build_valley()
    network.generators.loc[(DRY, "peaker"), "bus"] = bus
    _write(stochastic_file_context, network, tmp_path)


@given(
    parsers.parse(
        "a file PyPSA wrote of the valley network whose wind has a p_nom_max of {limit:g} and "
        'a ramp_limit_up of {ramp:g} in "Wet Year 2031" alone'
    )
)
def stochastic_file_given_numbers_in_the_first_scenario(
    stochastic_file_context: StochasticFileContext, tmp_path: Path, limit: float, ramp: float
) -> None:
    network = build_valley()
    network.generators.loc[(WET, "wind"), "p_nom_max"] = limit
    network.generators.loc[(WET, "wind"), "ramp_limit_up"] = ramp
    _write(stochastic_file_context, network, tmp_path)


@given(parsers.parse('the gas price Generator "{name}" has a curve for its marginal_cost'))
def stochastic_file_given_a_curve(scenarios_context: ScenariosContext, name: str) -> None:
    assert scenarios_context.network is not None
    handle = scenarios_context.network.get_component_handle("Generator", name)
    # A curve is scaled by p_nom, so the capacity is fixed.
    handle.set(p_nom_extendable=False, p_nom=2.0)
    handle.set_curve(marginal_cost={0.0: 0.0, 1.0: 50.0})


@given(parsers.parse('the file is imported into "{project}" as network "{name}"'))
@when(parsers.parse('the file is imported into "{project}" as network "{name}"'))
def stochastic_file_when_imported(
    stochastic_file_context: StochasticFileContext, project: str, name: str
) -> None:
    _import(stochastic_file_context, _path_of(stochastic_file_context), project, name)


@when(parsers.parse('the exported file is imported into "{project}" as network "{name}"'))
def stochastic_file_when_the_export_is_imported(
    stochastic_file_context: StochasticFileContext, project: str, name: str
) -> None:
    assert stochastic_file_context.exported_path is not None, stochastic_file_context.exported
    _import(stochastic_file_context, stochastic_file_context.exported_path, project, name)


def _import(context: StochasticFileContext, path: Path, project: str, name: str) -> None:
    context.project_name = project
    try:
        Project.get(project).import_network(
            name, path, file_format=_PYPSA_NETCDF, title="Imported", import_id=f"import-{name}"
        )
    except Exception as error:  # noqa: BLE001 - the refusal is what a scenario asserts
        context.errors.append(error)
        return
    _assert_every_member_is_of_a_label(_stored(project, name))


def _assert_every_member_is_of_a_label(network: Network) -> None:
    keys = {label.key for dimension in network.dimensions for label in dimension.labels}
    for component in network.components:
        for parameter in component.parameters:
            if "[" not in parameter.attribute:
                continue
            member = find_scenario_member(parameter.attribute)
            assert member is not None and member.key in keys, (
                component.name,
                parameter.attribute,
            )
        # An import sets a member as a parameter alone, so no other holder has one.
        for name in (*component.metadata, *component.unmapped):
            assert "[" not in name, (component.name, name)


@when(parsers.parse('the stored network "{name}" is solved'))
def stochastic_file_when_solved(
    stochastic_file_context: StochasticFileContext,
    stochastic_solve_context: StochasticSolveContext,
    name: str,
) -> None:
    assert not stochastic_file_context.errors, stochastic_file_context.errors
    network = _stored(stochastic_file_context.project_name, name)
    run = network.solve()
    wait_until(lambda: run.find_outcome() is not None, "the solve's outcome")
    stochastic_solve_context.run = run
    assert run.get_status() is JobStatus.SUCCEEDED, run.find_outcome()
    stochastic_solve_context.solved = network.get_results()


@given(parsers.parse('the stored network "{name}" is exported to a PyPSA file'))
@when(parsers.parse('the stored network "{name}" is exported to a PyPSA file'))
def stochastic_file_when_exported(
    scenarios_context: ScenariosContext,
    stochastic_file_context: StochasticFileContext,
    tmp_path: Path,
    name: str,
) -> None:
    assert not stochastic_file_context.errors, stochastic_file_context.errors
    project = stochastic_file_context.project_name or scenarios_context.project_name
    stochastic_file_context.project_name = project
    _export(stochastic_file_context, _stored(project, name), tmp_path)


@when("the solved network is exported to a PyPSA file")
def stochastic_file_when_the_solved_network_is_exported(
    stochastic_file_context: StochasticFileContext,
    stochastic_solve_context: StochasticSolveContext,
    tmp_path: Path,
) -> None:
    solved = stochastic_solve_context.solved
    assert solved is not None
    stochastic_file_context.solved_objective = solved.objective
    _export(stochastic_file_context, solved, tmp_path)


@then(
    parsers.re(
        r'the stored network "(?P<name>[^"]+)" holds the labels "(?P<first_key>[^"]+)" named '
        r'"(?P<first>[^"]+)" at (?P<first_weight>[\d.]+) and "(?P<second_key>[^"]+)" named '
        r'"(?P<second>[^"]+)" at (?P<second_weight>[\d.]+)$'
    )
)
def stochastic_file_then_the_labels(
    stochastic_file_context: StochasticFileContext,
    name: str,
    first_key: str,
    first: str,
    first_weight: str,
    second_key: str,
    second: str,
    second_weight: str,
) -> None:
    assert not stochastic_file_context.errors, stochastic_file_context.errors
    (dimension,) = _stored(stochastic_file_context.project_name, name).dimensions
    assert dimension.name == "scenario"
    assert [(label.key, label.name) for label in dimension.labels] == [
        (first_key, first),
        (second_key, second),
    ]
    assert dimension.data == {"weight": (float(first_weight), float(second_weight))}


@then(parsers.re(r'the stored network "(?P<name>[^"]+)" holds the label keys (?P<keys>.+)$'))
def stochastic_file_then_the_keys(
    stochastic_file_context: StochasticFileContext, name: str, keys: str
) -> None:
    assert not stochastic_file_context.errors, stochastic_file_context.errors
    (dimension,) = _stored(stochastic_file_context.project_name, name).dimensions
    assert [label.key for label in dimension.labels] == re.findall(r'"([^"]*)"', keys)


@then(
    parsers.re(
        r'the stored "(?P<network>[^"]+)" (?P<component_type>\w+) "(?P<name>[^"]+)" reads '
        r"(?P<attribute>\S+) as (?P<expected>.+)$"
    )
)
def stochastic_file_then_a_component_reads(
    stochastic_file_context: StochasticFileContext,
    network: str,
    component_type: str,
    name: str,
    attribute: str,
    expected: str,
) -> None:
    assert not stochastic_file_context.errors, stochastic_file_context.errors
    component = _stored(stochastic_file_context.project_name, network).find_component(
        component_type, name
    )
    assert component is not None
    held = normalise_held_value(component.find_value(attribute))
    assert held == eval(expected)  # noqa: S307 - text from the feature file


@then(
    parsers.re(
        r'the stored "(?P<network>[^"]+)" (?P<component_type>\w+) "(?P<name>[^"]+)" holds only '
        r"the parameters (?P<names>.+)$"
    )
)
def stochastic_file_then_the_parameters(
    stochastic_file_context: StochasticFileContext,
    network: str,
    component_type: str,
    name: str,
    names: str,
) -> None:
    component = _stored(stochastic_file_context.project_name, network).find_component(
        component_type, name
    )
    assert component is not None
    assert sorted(parameter.attribute for parameter in component.parameters) == re.findall(
        r'"([^"]*)"', names
    )


@then(
    parsers.parse(
        'the stored "{network}" {component_type} "{name}" holds the constant member '
        "{attribute} equal to {expected}"
    )
)
def stochastic_file_then_a_constant_member(
    stochastic_file_context: StochasticFileContext,
    network: str,
    component_type: str,
    name: str,
    attribute: str,
    expected: str,
) -> None:
    component = _stored(stochastic_file_context.project_name, network).find_component(
        component_type, name
    )
    assert component is not None
    held = component.find_value(attribute)
    assert isinstance(held, float), held
    np.testing.assert_equal(held, float(expected))


@then(parsers.parse('the stored network "{name}" holds {count:d} members'))
def stochastic_file_then_the_member_count(
    stochastic_file_context: StochasticFileContext, name: str, count: int
) -> None:
    members = [
        (component.name, parameter.attribute)
        for component in _stored(stochastic_file_context.project_name, name).components
        for parameter in component.parameters
        if "[" in parameter.attribute
    ]
    assert len(members) == count, members


@then("the stochastic solve succeeds with the objective PyPSA gives the file")
def stochastic_file_then_pypsas_objective(
    stochastic_file_context: StochasticFileContext,
    stochastic_solve_context: StochasticSolveContext,
) -> None:
    reference = solve_in_pypsa(_read_first_file(stochastic_file_context))
    assert stochastic_solve_context.solved is not None
    assert stochastic_solve_context.solved.objective == pytest.approx(reference.objective, rel=1e-6)


@then(
    parsers.parse(
        'the stored network "{name}" holds the results of a successful solve with the '
        "file's objective"
    )
)
def stochastic_file_then_results(stochastic_file_context: StochasticFileContext, name: str) -> None:
    assert not stochastic_file_context.errors, stochastic_file_context.errors
    stored = _stored(stochastic_file_context.project_name, name)
    assert stored.model.status is NetworkStatus.SUCCEEDED
    assert stored.objective == pytest.approx(_read_first_file(stochastic_file_context).objective)


@then(
    parsers.parse(
        'the stored "{network}" Generator "{name}" holds PyPSA\'s p_nom_opt and p in '
        '"{scenario}" as members of "{key}"'
    )
)
def stochastic_file_then_result_members(
    stochastic_file_context: StochasticFileContext,
    network: str,
    name: str,
    scenario: str,
    key: str,
) -> None:
    file = _read_first_file(stochastic_file_context)
    component = _stored(stochastic_file_context.project_name, network).find_component(
        "Generator", name
    )
    assert component is not None
    assert component.find_value(f"p_nom_opt[scenario={key}]") == pytest.approx(
        file.generators.p_nom_opt[(scenario, name)]
    )
    np.testing.assert_allclose(
        _held_series(component.find_value(f"p[scenario={key}]")),
        file.generators_t.p[(scenario, name)].to_numpy(),
    )


def _assert_equal_frames(written: pypsa.Network, expected: pypsa.Network) -> None:
    """Every number and series the two hold for a component, matched by stochastic
    scenario and name."""
    for component_type in ("Bus", "Link", "Load", "Generator"):
        held, wanted = written.components[component_type], expected.components[component_type]
        numbers = wanted.static.select_dtypes("number").columns
        pd.testing.assert_frame_equal(
            held.static.reindex(wanted.static.index)[numbers],
            wanted.static[numbers],
            check_dtype=False,
            check_names=False,
        )
        for attribute, frame in wanted.dynamic.items():
            if frame.empty:
                assert held.dynamic[attribute].empty, (component_type, attribute)
                continue
            pd.testing.assert_frame_equal(
                held.dynamic[attribute].reindex(columns=frame.columns),
                frame,
                check_dtype=False,
                check_names=False,
                check_freq=False,
            )


@then(
    "PyPSA reads the exported file with the stochastic scenarios, weights and values of the "
    "first file"
)
def stochastic_file_then_the_export_equals_the_file(
    stochastic_file_context: StochasticFileContext,
) -> None:
    exported = _read_exported_file(stochastic_file_context)
    first = _read_first_file(stochastic_file_context)
    assert (
        exported.scenario_weightings["weight"].to_dict()
        == first.scenario_weightings["weight"].to_dict()
    )
    _assert_equal_frames(exported, first)


@then("PyPSA reads the exported file with the objective of the first file")
def stochastic_file_then_the_export_holds_the_objective(
    stochastic_file_context: StochasticFileContext,
) -> None:
    assert _read_exported_file(stochastic_file_context).objective == pytest.approx(
        _read_first_file(stochastic_file_context).objective
    )


@then(
    parsers.parse(
        'PyPSA reads the exported file with the stochastic scenarios "{first}" at '
        '{first_weight:g} and "{second}" at {second_weight:g}'
    )
)
def stochastic_file_then_the_export_holds_scenarios(
    stochastic_file_context: StochasticFileContext,
    first: str,
    first_weight: float,
    second: str,
    second_weight: float,
) -> None:
    exported = _read_exported_file(stochastic_file_context)
    assert exported.scenario_weightings["weight"].to_dict() == {
        first: first_weight,
        second: second_weight,
    }


@then(
    parsers.re(
        r'in the exported file the (?P<component_type>\w+) "(?P<name>[^"]+)" has an? '
        r'(?P<attribute>\w+) of (?P<first_value>.+) in "(?P<first>[^"]+)" and '
        r'(?P<second_value>.+) in "(?P<second>[^"]+)"$'
    )
)
def stochastic_file_then_the_export_holds_a_value(
    stochastic_file_context: StochasticFileContext,
    component_type: str,
    name: str,
    attribute: str,
    first_value: str,
    first: str,
    second_value: str,
    second: str,
) -> None:
    held = _read_exported_file(stochastic_file_context).components[component_type]
    for scenario, text in ((first, first_value), (second, second_value)):
        expected: Any = eval(text)  # noqa: S307 - text from the feature file
        if isinstance(expected, list):
            assert held.dynamic[attribute][(scenario, name)].tolist() == expected
        else:
            assert held.static.at[(scenario, name), attribute] == expected


@then(
    parsers.parse(
        'the exported file holds the solved network\'s p_nom_opt and p of Generator "{name}" '
        'in "{first}" as "{first_key}" and "{second}" as "{second_key}"'
    )
)
def stochastic_file_then_the_export_holds_results(
    stochastic_file_context: StochasticFileContext,
    stochastic_solve_context: StochasticSolveContext,
    name: str,
    first: str,
    first_key: str,
    second: str,
    second_key: str,
) -> None:
    exported = _read_exported_file(stochastic_file_context)
    assert stochastic_solve_context.solved is not None
    component = stochastic_solve_context.solved.find_component("Generator", name)
    assert component is not None
    for scenario, key in ((first, first_key), (second, second_key)):
        assert exported.generators.p_nom_opt[(scenario, name)] == pytest.approx(
            component.find_value(f"p_nom_opt[scenario={key}]")
        )
        np.testing.assert_allclose(
            exported.generators_t.p[(scenario, name)].to_numpy(),
            _held_series(component.find_value(f"p[scenario={key}]")),
        )


@then(
    parsers.parse(
        "the exported file imports again with the solved network's {attribute} of "
        '{component_type} "{name}" in "{first_key}" as "{first}" and "{second_key}" as "{second}"'
    )
)
def stochastic_file_then_the_export_imports_with_results(
    stochastic_file_context: StochasticFileContext,
    stochastic_solve_context: StochasticSolveContext,
    attribute: str,
    component_type: str,
    name: str,
    first_key: str,
    first: str,
    second_key: str,
    second: str,
) -> None:
    assert stochastic_file_context.exported_path is not None
    again = Network.load_network_file("PyPSA", stochastic_file_context.exported_path)
    assert stochastic_solve_context.solved is not None
    solved = stochastic_solve_context.solved.find_component(component_type, name)
    imported = again.find_component(component_type, name)
    assert solved is not None and imported is not None
    for key_again, key in ((first_key, first), (second_key, second)):
        np.testing.assert_allclose(
            _held_series(imported.find_value(f"{attribute}[scenario={key_again}]")),
            _held_series(solved.find_value(f"{attribute}[scenario={key}]")),
        )


@then("PyPSA solves the exported file to the solved network's objective")
def stochastic_file_then_pypsa_solves_the_export(
    stochastic_file_context: StochasticFileContext,
) -> None:
    solved = solve_in_pypsa(_read_exported_file(stochastic_file_context))
    assert solved.objective == pytest.approx(stochastic_file_context.solved_objective, rel=1e-6)


@then(parsers.re(r"the file import is refused with (?P<error_name>\w+) naming (?P<names>.+)$"))
def stochastic_file_then_refused(
    stochastic_file_context: StochasticFileContext, error_name: str, names: str
) -> None:
    assert len(stochastic_file_context.errors) == 1, stochastic_file_context.errors
    error = stochastic_file_context.errors[0]
    assert type(error) is _ERRORS[error_name], repr(error)
    problems = getattr(error, "problems", ())
    located = " ".join(
        f"{getattr(problem, 'location', '')} {getattr(problem, 'message', problem)}"
        for problem in problems
    )
    text = f"{error} {getattr(error, 'refused', '')} {located}"
    for name in re.findall(r'"([^"]*)"', names):
        assert name in text, text


@then(parsers.parse('project "{project}" stores no network "{name}"'))
def stochastic_file_then_nothing_is_stored(project: str, name: str) -> None:
    assert name not in {held.name for held in Project.get(project).list_networks()}


@then(
    parsers.parse('the export fails as "{reason}" with a problem at "{location}" saying "{text}"')
)
def stochastic_file_then_the_export_fails(
    stochastic_file_context: StochasticFileContext, reason: str, location: str, text: str
) -> None:
    exported = stochastic_file_context.exported
    assert exported is not None and exported.outcome is not None
    outcome = exported.outcome
    assert outcome.failure_reason == reason, outcome
    (problem,) = outcome.problems
    assert problem.location == location, problem
    assert text in problem.message, problem
