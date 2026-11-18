from __future__ import annotations

from typing import Any

import pytest
from pytest_bdd import parsers, then, when
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.network_warehouse import (
    PostgresqlNetworkWarehouse,
)

from tests.steps.api_client import get, network_url
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.output_series_reads import OutputSeriesContext
from tz_ps_composer import Project


def _read_without_series(
    context: LifecycleContext, *, network: str = "baseline", version: str | None = None
) -> None:
    query = "series=false" + (f"&version={version}" if version else "")
    context.response = get(_client(context), f"{network_url('acme', network)}/results?{query}")


@when("the network's results without series are read")
def _(lifecycle_context: LifecycleContext) -> None:
    _read_without_series(lifecycle_context)


@when("the network's results without series are read at the remembered version")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.version_id, "no version was remembered"
    _read_without_series(lifecycle_context, version=lifecycle_context.version_id)


@when(parsers.parse('the network\'s results without series are read at version "{version}"'))
def _(lifecycle_context: LifecycleContext, version: str) -> None:
    _read_without_series(lifecycle_context, version=version)


@when(parsers.parse('the results without series of network "{network}" are read'))
def _(lifecycle_context: LifecycleContext, network: str) -> None:
    _read_without_series(lifecycle_context, network=network)


@then(
    "the results without series hold the objective, version, snapshots and constraints "
    "the whole results hold"
)
def _(lifecycle_context: LifecycleContext, output_series_context: OutputSeriesContext) -> None:
    slim = _body(lifecycle_context)
    whole = output_series_context.results
    assert whole["constraints"], "the results hold no constraint, so this test proves nothing"
    for key in ("version_id", "authoring_run_id", "objective", "snapshots", "constraints"):
        assert slim[key] == whole[key], key


def _held_values(outputs: dict[str, Any]) -> list[tuple[str, str, str, Any]]:
    return [
        (token, attribute, component, value)
        for token, attributes in outputs.items()
        for attribute, components in attributes.items()
        for component, value in components.items()
    ]


@then(
    "the results without series hold exactly the constants and the series of one value "
    "the whole results hold, each as a constant"
)
def _(lifecycle_context: LifecycleContext, output_series_context: OutputSeriesContext) -> None:
    held = _held_values(output_series_context.results["outputs"])
    assert any(isinstance(value, list) for *_, value in held), (
        "the results hold no series, so this test proves nothing"
    )
    expected = {
        (token, attribute, component): value[0] if isinstance(value, list) else value
        for token, attribute, component, value in held
        if not isinstance(value, list) or len(value) == 1
    }
    assert any(len(value) == 1 for *_, value in held if isinstance(value, list)), (
        "the results hold no series of one value, so this test proves nothing"
    )
    actual = {
        (token, attribute, component): value
        for token, attribute, component, value in _held_values(_body(lifecycle_context)["outputs"])
    }
    assert actual == expected


@then("the results without series leave out every series of more than one value")
def _(lifecycle_context: LifecycleContext, output_series_context: OutputSeriesContext) -> None:
    long = {
        (token, attribute, component)
        for token, attribute, component, value in _held_values(
            output_series_context.results["outputs"]
        )
        if isinstance(value, list) and len(value) > 1
    }
    assert long, "the results hold no series of more than one value, so this test proves nothing"
    held = {
        (token, attribute, component)
        for token, attribute, component, _ in _held_values(_body(lifecycle_context)["outputs"])
    }
    assert not long & held


@then(parsers.parse('generator "{name}" reports a p of {value:f} as a constant'))
def _(lifecycle_context: LifecycleContext, name: str, value: float) -> None:
    assert _body(lifecycle_context)["outputs"]["generators"]["p"][name] == value


@then("the results without series name the remembered version")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["version_id"] == lifecycle_context.version_id


@when("a full load of a network is refused from here on")
def _(monkeypatch: pytest.MonkeyPatch) -> None:
    def _refuse(*args: object, **kwargs: object) -> Any:
        raise AssertionError("this read must load no whole network")

    monkeypatch.setattr(Project, "get_network", _refuse)
    for warehouse in (GitJsonNetworkWarehouse, JsonNetworkWarehouse, PostgresqlNetworkWarehouse):
        monkeypatch.setattr(warehouse, "get_version", _refuse)
