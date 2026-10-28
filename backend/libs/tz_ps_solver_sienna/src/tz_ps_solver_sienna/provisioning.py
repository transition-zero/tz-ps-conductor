"""``tz-ps-composer provision sienna``: Julia through juliaup, the runtime's packages from the
committed manifests, and the sysimage, all under one directory.

juliaup does not check what it downloads, so provisioning downloads juliaup and Julia itself,
checks each against its pinned SHA-256, and links that Julia into juliaup as a channel.
Nothing outside the layout's directory is written: no shell profile and no ``~/.julia``.
"""

from __future__ import annotations

import hashlib
import os
import shutil
import subprocess
import tarfile
import tempfile
import urllib.request
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Final, Protocol

from tz_ps_ports import ProvisioningError

from tz_ps_solver_sienna.pins import Download, Pins
from tz_ps_solver_sienna.runtime import RuntimeLayout, hash_manifest

JULIAUP_CHANNEL: Final = "sienna"
_INSTANTIATE: Final = "using Pkg; Pkg.instantiate()"
_DOWNLOAD_TIMEOUT_SECONDS: Final = 600.0
_CHUNK_BYTES: Final = 1 << 20
# Set by the caller's shell, these would point Julia at another project or depot.
_JULIA_VARIABLES: Final = ("JULIA_PROJECT", "JULIA_LOAD_PATH", "JULIA_DEPOT_PATH")


class Fetcher(Protocol):
    def write_from_url(self, url: str, destination: Path) -> None: ...


class CommandRunner(Protocol):
    def run(self, command: Sequence[str], environment: Mapping[str, str]) -> None:
        """Run ``command`` to its end, and raise ``ProvisioningError`` when it fails."""
        ...


class UrlFetcher:
    def write_from_url(self, url: str, destination: Path) -> None:
        try:
            with (
                urllib.request.urlopen(url, timeout=_DOWNLOAD_TIMEOUT_SECONDS) as response,
                destination.open("wb") as file,
            ):
                shutil.copyfileobj(response, file, _CHUNK_BYTES)
        except OSError as error:
            raise ProvisioningError(f"could not download {url}: {error}") from error


class SubprocessRunner:
    """Leaves the output on this process's console, so the engineer sees Julia's progress."""

    def run(self, command: Sequence[str], environment: Mapping[str, str]) -> None:
        try:
            completed = subprocess.run(list(command), env=dict(environment), check=False)
        except OSError as error:
            raise ProvisioningError(f"could not run {' '.join(command)}: {error}") from error
        if completed.returncode != 0:
            raise ProvisioningError(f"{' '.join(command)} exited with code {completed.returncode}")


@dataclass(frozen=True)
class Provisioning:
    layout: RuntimeLayout
    project: Path
    pins: Pins
    platform_key: str
    fetcher: Fetcher
    runner: CommandRunner


def provision_runtime(provisioning: Provisioning) -> None:
    layout = provisioning.layout
    juliaup = _find_download(provisioning, "juliaup")
    julia = _find_download(provisioning, "julia")
    layout.home.mkdir(parents=True, exist_ok=True)
    # The stamp goes first, so a provisioning that fails does not count as provisioned.
    layout.sysimage_stamp.unlink(missing_ok=True)
    _extract_download(provisioning, juliaup, layout.juliaup_directory)
    _extract_download(provisioning, julia, layout.julia_directory)
    julia_path = layout.build_julia_path(provisioning.pins.julia_version)
    environment = _build_environment(layout)
    _run_juliaup_link(provisioning, julia_path, environment)
    _run_pkg_instantiate(provisioning, julia_path, environment)
    _build_sysimage(provisioning, julia_path, environment)
    layout.sysimage_stamp.write_text(hash_manifest(provisioning.project), encoding="utf-8")


def _find_download(provisioning: Provisioning, tool: str) -> Download:
    download = provisioning.pins.find_download(tool, provisioning.platform_key)
    if download is None:
        raise ProvisioningError(
            f"no {tool} download is pinned for {provisioning.platform_key}; "
            "the Sienna runtime is provisioned on macOS on ARM, Linux on x86-64 and "
            "Windows on x86-64"
        )
    return download


def _extract_download(provisioning: Provisioning, download: Download, directory: Path) -> None:
    with tempfile.TemporaryDirectory(dir=provisioning.layout.home, prefix=".download-") as kept:
        archive = Path(kept) / "archive.tar.gz"
        provisioning.fetcher.write_from_url(download.url, archive)
        _validate_download(download, archive)
        shutil.rmtree(directory, ignore_errors=True)
        directory.mkdir(parents=True)
        with tarfile.open(archive, "r:gz") as opened:
            opened.extractall(directory, filter="data")


def _validate_download(download: Download, archive: Path) -> None:
    digest = hashlib.sha256()
    with archive.open("rb") as file:
        for chunk in iter(lambda: file.read(_CHUNK_BYTES), b""):
            digest.update(chunk)
    found = digest.hexdigest()
    if found != download.sha256:
        archive.unlink()
        raise ProvisioningError(
            f"the {download.name} from {download.url} has SHA-256 {found}, not the pinned "
            f"{download.sha256}, so it was removed"
        )


def _build_environment(layout: RuntimeLayout) -> dict[str, str]:
    kept = {key: value for key, value in os.environ.items() if key not in _JULIA_VARIABLES}
    return {
        **kept,
        "JULIAUP_DEPOT_PATH": str(layout.juliaup_depot),
        "JULIA_DEPOT_PATH": str(layout.depot),
    }


def _run_juliaup_link(
    provisioning: Provisioning, julia: Path, environment: Mapping[str, str]
) -> None:
    # A fresh juliaup depot, because juliaup refuses to link a channel name already in use.
    shutil.rmtree(provisioning.layout.juliaup_depot, ignore_errors=True)
    juliaup = str(provisioning.layout.juliaup)
    provisioning.runner.run([juliaup, "link", JULIAUP_CHANNEL, str(julia)], environment)
    provisioning.runner.run([juliaup, "default", JULIAUP_CHANNEL], environment)


def _run_pkg_instantiate(
    provisioning: Provisioning, julia: Path, environment: Mapping[str, str]
) -> None:
    for project in (provisioning.project, provisioning.project / "sysimage"):
        provisioning.runner.run(
            [str(julia), "--startup-file=no", f"--project={project}", "-e", _INSTANTIATE],
            environment,
        )


def _build_sysimage(
    provisioning: Provisioning, julia: Path, environment: Mapping[str, str]
) -> None:
    """PackageCompiler comes from the pinned ``sysimage/`` environment stacked on the load
    path, so the runtime's own manifest holds no build tool."""
    project = provisioning.project
    sysimage = provisioning.layout.sysimage
    sysimage.parent.mkdir(parents=True, exist_ok=True)
    load_path = os.pathsep.join(["@", str(project / "sysimage"), "@stdlib"])
    provisioning.runner.run(
        [
            str(julia),
            "--startup-file=no",
            f"--project={project}",
            str(project / "build_sysimage.jl"),
            str(sysimage),
        ],
        {**environment, "JULIA_LOAD_PATH": load_path},
    )
