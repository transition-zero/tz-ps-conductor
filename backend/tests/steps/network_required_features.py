from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_models import AuthoringStep, NetworkKey, NetworkModel, NetworkRecord, VersionId

from tests.steps.network_dimensions import ScenariosContext
from tz_ps_conductor.dependencies import get_warehouse
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project


def _read_stored_document(
    context: ScenariosContext, name: str, version_id: VersionId | None = None
) -> Mapping[str, Any]:
    key = NetworkKey(project=context.project_name, name=name)
    return get_warehouse().networks.get_document(key, version_id=version_id).document


def _project_of(context: ScenariosContext) -> Project:
    return Project.get(context.project_name)


def _network_of(context: ScenariosContext) -> Network:
    assert context.network is not None
    return context.network


@given(
    parsers.re(
        r"a newer Conductor saved the scenarios network, which needs the features "
        r"(?P<features>.+)$"
    )
)
def required_features_given_a_newer_save(
    scenarios_context: ScenariosContext, monkeypatch: pytest.MonkeyPatch, features: str
) -> None:
    requires = tuple(re.findall(r'"([^"]+)"', features))
    with monkeypatch.context() as newer_build:
        newer_build.setattr(NetworkModel, "requires", property(lambda self: requires))
        _network_of(scenarios_context).save(title="Saved by a newer Conductor")


@when(parsers.parse('the scenarios network is saved under the new name "{name}"'))
def required_features_when_saved_as(scenarios_context: ScenariosContext, name: str) -> None:
    _project_of(scenarios_context).save_network_as(
        _network_of(scenarios_context),
        name,
        title="Save under a new name",
        authored_by=AuthoringStep(workflow_run_id="workflow-run-1", step_key="save"),
    )


@when("the first version of the scenarios network is restored")
def required_features_when_restored(scenarios_context: ScenariosContext) -> None:
    project = _project_of(scenarios_context)
    name = _network_of(scenarios_context).name
    project.restore_version(name, project.list_versions(name)[0].version_id)


@when("the scenarios network is saved as an import")
def required_features_when_imported(scenarios_context: ScenariosContext) -> None:
    _project_of(scenarios_context).add_imported_network(
        _network_of(scenarios_context), title="Import", import_id="import-1"
    )


@then(parsers.parse('the stored network "{name}" requires the feature "{feature}"'))
def required_features_then_the_list(
    scenarios_context: ScenariosContext, name: str, feature: str
) -> None:
    assert not scenarios_context.errors, scenarios_context.errors
    assert _read_stored_document(scenarios_context, name)["requires"] == [feature]


@then(parsers.parse('the results of the stored network "{name}" require the feature "{feature}"'))
def required_features_then_the_results_list(
    scenarios_context: ScenariosContext, name: str, feature: str
) -> None:
    results = _project_of(scenarios_context).get_results_record(name).version
    assert results.authoring_run_id is not None
    document = _read_stored_document(scenarios_context, name, results.version_id)
    assert document["requires"] == [feature]


@then(parsers.parse('the stored network "{name}" requires no feature'))
def required_features_then_no_list(scenarios_context: ScenariosContext, name: str) -> None:
    assert not scenarios_context.errors, scenarios_context.errors
    assert "requires" not in _read_stored_document(scenarios_context, name)


@then("the scenarios network writes no list of features")
def required_features_then_the_network_writes_no_list(
    scenarios_context: ScenariosContext,
) -> None:
    assert "requires" not in _network_of(scenarios_context).model.serialize_with_series_lengths()


@then(parsers.parse('the scenarios call answers the record of network "{name}"'))
def required_features_then_a_record(scenarios_context: ScenariosContext, name: str) -> None:
    assert not scenarios_context.errors, scenarios_context.errors
    record = scenarios_context.result
    assert isinstance(record, NetworkRecord)
    assert record.key == NetworkKey(project=scenarios_context.project_name, name=name)


@then(
    parsers.re(
        r'the scenarios call answers a network that holds scenarios low "(?P<low>[^"]+)" at '
        r'(?P<low_weight>[\d.]+) and high "(?P<high>[^"]+)" at (?P<high_weight>[\d.]+)$'
    )
)
def required_features_then_a_network(
    scenarios_context: ScenariosContext, low: str, low_weight: str, high: str, high_weight: str
) -> None:
    assert not scenarios_context.errors, scenarios_context.errors
    network = scenarios_context.result
    assert isinstance(network, Network)
    (dimension,) = network.dimensions
    assert [(label.key, label.name) for label in dimension.labels] == [
        ("low", low),
        ("high", high),
    ]
    assert tuple(dimension.data["weight"]) == (float(low_weight), float(high_weight))
