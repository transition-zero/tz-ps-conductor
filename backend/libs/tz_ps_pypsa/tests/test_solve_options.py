from tz_ps_models import SolveOptionGroup, SolveOptionGroupSlug
from tz_ps_pypsa import PyPSAFramework
from tz_ps_pypsa.methods import PF


def test_every_power_flow_option_is_in_the_pypsa_group() -> None:
    # Arrange
    power_flow = next(held for held in PyPSAFramework().methods if held.name == PF)

    # Act
    groups = {option.group for option in power_flow.options.options}

    # Assert
    assert groups == {SolveOptionGroup(slug=SolveOptionGroupSlug.PYPSA, label="PyPSA")}
