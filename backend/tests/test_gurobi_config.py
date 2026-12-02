from __future__ import annotations

import logging
import os
import stat
import sys
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path

import pytest
from tz_ps_models import Framework
from tz_ps_ports import SolverDependencies
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_solver_pypsa.solver import PyPSASolver
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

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
    (package / "gurobipy").mkdir(parents=True)
    (package / "gurobipy" / "__init__.py").write_text("", encoding="utf-8")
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
    published = configure_gurobi(config)

    # Assert
    assert (sys.path[0], os.environ[_LICENCE_VARIABLE], published) == (
        str(package),
        str(licence),
        licence,
    )


def test_a_missing_package_folder_leaves_gurobi_out_with_a_warning(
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
        published = configure_gurobi(config)

    # Assert
    assert published is None
    assert (str(missing) in sys.path, _LICENCE_VARIABLE in os.environ) == (False, False)
    assert [record.levelno for record in caplog.records if str(missing) in record.message] == [
        logging.WARNING
    ]


def test_a_missing_package_folder_leaves_another_gurobipy_and_an_inherited_licence_unoffered(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
) -> None:
    # Arrange
    competing = tmp_path / "site-packages"
    (competing / "gurobipy").mkdir(parents=True)
    (competing / "gurobipy" / "__init__.py").write_text("", encoding="utf-8")
    monkeypatch.syspath_prepend(str(competing))
    _, licence = _build_installed(tmp_path)
    monkeypatch.setenv(_LICENCE_VARIABLE, str(licence))
    config = _read_config(
        monkeypatch,
        write_config,
        tmp_path,
        {"package_path": str(tmp_path / "gurobipy-removed"), "licence_file": str(licence)},
    )
    solver = PyPSASolver(
        SolverDependencies(
            object_store=InMemoryObjectStore(), gurobi_licence_file=configure_gurobi(config)
        )
    )

    # Act
    offered = solver.build_solve_options(Framework.get(FRAMEWORK_NAME).solve_options)

    # Assert
    assert "gurobi" not in (offered.get_option("solver").allowed_values or ())


@contextmanager
def _untraversable(folder: Path) -> Iterator[None]:
    folder.chmod(0)
    try:
        yield
    finally:
        folder.chmod(stat.S_IRWXU)


_CANNOT_DENY_ACCESS = pytest.mark.skipif(
    sys.platform == "win32" or os.geteuid() == 0,
    reason="Windows chmod and the root user cannot deny reading",
)


def test_a_package_folder_without_gurobipy_leaves_gurobi_out_with_a_warning(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    write_config: WriteConfig,
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Arrange
    _, licence = _build_installed(tmp_path)
    empty = tmp_path / "solvers" / "gurobipy-unzipped-elsewhere"
    empty.mkdir()
    config = _read_config(
        monkeypatch,
        write_config,
        tmp_path,
        {"package_path": str(empty), "licence_file": str(licence)},
    )

    # Act
    with caplog.at_level(logging.WARNING, logger="tz_ps_conductor.gurobi_config"):
        configure_gurobi(config)

    # Assert
    assert (str(empty) in sys.path, _LICENCE_VARIABLE in os.environ) == (False, False)
    assert [record.levelno for record in caplog.records if str(empty) in record.message] == [
        logging.WARNING
    ]


@_CANNOT_DENY_ACCESS
@pytest.mark.parametrize("denied", ["folder", "parent"])
def test_a_package_folder_that_cannot_be_read_leaves_gurobi_out_with_a_warning(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    write_config: WriteConfig,
    caplog: pytest.LogCaptureFixture,
    denied: str,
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
    with (
        _untraversable(package if denied == "folder" else package.parent),
        caplog.at_level(logging.WARNING, logger="tz_ps_conductor.gurobi_config"),
    ):
        configure_gurobi(config)

    # Assert
    assert (str(package) in sys.path, _LICENCE_VARIABLE in os.environ) == (False, False)
    assert [record.levelno for record in caplog.records if str(package) in record.message] == [
        logging.WARNING
    ]


@_CANNOT_DENY_ACCESS
def test_a_licence_file_that_cannot_be_read_is_still_named_with_a_warning(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    write_config: WriteConfig,
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Arrange
    package, _ = _build_installed(tmp_path)
    licence = tmp_path / "locked" / "gurobi.lic"
    licence.parent.mkdir()
    licence.write_text("LICENSEID=1\n", encoding="utf-8")
    config = _read_config(
        monkeypatch,
        write_config,
        tmp_path,
        {"package_path": str(package), "licence_file": str(licence)},
    )

    # Act
    with (
        _untraversable(licence.parent),
        caplog.at_level(logging.WARNING, logger="tz_ps_conductor.gurobi_config"),
    ):
        configure_gurobi(config)

    # Assert
    assert os.environ[_LICENCE_VARIABLE] == str(licence)
    assert [record.levelno for record in caplog.records if str(licence) in record.message] == [
        logging.WARNING
    ]


@_CANNOT_DENY_ACCESS
def test_a_licence_file_that_denies_reading_is_still_named_with_a_warning(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    write_config: WriteConfig,
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Arrange
    package, _ = _build_installed(tmp_path)
    licence = tmp_path / "gurobi.lic"
    licence.write_text("LICENSEID=1\n", encoding="utf-8")
    config = _read_config(
        monkeypatch,
        write_config,
        tmp_path,
        {"package_path": str(package), "licence_file": str(licence)},
    )

    # Act
    licence.chmod(0)
    try:
        with caplog.at_level(logging.WARNING, logger="tz_ps_conductor.gurobi_config"):
            configure_gurobi(config)
    finally:
        licence.chmod(stat.S_IRUSR | stat.S_IWUSR)

    # Assert
    assert os.environ[_LICENCE_VARIABLE] == str(licence)
    assert [record.levelno for record in caplog.records if str(licence) in record.message] == [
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


@pytest.mark.parametrize(
    "section",
    [
        pytest.param({"package_path": None}, id="one null"),
        pytest.param({"package_path": None, "licence_file": None}, id="both null"),
    ],
)
def test_a_field_given_as_null_is_invalid_config(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    write_config: WriteConfig,
    section: dict[str, object],
) -> None:
    # Arrange
    monkeypatch.setenv(ENV_VAR, str(write_config(tmp_path, {"gurobi": section})))

    # Act / Assert
    with pytest.raises(InvalidConfigError, match="package_path"):
        get_config(GurobiConfig)


def test_a_path_holding_a_nul_character_is_invalid_config(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
) -> None:
    # Arrange
    package, licence = _build_installed(tmp_path)
    section = {"package_path": str(package), "licence_file": f"{licence}\x00.lic"}
    monkeypatch.setenv(ENV_VAR, str(write_config(tmp_path, {"gurobi": section})))

    # Act / Assert
    with pytest.raises(InvalidConfigError, match="licence_file"):
        get_config(GurobiConfig)
