from __future__ import annotations

import json
import math
from typing import Any

from tz_ps_models import OBJECTIVE, SOLVE_TIME, Parameter
from tz_ps_models.parameter import ValueKind
from tz_ps_solver_support import SolvedParameter, build_output_document

_CAPACITY = Parameter(attribute="p_nom_opt", value_kind=ValueKind.CONSTANT, values=(500.0,))


def _build(**overrides: Any) -> dict[str, Any]:
    arguments: dict[str, Any] = {
        "framework_name": "pypsa",
        "metadata": {OBJECTIVE: 5000.0, SOLVE_TIME: 0.5},
        "timesteps": ["h0", "h1"],
        "parameters": [SolvedParameter("Generator", "gen_1", _CAPACITY)],
    }
    return build_output_document(**{**arguments, **overrides})


def test_the_document_reports_a_succeeded_solve() -> None:
    """A failed solve raises and writes no handover, so no other status is written."""
    assert _build()["status"] == "succeeded"


def test_the_document_carries_the_framework_metadata_and_timesteps() -> None:
    document = _build()

    assert document["framework_name"] == "pypsa"
    assert document["metadata"] == {OBJECTIVE: 5000.0, SOLVE_TIME: 0.5}
    assert document["timesteps"] == ["h0", "h1"]


def test_each_parameter_is_named_by_its_component() -> None:
    assert _build()["parameters"] == [
        {
            "component_type": "Generator",
            "component_name": "gen_1",
            **_CAPACITY.model_dump(mode="json"),
        }
    ]


def test_a_non_finite_number_is_written_as_its_string() -> None:
    unbounded = Parameter(attribute="mu_upper", value_kind=ValueKind.CONSTANT, values=[math.inf])

    document = _build(
        metadata={OBJECTIVE: math.nan, SOLVE_TIME: 0.5},
        parameters=[SolvedParameter("Generator", "gen_1", unbounded)],
    )

    written = json.loads(json.dumps(document, allow_nan=False))
    assert written["metadata"][OBJECTIVE] == "NaN"
    assert written["parameters"][0]["values"] == ["Infinity"]


def test_the_document_writes_its_fields_in_one_order() -> None:
    """The output handover's bytes follow the key order, so one order keeps a solve's
    document identical whichever solver wrote it."""
    document = json.loads(json.dumps(_build()))

    assert list(document) == ["framework_name", "status", "metadata", "timesteps", "parameters"]
    assert list(document["parameters"][0]) == [
        "component_type",
        "component_name",
        *_CAPACITY.model_dump(mode="json"),
    ]


def test_a_solve_with_no_whole_horizon_output_writes_no_parameter() -> None:
    assert _build(parameters=())["parameters"] == []
