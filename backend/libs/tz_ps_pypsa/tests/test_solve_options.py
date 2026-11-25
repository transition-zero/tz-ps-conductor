from tz_ps_models import SolveOption, SolveOptionGroup, SolveOptionGroupSlug
from tz_ps_pypsa import PyPSAFramework
from tz_ps_pypsa.methods import OPTIMIZE, PF

_HIGHS = SolveOptionGroup(slug=SolveOptionGroupSlug.HIGHS, label="HiGHS")
_PYPSA = SolveOptionGroup(slug=SolveOptionGroupSlug.PYPSA, label="PyPSA")


def _list_method_options(method: str) -> tuple[SolveOption, ...]:
    found = next(held for held in PyPSAFramework().methods if held.name == method)
    return found.options.options


def _applies_only_with_highs(option: SolveOption) -> bool:
    return any(
        condition.option == "solver" and condition.values == ("highs",)
        for condition in option.applies_when
    )


def test_an_optimize_option_that_applies_only_with_highs_is_in_the_highs_group() -> None:
    # Arrange
    options = _list_method_options(OPTIMIZE)

    # Act
    grouped = {option.name: option.group for option in options}

    # Assert
    assert grouped == {
        option.name: _HIGHS if _applies_only_with_highs(option) else _PYPSA for option in options
    }
    assert {_HIGHS, _PYPSA} == set(grouped.values())


def test_every_power_flow_option_is_in_the_pypsa_group() -> None:
    # Act
    groups = {option.group for option in _list_method_options(PF)}

    # Assert
    assert groups == {_PYPSA}
