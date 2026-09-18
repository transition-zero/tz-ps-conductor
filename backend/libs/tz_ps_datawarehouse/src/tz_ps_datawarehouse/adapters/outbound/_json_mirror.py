"""A live filesystem mirror of "current", written in the JSON/parquet layout the
NON_VERSIONED adapters read - so switching ``storage.warehouse_kind`` away from GIT
needs no separate step. Kept up to date by the git adapters, which write through this
module on every call that moves current (``_insert``, ``update`` in each of its content
forms, project ``create``, ``update``, and the reserved-project materialize) and never on
one that does not - a run's version whose results a person's save overtook.

``NetworkMirror.put`` writes whether or not a record is already there, rather than trusting
whatever the git side knows about insert against update: a mirror record can be missing, or
present, for reasons the git side has no way to see - a root older than this feature, a
record removed out of band - and this makes a write self-heal instead of raising into an
already-committed git write.

Git commits first. A mirror write that then fails is left to raise: the caller sees
the failure, and the version it already committed to git is not rolled back - a
retry then commits a second version. Accepted, not guarded against: the alternative,
writing the mirror before git, would leave the mirror citing a version git never
finished committing.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager, suppress
from datetime import datetime
from pathlib import Path
from typing import Any

from tz_ps_models import NetworkKey, ProjectModel

from tz_ps_datawarehouse.adapters.outbound._paths import (
    network_record,
    project_record,
    record_lock,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import HandoverReader, SeriesDataset
from tz_ps_datawarehouse.adapters.outbound.json_network_warehouse import JsonNetworkWarehouse
from tz_ps_datawarehouse.adapters.outbound.json_project_warehouse import JsonProjectWarehouse
from tz_ps_datawarehouse.adapters.outbound.stored_network import StoredNetwork
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import (
    NetworkNotFoundError,
    ProjectAlreadyExistsError,
    ProjectNotFoundError,
)


class NetworkMirror:
    def __init__(
        self,
        root: Path,
        max_inline_length: int | None = None,
        limits: DuckdbLimits | None = None,
    ) -> None:
        self._root = root
        self._warehouse = JsonNetworkWarehouse(root, max_inline_length, limits)

    @contextmanager
    def held(self, key: NetworkKey) -> Iterator[None]:
        """Held by the caller across its own guarded write and the ``put``/``remove``
        that follows, so the two move together: a writer descheduled in between
        cannot publish a mirror older than one a faster writer already published,
        since the faster writer's own hold does not release until both are done.
        """
        with record_lock(network_record(self._root, key.project, key.name)):
            yield

    def put(
        self,
        key: NetworkKey,
        document: dict[str, Any],
        *,
        created_at: datetime,
        handover: HandoverReader | None = None,
        carried_from: SeriesDataset | None = None,
    ) -> int:
        """Call under ``held(key)``. ``created_at`` is the record's own creation time (its
        root commit's date on the git side), used only if this write turns out to be a
        fresh insert - an update carries the mirror's already-stored value forward instead,
        the same rule JsonNetworkWarehouse applies to every other caller.

        A document and not a `NetworkModel`, because a version authored from a handover
        never builds one. ``handover`` and ``carried_from`` are where that version's
        numbers are, and `dump_document` says what each holds.

        Returns the mirror's resulting mtime (as `JsonNetworkWarehouse` derives its
        own `version_id`), for the caller to record as this write's publish marker.
        """
        path = network_record(self._root, key.project, key.name)
        with record_lock(path):
            held = StoredNetwork.created_at_in(path) if path.exists() else created_at
            self._warehouse._write_document(path, document, held, handover, carried_from)
            return int(path.stat().st_mtime_ns)

    def remove(self, key: NetworkKey) -> None:
        """Call under ``held(key)``. A mirror record already absent is not a fault -
        it may never have existed on a root older than this feature."""
        with suppress(NetworkNotFoundError):
            self._warehouse.delete(key)


class ProjectMirror:
    def __init__(self, root: Path) -> None:
        self._root = root
        self._warehouse = JsonProjectWarehouse(root, JsonNetworkWarehouse(root))

    @contextmanager
    def held(self, name: str) -> Iterator[None]:
        """See ``NetworkMirror.held``."""
        with record_lock(project_record(self._root, name)):
            yield

    def put(self, project: ProjectModel) -> int:
        """Call under ``held(project.name)``. Returns the mirror's resulting mtime,
        for the caller to record as this write's publish marker - JsonProjectWarehouse
        has no version concept of its own to read one off, unlike NetworkMirror.put.
        """
        try:
            self._warehouse.create(project)
        except ProjectAlreadyExistsError:
            self._warehouse.update(project)
        return project_record(self._root, project.name).stat().st_mtime_ns

    def remove(self, name: str) -> None:
        """Call under ``held(name)``. See ``NetworkMirror.remove``."""
        with suppress(ProjectNotFoundError):
            self._warehouse.delete(name)
