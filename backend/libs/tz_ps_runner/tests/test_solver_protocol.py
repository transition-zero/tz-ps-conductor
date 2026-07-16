"""The Solver port: pure compute (solve returns results) + is_provisioned probe."""

from __future__ import annotations

from collections.abc import Mapping

from tz_ps_dw_models import NetworkModel
from tz_ps_runner import Solver


class FakeSolver(Solver):
    framework = "pypsa"

    def is_provisioned(self) -> bool:
        return True

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> object:
        return {"solved": model.name}


def test_fake_solver_satisfies_the_protocol() -> None:
    assert isinstance(FakeSolver(), Solver)


def test_solve_returns_results() -> None:
    model = NetworkModel(name="net", framework="pypsa")

    assert FakeSolver().solve(model, {}) == {"solved": "net"}


def test_is_provisioned_is_side_effect_free() -> None:
    solver = FakeSolver()

    assert solver.is_provisioned() is True
    assert solver.is_provisioned() is True
