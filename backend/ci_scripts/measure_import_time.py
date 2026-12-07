"""Time each stage of a ``.nc`` import on the git and the PostgreSQL warehouse.

Usage:

- ``measure_import_time.py report <file> [<file> ...]`` runs ``stages`` and ``job`` for each
  file on each warehouse, each in a child process of its own, and prints one Markdown table.
- ``measure_import_time.py stages <file> <warehouse kind>`` reads, builds and writes the file
  in this process, and prints one JSON object.
- ``measure_import_time.py job <file> <warehouse kind>`` uploads the file to a served app,
  polls the import until it ends, and prints one JSON object.
- ``measure_import_time.py write-generators <file> [--generators <count>]`` writes a
  synthetic PyPSA file of many generators.

The warehouse kind is ``GIT`` or ``POSTGRESQL``. A PostgreSQL measurement starts an embedded
server of its own, with that server's default settings. ``--command-timeout-seconds`` sets
the PostgreSQL warehouse's statement limit. ``--statements-dir`` on ``stages`` writes, for each
stage on PostgreSQL, the server time of each statement, sampled from ``pg_stat_activity``. For
the Python side of a stage, run ``stages`` under a sampling profiler of every thread, such as
``py-spy record --idle --threads``: a PostgreSQL write runs on the warehouse's own event loop
thread, which cProfile does not follow.

The warm-up import of ``stages`` goes to a warehouse of its own. ``--warm-up-in-same-warehouse``
puts it in the measured warehouse instead, which on PostgreSQL shows the cost of the plans a
pooled connection made while the tables were small.
"""

from __future__ import annotations

import argparse
import gc
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
from collections import Counter
from collections.abc import Callable, Iterator
from contextlib import ExitStack, contextmanager
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import httpx2
import numpy as np
import pandas as pd
import psycopg
import pypsa
from tz_ps_datawarehouse import (
    PostgresqlLimits,
    StorageConfig,
    Warehouse,
    WarehouseDependencies,
    WarehouseKind,
    build_persistence,
    find_workflows_url,
)
from tz_ps_models import NetworkModel, ProjectModel
from tz_ps_testing.postgresql import build_server_url, create_test_database, run_embedded_server
from tz_ps_testing.rss_growth import PeakRssSampler

from tz_ps_conductor.dependencies import build_object_store, get_network_file_formats
from tz_ps_conductor.network import Network
from tz_ps_conductor.network_file_formats import get_network_file_reader

_FRAMEWORK = "pypsa"
_FORMAT = "pypsa-netcdf"
_PROJECT = "acme"
_HOURS_IN_A_YEAR = 8_760
_DEFAULT_GENERATOR_COUNT = 40_000
_GENERATORS_FOR_EACH_BUS = 100
_WARM_UP_GENERATORS = 10
_WARM_UP_HOURS = 24
_POLL_SECONDS = 0.1
_STATEMENT_SAMPLE_SECONDS = 0.05
_STATEMENT_TEXT_LENGTH = 160
_JOB_TIMEOUT_SECONDS = 3_600
_TERMINAL_IMPORT_STATUSES = {"succeeded", "failed"}
_STAGE_NAMES = ("read", "build", "write")
_MEASURED_KINDS = (WarehouseKind.GIT, WarehouseKind.POSTGRESQL)
_ACTIVE_STATEMENTS = (
    "SELECT query FROM pg_stat_activity "
    "WHERE datname = current_database() AND state = 'active' AND pid <> pg_backend_pid()"
)


@dataclass(frozen=True)
class Measurement:
    file: Path
    kind: WarehouseKind
    command_timeout_seconds: float | None = None
    is_warm_up_in_same_warehouse: bool = False


@dataclass(frozen=True)
class StageTime:
    seconds: float
    rss_peak_bytes: int
    error: str | None = None


@dataclass(frozen=True)
class JobTime:
    upload_seconds: float
    queued_seconds: float
    running_seconds: float
    total_seconds: float
    status: str
    error: str | None


@dataclass(frozen=True)
class JobTimes:
    measured: JobTime
    small: JobTime


def main() -> None:
    arguments = _build_parser().parse_args()
    arguments.run(arguments)


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="measure_import_time.py")
    commands = parser.add_subparsers(required=True)
    report = commands.add_parser("report")
    report.add_argument("files", type=Path, nargs="+")
    report.add_argument("--command-timeout-seconds", type=float)
    report.set_defaults(run=_run_report_command)
    for name, run in (("stages", _run_stages_command), ("job", _run_job_command)):
        command = commands.add_parser(name)
        command.add_argument("file", type=Path)
        command.add_argument("kind", type=WarehouseKind)
        command.add_argument("--command-timeout-seconds", type=float)
        command.set_defaults(run=run)
    commands.choices["stages"].add_argument("--statements-dir", type=Path)
    commands.choices["stages"].add_argument("--warm-up-in-same-warehouse", action="store_true")
    generators = commands.add_parser("write-generators")
    generators.add_argument("file", type=Path)
    generators.add_argument("--generators", type=int, default=_DEFAULT_GENERATOR_COUNT)
    generators.set_defaults(
        run=lambda arguments: write_generator_network(arguments.file, arguments.generators)
    )
    return parser


def _run_report_command(arguments: argparse.Namespace) -> None:
    print(build_report(arguments.files, arguments.command_timeout_seconds))


def _run_stages_command(arguments: argparse.Namespace) -> None:
    times = measure_stages(_parse_measurement(arguments), arguments.statements_dir)
    _print_json({stage: asdict(stage_time) for stage, stage_time in times.items()})


def _run_job_command(arguments: argparse.Namespace) -> None:
    _print_json(asdict(measure_job(_parse_measurement(arguments))))


def _parse_measurement(arguments: argparse.Namespace) -> Measurement:
    return Measurement(
        arguments.file,
        arguments.kind,
        arguments.command_timeout_seconds,
        getattr(arguments, "warm_up_in_same_warehouse", False),
    )


def _print_json(value: object) -> None:
    print(json.dumps(value), flush=True)


# 1. The report: each measurement in a child process of its own


def build_report(files: list[Path], command_timeout_seconds: float | None) -> str:
    rows = [
        _measure_in_children(Measurement(file, kind, command_timeout_seconds))
        for file in files
        for kind in _MEASURED_KINDS
    ]
    return _build_markdown_table(rows)


def _measure_in_children(measurement: Measurement) -> dict[str, Any]:
    arguments = [str(measurement.file), measurement.kind.value]
    if measurement.command_timeout_seconds is not None:
        arguments += ["--command-timeout-seconds", str(measurement.command_timeout_seconds)]
    return {
        "file": measurement.file.name,
        "kind": measurement.kind.value,
        "stages": _run_child("stages", *arguments),
        "job": _run_child("job", *arguments),
    }


def _run_child(*arguments: str) -> dict[str, Any]:
    """The child's standard error passes through, so a failed child's traceback is kept."""
    completed = subprocess.run(
        [sys.executable, __file__, *arguments],
        capture_output=False,
        stdout=subprocess.PIPE,
        text=True,
    )
    if completed.returncode != 0:
        return {"error": f"exit code {completed.returncode}"}
    sys.stderr.write(completed.stdout)
    parsed: dict[str, Any] = json.loads(completed.stdout.splitlines()[-1])
    return parsed


def _build_markdown_table(rows: list[dict[str, Any]]) -> str:
    header = (
        "| File | Warehouse | Read (s) | Build (s) | Write (s) | Sum (s) | Peak RSS (GB) "
        "| Upload (s) | Queued (s) | Job running (s) | Job total (s) | Job less sum (s) "
        "| Small file job (s) | Error |\n"
        "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: "
        "| ---: | --- |"
    )
    return "\n".join([header, *(_build_markdown_row(row) for row in rows)])


def _build_markdown_row(row: dict[str, Any]) -> str:
    stage_cells, stage_sum, stage_errors = _build_stage_cells(row["stages"])
    job_cells, job_errors = _build_job_cells(row["job"], stage_sum)
    errors = "; ".join([*stage_errors, *job_errors])
    return "| " + " | ".join([row["file"], row["kind"], *stage_cells, *job_cells, errors]) + " |"


def _build_stage_cells(stages: dict[str, Any]) -> tuple[list[str], float, list[str]]:
    if "error" in stages:
        return ["n/a"] * 5, float("nan"), [f"stages: {stages['error']}"]
    held = [stages[name] for name in _STAGE_NAMES if name in stages]
    seconds = [stage["seconds"] for stage in held]
    cells = [f"{value:.1f}" for value in seconds] + ["n/a"] * (len(_STAGE_NAMES) - len(held))
    peak = max(stage["rss_peak_bytes"] for stage in held) / 1e9
    errors = [
        f"{name}: {stages[name]['error']}"
        for name in _STAGE_NAMES
        if stages.get(name, {}).get("error")
    ]
    return [*cells, f"{sum(seconds):.1f}", f"{peak:.2f}"], sum(seconds), errors


def _build_job_cells(jobs: dict[str, Any], stage_sum: float) -> tuple[list[str], list[str]]:
    if "measured" not in jobs:
        return ["n/a"] * 6, [f"job: {jobs['error']}"]
    job, small = jobs["measured"], jobs["small"]
    names = ("upload_seconds", "queued_seconds", "running_seconds", "total_seconds")
    cells = [*(f"{job[name]:.1f}" for name in names), f"{job['total_seconds'] - stage_sum:.1f}"]
    errors = [f"job: {job['error']}"] if job["error"] else []
    return [*cells, f"{small['total_seconds']:.1f}"], errors


# 2. The stages, in this process


StageTimer = Callable[[str, Callable[[], Any]], tuple[Any, StageTime]]


def measure_stages(measurement: Measurement, statements_dir: Path | None) -> dict[str, StageTime]:
    """The warm-up import pays once for the imports, the reader and DuckDB. It goes to a
    warehouse of its own unless the measurement says otherwise, because on PostgreSQL each
    pooled connection keeps the plans it made of the foreign key checks while the tables were
    small."""
    with ExitStack() as stack:
        warehouse, database_url = stack.enter_context(_open_warehouse(measurement))
        warehouse.projects.create(ProjectModel(name=_PROJECT))
        warm_up_warehouse = warehouse
        if not measurement.is_warm_up_in_same_warehouse:
            warm_up_warehouse, _ = stack.enter_context(_open_warehouse(measurement))
            warm_up_warehouse.projects.create(ProjectModel(name=_PROJECT))
        _import_warm_up(warm_up_warehouse)
        gc.collect()
        timer: StageTimer = _time_stage
        if statements_dir is not None:
            timer = _build_sampled_timer(statements_dir, measurement, database_url)
        return _import_in_stages(warehouse, measurement.file, "measured", timer)


def _import_warm_up(warehouse: Warehouse) -> None:
    with tempfile.TemporaryDirectory() as folder:
        warm_up = Path(folder) / "warm_up.nc"
        write_generator_network(warm_up, _WARM_UP_GENERATORS, _WARM_UP_HOURS)
        _import_in_stages(warehouse, warm_up, "warm_up", _time_stage)


def _import_in_stages(
    warehouse: Warehouse, file: Path, name: str, timer: StageTimer
) -> dict[str, StageTime]:
    network, times = _read_and_build(file, name, timer)
    gc.collect()
    if network is None:
        return times
    _, write_time = timer(
        "write", lambda: warehouse.networks.add(network, name, authoring_import_id=name)
    )
    return {**times, "write": write_time}


def _read_and_build(
    file: Path, name: str, timer: StageTimer
) -> tuple[NetworkModel | None, dict[str, StageTime]]:
    """The reader's frames go out of scope on return, as they do in an import."""
    reader = get_network_file_reader(get_network_file_formats(), _FRAMEWORK, file.suffix)
    read, read_time = timer("read", lambda: reader.read(file))
    if read_time.error is not None:
        return None, {"read": read_time}
    network, build_time = timer("build", lambda: _build_model(read, name))
    return network, {"read": read_time, "build": build_time}


def _build_model(read: object, name: str) -> NetworkModel:
    model = Network.import_network(_FRAMEWORK, read, name=name).model
    model.project_name = _PROJECT
    return model


def _time_stage(_: str, stage: Callable[[], Any]) -> tuple[Any, StageTime]:
    sampler = PeakRssSampler()
    sampler.start()
    started = time.perf_counter()
    try:
        result, error = stage(), None
    except Exception as failure:
        result, error = None, f"{type(failure).__name__}: {failure}"
    seconds = time.perf_counter() - started
    return result, StageTime(seconds, sampler.stop(), error)


def _build_sampled_timer(
    statements_dir: Path, measurement: Measurement, database_url: str | None
) -> StageTimer:
    statements_dir.mkdir(parents=True, exist_ok=True)

    def sample_stage(stage_name: str, stage: Callable[[], Any]) -> tuple[Any, StageTime]:
        stem = f"{measurement.file.stem}.{measurement.kind.value.lower()}.{stage_name}"
        with _sample_statements(database_url, statements_dir / f"{stem}.statements.txt"):
            return _time_stage(stage_name, stage)

    return sample_stage


@contextmanager
def _sample_statements(database_url: str | None, report: Path) -> Iterator[None]:
    """Counts the server time of each statement text, sampled from ``pg_stat_activity``."""
    if database_url is None:
        yield
        return
    counts: Counter[str] = Counter()
    is_stopped = threading.Event()
    sampler = threading.Thread(
        target=_count_active_statements, args=(database_url, counts, is_stopped), daemon=True
    )
    sampler.start()
    try:
        yield
    finally:
        is_stopped.set()
        sampler.join()
        report.write_text(_build_statement_report(counts))


def _count_active_statements(
    database_url: str, counts: Counter[str], is_stopped: threading.Event
) -> None:
    with psycopg.connect(database_url, autocommit=True) as connection:
        while not is_stopped.is_set():
            for (query,) in connection.execute(_ACTIVE_STATEMENTS).fetchall():
                counts[re.sub(r"\s+", " ", query)[:_STATEMENT_TEXT_LENGTH]] += 1
            time.sleep(_STATEMENT_SAMPLE_SECONDS)


def _build_statement_report(counts: Counter[str]) -> str:
    lines = [
        f"{count * _STATEMENT_SAMPLE_SECONDS:8.1f} s  {query}"
        for query, count in counts.most_common()
    ]
    return "About the server seconds of each statement, from samples:\n" + "\n".join(lines) + "\n"


@contextmanager
def _open_warehouse(measurement: Measurement) -> Iterator[tuple[Warehouse, str | None]]:
    """A warehouse in a folder of its own, and on PostgreSQL in a server of its own."""
    with ExitStack() as stack:
        root = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        storage = _build_storage(stack, measurement, root)
        persistence = build_persistence(
            WarehouseDependencies(storage=storage, object_store=build_object_store(storage))
        )
        stack.callback(persistence.stop)
        yield persistence.warehouse, find_workflows_url(storage)


def _build_storage(stack: ExitStack, measurement: Measurement, root: Path) -> StorageConfig:
    if measurement.kind is not WarehouseKind.POSTGRESQL:
        return StorageConfig(warehouse_kind=measurement.kind, root_path=str(root))
    settings = _build_postgresql_settings(measurement, stack.enter_context(_start_database()))
    return StorageConfig.model_validate(
        {
            "warehouse_kind": measurement.kind,
            "root_path": str(root),
            "warehouse_settings": settings,
        }
    )


def _build_postgresql_settings(measurement: Measurement, url: str) -> dict[str, object]:
    settings: dict[str, object] = {"url": url}
    if measurement.command_timeout_seconds is not None:
        settings["limits"] = PostgresqlLimits(
            command_timeout_seconds=measurement.command_timeout_seconds,
            call_timeout_seconds=max(
                measurement.command_timeout_seconds, PostgresqlLimits().call_timeout_seconds
            ),
        )
    return settings


@contextmanager
def _start_database() -> Iterator[str]:
    with run_embedded_server() as server:
        yield from create_test_database(build_server_url(server))


# 3. The job, through a served app


def measure_job(measurement: Measurement) -> JobTimes:
    """The measured file goes first, so it pays what a server pays once, and on PostgreSQL it
    meets no plan made while the tables were small. The small file's time after it is the
    job's own cost."""
    with ExitStack() as stack:
        root = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        storage = _build_storage(stack, measurement, root)
        base_url = stack.enter_context(_serve(storage, root))
        with httpx2.Client(base_url=f"{base_url}api", timeout=_JOB_TIMEOUT_SECONDS) as client:
            client.post("/projects", json={"name": _PROJECT}).raise_for_status()
            measured = _time_import_job(client, measurement.file, "measured")
            small = root / "small.nc"
            write_generator_network(small, _WARM_UP_GENERATORS, _WARM_UP_HOURS)
            return JobTimes(measured=measured, small=_time_import_job(client, small, "small"))


def _time_import_job(client: httpx2.Client, file: Path, name: str) -> JobTime:
    started = time.perf_counter()
    with file.open("rb") as content:
        response = client.post(
            f"/projects/{_PROJECT}/networks:import",
            params={"name": name, "format": _FORMAT},
            files={"file": (file.name, content, "application/octet-stream")},
        )
    response.raise_for_status()
    upload_seconds = time.perf_counter() - started
    finished = _wait_for_import(client, response.json()["id"])
    return JobTime(
        upload_seconds=upload_seconds,
        queued_seconds=_calculate_seconds_between(finished["submitted_at"], finished["started_at"]),
        running_seconds=_calculate_seconds_between(finished["started_at"], finished["finished_at"]),
        total_seconds=time.perf_counter() - started,
        status=finished["status"],
        error=finished["error"],
    )


def _wait_for_import(client: httpx2.Client, import_id: str) -> dict[str, Any]:
    deadline = time.monotonic() + _JOB_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        body: dict[str, Any] = client.get(f"/imports/{import_id}").raise_for_status().json()
        if body["status"] in _TERMINAL_IMPORT_STATUSES:
            return body
        time.sleep(_POLL_SECONDS)
    raise TimeoutError(f"import {import_id} did not end in {_JOB_TIMEOUT_SECONDS} s")


def _calculate_seconds_between(earlier: str, later: str) -> float:
    return float((pd.Timestamp(later) - pd.Timestamp(earlier)).total_seconds())


@contextmanager
def _serve(storage: StorageConfig, root: Path) -> Iterator[str]:
    config = root / "config.json"
    document = {
        "storage": storage.model_dump(mode="json", exclude_unset=True),
        "http_server": {"port": 0},
    }
    config.write_text(json.dumps(document))
    command = ["tz-ps-conductor", "serve", "--no-open", "--stop-on-stdin-close"]
    environment = {**os.environ, "TZ_PS_CONDUCTOR_CONFIG": str(config)}
    with subprocess.Popen(
        command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=environment
    ) as server:
        try:
            yield _read_listening_url(server)
        finally:
            assert server.stdin is not None
            server.stdin.close()
            server.wait()


def _read_listening_url(server: subprocess.Popen[str]) -> str:
    assert server.stdout is not None
    for line in server.stdout:
        if line.startswith("{"):
            event = json.loads(line)
            if event.get("event") == "listening":
                return str(event["url"])
    raise RuntimeError(f"the server stopped with exit code {server.wait()} before it listened")


# 4. The synthetic file of many generators


def write_generator_network(
    path: Path, generator_count: int, hour_count: int = _HOURS_IN_A_YEAR
) -> None:
    """One load for each bus carries the only series, so the file holds many components and
    few series values."""
    network = pypsa.Network()
    network.set_snapshots(pd.date_range("2013-01-01", periods=hour_count, freq="h").to_list())
    bus_count = max(1, generator_count // _GENERATORS_FOR_EACH_BUS)
    buses = [f"bus_{index}" for index in range(bus_count)]
    network.add("Bus", buses)
    random = np.random.default_rng(seed=1)
    loads = pd.DataFrame(
        random.random((hour_count, bus_count)), index=network.snapshots, columns=buses
    )
    network.add("Load", buses, bus=buses, p_set=loads)
    names = [f"gen_{index}" for index in range(generator_count)]
    network.add(
        "Generator",
        names,
        bus=[buses[index % bus_count] for index in range(generator_count)],
        p_nom=random.random(generator_count) * 100,
        marginal_cost=random.random(generator_count) * 50,
    )
    network.export_to_netcdf(path)


if __name__ == "__main__":
    main()
