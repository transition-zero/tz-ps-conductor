from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when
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
_ROOT_LOCK_CHILD = Path(__file__).resolve().parents[1] / "support" / "root_lock_child.py"
_HOLDERS = {"from before the rename": "old"}


class _StoppedBeforeRename(BaseException):
    """Stands in for the process dying, so nothing the move catches can swallow it."""


@dataclass
class RootMoveContext:
    home: Path
    storage: StorageConfig | None = None
    refusal: StorageRootInUseError | StorageRootNotMovedError | None = None
    stopped: bool = False
    children: list[subprocess.Popen[str]] = field(default_factory=list)
    pipe: int | None = None

    @property
    def old_root(self) -> Path:
        return self.home / _OLD_ROOT

    @property
    def new_root(self) -> Path:
        return self.home / _NEW_ROOT


@pytest.fixture
def root_move_context(
    isolated_home: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[RootMoveContext]:
    # Set first so that the undo removes what configure_run writes into os.environ.
    monkeypatch.setenv(ENV_VAR, "{}")
    monkeypatch.delenv(ENV_VAR)
    context = RootMoveContext(isolated_home)
    yield context
    if context.pipe is not None:
        os.close(context.pipe)
    for child in context.children:
        child.kill()
        child.wait(timeout=TIMEOUT_SECONDS)


def _write_root(root: Path, document: dict[str, Any]) -> None:
    root.mkdir()
    (root / "config.json").write_text(json.dumps(document), encoding="utf-8")
    (root / _KEPT_FILE).parent.mkdir()
    (root / _KEPT_FILE).write_text(root.name, encoding="utf-8")


def _read_config_file(root: Path) -> dict[str, Any]:
    document: dict[str, Any] = json.loads((root / "config.json").read_text(encoding="utf-8"))
    return document


def _start_migrator(context: RootMoveContext) -> subprocess.Popen[str]:
    env = {**os.environ, "HOME": str(context.home), "USERPROFILE": str(context.home)}
    env.pop(ENV_VAR, None)
    child = subprocess.Popen(
        [sys.executable, "-m", "tz_ps_app", "migrate-root"],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    context.children.append(child)
    return child


def _start_reading(stream: Any) -> list[str]:
    lines: list[str] = []
    threading.Thread(target=lambda: lines.extend(stream), daemon=True).start()
    return lines


@given(parsers.parse("an old root whose config file sets {solves:d} solves at once"))
def _(root_move_context: RootMoveContext, solves: int) -> None:
    _write_root(root_move_context.old_root, {"durable": {"worker_concurrency": solves}})


@given(parsers.parse("a new root whose config file sets {solves:d} solves at once"))
def _(root_move_context: RootMoveContext, solves: int) -> None:
    _write_root(root_move_context.new_root, {"durable": {"worker_concurrency": solves}})


@given(
    parsers.parse(
        'an old root whose config file names "{spelling}" as the storage root and logs under it'
    )
)
def _(root_move_context: RootMoveContext, spelling: str) -> None:
    _write_root(
        root_move_context.old_root,
        {
            "storage": {"root_path": spelling},
            "logging": {"file": {"path": f"~/{_OLD_ROOT}/logs/service.log"}},
            "durable": {"worker_concurrency": 3},
        },
    )


@given("an old root whose config file is empty")
def _(root_move_context: RootMoveContext) -> None:
    _write_root(root_move_context.old_root, {})
    (root_move_context.old_root / "config.json").write_text(" \n", encoding="utf-8")


@given(
    parsers.parse(
        "an old root whose config file is an absolute link to a file inside it that sets "
        "{solves:d} solves at once"
    )
)
def _(root_move_context: RootMoveContext, solves: int) -> None:
    if sys.platform == "win32":
        pytest.skip("a symbolic link needs a privilege a Windows runner may lack")
    old = root_move_context.old_root
    _write_root(old, {})
    target = old / "settings" / "config.json"
    target.parent.mkdir()
    target.write_text(json.dumps({"durable": {"worker_concurrency": solves}}), encoding="utf-8")
    (old / "config.json").unlink()
    (old / "config.json").symlink_to(target.resolve())


@given(
    parsers.parse(
        "an old root whose config file links through its own link to an outside file that "
        "sets {solves:d} solves at once"
    )
)
def _(root_move_context: RootMoveContext, solves: int) -> None:
    if sys.platform == "win32":
        pytest.skip("a symbolic link needs a privilege a Windows runner may lack")
    old = root_move_context.old_root
    _write_root(old, {})
    outside = root_move_context.home / "outside-config"
    outside.mkdir()
    (outside / "config.json").write_text(
        json.dumps({"durable": {"worker_concurrency": solves}}), encoding="utf-8"
    )
    (old / "link").symlink_to(outside)
    (old / "config.json").unlink()
    (old / "config.json").symlink_to(old / "link" / "config.json")


@given(
    parsers.parse(
        "an old root whose config file links through an absolute link to a file inside it "
        "that sets {solves:d} solves at once"
    )
)
def _(root_move_context: RootMoveContext, solves: int) -> None:
    if sys.platform == "win32":
        pytest.skip("a symbolic link needs a privilege a Windows runner may lack")
    old = root_move_context.old_root
    _write_root(old, {})
    settings = old / "settings"
    settings.mkdir()
    (settings / "config.json").write_text(
        json.dumps({"durable": {"worker_concurrency": solves}}), encoding="utf-8"
    )
    (old / "link").symlink_to(settings)
    (old / "config.json").unlink()
    (old / "config.json").symlink_to(old / "link" / "config.json")


@given("an old root whose config file is not JSON")
def _(root_move_context: RootMoveContext) -> None:
    _write_root(root_move_context.old_root, {})
    (root_move_context.old_root / "config.json").write_text("{", encoding="utf-8")


@given("an old root whose config file the test writes only once a reader opens it")
def _(root_move_context: RootMoveContext) -> None:
    if sys.platform == "win32":
        pytest.skip("the config file is a named pipe, which Windows has no path for")
    _write_root(root_move_context.old_root, {})
    (root_move_context.old_root / "config.json").unlink()
    os.mkfifo(root_move_context.old_root / "config.json")


@given(parsers.parse("a backend {holder} holds the old root"))
def _(root_move_context: RootMoveContext, holder: str) -> None:
    child = subprocess.Popen(
        [sys.executable, str(_ROOT_LOCK_CHILD), _HOLDERS[holder], str(root_move_context.old_root)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    root_move_context.children.append(child)
    assert child.stdout is not None
    lines = _start_reading(child.stdout)
    wait_until(lambda: bool(lines), "the holder's status line")
    assert lines[0].strip() == "held"


@given(parsers.parse("a backend {holder} holds the old root's data folder"))
def _(root_move_context: RootMoveContext, holder: str) -> None:
    _hold(root_move_context, holder, root_move_context.old_root / "data")


@given(parsers.parse('a backend {holder} holds the folder "{name}" in the home'))
def _(root_move_context: RootMoveContext, holder: str, name: str) -> None:
    _hold(root_move_context, holder, root_move_context.home / name)


def _hold(root_move_context: RootMoveContext, holder: str, data: Path) -> None:
    child = subprocess.Popen(
        [sys.executable, str(_ROOT_LOCK_CHILD), _HOLDERS[holder], str(data)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    root_move_context.children.append(child)
    assert child.stdout is not None
    lines = _start_reading(child.stdout)
    wait_until(lambda: bool(lines), "the holder's status line")
    assert lines[0].strip() == "held"


@given("the old root's data folder is a link to a folder outside it")
def _(root_move_context: RootMoveContext) -> None:
    if sys.platform == "win32":
        pytest.skip("a symbolic link needs a privilege a Windows runner may lack")
    outside = root_move_context.home / "outside"
    outside.mkdir()
    (outside / "kept").write_text("outside", encoding="utf-8")
    (root_move_context.old_root / "data").symlink_to(outside)


@given("the old root's data folder is an absolute link to another folder inside it")
def _(root_move_context: RootMoveContext) -> None:
    if sys.platform == "win32":
        pytest.skip("a symbolic link needs a privilege a Windows runner may lack")
    store = root_move_context.old_root / "store"
    store.mkdir()
    (store / "kept").write_text("outside", encoding="utf-8")
    (root_move_context.old_root / "data").symlink_to(store.absolute())


@then("the storage root reaches the linked folder")
def _(root_move_context: RootMoveContext) -> None:
    assert root_move_context.storage is not None
    kept = root_move_context.storage.resolved_root_path / "kept"
    assert kept.read_text(encoding="utf-8") == "outside"


@given("the config variable names the old root's config file")
def _(root_move_context: RootMoveContext, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(ENV_VAR, str(root_move_context.old_root / "config.json"))


@given("the --root flag names the old root")
def _(root_move_context: RootMoveContext) -> None:
    configure_run(build_parser(), root=root_move_context.old_root)


@given("a start that stops between rewriting the config file and renaming the root")
def _(root_move_context: RootMoveContext, monkeypatch: pytest.MonkeyPatch) -> None:
    rename = Path.rename

    def _stop_once(path: Path, target: Any) -> Path:
        if not root_move_context.stopped:
            root_move_context.stopped = True
            raise _StoppedBeforeRename
        return rename(path, target)

    monkeypatch.setattr(Path, "rename", _stop_once)


@when("the config is first read")
@when("the config is read by the next start")
def _(root_move_context: RootMoveContext) -> None:
    clear_dependencies()
    try:
        root_move_context.storage = get_config(StorageConfig)
    except (StorageRootInUseError, StorageRootNotMovedError) as exc:
        root_move_context.refusal = exc
    except _StoppedBeforeRename:
        pass


@when("a start given only a port first reads the config")
def _(root_move_context: RootMoveContext) -> None:
    clear_dependencies()
    configure_run(build_parser(), root=None, port=0)
    root_move_context.storage = get_config(StorageConfig)


@when("a migrator starts and opens the old root's config file")
def _(root_move_context: RootMoveContext) -> None:
    _start_migrator(root_move_context)
    pipe = root_move_context.old_root / "config.json"

    def _is_opened() -> bool:
        try:
            root_move_context.pipe = os.open(pipe, os.O_WRONLY | os.O_NONBLOCK)
        except OSError:
            return False
        return True

    wait_until(_is_opened, "the first migrator to open the config file")


@when("a second migrator starts and waits for the first")
def _(root_move_context: RootMoveContext) -> None:
    second = _start_migrator(root_move_context)
    assert second.stderr is not None
    said = _start_reading(second.stderr)
    wait_until(
        lambda: any("waiting" in line for line in said) or second.poll() is not None,
        "the second migrator to wait or finish",
    )
    assert any("waiting" in line for line in said), said


@when("the first migrator is given a config file that names the old root")
def _(root_move_context: RootMoveContext) -> None:
    assert root_move_context.pipe is not None
    document = {"storage": {"root_path": f"~/{_OLD_ROOT}"}, "durable": {"worker_concurrency": 3}}
    os.write(root_move_context.pipe, json.dumps(document).encode())
    os.close(root_move_context.pipe)
    root_move_context.pipe = None


@then("both migrators finish without an error")
def _(root_move_context: RootMoveContext) -> None:
    outcomes = [child.communicate(timeout=TIMEOUT_SECONDS) for child in root_move_context.children]
    assert [child.returncode for child in root_move_context.children] == [0, 0], outcomes


@then("the new root holds the old root's files")
def _(root_move_context: RootMoveContext) -> None:
    assert (root_move_context.new_root / _KEPT_FILE).read_text(encoding="utf-8") == _OLD_ROOT


@then("no old root remains")
def _(root_move_context: RootMoveContext) -> None:
    assert not root_move_context.old_root.exists()


@then("no new root exists")
def _(root_move_context: RootMoveContext) -> None:
    assert not root_move_context.new_root.exists()


@then("the old root still holds its files")
def _(root_move_context: RootMoveContext) -> None:
    assert (root_move_context.old_root / _KEPT_FILE).read_text(encoding="utf-8") == _OLD_ROOT
    assert _read_config_file(root_move_context.old_root) == {"durable": {"worker_concurrency": 3}}


@then(parsers.parse("the config sets {solves:d} solves at once"))
def _(root_move_context: RootMoveContext, solves: int) -> None:
    assert get_config(DurableConfig).worker_concurrency == solves


@when("the warehouse is opened, which configures logging")
def _() -> None:
    get_persistence()


@then("the log says that the old root remains")
def _(root_move_context: RootMoveContext) -> None:
    log = root_move_context.new_root / LOG_DIRECTORY / LOG_FILENAME
    lines = log.read_text(encoding="utf-8").splitlines()
    assert any("WARNING" in line and str(root_move_context.old_root) in line for line in lines)


@then("the log says that the root moved")
def _(root_move_context: RootMoveContext) -> None:
    log = root_move_context.new_root / LOG_DIRECTORY / LOG_FILENAME
    lines = log.read_text(encoding="utf-8").splitlines()
    assert any("moved the storage root" in line for line in lines), lines


@then("the start is refused because the old root's config file cannot be read")
def _(root_move_context: RootMoveContext) -> None:
    assert isinstance(root_move_context.refusal, StorageRootNotMovedError)
    assert str(root_move_context.old_root / "config.json") in str(root_move_context.refusal)


@then("the start is refused because the config variable names a file in the old root")
def _(root_move_context: RootMoveContext) -> None:
    assert isinstance(root_move_context.refusal, StorageRootNotMovedError)
    assert ENV_VAR in str(root_move_context.refusal)


@then("the old root remains")
def _(root_move_context: RootMoveContext) -> None:
    assert (root_move_context.old_root / _KEPT_FILE).read_text(encoding="utf-8") == _OLD_ROOT


@then("the start is refused because the old root is in use")
def _(root_move_context: RootMoveContext) -> None:
    assert isinstance(root_move_context.refusal, StorageRootInUseError)
    assert root_move_context.refusal.root == root_move_context.old_root


@then("the start is refused because the old root's data folder is in use")
def _(root_move_context: RootMoveContext) -> None:
    assert isinstance(root_move_context.refusal, StorageRootInUseError)
    assert root_move_context.refusal.root == root_move_context.old_root / "data"


@then(parsers.parse('the old root\'s config file still names "{spelling}" as the storage root'))
def _(root_move_context: RootMoveContext, spelling: str) -> None:
    assert _read_config_file(root_move_context.old_root)["storage"] == {"root_path": spelling}


@then(parsers.parse('the storage root is "{root_path}"'))
def _(root_move_context: RootMoveContext, root_path: str) -> None:
    assert root_move_context.storage is not None
    assert root_move_context.storage.resolved_root_path == Path(root_path).expanduser()


@then("the storage root is the old root")
def _(root_move_context: RootMoveContext) -> None:
    assert root_move_context.storage is not None
    assert root_move_context.storage.resolved_root_path == root_move_context.old_root.resolve()


@then(
    parsers.parse(
        'the old root\'s config file names "{root_path}" as the storage root and logs under '
        "the new root"
    )
)
def _(root_move_context: RootMoveContext, root_path: str) -> None:
    document = _read_config_file(root_move_context.old_root)
    assert document["storage"] == {"root_path": root_path}
    assert document["logging"] == {"file": {"path": f"~/{_NEW_ROOT}/logs/service.log"}}


@then("the log says that the old root's config file is ignored")
def _(root_move_context: RootMoveContext) -> None:
    log = root_move_context.old_root / LOG_DIRECTORY / LOG_FILENAME
    lines = log.read_text(encoding="utf-8").splitlines()
    expected = str(root_move_context.old_root / "config.json")
    assert any("WARNING" in line and expected in line for line in lines), lines


@then("the start stopped before the rename")
def _(root_move_context: RootMoveContext) -> None:
    assert root_move_context.stopped
    assert root_move_context.storage is None
