from __future__ import annotations

from pydantic import Field

from tz_ps_datawarehouse.warehouse_settings import WarehouseSettings

PARSED_DOCUMENT_CACHE_BYTES = 32 * 1024 * 1024
"""Per warehouse, counted in the JSON each held document was parsed from. Here rather than
in the adapter, because this module must import no adapter."""


class GitSettings(WarehouseSettings):
    git_path: str | None = None
    """The git a ``GIT`` warehouse runs, such as one bundled with the desktop app, in place
    of the one on the path."""

    parsed_document_bytes: int = PARSED_DOCUMENT_CACHE_BYTES
    """How much of the stored documents a warehouse keeps parsed, counted in the JSON each
    was parsed from. A parsed document costs about three times that in memory, and one the
    whole budget cannot hold is parsed on every read."""

    hash_process_count: int | None = Field(default=None, ge=1)
    """How many ``git hash-object`` processes a save of a version's series files starts.
    None takes one for each CPU this process may use, up to a cap. Raise it only where the
    disk answers more than one stream at a time, and set it by hand in a container, whose
    ``--cpus`` quota no CPU count reports."""

    long_lived_reader: bool = True
    """Whether the warehouse answers its reads of refs and objects through one git process
    it keeps running, rather than a process for each read. Off, every read starts git
    again, as it did before the reader. On a git older than 2.36 the reader stays off
    whatever this says."""


class NonVersionedSettings(WarehouseSettings):
    pass
