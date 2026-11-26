"""What the Calliope writer answers for a network it cannot write: one located problem
for each place it refused, and a detail that loses none of them."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

import pytest
from tz_ps_calliope import CalliopeFramework
from tz_ps_files_calliope.loader import load_calliope_model
from tz_ps_files_calliope.writer import write_calliope_netcdf
from tz_ps_models import CustomConstraint, FailureReason, LocatedMessage, NetworkModel
from tz_ps_ports import SolveError
from tz_ps_testing.paths import BACKEND

FIXTURES = BACKEND / "tests" / "fixtures" / "calliope"

_GHOST_TECH = 'sum(TechNode[techs="ghost"].flow_cap) <= 5'


def _load_national_scale() -> NetworkModel:
    return CalliopeFramework().import_network(load_calliope_model(FIXTURES / "national_scale.nc"))


def _build_network_with_an_unresolved_constraint() -> NetworkModel:
    model = _load_national_scale()
    model.constraints = (CustomConstraint(name="ghost", expression=_GHOST_TECH),)
    return model


def _build_network_with_undated_timesteps() -> NetworkModel:
    model = _load_national_scale()
    model.timesteps = tuple(f"h{at}" for at in range(len(model.timesteps)))
    return model


_NETWORK_BY_SLUG: dict[str, Callable[[], NetworkModel]] = {
    "constraint-unresolved": _build_network_with_an_unresolved_constraint,
    "timesteps-undated": _build_network_with_undated_timesteps,
}


def _catch(model: NetworkModel, tmp_path: Path) -> SolveError:
    with pytest.raises(SolveError) as refused:
        write_calliope_netcdf(model, tmp_path / "model.nc")
    return refused.value


def _catch_problems(model: NetworkModel, tmp_path: Path) -> tuple[LocatedMessage, ...]:
    return _catch(model, tmp_path).problems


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


def test_an_undated_timestep_is_refused_at_no_place_and_quotes_the_label(tmp_path: Path) -> None:
    # Act
    (problem,) = _catch_problems(_build_network_with_undated_timesteps(), tmp_path)

    # Assert
    assert (problem.type, problem.component_type, problem.name, problem.attribute) == (
        "timesteps-undated",
        None,
        None,
        None,
    )
    assert "`h0`" in problem.message
    assert problem.message.endswith("Give each timestep a date, then export the network again.")


def test_a_refusal_the_writer_located_keeps_its_reason(tmp_path: Path) -> None:
    # Act
    refused = _catch(_build_network_with_an_unresolved_constraint(), tmp_path)

    # Assert
    assert refused.reason is FailureReason.INVALID


def test_the_detail_of_a_located_refusal_still_names_the_constraint(tmp_path: Path) -> None:
    # Act
    refused = _catch(_build_network_with_an_unresolved_constraint(), tmp_path)

    # Assert
    assert refused.detail == (
        "Custom constraint `ghost` holds no decision variable: every quantity in it "
        "matches nothing, so it cannot constrain the solve."
    )


def test_a_network_calliope_itself_refuses_locates_nothing(tmp_path: Path) -> None:
    # Arrange: national scale holds no parameter but its series, and Calliope refuses a
    # model with no series at all, at no place this writer can name.
    model = _load_national_scale()
    without_series = NetworkModel.model_validate({**model.model_dump(), "parameters": []})

    # Act
    refused = _catch(without_series, tmp_path)

    # Assert
    assert refused.problems == ()


class TestWhatEveryMessageOfThisWriterHolds:
    """The three fields carry the place, and the message says what is wrong with it."""

    @pytest.mark.parametrize("slug", sorted(_NETWORK_BY_SLUG))
    def test_each_network_raises_the_slug_it_stands_for(self, slug: str, tmp_path: Path) -> None:
        # Act
        problems = _catch_problems(_NETWORK_BY_SLUG[slug](), tmp_path)

        # Assert
        assert slug in {problem.type for problem in problems}

    def test_these_networks_raise_every_slug_this_writer_has(self, tmp_path: Path) -> None:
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
    def test_every_message_says_what_to_do_next(self, slug: str, tmp_path: Path) -> None:
        # Act
        problems = _catch_problems(_NETWORK_BY_SLUG[slug](), tmp_path)

        # Assert
        for problem in problems:
            assert problem.message.endswith("again."), problem
