from __future__ import annotations

from pathlib import Path

from tz_ps_datawarehouse import StorageConfig


def test_the_object_store_sits_beside_the_state_under_the_root(tmp_path: Path) -> None:
    storage = StorageConfig(root_path=str(tmp_path))

    assert storage.object_store_path == tmp_path / "objects"


def test_the_object_store_root_expands_a_home_relative_root() -> None:
    storage = StorageConfig(root_path="~/tz_ps_composer")

    assert storage.object_store_path == Path.home() / "tz_ps_composer" / "objects"


def test_the_object_store_root_is_not_the_state_root(tmp_path: Path) -> None:
    """A key would otherwise address the jobs database and write over it."""
    storage = StorageConfig(root_path=str(tmp_path))

    assert storage.object_store_path != storage.state_path()
