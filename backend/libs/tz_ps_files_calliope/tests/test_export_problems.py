"""What the Calliope writer answers for a network it cannot write: one located problem
for each place it refused, and its own words where it locates none."""

from __future__ import annotations

import errno
from collections.abc import Callable
from pathlib import Path

import pytest
from tz_ps_calliope import CalliopeFramework
from tz_ps_files_calliope.loader import load_calliope_model
from tz_ps_files_calliope.writer import write_calliope_netcdf
from tz_ps_models import CustomConstraint, LocatedMessage, NetworkModel
from tz_ps_models.network_import import MAX_KEPT_PROBLEMS
from tz_ps_ports import UnwritableNetworkError
from tz_ps_testing.paths import BACKEND

FIXTURES = BACKEND / "tests" / "fixtures" / "calliope"

_GHOST_TECH = 'sum(TechNode[techs="ghost"].flow_cap) <= 5'
_DIVIDES_BY_ZERO = "sum(TechNode.flow_cap) / 0 <= 5"

# How many constraints past the cap a refused export then counts.
_BEYOND_THE_CAP = 3


def _load_national_scale() -> NetworkModel:
    return CalliopeFramework().import_network(load_calliope_model(FIXTURES / "national_scale.nc"))


def _build_network_with_constraints(*expression_by_name: tuple[str, str]) -> NetworkModel:
    model = _load_national_scale()
    model.constraints = tuple(
        CustomConstraint(name=name, expression=expression)
        for name, expression in expression_by_name
    )
    return model


def _build_network_with_an_unresolved_constraint() -> NetworkModel:
    return _build_network_with_constraints(("ghost", _GHOST_TECH))


def _build_network_with_undated_timesteps() -> NetworkModel:
    model = _load_national_scale()
    model.timesteps = tuple(f"h{at}" for at in range(len(model.timesteps)))
    return model


def _build_network_past_the_cap() -> NetworkModel:
    return _build_network_with_constraints(
        *((f"ghost {at}", _GHOST_TECH) for at in range(MAX_KEPT_PROBLEMS + _BEYOND_THE_CAP))
    )


_NETWORK_BY_SLUG: dict[str, Callable[[], NetworkModel]] = {
    "constraint-unresolved": _build_network_with_an_unresolved_constraint,
    "timesteps-undated": _build_network_with_undated_timesteps,
    "more-problems": _build_network_past_the_cap,
}

# Each remedy this writer's messages end with, the accumulator's own among them. A
# message that ends another way names a job this user is not running.
_REMEDIES = (
    "Correct the constraint, or take it off the network, then export it again.",
    "Give each timestep a date, then export the network again.",
    "Correct the problems listed here, then export the network again to see the rest.",
)


def _catch(model: NetworkModel, tmp_path: Path) -> UnwritableNetworkError:
    with pytest.raises(UnwritableNetworkError) as refused:
        write_calliope_netcdf(model, tmp_path / "model.nc")
    return refused.value


def _catch_problems(model: NetworkModel, tmp_path: Path) -> tuple[LocatedMessage, ...]:
    return _catch(model, tmp_path).problems


def _list_places(problems: tuple[LocatedMessage, ...]) -> list[tuple[str | None, ...]]:
    return [
        (problem.type, problem.component_type, problem.name, problem.attribute)
        for problem in problems
    ]


def test_an_unresolved_constraint_is_refused_at_the_constraint(tmp_path: Path) -> None:
    # Act
    (problem,) = _catch_problems(_build_network_with_an_unresolved_constraint(), tmp_path)

    # Assert
    assert (problem.type, problem.component_type, problem.name, problem.attribute) == (
        "constraint-unresolved",
        "constraints",
        "ghost",
        "expression",
    )
    assert problem.message.endswith(
        "Correct the constraint, or take it off the network, then export it again."
    )


@pytest.mark.parametrize(
    "expression",
    [_DIVIDES_BY_ZERO, "sum(TechNode.flow_cap) <= 5 / 0"],
    ids=["a-quantity-over-zero", "a-number-over-zero"],
)
def test_a_constraint_whose_maths_cannot_be_built_is_refused_at_the_constraint(
    expression: str, tmp_path: Path
) -> None:
    # The builder of the maths reports four problems; only this one is reachable through
    # a constraint the check admits, and all four answer one error type.
    # Arrange
    model = _build_network_with_constraints(("over zero", expression))

    # Act
    (problem,) = _catch_problems(model, tmp_path)

    # Assert
    assert _list_places((problem,)) == [
        ("constraint-unresolved", "constraints", "over zero", "expression")
    ]
    assert problem.message.startswith("The constraint divides by zero.")


def test_each_refused_constraint_answers_a_problem_of_its_own(tmp_path: Path) -> None:
    # Arrange
    model = _build_network_with_constraints(("ghost", _GHOST_TECH), ("over zero", _DIVIDES_BY_ZERO))

    # Act
    problems = _catch_problems(model, tmp_path)

    # Assert
    assert _list_places(problems) == [
        ("constraint-unresolved", "constraints", "ghost", "expression"),
        ("constraint-unresolved", "constraints", "over zero", "expression"),
    ]


def test_a_network_past_the_cap_answers_the_cap_and_a_count_of_the_rest(tmp_path: Path) -> None:
    # Act
    problems = _catch_problems(_build_network_past_the_cap(), tmp_path)

    # Assert
    assert len(problems) == MAX_KEPT_PROBLEMS + 1
    assert {problem.type for problem in problems[:MAX_KEPT_PROBLEMS]} == {"constraint-unresolved"}
    assert problems[-1].type == "more-problems"
    assert problems[-1].message == (
        f"The network holds {_BEYOND_THE_CAP} more problems than this list shows. "
        "Correct the problems listed here, then export the network again to see the rest."
    )


def test_the_detail_of_a_located_refusal_lists_each_place_and_its_message(tmp_path: Path) -> None:
    # Act
    refused = _catch(_build_network_with_an_unresolved_constraint(), tmp_path)

    # Assert
    assert str(refused) == (
        "this format cannot write 1 part of this network: constraints.ghost.expression: "
        f"{refused.problems[0].message}"
    )


def test_a_network_calliope_itself_refuses_locates_nothing_and_gives_its_reason(
    tmp_path: Path,
) -> None:
    # Arrange: national scale holds no parameter but its series, and Calliope refuses a
    # model with no series at all, at no place this writer can name.
    model = _load_national_scale()
    without_series = NetworkModel.model_validate({**model.model_dump(), "parameters": []})

    # Act
    refused = _catch(without_series, tmp_path)

    # Assert
    assert refused.problems == ()
    assert str(refused) == (
        "calliope refused the model: Must define at least one timeseries data input in a "
        "Calliope model."
    )


def test_a_failure_to_get_memory_is_not_a_refusal_of_the_network(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    def refuse_the_memory(*_: object, **__: object) -> None:
        raise OSError(errno.ENOMEM, "cannot allocate memory")

    monkeypatch.setattr("tz_ps_files_calliope.writer.build_calliope_model", refuse_the_memory)

    # Act / Assert: the caller classifies it, so the writer must not take it for a refusal.
    with pytest.raises(OSError, match="cannot allocate memory"):
        write_calliope_netcdf(_load_national_scale(), tmp_path / "model.nc")


class TestWhatEveryMessageOfThisWriterHolds:
    """The three fields carry the place, and the message says what is wrong with it."""

    @pytest.mark.parametrize("slug", sorted(_NETWORK_BY_SLUG))
    def test_each_network_raises_the_slug_it_stands_for(self, slug: str, tmp_path: Path) -> None:
        # Act
        problems = _catch_problems(_NETWORK_BY_SLUG[slug](), tmp_path)

        # Assert
        assert slug in {problem.type for problem in problems}

    def test_these_networks_raise_every_slug_a_refused_export_holds(self, tmp_path: Path) -> None:
        # Act
        raised = {
            problem.type
            for build_network in _NETWORK_BY_SLUG.values()
            for problem in _catch_problems(build_network(), tmp_path)
        }

        # Assert
        assert raised == set(_NETWORK_BY_SLUG)

    @pytest.mark.parametrize("slug", sorted(_NETWORK_BY_SLUG))
    def test_no_message_holds_the_type_the_name_or_the_attribute_of_its_own_problem(
        self, slug: str, tmp_path: Path
    ) -> None:
        # Act
        problems = _catch_problems(_NETWORK_BY_SLUG[slug](), tmp_path)

        # Assert
        for problem in problems:
            for part in (problem.component_type, problem.name, problem.attribute):
                assert part is None or part not in problem.message, problem

    @pytest.mark.parametrize("slug", sorted(_NETWORK_BY_SLUG))
    def test_no_message_opens_with_a_lower_case_letter(self, slug: str, tmp_path: Path) -> None:
        # Act
        problems = _catch_problems(_NETWORK_BY_SLUG[slug](), tmp_path)

        # Assert
        for problem in problems:
            assert not problem.message[:1].islower(), problem

    @pytest.mark.parametrize("slug", sorted(_NETWORK_BY_SLUG))
    def test_every_message_says_what_to_do_next_about_an_export(
        self, slug: str, tmp_path: Path
    ) -> None:
        # Act
        problems = _catch_problems(_NETWORK_BY_SLUG[slug](), tmp_path)

        # Assert
        for problem in problems:
            assert problem.message.endswith(_REMEDIES), problem

    @pytest.mark.parametrize("slug", sorted(_NETWORK_BY_SLUG))
    def test_no_message_names_the_import(self, slug: str, tmp_path: Path) -> None:
        # Act
        problems = _catch_problems(_NETWORK_BY_SLUG[slug](), tmp_path)

        # Assert
        for problem in problems:
            assert "import" not in problem.message.lower(), problem
