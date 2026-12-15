from __future__ import annotations

import importlib.metadata
import logging
import re
import typing
from collections.abc import Iterable

from tz_ps_ports import (
    NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP,
    LoadFailureReason,
    NetworkFileFormat,
    NetworkFileReader,
    NetworkFileWriter,
    NetworkLoadError,
)

from tz_ps_conductor.errors import (
    NoResultsFormatError,
    UnknownExportFormatError,
    UnknownFileFormatError,
)

logger = logging.getLogger(__name__)

# A staged upload is named from the format's file extension, so the extension reaches the
# filesystem and may hold no separator.
_FILE_EXTENSION = re.compile(r"^\.[A-Za-z0-9]+$")


def discover_network_file_formats() -> tuple[NetworkFileFormat, ...]:
    """Each advertised class that loads and is a ``NetworkFileFormat``, built once, in the
    order of its slug. A class that does neither is logged and left out, so one broken
    package does not hide the others."""
    entry_points = importlib.metadata.entry_points(group=NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP)
    loaded = (_load_format(entry_point) for entry_point in entry_points)
    return tuple(sorted((found for found in loaded if found), key=lambda found: found.format))


def _load_format(entry_point: importlib.metadata.EntryPoint) -> NetworkFileFormat | None:
    try:
        advertised = entry_point.load()()
    except Exception:
        logger.exception("skipping network file format %r", entry_point.name)
        return None
    if not isinstance(advertised, NetworkFileFormat):
        _log_skip(entry_point, "does not subclass NetworkFileReader or NetworkFileWriter")
        return None
    undescribed = _list_undescribed_attributes(advertised)
    if undescribed:
        _log_skip(entry_point, f"gives no valid {', '.join(undescribed)}")
        return None
    if not _FILE_EXTENSION.match(advertised.file_extension):
        _log_skip(entry_point, f"gives the file extension {advertised.file_extension!r}")
        return None
    return advertised


def _log_skip(entry_point: importlib.metadata.EntryPoint, defect: str) -> None:
    logger.error(
        "skipping network file format %r: %s %s", entry_point.name, entry_point.value, defect
    )


def _list_undescribed_attributes(advertised: NetworkFileFormat) -> list[str]:
    # A base class cannot force a subclass to set a described attribute, or to give it the
    # declared type, so a missing one arrives here as None.
    return [
        name
        for name, expected in typing.get_type_hints(NetworkFileFormat).items()
        if not isinstance(getattr(advertised, name, None), expected)
    ]


def can_import_over_http(file_format: NetworkFileFormat) -> typing.TypeGuard[NetworkFileReader]:
    return isinstance(file_format, NetworkFileReader) and file_format.is_self_contained


def get_importable_format(formats: Iterable[NetworkFileFormat], slug: str) -> NetworkFileReader:
    """Raises ``UnknownFileFormatError`` for a slug that no format the server can import over
    HTTP has, so a format left out of ``network_files`` is refused as unknown."""
    for found in formats:
        if found.format == slug and can_import_over_http(found):
            return found
    raise UnknownFileFormatError(slug)


def can_export(file_format: NetworkFileFormat) -> bool:
    return isinstance(file_format, NetworkFileWriter)


def get_exportable_format(
    formats: Iterable[NetworkFileFormat], slug: str, framework_name: str
) -> NetworkFileWriter:
    """Raises ``UnknownExportFormatError`` for a slug that no writer of the framework has."""
    for found in formats:
        if (
            found.format == slug
            and isinstance(found, NetworkFileWriter)
            and is_of_framework(found, framework_name)
        ):
            return found
    raise UnknownExportFormatError(slug, framework_name)


def get_results_format(
    formats: Iterable[NetworkFileFormat], framework_name: str
) -> NetworkFileWriter:
    """Raises ``NoResultsFormatError`` when no writer of the framework holds results."""
    for found in formats:
        if (
            isinstance(found, NetworkFileWriter)
            and found.holds_results
            and is_of_framework(found, framework_name)
        ):
            return found
    raise NoResultsFormatError(framework_name)


def is_of_framework(file_format: NetworkFileFormat, framework_name: str) -> bool:
    """Matched by tidied spelling, as ``Framework.get`` matches a framework name."""
    return file_format.framework.strip().lower() == framework_name.strip().lower()


def validate_framework_has_a_reader(
    formats: Iterable[NetworkFileFormat], framework_name: str
) -> None:
    """Raises ``ImportError`` when no format reads the framework's files.
    ``Network.load_network_file`` calls it before it checks the path, so a caller that
    installed no importer is told to install one rather than told about a file
    that was never going to be read."""
    if not _list_framework_readers(formats, framework_name):
        raise _build_missing_importer_error(framework_name)


def _list_framework_readers(
    formats: Iterable[NetworkFileFormat], framework_name: str
) -> list[NetworkFileReader]:
    return [
        found
        for found in formats
        if isinstance(found, NetworkFileReader) and is_of_framework(found, framework_name)
    ]


def _build_missing_importer_error(framework_name: str) -> ImportError:
    return ImportError(
        f"no file importer is installed for framework {framework_name!r}; install "
        "a file package for that framework"
    )


def get_network_file_reader(
    formats: Iterable[NetworkFileFormat], framework_name: str, file_extension: str
) -> NetworkFileReader:
    """Raises ``ImportError`` when no format reads the framework's files, and
    ``NetworkLoadError`` when none of them reads this file extension."""
    readers = _list_framework_readers(formats, framework_name)
    if not readers:
        raise _build_missing_importer_error(framework_name)
    for reader in readers:
        if reader.file_extension.lower() == file_extension.lower():
            return reader
    raise NetworkLoadError(
        LoadFailureReason.UNREADABLE_CONTENT,
        f"framework {framework_name!r} reads the file extensions "
        f"{', '.join(reader.file_extension for reader in readers)}; "
        f"the file extension {file_extension!r} is not one",
    )
