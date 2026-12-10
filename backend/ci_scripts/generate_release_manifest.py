"""Generate the release project the published ``tz-ps-conductor`` wheel is built from.

Folds every shipped workspace member's ``pyproject.toml`` into ``release/pyproject.toml``:
third-party dependencies with workspace references dropped and the member extras they
name folded in, the union of entry points and scripts, and every member's packages. It
carries no version; ``--stage`` stamps one into a copy beside the packages.

Usage:
    uv run python ci_scripts/generate_release_manifest.py
    uv run python ci_scripts/generate_release_manifest.py --check
    uv run python ci_scripts/generate_release_manifest.py --list-released
    uv run python ci_scripts/generate_release_manifest.py --validate-version X.Y.Z
    uv run python ci_scripts/generate_release_manifest.py --stage build/release --version X.Y.Z
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
import tomllib
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

BACKEND_DIR = Path(__file__).resolve().parent.parent
REPOSITORY_DIR = BACKEND_DIR.parent
MANIFEST = BACKEND_DIR / "release" / "pyproject.toml"

LICENCE = "Apache-2.0 AND MIT"
LICENCE_FILES = ("LICENSE", "NOTICE", "LICENSES/MIT.txt")
"""Paths from the repository root, which ``--stage`` keeps beside the packages.

``LICENSES/MIT.txt`` is PyPSA's licence, which must ship with the definitions copied from
PyPSA.
"""

DISTRIBUTION = "tz-ps-conductor"
DESCRIPTION = "Conductor: the app, its API, and the frameworks and solvers it ships with."
README = BACKEND_DIR / "release" / "README.md"
"""The page PyPI shows, which ``--stage`` keeps beside the packages. PyPI renders no path
that is relative to the repository, so every link and image in it is a whole URL."""

_REPOSITORY_URL = "https://github.com/transition-zero/tz-ps-conductor"
AUTHORS = [{"name": "TransitionZero", "email": "info@transitionzero.org"}]
KEYWORDS = [
    "energy",
    "energy-system-modelling",
    "power-systems",
    "pypsa",
    "optimisation",
]
CLASSIFIERS = [
    # A pre-release carries it too, so a release candidate uploads the metadata its
    # release will: PyPI refuses a classifier it does not know, and a release's upload
    # cannot be made again.
    "Development Status :: 5 - Production/Stable",
    "Intended Audience :: Science/Research",
    "Programming Language :: Python :: 3.13",
    "Programming Language :: Python :: 3.14",
    "Topic :: Scientific/Engineering",
]
URLS = {
    "Homepage": _REPOSITORY_URL,
    "Repository": _REPOSITORY_URL,
    "Documentation": f"{_REPOSITORY_URL}/wiki",
    "Issues": f"{_REPOSITORY_URL}/issues",
    "Discussions": f"{_REPOSITORY_URL}/discussions",
    "Releases": f"{_REPOSITORY_URL}/releases",
}
ROOT_DISTRIBUTION = "tz-ps-conductor-backend"
PUBLISHED_EXTRAS = ("postgresql",)
"""The root package's extras the wheel offers as its own; every other extra is folded in."""

_REQUIREMENT = re.compile(r"\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[([^\]]*)\])?")
_BARE_KEY = re.compile(r"[A-Za-z0-9_-]+")
_VERSION = re.compile(
    r"[0-9]+\.[0-9]+\.[0-9]+(?:\.dev[0-9]{8}|(?:rc|b)[0-9]+|\+[a-z0-9]+(?:\.[a-z0-9]+)*)?"
)
_HEADER = (
    "# GENERATED FILE -- DO NOT EDIT.\n"
    "# Folded from the workspace members by backend/ci_scripts/generate_release_manifest.py.\n"
    "# Regenerate with `make release-manifest`; CI runs `make release-manifest-check`.\n\n"
)


@dataclass(frozen=True)
class Member:
    directory: Path
    project: dict[str, Any]
    build: dict[str, Any]
    is_released: bool

    def paths(self, entries: Iterable[str]) -> list[str]:
        return [(self.directory / entry).as_posix() for entry in entries]


def _normalise(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def _parse(requirement: str) -> tuple[str, list[str]]:
    match = _REQUIREMENT.match(requirement)
    if match is None:
        raise ValueError(f"not a requirement: {requirement!r}")
    extras = match.group(2) or ""
    return _normalise(match.group(1)), [extra.strip() for extra in extras.split(",") if extra]


def _load(path: Path) -> dict[str, Any]:
    with path.open("rb") as file:
        return tomllib.load(file)


def read_members(backend: Path) -> dict[str, Member]:
    patterns = _load(backend / "pyproject.toml")["tool"]["uv"]["workspace"]["members"]
    directories = [backend] + sorted(
        path
        for pattern in patterns
        for path in backend.glob(pattern)
        if (path / "pyproject.toml").is_file()
    )
    members = {}
    for directory in directories:
        document = _load(directory / "pyproject.toml")
        tool = document.get("tool", {})
        build = tool.get("hatch", {}).get("build", {})
        is_released = tool.get("tz-ps-conductor", {}).get("released", True)
        project = document["project"]
        if not isinstance(is_released, bool):
            raise ValueError(f"{project['name']}: released must be true or false")
        members[_normalise(project["name"])] = Member(
            directory.relative_to(backend), project, build, is_released
        )
    return members


def _dependencies(members: dict[str, Member], shipped: list[Member]) -> list[str]:
    return _resolve(members, [req for member in shipped for req in member.project["dependencies"]])


def _optional_dependencies(members: dict[str, Member]) -> dict[str, list[str]]:
    extras = members[_normalise(ROOT_DISTRIBUTION)].project["optional-dependencies"]
    return {extra: _resolve(members, extras[extra]) for extra in PUBLISHED_EXTRAS}


def _resolve(members: dict[str, Member], requirements: list[str]) -> list[str]:
    """Third-party requirements only, with each workspace member's named extras folded in."""
    pending = list(requirements)
    folded: set[tuple[str, str]] = set()
    third_party: set[str] = set()
    while pending:
        requirement = pending.pop()
        name, extras = _parse(requirement)
        if name not in members:
            third_party.add(requirement.strip())
            continue
        for extra in extras:
            if (name, extra) not in folded:
                folded.add((name, extra))
                pending.extend(members[name].project["optional-dependencies"][extra])
    return sorted(third_party, key=lambda requirement: (_parse(requirement)[0], requirement))


def _merge(merged: dict[str, str], entries: dict[str, str], table: str) -> None:
    for name, target in entries.items():
        if merged.setdefault(name, target) != target:
            raise ValueError(f"{table}: {name!r} points at both {merged[name]!r} and {target!r}")


def _scripts(shipped: list[Member]) -> dict[str, str]:
    merged: dict[str, str] = {}
    for member in shipped:
        _merge(merged, member.project.get("scripts", {}), "scripts")
    return merged


def _entry_points(shipped: list[Member]) -> dict[str, dict[str, str]]:
    merged: dict[str, dict[str, str]] = {}
    for member in shipped:
        for group, entries in member.project.get("entry-points", {}).items():
            _merge(merged.setdefault(group, {}), entries, f"entry-points.{group}")
    return merged


def build_manifest(backend: Path) -> dict[str, Any]:
    members = read_members(backend)
    shipped = [member for member in members.values() if member.is_released]
    wheel = [path for m in shipped for path in m.paths(m.build["targets"]["wheel"]["packages"])]
    artifacts = [path for m in shipped for path in m.paths(m.build.get("artifacts", []))]
    root = _load(backend / "pyproject.toml")
    return {
        "build-system": root["build-system"],
        "project": {
            "name": DISTRIBUTION,
            "description": DESCRIPTION,
            "readme": README.name,
            "requires-python": root["project"]["requires-python"],
            "license": LICENCE,
            "license-files": list(LICENCE_FILES),
            "authors": AUTHORS,
            "keywords": KEYWORDS,
            "classifiers": CLASSIFIERS,
            "urls": URLS,
            "dependencies": _dependencies(members, shipped),
            "optional-dependencies": _optional_dependencies(members),
            "scripts": _scripts(shipped),
            "entry-points": _entry_points(shipped),
        },
        "tool": {
            "hatch": {"build": {"artifacts": artifacts, "targets": {"wheel": {"packages": wheel}}}}
        },
    }


def _key(key: str) -> str:
    return key if _BARE_KEY.fullmatch(key) else json.dumps(key)


def _item(item: str | dict[str, str]) -> str:
    if isinstance(item, str):
        return json.dumps(item)
    return "{ " + ", ".join(f"{_key(k)} = {json.dumps(v)}" for k, v in item.items()) + " }"


def _value(value: str | list[str] | list[dict[str, str]]) -> str:
    if isinstance(value, str):
        return json.dumps(value)
    return "[\n" + "".join(f"    {_item(item)},\n" for item in value) + "]"


def _table(path: tuple[str, ...], table: dict[str, Any]) -> Iterator[str]:
    values = {key: value for key, value in table.items() if not isinstance(value, dict)}
    if values:
        yield f"[{'.'.join(_key(part) for part in path)}]"
        yield from (f"{_key(key)} = {_value(value)}" for key, value in values.items())
        yield ""
    for key, value in table.items():
        if isinstance(value, dict):
            yield from _table((*path, key), value)


def render(manifest: dict[str, Any]) -> str:
    return _HEADER + "\n".join(_table((), manifest)).rstrip("\n") + "\n"


def check(generated: str) -> int:
    current = MANIFEST.read_text(encoding="utf-8") if MANIFEST.exists() else ""
    if current != generated:
        print(f"{MANIFEST} is out of date with the workspace; run `make release-manifest`.")
        return 1
    print(f"{MANIFEST} is up to date.")
    return 0


def stage(destination: Path, version: str) -> None:
    manifest = _load(MANIFEST)
    project = manifest["project"]
    manifest["project"] = {"name": project.pop("name"), "version": version, **project}
    if destination.exists() and (not destination.is_dir() or any(destination.iterdir())):
        raise FileExistsError(f"stage destination is not empty: {destination}")
    destination.mkdir(parents=True, exist_ok=True)
    (destination / "pyproject.toml").write_text(render(manifest), encoding="utf-8")
    shutil.copy(README, destination / README.name)
    for name in LICENCE_FILES:
        (destination / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(REPOSITORY_DIR / name, destination / name)
    for package in manifest["tool"]["hatch"]["build"]["targets"]["wheel"]["packages"]:
        shutil.copytree(
            BACKEND_DIR / package,
            destination / package,
            ignore=shutil.ignore_patterns("__pycache__", "*.pyc"),
            dirs_exist_ok=True,
        )


def _release_version(version: str) -> str:
    if _VERSION.fullmatch(version) is None:
        raise argparse.ArgumentTypeError(
            f"{version!r} is not X.Y.Z, X.Y.ZrcN, X.Y.ZbN, X.Y.Z.devYYYYMMDD or X.Y.Z+<local>,"
            " e.g. 0.1.1.dev20261005"
        )
    return version


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Generate the release manifest.")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="fail if the manifest is stale")
    mode.add_argument(
        "--list-released", action="store_true", help="print each distribution the wheel holds"
    )
    mode.add_argument("--stage", type=Path, metavar="DIR", help="stage the release project")
    mode.add_argument(
        "--validate-version", type=_release_version, metavar="VERSION", help="check a version"
    )
    parser.add_argument(
        "--version", type=_release_version, help="the version --stage stamps into the manifest"
    )
    args = parser.parse_args(argv)

    if args.validate_version is not None:
        return 0

    if args.list_released:
        members = read_members(BACKEND_DIR)
        print("\n".join(name for name, member in members.items() if member.is_released))
        return 0

    if args.stage is not None:
        if args.version is None:
            parser.error("--stage needs --version")
        stage(args.stage, args.version)
        print(f"staged {DISTRIBUTION} {args.version} in {args.stage}")
        return 0

    generated = render(build_manifest(BACKEND_DIR))
    if args.check:
        return check(generated)
    MANIFEST.parent.mkdir(parents=True, exist_ok=True)
    MANIFEST.write_text(generated, encoding="utf-8")
    print(f"wrote {MANIFEST}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
