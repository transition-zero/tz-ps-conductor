from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from tz_ps_app.__main__ import build_parser, configure_run
from tz_ps_datawarehouse import StorageConfig
from tz_ps_durable_runner import DurableConfig

from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor.dependencies import (
    ENV_VAR,
    LOG_DIRECTORY,
    LOG_FILENAME,
    clear_dependencies,
    get_config,
    get_persistence,
)
from tz_ps_conductor.errors import StorageRootInUseError, StorageRootNotMovedError

_OLD_ROOT = "tz-ps-composer"
_NEW_ROOT = "tz-ps-conductor"
_KEPT_FILE = Path("objects") / "kept"
_ROOT_LOCK_CHILD = Path(__file__).resolve().parent / "support" / "root_lock_child.py"
_OLD_LOG = f"~/{_OLD_ROOT}/logs/service.log"
_NEW_LOG = f"~/{_NEW_ROOT}/logs/service.log"
_NEEDS_SYMBOLIC_LINKS = pytest.mark.skipif(
    sys.platform == "win32", reason="a symbolic link needs a privilege a Windows runner may lack"
)


class _StoppedBeforeRename(BaseException):
    """Stands in for the process dying, so nothing the move catches can swallow it."""


class _Children:
    def __init__(self) -> None:
        self.started: list[subprocess.Popen[str]] = []

    def start(self, arguments: list[str], **options: Any) -> subprocess.Popen[str]:
        child = subprocess.Popen(arguments, text=True, **options)
        self.started.append(child)
        return child


@pytest.fixture
def home(isolated_home: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    # Set first so that the undo removes what configure_run writes into os.environ.
    monkeypatch.setenv(ENV_VAR, "{}")
    monkeypatch.delenv(ENV_VAR)
    return isolated_home


@pytest.fixture
def children() -> Iterator[_Children]:
    held = _Children()
    yield held
    for child in held.started:
        child.kill()
        child.wait(timeout=TIMEOUT_SECONDS)


def _write_root(root: Path, document: dict[str, Any]) -> None:
    root.mkdir()
    (root / "config.json").write_text(json.dumps(document), encoding="utf-8")
    (root / _KEPT_FILE).parent.mkdir()
    (root / _KEPT_FILE).write_text(root.name, encoding="utf-8")


def _write_old_root_setting_solves(home: Path, solves: int = 3) -> Path:
    old = home / _OLD_ROOT
    _write_root(old, {"durable": {"worker_concurrency": solves}})
    return old


def _write_old_root_naming(home: Path, spelling: str) -> Path:
    old = home / _OLD_ROOT
    _write_root(
        old,
        {
            "storage": {"root_path": spelling},
            "logging": {"file": {"path": _OLD_LOG}},
            "durable": {"worker_concurrency": 3},
        },
    )
    return old


def _read_config_file(root: Path) -> dict[str, Any]:
    document: dict[str, Any] = json.loads((root / "config.json").read_text(encoding="utf-8"))
    return document


def _read_storage() -> StorageConfig:
    clear_dependencies()
    return get_config(StorageConfig)


def _read_refusal() -> StorageRootInUseError | StorageRootNotMovedError:
    clear_dependencies()
    with pytest.raises((StorageRootInUseError, StorageRootNotMovedError)) as refused:
        get_config(StorageConfig)
    refusal = refused.value
    assert isinstance(refusal, StorageRootInUseError | StorageRootNotMovedError), refusal
    return refusal


def _read_solves() -> int:
    return get_config(DurableConfig).worker_concurrency


def _read_log(root: Path) -> list[str]:
    return (root / LOG_DIRECTORY / LOG_FILENAME).read_text(encoding="utf-8").splitlines()


def _start_reading(stream: Any) -> list[str]:
    lines: list[str] = []
    threading.Thread(target=lambda: lines.extend(stream), daemon=True).start()
    return lines


def _hold_from_before_the_rename(children: _Children, folder: Path) -> None:
    child = children.start(
        [sys.executable, str(_ROOT_LOCK_CHILD), "old", str(folder)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
    )
    assert child.stdout is not None
    lines = _start_reading(child.stdout)
    wait_until(lambda: bool(lines), "the holder's status line")
    assert lines[0].strip() == "held"


def _start_migrator(children: _Children, home: Path) -> subprocess.Popen[str]:
    env = {**os.environ, "HOME": str(home), "USERPROFILE": str(home)}
    env.pop(ENV_VAR, None)
    return children.start(
        [sys.executable, "-m", "tz_ps_app", "migrate-root"],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )


def _confirm_moved(home: Path) -> None:
    assert (home / _NEW_ROOT / _KEPT_FILE).read_text(encoding="utf-8") == _OLD_ROOT
    assert not (home / _OLD_ROOT).exists()


def _confirm_left_in_place(home: Path) -> None:
    old = home / _OLD_ROOT
    assert (old / _KEPT_FILE).read_text(encoding="utf-8") == _OLD_ROOT
    assert _read_config_file(old) == {"durable": {"worker_concurrency": 3}}
    assert not (home / _NEW_ROOT).exists()


def test_an_old_root_alone_moves_to_the_new_name_and_keeps_its_settings(home: Path) -> None:
    # Arrange
    _write_old_root_setting_solves(home)

    # Act
    clear_dependencies()
    configure_run(build_parser(), root=None, port=0)
    get_config(StorageConfig)
    get_persistence()

    # Assert
    _confirm_moved(home)
    assert _read_solves() == 3
    assert any("moved the storage root" in line for line in _read_log(home / _NEW_ROOT))


def test_when_both_roots_exist_the_new_one_is_used_and_the_old_one_is_left(home: Path) -> None:
    # Arrange
    old = _write_old_root_setting_solves(home)
    _write_root(home / _NEW_ROOT, {"durable": {"worker_concurrency": 5}})

    # Act
    _read_storage()
    get_persistence()

    # Assert
    assert _read_solves() == 5
    assert (old / _KEPT_FILE).read_text(encoding="utf-8") == _OLD_ROOT
    assert _read_config_file(old) == {"durable": {"worker_concurrency": 3}}
    lines = _read_log(home / _NEW_ROOT)
    assert any("WARNING" in line and str(old) in line for line in lines), lines


def test_an_old_root_that_a_backend_from_before_the_rename_holds_is_not_moved(
    home: Path, children: _Children
) -> None:
    # Arrange
    old = _write_old_root_setting_solves(home)
    _hold_from_before_the_rename(children, old)

    # Act
    refusal = _read_refusal()

    # Assert
    assert isinstance(refusal, StorageRootInUseError), refusal
    assert refusal.root == old
    _confirm_left_in_place(home)


def test_an_old_root_is_not_moved_while_a_backend_holds_the_root_its_config_names_inside_it(
    home: Path, children: _Children
) -> None:
    # Arrange
    old = _write_old_root_naming(home, f"~/{_OLD_ROOT}/data")
    _hold_from_before_the_rename(children, old / "data")

    # Act
    refusal = _read_refusal()

    # Assert
    assert isinstance(refusal, StorageRootInUseError), refusal
    assert refusal.root == old / "data"
    assert _read_config_file(old)["storage"] == {"root_path": f"~/{_OLD_ROOT}/data"}
    assert not (home / _NEW_ROOT).exists()


def test_an_old_root_moves_while_a_backend_holds_a_root_its_config_spells_through_it_outside(
    home: Path, children: _Children
) -> None:
    # Arrange
    _write_old_root_naming(home, f"~/{_OLD_ROOT}/../elsewhere")
    _hold_from_before_the_rename(children, home / "elsewhere")

    # Act
    _read_storage()

    # Assert
    _confirm_moved(home)


def test_an_old_root_whose_config_file_cannot_be_read_is_not_moved(home: Path) -> None:
    # Arrange
    old = home / _OLD_ROOT
    _write_root(old, {})
    (old / "config.json").write_text("{", encoding="utf-8")

    # Act
    refusal = _read_refusal()

    # Assert
    assert isinstance(refusal, StorageRootNotMovedError), refusal
    assert str(old / "config.json") in str(refusal)
    assert (old / _KEPT_FILE).read_text(encoding="utf-8") == _OLD_ROOT
    assert not (home / _NEW_ROOT).exists()


def test_a_config_variable_that_names_the_old_root_s_config_file_stops_the_move(
    home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    old = _write_old_root_setting_solves(home)
    monkeypatch.setenv(ENV_VAR, str(old / "config.json"))

    # Act
    refusal = _read_refusal()

    # Assert
    assert isinstance(refusal, StorageRootNotMovedError), refusal
    assert ENV_VAR in str(refusal)
    _confirm_left_in_place(home)


def test_an_old_root_whose_config_file_is_empty_moves(home: Path) -> None:
    # Arrange
    old = home / _OLD_ROOT
    _write_root(old, {})
    (old / "config.json").write_text(" \n", encoding="utf-8")

    # Act
    _read_storage()

    # Assert
    _confirm_moved(home)


@_NEEDS_SYMBOLIC_LINKS
def test_an_old_root_whose_config_file_is_a_link_into_it_moves_and_the_link_still_reads(
    home: Path,
) -> None:
    # Arrange
    old = home / _OLD_ROOT
    _write_root(old, {})
    target = old / "settings" / "config.json"
    target.parent.mkdir()
    target.write_text(json.dumps({"durable": {"worker_concurrency": 3}}), encoding="utf-8")
    (old / "config.json").unlink()
    (old / "config.json").symlink_to(target.resolve())

    # Act
    _read_storage()

    # Assert
    assert (home / _NEW_ROOT / _KEPT_FILE).read_text(encoding="utf-8") == _OLD_ROOT
    assert _read_solves() == 3


@_NEEDS_SYMBOLIC_LINKS
def test_an_old_root_whose_config_file_links_through_a_link_inside_it_to_a_file_outside_reads(
    home: Path,
) -> None:
    # Arrange
    old = home / _OLD_ROOT
    _write_root(old, {})
    outside = home / "outside-config"
    outside.mkdir()
    (outside / "config.json").write_text(
        json.dumps({"durable": {"worker_concurrency": 3}}), encoding="utf-8"
    )
    (old / "link").symlink_to(outside)
    (old / "config.json").unlink()
    (old / "config.json").symlink_to(old / "link" / "config.json")

    # Act
    _read_storage()

    # Assert
    assert _read_solves() == 3


@_NEEDS_SYMBOLIC_LINKS
def test_an_old_root_whose_config_file_links_through_an_absolute_link_to_a_file_inside_reads(
    home: Path,
) -> None:
    # Arrange
    old = home / _OLD_ROOT
    _write_root(old, {})
    settings = old / "settings"
    settings.mkdir()
    (settings / "config.json").write_text(
        json.dumps({"durable": {"worker_concurrency": 3}}), encoding="utf-8"
    )
    (old / "link").symlink_to(settings)
    (old / "config.json").unlink()
    (old / "config.json").symlink_to(old / "link" / "config.json")

    # Act
    _read_storage()

    # Assert
    assert _read_solves() == 3


@_NEEDS_SYMBOLIC_LINKS
def test_a_storage_root_that_is_an_absolute_link_to_a_folder_inside_the_old_root_reaches_it(
    home: Path,
) -> None:
    # Arrange
    old = _write_old_root_naming(home, f"~/{_OLD_ROOT}/data")
    store = old / "store"
    store.mkdir()
    (store / "kept").write_text("outside", encoding="utf-8")
    (old / "data").symlink_to(store.absolute())

    # Act
    storage = _read_storage()

    # Assert
    assert storage.resolved_root_path == Path(f"~/{_NEW_ROOT}/store").expanduser()
    assert (storage.resolved_root_path / "kept").read_text(encoding="utf-8") == "outside"


@_NEEDS_SYMBOLIC_LINKS
def test_a_storage_root_reached_through_a_link_inside_the_old_root_still_reaches_its_data(
    home: Path,
) -> None:
    # Arrange
    old = _write_old_root_naming(home, f"~/{_OLD_ROOT}/data")
    outside = home / "outside"
    outside.mkdir()
    (outside / "kept").write_text("outside", encoding="utf-8")
    (old / "data").symlink_to(outside)

    # Act
    storage = _read_storage()

    # Assert
    assert storage.resolved_root_path == Path(f"~/{_NEW_ROOT}/data").expanduser()
    assert (storage.resolved_root_path / "kept").read_text(encoding="utf-8") == "outside"


def test_nothing_moves_while_the_root_flag_names_the_old_root_itself(home: Path) -> None:
    # Arrange
    old = _write_old_root_setting_solves(home)
    configure_run(build_parser(), root=old)

    # Act
    storage = _read_storage()
    get_persistence()

    # Assert
    assert storage.resolved_root_path == old.resolve()
    _confirm_left_in_place(home)
    lines = _read_log(old)
    assert any("WARNING" in line and str(old / "config.json") in line for line in lines), lines


@pytest.mark.skipif(
    sys.platform == "win32", reason="the config file is a named pipe, which Windows has no path for"
)
def test_two_migrators_that_start_at_once_move_the_old_root_once(
    home: Path, children: _Children
) -> None:
    # Arrange
    old = home / _OLD_ROOT
    _write_root(old, {})
    (old / "config.json").unlink()
    os.mkfifo(old / "config.json")
    _start_migrator(children, home)
    opened: list[int] = []

    def _is_opened() -> bool:
        try:
            opened.append(os.open(old / "config.json", os.O_WRONLY | os.O_NONBLOCK))
        except OSError:
            return False
        return True

    wait_until(_is_opened, "the first migrator to open the config file")
    second = _start_migrator(children, home)
    assert second.stderr is not None
    said = _start_reading(second.stderr)
    wait_until(
        lambda: any("waiting" in line for line in said) or second.poll() is not None,
        "the second migrator to wait or finish",
    )
    assert any("waiting" in line for line in said), said

    # Act
    document = {"storage": {"root_path": f"~/{_OLD_ROOT}"}, "durable": {"worker_concurrency": 3}}
    os.write(opened[0], json.dumps(document).encode())
    os.close(opened[0])
    outcomes = [child.communicate(timeout=TIMEOUT_SECONDS) for child in children.started]

    # Assert
    assert [child.returncode for child in children.started] == [0, 0], outcomes
    _confirm_moved(home)


@pytest.mark.parametrize(
    ("spelling", "rewritten"),
    [
        (f"~/{_OLD_ROOT}/../{_OLD_ROOT}", f"~/{_NEW_ROOT}"),
        (f"~/{_OLD_ROOT}/data", f"~/{_NEW_ROOT}/data"),
    ],
)
def test_a_start_that_stops_between_the_config_rewrite_and_the_rename_moves_at_the_next_start(
    home: Path, monkeypatch: pytest.MonkeyPatch, spelling: str, rewritten: str
) -> None:
    # Arrange
    old = _write_old_root_naming(home, spelling)
    rename = Path.rename
    stopped: list[bool] = []

    def _stop_once(path: Path, target: Any) -> Path:
        if not stopped:
            stopped.append(True)
            raise _StoppedBeforeRename
        return rename(path, target)

    monkeypatch.setattr(Path, "rename", _stop_once)
    clear_dependencies()
    with pytest.raises(_StoppedBeforeRename):
        get_config(StorageConfig)
    document = _read_config_file(old)
    assert document["storage"] == {"root_path": rewritten}
    assert document["logging"] == {"file": {"path": _NEW_LOG}}
    assert not (home / _NEW_ROOT).exists()

    # Act
    storage = _read_storage()

    # Assert
    assert (home / _NEW_ROOT / _KEPT_FILE).read_text(encoding="utf-8") == _OLD_ROOT
    assert storage.resolved_root_path == Path(rewritten).expanduser()
