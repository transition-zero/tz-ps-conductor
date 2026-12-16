from __future__ import annotations

import pytest
from tz_ps_models import MapLayer, NetworkMap

_MAP = NetworkMap(
    layers=(MapLayer("Node", ("east", "north")),),
    placed_type="Node",
    longitude_attribute="east",
    latitude_attribute="north",
)
_MAP_WITH_UNSET_ORIGIN = NetworkMap(
    layers=_MAP.layers,
    placed_type="Node",
    longitude_attribute="east",
    latitude_attribute="north",
    is_origin_unset=True,
)


@pytest.mark.parametrize(
    ("longitude", "latitude", "is_placed"),
    [
        (-0.13, 51.51, True),
        (180.0, 90.0, True),
        (-180.0, -90.0, True),
        (180.5, 10.0, False),
        (10.0, -90.5, False),
        (5.0, None, True),
        (None, 5.0, True),
        (0.0, 0.0, True),
        (None, None, True),
    ],
)
def test_a_place_is_a_longitude_and_a_latitude_in_degrees_with_a_missing_one_read_as_zero(
    longitude: float | None, latitude: float | None, is_placed: bool
) -> None:
    assert _MAP.is_placed(longitude, latitude) is is_placed


@pytest.mark.parametrize(
    ("longitude", "latitude", "is_placed"),
    [(0.0, 0.0, False), (None, None, False), (0.0, None, False), (0.0, 0.5, True)],
)
def test_the_origin_is_no_place_where_the_framework_writes_it_for_an_unset_one(
    longitude: float | None, latitude: float | None, is_placed: bool
) -> None:
    assert _MAP_WITH_UNSET_ORIGIN.is_placed(longitude, latitude) is is_placed
