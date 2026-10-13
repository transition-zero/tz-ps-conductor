"""Which package provides the file reader, and how the composer finds it.

Reading a file happens where the file is. Solving is compute that an executor may one
day run elsewhere, so the two do not belong in one package, and this pins which package
actually advertises the reader.
"""

from __future__ import annotations

import importlib.metadata
from pathlib import Path
from typing import Any

import pytest
from tz_ps_ports import FILE_LOADER_ENTRY_POINT_GROUP

from tz_ps_composer.dependencies import get_file_loader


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


class TestTheFrameworkIsNamedTheWayTheRestOfTheComposerNamesIt:
    """The framework's own name is `PyPSA`; its entry point is spelled `pypsa`.

    `import_network` resolves a framework case-insensitively, so `load_network_file` has to
    resolve its reader the same way or the typed `Framework` argument in its own
    signature can never work.
    """

    @pytest.mark.parametrize("spelling", ["pypsa", "PyPSA", "PYPSA", " PyPSA "])
    def test_a_reader_is_found_however_the_framework_is_spelled(self, spelling: str) -> None:
        assert get_file_loader(spelling) is not None

    def test_the_framework_object_works_not_just_the_entry_point_spelling(self) -> None:
        from tz_ps_models.framework import Framework

        framework = Framework.get("PyPSA")

        assert get_file_loader(framework.name) is not None

    def test_a_framework_with_no_reader_still_reports_a_missing_installation(self) -> None:
        with pytest.raises(ImportError, match="no file importer is installed"):
            get_file_loader("not-a-framework")


class TestTheFrameworkObjectIsTheOneUsed:
    """`load_network_file` takes a `Framework` or a name, and `import_network` beside it uses
    a supplied object as given. Reading the name off the object and passing that on
    sends the call back through the registry, so a caller's own instance is replaced by
    whichever one is registered under the same name.
    """

    @staticmethod
    def _customised() -> Any:
        import tz_ps_pypsa

        class Customised(tz_ps_pypsa.PyPSAFramework):
            def import_network(self, network: Any, *, name: str | None = None) -> Any:
                model = super().import_network(network, name=name)
                model.name = "from the supplied framework"
                return model

        return Customised()

    def test_the_supplied_framework_does_the_import(self) -> None:
        import tz_ps_solver_pypsa  # noqa: F401  (registers the stock framework)

        from tz_ps_composer.dependencies import discover_frameworks
        from tz_ps_composer.network import Network

        discover_frameworks()
        fixture = Path(__file__).parent / "fixtures" / "written_by_an_old_pypsa.nc"

        network = Network.load_network_file(self._customised(), fixture)

        assert network.model.name == "from the supplied framework"
