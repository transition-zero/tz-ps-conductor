"""Errors this adapter raises, so a transport can map them rather than guessing.

Each is raised with a message naming the file, the parameter and what would have
been lost, so the class carries the type and the message carries the reason.
"""

from __future__ import annotations


class OsemosysError(ValueError): ...


class RepeatedIndexSetError(OsemosysError): ...


class ConfigDisagreesWithRegistryError(OsemosysError): ...


class AmbiguousOwnerError(OsemosysError): ...


class MalformedConfigError(OsemosysError): ...


class UnknownParameterError(OsemosysError): ...


class MissingRegionError(OsemosysError): ...


class WrongFrameworkError(OsemosysError): ...


class MissingYearError(OsemosysError): ...


class MissingCoordinateError(OsemosysError): ...


class KindContradictsConfigError(OsemosysError):
    """Checked against the configuration, not the framework: a caller who has
    registered no framework would otherwise get no check at all."""


class UnwritableCoordinateError(OsemosysError): ...


class UndeclaredMemberError(OsemosysError): ...


class DuplicateRowError(OsemosysError): ...


class UndeclaredFileError(OsemosysError): ...


class MissingDefaultError(OsemosysError): ...


class UnwritableComponentError(OsemosysError): ...


class UnwritableParameterError(OsemosysError): ...


class MissingSetError(OsemosysError): ...


class MalformedRowError(OsemosysError): ...


class UnreadableDatafileError(OsemosysError):
    """Keeps the original otoole/amply exception as its cause; the message names
    the file, which those exceptions do not."""


class UnreadableRegistryError(OsemosysError): ...
