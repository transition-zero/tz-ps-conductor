from __future__ import annotations

from pytest_bdd import parsers, then, when

from tests.steps.api_client import get, network_url
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.output_series_reads import OutputSeriesContext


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


@then("the results without series hold exactly the constants the whole results hold")
def _(lifecycle_context: LifecycleContext, output_series_context: OutputSeriesContext) -> None:
    whole = output_series_context.results["outputs"]
    constants = {
        token: {
            attribute: {
                component: value
                for component, value in components.items()
                if not isinstance(value, list)
            }
            for attribute, components in attributes.items()
        }
        for token, attributes in whole.items()
    }
    expected = {
        token: {attribute: held for attribute, held in attributes.items() if held}
        for token, attributes in constants.items()
    }
    assert any(expected.values()), "the results hold no constant, so this test proves nothing"
    assert any(
        isinstance(value, list)
        for attributes in whole.values()
        for components in attributes.values()
        for value in components.values()
    ), "the results hold no series, so this test proves nothing"
    assert _body(lifecycle_context)["outputs"] == {
        token: attributes for token, attributes in expected.items() if attributes
    }


@then("the results without series name the remembered version")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["version_id"] == lifecycle_context.version_id
