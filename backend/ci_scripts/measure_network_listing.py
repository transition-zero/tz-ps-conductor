"""Time the network and project listings, a save and a rename through a served app on git.

The script uses only the standard library and the HTTP API, so one copy measures any
checkout. ``--backend`` names the checkout's ``backend`` folder, whose ``.venv`` serves.

- ``seed --backend <dir> --root <dir> --out <file>`` fills an empty storage root with
  ``--projects`` projects of ``--networks`` networks each, and records the median save.
- ``time --backend <dir> --root <dir> --out <file>`` starts a server on a filled root, records
  the start and the median of ``--repeats`` calls of each operation, and then counts the files.
  It leaves the root as it found it, but for the new networks it saves, so it can run again.
- ``report --heading <text> <label>=<file> ...`` prints one Markdown table, with a column
  for each file and the ratio of the second column to the first.

``--out`` merges into an existing file, so ``seed`` and ``time`` can write one file.
"""

from __future__ import annotations

import argparse
import http.client
import json
import os
import shutil
import statistics
import subprocess
import sys
import threading
import time
import uuid
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

_SERVER_COMMAND = "tz-ps-composer"
_FRAMEWORK = "pypsa"
_TIMESTEPS = [f"2025-01-01T{hour:02d}:00" for hour in range(24)]
_DEFAULT_PROJECTS = 10
_DEFAULT_NETWORKS = 20
_DEFAULT_REPEATS = 3
# Home shows the six networks that changed last.
_HOME_PAGE_SIZE = 6
_PAGE_SIZE = 50
# A guard against a hang: on Windows, one listing of the base can take minutes.
_REQUEST_TIMEOUT_SECONDS = 3_600.0
_MILLISECONDS_IN_A_SECOND = 1_000
_TIMED_ROWS = {
    "fill_save": "Save a new network, while the root fills (ms)",
    "start": "Start the server (ms)",
    "newest_networks": "`GET /networks`, the newest 6 (Home) (ms)",
    "last_network_page": "`GET /networks`, the last page of 50 by name (ms)",
    "projects": "`GET /projects`, newest first (ms)",
    "one_project": "`GET /projects/{project}` (ms)",
    "project_networks": "`GET /projects/{project}/networks` (ms)",
    "create_network": "Save a new network (ms)",
    "rename_network": "Rename a network (ms)",
}
_COUNTED_ROWS = {
    "files": "Files in the root",
    "loose_objects": "Loose git objects in the root",
}
_GIT_OBJECT_FOLDER_NAME_LENGTH = 2


@dataclass(frozen=True)
class Server:
    connection: http.client.HTTPConnection
    start_seconds: float


def main() -> None:
    arguments = _build_parser().parse_args()
    arguments.run(arguments)


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="measure_network_listing.py")
    commands = parser.add_subparsers(required=True)
    _add_seed_command(commands)
    _add_time_command(commands)
    report = commands.add_parser("report")
    report.add_argument("--heading", required=True)
    report.add_argument("columns", nargs="+", metavar="label=file")
    report.set_defaults(run=lambda arguments: print(_build_report_from_files(arguments)))
    return parser


def _add_seed_command(commands: argparse._SubParsersAction[argparse.ArgumentParser]) -> None:
    seed_parser = _add_measure_command(commands, "seed")
    seed_parser.add_argument("--projects", type=int, default=_DEFAULT_PROJECTS)
    seed_parser.add_argument("--networks", type=int, default=_DEFAULT_NETWORKS)
    seed_parser.set_defaults(
        run=lambda arguments: _merge_into(
            arguments.out,
            seed(arguments.backend, arguments.root, arguments.projects, arguments.networks),
        )
    )


def _add_time_command(commands: argparse._SubParsersAction[argparse.ArgumentParser]) -> None:
    time_parser = _add_measure_command(commands, "time")
    time_parser.add_argument("--repeats", type=int, default=_DEFAULT_REPEATS)
    time_parser.set_defaults(
        run=lambda arguments: _merge_into(
            arguments.out, time_operations(arguments.backend, arguments.root, arguments.repeats)
        )
    )


def _add_measure_command(
    commands: argparse._SubParsersAction[argparse.ArgumentParser], name: str
) -> argparse.ArgumentParser:
    command = commands.add_parser(name)
    command.add_argument("--backend", type=Path, required=True)
    command.add_argument("--root", type=Path, required=True)
    command.add_argument("--out", type=Path, required=True)
    return command


def _merge_into(out: Path, results: dict[str, float]) -> None:
    held = json.loads(out.read_text(encoding="utf-8")) if out.is_file() else {}
    out.write_text(json.dumps({**held, **results}, indent=2), encoding="utf-8")


# 1. Seed: fill an empty root


def seed(backend: Path, root: Path, project_count: int, network_count: int) -> dict[str, float]:
    with _serve(backend, root) as server:
        save_seconds = [
            seconds
            for project in _create_projects(server.connection, project_count)
            for seconds in _fill_project(server.connection, project, network_count)
        ]
    return {"fill_save": statistics.median(save_seconds)}


def _fill_project(
    connection: http.client.HTTPConnection, project: str, network_count: int
) -> list[float]:
    save_seconds = [
        _time_call(partial(_create_network, connection, project, network))
        for network in _build_network_names(network_count)
    ]
    print(f"filled {project}", file=sys.stderr, flush=True)
    return save_seconds


def _create_projects(connection: http.client.HTTPConnection, count: int) -> list[str]:
    names = [_build_project_name(index) for index in range(count)]
    for name in names:
        _request(connection, "POST", "/api/projects", {"name": name})
    return names


def _create_network(connection: http.client.HTTPConnection, project: str, name: str) -> None:
    body = {"name": name, "framework": _FRAMEWORK, "timesteps": _TIMESTEPS}
    _request(connection, "POST", f"/api/projects/{project}/networks", body)


def _build_project_name(index: int) -> str:
    return f"project-{index:03d}"


def _build_network_names(count: int) -> list[str]:
    return [f"network-{index:04d}" for index in range(count)]


# 2. Time: each operation on a filled root


def time_operations(backend: Path, root: Path, repeats: int) -> dict[str, float]:
    with _serve(backend, root) as server:
        calls = _build_read_calls(server.connection)
        results = {name: _time_median(call, repeats) for name, call in calls.items()}
        results["create_network"] = _time_creates(server.connection, repeats)
        results["rename_network"] = _time_renames(server.connection, repeats)
    return {"start": server.start_seconds, **results, **count_files(root)}


def _build_read_calls(connection: http.client.HTTPConnection) -> dict[str, Callable[[], object]]:
    project = f"/api/projects/{_build_project_name(0)}"
    last_offset = max(0, _count_networks(connection) - _PAGE_SIZE)
    paths = {
        "newest_networks": f"/api/networks?sort=-updated_at&limit={_HOME_PAGE_SIZE}",
        "last_network_page": f"/api/networks?sort=name&limit={_PAGE_SIZE}&offset={last_offset}",
        "projects": "/api/projects?sort=-last_updated_at",
        "one_project": project,
        "project_networks": f"{project}/networks",
    }
    return {name: _build_get_call(connection, path) for name, path in paths.items()}


def _build_get_call(connection: http.client.HTTPConnection, path: str) -> Callable[[], object]:
    return lambda: _request(connection, "GET", path)


def _count_networks(connection: http.client.HTTPConnection) -> int:
    page = _request(connection, "GET", "/api/networks?limit=1")
    return int(page["total"])


def _time_creates(connection: http.client.HTTPConnection, repeats: int) -> float:
    """Each name is new, so a later run on the same root saves new networks too."""
    project = _build_project_name(0)
    creates = [
        partial(_create_network, connection, project, f"timed-{uuid.uuid4().hex[:12]}")
        for _ in range(repeats)
    ]
    return statistics.median(_time_call(create) for create in creates)


def _time_renames(connection: http.client.HTTPConnection, repeats: int) -> float:
    """Each repeat renames there and back, so the root ends with the names it started with."""
    networks = f"/api/projects/{_build_project_name(0)}/networks"
    name = _build_network_names(1)[0]
    there_and_back = [(name, f"renamed-{name}"), (f"renamed-{name}", name)] * repeats
    renames = [
        _build_rename_call(connection, f"{networks}/{old_name}", new_name)
        for old_name, new_name in there_and_back
    ]
    return statistics.median(_time_call(rename) for rename in renames)


def _build_rename_call(
    connection: http.client.HTTPConnection, path: str, new_name: str
) -> Callable[[], object]:
    return lambda: _request(connection, "PATCH", path, {"name": new_name})


def _time_median(call: Callable[[], object], repeats: int) -> float:
    return statistics.median(_time_call(call) for _ in range(repeats))


def _time_call(call: Callable[[], object]) -> float:
    started = time.perf_counter()
    call()
    return time.perf_counter() - started


def count_files(root: Path) -> dict[str, float]:
    folders = list(os.walk(root))
    loose_objects = sum(
        len(files) for folder, _, files in folders if _is_loose_object_folder(Path(folder))
    )
    return {
        "files": sum(len(files) for _, _, files in folders),
        "loose_objects": loose_objects,
    }


def _is_loose_object_folder(folder: Path) -> bool:
    return folder.parent.name == "objects" and len(folder.name) == _GIT_OBJECT_FOLDER_NAME_LENGTH


# 3. The served app and its HTTP calls


@contextmanager
def _serve(backend: Path, root: Path) -> Iterator[Server]:
    """The start runs from the process start to the server's ``listening`` event."""
    command = [_find_server(backend), "serve", "--no-open", "--stop-on-stdin-close"]
    started = time.perf_counter()
    with subprocess.Popen(
        command,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        env={**os.environ, "TZ_PS_COMPOSER_CONFIG": _build_config(root)},
    ) as process:
        try:
            yield _build_server(process, started)
        finally:
            _stop(process)


def _find_server(backend: Path) -> str:
    folder = backend / ".venv" / ("Scripts" if sys.platform == "win32" else "bin")
    found = shutil.which(_SERVER_COMMAND, path=str(folder))
    if found is None:
        raise FileNotFoundError(f"no {_SERVER_COMMAND} in {folder}: run `uv sync` in {backend}")
    return found


def _build_config(root: Path) -> str:
    storage = {"warehouse_kind": "GIT", "root_path": str(root.resolve())}
    return json.dumps({"storage": storage, "http_server": {"port": 0}})


def _build_server(process: subprocess.Popen[str], started: float) -> Server:
    url = urlsplit(_read_listening_url(process))
    start_seconds = time.perf_counter() - started
    _pass_output_through(process)
    connection = http.client.HTTPConnection(
        url.hostname or "", url.port, timeout=_REQUEST_TIMEOUT_SECONDS
    )
    return Server(connection, start_seconds)


def _read_listening_url(process: subprocess.Popen[str]) -> str:
    assert process.stdout is not None
    for line in process.stdout:
        sys.stderr.write(line)
        if line.startswith("{") and json.loads(line).get("event") == "listening":
            return str(json.loads(line)["url"])
    raise RuntimeError(f"the server stopped with exit code {process.wait()} before it listened")


def _pass_output_through(process: subprocess.Popen[str]) -> None:
    """A full pipe would block the server, so its output is read until it stops."""
    assert process.stdout is not None
    threading.Thread(
        target=shutil.copyfileobj, args=(process.stdout, sys.stderr), daemon=True
    ).start()


def _stop(process: subprocess.Popen[str]) -> None:
    assert process.stdin is not None
    process.stdin.close()
    process.wait()


def _request(
    connection: http.client.HTTPConnection, method: str, path: str, body: object = None
) -> Any:
    content = None if body is None else json.dumps(body)
    headers = {} if body is None else {"Content-Type": "application/json"}
    connection.request(method, path, body=content, headers=headers)
    response = connection.getresponse()
    answer = response.read()
    if response.status >= http.HTTPStatus.MULTIPLE_CHOICES:
        raise RuntimeError(f"{method} {path} answered {response.status}: {answer[:500]!r}")
    return json.loads(answer) if answer else None


# 4. The report


def _build_report_from_files(arguments: argparse.Namespace) -> str:
    columns = [_read_column(column) for column in arguments.columns]
    return build_report(arguments.heading, columns)


def _read_column(column: str) -> tuple[str, dict[str, float]]:
    label, _, path = column.partition("=")
    return label, json.loads(Path(path).read_text(encoding="utf-8"))


def build_report(heading: str, columns: list[tuple[str, dict[str, float]]]) -> str:
    labels = [label for label, _ in columns]
    ratio = [f"{labels[1]} ÷ {labels[0]}"] if len(columns) > 1 else []
    header = ["Measure", *labels, *ratio]
    results = [result for _, result in columns]
    lines = [_build_line(header), _build_line(["---", *["---:"] * (len(header) - 1)])]
    lines += [
        _build_row(_TIMED_ROWS[name], name, results, _format_milliseconds) for name in _TIMED_ROWS
    ]
    lines += [
        _build_row(_COUNTED_ROWS[name], name, results, _format_count) for name in _COUNTED_ROWS
    ]
    return "\n".join([f"### {heading}", "", *lines])


def _build_row(
    label: str, name: str, columns: list[dict[str, float]], format_value: Callable[[float], str]
) -> str:
    values = [column.get(name) for column in columns]
    cells = ["n/a" if value is None else format_value(value) for value in values]
    ratio = [_format_ratio(values[1], values[0])] if len(columns) > 1 else []
    return _build_line([label, *cells, *ratio])


def _format_milliseconds(seconds: float) -> str:
    return f"{seconds * _MILLISECONDS_IN_A_SECOND:,.1f}"


def _format_count(count: float) -> str:
    return f"{count:,.0f}"


def _format_ratio(numerator: float | None, denominator: float | None) -> str:
    if numerator is None or not denominator:
        return "n/a"
    return f"{numerator / denominator:.2f}"


def _build_line(cells: list[str]) -> str:
    return "| " + " | ".join(cells) + " |"


if __name__ == "__main__":
    main()
