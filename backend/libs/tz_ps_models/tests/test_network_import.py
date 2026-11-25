from __future__ import annotations

from pydantic import ValidationError
from pydantic_core import InitErrorDetails
from tz_ps_models import ImportFailureReason, ImportOutcome, LocatedMessage, NetworkFileWarning
from tz_ps_models.network_import import build_refused_component_problems

_REFUSED_ATTRIBUTE = "attribute-refused"


def _build_refusal(*errors: InitErrorDetails) -> ValidationError:
    return ValidationError.from_exception_data("ComponentModel", list(errors))


def _build_error(location: tuple[str, ...], message: str) -> InitErrorDetails:
    return InitErrorDetails(
        type="value_error", loc=location, input="x", ctx={"error": ValueError(message)}
    )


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
        refused = _build_refusal(_build_error(("name",), "holds whitespace at its end"))

        problems = build_refused_component_problems(refused, "Generator", "g0\xa0")

        assert [
            (problem.type, problem.component_type, problem.name, problem.attribute)
            for problem in problems
        ] == [(_REFUSED_ATTRIBUTE, "Generator", "g0\xa0", "name")]

    def test_one_refused_attribute_answers_one_problem_not_one_for_each_union_member(self) -> None:
        # A series-capable attribute is a union, so pydantic raises one error for each
        # member, and three of these four name a type the file never used.
        refused = _build_refusal(
            _build_error(("efficiency", "float"), "is not a valid number"),
            _build_error(("efficiency", "str"), "is not a valid string"),
            _build_error(("efficiency", "list[float]"), "is not a valid list"),
            _build_error(("efficiency", "dict"), "is not a valid object"),
        )

        problems = build_refused_component_problems(refused, "Link", "l1")

        assert [(problem.attribute, problem.message) for problem in problems] == [
            ("efficiency", "Value error, is not a valid number")
        ]

    def test_two_refused_attributes_become_two_problems(self) -> None:
        refused = _build_refusal(
            _build_error(("p_nom",), "is not a valid number"),
            _build_error(("bus",), "is not a valid string"),
        )

        problems = build_refused_component_problems(refused, "Generator", "g0")

        assert [problem.attribute for problem in problems] == ["p_nom", "bus"]

    def test_an_error_about_the_whole_component_names_no_attribute(self) -> None:
        refused = _build_refusal(_build_error((), "needs a bus"))

        problems = build_refused_component_problems(refused, "Generator", "g0")

        assert [(problem.name, problem.attribute) for problem in problems] == [("g0", None)]
