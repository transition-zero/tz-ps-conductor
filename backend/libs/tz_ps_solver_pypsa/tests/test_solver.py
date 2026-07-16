"""The PyPSA solver: registration, provisioning, and the not-yet-implemented gap."""

from __future__ import annotations

import importlib.util

import pytest
import tz_ps_pypsa
from tz_ps_dw_models import NetworkModel
from tz_ps_runner import solver_registry
from tz_ps_solver_pypsa.solver import PyPSASolver


def _pypsa_installed() -> bool:
    return importlib.util.find_spec("pypsa") is not None


def test_discovery_registers_the_solver_for_pypsa() -> None:
    solver_registry.discover()

    assert isinstance(solver_registry.get(tz_ps_pypsa.FRAMEWORK_NAME), PyPSASolver)


def test_is_provisioned_reflects_pypsa_availability() -> None:
    assert PyPSASolver().is_provisioned() == _pypsa_installed()


def test_solve_is_the_tracked_gap() -> None:
    with pytest.raises(NotImplementedError, match="not implemented yet"):
        PyPSASolver().solve(NetworkModel(name="n", framework="pypsa"), {})
