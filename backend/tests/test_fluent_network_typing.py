"""The annotations here are the assertions: a line with no `type: ignore` must type-check
under mypy strict, so each form of each merged method has to resolve to the overload
that returns the annotated type.
"""

from __future__ import annotations

import tz_ps_pypsa
from tz_ps_models import ComponentModel
from tz_ps_pypsa.models import Bus

from tz_ps_composer.network import Network


def test_each_merged_method_type_checks_in_both_forms() -> None:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)

    by_type: Network = network.add_component("Bus", "a", v_nom=110.0)
    by_model: Network = network.add_component(Bus(name="b"))
    replaced_by_type: Network = network.add_or_replace_component("Bus", "a", v_nom=400.0)
    replaced_by_model: Network = network.add_or_replace_component(Bus(name="b", v_nom=1.0))
    absent_by_type: ComponentModel | None = network.remove_component_if_present("Bus", "ghost")
    absent_by_model: Bus | None = network.remove_component_if_present(Bus(name="ghost"))
    removed_by_model: Bus = network.remove_component(Bus(name="b"))
    removed_by_type: ComponentModel = network.remove_component("Bus", "a")

    assert by_type is by_model is replaced_by_type is replaced_by_model is network
    assert absent_by_type is None and absent_by_model is None
    assert removed_by_model.name == "b"
    assert removed_by_type.name == "a"
