from __future__ import annotations

import pytest
from pydantic import ValidationError
from tz_ps_models import (
    ComponentModel,
    ImportFailureReason,
    ImportOutcome,
    LocatedMessage,
    NetworkFileWarning,
)
from tz_ps_models.component import ComponentKey
from tz_ps_models.derived_values import build_kept_derived_values
from tz_ps_models.dimensions import DimensionProblem
from tz_ps_models.errors import Inconsistency
from tz_ps_models.network_import import (
    IMPORT_WORDS_BEYOND_THE_CAP,
    MAX_KEPT_PROBLEMS,
    KeptProblems,
    build_dimension_problems,
    build_message_text,
    build_misaligned_series_problem,
    build_missing_component_problem,
    build_refused_component_problems,
    build_required_value_problems,
    build_structured_timesteps_problem,
)

_REFUSED_ATTRIBUTE = "attribute-refused"

# Each kind pydantic names for a member of the `unmapped` value union, none of which a
# file that holds a list ever used.
_UNION_MEMBER_KINDS = ("boolean", "integer", "number", "string")


def _refuse(**values: object) -> ValidationError:
    with pytest.raises(ValidationError) as refused:
        ComponentModel(**values)  # type: ignore[arg-type]
    return refused.value


class TestAnOutcomeKeepsItsProblems:
    def test_a_failure_keeps_the_problems_it_was_given(self) -> None:
        problem = LocatedMessage(
            type=_REFUSED_ATTRIBUTE,
            component_type="Generator",
            name="g0",
            attribute="p_nom",
            message="'lots' is not a valid number",
        )

        outcome = ImportOutcome.build_failure(
            ImportFailureReason.INVALID_NETWORK_VALUES,
            "the file holds a bad value",
            problems=(problem,),
        )

        assert outcome.problems == (problem,)

    def test_a_failure_given_no_problems_holds_none(self) -> None:
        outcome = ImportOutcome.build_failure(
            ImportFailureReason.NETWORK_FILE_UNREADABLE, "the file is not a network"
        )

        assert outcome.problems == ()


class TestALocatedMessageNamesWhatItCan:
    def test_a_message_about_one_attribute_locates_all_three_parts(self) -> None:
        problem = LocatedMessage(
            type=_REFUSED_ATTRIBUTE,
            component_type="Generator",
            name="g0",
            attribute="p_nom",
            message="refused",
        )

        assert problem.location == "Generator.g0.p_nom"

    def test_a_message_about_nothing_in_the_file_locates_nothing(self) -> None:
        problem = LocatedMessage(type="more-problems", message="and 3 more")

        assert (problem.component_type, problem.name, problem.attribute) == (None, None, None)
        assert problem.location == ""

    def test_a_warning_locates_itself_as_a_message_of_the_same_three_parts_does(self) -> None:
        warning = NetworkFileWarning(
            message="refused", component_type="Carrier", attribute="co2_emissions"
        )
        problem = LocatedMessage(
            type=_REFUSED_ATTRIBUTE,
            component_type="Carrier",
            attribute="co2_emissions",
            message="refused",
        )

        # An attribute with no name keeps the empty name part, so `Carrier..co2_emissions`
        # does not read as a component called `co2_emissions`.
        assert problem.location == warning.location == "Carrier..co2_emissions"


class TestTheReaderOfTheUntaggedComponentErrors:
    def test_a_refused_attribute_becomes_one_problem_that_names_the_component(self) -> None:
        # Arrange
        refused = _refuse(component_type="Bus", name="b0", p_nom=object())

        # Act
        problems = build_refused_component_problems(refused, "Generator", "g0")

        # Assert
        assert [
            (problem.type, problem.component_type, problem.name, problem.attribute)
            for problem in problems
        ] == [(_REFUSED_ATTRIBUTE, "Generator", "g0", "p_nom")]

    def test_a_refused_value_under_unmapped_is_located_at_its_own_key(self) -> None:
        # Arrange
        refused = _refuse(component_type="Bus", name="b0", unmapped={"first": []})

        # Act
        problems = build_refused_component_problems(refused, "Bus", "b0")

        # Assert
        assert [problem.attribute for problem in problems] == ["first"]

    def test_two_refused_values_under_unmapped_become_two_problems(self) -> None:
        # Arrange
        refused = _refuse(component_type="Bus", name="b0", unmapped={"first": [], "second": {}})

        # Act
        problems = build_refused_component_problems(refused, "Bus", "b0")

        # Assert
        assert [problem.attribute for problem in problems] == ["first", "second"]

    def test_a_value_the_union_wholly_refuses_names_no_kind_the_file_never_used(self) -> None:
        # Arrange
        # Pydantic answers one error for each member of the union, in member order, so the
        # first names a kind the file never used.
        refused = _refuse(component_type="Bus", name="b0", unmapped={"first": []})

        # Act
        [problem] = build_refused_component_problems(refused, "Bus", "b0")

        # Assert
        assert not [kind for kind in _UNION_MEMBER_KINDS if kind in problem.message]

    def test_a_value_the_union_wholly_refuses_says_what_is_wrong_as_a_sentence(self) -> None:
        # Arrange
        refused = _refuse(component_type="Bus", name="b0", unmapped={"first": []})

        # Act
        [problem] = build_refused_component_problems(refused, "Bus", "b0")

        # Assert
        assert problem.message.startswith(
            "The value in the file is not one this attribute can hold."
        )

    def test_a_refusal_about_the_whole_component_names_no_attribute(self) -> None:
        # Arrange
        with pytest.raises(ValidationError) as refused:
            ComponentModel.model_validate("not a component")

        # Act
        problems = build_refused_component_problems(refused.value, "Generator", "g0")

        # Assert
        assert [(problem.name, problem.attribute) for problem in problems] == [("g0", None)]

    def test_every_problem_says_what_to_do_next(self) -> None:
        # Arrange
        refused = _refuse(component_type="Bus", name="b0", unmapped={"first": [], "second": {}})

        # Act
        problems = build_refused_component_problems(refused, "Bus", "b0")

        # Assert
        assert len(problems) == 2
        assert all(
            problem.message.endswith(
                ". Correct the value in the file, or leave it out, then import it again."
            )
            for problem in problems
        )

    def test_a_reason_that_ends_in_a_full_stop_does_not_gain_a_second(self) -> None:
        # Arrange
        refused = _refuse(component_type="Bus", name="b0", p_nom=object())

        # Act
        [problem] = build_refused_component_problems(refused, "Bus", "b0")

        # Assert
        assert ".." not in problem.message

    def test_a_reason_holds_neither_pydantic_s_prefix_nor_a_python_class(self) -> None:
        # Arrange
        refused = _refuse(component_type="Bus", name="b0", p_nom=object())

        # Act
        [problem] = build_refused_component_problems(refused, "Bus", "b0")

        # Assert
        assert problem.message.startswith(
            "Value for p_nom is not of a currently supported metadata type."
        )
        assert "Value error," not in problem.message
        assert "<class" not in problem.message


class TestAMessageJoinsADiagnosisToARemedy:
    def test_a_diagnosis_with_no_full_stop_gains_one(self) -> None:
        assert build_message_text("the value is not valid", "Try again.") == (
            "the value is not valid. Try again."
        )

    def test_a_diagnosis_that_ends_in_a_full_stop_gains_no_second(self) -> None:
        assert build_message_text("the value is not valid.", "Try again.") == (
            "the value is not valid. Try again."
        )

    def test_a_diagnosis_that_ends_in_whitespace_keeps_its_stop_beside_its_words(self) -> None:
        assert build_message_text("the value is not valid.\n", "Try again.") == (
            "the value is not valid. Try again."
        )

    def test_a_diagnosis_that_ends_in_whitespace_without_a_stop_gains_one(self) -> None:
        assert build_message_text("the value is not valid \n ", "Try again.") == (
            "the value is not valid. Try again."
        )


class TestALocatedMessageKeepsNoNulCharacter:
    def test_each_text_of_a_message_replaces_the_nul_character(self) -> None:
        problem = LocatedMessage(
            type="attribute\x00refused",
            component_type="Gen\x00erator",
            name="g\x000",
            attribute="p_\x00nom",
            message="'x\x00y' is not valid",
        )

        assert "\x00" not in "".join(
            (
                problem.type,
                problem.component_type or "",
                problem.name or "",
                problem.attribute or "",
            )
        )
        assert problem.message == "'x\ufffdy' is not valid"


class TestTheProblemOfARefusedRequiredValue:
    def test_a_refused_required_value_becomes_one_problem_that_names_its_place(self) -> None:
        # Arrange
        refused = Inconsistency("Link", "l0", "bus0", "the value 5 is not valid")

        # Act
        [problem] = build_required_value_problems([refused])

        # Assert
        assert (problem.type, problem.component_type, problem.name, problem.attribute) == (
            "value-required",
            "Link",
            "l0",
            "bus0",
        )

    def test_a_problem_says_what_is_wrong_and_then_what_to_do_next(self) -> None:
        # Arrange
        refused = Inconsistency("Link", "l0", "bus0", "the value 5 is not valid")

        # Act
        [problem] = build_required_value_problems([refused])

        # Assert
        assert problem.message == (
            "The value 5 is not valid. Correct the value in the file, then import it again."
        )

    def test_a_reason_reaches_the_message_as_the_reader_wrote_it(self) -> None:
        # Arrange
        # The reader cleans a pydantic message where it enters, so this join must not
        # read the words again and alter text the file itself holds.
        refused = Inconsistency("Link", "l0", "bus0", "'Value error, dawn' is not a bus")

        # Act
        [problem] = build_required_value_problems([refused])

        # Assert
        assert problem.message.startswith("'Value error, dawn' is not a bus.")

    def test_two_refused_required_values_become_two_problems(self) -> None:
        # Arrange
        refused = (
            Inconsistency("Link", "l0", "bus0", "5 is not valid"),
            Inconsistency("Link", "l0", "bus1", "6 is not valid"),
        )

        # Act
        problems = build_required_value_problems(refused)

        # Assert
        assert [problem.attribute for problem in problems] == ["bus0", "bus1"]


class TestTheProblemOfAMisalignedSeries:
    def test_a_misaligned_series_names_its_type_and_its_attribute(self) -> None:
        # Act
        problem = build_misaligned_series_problem("Generator", "p_max_pu")

        # Assert
        assert (problem.type, problem.component_type, problem.name, problem.attribute) == (
            "series-misaligned",
            "Generator",
            None,
            "p_max_pu",
        )

    def test_the_problem_says_what_is_wrong_and_then_what_to_do_next(self) -> None:
        # Act
        problem = build_misaligned_series_problem("Generator", "p_max_pu")

        # Assert
        assert problem.message == (
            "The series is written over rows that are not the network's own timesteps. "
            "Write the series over the file's own timesteps, or leave it out, then import "
            "the file again."
        )


class TestTheProblemOfASeriesNamingNoComponent:
    def test_a_series_naming_no_component_names_its_type_name_and_attribute(self) -> None:
        # Act
        problem = build_missing_component_problem(
            ComponentKey(name="ghost", component_type="Generator"), "p_max_pu"
        )

        # Assert
        assert (problem.type, problem.component_type, problem.name, problem.attribute) == (
            "component-missing",
            "Generator",
            "ghost",
            "p_max_pu",
        )

    def test_the_problem_says_what_is_wrong_and_then_what_to_do_next(self) -> None:
        # Act
        problem = build_missing_component_problem(
            ComponentKey(name="ghost", component_type="Generator"), "p_max_pu"
        )

        # Assert
        assert problem.message == (
            "The file holds this series, but it holds no such component. Add the component "
            "to the file, or take the series out, then import it again."
        )


class TestTheProblemOfAStructuredTimeAxis:
    def test_a_structured_time_axis_names_no_place_in_the_file(self) -> None:
        # Act
        problem = build_structured_timesteps_problem("the time axis holds ('2030', 'a')")

        # Assert
        assert (problem.type, problem.component_type, problem.name, problem.attribute) == (
            "structured-timesteps",
            None,
            None,
            None,
        )

    def test_the_problem_says_what_is_wrong_and_then_what_to_do_next(self) -> None:
        # Act
        problem = build_structured_timesteps_problem("the time axis holds ('2030', 'a')")

        # Assert
        assert problem.message == (
            "The time axis holds ('2030', 'a'). Write the file's time axis as one flat list "
            "of timesteps, then import it again."
        )


def _build_problems(count: int) -> tuple[LocatedMessage, ...]:
    return tuple(
        LocatedMessage(
            type=_REFUSED_ATTRIBUTE,
            component_type="Bus",
            name=f"b{position}",
            attribute="v_nom",
            message="refused",
        )
        for position in range(count)
    )


class TestTheProblemsOneTranslateStepKeeps:
    def test_it_keeps_the_problems_each_pass_answered_in_order(self) -> None:
        # Arrange
        kept = KeptProblems(IMPORT_WORDS_BEYOND_THE_CAP)

        # Act
        kept.add(_build_problems(2))
        kept.add(_build_problems(1))

        # Assert
        assert [problem.name for problem in kept.list_problems()] == ["b0", "b1", "b0"]

    def test_it_keeps_no_problem_until_a_pass_answers_one(self) -> None:
        assert KeptProblems(IMPORT_WORDS_BEYOND_THE_CAP).list_problems() == []

    def test_it_keeps_the_cap_and_says_how_many_more_there_are(self) -> None:
        # Arrange
        kept = KeptProblems(IMPORT_WORDS_BEYOND_THE_CAP)

        # Act
        kept.add(_build_problems(MAX_KEPT_PROBLEMS + 3))

        # Assert
        problems = kept.list_problems()
        assert len(problems) == MAX_KEPT_PROBLEMS + 1
        assert problems[-1].type == "more-problems"
        assert problems[-1].message.startswith("The file holds 3 more problems than this list")

    def test_the_last_item_names_no_place_in_the_file(self) -> None:
        # Arrange
        kept = KeptProblems(IMPORT_WORDS_BEYOND_THE_CAP)

        # Act
        kept.add(_build_problems(MAX_KEPT_PROBLEMS + 1))

        # Assert
        last = kept.list_problems()[-1]
        assert (last.component_type, last.name, last.attribute) == (None, None, None)
        assert last.message.startswith("The file holds 1 more problem than this list")

    def test_a_file_exactly_at_the_cap_gains_no_last_item(self) -> None:
        # Arrange
        kept = KeptProblems(IMPORT_WORDS_BEYOND_THE_CAP)

        # Act
        kept.add(_build_problems(MAX_KEPT_PROBLEMS))

        # Assert
        assert len(kept.list_problems()) == MAX_KEPT_PROBLEMS
        assert {problem.type for problem in kept.list_problems()} == {_REFUSED_ATTRIBUTE}

    def test_a_problem_kept_first_leads_the_list(self) -> None:
        # Arrange
        kept = KeptProblems(IMPORT_WORDS_BEYOND_THE_CAP)
        kept.add(_build_problems(2))

        # Act
        kept.add_first(LocatedMessage(type="structured-timesteps", message="the axis"))

        # Assert
        assert [problem.type for problem in kept.list_problems()][0] == "structured-timesteps"

    def test_a_full_list_gives_up_its_last_problem_to_keep_one_first(self) -> None:
        # Arrange
        kept = KeptProblems(IMPORT_WORDS_BEYOND_THE_CAP)
        kept.add(_build_problems(MAX_KEPT_PROBLEMS))

        # Act
        kept.add_first(LocatedMessage(type="structured-timesteps", message="the axis"))

        # Assert
        problems = kept.list_problems()
        assert len(problems) == MAX_KEPT_PROBLEMS + 1
        assert problems[0].type == "structured-timesteps"
        assert problems[-1].message.startswith("The file holds 1 more problem ")
        # The cap keeps the problems the reader found first, as the warnings cap does, so
        # the last one gives up its place and the earliest ones stay.
        kept_names = [problem.name for problem in problems[1:-1]]
        assert kept_names == [f"b{position}" for position in range(MAX_KEPT_PROBLEMS - 1)]

    def test_the_cap_is_one_hundred(self) -> None:
        assert MAX_KEPT_PROBLEMS == 100

    def test_a_pass_keeps_its_own_problems_under_the_same_cap(self) -> None:
        # Arrange
        pass_of_its_own = KeptProblems(IMPORT_WORDS_BEYOND_THE_CAP)

        # Act
        pass_of_its_own.add(_build_problems(MAX_KEPT_PROBLEMS + 2))

        # Assert
        assert len(pass_of_its_own.list_problems()) == MAX_KEPT_PROBLEMS + 1

    def test_taking_in_a_pass_keeps_its_problems_and_the_count_it_dropped(self) -> None:
        # Arrange
        first = KeptProblems(IMPORT_WORDS_BEYOND_THE_CAP)
        first.add(_build_problems(MAX_KEPT_PROBLEMS + 2))
        step = KeptProblems(IMPORT_WORDS_BEYOND_THE_CAP)

        # Act
        step.add_kept(first)

        # Assert
        problems = step.list_problems()
        assert len(problems) == MAX_KEPT_PROBLEMS + 1
        assert problems[-1].message.startswith("The file holds 2 more problems")

    def test_taking_in_two_passes_adds_up_what_each_dropped(self) -> None:
        # Arrange
        step = KeptProblems(IMPORT_WORDS_BEYOND_THE_CAP)
        for _ in range(2):
            one_pass = KeptProblems(IMPORT_WORDS_BEYOND_THE_CAP)
            one_pass.add(_build_problems(MAX_KEPT_PROBLEMS + 1))
            step.add_kept(one_pass)

        # Assert
        assert step.list_problems()[-1].message.startswith("The file holds 102 more problems")


class TestParsingTheDerivedValuesAFileHolds:
    """Both framework readers share this, so what it leaves out and what it says about it
    is one policy rather than one for each file format."""

    def test_it_keeps_a_whole_derived_value(self) -> None:
        said: list[str] = []

        kept = build_kept_derived_values(
            [{"name": "peak", "expression": "sum(Bus.v_nom)"}], said.append
        )

        assert [held.name for held in kept] == ["peak"]
        assert said == []

    def test_it_leaves_out_one_the_model_refuses_and_says_why(self) -> None:
        said: list[str] = []

        kept = build_kept_derived_values([{"name": "peak"}], said.append)

        assert kept == ()
        assert said == ["Derived value 1 was left out: `expression` Field required."]

    def test_it_keeps_the_first_of_two_names_that_differ_only_in_case(self) -> None:
        said: list[str] = []
        listed = [
            {"name": "peak", "expression": "sum(Bus.v_nom)"},
            {"name": "PEAK", "expression": "sum(Bus.v_mag_pu_set)"},
        ]

        kept = build_kept_derived_values(listed, said.append)

        assert [held.expression for held in kept] == ["sum(Bus.v_nom)"]
        assert said == ["Derived value 2 repeats the name `PEAK`, so it is left out."]

    def test_it_says_why_in_the_reader_s_own_words(self) -> None:
        """pydantic puts its own prefix in front of a validator's message, and this module
        takes it off wherever a pydantic message enters a reader's text."""
        said: list[str] = []

        build_kept_derived_values([{"name": "a\x00b", "expression": "sum(Bus.v_nom)"}], said.append)

        assert said == [
            "Derived value 1 was left out: `name` 'a\\x00b' holds the NUL character, "
            "which no text may hold."
        ]

    def test_it_keeps_the_ones_either_side_of_a_refused_one(self) -> None:
        listed = [
            {"name": "first", "expression": "sum(Bus.v_nom)"},
            {"name": "second"},
            {"name": "third", "expression": "sum(Bus.v_mag_pu_set)"},
        ]

        kept = build_kept_derived_values(listed, lambda message: None)

        assert [held.name for held in kept] == ["first", "third"]


def test_a_dimension_problem_becomes_a_sentence_with_a_remedy_and_no_place() -> None:
    (problem,) = build_dimension_problems(
        [DimensionProblem("scenario.data.weight", "the weights must sum to 1")]
    )

    assert problem.type == "dimensions-invalid"
    assert problem.location == ""
    assert problem.message == (
        "The weights must sum to 1. Correct the labels in the file, then import it again."
    )


def test_a_dimension_problem_takes_the_remedy_a_framework_words() -> None:
    (problem,) = build_dimension_problems(
        [DimensionProblem("scenario.labels", "two labels share a key")], "Rename one."
    )

    assert problem.message == "Two labels share a key. Rename one."
