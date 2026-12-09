"""The plugin is registered by entry point, so nothing imports it: if the entry point
breaks, every suite silently falls back to the developer's real home directory."""

from __future__ import annotations

import os
from collections.abc import Callable
from pathlib import Path

from tz_ps_datawarehouse.adapters.outbound.git_document_store.backends import NonVersionedBackend
from tz_ps_datawarehouse.backends import list_backends
from tz_ps_testing.announced_entry_point import build_announced_entry_point


def test_expanduser_resolves_into_the_scratch_home(isolated_home: Path) -> None:
    assert Path("~").expanduser() == isolated_home


def test_the_windows_home_variable_is_redirected_too(isolated_home: Path) -> None:
    assert Path(os.environ["USERPROFILE"]) == isolated_home


class _FirstBackend(NonVersionedBackend):
    kind = "FIRST"


class _SecondBackend(NonVersionedBackend):
    kind = "SECOND"


def test_each_announcement_keeps_the_ones_before_it(announce: Callable[..., None]) -> None:
    # Act
    announce(build_announced_entry_point("FIRST", _FirstBackend))
    announce(build_announced_entry_point("SECOND", _SecondBackend))

    # Assert
    assert {"FIRST", "SECOND"} <= {backend.kind for backend in list_backends()}
