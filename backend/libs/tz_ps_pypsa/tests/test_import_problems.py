"""What the PyPSA translate step answers for content it cannot model.

Pypsa-free: a duck-typed stand-in network, as test_dynamics.py builds, so the problems
are exercised without pypsa. A NetCDF file cannot carry every refusal these tests drive:
netCDF truncates a name at the NUL character, and one `snapshots` coordinate indexes
every series, so a file holds neither a refused name nor a misaligned series.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pandas as pd
import pytest
from tz_ps_models import InvalidNetworkFileError, LocatedMessage
from tz_ps_models.network_import import MAX_KEPT_PROBLEMS
from tz_ps_pypsa.statics import import_pypsa_network

SNAPSHOTS = pd.Index(["s0", "s1", "s2"])

_GENERATOR_DEFAULTS = {"bus": "", "p_nom": 0.0, "p_max_pu": 1.0, "marginal_cost": 0.0}

_NUL_IN_A_NAME = "g\x000"
# A LocatedMessage normalises the NUL character, so the problem names the row this way.
_REPLACED_NUL_IN_A_NAME = "g\ufffd0"


def _build_frame(columns: dict[str, list[Any]], index: pd.Index = SNAPSHOTS) -> pd.DataFrame:
    return pd.DataFrame(columns, index=index)


def _build_generators(
    rows: dict[str, dict[str, Any]], dynamic: dict[str, pd.DataFrame] | None = None
) -> SimpleNamespace:
    static = pd.DataFrame.from_dict(
        {
            name: {
                attribute: overrides.get(attribute, default)
                for attribute, default in _GENERATOR_DEFAULTS.items()
            }
            for name, overrides in rows.items()
        },
        orient="index",
    )
    return SimpleNamespace(
        empty=bool(static.empty),
        name="Generator",
        defaults=pd.DataFrame({"default": _GENERATOR_DEFAULTS}),
        static=static,
        dynamic=dynamic or {},
    )


def _build_network(groups: list[SimpleNamespace], snapshots: Any = SNAPSHOTS) -> SimpleNamespace:
    return SimpleNamespace(name="n", components=list(groups), snapshots=snapshots)


def _catch_problems(network: Any) -> tuple[LocatedMessage, ...]:
    with pytest.raises(InvalidNetworkFileError) as refused:
        import_pypsa_network(network)
    return refused.value.problems


def _list_places(problems: tuple[LocatedMessage, ...]) -> list[tuple[str | None, ...]]:
    return [
        (problem.type, problem.component_type, problem.name, problem.attribute)
        for problem in problems
    ]


class TestARefusedComponent:
    def test_a_refused_component_answers_a_problem_naming_its_type_name_and_attribute(
        self,
    ) -> None:
        # Arrange
        network = _build_network([_build_generators({_NUL_IN_A_NAME: {"bus": "z1"}})])

        # Act
        problems = _catch_problems(network)

        # Assert
        assert _list_places(problems) == [
            ("attribute-refused", "Generator", _REPLACED_NUL_IN_A_NAME, "name")
        ]

    def test_one_refused_attribute_answers_one_problem(self) -> None:
        # Arrange
        network = _build_network([_build_generators({_NUL_IN_A_NAME: {"bus": "z1"}})])

        # Act
        problems = _catch_problems(network)

        # Assert
        assert len(problems) == 1

    def test_the_problem_says_what_is_wrong_and_then_what_to_do_next(self) -> None:
        # Arrange
        network = _build_network([_build_generators({_NUL_IN_A_NAME: {"bus": "z1"}})])

        # Act
        [problem] = _catch_problems(network)

        # Assert
        assert problem.message.startswith("'g\\x000' holds the NUL character")
        assert problem.message.endswith(
            "Correct the value in the file, or leave it out, then import it again."
        )


class TestARefusedRequiredValue:
    def test_each_refused_required_value_answers_its_own_problem(self) -> None:
        # Arrange
        network = _build_network([_build_generators({"solar": {"bus": 5}})])

        # Act
        problems = _catch_problems(network)

        # Assert
        assert _list_places(problems) == [("value-required", "Generator", "solar", "bus")]

    def test_the_problem_says_what_is_wrong_and_then_what_to_do_next(self) -> None:
        # Arrange
        network = _build_network([_build_generators({"solar": {"bus": 5}})])

        # Act
        [problem] = _catch_problems(network)

        # Assert
        assert problem.message == (
            "5 is not valid, and the Generator needs one: Input should be a valid string. "
            "Correct the value in the file, then import it again."
        )

    def test_the_problem_holds_no_pydantic_prefix(self) -> None:
        # Arrange
        # A validator's own refusal, which pydantic prefixes with "Value error, ".
        network = _build_network([_build_generators({"solar": {"bus": "b\x000"}})])

        # Act
        [problem] = _catch_problems(network)

        # Assert
        assert "Value error," not in problem.message
        assert "holds the NUL character" in problem.message


class TestAMisalignedSeries:
    def test_a_misaligned_series_answers_a_problem_naming_its_type_and_attribute(self) -> None:
        # Arrange
        network = _build_network(
            [
                _build_generators(
                    {"solar": {"bus": "z1"}},
                    {"p_max_pu": _build_frame({"solar": [0.1, 0.2]}, pd.Index(["s0", "s1"]))},
                )
            ]
        )

        # Act
        problems = _catch_problems(network)

        # Assert
        assert _list_places(problems) == [("series-misaligned", "Generator", None, "p_max_pu")]

    def test_the_problem_says_what_is_wrong_and_then_what_to_do_next(self) -> None:
        # Arrange
        network = _build_network(
            [
                _build_generators(
                    {"solar": {"bus": "z1"}},
                    {"p_max_pu": _build_frame({"solar": [0.1, 0.2]}, pd.Index(["s0", "s1"]))},
                )
            ]
        )

        # Act
        [problem] = _catch_problems(network)

        # Assert
        assert problem.message.startswith(
            "the 'p_max_pu' series of a 'Generator' is written over rows"
        )
        assert problem.message.endswith(
            "Write the series over the file's own timesteps, or leave it out, then import "
            "the file again."
        )

    def test_a_second_misaligned_series_answers_its_own_problem(self) -> None:
        # Arrange
        two = pd.Index(["s0", "s1"])
        network = _build_network(
            [
                _build_generators(
                    {"solar": {"bus": "z1"}},
                    {
                        "p_max_pu": _build_frame({"solar": [0.1, 0.2]}, two),
                        "marginal_cost": _build_frame({"solar": [1.0, 2.0]}, two),
                    },
                )
            ]
        )

        # Act
        problems = _catch_problems(network)

        # Assert
        assert sorted(problem.attribute or "" for problem in problems) == [
            "marginal_cost",
            "p_max_pu",
        ]


class TestAStructuredTimeAxis:
    def _build_multi_period_network(self) -> SimpleNamespace:
        pairs = pd.MultiIndex.from_product([[2030, 2040], ["s0", "s1"]])
        return _build_network(
            [
                _build_generators(
                    {"solar": {"bus": "z1"}},
                    {"p_max_pu": _build_frame({"solar": [0.1, 0.2]}, pd.Index(["s0", "s1"]))},
                )
            ],
            snapshots=pairs,
        )

    def test_a_structured_time_axis_answers_one_problem_of_its_own_type(self) -> None:
        # Act
        problems = _catch_problems(self._build_multi_period_network())

        # Assert
        assert _list_places(problems) == [("structured-timesteps", None, None, None)]

    def test_it_stops_the_translate_step_before_any_series_looks_misaligned(self) -> None:
        # Act
        problems = _catch_problems(self._build_multi_period_network())

        # Assert
        assert [problem.type for problem in problems] == ["structured-timesteps"]

    def test_it_keeps_the_problems_the_component_pass_found(self) -> None:
        # Arrange
        pairs = pd.MultiIndex.from_product([[2030, 2040], ["s0", "s1"]])
        network = _build_network([_build_generators({"solar": {"bus": 5}})], snapshots=pairs)

        # Act
        problems = _catch_problems(network)

        # Assert
        assert [problem.type for problem in problems] == [
            "value-required",
            "structured-timesteps",
        ]


class TestEveryProblemOfOneImport:
    def test_a_refused_component_and_a_misaligned_series_answer_both_problems(self) -> None:
        # Arrange
        network = _build_network(
            [
                _build_generators(
                    {"solar": {"bus": 5}},
                    {"p_max_pu": _build_frame({"solar": [0.1, 0.2]}, pd.Index(["s0", "s1"]))},
                )
            ]
        )

        # Act
        problems = _catch_problems(network)

        # Assert
        assert [problem.type for problem in problems] == ["value-required", "series-misaligned"]

    def test_a_network_past_the_cap_answers_the_cap_and_one_count_of_the_rest(self) -> None:
        # Arrange
        rows = {f"g{position}": {"bus": 5} for position in range(MAX_KEPT_PROBLEMS + 2)}
        network = _build_network([_build_generators(rows)])

        # Act
        problems = _catch_problems(network)

        # Assert
        assert len(problems) == MAX_KEPT_PROBLEMS + 1
        assert problems[-1].type == "more-problems"
        assert "2 more problems" in problems[-1].message

    def test_a_network_it_can_model_raises_nothing(self) -> None:
        # Arrange
        network = _build_network(
            [
                _build_generators(
                    {"solar": {"bus": "z1"}}, {"p_max_pu": _build_frame({"solar": [0.1, 0.2, 0.3]})}
                )
            ]
        )

        # Act
        model = import_pypsa_network(network)

        # Assert
        assert [component.name for component in model.components] == ["solar"]


class TestARefusedComponentThatAlsoCarriesASeries:
    def _build_network(self) -> SimpleNamespace:
        return _build_network(
            [
                _build_generators(
                    {"solar": {"bus": 5}},
                    {"p_max_pu": _build_frame({"solar": [0.1, 0.2, 0.3]})},
                )
            ]
        )

    def test_the_series_of_a_refused_component_answers_no_problem_of_its_own(self) -> None:
        # Act
        problems = _catch_problems(self._build_network())

        # Assert
        assert _list_places(problems) == [("value-required", "Generator", "solar", "bus")]
