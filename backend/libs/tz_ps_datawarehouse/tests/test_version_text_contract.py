"""Kept out of the network contract module, whose ``needs_components`` mark would skip the
PostgreSQL backend that ``add`` already reaches."""

from __future__ import annotations

import pytest
from tz_ps_datawarehouse import NetworkWarehouse, ProjectWarehouse
from tz_ps_models import NetworkKey, NetworkModel, NulCharacterError, ProjectModel

KEY = NetworkKey(project="acme", name="baseline")
NUL = "\x00"

_TEXT_HOLDING_THE_NUL_CHARACTER = pytest.mark.parametrize(
    ("title", "description"),
    [(f"create{NUL}network", ""), ("create network", f"2030{NUL}pathways")],
    ids=["title", "description"],
)


def _network() -> NetworkModel:
    return NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa")


@pytest.fixture()
def acme(projects: ProjectWarehouse) -> None:
    projects.create(ProjectModel(name=KEY.project))


@pytest.mark.usefixtures("acme")
@_TEXT_HOLDING_THE_NUL_CHARACTER
def test_an_add_whose_text_holds_the_nul_character_writes_nothing(
    networks: NetworkWarehouse, title: str, description: str
) -> None:
    # Act
    with pytest.raises(NulCharacterError):
        networks.add(_network(), title, description=description)

    # Assert
    assert networks.list() == []


@pytest.mark.usefixtures("acme", "needs_components")
@_TEXT_HOLDING_THE_NUL_CHARACTER
def test_an_update_whose_text_holds_the_nul_character_writes_nothing(
    networks: NetworkWarehouse, title: str, description: str
) -> None:
    # Arrange
    networks.add(_network(), "create network")
    before = networks.list_versions(KEY)

    # Act
    with pytest.raises(NulCharacterError):
        networks.update(KEY, _network(), title, description=description)

    # Assert
    assert networks.list_versions(KEY) == before
