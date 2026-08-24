"""Which package provides the file reader, and how the composer finds it.

Reading a file happens where the file is. Solving is compute that an executor may one
day run elsewhere, so the two do not belong in one package, and this pins which package
actually advertises the reader.
"""

from __future__ import annotations

import importlib.metadata

from tz_ps_ports import FILE_LOADER_ENTRY_POINT_GROUP


def _loader_entry_points() -> dict[str, str]:
    return {
        entry_point.name: entry_point.value
        for entry_point in importlib.metadata.entry_points(group=FILE_LOADER_ENTRY_POINT_GROUP)
    }


def test_the_reader_is_its_own_package() -> None:
    from tz_ps_reader_pypsa import load_pypsa_network

    assert callable(load_pypsa_network)


def test_the_advertised_reader_comes_from_the_reader_package() -> None:
    # The composer resolves this by name, so the entry point is the only thing that says
    # which package answers. A move that left this pointing at the old one would look
    # like nothing had changed.
    assert _loader_entry_points()["pypsa"].startswith("tz_ps_reader_pypsa")


def test_the_solver_no_longer_advertises_a_reader() -> None:
    values = list(_loader_entry_points().values())

    assert not any(value.startswith("tz_ps_solver_pypsa") for value in values)


def test_only_one_package_answers_for_a_framework() -> None:
    # Two entry points under one name would resolve by installation order, so the
    # reader a caller gets would depend on how the environment was built.
    names = [
        entry_point.name
        for entry_point in importlib.metadata.entry_points(group=FILE_LOADER_ENTRY_POINT_GROUP)
    ]

    assert len(names) == len(set(names))


def test_the_composer_still_resolves_it() -> None:
    from tz_ps_composer.dependencies import get_file_loader

    assert get_file_loader("pypsa").__module__.startswith("tz_ps_reader_pypsa")
