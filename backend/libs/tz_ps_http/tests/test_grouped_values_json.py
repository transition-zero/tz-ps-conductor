import json
from dataclasses import asdict

import numpy as np
import pytest
from tz_ps_http import schemas
from tz_ps_http.grouped_values_json import write_grouped_values_json, write_results_json
from tz_ps_models import (
    Aggregate,
    GroupedColumn,
    GroupedSeries,
    GroupedValues,
    GroupKey,
    NumberRow,
    OverTime,
    ReducedTime,
    VersionId,
)

_NUMBERS = np.array([0.1, 1 / 3, 1e20, -2.5e-300, np.nan, np.inf, -np.inf, 7.0, -0.0])
_HELD = np.array([True, True, True, True, True, True, True, False, True])


def _build_grouped(series: tuple[GroupedSeries, ...]) -> GroupedValues:
    return GroupedValues(
        version_id=VersionId("v1"),
        results_run_id=None,
        expression='Load.p_set["series":[]]',
        unit="MW",
        varies_over_time=True,
        component_types=("Load",),
        aggregate=Aggregate.SUM,
        time=ReducedTime(0, 9, OverTime.MEAN, (0, 3, 6)),
        keys=(GroupKey("bus", ("b1", None), 2, has_other=False),),
        series=series,
        columns=(GroupedColumn("Load.q_set", None, ("Load",), series, None),),
    )


@pytest.mark.parametrize(
    "series",
    [
        (GroupedSeries((0,), NumberRow(_NUMBERS, _HELD), NumberRow(-_NUMBERS, _HELD)),),
        (GroupedSeries((0, 1), (1.5, None, float("nan")), None), GroupedSeries((1,), (), None)),
    ],
    ids=["arrays", "tuples"],
)
def test_the_written_body_reads_back_as_the_response_model_writes_it(
    series: tuple[GroupedSeries, ...],
) -> None:
    # Arrange
    grouped = _build_grouped(series)
    expected = schemas.GroupedValues.model_validate(asdict(grouped)).model_dump(mode="json")

    # Act
    written = json.loads(write_grouped_values_json(grouped))

    # Assert
    assert written == expected


def test_a_number_is_written_as_python_writes_it() -> None:
    # Arrange
    row = NumberRow(np.array([0.1, 1e20, 1 / 3, 5e-324]), np.ones(4, dtype=np.bool_))

    # Act
    written = write_grouped_values_json(_build_grouped((GroupedSeries((0,), row, None),)))

    # Assert
    assert b'"values":[0.1,1e+20,0.3333333333333333,5e-324]' in written


def test_a_batch_writes_each_result_in_order() -> None:
    # Act
    written = write_results_json("v1", [(b"null", b'{"status":422}'), (b"{}", b"null")])

    # Assert
    assert json.loads(written) == {
        "version_id": "v1",
        "results": [
            {"grouped_values": None, "problem": {"status": 422}},
            {"grouped_values": {}, "problem": None},
        ],
    }
