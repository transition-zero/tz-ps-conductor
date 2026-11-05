"""Where the Sienna runtime is on this machine, judged from files alone, without starting
Julia."""

from __future__ import annotations

import os
import shutil
import tomllib
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path, PurePath
from typing import Final

MINIMUM_SOLVE_MEMORY_LIMIT_BYTES: Final = 3 * 1024**3
"""3 GiB: the least memory the runtime is given, as a container's limit or as the solve
process's limit that a subprocess inherits. c_sys5 peaked at about 2.15 GiB in the runtime
image."""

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


@dataclass(frozen=True)
class Runtime:
    julia: PurePath
    project: PurePath

    def build_command(
        self, run_directory: PurePath, *, heap_size_hint_bytes: int | None
    ) -> list[str]:
        """``--compiled-modules=existing`` and ``--pkgimages=existing`` stop Julia
        precompiling, which would start child processes and write to the depot."""
        hint = [] if heap_size_hint_bytes is None else [f"--heap-size-hint={heap_size_hint_bytes}"]
        return [
            str(self.julia),
            "--startup-file=no",
            f"--project={self.project}",
            "--compiled-modules=existing",
            "--pkgimages=existing",
            *hint,
            str(self.project / "solve.jl"),
            str(run_directory),
        ]


def find_runtime(
    project: Path,
    *,
    path: str,
    depot_path: str | None = None,
    user_home: Path | None = None,
) -> Runtime | None:
    """A ``julia`` on ``path`` with the project instantiated in a depot that ``depot_path``
    names, as ``JULIA_DEPOT_PATH`` does, else None. The Sienna image is this case."""
    return _find_on_the_path(project, path, depot_path, user_home or Path.home())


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
