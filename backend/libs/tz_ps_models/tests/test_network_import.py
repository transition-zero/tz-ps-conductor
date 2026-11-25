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
from tz_ps_models.network_import import (
    build_message_text,
    build_refused_component_problems,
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
