from __future__ import annotations

import json
import tomllib
from pathlib import Path

import pytest
import yaml
from tz_ps_testing.paths import BACKEND, REPOSITORY

_LICENCE = "Apache-2.0"

_PYPROJECTS = [BACKEND / "pyproject.toml", *sorted(BACKEND.glob("libs/*/pyproject.toml"))]
_PACKAGE_JSONS = sorted(REPOSITORY.glob("*/package.json"))
_ELECTRON_BUILDER = REPOSITORY / "desktop" / "electron-builder.yml"


def _identify(paths: list[Path]) -> list[str]:
    return [path.relative_to(REPOSITORY).as_posix() for path in paths]


@pytest.mark.parametrize("path", _PYPROJECTS, ids=_identify(_PYPROJECTS))
def test_every_python_package_declares_the_licence(path: Path) -> None:
    # Act
    with path.open("rb") as file:
        project = tomllib.load(file)["project"]

    # Assert
    assert project.get("license") == _LICENCE


@pytest.mark.parametrize("path", _PACKAGE_JSONS, ids=_identify(_PACKAGE_JSONS))
def test_every_npm_package_declares_the_licence(path: Path) -> None:
    # Act
    document = json.loads(path.read_text(encoding="utf-8"))

    # Assert
    assert document.get("license") == _LICENCE


def test_the_repository_carries_the_licence_and_the_notice() -> None:
    # Assert
    assert (REPOSITORY / "LICENSE").is_file()
    assert (REPOSITORY / "NOTICE").is_file()


def test_the_desktop_app_ships_the_licence_and_the_notice() -> None:
    # Act
    config = yaml.safe_load(_ELECTRON_BUILDER.read_text(encoding="utf-8"))

    # Assert
    assert {"from": "../LICENSE", "to": "LICENSE"} in config["extraResources"]
    assert {"from": "../NOTICE", "to": "NOTICE"} in config["extraResources"]


def test_the_desktop_app_names_the_copyright_holder_the_notice_names() -> None:
    # Arrange
    notice = (REPOSITORY / "NOTICE").read_text(encoding="utf-8").splitlines()

    # Act
    config = yaml.safe_load(_ELECTRON_BUILDER.read_text(encoding="utf-8"))

    # Assert
    assert config["copyright"] == next(line for line in notice if line.startswith("Copyright "))
