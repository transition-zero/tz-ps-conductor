"""SolverRegistry: register solvers by their framework, resolve, first-wins, discover."""

from __future__ import annotations

import importlib.metadata
from collections.abc import Callable, Mapping

import pytest
from tz_ps_ports import NetworkHandover, Solver, SolverDependencies, SolveRequest
from tz_ps_runner import SolverRegistry, UnknownSolverError
from tz_ps_runner.registry import ENTRY_POINT_GROUP
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore


class _Stub:
    def __init__(self, framework: str) -> None:
        self.framework = framework

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        return request.output_handover


def _registry() -> SolverRegistry:
    return SolverRegistry(SolverDependencies(object_store=InMemoryObjectStore()))


def test_register_then_get_round_trips() -> None:
    registry = _registry()
    solver = _Stub("pypsa")

    registry.add_solver(solver)

    assert registry.get_solver("pypsa") is solver


def test_lookup_is_insensitive_to_case_and_whitespace() -> None:
    registry = _registry()
    solver = _Stub("PyPSA")

    registry.add_solver(solver)

    assert registry.get_solver("  pypsa ") is solver


def test_get_unregistered_framework_raises() -> None:
    with pytest.raises(UnknownSolverError):
        _registry().get_solver("osemosys")


def test_first_registration_wins() -> None:
    registry = _registry()
    first = _Stub("pypsa")
    second = _Stub("pypsa")

    registry.add_solver(first)
    registry.add_solver(second)

    assert registry.get_solver("pypsa") is first


def test_a_solver_without_a_framework_is_rejected() -> None:
    with pytest.raises(TypeError, match="framework"):
        _registry().add_solver(_Stub(""))


class _EntryPoint:
    """Stands in for an installed plugin's entry point.

    The registry calls ``load()(dependencies)``, so a healthy plugin loads to a
    factory that takes one ``SolverDependencies``.
    """

    def __init__(self, name: str, load: Callable[[], object]) -> None:
        self.name = name
        self._load = load

    def load(self) -> object:
        return self._load()


def _loads_to_solver(framework: str) -> Callable[[], Callable[[SolverDependencies], _Stub]]:
    """A plugin that imports cleanly and advertises a solver for ``framework``."""
    return lambda: lambda _dependencies: _Stub(framework)


def _fails_to_import() -> object:
    raise ImportError("third-party plugin blew up on import")


def _fake_entry_points(monkeypatch: pytest.MonkeyPatch, *entry_points: _EntryPoint) -> None:
    monkeypatch.setattr(
        importlib.metadata,
        "entry_points",
        lambda group: list(entry_points) if group == ENTRY_POINT_GROUP else [],
    )


def test_discovery_registers_installed_solvers(monkeypatch: pytest.MonkeyPatch) -> None:
    _fake_entry_points(monkeypatch, _EntryPoint("pypsa", _loads_to_solver("pypsa")))

    registry = _registry()

    assert registry.get_solver("pypsa").framework == "pypsa"


def test_a_broken_plugin_does_not_take_the_others_down_with_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _fake_entry_points(
        monkeypatch,
        _EntryPoint("broken", _fails_to_import),
        _EntryPoint("osemosys", _loads_to_solver("osemosys")),
    )
    registry = _registry()

    assert registry.get_solver("osemosys").framework == "osemosys"


def test_a_broken_plugin_does_not_permanently_disable_discovery(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # discover() runs once, so an escaping plugin error used to leave the registry
    # half-populated with the flag already set — every later get() then reported
    # NO_SOLVER_FOUND for solvers that were installed and working.
    _fake_entry_points(
        monkeypatch,
        _EntryPoint("broken", _fails_to_import),
        _EntryPoint("osemosys", _loads_to_solver("osemosys")),
    )
    registry = _registry()

    with pytest.raises(UnknownSolverError):
        registry.get_solver("pypsa")

    assert registry.get_solver("osemosys").framework == "osemosys"


def test_a_pre_registered_solver_shadows_the_discovered_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # First-wins is what lets a caller substitute a fake for an installed solver by
    # registering before the first get() triggers discovery.
    _fake_entry_points(monkeypatch, _EntryPoint("pypsa", _loads_to_solver("pypsa")))
    registry = _registry()
    fake = _Stub("pypsa")

    registry.add_solver(fake)

    assert registry.get_solver("pypsa") is fake


def test_a_plugin_is_created_with_the_dependencies_the_registry_holds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A runner hands a solver the work and never the machine it runs on, so this is
    the only channel the object store and the solve limits travel down."""
    seen: list[SolverDependencies] = []

    def _factory() -> Callable[[SolverDependencies], _Stub]:
        def _build(given: SolverDependencies) -> _Stub:
            seen.append(given)
            return _Stub("pypsa")

        return _build

    _fake_entry_points(monkeypatch, _EntryPoint("pypsa", _factory))
    dependencies = SolverDependencies(object_store=InMemoryObjectStore())
    registry = SolverRegistry(dependencies)

    registry.discover()

    # Identity, not equality: a registry that rebuilt the dependencies would pass an
    # equality check and still hand each solver a different object store.
    assert len(seen) == 1
    assert seen[0] is dependencies


class _Wrapper(_Stub):
    def __init__(self, wrapped: Solver) -> None:
        super().__init__(wrapped.framework)
        self.wrapped = wrapped


def test_discovery_wraps_each_solver_it_creates(monkeypatch: pytest.MonkeyPatch) -> None:
    # Arrange
    _fake_entry_points(monkeypatch, _EntryPoint("pypsa", _loads_to_solver("pypsa")))
    registry = SolverRegistry(SolverDependencies(InMemoryObjectStore()), _Wrapper)

    # Act
    solver = registry.get_solver("pypsa")

    # Assert
    assert isinstance(solver, _Wrapper)
    assert solver.wrapped.framework == "pypsa"


def test_a_solver_added_by_hand_is_not_wrapped(monkeypatch: pytest.MonkeyPatch) -> None:
    _fake_entry_points(monkeypatch)
    registry = SolverRegistry(SolverDependencies(InMemoryObjectStore()), _Wrapper)
    solver = _Stub("pypsa")

    registry.add_solver(solver)

    assert registry.get_solver("pypsa") is solver


def test_discovering_one_framework_creates_no_other_frameworks_solver(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    created: list[str] = []

    def _recording(framework: str) -> Callable[[], Callable[[SolverDependencies], _Stub]]:
        def _build(_dependencies: SolverDependencies) -> _Stub:
            created.append(framework)
            return _Stub(framework)

        return lambda: _build

    _fake_entry_points(
        monkeypatch,
        _EntryPoint("calliope", _recording("calliope")),
        _EntryPoint("pypsa", _recording("pypsa")),
    )
    registry = _registry()

    # Act
    registry.discover_framework("PyPSA")
    solver = registry.get_solver("pypsa")

    # Assert
    assert (solver.framework, created) == ("pypsa", ["pypsa"])


def test_a_plugin_is_created_with_its_own_config_section(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    seen: dict[str, Mapping[str, object]] = {}

    def _factory(framework: str) -> Callable[[], Callable[[SolverDependencies], _Stub]]:
        def _build(given: SolverDependencies) -> _Stub:
            seen[framework] = given.config
            return _Stub(framework)

        return lambda: _build

    _fake_entry_points(
        monkeypatch,
        _EntryPoint("sienna", _factory("sienna")),
        _EntryPoint("pypsa", _factory("pypsa")),
    )
    sections: dict[str, Mapping[str, object]] = {"sienna": {"container_cli": "podman"}}
    registry = SolverRegistry(
        SolverDependencies(InMemoryObjectStore()),
        read_config=lambda framework: sections.get(framework, {}),
    )

    # Act
    registry.discover()

    # Assert
    assert seen == {"sienna": {"container_cli": "podman"}, "pypsa": {}}


class _Detaching(_Stub):
    def __init__(self, framework: str, *, fails: bool = False) -> None:
        super().__init__(framework)
        self.left_discarded = 0
        self._fails = fails

    def discard_solve_runtimes(self, solve_id: str) -> None:
        pass

    def discard_left_runtimes(self) -> None:
        self.left_discarded += 1
        if self._fails:
            raise RuntimeError("the container CLI did not answer")


def test_discarding_left_runtimes_reaches_every_solver_that_has_them() -> None:
    # Arrange
    registry = _registry()
    failing = _Detaching("calliope", fails=True)
    detaching = _Detaching("sienna")
    registry.add_solver(failing)
    registry.add_solver(detaching)
    registry.add_solver(_Stub("pypsa"))

    # Act
    registry.discard_left_runtimes()

    # Assert
    assert (failing.left_discarded, detaching.left_discarded) == (1, 1)
