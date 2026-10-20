"""Shared pytest fixtures.

Fixtures defined here are available to every test in the suite without importing.
Add module-scoped `conftest.py` files in subdirectories for narrower fixtures.
"""

import json
from collections.abc import Callable, Generator
from pathlib import Path
from typing import TYPE_CHECKING, Any, ClassVar, NamedTuple

import pytest
import tz_ps_models.framework as framework_registry
from tz_ps_models import ComponentModel, ComponentType, Framework, NetworkModel, ParameterType
from tz_ps_models.parameter import SeriesSupport, ValueType

from tz_ps_composer import logging_config, update_check
from tz_ps_composer.dependencies import ENV_VAR, clear_dependencies

if TYPE_CHECKING:
    from tz_ps_models import VersionInfo

    from tz_ps_composer.project import Project


class TwiceSolvedNetwork(NamedTuple):
    """A project whose network was solved twice, so a search that dropped its
    run_id or parent_version_id would still find *a* SUCCEEDED version - just the
    wrong one. See the ``twice_solved_project`` fixture."""

    project: "Project"
    v1: "VersionInfo"
    v2: "VersionInfo"
    v4: "VersionInfo"


def pytest_addoption(parser: pytest.Parser) -> None:
    parser.addoption(
        "--shard",
        metavar="K/N",
        help="run only the collected tests at positions K, K+N, K+2N, ... (1-based)",
    )


def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    """Round-robin rather than in halves, so each shard takes a share of every feature
    file and the shards stay even as one file grows. Every xdist worker collects the
    same order, so each computes the same shard."""
    shard = config.getoption("--shard")
    if shard is None:
        return
    index, count = _parse_shard(shard)
    kept = [item for position, item in enumerate(items) if position % count == index - 1]
    dropped = [item for position, item in enumerate(items) if position % count != index - 1]
    config.hook.pytest_deselected(items=dropped)
    items[:] = kept


def _parse_shard(shard: str) -> tuple[int, int]:
    index, _, count = shard.partition("/")
    if not (index.isdigit() and count.isdigit() and 1 <= int(index) <= int(count)):
        raise pytest.UsageError(f"--shard takes K/N with 1 <= K <= N, got {shard!r}")
    return int(index), int(count)


@pytest.fixture(autouse=True)
def _release_the_ambient_runner() -> Generator[None, None, None]:
    """DBOS is a process-wide singleton and the ambient runner always launches one, so
    a test that reaches for it would otherwise strand it and break the next suite."""
    yield
    clear_dependencies()


@pytest.fixture
def write_config() -> Callable[[Path, dict[str, object]], Path]:
    def _write(directory: Path, sections: dict[str, object]) -> Path:
        config_file = directory / "config.json"
        config_file.write_text(json.dumps(sections), encoding="utf-8")
        return config_file

    return _write


@pytest.fixture(autouse=True)
def isolated_dependencies(isolated_home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The env var must be cleared, not just left to a test's own value: a developer
    running the suite locally may have it set for a real deployment."""
    monkeypatch.delenv(ENV_VAR, raising=False)
    clear_dependencies()


@pytest.fixture(autouse=True)
def no_release_lookup_reaches_github(
    monkeypatch: pytest.MonkeyPatch,
) -> Generator[None, None, None]:
    """A scenario that serves a release list points these at its own fakes."""
    monkeypatch.setattr(update_check, "GH_EXECUTABLE", "tz-ps-composer-test-no-such-gh")
    monkeypatch.setattr(update_check, "RELEASES_URL", "http://127.0.0.1:9/releases")
    update_check.forget_cached_releases()
    yield
    update_check.forget_cached_releases()


@pytest.fixture(autouse=True)
def reset_warehouse_logging() -> Generator[None, None, None]:
    """Fresh logging_config state and "tz_ps_datawarehouse" handlers per test."""
    logging_config.clear_logging_handlers()
    yield
    logging_config.clear_logging_handlers()


def _make_registry_row(**overrides: str) -> dict[str, str]:
    """A raw registry attribute row with sensible, overridable defaults."""
    row = {
        "attribute": "p_nom",
        "type": "float",
        "unit": "MW",
        "default": "0",
        "description": "Nominal power.",
        "status": "Input (optional)",
    }
    row.update(overrides)
    return row


@pytest.fixture
def registry_row() -> Callable[..., dict[str, str]]:
    """Factory for raw registry attribute rows, defined locally in this conftest."""
    return _make_registry_row


@pytest.fixture
def solved_project(register_stub_framework: Callable[[str], Framework]) -> "Project":
    """A project with one network: a hand-saved version, then a SUCCEEDED version a
    run authored off it - mirroring TestListVersionsFilters.solved_once, built through
    Project's own public surface."""
    from tz_ps_datawarehouse import SolveResult
    from tz_ps_models import NetworkModel, NetworkStatus, RunAttempt

    from tz_ps_composer.dependencies import get_warehouse
    from tz_ps_composer.network import Network
    from tz_ps_composer.project import Project

    register_stub_framework("acme-fw")
    project = Project.create("acme")
    info = project.save_network(Network(name="baseline", framework="acme-fw"), title="v1")

    solved = NetworkModel(
        project_name="acme",
        name="baseline",
        framework_name="acme-fw",
        status=NetworkStatus.SUCCEEDED,
    )
    get_warehouse().networks.update(
        solved.network_key,
        SolveResult(RunAttempt(run_id="run-1", attempt_id="job-1")),
        "results of run-1",
        status=solved.status,
        parent_version_id=info.version_id,
    )
    return project


SolvedGenerators = Callable[..., "Project"]


@pytest.fixture
def solved_generators(
    register_stub_framework: Callable[[str], Framework],
    unregister_framework: Callable[[str], None],
) -> SolvedGenerators:
    """Write project "acme" with network "baseline": a hand-saved version, then a
    SUCCEEDED version run-1 authored off it, whose generators carry p_nom_opt outputs.

    On "pypsa": generator "gas" (p_nom 100, marginal_cost 50, p_max_pu 0.9) and "wind"
    (p_nom_extendable, p_max_pu as a series), with p_nom_opt 100 and 150. On any other
    framework, one generic generator "gas" with p_nom 100. Its solve reports p_nom_opt
    150, which the warehouse drops because the framework is unregistered before the solve
    result is written, and only a registered framework names its outputs.
    """
    from tz_ps_datawarehouse import SolveResult
    from tz_ps_models import ObjectKey, RunAttempt
    from tz_ps_ports import NetworkHandover
    from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
    from tz_ps_testing.series_parquet import write_series_parquet

    from tz_ps_composer.dependencies import get_warehouse
    from tz_ps_composer.network import Network
    from tz_ps_composer.project import Project

    def write(
        framework: str = "pypsa",
        metadata: dict[str, object] | None = None,
    ) -> Project:
        if framework != "pypsa":
            register_stub_framework(framework)
        network = Network(name="baseline", framework=framework)
        if framework == "pypsa":
            network.timesteps = ["t0", "t1"]
            network.add_component("Bus", "b0")
            network.add_component(
                "Generator", "gas", bus="b0", p_nom=100.0, marginal_cost=50.0, p_max_pu=0.9
            )
            network.add_component(
                "Generator", "wind", bus="b0", p_nom_extendable=True, p_max_pu=[0.3, 0.7]
            )
            outputs = {"gas": 100.0, "wind": 150.0}
        else:
            network.add_component("Generator", "gas", p_nom=100.0)
            outputs = {"gas": 150.0}
        project = Project.create("acme")
        info = project.save_network(network, title="v1")
        if framework != "pypsa":
            unregister_framework(framework)

        handover = NetworkHandover(
            InMemoryObjectStore(),
            topology=ObjectKey("solved/topology.json"),
            series=ObjectKey("solved/series.parquet"),
        )
        # The warehouse keeps only the parameters the topology's framework names as
        # outputs, so the topology must name it, as a solver's does.
        topology = {
            "framework_name": framework,
            "status": "succeeded",
            "metadata": {"objective": 1500.0, "solve_time": 0.25} if metadata is None else metadata,
            "timesteps": [],
            "parameters": [
                {
                    "component_type": "Generator",
                    "component_name": name,
                    "attribute": "p_nom_opt",
                    "value_kind": "constant",
                    "values": [value],
                }
                for name, value in outputs.items()
            ],
        }
        with handover.open_topology_for_write() as stream:
            stream.write(json.dumps(topology).encode("utf-8"))
        write_series_parquet(handover.series, {})
        get_warehouse().networks.update(
            network.model.network_key,
            SolveResult(RunAttempt(run_id="run-1", attempt_id="job-1"), handover),
            "results of run-1",
            parent_version_id=info.version_id,
        )
        return project

    return write


@pytest.fixture
def twice_solved_project(
    register_stub_framework: Callable[[str], Framework],
) -> TwiceSolvedNetwork:
    """A project whose network is solved, saved again, then solved a second time:
    v1 (hand-saved) -> v2 (SUCCEEDED, run-1) -> v3 (hand-saved off v2, the version
    run-1 made current) -> v4 (SUCCEEDED, run-2, the version run-2 makes current).

    Unlike ``solved_project``, this has two SUCCEEDED versions with different
    run_id and parent_version_id, so a get_results() search that silently dropped
    either kwarg would still answer with v4 - the one status=SUCCEEDED alone
    selects - rather than failing outright."""
    from tz_ps_datawarehouse import SolveResult
    from tz_ps_models import NetworkModel, NetworkStatus, RunAttempt

    from tz_ps_composer.dependencies import get_warehouse
    from tz_ps_composer.network import Network
    from tz_ps_composer.project import Project

    register_stub_framework("acme-fw")
    project = Project.create("acme")
    v1 = project.save_network(Network(name="baseline", framework="acme-fw"), title="v1")

    solved_once = NetworkModel(
        project_name="acme",
        name="baseline",
        framework_name="acme-fw",
        status=NetworkStatus.SUCCEEDED,
    )
    v2 = get_warehouse().networks.update(
        solved_once.network_key,
        SolveResult(RunAttempt(run_id="run-1", attempt_id="job-1")),
        "results of run-1",
        status=solved_once.status,
        parent_version_id=v1.version_id,
    )

    v3 = project.save_network(project.get_network("baseline"), title="v3")

    solved_twice = NetworkModel(
        project_name="acme",
        name="baseline",
        framework_name="acme-fw",
        status=NetworkStatus.SUCCEEDED,
    )
    v4 = get_warehouse().networks.update(
        solved_twice.network_key,
        SolveResult(RunAttempt(run_id="run-2", attempt_id="job-2")),
        "results of run-2",
        status=solved_twice.status,
        parent_version_id=v3.version_id,
    )

    return TwiceSolvedNetwork(project=project, v1=v1, v2=v2, v4=v4)


@pytest.fixture(scope="session")
def generated_network_file(tmp_path_factory: pytest.TempPathFactory) -> Path:
    from tests.generated_networks import representative

    return representative(tmp_path_factory.mktemp("generated") / "representative.nc")


@pytest.fixture(scope="session")
def generated_network_file_at_scale(tmp_path_factory: pytest.TempPathFactory) -> Path:
    from tests.generated_networks import at_scale

    return at_scale(tmp_path_factory.mktemp("generated") / "at_scale.nc")


class _StubComponent(ComponentModel):
    series_fields: ClassVar[frozenset[str]] = frozenset({"p_max_pu"})


class StubFramework(Framework):
    """A registered framework with a `Bus` and a `Generator` whose `p_max_pu` can hold a
    series, for a test that needs a name no framework package owns."""

    def __init__(self, name: str) -> None:
        self._name = name

    @property
    def name(self) -> str:
        return self._name

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        p_max_pu = ParameterType(
            name="p_max_pu",
            framework_name=self._name,
            value_type=ValueType.FLOAT,
            series_support=SeriesSupport.OPTIONAL,
            display_name="p_max_pu",
            is_output_field=False,
        )
        return (
            ComponentType(name="Bus", framework_name=self._name, url_token="buses"),
            ComponentType(
                name="Generator",
                framework_name=self._name,
                url_token="generators",
                parameter_types=(p_max_pu,),
            ),
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return _StubComponent(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError("a stub framework imports nothing")


@pytest.fixture
def register_stub_framework(monkeypatch: pytest.MonkeyPatch) -> Callable[[str], Framework]:
    def _register(name: str) -> Framework:
        stub = StubFramework(name)
        monkeypatch.setitem(framework_registry._frameworks, stub.normalised_name, stub)
        return stub

    return _register


@pytest.fixture
def unregister_framework(monkeypatch: pytest.MonkeyPatch) -> Callable[[str], None]:
    def _unregister(name: str) -> None:
        normalised = StubFramework(name).normalised_name
        monkeypatch.delitem(framework_registry._frameworks, normalised, raising=False)

    return _unregister


@pytest.fixture
def acme_framework(register_stub_framework: Callable[[str], Framework]) -> Framework:
    return register_stub_framework("acme-fw")
