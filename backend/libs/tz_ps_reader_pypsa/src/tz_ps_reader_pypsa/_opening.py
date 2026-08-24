"""Opening a NetCDF file safely, and saying what went wrong when it will not open.

Nothing here names a framework. Refusing a URL, refusing a directory, and telling a
failed read apart from bad bytes are the same job whichever framework wrote the file,
and keeping them separate is what would let a second framework's reader share them
without first untangling them from this one.
"""

from __future__ import annotations

import errno
from pathlib import Path
from urllib.parse import urlparse

import validators
import xarray as xr
from tz_ps_ports import LoadFailureReason, NetworkLoadError

# Schemes that name somewhere other than the filesystem. Matched against a known set
# rather than "has a scheme": urlparse reads everything before the first colon as one,
# so a file named `net:2030.nc` is a local path.
_REMOTE_SCHEMES = frozenset({"http", "https", "ftp", "ftps", "s3", "gs", "gcs", "az", "abfs"})


def open_dataset(path: Path | str) -> xr.Dataset:
    """Open `path` as a dataset, or raise NetworkLoadError saying why not."""
    refuse_what_must_not_be_opened(path)
    try:
        return _open(Path(path))
    except Exception as error:
        reason, detail = classify(error)
        raise NetworkLoadError(reason, detail) from error


def _open(path: Path) -> xr.Dataset:
    """The single call into the reader.

    Its own function so a test can stand a failure in its place: a permission error
    cannot be produced by changing a file's mode where the suite runs as root, which is
    the usual case in a container.
    """
    return xr.open_dataset(path)


def refuse_what_must_not_be_opened(path: Path | str) -> None:
    """Refuse the two things that must not reach a reader at all.

    A URL is refused because a reader's own path handling would fetch it, and an
    outbound request has to be something a caller asked for rather than a side effect of
    the path they passed. A directory is refused because the reader's error for one reads
    as a format failure, which would classify a wrong kind of path as a corrupt file.

    Deliberately narrower than "the path names an existing file": a path that does not
    exist falls through to the reader, whose FileNotFoundError is what tells a missing
    file from one that is not a file at all.
    """
    if is_remote(path):
        raise NetworkLoadError(
            LoadFailureReason.NOT_A_FILE,
            "a remote URL is not supported; download the file first",
        )
    resolved = Path(path)
    if resolved.exists() and not resolved.is_file():
        raise NetworkLoadError(LoadFailureReason.NOT_A_FILE, f"{resolved} is not a file")


def is_remote(path: Path | str) -> bool:
    """Whether this names somewhere other than the filesystem.

    Both tests are asked because each catches what the other misses. The framework
    decides what to fetch with ``validators.url``, which accepts ``sftp://`` and
    ``ssh://`` that the list above does not. The list accepts ``s3://``, which that
    function rejects, and a bucket is still not a file a reader can open.
    """
    text = str(path)
    if urlparse(text).scheme.lower() in _REMOTE_SCHEMES:
        return True
    return bool(validators.url(text))


def classify(error: Exception) -> tuple[LoadFailureReason, str | None]:
    """Map what the reader raised onto a reason a caller can branch on.

    The reason is what a caller branches on; the message is what a person needs to act.
    Both are kept, because they answer different questions: `invalid_netcdf` alone
    cannot tell a file of the wrong format from one whose time units this reader will
    not decode, and only the second is something the caller can do anything about.
    """
    if isinstance(error, (FileNotFoundError, NotADirectoryError)):
        return LoadFailureReason.FILE_NOT_FOUND, str(error)
    if isinstance(error, PermissionError):
        return LoadFailureReason.PERMISSION_DENIED, str(error)
    if isinstance(error, ValueError):
        # Either a backend was guessed and none matched, so the bytes are not NetCDF, or
        # the bytes are NetCDF and a value in them could not be decoded. The message is
        # the only thing that separates the two.
        return LoadFailureReason.INVALID_NETCDF, str(error)
    if isinstance(error, OSError):
        # An OSError here is two different things, and the errno separates them. The
        # NetCDF layer raises its own negative codes for bad bytes; a truncated file
        # gives -101. The operating system raises positive ones for a read it could not
        # serve: EIO, EMFILE, ENOSPC. Calling the second a corrupt file tells a caller
        # to discard a file that is fine.
        if error.errno is not None and error.errno > 0:
            name = errno.errorcode.get(error.errno, str(error.errno))
            return LoadFailureReason.PYPSA_LOAD_FAILED, name
        return LoadFailureReason.INVALID_NETCDF, None
    return LoadFailureReason.PYPSA_LOAD_FAILED, type(error).__name__
