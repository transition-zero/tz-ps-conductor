"""Write THIRD_PARTY_NOTICES.txt for the Python environment this script runs in.

Run it with the shipped environment's own Python, after everything is installed, so the
notices match what ships. It replaces the output file each time.

Usage:
    python -I ci_scripts/write_third_party_notices.py --output THIRD_PARTY_NOTICES.txt \\
        [--include frontend/dist/THIRD_PARTY_NOTICES.txt]
"""

from __future__ import annotations

import argparse
import re
import sys
import sysconfig
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from importlib.metadata import Distribution, PackagePath, distributions
from pathlib import Path

LICENCE_TEXTS = Path(__file__).resolve().parent / "licence_texts"

# This repository's own distributions, which LICENSE and NOTICE cover.
OWN_PREFIX = "tz-ps-"

LICENCE_FILE = re.compile(r"^(licen[cs]e|copying|notice|copyright|authors)", re.IGNORECASE)
LGPL = re.compile(r"LGPL|Lesser General Public", re.IGNORECASE)
LGPL_3 = re.compile(r"LGPL-3\.0|LGPLv3", re.IGNORECASE)
LGPL_NAME = re.compile(r"LGPL-\d\.\d(?:-only|-or-later|\+)?|LGPLv\d\+?", re.IGNORECASE)

# Where the source of an LGPL package's exact version is, when PyPI holds no sdist for it.
SOURCE_AT_VERSION = {
    "psycopg": "https://github.com/psycopg/psycopg/tree/{version}",
    "psycopg-binary": "https://github.com/psycopg/psycopg/tree/{version}",
}

# The native libraries psycopg-binary's wheels bundle, keyed by the name before the
# first `-` or `.`. A library missing here is listed as unresolved.
BUNDLED_LIBRARY_LICENCES = {
    "libpq": "PostgreSQL (PostgreSQL client library)",
    "libssl": "Apache-2.0 (OpenSSL 3)",
    "libcrypto": "Apache-2.0 (OpenSSL 3)",
    "libgssapi_krb5": "MIT (MIT Kerberos)",
    "libkrb5": "MIT (MIT Kerberos)",
    "libk5crypto": "MIT (MIT Kerberos)",
    "libkrb5support": "MIT (MIT Kerberos)",
    "libcom_err": "MIT (com_err)",
    "libldap": "OLDAP-2.8 (OpenLDAP)",
    "liblber": "OLDAP-2.8 (OpenLDAP)",
    "libsasl2": "BSD-Attribution-HPND-disclaimer (Cyrus SASL)",
    "libkeyutils": "LGPL-2.1-or-later (keyutils)",
    "libcrypt": "LGPL-2.1-or-later (libxcrypt)",
    "libpcre": "BSD-3-Clause (PCRE)",
    "libselinux": "Public domain (SELinux userspace)",
}

BUNDLED_LIBRARY = re.compile(r"\.(so|dylib|dll)\b")

REPLACING = """\
{name} is installed as its own unmodified package in this Python environment, and
Conductor loads it through Python's normal import system. To use a modified version,
install it into the same environment with that environment's Python, for example:

    <python> -m pip install --force-reinstall --no-deps <your build of {name}>

where <python> is the Python that runs Conductor: `python` in the Docker image, and
`payload/python/bin/python3` (`payload\\python\\python.exe` on Windows) in the desktop
app's resources folder."""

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
    bundled_libraries: tuple[str, ...]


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


def _bundled_libraries(distribution: Distribution) -> tuple[str, ...]:
    return tuple(
        sorted(
            path.name
            for path in distribution.files or []
            if len(path.parts) > 1
            and (path.parts[-2].endswith(".libs") or path.parts[-2] == ".dylibs")
            and BUNDLED_LIBRARY.search(path.name)
        )
    )


def _library_key(file_name: str) -> str:
    return re.split(r"[-.]", file_name, maxsplit=1)[0]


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


def _render_lgpl(packages: Sequence[Package], unresolved: list[Unresolved]) -> tuple[str, set[str]]:
    texts = {"LGPL-3.0", "GPL-3.0"}
    blocks = []
    for package in packages:
        if not LGPL_3.search(package.licence):
            unresolved.append(
                Unresolved(
                    package.name,
                    f"LGPL package under {package.licence}, which has no recorded handling",
                )
            )
        lines = [
            f"--- {package.name} {package.version} ({package.licence}) ---",
            f"Source at this version: {_source_link(package)}",
        ]
        if package.bundled_libraries:
            lines += ["", "Native libraries bundled in this package:"]
            for library in package.bundled_libraries:
                licence = BUNDLED_LIBRARY_LICENCES.get(_library_key(library))
                if licence is None:
                    unresolved.append(
                        Unresolved(
                            f"{package.name}: {library}", "bundled library with no recorded licence"
                        )
                    )
                    licence = "not recorded, see Unresolved"
                elif licence.startswith("LGPL-2.1"):
                    texts.add("LGPL-2.1")
                lines.append(f"  {library}: {licence}")
        lines += ["", REPLACING.format(name=package.name)]
        blocks.append("\n".join(lines))
    return "\n\n".join(blocks), texts


def _python_licence(stdlib: Path, unresolved: list[Unresolved]) -> str:
    version = sys.version.split()[0]
    licence = stdlib / "LICENSE.txt"
    if not licence.is_file():
        unresolved.append(Unresolved(f"Python {version}", f"no LICENSE.txt in {stdlib.name}"))
        return f"Python {version}: its LICENSE.txt was not found."
    text = licence.read_text(encoding="utf-8", errors="replace").strip()
    return f"Python {version}, with the libraries its licence lists.\n\n{text}"


def build_notices(packages: Sequence[Package], stdlib: Path, includes: Sequence[Path] = ()) -> str:
    unresolved: list[Unresolved] = []
    for package in packages:
        if not package.licence_files:
            unresolved.append(
                Unresolved(
                    f"{package.name} {package.version}",
                    f"ships no licence file; declares {package.licence}",
                )
            )

    python = _python_licence(stdlib, unresolved)
    lgpl_packages = [package for package in packages if LGPL.search(package.licence)]
    lgpl, texts = _render_lgpl(lgpl_packages, unresolved)

    sections = [
        "Third-party notices\n\n"
        "This file lists the third-party software in this Python environment: the Python\n"
        "interpreter and every installed package, each with the licence files it ships.\n"
        "Packages under the LGPL are listed again with their source and how to replace them.",
        _heading("Python"),
        python,
        _heading(f"Python packages ({len(packages)})"),
        "\n\n".join(_render_package(package) for package in packages),
    ]
    if lgpl_packages:
        sections += [_heading("Packages under the GNU LGPL"), lgpl]
        for text in sorted(texts):
            sections += [
                _heading(f"{text} licence text"),
                (LICENCE_TEXTS / f"{text}.txt").read_text(encoding="utf-8").strip(),
            ]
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
    args = parser.parse_args(argv)
    notices = build_notices(
        read_packages(distributions()),
        Path(sysconfig.get_paths()["stdlib"]),
        args.include,
    )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(notices, encoding="utf-8")


if __name__ == "__main__":
    main()
