from __future__ import annotations

import numpy as np
import pytest
from tz_ps_testing.cfe_study import (
    CFE_BUYER,
    CFE_BUYER_LOAD_MW,
    CFE_HOURS,
    CFE_NODE,
    CFE_TARGET,
)
from tz_ps_workflow import HourlySeries, TimestepsMismatchError
from tz_ps_workflow_cfe import BuyerNotFoundError
from tz_ps_workflow_cfe.steps import Technology, add_buyer, set_grid_cfe_share

from tz_ps_composer import Network

_SHARE = tuple(float(hour % 4) / 4.0 for hour in range(CFE_HOURS))


def _build_buyer_network(grid: Network) -> Network:
    return add_buyer(
        grid,
        node=CFE_NODE,
        buyer=CFE_BUYER,
        load_mw=CFE_BUYER_LOAD_MW,
        target=CFE_TARGET,
        technologies=[Technology.ONWIND, Technology.SOLAR],
    )


def test_the_share_reaches_the_import_link_as_a_series(grid: Network) -> None:
    with_buyer = _build_buyer_network(grid)

    changed = set_grid_cfe_share(
        with_buyer,
        buyer=CFE_BUYER,
        share=HourlySeries(timesteps=with_buyer.timesteps, values=_SHARE),
    )

    held = changed.get_component_handle("Link", f"{CFE_BUYER} import").find_value("efficiency2")
    assert isinstance(held, np.ndarray)
    assert list(held) == list(_SHARE)


def test_the_share_is_read_back_as_a_series_and_never_as_one_number(grid: Network) -> None:
    """#478 finding 7: code that reads the static slot of a series ``efficiency2`` sees
    1.0, which reads as a fully clean grid."""
    with_buyer = _build_buyer_network(grid)

    changed = set_grid_cfe_share(
        with_buyer,
        buyer=CFE_BUYER,
        share=HourlySeries(timesteps=with_buyer.timesteps, values=_SHARE),
    )

    held = changed.get_component_handle("Link", f"{CFE_BUYER} import").find_value("efficiency2")
    assert not isinstance(held, float)
    assert held is not None and len(held) == CFE_HOURS


def test_a_share_with_other_time_labels_is_refused(grid: Network) -> None:
    with_buyer = _build_buyer_network(grid)
    other = tuple(label.replace("2030", "2031") for label in with_buyer.timesteps)

    with pytest.raises(TimestepsMismatchError):
        set_grid_cfe_share(
            with_buyer,
            buyer=CFE_BUYER,
            share=HourlySeries(timesteps=other, values=_SHARE),
        )


def test_a_share_for_a_buyer_the_network_does_not_hold_is_refused(grid: Network) -> None:
    with pytest.raises(BuyerNotFoundError) as refusal:
        set_grid_cfe_share(
            grid,
            buyer="Nobody",
            share=HourlySeries(timesteps=grid.timesteps, values=_SHARE),
        )

    assert "Nobody" in str(refusal.value)


def test_writing_the_share_drops_the_results_of_the_last_solve(grid: Network) -> None:
    """Each pass solves the network that the pass before changed, so the share must land
    on a network with no results on it."""
    with_buyer = _build_buyer_network(grid)

    changed = set_grid_cfe_share(
        with_buyer,
        buyer=CFE_BUYER,
        share=HourlySeries(timesteps=with_buyer.timesteps, values=_SHARE),
    )

    assert not changed.has_results()
