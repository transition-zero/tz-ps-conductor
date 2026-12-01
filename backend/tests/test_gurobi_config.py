from __future__ import annotations

import logging
import os
import sys
from collections.abc import Callable
from pathlib import Path

import pytest

from tz_ps_conductor.dependencies import ENV_VAR, get_config
from tz_ps_conductor.errors import InvalidConfigError
from tz_ps_conductor.gurobi_config import GurobiConfig, configure_gurobi

WriteConfig = Callable[[Path, dict[str, object]], Path]

_LICENCE_VARIABLE = "GRB_LICENSE_FILE"


@pytest.fixture(autouse=True)
def restored_process(monkeypatch: pytest.MonkeyPatch) -> None:
    # configure_gurobi changes both for the whole process. A delenv of an absent variable
    # records nothing to restore, so it is set first.
    monkeypatch.setattr(sys, "path", list(sys.path))
    monkeypatch.setenv(_LICENCE_VARIABLE, "unset")
    monkeypatch.delenv(_LICENCE_VARIABLE)


def _read_config(
    monkeypatch: pytest.MonkeyPatch,
    write_config: WriteConfig,
    directory: Path,
    section: dict[str, object],
) -> GurobiConfig:
    monkeypatch.setenv(ENV_VAR, str(write_config(directory, {"gurobi": section})))
    return get_config(GurobiConfig)


def _build_installed(tmp_path: Path) -> tuple[Path, Path]:
    package = tmp_path / "solvers" / "gurobipy-14.0.0-cp313"
    package.mkdir(parents=True)
    licence = tmp_path / "gurobi.lic"
    licence.write_text("LICENSEID=1\n", encoding="utf-8")
    return package, licence


def test_the_section_puts_the_package_first_on_the_import_path_and_names_the_licence(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
) -> None:
    # Arrange
    package, licence = _build_installed(tmp_path)
    config = _read_config(
        monkeypatch,
        write_config,
        tmp_path,
        {"package_path": str(package), "licence_file": str(licence)},
    )

    # Act
    configure_gurobi(config)

    # Assert
    assert (sys.path[0], os.environ[_LICENCE_VARIABLE]) == (str(package), str(licence))


def test_a_missing_package_folder_is_left_off_the_import_path_with_a_warning(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    write_config: WriteConfig,
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Arrange
    _, licence = _build_installed(tmp_path)
    missing = tmp_path / "solvers" / "gurobipy-removed"
    config = _read_config(
        monkeypatch,
        write_config,
        tmp_path,
        {"package_path": str(missing), "licence_file": str(licence)},
    )

    # Act
    with caplog.at_level(logging.WARNING, logger="tz_ps_conductor.gurobi_config"):
        configure_gurobi(config)

    # Assert
    assert str(missing) not in sys.path
    assert os.environ[_LICENCE_VARIABLE] == str(licence)
    assert [record.levelno for record in caplog.records if str(missing) in record.message] == [
        logging.WARNING
    ]


def test_a_missing_licence_file_is_still_named_with_a_warning(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    write_config: WriteConfig,
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Arrange
    package, _ = _build_installed(tmp_path)
    missing = tmp_path / "renewed.lic"
    config = _read_config(
        monkeypatch,
        write_config,
        tmp_path,
        {"package_path": str(package), "licence_file": str(missing)},
    )

    # Act
    with caplog.at_level(logging.WARNING, logger="tz_ps_conductor.gurobi_config"):
        configure_gurobi(config)

    # Assert
    assert os.environ[_LICENCE_VARIABLE] == str(missing)
    assert [record.levelno for record in caplog.records if str(missing) in record.message] == [
        logging.WARNING
    ]


def test_no_section_leaves_the_import_path_and_an_operators_licence_alone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setenv(_LICENCE_VARIABLE, "/opt/gurobi/operator.lic")
    path_before = list(sys.path)

    # Act
    configure_gurobi(get_config(GurobiConfig))

    # Assert
    assert (sys.path, os.environ[_LICENCE_VARIABLE]) == (path_before, "/opt/gurobi/operator.lic")


def test_applying_the_section_twice_puts_the_package_on_the_path_once(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
) -> None:
    # Arrange
    package, licence = _build_installed(tmp_path)
    config = _read_config(
        monkeypatch,
        write_config,
        tmp_path,
        {"package_path": str(package), "licence_file": str(licence)},
    )

    # Act
    configure_gurobi(config)
    configure_gurobi(config)

    # Assert
    assert sys.path.count(str(package)) == 1


def test_a_package_already_on_the_path_is_moved_ahead_of_a_competing_one(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
) -> None:
    # Arrange
    package, licence = _build_installed(tmp_path)
    competing = tmp_path / "site-packages"
    sys.path[:0] = [str(competing), str(package)]
    config = _read_config(
        monkeypatch,
        write_config,
        tmp_path,
        {"package_path": str(package), "licence_file": str(licence)},
    )

    # Act
    configure_gurobi(config)

    # Assert
    assert (sys.path[0], sys.path.count(str(package))) == (str(package), 1)


def test_a_leading_tilde_is_the_home_folder(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    write_config: WriteConfig,
    isolated_home: Path,
) -> None:
    # Act
    config = _read_config(
        monkeypatch,
        write_config,
        tmp_path,
        {"package_path": "~/solvers/gurobipy", "licence_file": "~/gurobi.lic"},
    )

    # Assert
    assert (config.package_path, config.licence_file) == (
        isolated_home / "solvers" / "gurobipy",
        isolated_home / "gurobi.lic",
    )


@pytest.mark.parametrize("relative_field", ["package_path", "licence_file"])
def test_a_relative_path_is_invalid_config(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig, relative_field: str
) -> None:
    # Arrange
    package, licence = _build_installed(tmp_path)
    section: dict[str, object] = {"package_path": str(package), "licence_file": str(licence)}
    section[relative_field] = "solvers/gurobi"
    monkeypatch.setenv(ENV_VAR, str(write_config(tmp_path, {"gurobi": section})))

    # Act / Assert
    with pytest.raises(InvalidConfigError, match=relative_field):
        get_config(GurobiConfig)


@pytest.mark.parametrize("given_field", ["package_path", "licence_file"])
def test_one_field_without_the_other_is_invalid_config(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig, given_field: str
) -> None:
    # Arrange
    monkeypatch.setenv(
        ENV_VAR, str(write_config(tmp_path, {"gurobi": {given_field: str(tmp_path)}}))
    )

    # Act / Assert
    with pytest.raises(InvalidConfigError, match="package_path and licence_file"):
        get_config(GurobiConfig)


@pytest.mark.skipif(sys.platform == "win32", reason="Windows guesses another user's home folder")
def test_a_tilde_naming_an_unknown_user_is_invalid_config(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
) -> None:
    # Arrange
    section = {
        "package_path": "~no-such-user-for-gurobi/solvers",
        "licence_file": str(tmp_path / "gurobi.lic"),
    }
    monkeypatch.setenv(ENV_VAR, str(write_config(tmp_path, {"gurobi": section})))

    # Act / Assert
    with pytest.raises(InvalidConfigError, match="no-such-user-for-gurobi"):
        get_config(GurobiConfig)
