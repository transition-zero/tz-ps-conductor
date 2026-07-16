"""Tests for the tz_ps_pypsa static components"""

from __future__ import annotations

import pypsa
from tz_ps_dw_models import NetworkModel
from tz_ps_pypsa import FRAMEWORK_NAME, import_pypsa_network


class TestFrameworkName:
    def test_check_framework_name(self) -> None:
        assert FRAMEWORK_NAME == "PyPSA"


class TestImportPypsaNetwork:
    def test_can_import_default_network(self) -> None:
        pypsa_n = pypsa.Network()
        network = import_pypsa_network(pypsa_n)
        assert isinstance(network, NetworkModel)
        assert network.name == pypsa_n.name
        assert len(network.components) == 0

    def test_can_import_named_empty_network(self) -> None:
        pypsa_n = pypsa.Network(name="PyPSA Empty Network")
        network = import_pypsa_network(pypsa_n)
        assert isinstance(network, NetworkModel)
        assert network.name == pypsa_n.name
        assert len(network.components) == 0

    def test_can_import_just_buses(self) -> None:
        pypsa_n = pypsa.Network(name="PyPSA Buses")
        pypsa_n.add("Bus", "bus_1")
        pypsa_n.add("Bus", "bus_2")
        network = import_pypsa_network(pypsa_n)
        assert isinstance(network, NetworkModel)
        assert network.name == pypsa_n.name
        assert len(network.components) == 2
