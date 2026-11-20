from __future__ import annotations

import importlib
import shutil
import sys
import textwrap
from dataclasses import dataclass, field
from pathlib import Path

import pytest
from tz_ps_ports import NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP

EXAMPLE_PACKAGE = "example_file_formats"
READ = "    def read(self, path):\n        return path\n"
WRITE = "    def write(self, model, path):\n        return None\n"


@dataclass
class FileFormatPackageContext:
    installed: list[Path] = field(default_factory=list)


@dataclass(frozen=True)
class StandInFormat:
    slug: str
    framework: str
    members: str


def install_format_package(
    context: FileFormatPackageContext,
    site: Path,
    monkeypatch: pytest.MonkeyPatch,
    stand_in: StandInFormat,
) -> None:
    site.mkdir()
    monkeypatch.syspath_prepend(str(site))
    (site / f"{EXAMPLE_PACKAGE}.py").write_text(_build_format_class(stand_in), encoding="utf-8")
    metadata = site / f"{EXAMPLE_PACKAGE}-1.0.dist-info"
    metadata.mkdir()
    (metadata / "METADATA").write_text(
        f"Metadata-Version: 2.1\nName: {EXAMPLE_PACKAGE}\nVersion: 1.0\n", encoding="utf-8"
    )
    (metadata / "entry_points.txt").write_text(
        f"[{NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP}]\n{stand_in.slug} = {EXAMPLE_PACKAGE}:Example\n",
        encoding="utf-8",
    )
    importlib.invalidate_caches()
    context.installed.append(site)


def remove_format_packages(context: FileFormatPackageContext) -> None:
    for site in context.installed:
        shutil.rmtree(site)
    discard_format_module()
    importlib.invalidate_caches()


def discard_format_module() -> None:
    # The module keeps the removed folder as its path, so a later test would read it.
    sys.modules.pop(EXAMPLE_PACKAGE, None)


# Keyed by the word a stand-in format's slug ends with, so a test picks an extension by
# naming the format "example-parquet" rather than "example-netcdf".
_STAND_IN_EXTENSIONS = {"netcdf": ".nc", "yaml": ".yaml", "parquet": ".parquet"}


def _build_format_class(stand_in: StandInFormat) -> str:
    bases = ", ".join(_list_bases(stand_in.members))
    extension = _STAND_IN_EXTENSIONS[stand_in.slug.rsplit("-", 1)[-1]]
    is_self_contained = extension != ".yaml"
    header = textwrap.dedent(
        f"""\
        from tz_ps_ports import {bases}


        class Example({bases}):
            format = {stand_in.slug!r}
            framework = {stand_in.framework!r}
            title = "Example"
            file_extension = {extension!r}
            is_self_contained = {is_self_contained!r}
        """
    )
    return header + stand_in.members


def _list_bases(members: str) -> list[str]:
    abilities = ((READ, "NetworkFileReader"), (WRITE, "NetworkFileWriter"))
    return [base for member, base in abilities if member in members]
