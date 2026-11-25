"""What the PyPSA translate step answers for content it cannot model.

Pypsa-free: a duck-typed stand-in network, as test_dynamics.py builds, so the problems
are exercised without pypsa. A NetCDF file cannot carry every refusal these tests drive:
netCDF truncates a name at the NUL character, and one `snapshots` coordinate indexes
every series, so a file holds neither a refused name nor a misaligned series.
"""

from __future__ import annotations

from collections.abc import Callable
from types import SimpleNamespace
from typing import Any

import pandas as pd
import pytest
from pydantic import ValidationError
from tz_ps_models import ComponentModel, InvalidNetworkFileError, LocatedMessage
from tz_ps_models.network_import import MAX_KEPT_PROBLEMS, build_refused_component_problems
from tz_ps_pypsa.invalid_values import find_invalid_fields
from tz_ps_pypsa.models import parse_component
from tz_ps_pypsa.registry import build_standard_type_table
from tz_ps_pypsa.statics import import_pypsa_network

SNAPSHOTS = pd.Index(["s0", "s1", "s2"])

_GENERATOR_DEFAULTS = {"bus": "", "p_nom": 0.0, "p_max_pu": 1.0, "marginal_cost": 0.0}

_NUL_IN_A_NAME = "g\x000"
# A LocatedMessage normalises the NUL character, so the problem names the row this way.
_REPLACED_NUL_IN_A_NAME = "g\ufffd0"
_NUL_IN_A_VALUE = "b\x000"


def _build_frame(columns: dict[str, list[Any]], index: pd.Index = SNAPSHOTS) -> pd.DataFrame:
    return pd.DataFrame(columns, index=index)


def _build_generators(
    rows: dict[str, dict[str, Any]],
    dynamic: dict[str, pd.DataFrame] | None = None,
    piecewise: dict[str, pd.DataFrame] | None = None,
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
        piecewise=piecewise or {},
    )


_STANDARD_LINE_TYPE = "NAYY 4x50 SE"


def _build_unchanged_catalogue_line_type(dynamic: dict[str, pd.DataFrame]) -> SimpleNamespace:
    """A standard LineType the file holds unchanged, which the component pass leaves out
    because nothing references it."""
    standard = build_standard_type_table("LineType").loc[[_STANDARD_LINE_TYPE]]
    defaults = dict.fromkeys(standard.columns, 0.0)
    return SimpleNamespace(
        empty=False,
        name="LineType",
        defaults=pd.DataFrame({"default": defaults}),
        static=standard,
        dynamic=dynamic,
        piecewise={},
    )


def _build_group_named_only_with_spaces() -> SimpleNamespace:
    """A component type of whitespace alone, holding one unnamed row. The component pass
    skips that row and keeps no problem for it, and the series pass refuses the name."""
    group = _build_generators({"": {"bus": "z1"}})
    group.name = "   "
    return group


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

    def test_a_component_refused_at_one_attribute_answers_one_problem(self) -> None:
        # Arrange
        network = _build_network([_build_generators({_NUL_IN_A_NAME: {"bus": "z1"}})])

        # Act
        problems = _catch_problems(network)

        # Assert
        assert len(problems) == 1

    def test_a_value_its_union_refuses_answers_one_problem_and_not_one_for_each_member(
        self,
    ) -> None:
        # Arrange
        # An `unmapped` value is typed as a union of the scalars a component can hold, so
        # pydantic answers one error for each member, each naming a kind the file never
        # used. No PyPSA file reaches this: the reader drops a value that is no scalar
        # before the model sees it, so the reader's own call is the boundary to check.
        with pytest.raises(ValidationError) as refused:
            ComponentModel(
                component_type="Generator",
                name="g0",
                unmapped={"first": []},  # type: ignore[dict-item]
            )

        # Act
        problems = build_refused_component_problems(refused.value, "Generator", "g0")

        # Assert
        assert len(refused.value.errors()) > 1
        assert [problem.attribute for problem in problems] == ["first"]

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
            "The value 5 is not valid, and the component cannot be built without it: Input "
            "should be a valid string. Correct the value in the file, then import it again."
        )

    def test_the_problem_holds_no_pydantic_prefix(self) -> None:
        # Arrange
        # A validator's own refusal, which pydantic prefixes with "Value error, ".
        network = _build_network([_build_generators({"solar": {"bus": _NUL_IN_A_VALUE}})])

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
            "The series is written over rows that are not the network's own timesteps."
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

    def test_it_keeps_the_problems_the_component_pass_found_behind_its_own(self) -> None:
        # Arrange
        pairs = pd.MultiIndex.from_product([[2030, 2040], ["s0", "s1"]])
        network = _build_network([_build_generators({"solar": {"bus": 5}})], snapshots=pairs)

        # Act
        problems = _catch_problems(network)

        # Assert
        assert [problem.type for problem in problems] == [
            "structured-timesteps",
            "value-required",
        ]


class TestTheWordsOfAStructuredTimeAxis:
    def test_the_problem_writes_each_part_of_the_label_as_a_timestep(self) -> None:
        # Arrange
        pairs = pd.MultiIndex.from_product([[2030], pd.to_datetime(["2030-01-01"])])
        network = _build_network([_build_generators({"solar": {"bus": "z1"}})], snapshots=pairs)

        # Act
        [problem] = _catch_problems(network)

        # Assert
        assert problem.message.startswith(
            "The time axis holds (2030, 2030-01-01 00:00:00), which is several labels"
        )

    def test_the_problem_keeps_the_file_s_own_words(self) -> None:
        # Arrange
        # A label that reads as pydantic's own prefix must reach the user as the file
        # wrote it.
        pairs = pd.MultiIndex.from_product([["Value error, dawn"], ["s0"]])
        network = _build_network([_build_generators({"solar": {"bus": "z1"}})], snapshots=pairs)

        # Act
        [problem] = _catch_problems(network)

        # Assert
        assert "Value error, dawn" in problem.message


class TestTheReaderOfTheTaggedComponentErrors:
    def test_it_takes_pydantic_s_prefix_off_each_reason(self) -> None:
        # Arrange
        metadata = {
            "name": "solar",
            "component_type": "Generator",
            "bus": _NUL_IN_A_VALUE,
            "unmapped": {},
        }
        with pytest.raises(ValidationError) as refused:
            parse_component(metadata)

        # Act
        invalid = find_invalid_fields(refused.value, "Generator", metadata)

        # Assert
        assert list(invalid) == ["bus"]
        assert invalid["bus"].startswith(f"{_NUL_IN_A_VALUE!r} holds the NUL character")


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


class TestASeriesNamingNoComponent:
    def _build_network(self) -> SimpleNamespace:
        return _build_network(
            [
                _build_generators(
                    {"solar": {"bus": "z1"}},
                    {"p_max_pu": _build_frame({"ghost": [0.1, 0.2, 0.3]})},
                )
            ]
        )

    def test_it_answers_a_problem_naming_the_component_the_file_does_not_hold(self) -> None:
        # Act
        problems = _catch_problems(self._build_network())

        # Assert
        assert _list_places(problems) == [("component-missing", "Generator", "ghost", "p_max_pu")]

    def test_the_problem_says_what_is_wrong_and_then_what_to_do_next(self) -> None:
        # Act
        [problem] = _catch_problems(self._build_network())

        # Assert
        assert problem.message.startswith(
            "The file holds this series, but it holds no such component."
        )
        assert problem.message.endswith(
            "Add the component to the file, or take the series out, then import it again."
        )

    def test_a_refused_row_and_a_series_naming_no_component_answer_both_problems(self) -> None:
        # Arrange
        network = _build_network(
            [
                _build_generators(
                    {"solar": {"bus": 5}},
                    {"p_max_pu": _build_frame({"ghost": [0.1, 0.2, 0.3]})},
                )
            ]
        )

        # Act
        problems = _catch_problems(network)

        # Assert
        assert [problem.type for problem in problems] == ["value-required", "component-missing"]


class TestAnErrorTheSeriesPassDoesNotType:
    def test_it_keeps_the_problems_the_component_pass_already_found(self) -> None:
        # Arrange
        # Two timesteps of one name are a fault no pass of this rung types, and the
        # problems already found are the only words the user has about the file.
        network = _build_network(
            [_build_generators({"solar": {"bus": 5}})], snapshots=pd.Index(["s0", "s0", "s1"])
        )

        # Act
        problems = _catch_problems(network)

        # Assert
        assert [problem.type for problem in problems] == ["value-required"]


class TestAnErrorOneRowOfAGroupDoesNotType:
    def test_it_keeps_the_problems_the_earlier_rows_of_that_group_found(self) -> None:
        # Arrange
        # A list in a static column is a fault no pass of this rung types: pd.isna
        # answers an array, whose truth test raises. The refused row comes first, so its
        # problem is the only words the user has about the file.
        network = _build_network(
            [_build_generators({"solar": {"bus": 5}, "wind": {"p_max_pu": [1.0, 2.0]}})]
        )

        # Act
        problems = _catch_problems(network)

        # Assert
        assert _list_places(problems) == [("value-required", "Generator", "solar", "bus")]


class TestAnErrorOneSeriesOfAFrameDoesNotType:
    def test_it_keeps_the_problems_the_earlier_columns_of_that_frame_found(self) -> None:
        # Arrange
        # Two frames of one attribute in different cases are a fault no pass of this rung
        # types: the component takes the first and refuses the second, because the two
        # would each hold half the data. The column naming no component comes first, so
        # its problem is the only words the user has about the series.
        network = _build_network(
            [
                _build_generators(
                    {"solar": {"bus": "z1"}},
                    {
                        "p_max_pu": _build_frame({"solar": [0.1, 0.2, 0.3]}),
                        "P_max_pu": _build_frame(
                            {"ghost": [0.4, 0.5, 0.6], "solar": [0.7, 0.8, 0.9]}
                        ),
                    },
                )
            ]
        )

        # Act
        problems = _catch_problems(network)

        # Assert
        assert _list_places(problems) == [("component-missing", "Generator", "ghost", "P_max_pu")]


class TestAnErrorOneGroupOfTheSeriesPassDoesNotType:
    def test_it_keeps_the_problems_the_earlier_groups_found(self) -> None:
        # Arrange
        # The misaligned series comes before the group the series pass cannot name, so
        # its problem is the only words the user has about the file.
        network = _build_network(
            [
                _build_generators(
                    {"solar": {"bus": "z1"}},
                    {"p_max_pu": _build_frame({"solar": [0.1, 0.2]}, pd.Index(["s0", "s1"]))},
                ),
                _build_group_named_only_with_spaces(),
            ]
        )

        # Act
        problems = _catch_problems(network)

        # Assert
        assert _list_places(problems) == [("series-misaligned", "Generator", None, "p_max_pu")]


class TestACurveOnARefusedComponent:
    def test_it_warns_nothing_about_a_component_the_refusal_already_explains(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        # Arrange
        curve = pd.DataFrame(
            [[0.0, 1.0], [10.0, 2.0]],
            columns=pd.MultiIndex.from_tuples(
                [("solar", "p_nom"), ("solar", "marginal_cost")], names=["name", "attribute"]
            ),
        )
        network = _build_network(
            [_build_generators({"solar": {"bus": 5}}, piecewise={"marginal_cost": curve})]
        )

        # Act
        with caplog.at_level("WARNING"):
            problems = _catch_problems(network)

        # Assert
        assert [problem.type for problem in problems] == ["value-required"]
        assert not [
            record
            for record in caplog.records
            if "is not in the imported network" in record.getMessage()
        ]


class TestAStructuredTimeAxisPastTheCap:
    def _build_network(self) -> SimpleNamespace:
        rows = {f"g{position}": {"bus": 5} for position in range(MAX_KEPT_PROBLEMS + 1)}
        pairs = pd.MultiIndex.from_product([[2030, 2040], ["s0", "s1"]])
        return _build_network([_build_generators(rows)], snapshots=pairs)

    def test_the_time_axis_answers_its_problem_ahead_of_the_rest(self) -> None:
        # Act
        problems = _catch_problems(self._build_network())

        # Assert
        assert problems[0].type == "structured-timesteps"

    def test_the_list_still_keeps_the_cap_and_counts_the_rest(self) -> None:
        # Act
        problems = _catch_problems(self._build_network())

        # Assert
        assert len(problems) == MAX_KEPT_PROBLEMS + 1
        assert problems[-1].type == "more-problems"


class TestASeriesOnARowTheComponentPassLeftOut:
    def test_a_row_the_file_holds_answers_no_problem(self) -> None:
        # Arrange
        # The component pass drops an unchanged catalogue type on purpose, so its series
        # has nothing to attach to and nothing to report: the file holds the row.
        network = _build_network(
            [
                _build_unchanged_catalogue_line_type(
                    {"r_custom": _build_frame({_STANDARD_LINE_TYPE: [0.1, 0.2, 0.3]})}
                )
            ]
        )

        # Act
        model = import_pypsa_network(network)

        # Assert
        assert [component.name for component in model.components] == []


class TestOneFrameOfSeriesNamingNoComponent:
    def test_the_problems_of_one_frame_keep_the_cap(self) -> None:
        # Arrange
        ghosts = {f"ghost{position}": [0.1, 0.2, 0.3] for position in range(MAX_KEPT_PROBLEMS + 10)}
        network = _build_network(
            [_build_generators({"solar": {"bus": "z1"}}, {"p_max_pu": _build_frame(ghosts)})]
        )

        # Act
        problems = _catch_problems(network)

        # Assert
        assert len(problems) == MAX_KEPT_PROBLEMS + 1
        assert problems[-1].type == "more-problems"


class TestAnUntypedFaultCarriesItsOwnText:
    def test_the_error_holds_the_reason_the_import_stopped(self) -> None:
        # Arrange
        network = _build_network(
            [_build_generators({"solar": {"bus": 5}})], snapshots=pd.Index(["s0", "s0", "s1"])
        )

        # Act
        with pytest.raises(InvalidNetworkFileError) as refused:
            import_pypsa_network(network)

        # Assert
        assert "not unique after canonicalisation" in str(refused.value)
        assert [problem.type for problem in refused.value.problems] == ["value-required"]

    def test_a_fault_that_is_no_file_fault_reaches_the_caller_as_it_is(self) -> None:
        # Arrange
        # An AttributeError is a defect in this reader, not a fault in the file, so the
        # import job must still record it as unknown and log it as one.
        network = _build_network([_build_generators({"solar": {"bus": 5}})])
        network.snapshots = _RaisesAnAttributeError()

        # Act, Assert
        with pytest.raises(AttributeError):
            import_pypsa_network(network)


class _RaisesAnAttributeError:
    def __len__(self) -> int:
        raise AttributeError("a defect in the reader, not a fault in the file")


def _build_network_with_a_refused_name() -> SimpleNamespace:
    return _build_network([_build_generators({_NUL_IN_A_NAME: {"bus": "z1"}})])


def _build_network_with_a_refused_required_value() -> SimpleNamespace:
    return _build_network([_build_generators({"solar": {"bus": 5}})])


def _build_network_with_a_misaligned_series() -> SimpleNamespace:
    return _build_network(
        [
            _build_generators(
                {"solar": {"bus": "z1"}},
                {"p_max_pu": _build_frame({"solar": [0.1, 0.2]}, pd.Index(["s0", "s1"]))},
            )
        ]
    )


def _build_network_with_a_series_naming_no_component() -> SimpleNamespace:
    return _build_network(
        [
            _build_generators(
                {"solar": {"bus": "z1"}},
                {"p_max_pu": _build_frame({"ghost": [0.1, 0.2, 0.3]})},
            )
        ]
    )


def _build_network_with_a_structured_time_axis() -> SimpleNamespace:
    pairs = pd.MultiIndex.from_product([[2030], pd.to_datetime(["2030-01-01"])])
    return _build_network([_build_generators({"solar": {"bus": "z1"}})], snapshots=pairs)


def _build_network_past_the_cap() -> SimpleNamespace:
    rows = {f"g{position}": {"bus": 5} for position in range(MAX_KEPT_PROBLEMS + 2)}
    return _build_network([_build_generators(rows)])


# One network for each slug this reader raises, so a new message cannot bring the place
# back into the words. The spec's slug table lists them.
_NETWORK_BY_SLUG: dict[str, Callable[[], SimpleNamespace]] = {
    "attribute-refused": _build_network_with_a_refused_name,
    "value-required": _build_network_with_a_refused_required_value,
    "series-misaligned": _build_network_with_a_misaligned_series,
    "component-missing": _build_network_with_a_series_naming_no_component,
    "structured-timesteps": _build_network_with_a_structured_time_axis,
    "more-problems": _build_network_past_the_cap,
}


class TestWhatEveryMessageOfThisReaderHolds:
    """The three fields carry the place, and the message says what is wrong with it."""

    @pytest.mark.parametrize("slug", sorted(_NETWORK_BY_SLUG))
    def test_each_network_raises_the_slug_it_stands_for(self, slug: str) -> None:
        # Act
        problems = _catch_problems(_NETWORK_BY_SLUG[slug]())

        # Assert
        assert slug in {problem.type for problem in problems}

    def test_these_networks_raise_every_slug_this_reader_has(self) -> None:
        # Act
        raised = {
            problem.type
            for build_network in _NETWORK_BY_SLUG.values()
            for problem in _catch_problems(build_network())
        }

        # Assert
        assert raised == set(_NETWORK_BY_SLUG)

    @pytest.mark.parametrize("slug", sorted(_NETWORK_BY_SLUG))
    def test_no_message_holds_the_type_the_name_or_the_attribute_of_its_own_problem(
        self, slug: str
    ) -> None:
        # Act
        problems = _catch_problems(_NETWORK_BY_SLUG[slug]())

        # Assert
        for problem in problems:
            for part in (problem.component_type, problem.name, problem.attribute):
                assert part is None or part not in problem.message, problem

    @pytest.mark.parametrize("slug", sorted(_NETWORK_BY_SLUG))
    def test_no_message_opens_with_a_lower_case_letter(self, slug: str) -> None:
        # Act
        problems = _catch_problems(_NETWORK_BY_SLUG[slug]())

        # Assert
        for problem in problems:
            assert not problem.message[:1].islower(), problem
