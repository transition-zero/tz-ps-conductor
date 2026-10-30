"""Steps for the Sienna scenarios that solve with the runtime provisioned on this machine
and read the results back. They are tagged ``julia`` and skip where no runtime is
provisioned. One runs at a time across the test workers, because each holds a Julia
process of about 1.5 GB.
"""

from __future__ import annotations

import json
import math
import os
import re
import subprocess
import sys
import tempfile
from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from unittest import mock

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse import StorageConfig
from tz_ps_models import OBJECTIVE, SOLVE_TIME
from tz_ps_ports import SolverDependencies
from tz_ps_solver_sienna import SiennaSolver
from tz_ps_solver_sienna.container import IMAGE_PROJECT, MOUNT, ContainerRuntime
from tz_ps_solver_sienna.runtime import PROJECT as RUNTIME_PROJECT
from tz_ps_solver_sienna.runtime import Runtime, find_runtime
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

from tests.steps.sienna_networks import FRAMEWORK, NETWORK, PROJECT
from tests.steps.sienna_solve import SiennaSolveContext, configure, wait_for_the_outcome
from tests.support import sienna_fixtures as fixtures
from tests.support.sienna_files import C_SYS5, SiennaSystem, read_c_sys5
from tests.support.sienna_provisioned import NOT_PROVISIONED, report_no_runtime
from tz_ps_composer import Network, Project
from tz_ps_composer.dependencies import clear_dependencies, get_config, get_runner

# Read when the module is imported, before the autouse isolated_home fixture points HOME at
# an empty directory, which would hide Julia's default depot under the real home.
_PROVISIONED_HOME = Path.home()
_PROVISIONED_PATH = os.environ.get("PATH", "")
_PROVISIONED_DEPOT_PATH = os.environ.get("JULIA_DEPOT_PATH")
_LOCK = Path(tempfile.gettempdir()) / "tz-ps-composer-sienna-runtime.lock"
_DIRECT_SOLVE = Path(__file__).resolve().parents[1] / "support" / "sienna_direct_solve.jl"
_DIRECT_TIMEOUT_SECONDS = 900.0
_DIRECT_FLAGS = ("--startup-file=no", "--compiled-modules=existing", "--pkgimages=existing")
_RELATIVE = 1e-6
_ABSOLUTE = 1e-6
_DISPATCH = "active_power_dispatch"
_FLOW = "flow"
_DISPATCHABLE = ("ThermalStandard", "RenewableDispatch", "HydroDispatch")
_BRANCHES = ("Line", "TransformerCircuit")
_OUTPUTS = frozenset(
    {
        _DISPATCH,
        _FLOW,
        "unserved_power",
        "excess_power",
        "charge_power",
        "discharge_power",
        "energy_stored",
    }
)
_VERSION_KEYS = ("PowerSystems.jl version", "PowerOperationsModels.jl version")

Outputs = dict[tuple[str, str], dict[str, list[float]]]
"""Each output series by component type and attribute, then by component name."""


@dataclass
class SiennaResultsContext:
    scratch: Path
    document: Path | None = None
    """The document the network was imported from, which the direct solve reads too."""
    networks: dict[str, Network] = field(default_factory=dict)
    run_ids: dict[str, str] = field(default_factory=dict)
    use_slacks: bool = False
    direct: dict[str, Any] | None = None
    written: Path | None = None
    solved_version: str | None = None


@pytest.fixture
def sienna_results_context(tmp_path: Path) -> SiennaResultsContext:
    return SiennaResultsContext(scratch=tmp_path)


@pytest.fixture
def one_sienna_runtime_at_a_time() -> Iterator[None]:
    if sys.platform == "win32":
        yield
        return
    import fcntl

    with _LOCK.open("w") as held:
        fcntl.flock(held, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(held, fcntl.LOCK_UN)


def _find_provisioned_runtime() -> Runtime | None:
    return find_runtime(
        RUNTIME_PROJECT,
        path=_PROVISIONED_PATH,
        depot_path=_PROVISIONED_DEPOT_PATH,
        user_home=_PROVISIONED_HOME,
    )


def _find_provisioned_container() -> ContainerRuntime | None:
    """The pinned image, through the container CLI on the PATH the tests started with."""
    with mock.patch.dict(os.environ, {"PATH": _PROVISIONED_PATH}):
        return SiennaSolver(SolverDependencies(InMemoryObjectStore())).find_container_runtime()


def _build_provisioned_depot_path() -> str:
    """The depots ``find_runtime`` searched, named outright, so a runtime started under the
    scenario's home still finds the packages in the default depot of the real one."""
    named = [entry for entry in (_PROVISIONED_DEPOT_PATH or "").split(os.pathsep) if entry]
    return os.pathsep.join([*named, str(_PROVISIONED_HOME / ".julia")])


def _is_within_parity(value: float, reference: float) -> bool:
    return abs(value - reference) <= max(_RELATIVE * abs(reference), _ABSOLUTE)


def _import(path: Path, name: str = NETWORK) -> Network:
    if not Project.build_default_factory().has_project(PROJECT):
        Project.create(PROJECT)
    network = Network.load_network_file(FRAMEWORK, path, name=name)
    network.project_name = PROJECT
    network.save(title="import")
    return network


def _submit(context: SiennaSolveContext, network: Network, params: Mapping[str, Any]) -> str:
    run = network.solve(params=dict(params) or None)
    context.run_id = run.run_id
    wait_for_the_outcome(context)
    return run.run_id


def _read_solved(run_id: str, name: str = NETWORK) -> Network:
    output = get_runner().runs.get(run_id).output_version_id
    assert output is not None, f"run {run_id} wrote no version"
    return Project.get(PROJECT).get_network(name, version_id=output)


def _read_outputs(network: Network) -> Outputs:
    outputs: Outputs = {}
    for component in network.model.components:
        for parameter in component.parameters:
            if parameter.attribute in _OUTPUTS:
                key = (component.component_type, parameter.attribute)
                values = [float(value) for value in parameter.values]
                outputs.setdefault(key, {})[component.name] = values
    return outputs


def _read_series(network: Network, component_type: str, name: str, attribute: str) -> list[float]:
    held = _read_outputs(network).get((component_type, attribute), {})
    assert name in held, f"{component_type} {name!r} has no {attribute} series: {sorted(held)}"
    return held[name]


def _read_inputs(network: Network) -> dict[tuple[str, str, str], object]:
    return {
        (component.component_type, component.name, parameter.attribute): (
            parameter.value_kind,
            tuple(parameter.values),
        )
        for component in network.model.components
        for parameter in component.parameters
        if parameter.attribute not in _OUTPUTS
    }


def _solve_directly(document: Path, scratch: Path, *, use_slacks: bool) -> dict[str, Any]:
    # Not beside the document, which may be a committed fixture.
    output = scratch / "direct.json"
    slacks = "true" if use_slacks else "false"
    runtime = _find_provisioned_runtime()
    if runtime is not None:
        command = [
            str(runtime.julia),
            *_DIRECT_FLAGS,
            f"--project={RUNTIME_PROJECT}",
            str(_DIRECT_SOLVE),
            str(document),
            slacks,
            str(output),
        ]
    else:
        command = _build_direct_container_command(document, scratch, slacks)
    completed = subprocess.run(
        command,
        env={
            **os.environ,
            "HOME": str(_PROVISIONED_HOME),
            "JULIA_DEPOT_PATH": _build_provisioned_depot_path(),
        },
        capture_output=True,
        text=True,
        timeout=_DIRECT_TIMEOUT_SECONDS,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr[-4000:]
    loaded: dict[str, Any] = json.loads(output.read_text(encoding="utf-8"))
    return loaded


def _build_direct_container_command(document: Path, scratch: Path, slacks: str) -> list[str]:
    container = _find_provisioned_container()
    assert container is not None, NOT_PROVISIONED
    return [
        container.cli,
        "run",
        "--rm",
        "--init",
        "--pull=never",
        *container.build_user_mapping(),
        f"--volume={document.parent}:/sienna-document:ro",
        f"--volume={_DIRECT_SOLVE.parent}:/sienna-support:ro",
        f"--volume={scratch}:{MOUNT}",
        container.pins.reference,
        "julia",
        *_DIRECT_FLAGS,
        f"--project={IMAGE_PROJECT}",
        f"/sienna-support/{_DIRECT_SOLVE.name}",
        f"/sienna-document/{document.name}",
        slacks,
        f"{MOUNT}/direct.json",
    ]


def _read_held_run(context: SiennaSolveContext) -> Network:
    return _read_solved(context.held_run)


def _read_objective(network: Network) -> float:
    return float(network.model.metadata[OBJECTIVE])


def _assert_parity(solved: Mapping[str, list[float]], reference: Mapping[str, list[float]]) -> None:
    assert solved.keys() == reference.keys(), (sorted(solved), sorted(reference))
    for name, expected in reference.items():
        pairs = list(zip(solved[name], expected, strict=True))
        assert all(_is_within_parity(value, held) for value, held in pairs), (name, pairs)


def _collect_dispatch(outputs: Outputs) -> dict[str, list[float]]:
    return {
        name: values
        for (_, attribute), held in outputs.items()
        if attribute == _DISPATCH
        for name, values in held.items()
    }


# -- Given -------------------------------------------------------------------


@given("a Sienna solver runtime provisioned")
def _(one_sienna_runtime_at_a_time: None, monkeypatch: pytest.MonkeyPatch) -> None:
    """The solver finds the provisioned runtime as it would outside the test: a julia through
    PATH and JULIA_DEPOT_PATH, or else the pinned image through the container CLI on PATH."""
    if _find_provisioned_runtime() is None and _find_provisioned_container() is None:
        report_no_runtime()
    monkeypatch.setenv("PATH", _PROVISIONED_PATH)
    monkeypatch.setenv("JULIA_DEPOT_PATH", _build_provisioned_depot_path())


@given(parsers.parse("solve parameters with use_slacks {slacks}"))
def _(
    sienna_solve_context: SiennaSolveContext,
    sienna_results_context: SiennaResultsContext,
    slacks: str,
) -> None:
    sienna_results_context.use_slacks = slacks == "true"
    sienna_solve_context.params["use_slacks"] = sienna_results_context.use_slacks


@given(parsers.parse("solve parameters with time_limit {seconds:d}"))
def _(sienna_solve_context: SiennaSolveContext, seconds: int) -> None:
    sienna_solve_context.params["time_limit"] = seconds


def _given_a_system(
    sienna_solve_context: SiennaSolveContext,
    sienna_results_context: SiennaResultsContext,
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, str],
    directory: Path,
    system: SiennaSystem,
) -> None:
    configure(sienna_solve_context, monkeypatch, default_storage)
    sienna_results_context.document = system.write(directory, "system")
    sienna_solve_context.network = _import(sienna_results_context.document)


_SYSTEMS: dict[str, Callable[[], SiennaSystem]] = {
    "c_sys5": read_c_sys5,
    "c_sys5 with its loads at 1.6 times": lambda: fixtures.scale_loads(read_c_sys5(), 1.6),
    "the every-type fixture": fixtures.build_every_type_system,
    "the hourly storage fixture": lambda: fixtures.build_storage_system("PT1H"),
    "the 30-minute storage fixture": lambda: fixtures.build_storage_system("PT30M"),
    "the single-snapshot storage fixture": lambda: fixtures.build_storage_system(
        "PT1H", snapshots=1
    ),
    "the terminal-state fixture": fixtures.build_terminal_state_system,
    "the oversupply fixture": fixtures.build_oversupply_system,
    "the two-identical-generators fixture": fixtures.build_identical_generators_system,
    "c_sys5 with its thermal units on a 200 MVA component base": lambda: (
        fixtures.rebase_thermal_units(read_c_sys5(), 200.0)
    ),
    "c_sys5 carrying a dynamic inverter and a Deterministic forecast": lambda: (
        fixtures.add_carried_dynamics_and_forecast(read_c_sys5())
    ),
}


@given(
    parsers.re(
        f"(?P<system>{'|'.join(re.escape(name) for name in _SYSTEMS)}) imported and saved for "
        "a Sienna solve$"
    )
)
def _(
    sienna_solve_context: SiennaSolveContext,
    sienna_results_context: SiennaResultsContext,
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, str],
    tmp_path: Path,
    system: str,
) -> None:
    built = _SYSTEMS[system]()
    _given_a_system(
        sienna_solve_context,
        sienna_results_context,
        monkeypatch,
        default_storage,
        tmp_path / "document",
        built,
    )


@given(
    parsers.parse(
        "a constant 100 MW load and one thermal unit at 10 per MWh over 24 hours at "
        "{resolution}, imported and saved for a Sienna solve"
    )
)
def _(
    sienna_solve_context: SiennaSolveContext,
    sienna_results_context: SiennaResultsContext,
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, str],
    tmp_path: Path,
    resolution: str,
) -> None:
    built = fixtures.build_constant_load_system(resolution)
    _given_a_system(
        sienna_solve_context,
        sienna_results_context,
        monkeypatch,
        default_storage,
        tmp_path / "document",
        built,
    )


@given(
    parsers.parse(
        "a RenewableDispatch rated {capacity:d} MW whose max_active_power series is "
        "normalised and peaks at 0.8, imported and saved for a Sienna solve"
    )
)
def _(
    sienna_solve_context: SiennaSolveContext,
    sienna_results_context: SiennaResultsContext,
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, str],
    tmp_path: Path,
    capacity: int,
) -> None:
    built = fixtures.build_normalised_renewable_system(capacity)
    _given_a_system(
        sienna_solve_context,
        sienna_results_context,
        monkeypatch,
        default_storage,
        tmp_path / "document",
        built,
    )


@given(
    "c_sys5 imported twice for a Sienna solve, once from a document stating 50 Hz and once "
    "from one stating 60 Hz"
)
def _(
    sienna_solve_context: SiennaSolveContext,
    sienna_results_context: SiennaResultsContext,
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, str],
    tmp_path: Path,
) -> None:
    configure(sienna_solve_context, monkeypatch, default_storage)
    for frequency in (50, 60):
        system = read_c_sys5()
        system.document["frequency"] = float(frequency)
        path = system.write(tmp_path / f"document-{frequency}", "system")
        sienna_results_context.networks[f"{frequency} Hz"] = _import(path, f"c-sys-{frequency}")


# -- When --------------------------------------------------------------------


@when("the modeller solves both Sienna networks")
def _(
    sienna_solve_context: SiennaSolveContext, sienna_results_context: SiennaResultsContext
) -> None:
    for label, network in sienna_results_context.networks.items():
        sienna_results_context.run_ids[label] = _submit(sienna_solve_context, network, {})


@when("the modeller writes the solved Sienna version and imports the written file")
def _(
    sienna_solve_context: SiennaSolveContext,
    sienna_results_context: SiennaResultsContext,
    tmp_path: Path,
) -> None:
    written = tmp_path / "written" / "system.json"
    written.parent.mkdir()
    _read_held_run(sienna_solve_context).write_network_file(written)
    sienna_results_context.written = written


@when("the modeller changes a generator's cost and saves")
def _(
    sienna_solve_context: SiennaSolveContext, sienna_results_context: SiennaResultsContext
) -> None:
    network = Project.get(PROJECT).get_network(NETWORK)
    held = network.find_component("ThermalStandard", "Alta")
    assert held is not None
    cost = json.loads(str(held.metadata["operation_cost"]))
    cost["variable_operation_cost"]["value_curve"]["function_data"]["proportional_term"] = 99.0
    network.update_component(
        "ThermalStandard", "Alta", set={"operation_cost": json.dumps(cost, sort_keys=True)}
    )
    network.save(title="dearer Alta")
    sienna_results_context.solved_version = network.version


@when("the modeller stops Composer and starts it again")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    clear_dependencies()
    sienna_solve_context.network = Project.get(PROJECT).get_network(NETWORK)


# -- Then: parity ------------------------------------------------------------


def _direct(context: SiennaResultsContext, document: Path | None = None) -> dict[str, Any]:
    if context.direct is None:
        source = document or context.document
        assert source is not None
        context.direct = _solve_directly(source, context.scratch, use_slacks=context.use_slacks)
    return context.direct


@then("its objective equals the direct Sienna solve of the same document within 1e-6 relative")
def _(
    sienna_solve_context: SiennaSolveContext, sienna_results_context: SiennaResultsContext
) -> None:
    reference = _direct(sienna_results_context)["objective"]
    objective = _read_objective(_read_held_run(sienna_solve_context))
    assert math.isclose(objective, reference, rel_tol=_RELATIVE), (objective, reference)


@then("every active power and flow value equals the direct solve's within 1e-6 relative or 1e-6 MW")
def _(
    sienna_solve_context: SiennaSolveContext, sienna_results_context: SiennaResultsContext
) -> None:
    direct = _direct(sienna_results_context)
    outputs = _read_outputs(_read_held_run(sienna_solve_context))
    _assert_parity(_collect_dispatch(outputs), direct[_DISPATCH])
    _assert_parity(outputs.get(("Line", _FLOW), {}), direct[_FLOW])


@then(
    "each generator's active_power_dispatch is in MW and equals the direct solve of the "
    "original c_sys5 within the parity tolerances"
)
def _(
    sienna_solve_context: SiennaSolveContext, sienna_results_context: SiennaResultsContext
) -> None:
    direct = _direct(sienna_results_context, C_SYS5)
    outputs = _read_outputs(_read_held_run(sienna_solve_context))
    _assert_parity(_collect_dispatch(outputs), direct[_DISPATCH])


@then("the dispatch meets the demand at every snapshot and keeps within every limit and rating")
def _(
    sienna_solve_context: SiennaSolveContext, sienna_results_context: SiennaResultsContext
) -> None:
    solved = _read_held_run(sienna_solve_context)
    outputs = _read_outputs(solved)
    dispatch = outputs[("ThermalStandard", _DISPATCH)]
    demand = fixtures.IDENTICAL_GENERATORS_DEMAND_MW
    for step, wanted in enumerate(demand):
        assert _is_within_parity(sum(values[step] for values in dispatch.values()), wanted)
    for values in dispatch.values():
        assert all(
            -_ABSOLUTE <= value <= fixtures.IDENTICAL_GENERATOR_MW + _ABSOLUTE for value in values
        )
    for values in outputs[("Line", _FLOW)].values():
        assert all(abs(value) <= fixtures.IDENTICAL_LINE_RATING_MW + _ABSOLUTE for value in values)


# -- Then: what a solve reads back -------------------------------------------


@then("the Sienna run's log names the PowerSystems.jl and PowerOperationsModels.jl versions")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    lines = get_runner().runs.read_log(sienna_solve_context.held_run, limit=10_000).lines
    texts = [line.text for line in lines]
    for package in ("PowerSystems", "PowerOperationsModels"):
        assert any(text.startswith(f"{package} ") for text in texts), texts[:40]


@then("each dispatchable generator has an active_power_dispatch output series in MW")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    solved = _read_held_run(sienna_solve_context)
    for component_type in _DISPATCHABLE:
        for component in solved.list_components(component_type):
            _read_series(solved, component_type, component.name, _DISPATCH)


@then("each branch has a flow output series in MW")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    solved = _read_held_run(sienna_solve_context)
    for component_type in _BRANCHES:
        held = solved.list_components(component_type)
        assert held, component_type
        for component in held:
            _read_series(solved, component_type, component.name, _FLOW)


@then("every input attribute, units attributes included, is as it was before the run")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    before = _read_inputs(sienna_solve_context.held)
    assert _read_inputs(_read_held_run(sienna_solve_context)) == before


@then(
    "the solved version's metadata holds the objective, the solve time and the runtime's "
    "PowerSystems.jl and PowerOperationsModels.jl versions"
)
def _(sienna_solve_context: SiennaSolveContext) -> None:
    metadata = _read_held_run(sienna_solve_context).model.metadata
    assert isinstance(metadata[OBJECTIVE], float), metadata
    assert isinstance(metadata[SOLVE_TIME], float), metadata
    for key in _VERSION_KEYS:
        assert isinstance(metadata.get(key), str), metadata


@then("every input attribute and units attribute of the written file equals the original's")
def _(
    sienna_solve_context: SiennaSolveContext, sienna_results_context: SiennaResultsContext
) -> None:
    assert sienna_results_context.written is not None
    reread = Network.load_network_file(FRAMEWORK, sienna_results_context.written, name=NETWORK)
    assert _read_inputs(reread) == _read_inputs(sienna_solve_context.held)


@then("the written document holds no output attribute and no objective")
def _(sienna_results_context: SiennaResultsContext) -> None:
    assert sienna_results_context.written is not None
    text = sienna_results_context.written.read_text(encoding="utf-8")
    for attribute in (*_OUTPUTS, OBJECTIVE):
        assert f'"{attribute}"' not in text, attribute


@then("the new version has no output series and no objective")
def _(sienna_results_context: SiennaResultsContext) -> None:
    latest = Project.get(PROJECT).get_network(NETWORK)
    assert latest.version == sienna_results_context.solved_version
    assert _read_outputs(latest) == {}
    assert OBJECTIVE not in latest.model.metadata


@then("the solved Sienna version still reads back its results")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    assert _read_outputs(_read_held_run(sienna_solve_context))


@then("the two solved versions have the same objective and the same output series")
def _(sienna_results_context: SiennaResultsContext) -> None:
    fifty, sixty = (
        _read_solved(sienna_results_context.run_ids[label], f"c-sys-{label[:2]}")
        for label in ("50 Hz", "60 Hz")
    )
    assert _read_objective(fifty) == _read_objective(sixty)
    assert _read_outputs(fifty) == _read_outputs(sixty)


@then("writing the 50 Hz network produces a document stating 50 Hz")
def _(sienna_results_context: SiennaResultsContext, tmp_path: Path) -> None:
    written = tmp_path / "written-50" / "system.json"
    written.parent.mkdir()
    Project.get(PROJECT).get_network("c-sys-50").write_network_file(written)
    assert json.loads(written.read_text(encoding="utf-8"))["frequency"] == 50.0


# -- Then: slacks ------------------------------------------------------------


@then(parsers.parse('the reference ACBus "{bus}" reads back an {attribute} series above zero'))
def _(sienna_solve_context: SiennaSolveContext, bus: str, attribute: str) -> None:
    values = _read_series(_read_held_run(sienna_solve_context), "ACBus", bus, attribute)
    assert max(values) > _ABSOLUTE, values


@then(
    parsers.parse(
        'the Sienna run succeeds and the reference ACBus "{bus}" reads back an {attribute} '
        "series above zero"
    )
)
def _(sienna_solve_context: SiennaSolveContext, bus: str, attribute: str) -> None:
    outcome = get_runner().find_outcome(sienna_solve_context.held_run)
    assert outcome is not None and outcome.is_success, outcome
    values = _read_series(_read_held_run(sienna_solve_context), "ACBus", bus, attribute)
    assert max(values) > _ABSOLUTE, values


@then("no Sienna runtime of this Composer is still running")
def _() -> None:
    """Every run directory of this scenario is under its own storage root, so a runtime
    started for it names that root in its arguments."""
    if sys.platform == "win32":
        return
    listed = subprocess.run(
        ["ps", "-A", "-o", "args="], capture_output=True, text=True, check=True
    ).stdout
    root = str(get_config(StorageConfig).resolved_root_path)
    left = [line for line in listed.splitlines() if "solve.jl" in line and root in line]
    assert left == [], left


@then("no other ACBus holds an unserved_power or an excess_power series")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    solved = _read_held_run(sienna_solve_context)
    references = {
        component.name
        for component in solved.list_components("ACBus")
        if component.metadata.get("bustype") == "REF"
    }
    outputs = _read_outputs(solved)
    for attribute in ("unserved_power", "excess_power"):
        held = set(outputs.get(("ACBus", attribute), {}))
        assert held <= references, (attribute, held, references)


@then("no unserved power is reported")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    outputs = _read_outputs(_read_held_run(sienna_solve_context))
    assert ("ACBus", "unserved_power") not in outputs, outputs.keys()


# -- Then: time and storage --------------------------------------------------


@then(
    parsers.parse(
        "the thermal unit's active_power_dispatch is 100 MW in every one of the {snapshots:d} "
        "snapshots"
    )
)
def _(sienna_solve_context: SiennaSolveContext, snapshots: int) -> None:
    dispatch = _read_series(
        _read_held_run(sienna_solve_context), "ThermalStandard", "unit", _DISPATCH
    )
    assert len(dispatch) == snapshots
    assert all(_is_within_parity(value, 100.0) for value in dispatch), dispatch


@then(
    parsers.parse(
        "the energy served at {resolution} is 2400 MWh and the objective is 24000, within the "
        "parity tolerances"
    )
)
def _(sienna_solve_context: SiennaSolveContext, resolution: str) -> None:
    solved = _read_held_run(sienna_solve_context)
    dispatch = _read_series(solved, "ThermalStandard", "unit", _DISPATCH)
    hours = fixtures.SNAPSHOT_HOURS[resolution]
    assert _is_within_parity(sum(dispatch) * hours, 2400.0), sum(dispatch) * hours
    assert _is_within_parity(_read_objective(solved), 24000.0), _read_objective(solved)


@then(
    parsers.parse(
        "the renewable's active_power_dispatch never exceeds {peak:d} MW and reaches it in the "
        "peak snapshot"
    )
)
def _(sienna_solve_context: SiennaSolveContext, peak: int) -> None:
    dispatch = _read_series(
        _read_held_run(sienna_solve_context), "RenewableDispatch", "wind", _DISPATCH
    )
    assert all(value <= peak + _ABSOLUTE for value in dispatch), dispatch
    assert _is_within_parity(dispatch[fixtures.NORMALISED_PEAK_SNAPSHOT], float(peak)), dispatch


@then("the stored series still peaks at 0.8")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    solved = _read_held_run(sienna_solve_context)
    held = solved.find_component("RenewableDispatch", "wind")
    assert held is not None
    series = next(
        parameter.values
        for parameter in held.parameters
        if parameter.attribute == "series[name=max_active_power]"
    )
    assert max(float(value) for value in series) == 0.8


@then(
    parsers.parse(
        "at every snapshot energy_stored equals the previous value, 10 MWh before the first, "
        "plus 0.95 times charge_power less discharge_power divided by 0.95, times {hours:g} "
        "hours, within 1e-6 relative or 1e-6 MWh"
    )
)
def _(sienna_solve_context: SiennaSolveContext, hours: float) -> None:
    solved = _read_held_run(sienna_solve_context)
    charge, discharge, energy = (
        _read_series(solved, "EnergyReservoirStorage", "battery", attribute)
        for attribute in ("charge_power", "discharge_power", "energy_stored")
    )
    previous = [fixtures.INITIAL_ENERGY_MWH, *energy[:-1]]
    efficiency = fixtures.STORAGE_EFFICIENCY
    for step, stored in enumerate(energy):
        expected = (
            previous[step] + (efficiency * charge[step] - discharge[step] / efficiency) * hours
        )
        assert _is_within_parity(stored, expected), (step, stored, expected)


@then("charge_power and discharge_power never exceed the battery's power limits")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    solved = _read_held_run(sienna_solve_context)
    for attribute in ("charge_power", "discharge_power"):
        values = _read_series(solved, "EnergyReservoirStorage", "battery", attribute)
        assert all(-_ABSOLUTE <= value <= fixtures.STORAGE_POWER_MW + _ABSOLUTE for value in values)


@then("energy_stored never exceeds the battery's capacity")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    solved = _read_held_run(sienna_solve_context)
    values = _read_series(solved, "EnergyReservoirStorage", "battery", "energy_stored")
    assert all(value <= fixtures.STORAGE_CAPACITY_MWH + _ABSOLUTE for value in values), values


@then(
    "the battery's discharge_power in the second snapshot is 9.5 MW, its charge_power is zero, "
    "and its energy_stored at the last snapshot is zero"
)
def _(sienna_solve_context: SiennaSolveContext) -> None:
    solved = _read_held_run(sienna_solve_context)
    charge, discharge, energy = (
        _read_series(solved, "EnergyReservoirStorage", "battery", attribute)
        for attribute in ("charge_power", "discharge_power", "energy_stored")
    )
    assert _is_within_parity(discharge[1], 9.5), discharge
    assert _is_within_parity(charge[1], 0.0), charge
    assert _is_within_parity(energy[-1], 0.0), energy
