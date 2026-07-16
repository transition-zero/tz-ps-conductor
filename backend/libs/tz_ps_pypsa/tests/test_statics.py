"""Tests for the tz_ps_pypsa static components"""

from tz_ps_dw_models import Framework
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_pypsa.models import Bus


class TestFrameworkName:
    def test_check_framework_name(self) -> None:
        assert FRAMEWORK_NAME == "PyPSA"


class TestFrameworkRegistration:
    def test_check_framework_registration(self) -> None:
        framework = Framework.get(FRAMEWORK_NAME)
        assert framework is not None

    def test_framework_builder(self) -> None:
        metadata = {"name": "zone_1", "component_type": "buses", "x": 100, "y": 200}
        framework = Framework.get(FRAMEWORK_NAME)
        bus = framework.make_component(metadata)
        assert bus is not None
        assert isinstance(bus, Bus)
        assert bus.x == 100
        assert bus.y == 200
