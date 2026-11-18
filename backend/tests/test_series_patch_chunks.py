from __future__ import annotations

import json
import math
from collections.abc import Iterator
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import SeriesChangeRefusedError
from tz_ps_models import ComponentKey, ComponentModel, NetworkKey, NetworkModel, ProjectModel

from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import get_warehouse
from tz_ps_conductor.errors import MalformedSeriesChangeError
from tz_ps_conductor.series_patch_lines import iterate_series_lines

_PROJECT = "acme"

_NETWORK = "baseline"

_BUS = "zone_1"


def _build_network() -> NetworkModel:
    network = NetworkModel(
        project_name=_PROJECT,
        name=_NETWORK,
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        timesteps=("t0", "t1", "t2"),
    )
    network.add_or_replace(ComponentModel(component_type="Bus", name=_BUS))
    for name in ("gas", "wind"):
        # Splatted: ComponentModel carries its attributes as extras.
        attributes: dict[str, Any] = {"component_type": "Generator", "name": name, "bus": _BUS}
        network.add_or_replace(ComponentModel(**attributes))
    return network


def _iterate_in_chunks(body: bytes, size: int) -> Iterator[bytes]:
    for start in range(0, len(body), size):
        yield body[start : start + size]


def _read_held(name: str) -> list[float]:
    held = get_warehouse().networks.get_version(NetworkKey(project=_PROJECT, name=_NETWORK))
    component = held.network.find_component(ComponentKey(name=name, component_type="Generator"))
    assert component is not None
    parameter = component.find_parameter("p_max_pu")
    assert parameter is not None
    return list(parameter.values)


@pytest.fixture
def project() -> Project:
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name=_PROJECT))
    warehouse.networks.add(_build_network(), "create network")
    return Project.get(_PROJECT)


def test_a_body_laid_out_over_lines_and_split_anywhere_is_written_as_sent(
    project: Project,
) -> None:
    # Arrange
    series = {"gas": [0.5, 1e-3, 1], "wind": ["NaN", "Infinity", 0.25]}
    body = json.dumps({"generators": {"p_max_pu": series}}, indent=2).encode()

    # Act
    project.write_series(_NETWORK, _iterate_in_chunks(body, 3), title="update")

    # Assert
    assert _read_held("gas") == [0.5, 1e-3, 1.0]
    wind = _read_held("wind")
    assert math.isnan(wind[0])
    assert wind[1:] == [math.inf, 0.25]


def test_a_bracket_inside_a_string_does_not_end_the_series(project: Project) -> None:
    # Arrange
    body = b'{"generators": {"p_max_pu": {"gas": [1.0, "] \\"]", 2.0]}}}'

    # Act
    with pytest.raises(SeriesChangeRefusedError) as refused:
        project.write_series(_NETWORK, _iterate_in_chunks(body, 4), title="update")

    # Assert
    [refusal] = refused.value.refused
    assert "not a number at timestep index 1" in refusal.reason


def test_a_body_that_ends_inside_a_series_is_malformed(project: Project) -> None:
    # Arrange
    body = b'{"generators": {"p_max_pu": {"gas": [1.0, 2.0'

    # Act
    with pytest.raises(MalformedSeriesChangeError) as malformed:
        project.write_series(_NETWORK, [body], title="update")

    # Assert
    assert "a series is not closed" in str(malformed.value)


def test_a_series_whose_text_is_not_json_is_malformed_without_naming_a_file(
    project: Project,
) -> None:
    # Arrange
    body = b'{"generators": {"p_max_pu": {"gas": [1.0,, 2.0]}}}'

    # Act
    with pytest.raises(MalformedSeriesChangeError) as malformed:
        project.write_series(_NETWORK, [body], title="update")

    # Assert
    assert str(malformed.value).endswith(
        "the series generators/p_max_pu/gas cannot be read: unexpected character"
    )


def test_an_attribute_that_is_not_an_object_is_named_as_the_body_spelled_it(
    project: Project,
) -> None:
    # Arrange
    body = b'{"generators": {"p_max_pu": [1.0, 2.0, 3.0]}}'

    # Act
    with pytest.raises(MalformedSeriesChangeError) as malformed:
        project.write_series(_NETWORK, [body], title="update")

    # Assert
    assert str(malformed.value).endswith('the attribute "p_max_pu" is not a JSON object')


def test_a_body_that_starts_with_a_byte_order_mark_is_written(project: Project) -> None:
    # Arrange
    body = b'\xef\xbb\xbf{"generators": {"p_max_pu": {"gas": [1, 2, 3]}}}'

    # Act
    project.write_series(_NETWORK, [body], title="update")

    # Assert
    assert _read_held("gas") == [1.0, 2.0, 3.0]


@pytest.mark.parametrize(
    ("series", "reason"),
    [
        pytest.param(
            b'"\\ud800": [1, 2, 3]',
            "the series generators/p_max_pu/\\ud800 cannot be read: no low surrogate in string",
            id="lone surrogate in a name",
        ),
        pytest.param(
            b'"gas": [1..5, 2, 3]',
            "the series generators/p_max_pu/gas cannot be read: no digit after decimal point",
            id="malformed number",
        ),
        pytest.param(
            b'"gas": [1..5, "NaN", 3]',
            "the series generators/p_max_pu/gas cannot be read: "
            "Could not convert string '1..5' to DOUBLE",
            id="malformed number beside a sentinel",
        ),
    ],
)
def test_a_series_duckdb_cannot_read_is_named_with_duckdbs_reason(
    project: Project, series: bytes, reason: str
) -> None:
    # Arrange
    body = b'{"generators": {"p_max_pu": {"wind": [1, 2, 3], ' + series + b"}}}"

    # Act
    with pytest.raises(MalformedSeriesChangeError) as malformed:
        project.write_series(_NETWORK, [body], title="update")

    # Assert
    assert str(malformed.value).endswith(reason)


@pytest.mark.parametrize("second", [b"2", b'"NaN"'])
def test_a_number_past_the_double_range_reads_as_infinity_beside_any_values(
    project: Project, second: bytes
) -> None:
    # Arrange
    body = b'{"generators": {"p_max_pu": {"gas": [1e400, ' + second + b", 3]}}}"

    # Act
    project.write_series(_NETWORK, [body], title="update")

    # Assert
    assert _read_held("gas")[0] == math.inf


def test_a_series_of_numbers_and_sentinels_is_staged_as_one_list_for_duckdb_to_cast() -> None:
    # Arrange
    body = b'{"generators": {"p_max_pu": {"wind": [\n"NaN",\t"Infinity", "-Infinity", 0.25]}}}'

    # Act
    lines = list(iterate_series_lines(NetworkKey(project=_PROJECT, name=_NETWORK), [body]))

    # Assert
    assert [b"".join(line) for line in lines] == [
        b'{"t":"generators","a":"p_max_pu","c":"wind","s":"[ NaN, Infinity, -Infinity, 0.25]"}\n'
    ]
