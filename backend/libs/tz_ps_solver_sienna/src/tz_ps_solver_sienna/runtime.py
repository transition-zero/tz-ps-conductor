"""Where the Sienna runtime is on this machine, judged from files alone, without starting
Julia."""

from __future__ import annotations

import hashlib
import os
import shutil
import sys
import tomllib
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Final

MINIMUM_SOLVE_MEMORY_LIMIT_BYTES: Final = 3 * 1024**3
"""3 GiB. The runtime inherits the solve process's limit, and on macOS it did not start with
its sysimage at 2 GiB, started at 2.5 GiB, and without the sysimage hung at 2 GiB."""

PROJECT: Final = Path(__file__).resolve().parents[4] / "runtimes" / "sienna"
"""The Julia project in the checkout. The Sienna packages are installed from a checkout
only, so the project is always there."""

_SLUG_CHARACTERS: Final = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
_SLUG_LENGTH: Final = 5
_CRC32C_POLYNOMIAL: Final = 0x82F63B78


def _build_crc32c_table() -> tuple[int, ...]:
    table = []
    for byte in range(256):
        crc = byte
        for _ in range(8):
            crc = (crc >> 1) ^ _CRC32C_POLYNOMIAL if crc & 1 else crc >> 1
        table.append(crc)
    return tuple(table)


_CRC32C_TABLE: Final = _build_crc32c_table()


def _calculate_crc32c(data: bytes, crc: int = 0) -> int:
    crc ^= 0xFFFFFFFF
    for byte in data:
        crc = _CRC32C_TABLE[(crc ^ byte) & 0xFF] ^ (crc >> 8)
    return crc ^ 0xFFFFFFFF


def encode_version_slug(package_uuid: str, tree_hash: str) -> str:
    """The directory Pkg installs a package in under ``<depot>/packages/<name>/``: Julia's
    ``Base.encode_version_slug``, CRC-32C over the UUID's 16 bytes in little-endian order and then
    the tree hash's 20 bytes, written as five base-62 characters."""
    crc = _calculate_crc32c(uuid.UUID(package_uuid).int.to_bytes(16, "little"))
    crc = _calculate_crc32c(bytes.fromhex(tree_hash), crc)
    characters = []
    for _ in range(_SLUG_LENGTH):
        crc, digit = divmod(crc, len(_SLUG_CHARACTERS))
        characters.append(_SLUG_CHARACTERS[digit])
    return "".join(characters)


def _list_package_directories(manifest: Path) -> list[tuple[str, str]]:
    """A package with no tree hash is a standard library or the project itself, which Pkg
    does not install in a depot."""
    with manifest.open("rb") as file:
        deps: dict[str, list[dict[str, str]]] = tomllib.load(file)["deps"]
    return [
        (name, encode_version_slug(entry["uuid"], entry["git-tree-sha1"]))
        for name, entries in deps.items()
        for entry in entries
        if "git-tree-sha1" in entry
    ]


def is_instantiated(manifest: Path, depots: Sequence[Path]) -> bool:
    """Not checked: the binary artefacts that a ``_jll`` package downloads."""
    return all(
        any((depot / "packages" / name / slug).is_dir() for depot in depots)
        for name, slug in _list_package_directories(manifest)
    )


def hash_manifest(project: Path) -> str:
    return hashlib.sha256((project / "Manifest.toml").read_bytes()).hexdigest()


def _build_sysimage_extension() -> str:
    if sys.platform == "darwin":
        return "dylib"
    if sys.platform == "win32":
        return "dll"
    return "so"


def _build_executable_name(name: str) -> str:
    return f"{name}.exe" if sys.platform == "win32" else name


@dataclass(frozen=True)
class RuntimeLayout:
    """What ``tz-ps-composer provision sienna`` installs under one directory."""

    home: Path

    @classmethod
    def build_for_user_home(cls, user_home: Path) -> RuntimeLayout:
        return cls(user_home / "tz-ps-composer" / "runtimes" / "sienna")

    @property
    def juliaup_directory(self) -> Path:
        return self.home / "juliaup" / "bin"

    @property
    def juliaup(self) -> Path:
        return self.juliaup_directory / _build_executable_name("juliaup")

    @property
    def juliaup_depot(self) -> Path:
        return self.home / "juliaup-depot"

    @property
    def julia_directory(self) -> Path:
        return self.home / "julia"

    @property
    def depot(self) -> Path:
        return self.home / "depot"

    @property
    def sysimage(self) -> Path:
        return self.home / "sysimage" / f"sienna.{_build_sysimage_extension()}"

    @property
    def sysimage_stamp(self) -> Path:
        """Holds the SHA-256 of the manifest the sysimage was built from."""
        return self.home / "sysimage" / "manifest.sha256"

    def build_julia_path(self, version: str) -> Path:
        return self.julia_directory / f"julia-{version}" / "bin" / _build_executable_name("julia")


@dataclass(frozen=True)
class Runtime:
    julia: Path
    project: Path
    depot: Path | None = None
    """``None`` keeps the depots the caller's own ``JULIA_DEPOT_PATH`` names."""
    sysimage: Path | None = None

    def build_command(self, run_directory: Path, *, heap_size_hint_bytes: int | None) -> list[str]:
        """``--compiled-modules=existing`` and ``--pkgimages=existing`` stop Julia
        precompiling, which would start child processes and write to the depot."""
        sysimage = [] if self.sysimage is None else [f"--sysimage={self.sysimage}"]
        hint = [] if heap_size_hint_bytes is None else [f"--heap-size-hint={heap_size_hint_bytes}"]
        return [
            str(self.julia),
            "--startup-file=no",
            f"--project={self.project}",
            *sysimage,
            "--compiled-modules=existing",
            "--pkgimages=existing",
            *hint,
            str(self.project / "solve.jl"),
            str(run_directory),
        ]

    def build_environment(self, environment: Mapping[str, str]) -> dict[str, str]:
        if self.depot is None:
            return dict(environment)
        return {**environment, "JULIA_DEPOT_PATH": str(self.depot)}


def find_runtime(
    layout: RuntimeLayout,
    project: Path,
    julia_version: str,
    *,
    path: str,
    depot_path: str | None = None,
    user_home: Path | None = None,
) -> Runtime | None:
    """The provisioned runtime under ``layout`` if it is whole, else a ``julia`` on ``path``
    with the project instantiated in a depot that ``depot_path`` names, as
    ``JULIA_DEPOT_PATH`` does, else None."""
    return _find_provisioned(layout, project, julia_version) or _find_on_the_path(
        project, path, depot_path, user_home or Path.home()
    )


def _find_provisioned(layout: RuntimeLayout, project: Path, julia_version: str) -> Runtime | None:
    julia = layout.build_julia_path(julia_version)
    if not (_is_executable(julia) and layout.sysimage.is_file()):
        return None
    if not _holds(layout.sysimage_stamp, hash_manifest(project)):
        return None
    if not is_instantiated(project / "Manifest.toml", [layout.depot]):
        return None
    return Runtime(julia, project, layout.depot, layout.sysimage)


def _find_on_the_path(
    project: Path, path: str, depot_path: str | None, user_home: Path
) -> Runtime | None:
    found = shutil.which("julia", path=path) if path else None
    if found is None:
        return None
    if not is_instantiated(project / "Manifest.toml", _list_depots(depot_path, user_home)):
        return None
    return Runtime(Path(found), project)


def _list_depots(depot_path: str | None, user_home: Path) -> list[Path]:
    """An empty entry in ``JULIA_DEPOT_PATH`` stands for Julia's default depot."""
    entries = (depot_path or "").split(os.pathsep)
    named = [Path(entry) for entry in entries if entry]
    if not named or "" in entries:
        named.append(user_home / ".julia")
    return named


def _is_executable(path: Path) -> bool:
    return path.is_file() and os.access(path, os.X_OK)


def _holds(path: Path, text: str) -> bool:
    try:
        return path.read_text(encoding="utf-8").strip() == text
    except FileNotFoundError:
        return False
