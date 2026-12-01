"""The steps here share ``lifecycle_context`` with api_lifecycle.py and read the version
ids a scenario names from network_versions.py's ``versions_context``."""

from __future__ import annotations

from typing import Any, cast

from httpx2 import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse import NetworkWarehouse, Warehouse
from tz_ps_http.routes import get_warehouse_dependency

from tests.steps.api_client import network_url
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_versions import VersionsContext
from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import (
    get_evaluation_lock,
    get_series_staging_space,
    get_warehouse,
)

_BOUNDARY = "component-batch-form-boundary"
_ONE_CREATE = b'{"operations": [{"op": "create", "type": "buses", "name": "b"}]}'
_ONE_SERIES = b'{"loads": {"p_set": {"demand": [10.0, 5.0]}}}'

_FORMS: dict[str, list[tuple[str, bytes]]] = {
    "with no batch part": [("note", b"a part the route skips")],
    "whose series part comes before its batch part": [
        ("series", _ONE_SERIES),
        ("batch", _ONE_CREATE),
    ],
    "whose batch part is not JSON": [("batch", b"not json")],
    "whose batch part holds no operations": [("batch", b'{"operations": []}')],
    "whose batch part has a blank title": [
        ("batch", b'{"title": " ", "operations": [{"op": "create", "type": "buses", "name": "b"}]}')
    ],
}


def _build_form(parts: list[tuple[str, bytes]], *, as_files: bool = False) -> bytes:
    form = b""
    for name, content in parts:
        file_name = f'; filename="{name}.json"' if as_files else ""
        form += (
            (
                f"--{_BOUNDARY}\r\n"
                f'Content-Disposition: form-data; name="{name}"{file_name}\r\n'
                "Content-Type: application/json\r\n\r\n"
            ).encode()
            + content
            + b"\r\n"
        )
    return form + f"--{_BOUNDARY}--\r\n".encode()


def _send_form(
    context: LifecycleContext,
    form: bytes,
    project: str,
    network: str,
    if_match: str | None = None,
) -> None:
    headers = {"Content-Type": f"multipart/form-data; boundary={_BOUNDARY}"}
    if if_match is not None:
        headers["If-Match"] = f'"{if_match}"'
    response: Response = _client(context).post(
        f"{network_url(project, network)}/components:batch", content=form, headers=headers
    )
    context.response = response


@when(
    parsers.re(
        r'(?P<body>\{.*\}) is sent as a batch to "(?P<project>[^"]+)"/"(?P<network>[^"]+)" '
        r"with the series (?P<series>.+?)(?P<files> as files)?"
        r'(?:, if it is still at version "(?P<label>[^"]+)")?$'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    body: str,
    project: str,
    network: str,
    series: str,
    files: str | None,
    label: str | None,
) -> None:
    form = _build_form(
        [("batch", body.encode()), ("series", series.encode())], as_files=files is not None
    )
    if_match = None if label is None else versions_context.by_label[label]
    _send_form(lifecycle_context, form, project, network, if_match)


@when(
    parsers.re(
        r'(?P<body>\{.*\}) is sent as a form batch to "(?P<project>[^"]+)"/"(?P<network>[^"]+)"$'
    )
)
def _(lifecycle_context: LifecycleContext, body: str, project: str, network: str) -> None:
    _send_form(lifecycle_context, _build_form([("batch", body.encode())]), project, network)


@when(parsers.parse('a form {form} is sent as a batch to "{project}"/"{network}"'))
def _(lifecycle_context: LifecycleContext, form: str, project: str, network: str) -> None:
    _send_form(lifecycle_context, _build_form(_FORMS[form]), project, network)


@then("the body reports the version that was remembered")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["version_id"] == lifecycle_context.version_id


class _NetworksMovedOnBeforeASeriesWrite:
    def __init__(self, networks: NetworkWarehouse, project: str, network: str, gone: str) -> None:
        self._networks = networks
        self._project = project
        self._network = network
        self._gone = gone

    def __getattr__(self, name: str) -> Any:
        return getattr(self._networks, name)

    def write_series(self, *args: Any, **kwargs: Any) -> Any:
        holder = Project.build_factory(
            get_warehouse(), get_series_staging_space(), get_evaluation_lock()
        ).get(self._project)
        held = holder.get_network(self._network)
        held.remove_component("Generator", self._gone)
        holder.save_network(held, title="another writer")
        return self._networks.write_series(*args, **kwargs)


class _NetworksMovedOnAsASeriesChangeStarts:
    """``Project.write_series`` reads the record after the route has read the network and
    before the series part is staged, so this writer lands where the series change is
    prepared.

    The route reads the record of its own, before the network, to learn how the framework
    spells its component types. That read is not the one this writer races, so the writer
    waits for the network itself to be read.
    """

    def __init__(self, networks: NetworkWarehouse, project: str, network: str, gone: str) -> None:
        self._networks = networks
        self._project = project
        self._network = network
        self._gone = gone
        self._has_read_the_network = False
        self._has_moved_on = False

    def __getattr__(self, name: str) -> Any:
        return getattr(self._networks, name)

    def get_document(self, *args: Any, **kwargs: Any) -> Any:
        answered = self._networks.get_document(*args, **kwargs)
        self._has_read_the_network = True
        return answered

    def get_record(self, *args: Any, **kwargs: Any) -> Any:
        if self._has_read_the_network and not self._has_moved_on:
            self._has_moved_on = True
            holder = Project.build_factory(
                get_warehouse(), get_series_staging_space(), get_evaluation_lock()
            ).get(self._project)
            held = holder.get_network(self._network)
            held.remove_component("Generator", self._gone)
            holder.save_network(held, title="another writer")
        return self._networks.get_record(*args, **kwargs)


@when(
    parsers.parse(
        'another writer deletes generator "{generator}" of "{project}"/"{network}" once, as '
        "the series change starts"
    )
)
def _(lifecycle_context: LifecycleContext, generator: str, project: str, network: str) -> None:
    warehouse = get_warehouse()
    moved_on = _NetworksMovedOnAsASeriesChangeStarts(
        warehouse.networks, project, network, generator
    )
    wrapped = Warehouse(
        networks=cast(NetworkWarehouse, moved_on),
        projects=warehouse.projects,
        workflows=warehouse.workflows,
    )
    app: Any = _client(lifecycle_context).app
    app.dependency_overrides[get_warehouse_dependency] = lambda: wrapped


@given(
    parsers.parse(
        'another writer deletes generator "{generator}" of "{project}"/"{network}" just '
        "before each series write"
    )
)
def _(lifecycle_context: LifecycleContext, generator: str, project: str, network: str) -> None:
    warehouse = get_warehouse()
    moved_on = _NetworksMovedOnBeforeASeriesWrite(warehouse.networks, project, network, generator)
    wrapped = Warehouse(
        networks=cast(NetworkWarehouse, moved_on),
        projects=warehouse.projects,
        workflows=warehouse.workflows,
    )
    app: Any = _client(lifecycle_context).app
    app.dependency_overrides[get_warehouse_dependency] = lambda: wrapped
