"""The bound on PyPSANetwork is a mypy guarantee, so it is checked by mypy.

Each `type: ignore[type-var]` below marks a call that MUST stay a type error.
mypy strict enables warn_unused_ignores, so if the bound ever loosens the
ignore becomes unused and the lint fails.
"""

from __future__ import annotations

import pytest
import tz_ps_pypsa
from tz_ps_models import ComponentModel
from tz_ps_pypsa import PyPSANetwork
from tz_ps_pypsa.models import Bus

from tz_ps_composer.network import Network


class _ForeignComponent(ComponentModel):
    """A component from a framework that is not PyPSA."""

    component_type: str = "Technology"


def test_a_foreign_component_class_is_a_static_error() -> None:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    typed = PyPSANetwork(network)
    undeclared_type = "Invalid component type Technology"

    assert typed.get(Bus, "zone_1") is None
    with pytest.raises(ValueError, match=undeclared_type):
        typed.get(_ForeignComponent, "t1")  # type: ignore[type-var]
    with pytest.raises(ValueError, match=undeclared_type):
        typed.of_type(_ForeignComponent)  # type: ignore[type-var]


def test_a_foreign_component_is_a_static_error_on_the_write_methods() -> None:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    typed = PyPSANetwork(network)
    foreign = _ForeignComponent(name="t1")
    undeclared_type = "Invalid component type Technology"

    with pytest.raises(ValueError, match=undeclared_type):
        typed.add_component(foreign)  # type: ignore[type-var]
    with pytest.raises(ValueError, match=undeclared_type):
        typed.remove_component(foreign)  # type: ignore[type-var]
    with pytest.raises(ValueError, match=undeclared_type):
        typed.add_or_replace_component(foreign)  # type: ignore[type-var]


def test_the_generic_network_needs_no_ignore_for_a_foreign_class() -> None:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    undeclared_type = "Invalid component type Technology"

    with pytest.raises(ValueError, match=undeclared_type):
        network.get(_ForeignComponent, "t1")
    with pytest.raises(ValueError, match=undeclared_type):
        network.of_type(_ForeignComponent)
