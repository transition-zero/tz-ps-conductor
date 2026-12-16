"""The steps here share ``lifecycle_context`` with api_lifecycle.py."""

from __future__ import annotations

import json
import tempfile
import time
from collections import Counter
from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pandas as pd
import pypsa
import pytest
import xarray as xr
from httpx2 import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_http.routes import get_import_executor_dependency

from tests.steps.api_client import (
    build_client,
    build_config,
    create_network,
    create_project,
    get,
    network_url,
    networks_url,
)
from tests.steps.api_lifecycle import LifecycleContext, _body, _client, _start
from tests.support.job_submitters import RecordingJobSubmitter
from tests.support.valley_network import (
    build_valley,
    build_valley_with_investment_periods,
    solve_in_pypsa,
)
from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor import Network, NetworkImports, Project
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.dependencies import (
    ENV_VAR,
    clear_dependencies,
    get_import_executor,
    get_import_staging_space,
    get_import_store,
    get_series_staging_space,
    get_warehouse,
)

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"
NETCDF_MEDIA_TYPE = "application/x-netcdf"
PYPSA_NETCDF = "pypsa-netcdf"
FRAMEWORK_BY_FORMAT = {PYPSA_NETCDF: "PyPSA", "calliope-netcdf": "Calliope"}
GENERATED_FILE = "big.nc"
GARBAGE_FILE = "garbage.nc"
UNNAMED_ROW_FILE = "unnamed-row.nc"
NETWORK_NAME_BY_FILE = {"unnamed-network.nc": "", "named-network.nc": "elsewhere"}
INVALID_VALUE_TYPE = "network-file-value-left-out"
IMPORT_PROBLEM_REMEDY = "Correct the value in the file, then import it again."
INVESTMENT_PERIODS_REMEDY = (
    "Write them as one flat list of timesteps, which drops the investment periods, then "
    "import the file again. Conductor does not yet solve PyPSA models with more than one "
    "investment period."
)
IMPORT_WARNING_TYPE = "network-file-warning"
_LIMIT_IN_REFUSALS = 200_000
_TERMINAL_IMPORT_STATUSES = ("succeeded", "failed", "cancelled")


def read_upload(file_name: str) -> bytes:
    if file_name == GENERATED_FILE:
        return b"\0" * (_LIMIT_IN_REFUSALS + 1)
    if file_name.lower().endswith((".yaml", ".yml")):
        return b"config:\n  init:\n    name: uploaded\n"
    if file_name == GARBAGE_FILE:
        return b"this is not a network file\n" * 64
    if file_name == UNNAMED_ROW_FILE:
        return _write_unnamed_row_file()
    if file_name in NETWORK_NAME_BY_FILE:
        return _write_network_named(NETWORK_NAME_BY_FILE[file_name])
    if file_name in _GENERATED_FILES:
        return _write_netcdf(_GENERATED_FILES[file_name]())
    if file_name in _RAW_META_BY_FILE:
        return _write_netcdf_with_raw_meta(_RAW_META_BY_FILE[file_name])
    return (FIXTURES / file_name).read_bytes()


def _write_unnamed_row_file() -> bytes:
    network = pypsa.Network(name="unnamed-row")
    network.add("Bus", "b0")
    network.add("Carrier", "coal")
    carriers = network.components["carriers"].static
    carriers.loc[""] = carriers.loc["coal"]
    carriers.loc["", "co2_emissions"] = 0.9
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / UNNAMED_ROW_FILE
        network.export_to_netcdf(str(path))
        return path.read_bytes()


def _write_network_named(name: str) -> bytes:
    network = pypsa.Network(name=name)
    network.add("Bus", ["b0", "b1"])
    network.add("Generator", "g0", bus="b0")
    return _write_netcdf(network)


def _write_netcdf(network: pypsa.Network) -> bytes:
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "network.nc"
        network.export_to_netcdf(str(path))
        return path.read_bytes()


# PyPSA always writes `meta` as JSON of a dict, so these are written over its attribute.
_RAW_META_BY_FILE = {"meta-not-json.nc": "{not json", "meta-not-an-object.nc": "[1, 2]"}


def _write_netcdf_with_raw_meta(raw: str) -> bytes:
    with tempfile.TemporaryDirectory() as directory:
        exported = Path(directory) / "exported.nc"
        _build_two_generators().export_to_netcdf(str(exported))
        with xr.open_dataset(exported) as dataset:
            loaded = dataset.load()
        loaded.attrs["meta"] = raw
        rewritten = Path(directory) / "network.nc"
        loaded.to_netcdf(rewritten)
        return rewritten.read_bytes()


def _build_two_generators() -> pypsa.Network:
    network = pypsa.Network(name="two-generators")
    network.set_snapshots(pd.date_range("2030-01-01", periods=3, freq="h"))  # type: ignore[arg-type]
    network.add("Bus", "b0")
    network.add("Generator", "g0", bus="b0", p_nom=100.0, marginal_cost=7.0)
    network.add("Generator", "g1", bus="b0", p_nom=50.0)
    return network


def _build_text_in_a_number() -> pypsa.Network:
    network = _build_two_generators()
    generators = network.components["generators"].static
    # NetCDF refuses a column mixing text and numbers, so g1's number goes in as text.
    generators["p_nom"] = ["lots", "50"]
    return network


def _build_negative_capacity() -> pypsa.Network:
    network = _build_two_generators()
    network.components["generators"].static.loc["g0", "p_nom"] = -900.0
    return network


def _build_text_in_a_series() -> pypsa.Network:
    network = _build_two_generators()
    network.components["generators"].dynamic["p_max_pu"] = pd.DataFrame(
        {"g0": ["a", "0.5", "1"], "g1": ["1", "0.5", "0.25"]}, index=network.snapshots
    )
    return network


def _build_whitespace_in_a_name() -> pypsa.Network:
    network = pypsa.Network(name="whitespace-in-a-name")
    network.set_snapshots(pd.date_range("2030-01-01", periods=3, freq="h"))  # type: ignore[arg-type]
    network.add("Bus", "b0")
    network.add("Generator", "g\xa0", bus="b0", p_nom=100.0)
    network.components["generators"].dynamic["p_max_pu"] = pd.DataFrame(
        {"g\xa0": [1.0, 0.5, 0.25]}, index=network.snapshots
    )
    return network


def _build_names_the_same_once_stripped() -> pypsa.Network:
    network = _build_two_generators()
    network.add("Generator", "g0\xa0", bus="b0", p_nom=10.0)
    return network


def _build_numbers_for_buses() -> pypsa.Network:
    network = pypsa.Network(name="numbers-for-buses")
    network.set_snapshots(pd.date_range("2030-01-01", periods=3, freq="h"))  # type: ignore[arg-type]
    network.add("Bus", ["b0", "b1"])
    network.add("Link", "l0", bus0="b0", bus1="b1", p_nom=10.0)
    links = network.components["links"].static
    # A Link cannot be built without either bus, so both refusals fail the import.
    links["bus0"] = [5]
    links["bus1"] = [6]
    return network


def _build_multi_period() -> pypsa.Network:
    network = pypsa.Network(name="multi-period")
    network.add("Bus", "b0")
    times = pd.date_range("2030-01-01", periods=2, freq="h")
    # pypsa types `snapshots` as a plain Sequence; a MultiIndex is what a multi-period
    # model carries.
    network.snapshots = pd.MultiIndex.from_product(  # type: ignore[assignment]
        [[2030, 2040], times], names=["period", "timestep"]
    )
    return network


_CAP = {
    "name": "cap",
    "expression": "sum(Generator.p_nom) <= 200",
    "description": "Fleet capacity",
}
_SHARE = {"name": "share", "expression": "sum(Generator.p_nom) >= 0.5 * sum(Generator.p_nom)"}
_BROKEN = {"name": "broken", "expression": "sum(Foo.p_nom) <= 5"}


def _build_with_constraints(constraints: object) -> pypsa.Network:
    network = _build_two_generators()
    network.meta["conductor"] = {"constraints": constraints}
    return network


def _build_with_conductor_list() -> pypsa.Network:
    network = _build_two_generators()
    network.meta["conductor"] = [_CAP]
    return network


_GENERATED_FILES: dict[str, Callable[[], pypsa.Network]] = {
    "constraints-in-meta.nc": lambda: _build_with_constraints([_CAP, _SHARE]),
    "null-constraints.nc": lambda: _build_with_constraints(None),
    "conductor-not-an-object.nc": _build_with_conductor_list,
    "constraints-repeated-in-case.nc": lambda: _build_with_constraints(
        [_CAP, {**_SHARE, "name": "CAP"}]
    ),
    "one-bad-constraint.nc": lambda: _build_with_constraints([_CAP, _BROKEN]),
    "malformed-constraints.nc": lambda: _build_with_constraints("sum(Generator.p_nom) <= 5"),
    "valid-values.nc": _build_two_generators,
    "text-in-a-number.nc": _build_text_in_a_number,
    "text-in-a-series.nc": _build_text_in_a_series,
    "negative-capacity.nc": _build_negative_capacity,
    "multi-period.nc": _build_multi_period,
    "numbers-for-buses.nc": _build_numbers_for_buses,
    "whitespace-in-a-name.nc": _build_whitespace_in_a_name,
    "names-the-same-once-stripped.nc": _build_names_the_same_once_stripped,
    "stochastic.nc": build_valley,
    "stochastic-solved.nc": lambda: solve_in_pypsa(build_valley()),
    "stochastic-three.nc": lambda: build_valley({"one": 0.5, "two": 0.25, "three": 0.25}),
    "stochastic-multi-period.nc": build_valley_with_investment_periods,
}


@dataclass
class HeldImports:
    """Stands in for the app's import executor and dispatches nothing until a step
    hands the held ids to the real one."""

    import_ids: list[str] = field(default_factory=list)

    def submit_import(self, import_id: str) -> None:
        self.import_ids.append(import_id)

    def cancel_import(self, import_id: str) -> None:
        return None


@pytest.fixture
def held_imports() -> Iterator[HeldImports]:
    yield HeldImports()


def _imports_url(project: str) -> str:
    return f"/api/projects/{project}/networks:import"


def _upload(
    context: LifecycleContext,
    project: str,
    network: str,
    file_format: str,
    file_name: str,
    body: bytes,
    title: str | None = None,
    description: str | None = None,
) -> None:
    params = {"name": network, "format": file_format}
    if title is not None:
        params["title"] = title
    if description is not None:
        params["description"] = description
    response: Response = _client(context).post(
        _imports_url(project),
        params=params,
        files={"file": (file_name, body, NETCDF_MEDIA_TYPE)},
    )
    context.response = response


def _expect_what_the_file_holds(file_name: str) -> tuple[dict[str, int], list[str]]:
    network = Network.load_network_file("pypsa", FIXTURES / file_name)
    spellings = ComponentTypeSpellings.find_for_framework("pypsa")
    assert spellings is not None
    counts = spellings.count_by_url_token(
        Counter(component.component_type for component in network.components)
    )
    return counts, list(network.timesteps)


def _assert_holds_what_the_file_holds(network: Any, file_name: str) -> None:
    counts, timesteps = _expect_what_the_file_holds(file_name)
    assert counts and timesteps, (counts, timesteps)
    assert (network["component_counts"], network["timesteps"]) == (counts, timesteps), network


def _list_staged_files() -> list[Path]:
    directory = get_import_staging_space().directory
    return sorted(directory.iterdir()) if directory.exists() else []


def _start_holding_imports(context: LifecycleContext, held: HeldImports) -> None:
    overrides = {get_import_executor_dependency: lambda: held}
    _start(context, build_client(context.stack, overrides))


@given(parsers.parse("a running API whose imports take at most {limit:d} bytes"))
def _(
    lifecycle_context: LifecycleContext,
    held_imports: HeldImports,
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, object],
    limit: int,
) -> None:
    config = build_config(default_storage, {"http_server": {"max_import_bytes": limit}})
    monkeypatch.setenv(ENV_VAR, json.dumps(config))
    clear_dependencies()
    _start_holding_imports(lifecycle_context, held_imports)


class _RefusingExecutor:
    def submit_import(self, import_id: str) -> None:
        raise RuntimeError("the queue is down")


@given("a running API whose imports cannot be queued")
def _(lifecycle_context: LifecycleContext) -> None:
    refusing = _RefusingExecutor()
    overrides = {get_import_executor_dependency: lambda: refusing}
    _start(lifecycle_context, build_client(lifecycle_context.stack, overrides))


@given("the server's home directory has a backslash in its path")
def _(isolated_home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # An OSError renders its filename with repr(), which doubles a backslash on any OS.
    home = isolated_home / "back\\slash"
    home.mkdir(parents=True)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    clear_dependencies()


@given("a running API whose imports wait to be run")
def _(lifecycle_context: LifecycleContext, held_imports: HeldImports) -> None:
    _start_holding_imports(lifecycle_context, held_imports)


@given(parsers.parse('project "{project}" exists for uploads'))
def _(lifecycle_context: LifecycleContext, project: str) -> None:
    assert create_project(_client(lifecycle_context), project).status_code == 201


@given(parsers.parse('project "{project}" holds an empty network "{network}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    assert create_network(_client(lifecycle_context), project, network).status_code == 201


@when(
    parsers.parse(
        '"{file_name}" is uploaded to project "{project}" as network "{network}" in format '
        '"{file_format}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    file_name: str,
    project: str,
    network: str,
    file_format: str,
) -> None:
    _upload(lifecycle_context, project, network, file_format, file_name, read_upload(file_name))


@when(
    parsers.parse(
        'a file of {size:d} bytes is uploaded to project "{project}" as network "{network}" in '
        'format "{file_format}"'
    )
)
def _(
    lifecycle_context: LifecycleContext, size: int, project: str, network: str, file_format: str
) -> None:
    _upload(lifecycle_context, project, network, file_format, "sized.nc", b"\0" * size)


@when(
    parsers.parse(
        'the bytes of "{file_name}" are sent to project "{project}" as network "{network}" '
        "without a form"
    )
)
def _(lifecycle_context: LifecycleContext, file_name: str, project: str, network: str) -> None:
    lifecycle_context.response = _client(lifecycle_context).post(
        _imports_url(project),
        params={"name": network, "format": PYPSA_NETCDF},
        content=read_upload(file_name),
        headers={"Content-Type": NETCDF_MEDIA_TYPE},
    )


@when(
    parsers.parse(
        'a file named with the NUL character is uploaded to project "{project}" as network '
        '"{network}"'
    )
)
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    # Built by hand, because httpx writes a NUL in a file name as %00.
    boundary = "nul-boundary"
    body = (
        (
            f'--{boundary}\r\nContent-Disposition: form-data; name="file"; '
            f'filename="example\x00.nc"\r\nContent-Type: {NETCDF_MEDIA_TYPE}\r\n\r\n'
        ).encode()
        + read_upload("example_3.nc")
        + f"\r\n--{boundary}--\r\n".encode()
    )
    lifecycle_context.response = _client(lifecycle_context).post(
        _imports_url(project),
        params={"name": network, "format": PYPSA_NETCDF},
        content=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
    )


@when(
    parsers.parse('a form with no file part is sent to project "{project}" as network "{network}"')
)
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    lifecycle_context.response = _client(lifecycle_context).post(
        _imports_url(project),
        params={"name": network, "format": PYPSA_NETCDF},
        files={"notes": (None, b"not a file")},
    )


@when("the import is fetched")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.response is not None
    location = lifecycle_context.response.headers["Location"]
    lifecycle_context.response = get(_client(lifecycle_context), location)


@when(
    parsers.parse(
        '"{file_name}" is uploaded to project "{project}" as network "{network}" titled "{title}"'
    )
)
def _(
    lifecycle_context: LifecycleContext, file_name: str, project: str, network: str, title: str
) -> None:
    body = read_upload(file_name)
    _upload(lifecycle_context, project, network, PYPSA_NETCDF, file_name, body, title)


@when(
    parsers.re(
        r'"(?P<file_name>[^"]+)" is uploaded to project "(?P<project>[^"]+)" as network '
        r'"(?P<network>[^"]+)" described as "(?P<description>[^"]*)"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    file_name: str,
    project: str,
    network: str,
    description: str,
) -> None:
    body = read_upload(file_name)
    _upload(
        lifecycle_context, project, network, PYPSA_NETCDF, file_name, body, description=description
    )


@then(
    parsers.re(
        r'network "(?P<network>[^"]+)" of "(?P<project>[^"]+)" reads back described as '
        r'"(?P<description>[^"]*)"'
    )
)
def _(lifecycle_context: LifecycleContext, network: str, project: str, description: str) -> None:
    response = get(_client(lifecycle_context), network_url(project, network))
    assert response.status_code == 200, response.text
    assert response.json()["description"] == description, response.json()


@then(
    parsers.re(
        r'the only version of network "(?P<network>[^"]+)" of "(?P<project>[^"]+)" is '
        r'described as "(?P<description>[^"]*)"'
    )
)
def _(lifecycle_context: LifecycleContext, network: str, project: str, description: str) -> None:
    response = get(_client(lifecycle_context), f"{network_url(project, network)}/versions")
    versions = response.json()["items"]
    assert [version["description"] for version in versions] == [description], versions


@when(parsers.parse('project "{project}" gains an empty network "{network}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    assert create_network(_client(lifecycle_context), project, network).status_code == 201


@when("the staged file is deleted")
def _() -> None:
    (staged,) = _list_staged_files()
    staged.unlink()


@when("the waiting import saves its network and stops before recording its outcome")
def _(held_imports: HeldImports) -> None:
    (import_id,) = held_imports.import_ids
    imports = NetworkImports(
        projects=Project.build_factory(get_warehouse(), get_series_staging_space()),
        store=get_import_store(),
        staging=get_import_staging_space(),
        executor=held_imports,
        jobs=RecordingJobSubmitter(),
    )
    assert imports.read_staged_file(import_id) is None
    imports.save_read_network(import_id)


@when("the waiting imports are run")
def _(held_imports: HeldImports) -> None:
    assert held_imports.import_ids, "no import is waiting"
    for import_id in held_imports.import_ids:
        get_import_executor().submit_import(import_id)


@when("the waiting imports are run one after another")
def _(held_imports: HeldImports) -> None:
    assert held_imports.import_ids, "no import is waiting"
    for import_id in held_imports.import_ids:
        get_import_executor().submit_import(import_id)
        deadline = time.monotonic() + TIMEOUT_SECONDS
        while get_import_store().get(import_id).outcome is None:
            assert time.monotonic() < deadline, f"import {import_id} never ended"
            time.sleep(0.02)


@when("the import is polled until it ends")
def _(lifecycle_context: LifecycleContext) -> None:
    location = f"/api/imports/{_body(lifecycle_context)['id']}"
    deadline = time.monotonic() + TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        lifecycle_context.response = get(_client(lifecycle_context), location)
        if _body(lifecycle_context)["status"] in _TERMINAL_IMPORT_STATUSES:
            return
        time.sleep(0.02)
    raise AssertionError(f"the import never ended: {_body(lifecycle_context)}")


@when(parsers.parse('import "{import_id}" is fetched'))
def _(lifecycle_context: LifecycleContext, import_id: str) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), f"/api/imports/{import_id}")


@then("the Location header points at the import")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.response is not None
    location = lifecycle_context.response.headers["Location"]
    assert location == f"/api/imports/{_body(lifecycle_context)['id']}"


@then(
    parsers.re(
        r'the import reads "(?P<status>[^"]+)" for network "(?P<network>[^"]+)" of '
        r'"(?P<project>[^"]+)" from file "(?P<file_name>[^"]+)"'
        r'(?: in format "(?P<file_format>[^"]+)")?$'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    status: str,
    network: str,
    project: str,
    file_name: str,
    file_format: str | None,
) -> None:
    body = _body(lifecycle_context)
    assert (body["status"], body["project"], body["name"], body["file_name"]) == (
        status,
        project,
        network,
        file_name,
    ), body
    file_format = file_format or PYPSA_NETCDF
    assert (body["format"], body["framework"]) == (
        file_format,
        FRAMEWORK_BY_FORMAT[file_format],
    ), body
    assert body["submitted_at"], body


@then(parsers.parse('the staged file holds the bytes of "{file_name}"'))
def _(file_name: str) -> None:
    staged = _list_staged_files()
    assert len(staged) == 1, staged
    assert staged[0].read_bytes() == read_upload(file_name)


@then("no file is staged")
def _() -> None:
    # An import records its outcome before it discards its file, so a poll can see both.
    wait_until(lambda: _list_staged_files() == [], "the staged file to be discarded")


@then(parsers.parse('the refusal names the field "{location}"'))
def _(lifecycle_context: LifecycleContext, location: str) -> None:
    errors = _body(lifecycle_context)["errors"]
    assert [error["location"] for error in errors] == [location], errors


@then(
    parsers.parse(
        'the import\'s network is "{network}" of "{project}", holding what "{file_name}" holds'
    )
)
def _(lifecycle_context: LifecycleContext, network: str, project: str, file_name: str) -> None:
    body = _body(lifecycle_context)
    imported = body["network"]
    assert imported is not None, body
    assert (imported["project"], imported["name"], imported["framework"]) == (
        project,
        network,
        "pypsa",
    ), imported
    _assert_holds_what_the_file_holds(imported, file_name)


@then(
    parsers.parse('network "{network}" of "{project}" reads back holding what "{file_name}" holds')
)
def _(lifecycle_context: LifecycleContext, network: str, project: str, file_name: str) -> None:
    response = get(_client(lifecycle_context), network_url(project, network))
    assert response.status_code == 200, response.text
    _assert_holds_what_the_file_holds(response.json(), file_name)


@then(
    parsers.parse(
        'network "{network}" of "{project}" reads back holding {buses:d} buses and '
        "{generators:d} generator"
    )
)
def _(
    lifecycle_context: LifecycleContext, network: str, project: str, buses: int, generators: int
) -> None:
    response = get(_client(lifecycle_context), network_url(project, network))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["name"] == network, body
    assert body["component_counts"] == {"buses": buses, "generators": generators}, body


@then(parsers.parse('the only version of network "{network}" of "{project}" is titled "{title}"'))
def _(lifecycle_context: LifecycleContext, network: str, project: str, title: str) -> None:
    response = get(_client(lifecycle_context), f"{network_url(project, network)}/versions")
    versions = response.json()["items"]
    assert [version["title"] for version in versions] == [title], versions
    assert versions[0]["description"].startswith("request urn:uuid:"), versions
    assert _body(lifecycle_context)["network"]["version_id"] == versions[0]["version_id"]


@then(
    parsers.parse(
        'the import failed as "{failure_reason}" with load failure "{load_failure_reason}"'
    )
)
def _(lifecycle_context: LifecycleContext, failure_reason: str, load_failure_reason: str) -> None:
    body = _body(lifecycle_context)
    assert (body["failure_reason"], body["load_failure_reason"]) == (
        failure_reason,
        load_failure_reason,
    ), body
    assert body["error"] and body["network"] is None, body


@then(parsers.parse('the import failed as "{failure_reason}" with no load failure'))
def _(lifecycle_context: LifecycleContext, failure_reason: str) -> None:
    body = _body(lifecycle_context)
    assert (body["failure_reason"], body["load_failure_reason"]) == (failure_reason, None), body
    assert body["error"] and body["network"] is None, body


@then(parsers.parse('the import\'s error names "{file_name}" and not the staged file'))
def _(lifecycle_context: LifecycleContext, file_name: str) -> None:
    body = _body(lifecycle_context)
    staged_file = get_import_store().get(body["id"]).request.staged_file
    error = body["error"]
    assert file_name in error, error
    assert Path(staged_file).stem not in error, error


@then("the import reports no warnings")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _body(lifecycle_context)
    assert body["warnings"] == [], body
    assert body["dropped_warnings"] == 0, body


def build_location(located: Mapping[str, str | None]) -> str:
    """The three fields as one dotted string, so a scenario can name a place in one word.
    Written out here rather than taken from the server, so a wrong join fails a scenario."""
    parts = (located["component_type"], located["name"], located["attribute"])
    if parts[2] is not None:
        return ".".join(part or "" for part in parts)
    return ".".join(part for part in parts[:2] if part is not None)


@then(
    parsers.parse('the import\'s only warning is located at "{location}" and names "{attribute}"')
)
def _(lifecycle_context: LifecycleContext, location: str, attribute: str) -> None:
    (warning,) = _body(lifecycle_context)["warnings"]
    assert (warning["type"], build_location(warning)) == (IMPORT_WARNING_TYPE, location), warning
    assert attribute in warning["message"], warning


@then("the import's one problem names no place in the file")
def _(lifecycle_context: LifecycleContext) -> None:
    (problem,) = _body(lifecycle_context)["problems"]
    assert (problem["component_type"], problem["name"], problem["attribute"]) == (
        None,
        None,
        None,
    ), problem


@then(parsers.parse('the import\'s problems are located at "{locations}"'))
def _(lifecycle_context: LifecycleContext, locations: str) -> None:
    problems = _body(lifecycle_context)["problems"]
    assert [build_location(problem) for problem in problems] == locations.split(", "), problems


@then(
    parsers.parse(
        'every problem says "{diagnosis}" and then that flattening drops the investment '
        "periods, which Conductor does not yet solve"
    )
)
def _(lifecycle_context: LifecycleContext, diagnosis: str) -> None:
    problems = _body(lifecycle_context)["problems"]
    assert problems, problems
    for problem in problems:
        assert diagnosis in problem["message"], problem
        assert problem["message"].endswith(INVESTMENT_PERIODS_REMEDY), problem


@then(parsers.parse('every problem says "{diagnosis}" and then what to do next'))
def _(lifecycle_context: LifecycleContext, diagnosis: str) -> None:
    problems = _body(lifecycle_context)["problems"]
    assert problems, problems
    for problem in problems:
        assert diagnosis in problem["message"], problem
        assert problem["message"].endswith(IMPORT_PROBLEM_REMEDY), problem


@then(
    parsers.parse(
        'the import\'s only warning is a value left out at "{location}", naming "{value}" '
        'and "{reason}"'
    )
)
def _(lifecycle_context: LifecycleContext, location: str, value: str, reason: str) -> None:
    (warning,) = _body(lifecycle_context)["warnings"]
    assert (warning["type"], build_location(warning)) == (INVALID_VALUE_TYPE, location), warning
    assert value in warning["message"] and reason in warning["message"], warning


@then(
    parsers.parse(
        'generator "{generator}" of network "{network}" of "{project}" holds no "{unset}" '
        "and {kept} {value:g}"
    )
)
def _(
    lifecycle_context: LifecycleContext,
    generator: str,
    network: str,
    project: str,
    unset: str,
    kept: str,
    value: float,
) -> None:
    url = f"{network_url(project, network)}/components/generators?name_prefix={generator}"
    response = get(_client(lifecycle_context), url)
    assert response.status_code == 200, response.text
    (component,) = [item for item in response.json()["items"] if item["name"] == generator]
    assert component.get(unset) is None, component
    assert component[kept] == value, component


@then(
    parsers.parse(
        'network "{network}" of "{project}" holds a "{attribute}" series for generator '
        '"{generator}" alone'
    )
)
def _(
    lifecycle_context: LifecycleContext, network: str, project: str, attribute: str, generator: str
) -> None:
    response = get(_client(lifecycle_context), f"{network_url(project, network)}/series:index")
    assert response.status_code == 200, response.text
    series = response.json()["series"]
    assert series == {"generators": {attribute: {generator: 3}}}, series


@then(parsers.parse('project "{project}" holds no network "{network}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    listed = get(_client(lifecycle_context), networks_url(project)).json()["items"]
    assert network not in [entry["name"] for entry in listed], listed


def _read_constraints(lifecycle_context: LifecycleContext, network: str, project: str) -> list[Any]:
    response = get(_client(lifecycle_context), network_url(project, network))
    assert response.status_code == 200, response.text
    return list(response.json().get("constraints") or [])


@then(parsers.parse('network "{network}" of "{project}" holds the constraints "{names}"'))
def _(lifecycle_context: LifecycleContext, network: str, project: str, names: str) -> None:
    held = _read_constraints(lifecycle_context, network, project)
    assert [constraint["name"] for constraint in held] == names.split(", "), held


@then(parsers.parse('network "{network}" of "{project}" holds no constraints'))
def _(lifecycle_context: LifecycleContext, network: str, project: str) -> None:
    assert _read_constraints(lifecycle_context, network, project) == []


@then(
    parsers.parse(
        'constraint "{name}" of network "{network}" of "{project}" reads "{expression}" '
        'described as "{description}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    name: str,
    network: str,
    project: str,
    expression: str,
    description: str,
) -> None:
    held = {c["name"]: c for c in _read_constraints(lifecycle_context, network, project)}
    assert (held[name]["expression"], held[name]["description"]) == (expression, description), held


@then(
    parsers.parse(
        'the import\'s one problem is of type "{problem_type}", names no place and says "{text}"'
    )
)
def _(lifecycle_context: LifecycleContext, problem_type: str, text: str) -> None:
    (problem,) = _body(lifecycle_context)["problems"]
    assert problem["type"] == problem_type, problem
    assert build_location(problem) == "", problem
    assert text in problem["message"], problem


@then(
    parsers.parse(
        'network "{network}" of "{project}" is stored with the labels "{first_key}" named '
        '"{first}" at {first_weight:g} and "{second_key}" named "{second}" at {second_weight:g}'
    )
)
def _(
    network: str,
    project: str,
    first_key: str,
    first: str,
    first_weight: float,
    second_key: str,
    second: str,
    second_weight: float,
) -> None:
    (dimension,) = Project.get(project).get_network(network).dimensions
    assert [(label.key, label.name) for label in dimension.labels] == [
        (first_key, first),
        (second_key, second),
    ]
    assert dimension.data == {"weight": (first_weight, second_weight)}


@then(
    parsers.parse(
        'network "{network}" of "{project}" is stored with {attribute} of {component_type} '
        '"{name}" as {plain:g}, and as {member:g} in "{key}"'
    )
)
def _(
    network: str,
    project: str,
    attribute: str,
    component_type: str,
    name: str,
    plain: float,
    member: float,
    key: str,
) -> None:
    component = Project.get(project).get_network(network).find_component(component_type, name)
    assert component is not None
    assert component.find_value(attribute) == plain
    assert component.find_value(f"{attribute}[scenario={key}]") == member
