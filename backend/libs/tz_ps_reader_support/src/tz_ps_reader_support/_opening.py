from __future__ import annotations

import errno
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlparse

import validators
import xarray as xr
from tz_ps_ports import LoadFailureReason, NetworkLoadError

_REMOTE_SCHEMES = frozenset({"http", "https", "ftp", "ftps", "s3", "gs", "gcs", "az", "abfs"})


# Re-entrant, so a reader may open another group of a file inside the first one's block.
_READ_LOCK = threading.RLock()


@contextmanager
def open_dataset(path: Path | str, *, group: str | None = None) -> Iterator[xr.Dataset]:
    """Holds a process-wide lock from the open to the end of the block: two threads reading
    NetCDF at once can crash the process, and xarray reads lazily inside the block, so every
    read of the dataset belongs inside it."""
    validate_path_is_openable(path)
    with _READ_LOCK:
        try:
            dataset = _open_xarray_dataset(Path(path), group)
        except Exception as error:
            reason, detail = as_load_failure(error)
            raise NetworkLoadError(reason, detail) from error
        with dataset:
            yield dataset


def _open_xarray_dataset(path: Path, group: str | None = None) -> xr.Dataset:
    return xr.open_dataset(path, group=group)


def validate_path_is_openable(path: Path | str) -> None:
    if _is_remote(path):
        raise NetworkLoadError(
            LoadFailureReason.NOT_A_FILE,
            "a remote URL is not supported; download the file first",
        )
    resolved = Path(path)
    if resolved.exists() and not resolved.is_file():
        raise NetworkLoadError(LoadFailureReason.NOT_A_FILE, f"{resolved} is not a file")


def _is_remote(path: Path | str) -> bool:
    text = str(path)
    if urlparse(text).scheme.lower() in _REMOTE_SCHEMES:
        return True
    return bool(validators.url(text))


def as_load_failure(error: Exception) -> tuple[LoadFailureReason, str | None]:
    if isinstance(error, (FileNotFoundError, NotADirectoryError)):
        return LoadFailureReason.FILE_NOT_FOUND, str(error)
    if isinstance(error, PermissionError):
        return LoadFailureReason.PERMISSION_DENIED, str(error)
    if isinstance(error, ValueError):
        return LoadFailureReason.UNREADABLE_CONTENT, str(error)
    if isinstance(error, OSError):
        # The NetCDF layer raises its own negative errno codes for bad bytes; a
        # truncated file gives -101. The operating system raises positive ones for a
        # read it could not serve, and calling one of those a corrupt file tells a
        # caller to discard a file that is fine. xarray's "group not found" puts text
        # where the code goes.
        if isinstance(error.errno, int) and error.errno > 0:
            name = errno.errorcode.get(error.errno, str(error.errno))
            return LoadFailureReason.LOAD_FAILED, name
        return LoadFailureReason.UNREADABLE_CONTENT, None
    return LoadFailureReason.LOAD_FAILED, type(error).__name__
