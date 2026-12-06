from __future__ import annotations

import json

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import RunRequest, UnknownResultError, WarehouseKind
from tz_ps_models import (
    RESULTS_RUN_ID,
    DerivedValue,
    JobStatus,
    NetworkModel,
    NetworkRef,
    NewVersionTarget,
    RunValuesQuery,
    StoredVersionInput,
)

from tests.support.waits import wait_until
from tz_ps_conductor.dependencies import (
    ENV_VAR,
    clear_dependencies,
    get_evaluation_lock,
    get_runner,
    get_series_staging_space,
    get_warehouse,
)
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project


@pytest.fixture
def project(monkeypatch: pytest.MonkeyPatch) -> Project:
    storage = {"warehouse_kind": WarehouseKind.NON_VERSIONED.value}
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": storage}))
    clear_dependencies()
    return Project.build_factory(
        get_warehouse(), get_series_staging_space(), get_evaluation_lock()
    ).create("acme")


def _solve_a_network(name: str) -> str:
    network = Network(framework=tz_ps_pypsa.FRAMEWORK_NAME, name=name)
    network.add_component("Bus", "zone_1")
    network.add_component("Load", "load_1", bus="zone_1", p_set=500)
    network.add_component("Generator", "gen_1", bus="zone_1", p_nom=2000, marginal_cost=10)
    model: NetworkModel = network.model.model_copy(deep=True)
    model.project_name = "acme"
    version = get_warehouse().networks.add(model, "create network")
    runner = get_runner()
    run_id = runner.solve(
        RunRequest(
            method="optimize",
            input=StoredVersionInput(
                network=NetworkRef(project="acme", name=name, version_id=version.version_id)
            ),
            target=NewVersionTarget(),
        )
    )
    wait_until(lambda: runner.find_outcome(run_id) is not None, "the solve's outcome")
    assert runner.get_status(run_id) is JobStatus.SUCCEEDED, runner.find_outcome(run_id)
    return run_id


def test_a_whole_network_save_that_drops_a_runs_values_expires_its_results(
    project: Project,
) -> None:
    # Arrange
    run_id = _solve_a_network("baseline")
    network = project.get_network("baseline")
    network.derived_values = (DerivedValue(name="total", expression="sum(Generator.p)"),)
    network.save(title="add a statistic")
    assert project.get_network_record("baseline").metadata[RESULTS_RUN_ID] == run_id

    # Act / Assert
    with pytest.raises(UnknownResultError):
        get_runner().read_run_values(run_id, RunValuesQuery(names=frozenset({"supply"})))
