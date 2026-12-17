from __future__ import annotations

import ast
import json
import subprocess
from collections.abc import Generator
from contextlib import ExitStack
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import duckdb
import pytest
import tz_ps_pypsa
from httpx2 import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse import StorageConfig, WarehouseKind, build_solved_network_writer
from tz_ps_expressions import StoredFigure, build_figure_key, find_stored_figure
from tz_ps_models import (
    HandoverKeys,
    NetworkKey,
    Panel,
    PanelQuery,
    RunValueKind,
    VersionId,
    ViewContent,
)
from tz_ps_ports import NetworkHandover
from tz_ps_runner import HandoverSpace, LocalProcessSolver

from tests.steps.api_client import build_client, use_storage
from tests.steps.label_reads_over_http import _build_url
from tests.steps.network_dimensions import ScenariosContext, _build_scenarios, _network_of
from tests.steps.pypsa_stochastic_solve import (
    _TIMESTEPS,
    StochasticSolveContext,
    _add_gas_price_system,
    _run_of,
    _solve,
)
from tz_ps_conductor import Network, Project
from tz_ps_conductor.dependencies import (
    get_config,
    get_measures_retry_token,
    get_object_store,
    get_runner,
    get_series_staging_space,
    get_warehouse,
)
from tz_ps_conductor.measures_backfill import (
    MEASURES_JOB,
    MeasuresBackfill,
    build_measures_retry_token,
)
from tz_ps_conductor.read_limits import ReadBudget, ReadLimits
from tz_ps_conductor.tidy_up_jobs import (
    _TRIED_AND_UNANSWERED,
    QUERY_ANSWERS_JOB,
    MissingAnswer,
    TidyUpJobs,
    TidyUpPace,
)
from tz_ps_conductor.views import NetworkViews

_TOLERANCE = 1e-6


@dataclass
class LabelMeasuresContext:
    started: list[frozenset[str]] = field(default_factory=list)
    """The measures each process the measures job started was asked for."""
    handovers: list[HandoverKeys] = field(default_factory=list)
    """The keys of each handover a solve or the measures job was given to write."""


@pytest.fixture
def label_measures_context() -> LabelMeasuresContext:
    return LabelMeasuresContext()


@given(parsers.parse('the gas price network "{name}" with no stochastic scenarios'))
def label_measures_given_a_plain_gas_price_network(
    scenarios_context: ScenariosContext, name: str
) -> None:
    network = Network(name=name, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = scenarios_context.project_name
    network.set_timesteps(_TIMESTEPS)
    _add_gas_price_system(network.add_component)
    scenarios_context.network = network


@given("the scenarios network is solved by a solve that keeps no measures")
def label_measures_given_a_solve_that_keeps_no_measures(
    scenarios_context: ScenariosContext,
    stochastic_solve_context: StochasticSolveContext,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    build_output_handover = HandoverSpace.build_output_handover

    def build_without_run_values(
        space: HandoverSpace, job_id: str, attempt: int, **_: Any
    ) -> NetworkHandover:
        record = build_output_handover(space, job_id, attempt, holds_a_dimension=False).as_record()
        return space.build_handover_from_record(record.model_copy(update={"run_values": None}))

    with monkeypatch.context() as patched:
        patched.setattr(HandoverSpace, "build_output_handover", build_without_run_values)
        _solve(stochastic_solve_context, _network_of(scenarios_context))
    assert stochastic_solve_context.solved is not None


@given("the handovers that hold measures are recorded")
def label_measures_given_recorded_handovers(
    label_measures_context: LabelMeasuresContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name in ("build_output_handover", "build_measures_handover"):
        build = getattr(HandoverSpace, name)

        def build_then_record(
            space: HandoverSpace, *args: Any, _build: Any = build, **kwargs: Any
        ) -> NetworkHandover:
            handover: NetworkHandover = _build(space, *args, **kwargs)
            label_measures_context.handovers.append(handover.as_record())
            return handover

        monkeypatch.setattr(HandoverSpace, name, build_then_record)


@then(parsers.parse('each recorded handover names its measures under "{key}" alone'))
def label_measures_then_each_handover_names(
    label_measures_context: LabelMeasuresContext, key: str
) -> None:
    """An app released before stochastic scenarios reads ``run_values`` and no other key."""
    assert label_measures_context.handovers
    for keys in label_measures_context.handovers:
        named = {
            name: held
            for name in ("run_values", "run_values_by_label")
            if (held := getattr(keys, name)) is not None
        }
        assert list(named) == [key], keys


def _run_the_measures_job(
    context: LabelMeasuresContext, monkeypatch: pytest.MonkeyPatch, retry_token: str
) -> None:
    write_measures = LocalProcessSolver.write_measures

    def record_then_write(solver: LocalProcessSolver, request: Any) -> None:
        context.started.append(frozenset(request.measures))
        write_measures(solver, request)

    handovers = HandoverSpace(
        get_object_store(), build_solved_network_writer(get_config(StorageConfig))
    )
    backfill = MeasuresBackfill(get_warehouse(), get_runner().solvers, handovers, retry_token)
    with monkeypatch.context() as patched:
        patched.setattr(LocalProcessSolver, "write_measures", record_then_write)
        while backfill.run_scheduled_job(MEASURES_JOB.name):
            pass


@given("the measures job ran")
@when("the measures job runs")
def label_measures_when_the_job_runs(
    label_measures_context: LabelMeasuresContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    _run_the_measures_job(label_measures_context, monkeypatch, get_measures_retry_token())


@when("the measures job runs after a restart")
def label_measures_when_the_job_runs_after_a_restart(
    label_measures_context: LabelMeasuresContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    label_measures_context.started.clear()
    _run_the_measures_job(label_measures_context, monkeypatch, build_measures_retry_token())


@when(
    parsers.re(r"the measures query POST (?P<path>\S+) (?P<body>.+) is sent$"),
    target_fixture="label_reads_response",
)
def label_measures_when_queried(
    scenarios_context: ScenariosContext,
    stochastic_solve_context: StochasticSolveContext,
    path: str,
    body: str,
) -> Generator[Response]:
    with ExitStack() as stack:
        client = build_client(stack)
        response: Response = client.post(
            _build_url(scenarios_context, stochastic_solve_context, path), json=json.loads(body)
        )
        yield response


@when(
    parsers.re(r"the derived value (?P<expression>.+) is calculated from (?P<path>\S+)$"),
    target_fixture="label_reads_response",
)
def label_measures_when_a_derived_value_is_calculated(
    scenarios_context: ScenariosContext,
    stochastic_solve_context: StochasticSolveContext,
    expression: str,
    path: str,
) -> Generator[Response]:
    with ExitStack() as stack:
        client = build_client(stack)
        response: Response = client.post(
            _build_url(scenarios_context, stochastic_solve_context, path),
            json={"derived_values": [{"name": "asked", "expression": expression}]},
        )
        yield response


@then(parsers.parse("the derived value answers {value:g}"))
def label_measures_then_the_derived_value_answers(
    label_reads_response: Response, value: float
) -> None:
    (held,) = label_reads_response.json()["derived_values"]
    assert held["problem"] is None, held
    (row,) = held["value"]["rows"]
    assert row["total"] == pytest.approx(value, rel=_TOLERANCE), held


def _find_rows(response: Response, measure: str) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = next(
        held["rows"] for held in response.json()["measures"] if held["name"] == measure
    )
    return rows


def _assert_close(held: object, wanted: object) -> None:
    if isinstance(wanted, list):
        assert isinstance(held, list), held
        assert len(held) == len(wanted), held
        for held_item, wanted_item in zip(held, wanted, strict=True):
            _assert_close(held_item, wanted_item)
    else:
        assert held == pytest.approx(wanted, rel=_TOLERANCE, abs=_TOLERANCE), held


@then(
    parsers.re(
        r'the measures body answers the (?P<part>totals|values) of "(?P<measure>\w+)" '
        r"as (?P<expected>\{.*\})$"
    )
)
def label_measures_then_the_body_answers(
    label_reads_response: Response, part: str, measure: str, expected: str
) -> None:
    wanted = ast.literal_eval(expected)
    field_name = "total" if part == "totals" else "values"
    held = {
        row["group"].get("component", ""): row[field_name]
        for row in _find_rows(label_reads_response, measure)
    }
    assert sorted(held) == sorted(wanted), held
    for component, value in wanted.items():
        _assert_close(held[component], value)


@then("the measures body names no measure as still being computed or as unavailable")
def label_measures_then_none_is_pending(label_reads_response: Response) -> None:
    body = label_reads_response.json()
    assert body["measures_computing"] == []
    assert body["measures_unavailable"] == []


@then("the measures job started no process")
def label_measures_then_no_process(label_measures_context: LabelMeasuresContext) -> None:
    assert label_measures_context.started == []


def _find_authored(context: StochasticSolveContext) -> tuple[NetworkKey, VersionId]:
    return get_runner().get_authored_version(_run_of(context).run_id)


@then("no measure of the scenarios network is recorded as failed")
def label_measures_then_no_failure(stochastic_solve_context: StochasticSolveContext) -> None:
    key, version = _find_authored(stochastic_solve_context)
    assert get_runner().networks.list_measure_failures(key, version_id=version) == []


@then("the solved network holds every measure PyPSA declares")
def label_measures_then_every_measure(stochastic_solve_context: StochasticSolveContext) -> None:
    key, version = _find_authored(stochastic_solve_context)
    held = {
        name.name
        for name in get_runner().networks.list_run_value_names(key, version_id=version)
        if name.kind is RunValueKind.MEASURE
    }
    assert held == {measure.name for measure in tz_ps_pypsa.PyPSAFramework().measures}


_GIT_NAMES = {
    "run_values": ("run_values.parquet", "refs/tz-ps-warehouse/run-values/"),
    "run_values_by_label": (
        "run_values_by_label.parquet",
        "refs/tz-ps-warehouse/run-values-by-label/",
    ),
}
"""For each key of the stored document, the entry of a version's tree and the prefix of the
ref that hold the same measures in git. The names of ``run_values`` are the ones an app
released before stochastic scenarios reads, so they are written out here and not imported."""


@given(parsers.parse("the scenarios warehouse is {backend}"))
def label_measures_given_the_warehouse(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]], backend: str
) -> None:
    use_storage(monkeypatch, storage_by_backend[backend])


def _find_repository() -> Path | None:
    """None on a warehouse that keeps no git history."""
    config = get_config(StorageConfig)
    if config.warehouse_kind != WarehouseKind.GIT.value:
        return None
    (found,) = {path.parent for path in Path(config.resolved_root_path).rglob(".git")}
    return found


def _run_git(repository: Path, *arguments: str) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(
        ["git", "-C", str(repository), *arguments], capture_output=True, check=False
    )


def _find_git_blob(repository: Path, commit: str, key: str) -> str | None:
    """The measures git holds for ``commit`` under the names of ``key``: the ref's, which
    holds the ones added after the solve, otherwise the entry of the version's tree."""
    entry, refs = _GIT_NAMES[key]
    added = _run_git(repository, "rev-parse", "--verify", "--quiet", f"{refs}{commit}")
    if added.returncode == 0:
        return added.stdout.decode().strip()
    listed = _run_git(repository, "ls-tree", commit, "--", entry)
    assert listed.returncode == 0, listed.stderr
    line = listed.stdout.decode().strip()
    return line.split()[2] if line else None


def _extract_git_blob(repository: Path, blob: str, destination: Path) -> Path:
    held = _run_git(repository, "cat-file", "blob", blob)
    assert held.returncode == 0, held.stderr
    destination.write_bytes(held.stdout)
    return destination


def _read_stored_payload(context: ScenariosContext) -> tuple[Path, dict[str, Any]]:
    """The network's stored document as a reader of the files finds it, with no code of
    the warehouse."""
    assert get_warehouse().networks.keeps_run_values, "this warehouse keeps no run values"
    root = Path(get_config(StorageConfig).resolved_root_path)
    name = _network_of(context).name
    for path in root.rglob("*.json"):
        if ".git" in path.parts:
            continue
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except ValueError:
            continue
        document = payload.get("network") if isinstance(payload, dict) else None
        if isinstance(document, dict) and document.get("name") == name:
            return path, payload
    raise AssertionError(f"no stored document of the network {name!r} under {root}")


def _find_measures_file(context: ScenariosContext, key: str) -> Path | None:
    path, payload = _read_stored_payload(context)
    name = payload.get(key)
    if name is None:
        return None
    file = path.parent / str(name)
    assert file.is_file(), file
    return file


def _find_any_measures_file(context: ScenariosContext) -> Path:
    found = [
        file
        for key in ("run_values", "run_values_by_label")
        if (file := _find_measures_file(context, key)) is not None
    ]
    assert len(found) == 1, found
    return found[0]


def _find_git_measures(context: StochasticSolveContext, key: str) -> str | None:
    repository = _find_repository()
    if repository is None:
        return None
    _, version = _find_authored(context)
    return _find_git_blob(repository, str(version), key)


@then(parsers.parse('the stored network names a measures file under "{key}"'))
def label_measures_then_a_file_under(
    scenarios_context: ScenariosContext, stochastic_solve_context: StochasticSolveContext, key: str
) -> None:
    assert _find_measures_file(scenarios_context, key) is not None
    if _find_repository() is not None:
        assert _find_git_measures(stochastic_solve_context, key) is not None


@then(parsers.parse('the stored network names no measures file under "{key}"'))
def label_measures_then_no_file_under(
    scenarios_context: ScenariosContext, stochastic_solve_context: StochasticSolveContext, key: str
) -> None:
    assert _find_measures_file(scenarios_context, key) is None
    assert _find_git_measures(stochastic_solve_context, key) is None


def _read_stored_coordinates_by_measure(context: ScenariosContext) -> dict[str, list[str | None]]:
    file = _find_any_measures_file(context)
    rows = duckdb.execute(
        "SELECT name, list(DISTINCT coordinates ORDER BY coordinates NULLS FIRST) "
        "FROM read_parquet(?) WHERE kind = 'measure' GROUP BY name",
        [file.as_posix()],
    ).fetchall()
    return dict(rows)


@then(
    parsers.re(
        r"the stored rows of each measure but (?P<absent>.+) name the stochastic scenarios "
        r'"(?P<first>[^"]+)" and "(?P<second>[^"]+)" and no other$'
    )
)
def label_measures_then_the_stored_scenarios(
    scenarios_context: ScenariosContext, absent: str, first: str, second: str
) -> None:
    """``absent`` names each measure the network has no component for, which holds no row."""
    declared = {measure.name for measure in tz_ps_pypsa.PyPSAFramework().measures}
    expected = dict.fromkeys(declared - set(ast.literal_eval(f"({absent},)")), [first, second])
    held = _read_stored_coordinates_by_measure(scenarios_context)
    assert held == expected, held


@then("the stored measures hold no stochastic scenario")
def label_measures_then_no_stored_scenario(scenarios_context: ScenariosContext) -> None:
    held = _read_stored_coordinates_by_measure(scenarios_context)
    assert held
    assert held == dict.fromkeys(held, [None])


def _list_released_reads(
    scenarios_context: ScenariosContext, solve_context: StochasticSolveContext, scratch: Path
) -> dict[str, Path | None]:
    """The measures file an app released before stochastic scenarios finds in each place it
    reads, and no place on a warehouse that keeps no run values."""
    if not get_warehouse().networks.keeps_run_values:
        return {}
    places = {"the stored document": _find_measures_file(scenarios_context, "run_values")}
    repository = _find_repository()
    if repository is not None:
        _, version = _find_authored(solve_context)
        blob = _find_git_blob(repository, str(version), "run_values")
        places["git"] = (
            None
            if blob is None
            else _extract_git_blob(repository, blob, scratch / "released.parquet")
        )
    return places


@then("a released app finds no measures of the scenarios network")
def label_measures_then_a_released_app_finds_none(
    scenarios_context: ScenariosContext,
    stochastic_solve_context: StochasticSolveContext,
    tmp_path: Path,
) -> None:
    places = _list_released_reads(scenarios_context, stochastic_solve_context, tmp_path)
    assert all(file is None for file in places.values()), places


@then(
    parsers.parse(
        'a released app finds the total of "{measure}" as {total:g} in every place it reads'
    )
)
def label_measures_then_a_released_app_finds_a_total(
    scenarios_context: ScenariosContext,
    stochastic_solve_context: StochasticSolveContext,
    tmp_path: Path,
    measure: str,
    total: float,
) -> None:
    """The sum that app makes: every total row of the measure, with no column it did not
    know."""
    places = _list_released_reads(scenarios_context, stochastic_solve_context, tmp_path)
    assert places, "this warehouse keeps no run values"
    for place, file in places.items():
        assert file is not None, place
        (held,) = duckdb.execute(
            "SELECT sum(value) FROM read_parquet(?) "
            "WHERE kind = 'measure' AND name = ? AND timestep_index IS NULL",
            [file.as_posix(), measure],
        ).fetchone() or (None,)
        assert held == pytest.approx(total, rel=_TOLERANCE), place


def _find_figure(context: StochasticSolveContext, name: str) -> StoredFigure:
    key, version = _find_authored(context)
    metadata = get_runner().networks.get_record(key, version_id=version).metadata or {}
    stored = find_stored_figure(str(metadata.get(build_figure_key(name))))
    assert stored is not None, metadata
    return stored


@then(parsers.parse('the stored figure "{name}" of the scenarios network holds no value'))
def label_measures_then_a_figure_holds_no_value(
    stochastic_solve_context: StochasticSolveContext, name: str
) -> None:
    stored = _find_figure(stochastic_solve_context, name)
    assert stored.value is None, stored
    # A figure the filling job would come back to is worked out later, by the same code.
    assert not stored.is_fillable, stored


@then(parsers.parse('the stored figure "{name}" of the scenarios network holds a value'))
def label_measures_then_a_figure_holds_a_value(
    stochastic_solve_context: StochasticSolveContext, name: str
) -> None:
    assert _find_figure(stochastic_solve_context, name).value is not None


@then(parsers.parse('the stored figure "{name}" of the scenarios network holds {value:g}'))
def label_measures_then_a_figure_holds(
    stochastic_solve_context: StochasticSolveContext, name: str, value: float
) -> None:
    held = _find_figure(stochastic_solve_context, name).value
    assert held == pytest.approx(value, rel=_TOLERANCE)


@when(parsers.parse('the solved network gains the stochastic scenarios "{low}" and "{high}"'))
def label_measures_when_the_network_gains_scenarios(
    scenarios_context: ScenariosContext, low: str, high: str
) -> None:
    Project.get(scenarios_context.project_name).update_dimensions(
        _network_of(scenarios_context).name,
        _build_scenarios(low=(low, 0.5), high=(high, 0.5)),
        title="Declare stochastic scenarios",
    )


def _find_current_figure(
    context: ScenariosContext, name: str, *, holds_a_dimension: bool = True
) -> StoredFigure | None:
    record = Project.get(context.project_name).get_network_record(_network_of(context).name)
    assert bool(record.dimensions) is holds_a_dimension, record
    return find_stored_figure(str((record.metadata or {}).get(build_figure_key(name))))


@given(parsers.parse('the current version holds the stored figure "{name}" as {value:g}'))
def label_measures_given_the_current_figure(
    scenarios_context: ScenariosContext, name: str, value: float
) -> None:
    stored = _find_current_figure(scenarios_context, name, holds_a_dimension=False)
    assert stored is not None
    assert stored.value == pytest.approx(value, rel=_TOLERANCE)


@then(parsers.parse('the stored figure "{name}" of the current version holds no number'))
def label_measures_then_the_current_figure_holds_no_number(
    scenarios_context: ScenariosContext, name: str
) -> None:
    stored = _find_current_figure(scenarios_context, name)
    assert stored is None or stored.value is None, stored


@then(parsers.parse('the stored figure "{name}" of the current version holds a number'))
def label_measures_then_the_current_figure_holds_a_number(
    scenarios_context: ScenariosContext, name: str
) -> None:
    stored = _find_current_figure(scenarios_context, name)
    assert stored is not None and stored.value is not None, stored


@then(parsers.parse("the values body answers the one value {value:g}"))
def label_measures_then_the_one_value(label_reads_response: Response, value: float) -> None:
    (series,) = label_reads_response.json()["series"]
    (held,) = series["values"]
    assert held == pytest.approx(value, rel=_TOLERANCE), series


@dataclass
class AnswersJobContext:
    missing: MissingAnswer | None = None


@pytest.fixture
def answers_job_context() -> AnswersJobContext:
    return AnswersJobContext()


@given(parsers.re(r"the scenarios network shows a panel of (?P<expression>.+)$"))
def label_measures_given_a_panel(scenarios_context: ScenariosContext, expression: str) -> None:
    key = NetworkKey(
        project=scenarios_context.project_name, name=_network_of(scenarios_context).name
    )
    panel = Panel(id="p1", query=PanelQuery(expression=expression), display={})
    NetworkViews(get_warehouse().views, key).add(
        ViewContent(name="Overview", display={}, panels=(panel,))
    )


@when("the answers job works the panel out")
def label_measures_when_the_answers_job_runs(answers_job_context: AnswersJobContext) -> None:
    job = TidyUpJobs(
        Project.build_factory(get_warehouse(), get_series_staging_space()),
        ReadBudget(ReadLimits().budget_bytes),
        TidyUpPace(),
    )
    answers_job_context.missing = job.find_next_missing_answer()
    assert answers_job_context.missing is not None
    job.clear_the_walk()
    assert job.run_scheduled_job(QUERY_ANSWERS_JOB) is True


@then("the panel is stored as tried and holds no answer")
def label_measures_then_the_panel_is_tried(answers_job_context: AnswersJobContext) -> None:
    missing = answers_job_context.missing
    assert missing is not None
    held = get_warehouse().networks.find_query_answer(
        missing.key, missing.digest, version_id=missing.version_id
    )
    assert held == _TRIED_AND_UNANSWERED, held
