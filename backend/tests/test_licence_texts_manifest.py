from __future__ import annotations

import hashlib
import json
import re
import tomllib
from pathlib import Path
from typing import Any

import pytest
from tz_ps_testing.paths import BACKEND, REPOSITORY

LICENCE_TEXTS = BACKEND / "ci_scripts" / "licence_texts"
SPDX_OPERATOR = {"AND", "OR", "WITH"}


def _manifest() -> dict[str, Any]:
    manifest: dict[str, Any] = json.loads((LICENCE_TEXTS / "manifest.json").read_text("utf-8"))
    return manifest


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()


def _locked_python_version(name: str) -> str:
    lock = tomllib.loads((BACKEND / "uv.lock").read_text("utf-8"))
    return next(str(package["version"]) for package in lock["package"] if package["name"] == name)


def _is_locked_npm_version(lock: Path, name: str, version: str) -> bool:
    pattern = rf"^  {re.escape(name)}@{re.escape(version)}:"
    return re.search(pattern, lock.read_text("utf-8"), re.MULTILINE) is not None


def _desktop_dev_dependency(name: str) -> str:
    package = json.loads((REPOSITORY / "desktop" / "package.json").read_text("utf-8"))
    return str(package["devDependencies"][name])


def _named_licences(manifest: dict[str, Any]) -> list[str]:
    entries = [
        *manifest["packages"].values(),
        *manifest["native"],
        *manifest["duckdb_extensions"].values(),
        *manifest["appimage"]["components"],
    ]
    entries += [include for entry in list(entries) for include in entry.get("includes", [])]
    return [entry["licence"] for entry in entries]


def test_each_text_file_matches_its_recorded_digest() -> None:
    # Arrange
    manifest = _manifest()
    recorded = {f"{licence_id}.txt": entry for licence_id, entry in manifest["texts"].items()}
    recorded |= {entry["file"]: entry for entry in manifest["packages"].values() if "file" in entry}

    # Act
    on_disk = {
        path.relative_to(LICENCE_TEXTS).as_posix(): _sha256(path)
        for path in LICENCE_TEXTS.rglob("*.txt")
    }

    # Assert
    assert on_disk == {file: entry["sha256"] for file, entry in recorded.items()}


def test_each_licence_the_manifest_names_has_a_text() -> None:
    # Arrange
    manifest = _manifest()

    # Act
    ids = {
        token
        for expression in _named_licences(manifest)
        for token in re.findall(r"[A-Za-z0-9.+_-]+", expression)
        if token not in SPDX_OPERATOR
    }

    # Assert
    assert ids - set(manifest["texts"]) == set()


@pytest.mark.parametrize(
    ("name", "lock"),
    [
        ("antlr4-python3-runtime", None),
        ("lazy-val", REPOSITORY / "desktop" / "pnpm-lock.yaml"),
        ("react-remove-scroll-bar", REPOSITORY / "frontend" / "pnpm-lock.yaml"),
    ],
)
def test_a_recorded_package_text_is_for_the_locked_version(name: str, lock: Path | None) -> None:
    # Arrange
    version = _manifest()["packages"][name]["version"]

    # Act
    if lock is None:
        is_locked = _locked_python_version(name) == version
    else:
        is_locked = _is_locked_npm_version(lock, name, version)

    # Assert
    assert is_locked, f"the manifest records {name} {version}; record the locked version's text"


def test_the_desktop_entries_are_for_the_pinned_electron_and_electron_builder() -> None:
    # Arrange
    manifest = _manifest()

    # Act
    recorded = (manifest["electron"]["version"], manifest["appimage"]["electron_builder"])

    # Assert
    assert recorded == (
        _desktop_dev_dependency("electron"),
        _desktop_dev_dependency("electron-builder"),
    )


def test_each_gpl_or_lgpl_appimage_component_links_the_sources_of_this_electron_builder() -> None:
    # Arrange
    appimage = _manifest()["appimage"]
    release = (
        "https://github.com/transition-zero/tz-ps-conductor/releases/tag/"
        f"appimage-sources-eb{appimage['electron_builder']}"
    )

    # Act
    sources = {
        component["name"]: component["source"]
        for component in appimage["components"]
        if "GPL" in component["licence"]
    }

    # Assert
    assert sources == dict.fromkeys(
        ("libappindicator", "GConf", "libindicator", "libnotify"), release
    )


def test_a_duckdb_extension_entry_is_for_the_locked_duckdb() -> None:
    # Arrange
    extensions = _manifest()["duckdb_extensions"].values()

    # Act
    recorded = {extension["duckdb"] for extension in extensions}

    # Assert
    assert recorded == {f"v{_locked_python_version('duckdb')}"}
