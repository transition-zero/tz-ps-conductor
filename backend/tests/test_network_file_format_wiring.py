"""Which package advertises each network file format, and how the conductor finds a reader."""

from __future__ import annotations

import importlib.metadata
import logging
import subprocess
import sys
import textwrap
from pathlib import Path
from typing import Any

import pytest
from tz_ps_ports import (
    NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP,
    LoadFailureReason,
    NetworkFileReader,
    NetworkLoadError,
)

from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_conductor.dependencies import get_network_file_formats
from tz_ps_conductor.network_file_formats import (
    discover_network_file_formats,
    get_network_file_reader,
)


def _list_format_entry_points() -> dict[str, str]:
    return {
        entry_point.name: entry_point.value
        for entry_point in importlib.metadata.entry_points(
            group=NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP
        )
    }


def test_the_pypsa_netcdf_format_comes_from_the_pypsa_file_package() -> None:
    assert _list_format_entry_points()["pypsa-netcdf"] == "tz_ps_files_pypsa:PyPSANetCDF"


def test_each_entry_point_is_named_for_the_format_its_class_describes() -> None:
    # A client matches on the class's slug, so an entry point under another name would
    # hide which package answers for a format.
    described = {found.format for found in discover_network_file_formats()}

    assert described == set(_list_format_entry_points())


def test_only_one_package_answers_for_a_format() -> None:
    names = [
        entry_point.name
        for entry_point in importlib.metadata.entry_points(
            group=NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP
        )
    ]

    assert len(names) == len(set(names))


def test_the_discovery_imports_neither_framework_library() -> None:
    # The server discovers the formats in the API process, which never imports either.
    code = textwrap.dedent(
        """
        import sys
        from tz_ps_conductor.network_file_formats import discover_network_file_formats

        assert discover_network_file_formats()
        imported = sorted(name for name in ("pypsa", "calliope") if name in sys.modules)
        assert imported == [], imported
        """
    )

    finished = subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        check=False,
        timeout=TIMEOUT_SECONDS,
    )

    assert finished.returncode == 0, finished.stderr


class TestTheReaderSearch:
    @pytest.mark.parametrize("spelling", ["pypsa", "PyPSA", "PYPSA", " PyPSA "])
    def test_a_reader_is_found_however_the_framework_is_spelled(self, spelling: str) -> None:
        reader = get_network_file_reader(get_network_file_formats(), spelling, ".nc")

        assert reader.format == "pypsa-netcdf"

    def test_a_reader_is_found_however_the_file_extension_is_spelled(self) -> None:
        reader = get_network_file_reader(get_network_file_formats(), "pypsa", ".NC")

        assert reader.format == "pypsa-netcdf"

    def test_a_framework_with_no_reader_reports_a_missing_installation(self) -> None:
        with pytest.raises(ImportError, match="no file importer is installed"):
            get_network_file_reader(get_network_file_formats(), "not-a-framework", ".nc")

    def test_a_file_extension_no_reader_of_the_framework_reads_is_unreadable(self) -> None:
        with pytest.raises(NetworkLoadError) as refused:
            get_network_file_reader(get_network_file_formats(), "pypsa", ".h5")

        assert refused.value.reason is LoadFailureReason.UNREADABLE_CONTENT
        assert "'.h5'" in str(refused.value)
        assert ".nc" in str(refused.value)


class _Refusing:
    name = "broken-netcdf"
    value = "broken_pkg:Broken"

    def load(self) -> object:
        raise ModuleNotFoundError("No module named 'broken_pkg'", name="broken_pkg")


class _NotAFormat:
    name = "not-a-format"
    value = "plain_pkg:Plain"

    def load(self) -> object:
        return object


class _MistypedFormat(NetworkFileReader):
    # It subclasses the reader, so only the server's own check leaves it out.
    format = None  # type: ignore[assignment]
    framework = "Example"
    title = "Example"
    file_extension = ".nc"
    is_self_contained = True

    def read(self, path: Path) -> Any:
        return path


class _UndescribedFormat(NetworkFileReader):
    format = "undescribed-netcdf"
    framework = "Example"
    file_extension = ".nc"
    is_self_contained = True

    def read(self, path: Path) -> Any:
        return path


class _Mistyped:
    name = "mistyped-netcdf"
    value = "mistyped_pkg:MistypedFormat"

    def load(self) -> object:
        return _MistypedFormat


class _TraversingFormat(NetworkFileReader):
    # It subclasses the reader, so only the file extension check leaves it out.
    format = "traversing-netcdf"
    framework = "Example"
    title = "Example"
    file_extension = "../../etc/passwd"
    is_self_contained = True

    def read(self, path: Path) -> Any:
        return path


class _Traversing:
    name = "traversing-netcdf"
    value = "traversing_pkg:TraversingFormat"

    def load(self) -> object:
        return _TraversingFormat


class _Undescribed:
    name = "undescribed-netcdf"
    value = "undescribed_pkg:UndescribedFormat"

    def load(self) -> object:
        return _UndescribedFormat


def _advertise(monkeypatch: pytest.MonkeyPatch, *advertised: Any) -> None:
    real = importlib.metadata.entry_points

    def with_these_formats(*, group: str) -> Any:
        if group == NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP:
            return [*real(group=group), *advertised]
        return real(group=group)

    monkeypatch.setattr(importlib.metadata, "entry_points", with_these_formats)


@pytest.mark.parametrize(
    "advertised",
    [_Refusing(), _NotAFormat(), _Mistyped(), _Traversing(), _Undescribed()],
    ids=["broken", "not-a-format", "mistyped", "unsafe-file-extension", "undescribed"],
)
def test_a_class_that_is_not_a_usable_format_is_logged_and_left_out(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, advertised: Any
) -> None:
    _advertise(monkeypatch, advertised)

    with caplog.at_level(logging.ERROR, logger="tz_ps_conductor.network_file_formats"):
        formats = [found.format for found in discover_network_file_formats()]

    assert advertised.name not in formats
    assert "pypsa-netcdf" in formats
    assert advertised.name in caplog.text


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

        from tz_ps_conductor.dependencies import discover_frameworks
        from tz_ps_conductor.network import Network

        discover_frameworks()
        fixture = Path(__file__).parent / "fixtures" / "written_by_an_old_pypsa.nc"

        network = Network.load_network_file(self._customised(), fixture)

        assert network.model.name == "from the supplied framework"
