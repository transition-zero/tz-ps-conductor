"""Loaded by file path because ci_scripts is not part of the installed package."""

from __future__ import annotations

import importlib.util
import sys
from importlib.metadata import distributions
from pathlib import Path
from types import ModuleType

from tz_ps_testing.paths import BACKEND


def _load_script() -> ModuleType:
    path = BACKEND / "ci_scripts" / "write_third_party_notices.py"
    spec = importlib.util.spec_from_file_location("write_third_party_notices", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


notices = _load_script()


def _install(
    site: Path,
    name: str,
    version: str,
    licence: str,
    files: dict[str, str],
    field: str = "License-Expression",
) -> None:
    dist_info = f"{name.replace('-', '_')}-{version}.dist-info"
    metadata = f"Metadata-Version: 2.4\nName: {name}\nVersion: {version}\n"
    metadata += f"{field}: {licence}\n"
    written = {f"{dist_info}/METADATA": metadata, **files}
    for relative, text in written.items():
        (site / relative).parent.mkdir(parents=True, exist_ok=True)
        (site / relative).write_text(text, encoding="utf-8", newline="\n")
    record = [*written, f"{dist_info}/RECORD"]
    (site / dist_info / "RECORD").write_text(
        "".join(f"{path},,\n" for path in record), encoding="utf-8"
    )


def _build(site: Path, stdlib: Path | None = None) -> str:
    if stdlib is None:
        stdlib = site / "stdlib"
        stdlib.mkdir(exist_ok=True)
        (stdlib / "LICENSE.txt").write_text("PSF LICENSE AGREEMENT FOR PYTHON", encoding="utf-8")
    packages = notices.read_packages(distributions(path=[str(site)]))
    return str(notices.build_notices(packages, stdlib))


def _unresolved(text: str) -> str:
    return text.rpartition("\nUnresolved\n")[2]


def test_a_package_licence_file_is_copied_in_full(tmp_path: Path) -> None:
    # Arrange
    _install(
        tmp_path,
        "left-pad",
        "1.3.0",
        "MIT",
        {"left_pad-1.3.0.dist-info/licenses/LICENSE": "Copyright left-pad authors\nMIT text"},
    )

    # Act
    text = _build(tmp_path)

    # Assert
    assert "--- left-pad 1.3.0 ---\nLicence: MIT" in text
    assert "[LICENSE]\nCopyright left-pad authors\nMIT text" in text


def test_a_package_without_a_licence_file_is_listed_as_unresolved(tmp_path: Path) -> None:
    # Arrange
    _install(tmp_path, "antlr4-python3-runtime", "4.13.2", "BSD-3-Clause", {})

    # Act
    text = _build(tmp_path)

    # Assert
    assert "antlr4-python3-runtime 4.13.2: ships no licence file" in _unresolved(text)


def test_this_repositorys_own_packages_are_left_out(tmp_path: Path) -> None:
    # Arrange
    _install(
        tmp_path,
        "tz-ps-models",
        "0.1.0",
        "Apache-2.0",
        {"tz_ps_models-0.1.0.dist-info/licenses/LICENSE": "Apache"},
    )

    # Act
    text = _build(tmp_path)

    # Assert
    assert "tz-ps-models" not in text


def test_the_python_licence_is_unresolved_when_it_is_missing(tmp_path: Path) -> None:
    # Arrange
    stdlib = tmp_path / "lib"
    stdlib.mkdir()

    # Act
    text = _build(tmp_path, stdlib)

    # Assert
    assert "Python 3." in _unresolved(text)


def test_psycopg_names_its_source_bundled_libraries_and_the_gnu_texts(tmp_path: Path) -> None:
    # Arrange
    _install(
        tmp_path,
        "psycopg-binary",
        "3.3.4",
        "LGPL-3.0-only",
        {
            "psycopg_binary-3.3.4.dist-info/licenses/LICENSE.txt": "GNU LESSER GENERAL PUBLIC",
            "psycopg_binary.libs/libpq-2be5f14a.so.5.18": "",
            "psycopg_binary.libs/libkeyutils-dfe70bd6.so.1.5": "",
        },
    )

    # Act
    text = _build(tmp_path)

    # Assert
    lgpl = text.partition("Packages under the GNU LGPL")[2]
    assert "--- psycopg-binary 3.3.4 (LGPL-3.0-only) ---" in lgpl
    assert "https://github.com/psycopg/psycopg/tree/3.3.4" in lgpl
    assert "libpq-2be5f14a.so.5.18: PostgreSQL" in lgpl
    assert "--force-reinstall --no-deps <your build of psycopg-binary>" in lgpl
    for title in ("GPL-3.0", "LGPL-3.0", "LGPL-2.1"):
        assert f"\n{title} licence text\n" in lgpl
    assert "Version 3, 29 June 2007" in lgpl


def test_an_lgpl_package_that_declares_only_a_full_licence_text_gets_its_section(
    tmp_path: Path,
) -> None:
    # Arrange
    _install(
        tmp_path,
        "lesser",
        "1.0",
        "GNU LESSER GENERAL PUBLIC LICENSE\n        Version 3\n        SPDX: LGPL-3.0-only",
        {"lesser-1.0.dist-info/licenses/COPYING": "GNU LESSER GENERAL PUBLIC"},
        field="License",
    )

    # Act
    text = _build(tmp_path)

    # Assert
    lgpl = text.partition("Packages under the GNU LGPL")[2]
    assert "--- lesser 1.0 (LGPL-3.0-only, see the licence files below) ---" in lgpl
    assert "lesser" not in _unresolved(text)


def test_a_bundled_library_with_no_recorded_licence_is_unresolved(tmp_path: Path) -> None:
    # Arrange
    _install(
        tmp_path,
        "psycopg-binary",
        "3.3.4",
        "LGPL-3.0-only",
        {
            "psycopg_binary-3.3.4.dist-info/licenses/LICENSE.txt": "LGPL",
            "psycopg_binary/.dylibs/libunknown.1.dylib": "",
        },
    )

    # Act
    text = _build(tmp_path)

    # Assert
    assert "psycopg-binary: libunknown.1.dylib" in _unresolved(text)


def test_the_script_replaces_its_output_and_copies_an_included_file(tmp_path: Path) -> None:
    # Arrange
    output = tmp_path / "THIRD_PARTY_NOTICES.txt"
    frontend = tmp_path / "frontend.txt"
    frontend.write_text("Notices for the web interface\n\nName: react\nMIT text", encoding="utf-8")
    arguments = ["--output", str(output), "--include", str(frontend)]

    # Act
    notices.main(arguments)
    first = output.read_text(encoding="utf-8")
    notices.main(arguments)

    # Assert
    assert output.read_text(encoding="utf-8") == first
    assert "\nNotices for the web interface\n" in first
    assert "Name: react\nMIT text" in first
