from __future__ import annotations

import pytest
from tz_ps_calliope import CalliopeFramework
from tz_ps_models.framework import Framework

from tz_ps_composer import Network


def test_a_bracketed_attribute_is_written_and_read_from_python() -> None:
    network = Network("model", "calliope")

    network.add_component(
        "Tech", "ccgt", base_tech="supply", **{"cost_flow_cap[costs=monetary]": 750.0}
    )
    handle = network.get_component_handle("Tech", "ccgt")
    handle.set(**{"cost_flow_cap[costs=monetary]": 800.0})

    assert handle.find_value("cost_flow_cap[costs=monetary]") == 800.0


def test_calliope_is_registered_at_its_registry_version() -> None:
    framework = Framework.get("calliope")

    assert isinstance(framework, CalliopeFramework)
    assert (framework.name, framework.version) == ("Calliope", "0.7.0")


def test_a_member_of_an_input_family_takes_a_series_when_its_base_does() -> None:
    tech_node = CalliopeFramework().build_component(
        {"component_type": "TechNode", "name": "ccgt@region1", "tech": "ccgt", "node": "region1"}
    )
    component_class = type(tech_node)

    assert component_class.can_hold_series("source_use_max[carriers=gas]")
    assert not component_class.can_hold_series("flow_cap_max[carriers=power]")
    assert not component_class.can_hold_series("flow_out[carriers=power]")
    assert component_class.can_hold_attribute("flow_cap_max[carriers=power]")
    assert not component_class.can_hold_attribute("flow_out[carriers=power]")
    assert not component_class.can_hold_attribute("flow_cap_max[carriers=power")


def test_a_refused_assignment_leaves_no_value_behind() -> None:
    tech = CalliopeFramework().build_component(
        {"component_type": "Tech", "name": "ccgt", "base_tech": "supply"}
    )

    with pytest.raises(ValueError, match="no declared family"):
        setattr(tech, "made_up[carriers=power]", 1.0)

    assert "made_up[carriers=power]" not in (tech.model_extra or {})


def test_a_copy_refuses_a_name_the_class_refuses() -> None:
    tech = CalliopeFramework().build_component(
        {"component_type": "Tech", "name": "ccgt", "base_tech": "supply"}
    )

    with pytest.raises(ValueError, match="canonical spelling"):
        tech.model_copy(update={"flow_cap_max[costs=monetary,carriers=power]": 1.0})
