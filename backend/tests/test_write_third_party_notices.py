"""Loaded by file path because ci_scripts is not part of the installed package."""

from __future__ import annotations

import importlib.util
import subprocess
import sys
from importlib.metadata import distributions
from pathlib import Path
from types import ModuleType

import pytest
from tz_ps_testing.paths import BACKEND

from tests.support.waits import TIMEOUT_SECONDS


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
    _install(tmp_path, "unlicensed", "1.0", "BSD-3-Clause", {})

    # Act
    text = _build(tmp_path)

    # Assert
    assert "unlicensed 1.0: ships no licence file; declares BSD-3-Clause" in _unresolved(text)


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
    assert "libpq-2be5f14a.so.5.18: PostgreSQL client library (libpq), PostgreSQL" in lgpl
    assert "--force-reinstall --no-deps <your build of psycopg-binary>" in lgpl
    for title in ("GPL-3.0-only", "LGPL-3.0-only", "LGPL-2.1-or-later", "PostgreSQL"):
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


# The libraries psycopg-binary 3.3.4's wheels bundle for Linux (x86_64 and aarch64),
# macOS (arm64) and Windows (x64).
PSYCOPG_BINARY_LIBRARIES = {
    "libcom_err-2abe824b.so.2.1": "com_err (e2fsprogs)",
    "libcrypt-13f4f5d0.so.1": "libcrypt",
    "libcrypto-e7530dde.so.3": "OpenSSL 3",
    "libgssapi_krb5-497db0c6.so.2.2": "MIT Kerberos",
    "libk5crypto-b1f99d5c.so.3.1": "MIT Kerberos",
    "libkeyutils-dfe70bd6.so.1.5": "keyutils",
    "libkrb5-fcafa220.so.3.3": "MIT Kerberos",
    "libkrb5support-d0bcff84.so.0.1": "MIT Kerberos",
    "liblber-9320a7df.so.2.0.200": "OpenLDAP",
    "libldap-fa0f4823.so.2.0.200": "OpenLDAP",
    "libpcre-9513aab5.so.1.2.0": "PCRE",
    "libpq-2be5f14a.so.5.18": "PostgreSQL client library (libpq)",
    "libsasl2-84219a89.so.3.0.0": "Cyrus SASL",
    "libselinux-0922c95c.so.1": "SELinux userspace (libselinux)",
    "libssl-4a840876.so.3": "OpenSSL 3",
    "libcrypt-258f54d5.so.1.1.0": "libcrypt",
    "libcrypto-6aa7cfbd.so.1.1.1k": "OpenSSL 1.1",
    "libpcre2-8-8701a61e.so.0.7.1": "PCRE2",
    "libcom_err.3.0.dylib": "com_err (MIT Kerberos)",
    "libcrypto.3.dylib": "OpenSSL 3",
    "libkrb5support.1.1.dylib": "MIT Kerberos",
    "libpq.5.dylib": "PostgreSQL client library (libpq)",
    "libcrypto-3-x64-c53435a8880f98b135600f385ff4a29c.dll": "OpenSSL 3",
    "libssl-3-x64-0d9764d87be2581087058e95592df9bf.dll": "OpenSSL 3",
    "libpq-c1aa12675a4a4eb6ec30f8028d8424d1.dll": "PostgreSQL client library (libpq)",
}


def test_each_library_the_psycopg_binary_wheels_bundle_has_its_project() -> None:
    # Act
    found = {
        name: library.project if (library := notices._find_bundled_library(name)) else None
        for name in PSYCOPG_BINARY_LIBRARIES
    }

    # Assert
    assert found == PSYCOPG_BINARY_LIBRARIES


@pytest.mark.parametrize("release", ["1.15.1", "1.18.2", "1.21.3"])
def test_kerberos_takes_the_notice_of_the_release_its_libkrb5_names(
    tmp_path: Path, release: str
) -> None:
    # Arrange
    _install(
        tmp_path,
        "psycopg-binary",
        "3.3.4",
        "LGPL-3.0-only",
        {
            "psycopg_binary-3.3.4.dist-info/licenses/LICENSE.txt": "LGPL",
            "psycopg_binary.libs/libkrb5-fcafa220.so.3.3": f"MIT krb5-{release} build",
            "psycopg_binary.libs/libk5crypto-b1f99d5c.so.3.1": "",
        },
    )
    licence = f"LicenseRef-MIT-Kerberos-{release}"

    # Act
    text = _build(tmp_path)

    # Assert
    lgpl = text.partition("Packages under the GNU LGPL")[2]
    assert f"libkrb5-fcafa220.so.3.3: MIT Kerberos, {licence}" in lgpl
    assert f"libk5crypto-b1f99d5c.so.3.1: MIT Kerberos, {licence}" in lgpl
    assert f"\n{licence} licence text\n" in lgpl
    assert (notices.LICENCE_TEXTS / f"{licence}.txt").is_file()


def test_kerberos_with_no_single_release_is_unresolved(tmp_path: Path) -> None:
    # Arrange
    _install(
        tmp_path,
        "psycopg-binary",
        "3.3.4",
        "LGPL-3.0-only",
        {
            "psycopg_binary-3.3.4.dist-info/licenses/LICENSE.txt": "LGPL",
            "psycopg_binary.libs/libkrb5-fcafa220.so.3.3": "no release string",
        },
    )

    # Act
    text = _build(tmp_path)

    # Assert
    assert "psycopg-binary: libkrb5-fcafa220.so.3.3" in _unresolved(text)
    assert "LicenseRef-MIT-Kerberos" not in text.partition("\nUnresolved\n")[0]


def test_a_library_licence_names_only_ids_with_a_text() -> None:
    # Arrange
    # The Kerberos releases psycopg-binary 3.3.4's wheels bundle.
    expressions = [
        library.licence.format(krb5=release)
        for library in notices.BUNDLED_LIBRARIES
        for release in ("1.15.1", "1.18.2", "1.21.3")
    ]
    expressions += [library.licence for library in notices.INNER_LGPL_LIBRARIES]

    # Act
    ids = {
        licence_id
        for expression in expressions
        for licence_id in notices.list_licence_ids(expression)
    }

    # Assert
    assert ids
    assert {
        licence_id
        for licence_id in ids
        if not (notices.LICENCE_TEXTS / f"{licence_id}.txt").is_file()
    } == set()


def test_geos_inside_shapely_names_its_version_source_and_how_to_replace_it(
    tmp_path: Path,
) -> None:
    # Arrange
    _install(
        tmp_path,
        "shapely",
        "2.1.2",
        "BSD-3-Clause",
        {
            "shapely-2.1.2.dist-info/licenses/LICENSE.txt": "BSD",
            "shapely.libs/geos-ae6e.dll": "",
            "shapely.libs/geos_c-072b.dll": "GEOS 3.13.1-CAPI-1.19.2",
        },
    )

    # Act
    text = _build(tmp_path)

    # Assert
    inner = text.partition("Libraries under the GNU LGPL inside other packages")[2]
    assert "--- GEOS 3.13.1, inside shapely 2.1.2 (LGPL-2.1-or-later) ---" in inner
    assert "https://github.com/libgeos/geos/tree/3.13.1" in inner
    assert "Files: geos-ae6e.dll, geos_c-072b.dll" in inner
    assert "--no-binary shapely \\\n        shapely==2.1.2" in inner
    assert "\nLGPL-2.1-or-later licence text\n" in inner


def test_a_package_without_a_licence_file_takes_the_text_recorded_for_its_version(
    tmp_path: Path,
) -> None:
    # Arrange
    _install(tmp_path, "antlr4-python3-runtime", "4.13.2", "BSD-3-Clause", {})

    # Act
    text = _build(tmp_path)

    # Assert
    assert (
        "[BSD-3-Clause, recorded from https://github.com/antlr/antlr4/blob/4.13.2/LICENSE.txt]"
        in text
    )
    assert "Copyright (c) 2012-2022 The ANTLR Project." in text
    assert "antlr4-python3-runtime" not in _unresolved(text)


def test_a_recorded_text_for_another_version_is_not_used(tmp_path: Path) -> None:
    # Arrange
    _install(tmp_path, "antlr4-python3-runtime", "4.14.0", "BSD-3-Clause", {})

    # Act
    text = _build(tmp_path)

    # Assert
    assert "The ANTLR Project" not in text
    assert (
        "antlr4-python3-runtime 4.14.0: ships no licence file; "
        "the recorded licence text is for 4.13.2"
    ) in _unresolved(text)


def test_a_recorded_mit_entry_names_the_declared_author() -> None:
    # Arrange
    entry = notices.load_manifest()["packages"]["lazy-val"]

    # Act
    text = notices.read_recorded_text(entry)

    # Assert
    assert text.startswith("MIT License\n\nCopyright (c) Vladimir Krivosheev\n")


# Stands in for dpkg-query: prints FAKE_DPKG_QUERY_OUTPUT.
_FAKE_DPKG_QUERY = f"""#!{sys.executable}
import os, sys
sys.stdout.write(os.environ["FAKE_DPKG_QUERY_OUTPUT"])
"""


@pytest.mark.skipif(sys.platform == "win32", reason="the fake dpkg-query runs through its #! line")
def test_the_debian_packages_are_listed_with_where_their_copyright_files_are(
    tmp_path: Path,
) -> None:
    # Arrange
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    (bin_dir / "dpkg-query").write_text(_FAKE_DPKG_QUERY, encoding="utf-8")
    (bin_dir / "dpkg-query").chmod(0o755)
    environment = {
        "PATH": str(bin_dir),
        "FAKE_DPKG_QUERY_OUTPUT": "zlib1g\t1:1.3.dfsg+really1.3.1-1+b1\nbash\t5.2.37-2+b5\n",
    }
    output = tmp_path / "THIRD_PARTY_NOTICES.txt"
    script = BACKEND / "ci_scripts" / "write_third_party_notices.py"

    # Act
    subprocess.run(
        [sys.executable, "-I", str(script), "--output", str(output), "--debian-packages"],
        env=environment,
        check=True,
        timeout=TIMEOUT_SECONDS,
    )

    # Assert
    debian = output.read_text(encoding="utf-8").partition("\nDebian packages (2)\n")[2]
    assert "/usr/share/doc/<package>/copyright" in debian
    assert "bash 5.2.37-2+b5\nzlib1g 1:1.3.dfsg+really1.3.1-1+b1\n" in debian
