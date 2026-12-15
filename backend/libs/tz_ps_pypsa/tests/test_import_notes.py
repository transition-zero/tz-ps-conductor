"""What the PyPSA translate step says of content it keeps or leaves out without a refusal.

Pypsa-free: a duck-typed stand-in network, as test_import_problems.py builds.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pandas as pd
import pytest
from tz_ps_models import InvalidNetworkFileError, NetworkFileWarning, NetworkModel, NetworkStatus
from tz_ps_pypsa.statics import import_pypsa_network

_SNAPSHOTS = pd.Index(["s0", "s1", "s2"])
_DEFAULTS = {"bus": "", "p_nom": 0.0, "p_nom_max": float("inf"), "marginal_cost": 0.0}


def _build_generators(
    rows: dict[str, dict[str, Any]], dynamic: dict[str, pd.DataFrame] | None = None
) -> SimpleNamespace:
    static = pd.DataFrame.from_dict(
        {name: {**_DEFAULTS, "bus": "z1", **overrides} for name, overrides in rows.items()},
        orient="index",
    )
    return SimpleNamespace(
        empty=False,
        name="Generator",
        defaults=pd.DataFrame({"default": _DEFAULTS}),
        static=static,
        dynamic=dynamic or {},
        piecewise={},
    )


def _import(
    generators: SimpleNamespace, caplog: pytest.LogCaptureFixture
) -> tuple[NetworkModel, list[tuple[str, str]]]:
    network = SimpleNamespace(name="n", components=[generators], snapshots=_SNAPSHOTS)
    with caplog.at_level("WARNING"):
        model = import_pypsa_network(network)
    found = [NetworkFileWarning.find_in_log_record(record) for record in caplog.records]
    return model, [(warning.location, warning.message) for warning in found if warning is not None]


def test_a_file_that_holds_solved_series_keeps_its_results_and_says_nothing_of_them(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Arrange
    solved = pd.DataFrame({"gas": [10.0, 20.0, 30.0]}, index=_SNAPSHOTS)

    # Act
    model, warnings = _import(_build_generators({"gas": {}}, {"p": solved}), caplog)

    # Assert
    assert warnings == []
    assert model.status is NetworkStatus.SUCCEEDED
    result = model.components[0].find_parameter("p")
    assert result is not None
    assert result.values.tolist() == [10.0, 20.0, 30.0]


def test_a_file_whose_output_frames_hold_no_column_says_nothing_of_results(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Arrange
    unsolved = pd.DataFrame(index=_SNAPSHOTS)

    # Act
    _, warnings = _import(_build_generators({"gas": {}}, {"p": unsolved}), caplog)

    # Assert
    assert warnings == []


def test_the_values_that_are_not_finite_are_kept_and_counted_by_attribute(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Arrange
    availability = pd.DataFrame(
        {"gas": [1.0, float("nan"), 1.0], "wind": [float("nan"), float("inf"), 0.5]},
        index=_SNAPSHOTS,
    )
    generators = _build_generators(
        {"gas": {"p_nom": float("inf")}, "wind": {"p_nom": float("inf")}, "coal": {"p_nom": 5.0}},
        {"p_max_pu": availability},
    )

    # Act
    model, warnings = _import(generators, caplog)

    # Assert
    assert warnings == [
        ("Generator..p_max_pu", "3 values are not finite (NaN or infinite). The import kept them."),
        ("Generator..p_nom", "2 values are not finite (NaN or infinite). The import kept them."),
    ]
    held = {component.name: component.find_value("p_nom") for component in model.components}
    assert held == {"coal": 5.0, "gas": float("inf"), "wind": float("inf")}


def test_one_value_that_is_not_finite_is_counted_in_the_singular(
    caplog: pytest.LogCaptureFixture,
) -> None:
    _, warnings = _import(_build_generators({"gas": {"marginal_cost": float("nan")}}), caplog)

    assert warnings == [
        ("Generator..marginal_cost", "1 value is not finite (NaN or infinite). The import kept it.")
    ]


def test_a_value_that_is_not_finite_in_an_undeclared_column_is_counted(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Arrange
    generators = _build_generators({"gas": {"custom_limit": float("inf")}})

    # Act
    model, warnings = _import(generators, caplog)

    # Assert
    assert (
        "Generator..custom_limit",
        "1 value is not finite (NaN or infinite). The import kept it.",
    ) in warnings
    assert model.components[0].unmapped["custom_limit"] == float("inf")


def test_a_refused_import_does_not_say_that_it_kept_a_value(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Arrange
    generators = _build_generators({"gas": {"p_nom": float("inf")}, "solar": {"bus": 5}})

    # Act
    with pytest.raises(InvalidNetworkFileError):
        _import(generators, caplog)

    # Assert
    found = [NetworkFileWarning.find_in_log_record(record) for record in caplog.records]
    assert [warning.location for warning in found if warning is not None] == []


def test_a_value_that_is_its_default_of_infinity_is_not_counted(
    caplog: pytest.LogCaptureFixture,
) -> None:
    _, warnings = _import(_build_generators({"gas": {"p_nom_max": float("inf")}}), caplog)

    assert warnings == []
