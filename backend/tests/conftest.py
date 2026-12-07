"""Shared pytest fixtures.

Fixtures defined here are available to every test in the suite without importing.
Add module-scoped `conftest.py` files in subdirectories for narrower fixtures.
"""

import json
from collections.abc import Callable, Generator, Iterator
from pathlib import Path
from typing import TYPE_CHECKING, Any, ClassVar, NamedTuple

import pytest
import tz_ps_models.framework as framework_registry
from tz_ps_datawarehouse import DurableRunStore, StorageConfig, WarehouseKind, build_run_store
from tz_ps_models import ComponentModel, ComponentType, Framework, NetworkModel, ParameterType
from tz_ps_models.expressions import AttributeKind
from tz_ps_models.parameter import SeriesSupport, ValueType

from tests.acceptance.support.server import ConductorServer, start_server
from tests.support.expected_failures import (
    build_stale_names_check,
    mark_expected_failures,
    read_expected_failures,
)
from tz_ps_conductor import logging_config, update_check
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies, get_persistence
from tz_ps_conductor.seed import SEED_ENV_VAR

if TYPE_CHECKING:
    from tz_ps_models import VersionInfo

    from tz_ps_conductor.project import Project


class TwiceSolvedNetwork(NamedTuple):
    """A project whose network was solved twice, so a search that dropped its
    run_id or parent_version_id would still find *a* SUCCEEDED version - just the
    wrong one. See the ``twice_solved_project`` fixture."""

    project: "Project"
    v1: "VersionInfo"
    v2: "VersionInfo"
    v4: "VersionInfo"


VERSIONED_WAREHOUSE_OPTION = "--versioned-warehouse"
PYPSA_COVERAGE_OPTION = "--pypsa-coverage"
LAST_RELEASE_DATA_OPTION = "--last-release-data"
POSTGRESQL = "postgresql"
POSTGRESQL_EXPECTED_FAILURES = Path(__file__).parent / "postgresql_expected_failures.txt"
SCENARIOS_MODULE = "test_features.py"


def pytest_addoption(parser: pytest.Parser) -> None:
    parser.addoption(
        VERSIONED_WAREHOUSE_OPTION,
        choices=("git", POSTGRESQL),
        default="git",
        help="the warehouse a test gets by default and when it asks for a versioned one",
    )
    parser.addoption(
        PYPSA_COVERAGE_OPTION,
        action="store_true",
        help="run the PyPSA coverage notebooks under docs/examples/pypsa/, skipped by default",
    )
    parser.addoption(
        LAST_RELEASE_DATA_OPTION,
        action="store_true",
        help=(
            "read a storage root the last published release filled, which downloads that "
            "release's wheel; skipped by default"
        ),
    )


def pytest_collection_modifyitems(
    session: pytest.Session, config: pytest.Config, items: list[pytest.Item]
) -> None:
    if _is_on_postgresql(config):
        _deselect_the_unversioned_examples(config, items)
        _mark_postgresql_expected_failures(session, items)
    if not config.getoption(PYPSA_COVERAGE_OPTION):
        _skip_the_pypsa_coverage_ports(items)
    if not config.getoption(LAST_RELEASE_DATA_OPTION):
        _skip_the_last_release_data_tests(items)


def _skip_the_pypsa_coverage_ports(items: list[pytest.Item]) -> None:
    """The notebooks added about 40 minutes to each CI test job. ``make pypsa-coverage`` and
    CI's ``pypsa-weightings`` job pass the option."""
    skip = pytest.mark.skip(reason=f"a PyPSA coverage notebook: pass {PYPSA_COVERAGE_OPTION}")
    for item in items:
        if item.get_closest_marker("pypsa_coverage"):
            item.add_marker(skip)


def _skip_the_last_release_data_tests(items: list[pytest.Item]) -> None:
    skip = pytest.mark.skip(
        reason=f"it reads a root the last release filled: pass {LAST_RELEASE_DATA_OPTION}"
    )
    for item in items:
        if item.get_closest_marker("last_release_data"):
            item.add_marker(skip)


def _is_on_postgresql(config: pytest.Config) -> bool:
    return bool(config.getoption(VERSIONED_WAREHOUSE_OPTION) == POSTGRESQL)


def _deselect_the_unversioned_examples(config: pytest.Config, items: list[pytest.Item]) -> None:
    """`unversioned` names the same warehouse whatever --versioned-warehouse says, so the
    run on git already runs these examples (owner, 2026-11-05)."""
    dropped = [item for item in items if _is_an_unversioned_example(item)]
    config.hook.pytest_deselected(items=dropped)
    items[:] = [item for item in items if not _is_an_unversioned_example(item)]


def _is_an_unversioned_example(item: pytest.Item) -> bool:
    callspec = getattr(item, "callspec", None)
    example = callspec.params.get("_pytest_bdd_example", {}) if callspec else {}
    return bool(example.get("backend") == "unversioned")


def _mark_postgresql_expected_failures(session: pytest.Session, items: list[pytest.Item]) -> None:
    reasons = read_expected_failures(POSTGRESQL_EXPECTED_FAILURES)
    mark_expected_failures(items, reasons)
    if _collects_every_scenario(session.config):
        items.append(build_stale_names_check(session, items, reasons))


def _collects_every_scenario(config: pytest.Config) -> bool:
    is_narrowed = bool(config.option.keyword or config.option.markexpr)
    return not is_narrowed and any(Path(arg).name == SCENARIOS_MODULE for arg in config.args)


@pytest.fixture(autouse=True)
def _release_the_ambient_runner() -> Generator[None]:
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


@pytest.fixture
def versioned_storage(request: pytest.FixtureRequest) -> dict[str, object]:
    if _is_on_postgresql(request.config):
        url: str = request.getfixturevalue("postgresql_url")
        return {
            "warehouse_kind": WarehouseKind.POSTGRESQL.value,
            "warehouse_settings": {"url": url},
        }
    return {"warehouse_kind": WarehouseKind.GIT.value}


@pytest.fixture
def default_storage(request: pytest.FixtureRequest) -> dict[str, object]:
    """Empty on git, so a test reads the config of a deployment that names no storage."""
    if _is_on_postgresql(request.config):
        storage: dict[str, object] = request.getfixturevalue("versioned_storage")
        return storage
    return {}


@pytest.fixture(
    params=[WarehouseKind.GIT, WarehouseKind.NON_VERSIONED, WarehouseKind.POSTGRESQL],
    ids=lambda kind: kind.value,
)
def warehouse_kind(
    request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch
) -> WarehouseKind:
    kind: WarehouseKind = request.param
    storage: dict[str, object] = {"warehouse_kind": kind.value}
    if kind is WarehouseKind.POSTGRESQL:
        storage["warehouse_settings"] = {"url": request.getfixturevalue("postgresql_url")}
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": storage}))
    clear_dependencies()
    return kind


@pytest.fixture
def run_store(request: pytest.FixtureRequest, tmp_path: Path) -> DurableRunStore:
    """On PostgreSQL, the warehouse's own run store, because a version a run authors
    there must name a run that database holds."""
    if _is_on_postgresql(request.config):
        return get_persistence().run_store
    return build_run_store(StorageConfig(root_path=str(tmp_path)))


@pytest.fixture
def storage_by_backend(versioned_storage: dict[str, object]) -> dict[str, dict[str, object]]:
    """The storage section each word of a scenario names."""
    return {
        "versioned": versioned_storage,
        "unversioned": {"warehouse_kind": WarehouseKind.NON_VERSIONED.value},
    }


@pytest.fixture
def unversioned(monkeypatch: pytest.MonkeyPatch) -> None:
    """Request it before any fixture that reaches the warehouse, which reads the config
    once."""
    storage = {"warehouse_kind": WarehouseKind.NON_VERSIONED.value}
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": storage}))
    clear_dependencies()


@pytest.fixture(autouse=True)
def isolated_dependencies(
    isolated_home: Path, monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> None:
    """The env var must be replaced, not just left to a test's own value: a developer
    running the suite locally may have it set for a real deployment."""
    monkeypatch.delenv(ENV_VAR, raising=False)
    if default_storage:
        monkeypatch.setenv(ENV_VAR, json.dumps({"storage": default_storage}))
    clear_dependencies()


@pytest.fixture(autouse=True)
def no_demo_data_is_seeded(monkeypatch: pytest.MonkeyPatch) -> None:
    """Every app this suite starts runs the server's start-up, which writes the demo
    project into an empty storage root. A scenario that wants it sets the variable itself."""
    monkeypatch.setenv(SEED_ENV_VAR, "0")


@pytest.fixture(autouse=True)
def no_release_lookup_reaches_github(
    monkeypatch: pytest.MonkeyPatch,
) -> Generator[None]:
    """A scenario that serves a release list points it at its own fake."""
    monkeypatch.setattr(update_check, "RELEASES_URL", "http://127.0.0.1:9/releases")
    update_check.forget_cached_releases()
    yield
    update_check.forget_cached_releases()


@pytest.fixture(autouse=True)
def reset_warehouse_logging() -> Generator[None]:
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

    from tz_ps_conductor.dependencies import get_warehouse
    from tz_ps_conductor.network import Network
    from tz_ps_conductor.project import Project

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

    from tz_ps_conductor.dependencies import get_warehouse
    from tz_ps_conductor.network import Network
    from tz_ps_conductor.project import Project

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

    from tz_ps_conductor.dependencies import get_warehouse
    from tz_ps_conductor.network import Network
    from tz_ps_conductor.project import Project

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
            kind=AttributeKind.INPUT,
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


@pytest.fixture(scope="session")
def conductor_server(
    request: pytest.FixtureRequest, tmp_path_factory: pytest.TempPathFactory
) -> Iterator[ConductorServer]:
    """One server for each worker, on a warehouse of its own: git, or PostgreSQL under
    `--versioned-warehouse=postgresql`."""
    root = tmp_path_factory.mktemp("warehouse")
    if request.config.getoption(VERSIONED_WAREHOUSE_OPTION) != POSTGRESQL:
        with start_server(_build_storage(root, WarehouseKind.GIT)) as server:
            yield server
        return
    from tz_ps_testing.postgresql import create_test_database

    database = create_test_database(request.getfixturevalue("postgresql_server"))
    url = next(database)
    try:
        with start_server(_build_storage(root, WarehouseKind.POSTGRESQL, url)) as server:
            yield server
    finally:
        next(database, None)


def _build_storage(
    root: Path, kind: WarehouseKind, warehouse_url: str | None = None
) -> dict[str, str]:
    storage = {"root_path": str(root), "warehouse_kind": kind.value}
    if warehouse_url is not None:
        storage["warehouse_url"] = warehouse_url
    return storage
