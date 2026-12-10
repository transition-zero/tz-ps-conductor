"""Write and check the CycloneDX SBOMs a release publishes.

    python ci_scripts/sbom.py wheel --version VERSION --output FILE
    python -I ci_scripts/sbom.py installer --version VERSION --output FILE [--output FILE ...]
    python ci_scripts/sbom.py check FILE...

`installer` lists what the running interpreter has installed, so run it with the
desktop payload's own Python. `check` fails when a wheel or an installer among FILE has
no `<name>.cdx.json` beside it, or when that SBOM breaks the rules `wheel` and `installer`
apply.
"""

from __future__ import annotations

import argparse
import json
import platform
import re
import shutil
import subprocess
import sys
import uuid
from collections.abc import Iterable, Sequence
from datetime import UTC, datetime
from importlib.metadata import distributions
from pathlib import Path
from typing import Any
from urllib.parse import quote

BACKEND = Path(__file__).resolve().parents[1]
REPOSITORY = BACKEND.parent

SUFFIX = ".cdx.json"
SHIPPED = (".whl", ".exe", ".dmg", ".AppImage")
SPEC_VERSION = "1.5"

# This repository's own distributions, which the SBOM's own component stands for.
OWN_PREFIX = "tz-ps-"
# How pnpm names a workspace package it did not fetch from the registry.
LOCAL_VERSION = re.compile(r"^(file|link|workspace):")

# The TZ-HiGHS wheels come from its GitHub release, not from PyPI, and replace the
# upstream package named here. Their local version label names the HiGHS release they
# are built from, as in 1.0.0+highs1.16.0.
TZ_HIGHS = {"tz-highspy": "highspy", "tz-highspy-extras": "highspy-extras"}
TZ_HIGHS_VERSION = re.compile(r"^[^+]+\+highs(\d+(?:\.\d+)*)$")
TZ_HIGHS_SOURCE = "https://github.com/transition-zero/TZ-HiGHS"

Component = dict[str, Any]


class SbomError(Exception):
    pass


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("wheel", "installer"):
        command = commands.add_parser(name)
        command.add_argument("--version", required=True)
        command.add_argument("--output", type=Path, action="append", required=True)
    commands.add_parser("check").add_argument("files", nargs="*", type=Path)
    args = parser.parse_args(argv)

    try:
        if args.command == "check":
            check(args.files)
            return 0
        if args.command == "wheel":
            bom = sbom("tz-ps-conductor", args.version, wheel_components())
        else:
            bom = sbom("tz-ps-conductor-desktop", args.version, installer_components())
    except SbomError as error:
        print(f"::error::{error}", file=sys.stderr)
        return 1
    for output in args.output:
        output.write_text(json.dumps(bom, indent=2) + "\n", encoding="utf-8")
    return 0


def wheel_components() -> list[Component]:
    return [*components_of("uv export", uv_export()), *components_of("pnpm sbom", npm("frontend"))]


def installer_components() -> list[Component]:
    return [
        *installed(),
        *components_of("pnpm sbom", npm("frontend")),
        *components_of("pnpm sbom", npm("desktop")),
        component("pkg:generic", "cpython", platform.python_version()),
        component("pkg:npm", "electron", electron_version()),
    ]


def uv_export() -> str:
    released = run(
        sys.executable,
        "-I",
        str(BACKEND / "ci_scripts" / "generate_release_manifest.py"),
        "--list-released",
    )
    packages = [f"--package={name}" for name in released.split()]
    return run(
        "uv",
        "export",
        "--locked",
        "--no-dev",
        "--no-emit-workspace",
        *packages,
        "--extra",
        "postgresql",
        "--format",
        "cyclonedx1.5",
        "--preview-features",
        "sbom-export",
        cwd=BACKEND,
    )


def npm(project: str) -> str:
    return run(
        "pnpm",
        "--dir",
        str(REPOSITORY / project),
        "sbom",
        "--sbom-format",
        "cyclonedx",
        "--sbom-spec-version",
        SPEC_VERSION,
        "--prod",
    )


def electron_version() -> str:
    manifest = REPOSITORY / "desktop" / "node_modules" / "electron" / "package.json"
    try:
        version: str = json.loads(manifest.read_text(encoding="utf-8"))["version"]
    except (OSError, KeyError, ValueError) as error:
        raise SbomError(f"cannot read Electron's version from {manifest}: {error}") from error
    return version


def run(*command: str, cwd: Path | None = None) -> str:
    # shutil.which finds pnpm.cmd on Windows, which a bare "pnpm" does not.
    executable = shutil.which(command[0]) or command[0]
    completed = subprocess.run(
        [executable, *command[1:]],
        cwd=cwd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    if completed.returncode != 0:
        raise SbomError(
            f"{' '.join(command[:2])} exited {completed.returncode}: {completed.stderr.strip()}"
        )
    return completed.stdout


def components_of(source: str, text: str) -> list[Component]:
    try:
        bom = json.loads(text)
    except ValueError as error:
        raise SbomError(f"{source} did not write JSON: {error}") from error
    if not isinstance(bom, dict) or bom.get("bomFormat") != "CycloneDX":
        raise SbomError(f"{source} did not write a CycloneDX SBOM")
    found = [
        {key: entry[key] for key in ("type", "group", "name", "version", "purl") if key in entry}
        for entry in bom.get("components", [])
        if not LOCAL_VERSION.match(str(entry.get("version", "")))
    ]
    if not found:
        raise SbomError(f"{source} listed no components")
    return found


def installed() -> list[Component]:
    found = []
    for distribution in distributions():
        name = re.sub(r"[-_.]+", "-", distribution.metadata["Name"]).lower()
        if name in TZ_HIGHS:
            found.append(tz_highs(name, distribution.version))
        elif not name.startswith(OWN_PREFIX):
            found.append(component("pkg:pypi", name, distribution.version))
    return found


def tz_highs(name: str, version: str) -> Component:
    match = TZ_HIGHS_VERSION.match(version)
    if match is None:
        raise SbomError(f"{name} {version} does not name the HiGHS release it is built from")
    upstream = component("pkg:pypi", TZ_HIGHS[name], match.group(1))
    return {
        **component("pkg:generic/transition-zero", name, version),
        "supplier": {"name": "TransitionZero"},
        "externalReferences": [{"type": "vcs", "url": TZ_HIGHS_SOURCE}],
        # Dependency-Track matches HiGHS advisories against the nested component. It does
        # not read pedigree, which records the same release as what TZ-HiGHS derives from.
        "components": [{**upstream, "bom-ref": f"{upstream['purl']}#{name}"}],
        "pedigree": {"ancestors": [upstream]},
    }


def component(purl_type: str, name: str, version: str) -> Component:
    return {
        "type": "library",
        "name": name,
        "version": version,
        "purl": f"{purl_type}/{name}@{quote(version, safe='')}",
    }


def sbom(name: str, version: str, components: Iterable[Component]) -> dict[str, object]:
    listed = sorted({entry.get("purl", ""): entry for entry in components}.items())
    unnamed = [entry["name"] for ref, entry in listed if not ref or not entry.get("version")]
    if unnamed:
        raise SbomError(f"these components have no version or purl: {', '.join(unnamed)}")
    return {
        "bomFormat": "CycloneDX",
        "specVersion": SPEC_VERSION,
        "serialNumber": f"urn:uuid:{uuid.uuid4()}",
        "version": 1,
        "metadata": {
            "timestamp": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "component": {"type": "application", "name": name, "version": version},
        },
        "components": [{**entry, "bom-ref": ref} for ref, entry in listed],
    }


def check(files: Sequence[Path]) -> None:
    by_name = {file.name: file for file in files}
    shipped = [file for file in files if file.name.endswith(SHIPPED)]
    problems = [] if shipped else ["no wheel or installer was given to check"]
    for file in shipped:
        bom_file = by_name.get(file.name + SUFFIX)
        if bom_file is None:
            problems.append(f"{file.name} has no {file.name}{SUFFIX}")
            continue
        try:
            listed = components_of(bom_file.name, bom_file.read_text(encoding="utf-8"))
            sbom(file.name, "", listed)
        except SbomError as error:
            problems.append(f"{bom_file.name}: {error}")
    if problems:
        raise SbomError("; ".join(problems))


if __name__ == "__main__":
    sys.exit(main())
