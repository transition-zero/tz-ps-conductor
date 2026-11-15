from __future__ import annotations

import pytest
from tz_ps_testing.supply_study import build_two_zone_network

from tz_ps_composer import Network


@pytest.fixture(autouse=True)
def pypsa_framework() -> None:
    """This package's tests need PyPSA alone, so they do not take
    ``registered_frameworks``, which also imports Calliope."""
    from tz_ps_models.framework import Framework
    from tz_ps_pypsa import PyPSAFramework

    Framework.register(PyPSAFramework())


@pytest.fixture
def grid() -> Network:
    return build_two_zone_network()
