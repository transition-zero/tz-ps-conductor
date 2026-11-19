from __future__ import annotations

import numpy as np
import pytest
from tz_ps_testing.supply_study import (
    STUDY_CONSUMER,
    STUDY_CONSUMER_LOAD_MW,
    STUDY_HOURS,
    STUDY_NODE,
    STUDY_TARGET,
)
from tz_ps_workflow import HourlySeries, TimestepsMismatchError
from tz_ps_workflow_supply import ConsumerNotFoundError
from tz_ps_workflow_supply.steps import Technology, add_consumer, set_import_share

from tz_ps_conductor import Network

_SHARE = tuple(float(hour % 4) / 4.0 for hour in range(STUDY_HOURS))


def _build_consumer_network(grid: Network) -> Network:
    return add_consumer(
        grid,
        node=STUDY_NODE,
        consumer=STUDY_CONSUMER,
        load_mw=STUDY_CONSUMER_LOAD_MW,
        target=STUDY_TARGET,
        technologies=[Technology.ONWIND, Technology.SOLAR],
    )


def test_the_share_reaches_the_import_link_as_a_series(grid: Network) -> None:
    with_consumer = _build_consumer_network(grid)

    changed = set_import_share(
        with_consumer,
        consumer=STUDY_CONSUMER,
        share=HourlySeries(timesteps=with_consumer.timesteps, values=_SHARE),
    )

    held = changed.get_component_handle("Link", f"{STUDY_CONSUMER} import").find_value(
        "efficiency2"
    )
    assert isinstance(held, np.ndarray)
    assert list(held) == list(_SHARE)


def test_the_share_is_read_back_as_a_series_and_never_as_one_number(grid: Network) -> None:
    """#478 finding 7: code that reads the static slot of a series ``efficiency2`` sees
    1.0, which reads as a grid whose every import is counted."""
    with_consumer = _build_consumer_network(grid)

    changed = set_import_share(
        with_consumer,
        consumer=STUDY_CONSUMER,
        share=HourlySeries(timesteps=with_consumer.timesteps, values=_SHARE),
    )

    held = changed.get_component_handle("Link", f"{STUDY_CONSUMER} import").find_value(
        "efficiency2"
    )
    assert not isinstance(held, float)
    assert held is not None and len(held) == STUDY_HOURS


def test_a_share_with_other_time_labels_is_refused(grid: Network) -> None:
    with_consumer = _build_consumer_network(grid)
    other = tuple(label.replace("2030", "2031") for label in with_consumer.timesteps)

    with pytest.raises(TimestepsMismatchError):
        set_import_share(
            with_consumer,
            consumer=STUDY_CONSUMER,
            share=HourlySeries(timesteps=other, values=_SHARE),
        )


def test_a_share_for_a_consumer_the_network_does_not_hold_is_refused(grid: Network) -> None:
    with pytest.raises(ConsumerNotFoundError) as refusal:
        set_import_share(
            grid,
            consumer="Nobody",
            share=HourlySeries(timesteps=grid.timesteps, values=_SHARE),
        )

    assert "Nobody" in str(refusal.value)


def test_writing_the_share_drops_the_results_of_the_last_solve(grid: Network) -> None:
    """Each pass solves the network that the pass before changed, so the share must land
    on a network with no results on it."""
    with_consumer = _build_consumer_network(grid)

    changed = set_import_share(
        with_consumer,
        consumer=STUDY_CONSUMER,
        share=HourlySeries(timesteps=with_consumer.timesteps, values=_SHARE),
    )

    assert not changed.has_results()
