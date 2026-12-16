from __future__ import annotations

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import NetworkAlreadyExistsError
from tz_ps_models import (
    AuthoringStep,
    DimensionLabel,
    InvalidDimensionsError,
    InvalidNetworkValuesError,
    NetworkDimension,
)
from tz_ps_pypsa import models

from tz_ps_conductor.dependencies import (
    clear_dependencies,
    get_dimension_limits,
    get_series_staging_space,
    get_warehouse,
)
from tz_ps_conductor.dimension_limits import DimensionLimits
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_STEP = AuthoringStep(workflow_run_id="run", step_key="save")


def _build_scenarios(*keys: str) -> list[NetworkDimension]:
    return [
        NetworkDimension(
            name="scenario",
            labels=tuple(DimensionLabel(key=key, name=key.title()) for key in keys),
            data={"weight": (1.0 / len(keys),) * len(keys)},
        )
    ]


def _build_network(*keys: str) -> Network:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.set_timesteps(["t0", "t1"])
    network.add_component(models.Bus(name="a"))
    network.add_component(models.Generator(name="gas", bus="a", marginal_cost=50.0))
    if keys:
        network.dimensions = _build_scenarios(*keys)
    return network


def _build_project(max_labels: int = 100) -> Project:
    factory = Project.build_factory(
        get_warehouse(), get_series_staging_space(), dimension_limits=DimensionLimits(max_labels)
    )
    if not factory.has_project("acme"):
        return factory.create("acme")
    return factory.get("acme")


def test_save_network_refuses_a_member_whose_label_the_network_no_longer_holds() -> None:
    # Arrange
    project = _build_project()
    network = _build_network("low", "high")
    network.get_component_handle("Generator", "gas").set_member(
        "marginal_cost", 100.0, scenario="high"
    )
    network.dimensions = _build_scenarios("low")

    # Act / Assert
    with pytest.raises(InvalidNetworkValuesError, match=r"marginal_cost\[scenario=high\]"):
        project.save_network(network, title="save")
    assert project.list_networks() == []


def _build_network_with_unchecked_scenarios(weights: tuple[float, ...], *keys: str) -> Network:
    network = _build_network()
    # Assigned to the model, so the setter that checks the dimensions never runs.
    network.model.dimensions = (
        NetworkDimension(
            name="scenario",
            labels=tuple(DimensionLabel(key=key, name=key.title()) for key in keys),
            data={"weight": weights},
        ),
    )
    return network


_UNCHECKED_SCENARIOS = pytest.mark.parametrize(
    ("weights", "keys", "refusal"),
    [
        pytest.param((0.4, 0.5), ("low", "high"), "they sum to 0.9", id="weights"),
        pytest.param((0.4, 0.6), ("low", "High Case"), "the key 'High Case'", id="label-key"),
    ],
)


@_UNCHECKED_SCENARIOS
def test_save_network_refuses_dimensions_that_break_a_rule(
    weights: tuple[float, ...], keys: tuple[str, ...], refusal: str
) -> None:
    project = _build_project()
    network = _build_network_with_unchecked_scenarios(weights, *keys)

    with pytest.raises(InvalidDimensionsError, match=refusal):
        project.save_network(network, title="save")
    assert project.list_networks() == []


@_UNCHECKED_SCENARIOS
def test_save_network_version_refuses_dimensions_that_break_a_rule(
    weights: tuple[float, ...], keys: tuple[str, ...], refusal: str
) -> None:
    project = _build_project()
    network = _build_network_with_unchecked_scenarios(weights, *keys)

    with pytest.raises(InvalidDimensionsError, match=refusal):
        project.save_network_version(network, title="save")
    assert project.list_networks() == []


def test_save_network_checks_no_reference_of_a_network_it_saves() -> None:
    project = _build_project()
    network = _build_network("low", "high")
    network.add_component(models.Generator(name="wind", bus="nowhere"))

    project.save_network(network, title="save")

    assert [record.key.name for record in project.list_network_records()] == ["n"]


def test_save_network_as_refuses_more_labels_than_the_limit() -> None:
    project = _build_project(max_labels=1)

    with pytest.raises(InvalidDimensionsError, match="1 at most"):
        project.save_network_as(
            _build_network("low", "high"), "raised", title="save", authored_by=_STEP
        )

    assert project.list_networks() == []


def test_a_step_save_refuses_a_change_to_more_labels_than_the_limit() -> None:
    # Arrange
    first = _build_project().save_network(_build_network("low"), title="first")
    project = _build_project(max_labels=1)

    # Act / Assert
    with pytest.raises(InvalidDimensionsError, match="1 at most"):
        project.save_step_version(
            _build_network("low", "high"),
            "n",
            parent_version_id=first.version_id,
            title="step",
            authored_by=_STEP,
        )
    assert len(project.list_versions("n")) == 1


def test_a_step_save_above_a_lowered_limit_keeps_the_labels_its_parent_holds() -> None:
    # Arrange
    first = _build_project().save_network(_build_network("low", "high"), title="first")
    project = _build_project(max_labels=1)
    edited = project.get_network("n")
    edited.get_component_handle("Generator", "gas").set(marginal_cost=60.0)

    # Act
    project.save_step_version(
        edited, "n", parent_version_id=first.version_id, title="step", authored_by=_STEP
    )

    # Assert
    assert len(project.list_versions("n")) == 2


def test_a_replay_of_a_save_as_above_a_lowered_limit_answers_the_version_it_saved() -> None:
    # Arrange
    saved = _build_project().save_network_as(
        _build_network("low", "high"), "raised", title="save", authored_by=_STEP
    )
    project = _build_project(max_labels=1)

    # Act
    replayed = project.save_network_as(
        _build_network("low", "high"), "raised", title="save", authored_by=_STEP
    )

    # Assert
    assert replayed.version_id == saved.version_id
    assert len(project.list_versions("raised")) == 1


def test_a_save_as_above_the_limit_onto_a_name_another_step_holds_names_the_holder() -> None:
    # Arrange
    _build_project().save_network_as(
        _build_network("low", "high"), "raised", title="save", authored_by=_STEP
    )
    project = _build_project(max_labels=1)
    other = AuthoringStep(workflow_run_id="other", step_key="save")

    # Act / Assert
    with pytest.raises(NetworkAlreadyExistsError):
        project.save_network_as(
            _build_network("low", "high"), "raised", title="save", authored_by=other
        )
    assert len(project.list_versions("raised")) == 1


def test_a_replay_of_a_step_save_above_a_lowered_limit_answers_the_version_it_saved() -> None:
    # Arrange
    roomy = _build_project()
    first = roomy.save_network(_build_network("low"), title="first")
    saved = roomy.save_step_version(
        _build_network("low", "high"),
        "n",
        parent_version_id=first.version_id,
        title="step",
        authored_by=_STEP,
    )
    project = _build_project(max_labels=1)

    # Act
    replayed = project.save_step_version(
        _build_network("low", "high"),
        "n",
        parent_version_id=first.version_id,
        title="step",
        authored_by=_STEP,
    )

    # Assert
    assert replayed.version_id == saved.version_id
    assert len(project.list_versions("n")) == 2


def test_a_copy_of_a_network_above_a_lowered_limit_is_made() -> None:
    # Arrange
    _build_project().save_network(_build_network("low", "high"), title="first")
    project = _build_project(max_labels=1)

    # Act
    project.copy_network("n", to_project="acme", to_name="copied")

    # Assert
    assert len(project.get_network("copied").dimensions[0].labels) == 2


def test_the_dimension_limits_are_built_once_and_again_after_a_clear() -> None:
    first = get_dimension_limits()

    assert get_dimension_limits() is first
    clear_dependencies()
    assert get_dimension_limits() is not first
