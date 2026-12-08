"""One staging write answers every output series of one value, whatever their attributes.

A read of one component's outputs stages one parquet, whatever the attributes it answers.
"""

from __future__ import annotations

import json
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_models import (
    ComponentModel,
    HeldSeries,
    NetworkKey,
    NetworkModel,
    ProjectModel,
    SeriesIdentity,
    SeriesIndex,
)

from tests.support.solved_versions import write_solved_version
from tz_ps_conductor import Project
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.dependencies import get_warehouse
from tz_ps_conductor.project import _build_single_value_keys

_PROJECT = "acme"

_NETWORK = "baseline"

_BUS = "zone_1"

_GENERATORS = ("gen_0", "gen_1")

_TIMESTEPS = ("t0", "t1", "t2")

_SCALARS = ("mu_lower", "mu_upper", "p_nom_opt")
"""Three output attributes, so one staging write and one for each attribute differ by two."""

_VALUE = 1.5

_KEY = NetworkKey(project=_PROJECT, name=_NETWORK)


def _build_network() -> NetworkModel:
    network = NetworkModel(
        project_name=_PROJECT,
        name=_NETWORK,
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        timesteps=_TIMESTEPS,
    )
    network.add_or_replace(ComponentModel(component_type="Bus", name=_BUS))
    for name in _GENERATORS:
        # Splatted: ComponentModel carries its attributes as extras.
        generator: dict[str, Any] = {"component_type": "Generator", "name": name, "bus": _BUS}
        network.add_or_replace(ComponentModel(**generator))
    return network


@pytest.fixture
def solved() -> SeriesIndex:
    """A version whose generators each hold a long ``p`` and one value of each scalar."""
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name=_PROJECT))
    warehouse.networks.add(_build_network(), "create network")
    write_solved_version(_KEY, _GENERATORS, _TIMESTEPS, _VALUE, scalar_attributes=_SCALARS)
    return Project.get(_PROJECT).get_output_series_index(_NETWORK)


@pytest.fixture
def staging_writes(monkeypatch: pytest.MonkeyPatch, solved: SeriesIndex) -> list[None]:
    """One entry for each warehouse read that stages a parquet of output series."""
    networks = get_warehouse().networks
    write = networks.write_output_series
    counted: list[None] = []

    def count(*arguments: Any, **options: Any) -> Any:
        counted.append(None)
        return write(*arguments, **options)

    monkeypatch.setattr(networks, "write_output_series", count)
    return counted


def _read(index: SeriesIndex) -> dict[str, dict[str, dict[str, float]]]:
    return Project.get(_PROJECT).read_single_value_outputs(index)


def test_every_attribute_is_answered_from_one_staging_write(
    solved: SeriesIndex, staging_writes: list[None]
) -> None:
    # Act
    found = _read(solved)

    # Assert
    assert found == {
        "generators": {attribute: dict.fromkeys(_GENERATORS, _VALUE) for attribute in _SCALARS}
    }
    assert len(staging_writes) == 1


def test_a_longer_series_is_not_answered_as_a_single_value(solved: SeriesIndex) -> None:
    # Act
    found = _read(solved)

    # Assert: ``p`` runs the whole axis, so the window's first value of it is no single value.
    assert "p" not in found["generators"]


def test_an_attribute_one_component_holds_longer_is_answered_for_the_other_alone() -> None:
    """One staging write names every attribute beside every component name, so it stages a
    series that no component of that name holds as a single value."""
    # Arrange
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name=_PROJECT))
    warehouse.networks.add(_build_network(), "create network")
    write_solved_version(
        _KEY,
        _GENERATORS,
        _TIMESTEPS,
        _VALUE,
        scalar_attributes=("mu_lower", "p_nom_opt"),
        whole_axis_scalars={"gen_1": ("mu_lower",)},
    )

    # Act
    found = _read(Project.get(_PROJECT).get_output_series_index(_NETWORK))

    # Assert
    assert found["generators"]["mu_lower"] == {"gen_0": _VALUE}
    assert found["generators"]["p_nom_opt"] == dict.fromkeys(_GENERATORS, _VALUE)


def test_a_version_with_no_single_value_output_stages_nothing(
    solved: SeriesIndex, staging_writes: list[None]
) -> None:
    # Arrange
    long_only = SeriesIndex(solved.record, tuple(held for held in solved.series if held.length > 1))

    # Act
    found = _read(long_only)

    # Assert
    assert found == {}
    assert staging_writes == []


def test_a_read_narrowed_to_one_component_answers_that_component_alone(
    solved: SeriesIndex,
) -> None:
    # Arrange
    narrowed = Project.get(_PROJECT).get_output_series_index(_NETWORK, component_names=("gen_0",))

    # Act
    found = _read(narrowed)

    # Assert
    assert found == {"generators": {attribute: {"gen_0": _VALUE} for attribute in _SCALARS}}


def _build_spellings(index: SeriesIndex) -> ComponentTypeSpellings:
    return ComponentTypeSpellings.build_for_framework(index.record.framework_name)


def _build_index_of_two_spellings(solved: SeriesIndex, other_length: int) -> SeriesIndex:
    """One attribute of one component, stored under two spellings of its type, as a
    document written in another case leaves it."""
    return SeriesIndex(
        solved.record,
        (
            HeldSeries(SeriesIdentity("Generator", "gen_0", "mu_lower"), 1),
            HeldSeries(SeriesIdentity("generator", "gen_0", "mu_lower"), other_length),
        ),
    )


def test_a_series_of_a_blank_component_type_is_left_out(solved: SeriesIndex) -> None:
    """The lookup refuses a blank type rather than answering None, so the read would raise
    where a series read leaves such a series out."""
    # Arrange
    index = SeriesIndex(solved.record, (HeldSeries(SeriesIdentity("", "gen_0", "mu_lower"), 1),))

    # Act
    found = _build_single_value_keys(index, _build_spellings(index))

    # Assert
    assert found == set()


def test_a_key_two_spellings_hold_at_different_lengths_is_left_out(solved: SeriesIndex) -> None:
    """A read answers the declared spelling alone, and the key cannot say which spelling it
    came from, so the window would take the longer series' first value as its only one."""
    # Arrange
    index = _build_index_of_two_spellings(solved, len(_TIMESTEPS))

    # Act
    found = _build_single_value_keys(index, _build_spellings(index))

    # Assert
    assert found == set()


def test_a_key_two_spellings_both_hold_as_one_value_is_kept(solved: SeriesIndex) -> None:
    # Arrange
    index = _build_index_of_two_spellings(solved, 1)

    # Act
    found = _build_single_value_keys(index, _build_spellings(index))

    # Assert
    assert found == {("generators", "mu_lower", "gen_0")}


def test_a_single_value_output_is_answered_where_the_network_has_no_timesteps() -> None:
    """A scalar output holds one value whatever the time axis holds, so a network that was
    solved before its timesteps were set still answers one."""
    # Arrange
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name=_PROJECT))
    network = _build_network()
    network.timesteps = ()
    warehouse.networks.add(network, "create network")
    write_solved_version(_KEY, _GENERATORS, (), _VALUE, scalar_attributes=_SCALARS)

    # Act
    found = _read(Project.get(_PROJECT).get_output_series_index(_NETWORK))

    # Assert
    assert found == {
        "generators": {attribute: dict.fromkeys(_GENERATORS, _VALUE) for attribute in _SCALARS}
    }


def _read_output_body(limit: int | None) -> dict[str, Any]:
    read = Project.get(_PROJECT).read_output_series(
        _NETWORK, url_tokens=("generators",), attributes=("p_nom_opt",), limit=limit
    )
    body: dict[str, Any] = json.loads(b"".join(read.iterate_json()))
    return body


def test_a_public_read_clips_its_values_to_an_empty_time_axis() -> None:
    """A read that names no bounds clips to the axis, as a read that names a limit does, so
    the two answer one body."""
    # Arrange
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name=_PROJECT))
    network = _build_network()
    network.timesteps = ()
    warehouse.networks.add(network, "create network")
    write_solved_version(_KEY, _GENERATORS, (), _VALUE, scalar_attributes=_SCALARS)

    # Act
    whole = _read_output_body(None)
    limited = _read_output_body(1)

    # Assert
    assert whole == limited
    assert whole["timesteps"] == []
    assert whole["series"]["generators"]["p_nom_opt"] == dict.fromkeys(_GENERATORS, [])
