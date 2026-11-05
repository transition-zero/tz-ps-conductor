from __future__ import annotations

from pathlib import Path

import pandas as pd
import pytest
from tz_ps_models import FailureReason
from tz_ps_ports import SolveError
from tz_ps_sienna.ids import find_id
from tz_ps_solver_sienna.results import build_solved_frames

from tests.support.sienna_fixtures import build_every_type_system
from tz_ps_composer import Network

_TIMESTEPS = ("t0", "t1", "t2", "t3")
_CIRCUIT = "TransformerCircuit"


@pytest.fixture
def every_type(tmp_path: Path) -> Network:
    path = build_every_type_system().write(tmp_path, "system")
    return Network.load_network_file("Sienna", path, name="every-type")


def _rows(component_type: str, component_name: str, attribute: str) -> pd.DataFrame:
    return pd.DataFrame(
        {
            "component_type": [component_type] * len(_TIMESTEPS),
            "component_name": [component_name] * len(_TIMESTEPS),
            "attribute": [attribute] * len(_TIMESTEPS),
            "timestep_index": list(range(len(_TIMESTEPS))),
            "value": [1.0, 2.0, 3.0, 4.0],
        }
    )


def _placed_names(network: Network, rows: pd.DataFrame) -> list[str]:
    (frame,) = build_solved_frames(rows, network.model, _TIMESTEPS)
    return [str(column) for column in frame.frame.columns]


def test_a_component_row_is_placed_by_its_name(every_type: Network) -> None:
    # Act
    (frame,) = build_solved_frames(_rows("Line", "plant-hub", "flow"), every_type.model, _TIMESTEPS)

    # Assert
    assert (frame.component_type, frame.attribute) == ("Line", "flow")
    assert list(frame.frame.index) == list(_TIMESTEPS)
    assert frame.frame["plant-hub"].tolist() == [1.0, 2.0, 3.0, 4.0]


def test_a_circuit_row_is_placed_by_its_sienna_id_after_a_rename(every_type: Network) -> None:
    # Arrange
    (circuit,) = every_type.list_components(_CIRCUIT)
    every_type.update_component_name(_CIRCUIT, circuit.name, "hub to town")
    rows = _rows(_CIRCUIT, str(find_id(circuit)), "flow")

    # Act
    names = _placed_names(every_type, rows)

    # Assert
    assert names == ["hub to town"]


def test_a_circuit_created_in_composer_is_placed_by_the_id_it_was_given(
    every_type: Network,
) -> None:
    # Arrange
    (imported,) = every_type.list_components(_CIRCUIT)
    held = {key: value for key, value in imported.metadata.items() if key != "id"}
    every_type.add_component(_CIRCUIT, "second circuit", **held)
    created = every_type.find_component(_CIRCUIT, "second circuit")
    assert created is not None
    rows = _rows(_CIRCUIT, str(find_id(created)), "flow")

    # Act
    names = _placed_names(every_type, rows)

    # Assert
    assert names == ["second circuit"]


@pytest.mark.parametrize(
    ("component_type", "component_name"),
    [("Line", "no-such-line"), (_CIRCUIT, "999"), (_CIRCUIT, "transformer-circuit-9")],
)
def test_a_row_no_component_holds_fails_the_solve_naming_it(
    every_type: Network, component_type: str, component_name: str
) -> None:
    # Act
    with pytest.raises(SolveError) as raised:
        build_solved_frames(
            _rows(component_type, component_name, "flow"), every_type.model, _TIMESTEPS
        )

    # Assert
    assert raised.value.reason is FailureReason.SOLVER_ERROR
    assert f"{component_type} {component_name!r}" in (raised.value.detail or "")


def _with_last_index(rows: pd.DataFrame, index: int) -> pd.DataFrame:
    changed = rows.copy()
    changed.loc[changed.index[-1], "timestep_index"] = index
    return changed


@pytest.mark.parametrize(
    ("last_index", "named"),
    [(2, "timestep 2 twice"), (len(_TIMESTEPS), f"timestep {len(_TIMESTEPS)}")],
    ids=["repeated", "past-the-last"],
)
def test_a_misplaced_row_fails_the_solve_naming_its_component(
    every_type: Network, last_index: int, named: str
) -> None:
    # Arrange
    rows = _with_last_index(_rows("Line", "plant-hub", "flow"), last_index)

    # Act
    with pytest.raises(SolveError) as raised:
        build_solved_frames(rows, every_type.model, _TIMESTEPS)

    # Assert
    assert raised.value.reason is FailureReason.SOLVER_ERROR
    detail = raised.value.detail or ""
    assert "flow for Line 'plant-hub'" in detail
    assert named in detail
