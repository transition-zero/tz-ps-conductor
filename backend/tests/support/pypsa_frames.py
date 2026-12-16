from __future__ import annotations

from collections.abc import Sequence

import pandas as pd
import pypsa

_BUS_REFERENCES = ("bus", "bus0", "bus1")


def assert_equal_frames(
    written: pypsa.Network,
    expected: pypsa.Network,
    component_types: Sequence[str] = ("Bus", "Link", "Load", "Generator"),
) -> None:
    """The two hold the same components and series columns, and every number, bus
    reference and series of each, matched by stochastic scenario and name."""
    for component_type in component_types:
        held, wanted = written.components[component_type], expected.components[component_type]
        assert set(held.static.index) == set(wanted.static.index), component_type
        columns = [
            *wanted.static.select_dtypes("number").columns,
            *(column for column in _BUS_REFERENCES if column in wanted.static.columns),
        ]
        pd.testing.assert_frame_equal(
            held.static.reindex(wanted.static.index)[columns],
            wanted.static[columns],
            check_dtype=False,
            check_names=False,
        )
        for attribute, frame in wanted.dynamic.items():
            other = held.dynamic[attribute]
            assert set(other.columns) == set(frame.columns), (component_type, attribute)
            if frame.empty:
                continue
            pd.testing.assert_frame_equal(
                other.reindex(columns=frame.columns),
                frame,
                check_dtype=False,
                check_names=False,
                check_freq=False,
            )
