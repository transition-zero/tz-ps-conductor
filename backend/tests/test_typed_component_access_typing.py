"""The annotations here are the assertions: `list[Bus]` stops type-checking if the class
form ever returns `ComponentModel` again, and so does the absence of a `type: ignore` on
the `_ForeignComponent` calls, which would be needed if `Network` ever bound its
component type to one framework's classes.
"""

from __future__ import annotations

import pytest
import tz_ps_pypsa
from tz_ps_models import ComponentModel
from tz_ps_pypsa.models import Bus

from tz_ps_composer.network import Network


class _ForeignComponent(ComponentModel):
    component_type: str = "Technology"


def test_the_class_form_narrows_to_the_class_it_was_given() -> None:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.add_component(Bus(name="zone_1", v_nom=380))

    buses: list[Bus] = network.list_components_of_type(Bus)
    found: Bus | None = network.find_component(Bus, "zone_1")

    assert [bus.v_nom for bus in buses] == [380]
    assert found is not None and found.v_nom == 380


def test_a_foreign_component_class_fails_at_runtime_not_at_type_check() -> None:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    undeclared_type = "Invalid component type Technology"

    with pytest.raises(ValueError, match=undeclared_type):
        network.find_component(_ForeignComponent, "t1")
    with pytest.raises(ValueError, match=undeclared_type):
        network.list_components_of_type(_ForeignComponent)
