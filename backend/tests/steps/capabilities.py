from __future__ import annotations

import importlib
import importlib.metadata
import json
import shutil
import sys
import textwrap
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest

# Imported here, at collection, for its effect: PostgresServer fixes its socket directory
# from HOME when first imported, and isolated_home's HOME makes that path too long for a
# socket, so a server first imported inside a scenario cannot start.
import tz_ps_testing.postgresql  # noqa: F401
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse import WarehouseKind
from tz_ps_ports import NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP

from tests.steps.api_client import build_client, build_client_on, build_config
from tests.steps.api_lifecycle import LifecycleContext, _body, _start
from tests.steps.framework_description import FrameworkReadContext, _first_etag, _send
from tests.support.stand_in_mac import MAC_STUB_GIT, pretend_to_be_a_mac
from tz_ps_conductor import dependencies
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies

CAPABILITIES_URL = "/api/capabilities"
_EXAMPLE_PACKAGE = "example_file_formats"
_READ = "    def read(self, path):\n        return path\n"
_WRITE = "    def write(self, model, path):\n        return None\n"


@dataclass
class FileFormatPackageContext:
    installed: list[Path] = field(default_factory=list)


@pytest.fixture
def file_format_package_context() -> Iterator[FileFormatPackageContext]:
    context = FileFormatPackageContext()
    yield context
    # The module keeps the removed folder as its path, so a later test would read it.
    sys.modules.pop(_EXAMPLE_PACKAGE, None)


@dataclass(frozen=True)
class StandInFormat:
    slug: str
    framework: str
    members: str


def _install_format_package(
    context: FileFormatPackageContext,
    site: Path,
    monkeypatch: pytest.MonkeyPatch,
    stand_in: StandInFormat,
) -> None:
    site.mkdir()
    monkeypatch.syspath_prepend(str(site))
    (site / f"{_EXAMPLE_PACKAGE}.py").write_text(_build_format_class(stand_in), encoding="utf-8")
    metadata = site / f"{_EXAMPLE_PACKAGE}-1.0.dist-info"
    metadata.mkdir()
    (metadata / "METADATA").write_text(
        f"Metadata-Version: 2.1\nName: {_EXAMPLE_PACKAGE}\nVersion: 1.0\n", encoding="utf-8"
    )
    (metadata / "entry_points.txt").write_text(
        f"[{NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP}]\n"
        f"{stand_in.slug} = {_EXAMPLE_PACKAGE}:Example\n",
        encoding="utf-8",
    )
    importlib.invalidate_caches()
    context.installed.append(site)


# Keyed by the word a stand-in format's slug ends with, so a scenario picks an extension
# by naming the format "example-parquet" rather than "example-netcdf".
_STAND_IN_EXTENSIONS = {"netcdf": ".nc", "yaml": ".yaml", "parquet": ".parquet"}


def _build_format_class(stand_in: StandInFormat) -> str:
    bases = ", ".join(_list_bases(stand_in.members))
    extension = _STAND_IN_EXTENSIONS[stand_in.slug.rsplit("-", 1)[-1]]
    is_self_contained = extension != ".yaml"
    header = textwrap.dedent(
        f"""\
        from tz_ps_ports import {bases}


        class Example({bases}):
            format = {stand_in.slug!r}
            framework = {stand_in.framework!r}
            title = "Example"
            file_extension = {extension!r}
            is_self_contained = {is_self_contained!r}
        """
    )
    return header + stand_in.members


def _list_bases(members: str) -> list[str]:
    abilities = ((_READ, "NetworkFileReader"), (_WRITE, "NetworkFileWriter"))
    return [base for member, base in abilities if member in members]


@given(
    parsers.re(
        r'an installed file package that advertises a format "(?P<file_format>[^"]+)" whose class '
        r"(?P<ability>reads and writes|only reads|only reads files that name other files)$"
    )
)
def _(
    file_format_package_context: FileFormatPackageContext,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    file_format: str,
    ability: str,
) -> None:
    members = _READ + _WRITE if ability == "reads and writes" else _READ
    _install_format_package(
        file_format_package_context,
        tmp_path / "site-packages",
        monkeypatch,
        StandInFormat(file_format, "Example", members),
    )


@given(
    parsers.re(
        r'an installed file package that advertises a format "(?P<file_format>[^"]+)" for '
        r'framework "(?P<framework>[^"]+)" whose class only reads$'
    )
)
def _(
    file_format_package_context: FileFormatPackageContext,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    file_format: str,
    framework: str,
) -> None:
    _install_format_package(
        file_format_package_context,
        tmp_path / "site-packages",
        monkeypatch,
        StandInFormat(file_format, framework, _READ),
    )


@given("an installation where no file package advertises a network file format")
def _(monkeypatch: pytest.MonkeyPatch) -> None:
    real = importlib.metadata.entry_points

    def without_any_file_format(*, group: str) -> Any:
        if group == NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP:
            return importlib.metadata.EntryPoints()
        return real(group=group)

    monkeypatch.setattr(importlib.metadata, "entry_points", without_any_file_format)


@when("the file package is removed")
def _(file_format_package_context: FileFormatPackageContext) -> None:
    for site in file_format_package_context.installed:
        shutil.rmtree(site)
    sys.modules.pop(_EXAMPLE_PACKAGE, None)
    importlib.invalidate_caches()


@dataclass
class RunHistoryContext:
    failure: Exception | None = None


@pytest.fixture
def run_history_context() -> RunHistoryContext:
    return RunHistoryContext()


@given("a running API whose config names no warehouse kind, on a machine without git")
def _(lifecycle_context: LifecycleContext, monkeypatch: pytest.MonkeyPatch) -> None:
    which = shutil.which
    monkeypatch.setattr(
        shutil,
        "which",
        lambda name, *args, **kwargs: None if name == "git" else which(name, *args, **kwargs),
    )
    monkeypatch.delenv(ENV_VAR, raising=False)
    clear_dependencies()
    _start(lifecycle_context, build_client(lifecycle_context.stack))


@given(
    parsers.parse(
        "a running API whose config names no warehouse kind and holds the warehouse settings "
        "{settings}, on a machine without git"
    )
)
def _(lifecycle_context: LifecycleContext, monkeypatch: pytest.MonkeyPatch, settings: str) -> None:
    which = shutil.which
    monkeypatch.setattr(
        shutil,
        "which",
        lambda name, *args, **kwargs: None if name == "git" else which(name, *args, **kwargs),
    )
    storage = {"warehouse_settings": json.loads(settings)}
    _start(lifecycle_context, build_client_on(lifecycle_context.stack, monkeypatch, storage))


@given("a running API whose config names no warehouse kind, on a machine with git")
def _(lifecycle_context: LifecycleContext, monkeypatch: pytest.MonkeyPatch) -> None:
    which = shutil.which
    monkeypatch.setattr(
        shutil,
        "which",
        lambda name, *args, **kwargs: (
            "/usr/local/bin/git" if name == "git" else which(name, *args, **kwargs)
        ),
    )
    monkeypatch.delenv(ENV_VAR, raising=False)
    clear_dependencies()
    _start(lifecycle_context, build_client(lifecycle_context.stack))


@given(
    "a running API whose config names no warehouse kind, on a Mac whose only git is the stub "
    "without the Command Line Tools"
)
def _(lifecycle_context: LifecycleContext, monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    pretend_to_be_a_mac(monkeypatch, tmp_path, git=MAC_STUB_GIT, has_command_line_tools=False)
    monkeypatch.delenv(ENV_VAR, raising=False)
    clear_dependencies()
    _start(lifecycle_context, build_client(lifecycle_context.stack))


@given("a running API against an empty warehouse that keeps no run values")
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    request: pytest.FixtureRequest,
) -> None:
    storage = {
        "warehouse_kind": WarehouseKind.POSTGRESQL.value,
        "warehouse_settings": {"url": request.getfixturevalue("postgresql_url")},
    }
    _start(lifecycle_context, build_client_on(lifecycle_context.stack, monkeypatch, storage))


@when("the capabilities are read")
def _(lifecycle_context: LifecycleContext, framework_read_context: FrameworkReadContext) -> None:
    framework_read_context.first = _send(lifecycle_context, CAPABILITIES_URL)


@when("the capabilities are read again with the ETag they were served")
def _(lifecycle_context: LifecycleContext, framework_read_context: FrameworkReadContext) -> None:
    _send(lifecycle_context, CAPABILITIES_URL, _first_etag(framework_read_context))


@when(parsers.parse("the server restarts against an empty {backend} warehouse"))
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
    backend: str,
) -> None:
    client = build_client_on(lifecycle_context.stack, monkeypatch, storage_by_backend[backend])
    _start(lifecycle_context, client)


@then(parsers.parse('network history is available, because "{reason}"'))
def _(lifecycle_context: LifecycleContext, reason: str) -> None:
    history = _body(lifecycle_context)["network_history"]
    assert (history["is_available"], history["reason"]) == (True, reason), history


@then(parsers.parse('network history is not available, because "{reason}"'))
def _(lifecycle_context: LifecycleContext, reason: str) -> None:
    history = _body(lifecycle_context)["network_history"]
    assert (history["is_available"], history["reason"]) == (False, reason), history


@then(parsers.parse('the network history detail is "{detail}"'))
def _(lifecycle_context: LifecycleContext, detail: str) -> None:
    assert _body(lifecycle_context)["network_history"]["detail"] == detail


@then(parsers.parse('run measures are available, because "{reason}"'))
def _(lifecycle_context: LifecycleContext, reason: str) -> None:
    measures = _body(lifecycle_context)["run_measures"]
    assert (measures["is_available"], measures["reason"]) == (True, reason), measures


@then(parsers.parse('run measures are not available, because "{reason}"'))
def _(lifecycle_context: LifecycleContext, reason: str) -> None:
    measures = _body(lifecycle_context)["run_measures"]
    assert (measures["is_available"], measures["reason"]) == (False, reason), measures


@then(parsers.parse('the run measures detail is "{detail}"'))
def _(lifecycle_context: LifecycleContext, detail: str) -> None:
    assert _body(lifecycle_context)["run_measures"]["detail"] == detail


@given("a running API against an empty versioned warehouse, with no workflow engine")
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, str]],
) -> None:
    """No package announces the engine, as an image without `tz-ps-workflow` leaves it."""
    monkeypatch.setattr(dependencies, "discover_workflow_runs", lambda *_: None)
    _start(
        lifecycle_context,
        build_client_on(lifecycle_context.stack, monkeypatch, storage_by_backend["versioned"]),
    )


@then(parsers.parse('workflow runs are available, because "{reason}"'))
def _(lifecycle_context: LifecycleContext, reason: str) -> None:
    runs = _body(lifecycle_context)["workflow_runs"]
    assert (runs["is_available"], runs["reason"]) == (True, reason), runs


@then(parsers.parse('workflow runs are not available, because "{reason}"'))
def _(lifecycle_context: LifecycleContext, reason: str) -> None:
    runs = _body(lifecycle_context)["workflow_runs"]
    assert (runs["is_available"], runs["reason"]) == (False, reason), runs


@then(parsers.parse('the workflow runs detail is "{detail}"'))
def _(lifecycle_context: LifecycleContext, detail: str) -> None:
    assert _body(lifecycle_context)["workflow_runs"]["detail"] == detail


@given("a running API that keeps every run of each workflow")
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, object],
) -> None:
    config = build_config(default_storage, {"run_history": {"kept_runs": "every"}})
    monkeypatch.setenv(ENV_VAR, json.dumps(config))
    clear_dependencies()
    _start(lifecycle_context, build_client(lifecycle_context.stack))


@given(parsers.parse('a config that keeps "{kept_runs}" runs'))
def _(
    run_history_context: RunHistoryContext,
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, object],
    kept_runs: str,
) -> None:
    config = build_config(default_storage, {"run_history": {"kept_runs": kept_runs}})
    monkeypatch.setenv(ENV_VAR, json.dumps(config))
    clear_dependencies()
    run_history_context.failure = None


@when("the API starts")
def _(run_history_context: RunHistoryContext, lifecycle_context: LifecycleContext) -> None:
    try:
        _start(lifecycle_context, build_client(lifecycle_context.stack))
    except Exception as error:  # noqa: BLE001
        run_history_context.failure = error


@then(parsers.parse('the start fails, naming the "{key}" config'))
def _(run_history_context: RunHistoryContext, key: str) -> None:
    failure = run_history_context.failure
    assert failure is not None, "the API started"
    assert key in str(failure), str(failure)


@then(parsers.parse('run history is available, because "{reason}"'))
def _(lifecycle_context: LifecycleContext, reason: str) -> None:
    history = _body(lifecycle_context)["run_history"]
    assert (history["is_available"], history["reason"]) == (True, reason), history


@then(parsers.parse('run history is not available, because "{reason}"'))
def _(lifecycle_context: LifecycleContext, reason: str) -> None:
    history = _body(lifecycle_context)["run_history"]
    assert (history["is_available"], history["reason"]) == (False, reason), history


@then(parsers.parse('the run history detail is "{detail}"'))
def _(lifecycle_context: LifecycleContext, detail: str) -> None:
    assert _body(lifecycle_context)["run_history"]["detail"] == detail


@then(parsers.parse('network files are available, because "{reason}"'))
def _(lifecycle_context: LifecycleContext, reason: str) -> None:
    files = _body(lifecycle_context)["network_files"]
    assert (files["is_available"], files["reason"]) == (True, reason), files


@then(parsers.parse('network files are not available, because "{reason}"'))
def _(lifecycle_context: LifecycleContext, reason: str) -> None:
    files = _body(lifecycle_context)["network_files"]
    assert (files["is_available"], files["reason"], files["formats"]) == (False, reason, []), files


@then(parsers.parse('the network files detail is "{detail}"'))
def _(lifecycle_context: LifecycleContext, detail: str) -> None:
    assert _body(lifecycle_context)["network_files"]["detail"] == detail


@then(
    parsers.parse(
        'the network files list "{file_format}", titled "{title}", for framework "{framework}" '
        'with the file extension "{extension}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    file_format: str,
    title: str,
    framework: str,
    extension: str,
) -> None:
    listed = _find_listed_format(lifecycle_context, file_format)
    described = (listed["title"], listed["framework"], listed["file_extension"])
    assert described == (title, framework, extension), listed


@then(
    parsers.re(
        r'the network file format "(?P<file_format>[^"]+)" (?P<import_>can|cannot) import '
        r"and (?P<export>can|cannot) export$"
    )
)
def _(lifecycle_context: LifecycleContext, file_format: str, import_: str, export: str) -> None:
    listed = _find_listed_format(lifecycle_context, file_format)
    expected = (import_ == "can", export == "can")
    assert (listed["can_import"], listed["can_export"]) == expected, listed


@then(parsers.parse('the network files do not list "{file_format}"'))
def _(lifecycle_context: LifecycleContext, file_format: str) -> None:
    listed = [entry["format"] for entry in _body(lifecycle_context)["network_files"]["formats"]]
    assert file_format not in listed, listed


def _find_listed_format(context: LifecycleContext, file_format: str) -> dict[str, Any]:
    formats = _body(context)["network_files"]["formats"]
    matches = [entry for entry in formats if entry["format"] == file_format]
    assert len(matches) == 1, formats
    return dict(matches[0])


@given("a running API against an empty versioned warehouse, with no workflow engine")
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, str]],
) -> None:
    """No package announces the engine, as an image without `tz-ps-workflow` leaves it."""
    monkeypatch.setattr(dependencies, "discover_workflow_runs", lambda *_: None)
    _start(
        lifecycle_context,
        build_client_on(lifecycle_context.stack, monkeypatch, storage_by_backend["versioned"]),
    )


@then(parsers.parse('workflow runs are available, because "{reason}"'))
def _(lifecycle_context: LifecycleContext, reason: str) -> None:
    runs = _body(lifecycle_context)["workflow_runs"]
    assert (runs["is_available"], runs["reason"]) == (True, reason), runs


@then(parsers.parse('workflow runs are not available, because "{reason}"'))
def _(lifecycle_context: LifecycleContext, reason: str) -> None:
    runs = _body(lifecycle_context)["workflow_runs"]
    assert (runs["is_available"], runs["reason"]) == (False, reason), runs


@then(parsers.parse('the workflow runs detail is "{detail}"'))
def _(lifecycle_context: LifecycleContext, detail: str) -> None:
    assert _body(lifecycle_context)["workflow_runs"]["detail"] == detail
