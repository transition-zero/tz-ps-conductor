"""Write THIRD_PARTY_NOTICES.txt for the Python environment this script runs in.

Run it with the shipped environment's own Python, after everything is installed, so the
notices match what ships. It replaces the output file each time.

Usage:
    python -I ci_scripts/write_third_party_notices.py --output THIRD_PARTY_NOTICES.txt \\
        [--include frontend/dist/THIRD_PARTY_NOTICES.txt] [--debian-packages]
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import re
import subprocess
import sys
import sysconfig
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from importlib.metadata import Distribution, PackagePath, distributions
from pathlib import Path
from typing import Any

LICENCE_TEXTS = Path(__file__).resolve().parent / "licence_texts"
MANIFEST = LICENCE_TEXTS / "manifest.json"

# This repository's own distributions, which LICENSE and NOTICE cover.
OWN_PREFIX = "tz-ps-"

LICENCE_FILE = re.compile(r"^(licen[cs]e|copying|notice|copyright|authors)", re.IGNORECASE)
LGPL = re.compile(r"LGPL|Lesser General Public", re.IGNORECASE)
LGPL_3 = re.compile(r"LGPL-3\.0|LGPLv3", re.IGNORECASE)
LGPL_NAME = re.compile(r"LGPL-\d\.\d(?:-only|-or-later|\+)?|LGPLv\d\+?", re.IGNORECASE)
SPDX_OPERATOR = {"AND", "OR", "WITH"}
MIT_HOLDER = "<year> <copyright holders>"

# Where the source of an LGPL package's exact version is, when PyPI holds no sdist for it.
SOURCE_AT_VERSION = {
    "psycopg": "https://github.com/psycopg/psycopg/tree/{version}",
    "psycopg-binary": "https://github.com/psycopg/psycopg/tree/{version}",
}


@dataclass(frozen=True)
class BundledLibrary:
    file: re.Pattern[str]
    project: str
    licence: str


# The native libraries psycopg-binary's wheels bundle, matched on the file name. The first
# match wins, so a narrower pattern goes before a broader one. A library no pattern
# matches is listed as unresolved.
BUNDLED_LIBRARIES = (
    BundledLibrary(re.compile(r"^libpq[-.]"), "PostgreSQL client library (libpq)", "PostgreSQL"),
    BundledLibrary(re.compile(r"^lib(ssl|crypto)[-.].*\.so\.1\.1"), "OpenSSL 1.1", "OpenSSL"),
    BundledLibrary(re.compile(r"^lib(ssl|crypto)[-.]"), "OpenSSL 3", "Apache-2.0"),
    BundledLibrary(
        re.compile(r"^lib(gssapi_krb5|krb5|k5crypto|krb5support)[-.]"),
        "MIT Kerberos",
        "LicenseRef-MIT-Kerberos-{krb5}",
    ),
    BundledLibrary(
        re.compile(r"^libcom_err[-.].*\.so\.2"), "com_err (e2fsprogs)", "LicenseRef-com_err"
    ),
    BundledLibrary(
        re.compile(r"^libcom_err[-.]"), "com_err (MIT Kerberos)", "LicenseRef-MIT-Kerberos-{krb5}"
    ),
    BundledLibrary(re.compile(r"^lib(ldap|lber)[-.]"), "OpenLDAP", "OLDAP-2.8"),
    BundledLibrary(re.compile(r"^libsasl2[-.]"), "Cyrus SASL", "BSD-Attribution-HPND-disclaimer"),
    BundledLibrary(re.compile(r"^libkeyutils[-.]"), "keyutils", "LGPL-2.1-or-later"),
    BundledLibrary(re.compile(r"^libcrypt[-.]"), "libcrypt", "LGPL-2.1-or-later"),
    BundledLibrary(re.compile(r"^libpcre2-"), "PCRE2", "BSD-3-Clause WITH PCRE2-exception"),
    BundledLibrary(re.compile(r"^libpcre[-.]"), "PCRE", "BSD-3-Clause"),
    BundledLibrary(
        re.compile(r"^libselinux[-.]"), "SELinux userspace (libselinux)", "LicenseRef-libselinux"
    ),
)


@dataclass(frozen=True)
class InnerLgplLibrary:
    package: str
    project: str
    file: re.Pattern[str]
    version: re.Pattern[bytes]
    licence: str
    source: str
    replacing: str


PYTHON_LOCATION = """\
where <python> is the Python that runs Conductor: `python` in the Docker image, and
`payload/python/bin/python3` (`payload\\python\\python.exe` on Windows) in the desktop
app's resources folder."""

REPLACING = (
    """\
{name} is installed as its own unmodified package in this Python environment, and
Conductor loads it through Python's normal import system. To use a modified version,
install it into the same environment with that environment's Python, for example:

    <python> -m pip install --force-reinstall --no-deps <your build of {name}>

"""
    + PYTHON_LOCATION
)

GEOS_REPLACING = (
    """\
GEOS is a separate shared library inside the shapely package, which loads it when
shapely is imported. To use a modified GEOS, build shapely {package_version} from source
against it and install that build into the same environment, for example:

    GEOS_CONFIG=<your GEOS build>/bin/geos-config \\
        <python> -m pip install --force-reinstall --no-deps --no-binary shapely \\
        shapely=={package_version}

"""
    + PYTHON_LOCATION
)

# A library under the LGPL that a package under another licence carries inside it. Its
# version is read from the library's own bytes, as the file names on Windows hold none.
INNER_LGPL_LIBRARIES = (
    InnerLgplLibrary(
        package="shapely",
        project="GEOS",
        file=re.compile(r"^(lib)?geos(_c)?[-.]"),
        version=re.compile(rb"(\d+\.\d+\.\d+)-CAPI-"),
        licence="LGPL-2.1-or-later",
        source="https://github.com/libgeos/geos/tree/{version}",
        replacing=GEOS_REPLACING,
    ),
)

BUNDLED_LIBRARY = re.compile(r"\.(so|dylib|dll)\b")

# Kerberos's NOTICE changes between releases, so its text is chosen by the release that
# the package's own libraries name. On Linux only libkrb5 holds the string.
KERBEROS_RELEASE = re.compile(rb"krb5-(\d+\.\d+(?:\.\d+)?)")

RULE = "=" * 79


@dataclass(frozen=True)
class Unresolved:
    subject: str
    reason: str


@dataclass(frozen=True)
class Package:
    name: str
    version: str
    licence: str
    source: str | None
    licence_files: tuple[tuple[str, str], ...]
    bundled_libraries: tuple[Path, ...]


def load_manifest() -> dict[str, Any]:
    manifest: dict[str, Any] = json.loads(MANIFEST.read_text(encoding="utf-8"))
    return manifest


def list_licence_ids(expression: str) -> list[str]:
    return [
        token for token in re.findall(r"[A-Za-z0-9.+_-]+", expression) if token not in SPDX_OPERATOR
    ]


def read_licence_text(licence_id: str) -> str:
    return (LICENCE_TEXTS / f"{licence_id}.txt").read_text(encoding="utf-8").strip()


def read_recorded_text(entry: dict[str, str]) -> str:
    if "file" in entry:
        return (LICENCE_TEXTS / entry["file"]).read_text(encoding="utf-8").strip()
    return read_licence_text(entry["licence"]).replace(MIT_HOLDER, entry["copyright"])


def _normalise(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def _licence_of(distribution: Distribution) -> str:
    metadata = distribution.metadata
    expression = metadata.get("License-Expression")
    if expression:
        return str(expression)
    declared = metadata.get("License")
    if declared and "\n" not in declared.strip():
        return str(declared).strip()
    classifiers = [
        classifier.split(" :: ")[-1]
        for classifier in metadata.get_all("Classifier") or []
        if classifier.startswith("License ::")
    ]
    if classifiers:
        return ", ".join(classifiers)
    if not declared:
        return "not declared"
    # A full licence text in License is not shown, but the LGPL section must still find it.
    named = sorted(set(LGPL_NAME.findall(declared)))
    if named:
        return f"{', '.join(named)}, see the licence files below"
    if LGPL.search(declared):
        return "LGPL, see the licence files below"
    return "see the licence files below"


def _source_of(distribution: Distribution) -> str | None:
    urls: dict[str, str] = {}
    for entry in distribution.metadata.get_all("Project-URL") or []:
        label, _, url = entry.partition(",")
        urls[_normalise(label)] = url.strip()
    for label in ("source", "source-code", "code", "repository", "homepage"):
        if label in urls:
            return urls[label]
    home = distribution.metadata.get("Home-page")
    return str(home) if home else None


def _in_dist_info(path: PackagePath) -> bool:
    return any(part.endswith(".dist-info") for part in path.parts[:-1])


def _licence_files(distribution: Distribution) -> tuple[tuple[str, str], ...]:
    found = [
        Path(str(distribution.locate_file(path)))
        for path in sorted(distribution.files or [], key=str)
        if _in_dist_info(path) and ("licenses" in path.parts or LICENCE_FILE.match(path.name))
    ]
    return tuple(
        (file.name, file.read_bytes().decode("utf-8", errors="replace").strip())
        for file in found
        if file.is_file()
    )


def _bundled_libraries(distribution: Distribution) -> tuple[Path, ...]:
    return tuple(
        sorted(
            (
                Path(str(distribution.locate_file(path)))
                for path in distribution.files or []
                if len(path.parts) > 1
                and (path.parts[-2].endswith(".libs") or path.parts[-2] == ".dylibs")
                and BUNDLED_LIBRARY.search(path.name)
            ),
            key=lambda path: path.name,
        )
    )


def read_packages(found: Iterable[Distribution]) -> list[Package]:
    packages: dict[str, Package] = {}
    for distribution in found:
        name = _normalise(distribution.metadata["Name"])
        if name in packages or name.startswith(OWN_PREFIX):
            continue
        packages[name] = Package(
            name=name,
            version=distribution.version,
            licence=_licence_of(distribution),
            source=_source_of(distribution),
            licence_files=_licence_files(distribution),
            bundled_libraries=_bundled_libraries(distribution),
        )
    return [packages[name] for name in sorted(packages)]


def read_debian_packages() -> list[tuple[str, str]]:
    listing = subprocess.run(
        ["dpkg-query", "--show", "--showformat=${Package}\t${Version}\n"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    rows = (line.split("\t", 1) for line in listing.splitlines() if line.strip())
    return sorted((name, version) for name, version in rows)


def _heading(title: str) -> str:
    return f"{RULE}\n{title}\n{RULE}"


def _render_package(package: Package) -> str:
    lines = [f"--- {package.name} {package.version} ---", f"Licence: {package.licence}"]
    if package.source:
        lines.append(f"Source: {package.source}")
    for file_name, text in package.licence_files:
        lines += ["", f"[{file_name}]", text]
    return "\n".join(lines)


def _source_link(package: Package) -> str:
    template = SOURCE_AT_VERSION.get(package.name)
    if template is None:
        return f"https://pypi.org/project/{package.name}/{package.version}/#files"
    return template.format(version=package.version)


def _find_bundled_library(file_name: str) -> BundledLibrary | None:
    return next((library for library in BUNDLED_LIBRARIES if library.file.search(file_name)), None)


def _render_lgpl(packages: Sequence[Package], unresolved: list[Unresolved], texts: set[str]) -> str:
    blocks = []
    for package in packages:
        if not LGPL_3.search(package.licence):
            unresolved.append(
                Unresolved(
                    package.name,
                    f"LGPL package under {package.licence}, which has no recorded handling",
                )
            )
        texts.update({"LGPL-3.0-only", "GPL-3.0-only"})
        lines = [
            f"--- {package.name} {package.version} ({package.licence}) ---",
            f"Source at this version: {_source_link(package)}",
        ]
        if package.bundled_libraries:
            lines += ["", "Native libraries bundled in this package:"]
            kerberos = {
                match.group(1).decode()
                for library in package.bundled_libraries
                if (match := KERBEROS_RELEASE.search(library.read_bytes()))
            }
            for library in package.bundled_libraries:
                found = _find_bundled_library(library.name)
                if found is not None and "{krb5}" in found.licence and len(kerberos) != 1:
                    unresolved.append(
                        Unresolved(
                            f"{package.name}: {library.name}",
                            "no single Kerberos release found in the bundled libraries",
                        )
                    )
                    lines.append(f"  {library.name}: not recorded, see Unresolved")
                    continue
                if found is None:
                    unresolved.append(
                        Unresolved(
                            f"{package.name}: {library.name}",
                            "bundled library with no recorded licence",
                        )
                    )
                    lines.append(f"  {library.name}: not recorded, see Unresolved")
                    continue
                licence = found.licence.format(krb5=next(iter(kerberos), ""))
                texts.update(list_licence_ids(licence))
                lines.append(f"  {library.name}: {found.project}, {licence}")
        lines += ["", REPLACING.format(name=package.name)]
        blocks.append("\n".join(lines))
    return "\n\n".join(blocks)


def _render_inner_lgpl(
    packages: Sequence[Package], unresolved: list[Unresolved], texts: set[str]
) -> str:
    blocks = []
    by_name = {package.name: package for package in packages}
    for inner in INNER_LGPL_LIBRARIES:
        package = by_name.get(inner.package)
        files = [
            library
            for library in (package.bundled_libraries if package else ())
            if inner.file.search(library.name)
        ]
        if package is None or not files:
            continue
        versions = {
            match.group(1).decode()
            for library in files
            if (match := inner.version.search(library.read_bytes()))
        }
        if len(versions) != 1:
            unresolved.append(
                Unresolved(
                    f"{inner.package}: {inner.project}",
                    f"no single version found in {', '.join(file.name for file in files)}",
                )
            )
            continue
        version = versions.pop()
        texts.update(list_licence_ids(inner.licence))
        lines = [
            f"--- {inner.project} {version}, inside {package.name} {package.version} "
            f"({inner.licence}) ---",
            f"Source at this version: {inner.source.format(version=version)}",
            f"Files: {', '.join(file.name for file in files)}",
            "",
            inner.replacing.format(package_version=package.version),
        ]
        blocks.append("\n".join(lines))
    return "\n\n".join(blocks)


def _with_recorded_text(package: Package, entry: dict[str, str] | None) -> Package:
    if package.licence_files or entry is None or entry["version"] != package.version:
        return package
    label = f"{entry['licence']}, recorded from {entry['source']}"
    return dataclasses.replace(package, licence_files=((label, read_recorded_text(entry)),))


def _missing_licence_reason(package: Package, entry: dict[str, str] | None) -> str:
    if entry is not None:
        return f"ships no licence file; the recorded licence text is for {entry['version']}"
    return f"ships no licence file; declares {package.licence}"


def _render_debian(debian: Sequence[tuple[str, str]]) -> str:
    return (
        "The image's operating system holds the Debian packages below. Each package's\n"
        "copyright and licence text is in /usr/share/doc/<package>/copyright in this image.\n\n"
        + "\n".join(f"{name} {version}" for name, version in debian)
    )


def build_notices(
    packages: Sequence[Package],
    stdlib: Path,
    includes: Sequence[Path] = (),
    debian: Sequence[tuple[str, str]] | None = None,
) -> str:
    unresolved: list[Unresolved] = []
    recorded = load_manifest()["packages"]
    packages = [_with_recorded_text(package, recorded.get(package.name)) for package in packages]
    for package in packages:
        if not package.licence_files:
            unresolved.append(
                Unresolved(
                    f"{package.name} {package.version}",
                    _missing_licence_reason(package, recorded.get(package.name)),
                )
            )

    python = _python_licence(stdlib, unresolved)
    texts: set[str] = set()
    lgpl_packages = [package for package in packages if LGPL.search(package.licence)]
    lgpl = _render_lgpl(lgpl_packages, unresolved, texts)
    inner_lgpl = _render_inner_lgpl(packages, unresolved, texts)

    sections = [
        "Third-party notices\n\n"
        "This file lists the third-party software in this Python environment: the Python\n"
        "interpreter and every installed package, each with the licence files it ships.\n"
        "Packages and libraries under the LGPL are listed again with their source and how\n"
        "to replace them.",
        _heading("Python"),
        python,
        _heading(f"Python packages ({len(packages)})"),
        "\n\n".join(_render_package(package) for package in packages),
    ]
    if lgpl:
        sections += [_heading("Packages under the GNU LGPL"), lgpl]
    if inner_lgpl:
        sections += [_heading("Libraries under the GNU LGPL inside other packages"), inner_lgpl]
    for licence_id in sorted(texts):
        sections += [_heading(f"{licence_id} licence text"), read_licence_text(licence_id)]
    if debian is not None:
        sections += [_heading(f"Debian packages ({len(debian)})"), _render_debian(debian)]
    for include in includes:
        title, _, body = include.read_text(encoding="utf-8").strip().partition("\n")
        sections += [_heading(title), body.strip()]
    sections.append(_heading("Unresolved"))
    if unresolved:
        sections.append(
            "These components ship without a licence that could be read from them.\n\n"
            + "\n".join(f"- {item.subject}: {item.reason}" for item in unresolved)
        )
    else:
        sections.append("Nothing is unresolved.")
    return "\n\n".join(sections) + "\n"


def _python_licence(stdlib: Path, unresolved: list[Unresolved]) -> str:
    version = sys.version.split()[0]
    licence = stdlib / "LICENSE.txt"
    if not licence.is_file():
        unresolved.append(Unresolved(f"Python {version}", f"no LICENSE.txt in {stdlib.name}"))
        return f"Python {version}: its LICENSE.txt was not found."
    text = licence.read_text(encoding="utf-8", errors="replace").strip()
    return f"Python {version}, with the libraries its licence lists.\n\n{text}"


def main(argv: Sequence[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument(
        "--include",
        type=Path,
        action="append",
        default=[],
        help="another notices file to copy in full, such as the web interface's",
    )
    parser.add_argument(
        "--debian-packages",
        action="store_true",
        help="also list the Debian packages dpkg-query reports",
    )
    args = parser.parse_args(argv)
    notices = build_notices(
        read_packages(distributions()),
        Path(sysconfig.get_paths()["stdlib"]),
        args.include,
        read_debian_packages() if args.debian_packages else None,
    )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(notices, encoding="utf-8")


if __name__ == "__main__":
    main()
