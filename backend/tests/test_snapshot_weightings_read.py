"""The read behind ``GET …/snapshot-weightings``, which a page waits for before it asks for
any chart."""

from __future__ import annotations

from typing import Any

import pytest
from tz_ps_datawarehouse import VersionNotFoundError
from tz_ps_models import NetworkKey, VersionId

# Discovery is off in the test process, so without this import the framework is registered
# only if another test imported it first.
from tz_ps_pypsa import PyPSAFramework  # noqa: F401

from tz_ps_conductor.dependencies import get_series_staging_space, get_warehouse
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project, ProjectFactory

KEY = NetworkKey(project="acme", name="baseline")

SNAPSHOTS = ("2019-01-01T00:00", "2019-01-01T01:00", "2019-01-01T02:00")

OBJECTIVE_WEIGHTS = (3.0, 3.0, 3.0)


@pytest.fixture
def projects(isolated_home: object) -> ProjectFactory:
    project = Project.create(KEY.project)
    network = Network(name=KEY.name, framework="pypsa")
    network.timesteps = list(SNAPSHOTS)
    network.add_component("Bus", "b0")
    project.save_network(network, title="a version")
    project.update_snapshot_weightings(
        KEY.name, {"objective": OBJECTIVE_WEIGHTS}, title="weigh the snapshots"
    )
    return Project.build_factory(get_warehouse(), get_series_staging_space())


def _refuse_a_document_read(*arguments: Any, **named: Any) -> Any:
    raise AssertionError("the weightings read read the version's document")


def test_it_answers_every_weighting_the_framework_declares(projects: ProjectFactory) -> None:
    found = projects.get(KEY.project).read_snapshot_weightings(KEY.name)

    assert found.weightings["objective"] == OBJECTIVE_WEIGHTS
    assert found.weightings["generators"] == (1.0,) * len(SNAPSHOTS)
    assert found.version_id == get_warehouse().networks.get_record(KEY).version.version_id


def test_it_reads_no_document_and_builds_no_component(
    projects: ProjectFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A document read builds one model for each of the network's components. On a network
    of 43,788 components the route measured 6 to 12 seconds, which a page load waits for
    before it asks for any chart."""
    # Arrange
    networks = get_warehouse().networks
    monkeypatch.setattr(networks, "get_document", _refuse_a_document_read)
    monkeypatch.setattr(networks, "get_version", _refuse_a_document_read)

    # Act
    found = projects.get(KEY.project).read_snapshot_weightings(KEY.name)

    # Assert
    assert found.weightings["objective"] == OBJECTIVE_WEIGHTS


def test_it_raises_for_an_unknown_version(projects: ProjectFactory) -> None:
    with pytest.raises(VersionNotFoundError):
        projects.get(KEY.project).read_snapshot_weightings(
            KEY.name, version_id=VersionId("unknown-version")
        )
