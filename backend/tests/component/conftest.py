import json
from collections.abc import Callable
from pathlib import Path

import pytest
import tz_ps_pypsa
from tz_ps_models import NetworkModel, NetworkRef
from tz_ps_runner import Runner

from tests.support.solve_process_stand_in import build_stand_in_settings_builder
from tz_ps_conductor import dependencies
from tz_ps_conductor.dependencies import (
    ENV_VAR,
    clear_dependencies,
    get_runner,
    get_series_staging_space,
    get_warehouse,
)
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

StartRunner = Callable[..., Runner]
StoreDispatch = Callable[[], NetworkRef]


@pytest.fixture
def start_runner(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> StartRunner:
    """Starts the process's runner on a warehouse of the test's own, with ``sections`` laid
    over the config. ``stand_in`` names the stand-in each solve process runs in place of
    the real solve: ``endless`` or ``transient``."""

    def start(*, stand_in: str | None = None, **sections: dict[str, object]) -> Runner:
        config = {"storage": {"root_path": str(tmp_path)}, **sections}
        monkeypatch.setenv(ENV_VAR, json.dumps(config))
        clear_dependencies()
        if stand_in is not None:
            monkeypatch.setattr(
                dependencies,
                "build_solve_process_settings",
                build_stand_in_settings_builder(stand_in),
            )
        return get_runner()

    return start


@pytest.fixture
def store_dispatch() -> StoreDispatch:
    """Stores a single-snapshot dispatch, of a 500 MW load against 2000 MW of generation,
    in the warehouse of the runner the test started."""

    def store() -> NetworkRef:
        network = Network(framework=tz_ps_pypsa.FRAMEWORK_NAME, name="dispatch")
        network.add_component("Bus", "zone_1")
        network.add_component("Load", "load_1", bus="zone_1", p_set=500)
        network.add_component("Generator", "gen_1", bus="zone_1", p_nom=2000, marginal_cost=10)
        model = NetworkModel.model_validate(network.model_dump())
        model.project_name = "acme"
        warehouse = get_warehouse()
        Project.build_factory(warehouse, get_series_staging_space()).create("acme")
        version = warehouse.networks.add(model, "create network")
        return NetworkRef(project="acme", name=model.name, version_id=version.version_id)

    return store
