"""SolverRegistry: register solvers by their framework, resolve, first-wins, discover."""

from __future__ import annotations

import importlib.metadata
from collections.abc import Callable

import pytest
from tz_ps_models import RunResult
from tz_ps_ports import SolveRequest
from tz_ps_runner import SolverRegistry, UnknownSolverError
from tz_ps_runner.registry import ENTRY_POINT_GROUP


class _Stub:
    def __init__(self, framework: str) -> None:
        self.framework = framework

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> RunResult:
        model = request.model
        return RunResult(framework_name=model.framework_name)


def test_register_then_get_round_trips() -> None:
    registry = SolverRegistry()
    solver = _Stub("pypsa")

    registry.register(solver)

    assert registry.get("pypsa") is solver


def test_lookup_is_insensitive_to_case_and_whitespace() -> None:
    registry = SolverRegistry()
    solver = _Stub("PyPSA")

    registry.register(solver)

    assert registry.get("  pypsa ") is solver


def test_get_unregistered_framework_raises() -> None:
    with pytest.raises(UnknownSolverError):
        SolverRegistry().get("osemosys")


def test_first_registration_wins() -> None:
    registry = SolverRegistry()
    first = _Stub("pypsa")
    second = _Stub("pypsa")

    registry.register(first)
    registry.register(second)

    assert registry.get("pypsa") is first


def test_a_solver_without_a_framework_is_rejected() -> None:
    with pytest.raises(TypeError, match="framework"):
        SolverRegistry().register(_Stub(""))


class _EntryPoint:
    """Stands in for an installed plugin's entry point.

    The registry calls ``load()()``, so a healthy plugin loads to a zero-arg factory.
    """

    def __init__(self, name: str, load: Callable[[], object]) -> None:
        self.name = name
        self._load = load

    def load(self) -> object:
        return self._load()


def _loads_to_solver(framework: str) -> Callable[[], Callable[[], _Stub]]:
    """A plugin that imports cleanly and advertises a solver for ``framework``."""
    return lambda: lambda: _Stub(framework)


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

    registry = SolverRegistry()

    assert registry.get("pypsa").framework == "pypsa"


def test_a_broken_plugin_does_not_take_the_others_down_with_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _fake_entry_points(
        monkeypatch,
        _EntryPoint("broken", _fails_to_import),
        _EntryPoint("osemosys", _loads_to_solver("osemosys")),
    )
    registry = SolverRegistry()

    assert registry.get("osemosys").framework == "osemosys"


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
    registry = SolverRegistry()

    with pytest.raises(UnknownSolverError):
        registry.get("pypsa")

    assert registry.get("osemosys").framework == "osemosys"


def test_a_pre_registered_solver_shadows_the_discovered_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # First-wins is what lets a caller substitute a fake for an installed solver by
    # registering before the first get() triggers discovery.
    _fake_entry_points(monkeypatch, _EntryPoint("pypsa", _loads_to_solver("pypsa")))
    registry = SolverRegistry()
    fake = _Stub("pypsa")

    registry.register(fake)

    assert registry.get("pypsa") is fake
