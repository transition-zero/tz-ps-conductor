from __future__ import annotations

import pytest
from tz_ps_models import SolveOptions
from tz_ps_pypsa.solve_options import (
    FIX_OPTIMAL_CAPACITIES,
    FIX_OPTIMAL_DISPATCH,
    PYPSA_SOLVE_OPTIONS,
)
from tz_ps_solver_pypsa import _fix_methods
from tz_ps_solver_pypsa._fix_methods import list_ticked_fixes


@pytest.fixture
def capacities_ticked_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    options = tuple(
        option.model_copy(update={"default": True})
        if option.name == FIX_OPTIMAL_CAPACITIES
        else option
        for option in PYPSA_SOLVE_OPTIONS.options
    )
    monkeypatch.setattr(_fix_methods, "PYPSA_SOLVE_OPTIONS", SolveOptions(options=options))


@pytest.mark.usefixtures("capacities_ticked_by_default")
@pytest.mark.parametrize(
    ("params", "ticked"),
    [
        ({}, [FIX_OPTIMAL_CAPACITIES]),
        ({FIX_OPTIMAL_CAPACITIES: None}, [FIX_OPTIMAL_CAPACITIES]),
        ({FIX_OPTIMAL_CAPACITIES: False}, []),
        ({FIX_OPTIMAL_DISPATCH: True}, [FIX_OPTIMAL_CAPACITIES, FIX_OPTIMAL_DISPATCH]),
    ],
    ids=["left-out", "sent-as-null", "unticked", "with-another-fix"],
)
def test_a_fix_left_unchosen_takes_its_option_s_default(
    params: dict[str, object], ticked: list[str]
) -> None:
    # Act
    found = list_ticked_fixes(params)

    # Assert
    assert found == ticked
