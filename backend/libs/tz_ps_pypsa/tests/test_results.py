"""Member tests for the PyPSA results import pass.

Pypsa-free: a duck-typed stand-in network whose component groups carry real pandas
frames, with the registry's own ``status`` column, so the pass that drops the results
from the inputs runs as it does on a file.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import numpy as np
import pandas as pd
import pytest
from tz_ps_models import OBJECTIVE, ComponentKey, NetworkFileWarning, NetworkStatus
from tz_ps_models.parameter import ValueKind
from tz_ps_pypsa.statics import import_pypsa_network

TIMESTEPS = pd.Index(["s0", "s1", "s2"])

_GENERATOR_COLUMNS: dict[str, tuple[Any, str]] = {
    "bus": ("", "Input (required)"),
    "p_nom": (0.0, "Input (optional)"),
    "p_max_pu": (1.0, "Input (optional)"),
    "p_nom_opt": (0.0, "Output"),
}

_BUS_COLUMNS: dict[str, tuple[Any, str]] = {
    "v_nom": (1.0, "Input (optional)"),
    "carrier": ("AC", "Input (optional)"),
    "control": ("PQ", "Output"),
}


def _frame(columns: dict[str, list[Any]], index: pd.Index = TIMESTEPS) -> pd.DataFrame:
    return pd.DataFrame(columns, index=index)


def _group(
    component_type: str,
    columns: dict[str, tuple[Any, str]],
    rows: dict[str, dict[str, Any]],
    dynamic: dict[str, pd.DataFrame] | None = None,
) -> SimpleNamespace:
    defaults = {name: default for name, (default, _) in columns.items()}
    static = pd.DataFrame.from_dict(
        {
            name: {field: held.get(field, default) for field, default in defaults.items()}
            for name, held in rows.items()
        },
        orient="index",
    )
    declared = pd.DataFrame(
        {"default": defaults, "status": {name: status for name, (_, status) in columns.items()}}
    )
    return SimpleNamespace(
        empty=bool(static.empty),
        name=component_type,
        defaults=declared,
        static=static,
        dynamic=dynamic or {},
    )


def _generators(
    rows: dict[str, dict[str, Any]], dynamic: dict[str, pd.DataFrame] | None = None
) -> SimpleNamespace:
    return _group("Generator", _GENERATOR_COLUMNS, rows, dynamic)


def _network(groups: list[SimpleNamespace], **held: Any) -> SimpleNamespace:
    return SimpleNamespace(name="n", components=list(groups), snapshots=TIMESTEPS, **held)


def _solar() -> ComponentKey:
    return ComponentKey("solar", "Generator")


def _find_parameter(model: Any, key: ComponentKey, attribute: str) -> Any:
    component = model.find_component(key)
    assert component is not None
    return component.find_parameter(attribute)


def _list_warnings(caplog: pytest.LogCaptureFixture) -> list[tuple[str, str]]:
    found = [NetworkFileWarning.find_in_log_record(record) for record in caplog.records]
    return [(warning.location, warning.message) for warning in found if warning is not None]


class TestAFileThatHoldsResults:
    def test_a_static_result_arrives_as_a_constant(self) -> None:
        model = import_pypsa_network(
            _network([_generators({"solar": {"bus": "z1", "p_nom": 30.0, "p_nom_opt": 20.0}})])
        )

        parameter = _find_parameter(model, _solar(), "p_nom_opt")
        assert parameter is not None
        assert parameter.value_kind is ValueKind.CONSTANT
        assert list(parameter.values) == [20.0]
        assert model.find_value(_solar(), "p_nom") == 30.0

    def test_the_network_reports_that_it_succeeded(self) -> None:
        model = import_pypsa_network(
            _network([_generators({"solar": {"bus": "z1", "p_nom_opt": 20.0}})])
        )

        assert model.status is NetworkStatus.SUCCEEDED

    def test_the_objective_reaches_the_metadata(self) -> None:
        model = import_pypsa_network(
            _network(
                [_generators({"solar": {"bus": "z1", "p_nom_opt": 20.0}})],
                objective=125.0,
                objective_constant=25.0,
            )
        )

        assert model.metadata == {"objective": 125.0, "objective_constant": 25.0}

    def test_a_network_that_reports_no_objective_still_holds_its_results(self) -> None:
        model = import_pypsa_network(
            _network([_generators({"solar": {"bus": "z1", "p_nom_opt": 20.0}})])
        )

        assert model.metadata == {}
        assert model.find_value(_solar(), "p_nom_opt") == 20.0

    def test_a_result_equal_to_the_registry_default_is_kept(self) -> None:
        # Absent, it would read as a solve that produced nothing for this generator,
        # which is not what a chosen capacity of 0 says.
        model = import_pypsa_network(
            _network(
                [
                    _generators(
                        {
                            "solar": {"bus": "z1", "p_nom_opt": 20.0},
                            "wind": {"bus": "z1", "p_nom_opt": 0.0},
                        }
                    )
                ]
            )
        )

        assert model.find_value(ComponentKey("wind", "Generator"), "p_nom_opt") == 0.0


class TestAFileNobodySolved:
    """PyPSA holds a column for each result whether the network was solved or not, so a
    column of registry defaults is the one signal that no solve ran."""

    def test_the_network_reports_that_it_never_ran(self) -> None:
        model = import_pypsa_network(
            _network([_generators({"solar": {"bus": "z1", "p_nom": 30.0}})])
        )

        assert model.status is NetworkStatus.NOT_RUN
        assert model.metadata == {}

    def test_no_result_is_attached(self) -> None:
        model = import_pypsa_network(
            _network([_generators({"solar": {"bus": "z1", "p_nom": 30.0}})])
        )

        assert model.list_component_parameters(_solar()) == []

    def test_a_result_it_could_not_read_is_not_reported(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        # Nothing was read, so the file holds no result, and there is no solve to report
        # a loss against.
        with caplog.at_level("WARNING"):
            model = import_pypsa_network(
                _network(
                    [
                        _generators(
                            {"solar": {"bus": "z1"}},
                            {"p": _frame({"solar": [10.0, 20.0]}, index=pd.Index(["s0", "s1"]))},
                        )
                    ]
                )
            )

        assert model.status is NetworkStatus.NOT_RUN
        assert _list_warnings(caplog) == []

    def test_an_objective_alone_is_not_a_solve(self) -> None:
        # A file can carry an objective from a run whose values an edit has since
        # cleared, and the objective then answers for results the file no longer holds.
        model = import_pypsa_network(
            _network([_generators({"solar": {"bus": "z1"}})], objective=125.0)
        )

        assert model.status is NetworkStatus.NOT_RUN
        assert model.metadata == {}


class TestAResultSeries:
    def test_a_populated_result_frame_arrives_as_a_series(self) -> None:
        model = import_pypsa_network(
            _network(
                [
                    _generators(
                        {"solar": {"bus": "z1", "p_nom_opt": 20.0}},
                        {"p": _frame({"solar": [10.0, 20.0, 15.0]})},
                    )
                ]
            )
        )

        parameter = _find_parameter(model, _solar(), "p")
        assert parameter is not None
        assert parameter.value_kind is ValueKind.SERIES
        assert list(parameter.values) == [10.0, 20.0, 15.0]

    def test_a_result_frame_alone_is_a_solve(self) -> None:
        model = import_pypsa_network(
            _network(
                [_generators({"solar": {"bus": "z1"}}, {"p": _frame({"solar": [10.0, 0.0, 0.0]})})]
            )
        )

        assert model.status is NetworkStatus.SUCCEEDED

    def test_a_result_frame_of_text_alone_is_no_solve(self) -> None:
        """A frame this reader cannot place is no evidence of a solve. Counted by its index
        alone, it would mark the network solved and give every other component the
        registry's defaults as its results."""
        model = import_pypsa_network(
            _network(
                [
                    _generators(
                        {"solar": {"bus": "z1"}}, {"p": _frame({"solar": ["on", "off", "on"]})}
                    )
                ]
            )
        )

        assert model.status is NetworkStatus.NOT_RUN

    def test_a_result_frame_naming_no_component_of_the_file_is_no_solve(self) -> None:
        """Every value of the frame belongs to a component the file does not hold, so the
        reader attaches none of them."""
        model = import_pypsa_network(
            _network(
                [_generators({"solar": {"bus": "z1"}}, {"p": _frame({"gone": [1.0, 2.0, 3.0]})})]
            )
        )

        assert model.status is NetworkStatus.NOT_RUN

    def test_a_solve_whose_every_result_is_the_registry_default_reads_as_unsolved(self) -> None:
        """A gap this import leaves, recorded so a reader does not take it for a fault.
        PyPSA writes no column for a result that equals its default in every row, so a
        solve whose answers are all zero holds nothing to tell it from an unsolved file.
        The design's "What this leaves undone" names it."""
        model = import_pypsa_network(_network([_generators({"solar": {"bus": "z1"}})]))

        assert model.status is NetworkStatus.NOT_RUN

    def test_a_result_for_a_component_the_file_does_not_hold_is_left_out(self) -> None:
        model = import_pypsa_network(
            _network(
                [
                    _generators(
                        {"solar": {"bus": "z1", "p_nom_opt": 20.0}},
                        {"p": _frame({"solar": [10.0, 20.0, 15.0], "gone": [1.0, 2.0, 3.0]})},
                    )
                ]
            )
        )

        assert model.find_component(ComponentKey("gone", "Generator")) is None
        assert list(_find_parameter(model, _solar(), "p").values) == [10.0, 20.0, 15.0]

    def test_a_result_on_other_timesteps_is_left_out_and_reported(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        with caplog.at_level("WARNING"):
            model = import_pypsa_network(
                _network(
                    [
                        _generators(
                            {"solar": {"bus": "z1", "p_nom_opt": 20.0}},
                            {"p": _frame({"solar": [10.0, 20.0]}, index=pd.Index(["s0", "s1"]))},
                        )
                    ]
                )
            )

        assert _find_parameter(model, _solar(), "p") is None
        # A location with no component name keeps the empty part, as build_location states.
        assert [place for place, _ in _list_warnings(caplog)] == ["Generator..p"]

    def test_a_result_of_text_is_left_out_and_reported(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        with caplog.at_level("WARNING"):
            model = import_pypsa_network(
                _network(
                    [
                        _generators(
                            {"solar": {"bus": "z1", "p_nom_opt": 20.0}},
                            {"p": _frame({"solar": ["on", "off", "on"]})},
                        )
                    ]
                )
            )

        assert _find_parameter(model, _solar(), "p") is None
        assert [place for place, _ in _list_warnings(caplog)] == ["Generator.solar.p"]


class TestAResultTheModelCannotHold:
    """A parameter carries numbers, so a result the registry types as text has nowhere to
    go. PyPSA keeps such a column on every network, so only a value of its own is said
    out loud."""

    def test_a_text_result_is_reported(self, caplog: pytest.LogCaptureFixture) -> None:
        with caplog.at_level("WARNING"):
            model = import_pypsa_network(
                _network(
                    [
                        _group("Bus", _BUS_COLUMNS, {"zone": {"control": "Slack"}}),
                        _generators({"solar": {"bus": "zone", "p_nom_opt": 20.0}}),
                    ]
                )
            )

        assert model.status is NetworkStatus.SUCCEEDED
        assert [place for place, _ in _list_warnings(caplog)] == ["Bus..control"]

    def test_a_text_result_holding_its_default_is_not_reported(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        with caplog.at_level("WARNING"):
            import_pypsa_network(
                _network(
                    [
                        _group("Bus", _BUS_COLUMNS, {"zone": {}}),
                        _generators({"solar": {"bus": "zone", "p_nom_opt": 20.0}}),
                    ]
                )
            )

        assert _list_warnings(caplog) == []


class TestTheResultsSurviveTheModel:
    def test_the_results_are_held_as_results_and_not_as_inputs(self) -> None:
        model = import_pypsa_network(
            _network(
                [
                    _generators(
                        {"solar": {"bus": "z1", "p_nom": 30.0, "p_nom_opt": 20.0}},
                        {"p": _frame({"solar": [10.0, 20.0, 15.0]})},
                    )
                ],
                objective=125.0,
            )
        )

        model.clear_results()

        assert model.status is NetworkStatus.NOT_RUN
        assert model.metadata == {}
        assert model.list_component_parameters(_solar()) == []
        assert model.find_value(_solar(), "p_nom") == 30.0

    def test_the_results_survive_a_dump_and_a_read_back(self) -> None:
        model = import_pypsa_network(
            _network(
                [
                    _group("Bus", _BUS_COLUMNS, {"z1": {}}),
                    _generators(
                        {"solar": {"bus": "z1", "p_nom_opt": 20.0}},
                        {"p": _frame({"solar": [10.0, 20.0, 15.0]})},
                    ),
                ],
                objective=125.0,
            )
        )
        model.validate_values()

        again = type(model).model_validate(model.model_dump())

        assert again.status is NetworkStatus.SUCCEEDED
        assert again.metadata[OBJECTIVE] == 125.0
        assert np.array_equal(_find_parameter(again, _solar(), "p").values, [10.0, 20.0, 15.0])
        assert list(_find_parameter(again, _solar(), "p_nom_opt").values) == [20.0]


_GLOBAL_CONSTRAINT_COLUMNS: dict[str, tuple[Any, str]] = {
    "constant": (0.0, "Input (optional)"),
    "sense": ("==", "Input (optional)"),
    "mu": (0, "Output"),
}


class TestTheDualsOfASolve:
    def test_an_hourly_dual_arrives_as_a_series(self) -> None:
        model = import_pypsa_network(
            _network(
                [
                    _generators(
                        {"solar": {"bus": "z1", "p_nom_opt": 20.0}},
                        {"mu_upper": _frame({"solar": [0.0, 4.5, 0.0]})},
                    )
                ]
            )
        )

        parameter = _find_parameter(model, _solar(), "mu_upper")
        assert parameter is not None
        assert parameter.value_kind is ValueKind.SERIES
        assert list(parameter.values) == [0.0, 4.5, 0.0]

    def test_a_global_constraints_dual_arrives_as_a_constant(self) -> None:
        model = import_pypsa_network(
            _network(
                [
                    _group(
                        "GlobalConstraint",
                        _GLOBAL_CONSTRAINT_COLUMNS,
                        {"co2": {"constant": 1000.0, "sense": "<=", "mu": -31.0}},
                    )
                ]
            )
        )

        key = ComponentKey("co2", "GlobalConstraint")
        parameter = _find_parameter(model, key, "mu")
        assert parameter is not None
        assert parameter.value_kind is ValueKind.CONSTANT
        assert list(parameter.values) == [-31.0]
        assert model.find_value(key, "constant") == 1000.0
