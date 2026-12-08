"""A live filesystem mirror of "current", written in the JSON/parquet layout the
NON_VERSIONED adapters read - so switching ``storage.warehouse_kind`` away from GIT
needs no separate step. Kept up to date by the git adapters, which write through this
module on every call that moves current (``_create_the_first_version``, ``update`` in each
of its content forms, project ``create`` and ``update``) and never on one that does not - a
run's version whose results a person's save overtook.

``NetworkMirror.save_network`` writes whether or not a record is already there, rather than trusting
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

from collections.abc import Collection, Iterator
from contextlib import contextmanager, suppress
from datetime import datetime
from pathlib import Path
from typing import Any

from tz_ps_models import AuthoringStep, NetworkKey, SeriesIdentity

from tz_ps_datawarehouse.adapters.outbound._series_codec import SeriesReader, StoredSeries
from tz_ps_datawarehouse.adapters.outbound._stored_project import StoredProject
from tz_ps_datawarehouse.adapters.outbound.git_document_store._mirrored_series import (
    holds_every_series_named,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_network_record_path,
    build_project_record_path,
    record_lock,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
    ParentSeriesLayout,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.stored_network import StoredNetwork
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import (
    NetworkNotFoundError,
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
    def hold(self, key: NetworkKey) -> Iterator[None]:
        """Held by the caller across its own guarded write and the ``save_network`` or
        ``discard_network`` that follows, so the two move together: a writer descheduled
        in between
        cannot publish a mirror older than one a faster writer already published,
        since the faster writer's own hold does not release until both are done.
        """
        with record_lock(build_network_record_path(self._root, key.project, key.name)):
            yield

    def save_network(
        self,
        key: NetworkKey,
        document: dict[str, Any],
        *,
        created_at: datetime,
        reader: SeriesReader | None = None,
        carried_from: StoredSeries | None = None,
        removed_series: frozenset[SeriesIdentity] = frozenset(),
        kept_timesteps: tuple[int, ...] | None = None,
        authoring_import_id: str | None = None,
        run_values: Path | None = None,
        authoring_step: AuthoringStep | None = None,
    ) -> int:
        """Call under ``hold(key)``. ``created_at`` is the record's own creation time (its
        root commit's date on the git side), used only if this write turns out to be a
        fresh insert - an update carries the mirror's already-stored value forward instead,
        the same rule JsonNetworkWarehouse applies to every other caller.

        A document and not a `NetworkModel`, because a version built from a solve or from
        a series change never builds one. ``reader``, ``carried_from``,
        ``removed_series`` and ``kept_timesteps`` say where that version's numbers are, as
        `build_split_record` reads them. ``run_values`` is the version's run values file.

        Returns the mirror's resulting mtime, for the caller to record as this write's
        publish marker.
        """
        path = build_network_record_path(self._root, key.project, key.name)
        with record_lock(path):
            held = StoredNetwork.created_at_in(path) if path.exists() else created_at
            self._warehouse._write_document(
                path,
                document,
                held,
                reader,
                carried_from,
                removed_series,
                kept_timesteps,
                authoring_import_id,
                run_values=run_values,
                authoring_step=authoring_step,
            )
            return int(path.stat().st_mtime_ns)

    def save_network_over_partitions(
        self,
        key: NetworkKey,
        document: dict[str, Any],
        partitions: StoredSeries,
        *,
        created_at: datetime,
        authoring_import_id: str | None = None,
        run_values: Path | None = None,
        authoring_step: AuthoringStep | None = None,
        aggregates: Path | None = None,
    ) -> int:
        """Call under ``hold(key)``. ``document`` and ``partitions`` are what a commit
        holds: the mirror copies the files, so it holds the commit's bytes rather than a
        second write of the same rows. Returns as ``save_network`` does."""
        path = build_network_record_path(self._root, key.project, key.name)
        with record_lock(path):
            held = StoredNetwork.created_at_in(path) if path.exists() else created_at
            self._warehouse._write_document_over_partitions(
                path,
                document,
                held,
                partitions,
                authoring_import_id,
                run_values=run_values,
                authoring_step=authoring_step,
                aggregates=aggregates,
            )
            return int(path.stat().st_mtime_ns)

    def save_network_over_carried_partitions(
        self,
        key: NetworkKey,
        document: dict[str, Any],
        partitions: StoredSeries,
        carried: Collection[str],
        parent_layout: ParentSeriesLayout | None,
    ) -> int | None:
        """Call under ``hold(key)``, and only while the mirror record holds the version
        this one builds on, whose files ``carried`` names. ``partitions`` holds every
        other file the document names. Returns as ``save_network`` does, or None when the
        record does not hold the parent's layout, which the caller answers by
        publishing the whole version."""
        path = build_network_record_path(self._root, key.project, key.name)
        with record_lock(path):
            if not self._warehouse._write_document_over_carried_partitions(
                path, document, StoredNetwork.payload_in(path), partitions, carried, parent_layout
            ):
                return None
            return int(path.stat().st_mtime_ns)

    def save_network_onto_held_partitions(
        self, key: NetworkKey, document: dict[str, Any], *, keeps_run_values: bool = False
    ) -> int | None:
        """Call under ``hold(key)``, and only while the mirror record holds the version
        ``document`` was built from, whose partitions it keeps. Returns as ``save_network``
        does, and None where the record holds no parquet for a series ``document`` names.

        None rather than a write, because a record written under another inline limit holds
        inline what ``document`` sends to parquet, and such a record reads as a series of no
        values on this adapter and on NON_VERSIONED alike. The caller writes the whole
        version instead.
        """
        path = build_network_record_path(self._root, key.project, key.name)
        with record_lock(path):
            payload = StoredNetwork.payload_in(path)
            if not holds_every_series_named(
                self._warehouse._build_stored_series(payload, path), payload, document
            ):
                return None
            self._warehouse._write_document_onto_held_partitions(
                path, document, payload, keeps_run_values=keeps_run_values
            )
            return int(path.stat().st_mtime_ns)

    def list(self, project: str) -> list[NetworkKey]:
        return self._warehouse.list(project)

    def write_missing_series_aggregates(self) -> None:
        self._warehouse.write_missing_series_aggregates()

    def discard_network(self, key: NetworkKey) -> None:
        """Call under ``hold(key)``. A mirror record already absent is not a fault -
        it may never have existed on a root older than this feature. Leaves the
        views, which the caller removes once git's refs have gone."""
        with (
            suppress(NetworkNotFoundError),
            self._warehouse._hold_existing_record(key) as path,
        ):
            self._warehouse._delete_held_record(path, key)


class ProjectMirror:
    def __init__(self, root: Path) -> None:
        # The git adapter, not the plain JSON one: building this finishes a pending rename,
        # and the only move of a workflow's git ref is the one its adapter makes. With the
        # JSON adapter the roll-forward moves the document and strands the ref.
        from tz_ps_datawarehouse.adapters.outbound.git_document_store._git_rename import (
            build_git_workflows,
        )

        self._root = root
        self._warehouse = JsonProjectWarehouse(
            root, JsonNetworkWarehouse(root), build_git_workflows(root)
        )

    @contextmanager
    def hold(self, name: str) -> Iterator[None]:
        """See ``NetworkMirror.hold``."""
        with record_lock(build_project_record_path(self._root, name)):
            yield

    def save_project(self, stored: StoredProject) -> int:
        """Call under ``hold(stored.project.name)``. Returns the mirror's resulting
        mtime, for the caller to record as this write's publish marker -
        JsonProjectWarehouse has no version concept of its own to read one off, unlike
        NetworkMirror.save_network.

        Writes through the adapter's internal ``_write_record`` rather than its public
        create and update: the stamps are git's, not this write's clock.
        """
        self._warehouse._write_record(
            stored.project, created_at=stored.created_at, updated_at=stored.updated_at
        )
        return build_project_record_path(self._root, stored.project.name).stat().st_mtime_ns

    def discard_project(self, name: str) -> None:
        """Call under ``hold(name)``. See ``NetworkMirror.discard_network``."""
        with suppress(ProjectNotFoundError):
            self._warehouse.delete(name)
