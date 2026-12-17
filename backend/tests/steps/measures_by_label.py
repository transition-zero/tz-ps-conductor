from __future__ import annotations

import ast
import json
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
from tz_ps_datawarehouse import StorageConfig, build_solved_network_writer
from tz_ps_models import HandoverKeys, NetworkKey, RunValueKind, VersionId
from tz_ps_ports import NetworkHandover
from tz_ps_runner import HandoverSpace, LocalProcessSolver

from tests.steps.api_client import build_client
from tests.steps.label_reads_over_http import _build_url
from tests.steps.network_dimensions import ScenariosContext, _network_of
from tests.steps.pypsa_stochastic_solve import (
    _TIMESTEPS,
    StochasticSolveContext,
    _add_gas_price_system,
    _run_of,
    _solve,
)
from tz_ps_conductor import Network
from tz_ps_conductor.dependencies import (
    get_config,
    get_measures_retry_token,
    get_object_store,
    get_runner,
    get_warehouse,
)
from tz_ps_conductor.measures_backfill import (
    MEASURES_JOB,
    MeasuresBackfill,
    build_measures_retry_token,
)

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
        record = build_output_handover(space, job_id, attempt).as_record()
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


def _read_stored_payload(context: ScenariosContext) -> tuple[Path, dict[str, Any]]:
    """The network's stored document as a reader of the files finds it, with no code of
    the warehouse."""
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


@then(parsers.parse('the stored network names a measures file under "{key}"'))
def label_measures_then_a_file_under(scenarios_context: ScenariosContext, key: str) -> None:
    assert _find_measures_file(scenarios_context, key) is not None


@then(parsers.parse('the stored network names no measures file under "{key}"'))
def label_measures_then_no_file_under(scenarios_context: ScenariosContext, key: str) -> None:
    assert _find_measures_file(scenarios_context, key) is None


def _read_stored_coordinates(context: ScenariosContext) -> list[str | None]:
    file = _find_any_measures_file(context)
    rows = duckdb.execute(
        "SELECT DISTINCT coordinates FROM read_parquet(?) WHERE kind = 'measure' "
        "ORDER BY coordinates NULLS FIRST",
        [file.as_posix()],
    ).fetchall()
    return [row[0] for row in rows]


@then(
    parsers.parse(
        'the stored measures hold the stochastic scenarios "{first}" and "{second}" and no other'
    )
)
def label_measures_then_the_stored_scenarios(
    scenarios_context: ScenariosContext, first: str, second: str
) -> None:
    assert _read_stored_coordinates(scenarios_context) == [first, second]


@then("the stored measures hold no stochastic scenario")
def label_measures_then_no_stored_scenario(scenarios_context: ScenariosContext) -> None:
    assert _read_stored_coordinates(scenarios_context) == [None]


@then(parsers.parse('a reader of the key "{key}" alone finds no measures'))
def label_measures_then_an_older_reader_finds_none(
    scenarios_context: ScenariosContext, key: str
) -> None:
    assert _find_measures_file(scenarios_context, key) is None


@then(
    parsers.parse('a reader of the key "{key}" alone finds the total of "{measure}" as {total:g}')
)
def label_measures_then_an_older_reader_finds_a_total(
    scenarios_context: ScenariosContext, key: str, measure: str, total: float
) -> None:
    """The sum an app released before stochastic scenarios makes: every total row of the
    measure, with no column it did not know."""
    file = _find_measures_file(scenarios_context, key)
    assert file is not None
    (held,) = duckdb.execute(
        "SELECT sum(value) FROM read_parquet(?) "
        "WHERE kind = 'measure' AND name = ? AND timestep_index IS NULL",
        [file.as_posix(), measure],
    ).fetchone() or (None,)
    assert held == pytest.approx(total, rel=_TOLERANCE)
