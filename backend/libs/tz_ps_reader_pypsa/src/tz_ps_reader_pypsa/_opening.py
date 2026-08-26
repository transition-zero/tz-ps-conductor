"""Opening a NetCDF file safely. Nothing here may name a framework."""

from __future__ import annotations

import errno
from pathlib import Path
from urllib.parse import urlparse

import validators
import xarray as xr
from tz_ps_ports import LoadFailureReason, NetworkLoadError

# Matched against a known set rather than "has a scheme": urlparse reads everything
# before the first colon as one, so a file named `net:2030.nc` is a local path.
_REMOTE_SCHEMES = frozenset({"http", "https", "ftp", "ftps", "s3", "gs", "gcs", "az", "abfs"})


def open_dataset(path: Path | str) -> xr.Dataset:
    refuse_what_must_not_be_opened(path)
    try:
        return _open(Path(path))
    except Exception as error:
        reason, detail = classify(error)
        raise NetworkLoadError(reason, detail) from error


def _open(path: Path) -> xr.Dataset:
    # Its own function so a test can stand a failure in its place: a permission error
    # cannot be produced by changing a file's mode where the suite runs as root.
    return xr.open_dataset(path)


def refuse_what_must_not_be_opened(path: Path | str) -> None:
    # A URL is refused because the reader would fetch it, and an outbound request must
    # be something a caller asked for. A directory is refused because the reader's error
    # for one reads as a format failure, reporting a wrong kind of path as a corrupt
    # file. Deliberately narrower than "the path names an existing file": a path that
    # does not exist falls through, and FileNotFoundError is what tells a missing file
    # from one that is not a file at all.
    if is_remote(path):
        raise NetworkLoadError(
            LoadFailureReason.NOT_A_FILE,
            "a remote URL is not supported; download the file first",
        )
    resolved = Path(path)
    if resolved.exists() and not resolved.is_file():
        raise NetworkLoadError(LoadFailureReason.NOT_A_FILE, f"{resolved} is not a file")


def is_remote(path: Path | str) -> bool:
    # Both tests are asked because each catches what the other misses. `validators.url`
    # accepts `sftp://` and `ssh://` that `_REMOTE_SCHEMES` does not; that set accepts
    # `s3://`, which the function rejects.
    text = str(path)
    if urlparse(text).scheme.lower() in _REMOTE_SCHEMES:
        return True
    return bool(validators.url(text))


def classify(error: Exception) -> tuple[LoadFailureReason, str | None]:
    if isinstance(error, (FileNotFoundError, NotADirectoryError)):
        return LoadFailureReason.FILE_NOT_FOUND, str(error)
    if isinstance(error, PermissionError):
        return LoadFailureReason.PERMISSION_DENIED, str(error)
    if isinstance(error, ValueError):
        return LoadFailureReason.UNREADABLE_CONTENT, str(error)
    if isinstance(error, OSError):
        # The sign of the errno separates two failures. The NetCDF layer raises its own
        # negative codes for bad bytes; a truncated file gives -101. The operating system
        # raises positive ones for a read it could not serve - EIO, EMFILE, ENOSPC - and
        # calling one of those a corrupt file tells a caller to discard a file that is
        # fine.
        if error.errno is not None and error.errno > 0:
            name = errno.errorcode.get(error.errno, str(error.errno))
            return LoadFailureReason.LOAD_FAILED, name
        return LoadFailureReason.UNREADABLE_CONTENT, None
    return LoadFailureReason.LOAD_FAILED, type(error).__name__
