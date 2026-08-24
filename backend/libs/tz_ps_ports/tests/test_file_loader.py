"""The FileLoader contract lives beside the errors a loader raises."""

from __future__ import annotations

import pytest


def test_the_contract_is_reachable_from_the_package_root() -> None:
    # A framework's reader implements this, and the composition root resolves against
    # it without naming any framework package. Both need one import path.
    from tz_ps_ports import FileLoader

    assert FileLoader is not None


def test_the_entry_point_group_is_named_once() -> None:
    # A reader declares this group in its packaging and the composer reads it. Two
    # spellings of the same string would fail silently, as no entry point would match.
    from tz_ps_ports import FILE_LOADER_ENTRY_POINT_GROUP

    assert FILE_LOADER_ENTRY_POINT_GROUP == "tz_ps_composer.file_loaders"


def test_the_errors_a_loader_raises_are_in_the_same_place() -> None:
    from tz_ps_ports import FileLoader, LoadFailureReason, NetworkLoadError

    assert all(x is not None for x in (FileLoader, LoadFailureReason, NetworkLoadError))


@pytest.mark.parametrize("name", ["Solver", "Executor", "FileLoader"])
def test_every_plug_in_contract_is_exported_together(name: str) -> None:
    import tz_ps_ports

    assert name in tz_ps_ports.__all__
