"""JSON-file NetworkWarehouse adapter: one directory per network, at
``<root>/projects/<project-segment>/networks/<name-slug>/``, holding a
``network.json`` document and the parquet partitions that document names.

No version history, and no version genealogy at all: ``update()`` overwrites
the stored network in place, last-write-wins, with no optimistic-concurrency
check on ``parent_version_id``. A later, git-backed adapter is where real
history and conflict detection land; this one lets a project be persisted
today without waiting for that. The Protocol's version-history surface
(``parent_version_id``, ``get_history``, ``delete_version``) is honoured
literally under that constraint: there is always at most one version, so
``get_history`` returns a single-element list and ``delete_version`` always
raises - either the version given doesn't exist, or it does and it's the
only one (``LastVersionError``). ``title``, ``description`` and
``parent_version_id`` are accepted (the Protocol requires them) but never
stored or echoed back - ``version_number`` is always 1, ``parent_version_id``
is always ``None``, and ``title``/``description`` are always ``""``.
"""

from __future__ import annotations

import logging
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

from tz_ps_models import (
    NetworkDiff,
    NetworkKey,
    NetworkModel,
    NetworkRecord,
    NetworkStatus,
    NetworkSummary,
    NetworkVersion,
    ProjectModel,
    VersionId,
    VersionInfo,
)

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound._diffing import diff_networks
from tz_ps_datawarehouse.adapters.outbound._paths import (
    atomic_write,
    discard_series_except,
    fresh_series_name,
    network_record,
    network_records,
    project_name,
    record_lock,
    record_lock_if_present,
    series_directory,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import SeriesDataset, SolvedHandover
from tz_ps_datawarehouse.adapters.outbound.stored_network import (
    StoredNetwork,
    parse_created_at,
    series_in,
    summary_of,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import (
    CorruptRecordError,
    LastVersionError,
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.warehouse import NetworkSave, NetworkWarehouse, SolveOutput

logger = logging.getLogger(__name__)


def _fixed_version_info(
    version_id: VersionId, created_at: datetime, status: NetworkStatus
) -> VersionInfo:
    """There is no version genealogy for this adapter: version_number, title,
    description and parent_version_id are always the same fixed values. version_id is
    derived from the file's own mtime, which changes on every write, so a fresh save is
    still a fresh identity without persisting anything beyond the network and its
    creation time."""
    return VersionInfo(
        version_id=version_id,
        version_number=1,
        title="",
        description="",
        created_at=created_at,
        parent_version_id=None,
        status=status,
    )


class JsonNetworkWarehouse(NetworkWarehouse):
    def __init__(
        self,
        root: Path,
        max_inline_length: int | None = None,
        limits: DuckdbLimits | None = None,
    ) -> None:
        self._root = root
        self._max_inline_length = max_inline_length
        self._limits = limits or DuckdbLimits.under(root)

    def _path_for(self, key: NetworkKey) -> Path:
        return network_record(self._root, key.project, key.name)

    @contextmanager
    def _existing(self, key: NetworkKey) -> Iterator[Path]:
        """The record's path, with its absence already reported, and the record lock
        held for the whole of the caller's body.
        """
        path = self._path_for(key)
        with record_lock_if_present(path) as found:
            if not found:
                log_and_raise(logger, NetworkNotFoundError(key))
            yield path

    def _read(self, path: Path) -> StoredNetwork:
        return StoredNetwork.load(path, series_in(path, self._limits))

    def _key_in(self, path: Path) -> NetworkKey:
        try:
            network = StoredNetwork.payload_in(path)["network"]
            return NetworkKey(project=network["project_name"], name=network["name"])
        except (KeyError, TypeError) as exc:
            raise CorruptRecordError(path) from exc

    def _version_info(self, path: Path, stored: StoredNetwork) -> VersionInfo:
        """The status is the stored network's own, which is what lets a listing report
        it."""
        return _fixed_version_info(
            VersionId(str(path.stat().st_mtime_ns)), stored.created_at, stored.network.status
        )

    def _record_in(self, path: Path) -> NetworkRecord:
        # version_id is derived from path's own mtime, so it must be read under the
        # same lock as the model - otherwise a write racing in between pairs this
        # model with the next write's version_id.
        with record_lock(path):
            stored = self._read(path)
            version = self._version_info(path, stored)
        return NetworkRecord(
            key=stored.network.network_key,
            framework_name=stored.network.framework_name,
            created_at=stored.created_at,
            current_version=version,
        )

    def _write(
        self,
        path: Path,
        network: NetworkModel,
        created_at: datetime,
        handover: SolvedHandover | None = None,
    ) -> None:
        record = StoredNetwork(network, created_at).dump(self._max_inline_length, handover)
        fresh = fresh_series_name()
        SeriesDataset(series_directory(path, fresh), self._limits).write(
            record.rows, record.handover
        )
        # The document names its partitions, so writing it is the only step that can
        # publish them: until it lands, the previous document still names the previous
        # set and nothing has removed those.
        atomic_write(path, record.text(fresh))
        discard_series_except(path, keep=fresh)

    def _handover_of(self, solved: SolveOutput) -> SolvedHandover | None:
        if solved.series is None:
            return None
        return SolvedHandover(solved.series.location, self._limits, self._max_inline_length)

    def _insert(self, network: NetworkModel, *, title: str, description: str = "") -> VersionInfo:
        """Create the first version of a network record.

        Not part of the NetworkWarehouse Protocol: the only public entry
        point for creating a network is ProjectWarehouse.add_network(),
        which validates the project exists before delegating here.
        """
        path = self._path_for(network.network_key)
        with record_lock(path):
            if path.exists():
                log_and_raise(logger, NetworkAlreadyExistsError(network.network_key))
            created_at = datetime.now(UTC)
            self._write(path, network, created_at)
            info = self._version_info(path, StoredNetwork(network, created_at))
        logger.info(
            "created network %r (project %r) version %d",
            network.network_key.name,
            network.network_key.project,
            info.version_number,
        )
        return info

    def update(self, save: NetworkSave) -> VersionInfo:
        key = save.network.network_key
        # The lock _existing holds covers the write as well as the read: without that,
        # two writers read one version, both pass the check, and the second rename
        # discards the first's write.
        with self._existing(key) as path:
            # The record's creation time is carried forward, not restamped.
            created_at = StoredNetwork.created_at_in(path)
            self._write(path, save.network, created_at)
            info = self._version_info(path, StoredNetwork(save.network, created_at))
        logger.info(
            "updated network %r (project %r) to version %d",
            key.name,
            key.project,
            info.version_number,
        )
        return info

    def add_run_version(self, solved: SolveOutput) -> VersionInfo:
        """A run's results replace the stored network, so an edit made while the solve
        ran is overwritten."""
        key = solved.network.network_key
        with self._existing(key) as path:
            # The record's creation time is carried forward, not restamped.
            created_at = StoredNetwork.created_at_in(path)
            self._write(path, solved.network, created_at, self._handover_of(solved))
            info = self._version_info(path, StoredNetwork(solved.network, created_at))
        logger.info(
            "run %s authored network %r (project %r), replacing the stored version",
            solved.run_id,
            key.name,
            key.project,
        )
        return info

    def get_version(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkVersion:
        with self._existing(key) as path:
            stored = self._read(path)
            info = self._version_info(path, stored)
        if version_id is not None and version_id != info.version_id:
            log_and_raise(logger, VersionNotFoundError(key, version_id))
        logger.debug(
            "read network %r (project %r) version %d",
            key.name,
            key.project,
            info.version_number,
        )
        return NetworkVersion(network=stored.network, version=info)

    def get_summary(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkSummary:
        with self._existing(key) as path:
            summary = self._summary_in(path)
        if version_id is not None and version_id != summary.version.version_id:
            log_and_raise(logger, VersionNotFoundError(key, version_id))
        return summary

    def _summary_in(self, path: Path) -> NetworkSummary:
        """Off the raw document: no partition is decoded and no model is built."""
        # version_id comes from the file's own mtime, so it is read under the same lock
        # as the document - otherwise a write racing in between pairs this document
        # with the next write's version_id.
        with record_lock(path):
            payload = StoredNetwork.payload_in(path)
            version_id = VersionId(str(path.stat().st_mtime_ns))
        try:
            document = payload["network"]
            return summary_of(
                document,
                _fixed_version_info(
                    version_id,
                    parse_created_at(payload["created_at"]),
                    NetworkStatus(document.get("status", NetworkStatus.NOT_RUN)),
                ),
            )
        except (KeyError, TypeError, ValueError) as exc:
            raise CorruptRecordError(path) from exc

    def diff(self, network: NetworkModel, *, version_id: VersionId | None = None) -> NetworkDiff:
        stored = self.get_version(network.network_key, version_id=version_id).network
        return diff_networks(stored, network, log=logger)

    def delete(self, key: NetworkKey) -> None:
        with self._existing(key) as path:
            path.unlink()
            discard_series_except(path, keep=None)
        logger.info("deleted network %r (project %r)", key.name, key.project)

    def delete_version(self, key: NetworkKey, version_id: VersionId) -> None:
        with self._existing(key) as path:
            current = self._version_info(path, self._read(path))
            if version_id != current.version_id:
                log_and_raise(logger, VersionNotFoundError(key, version_id))
        log_and_raise(logger, LastVersionError(key, version_id))

    def exists(self, key: NetworkKey) -> bool:
        with record_lock_if_present(self._path_for(key)) as found:
            logger.debug(
                "exists check for network %r (project %r): %s", key.name, key.project, found
            )
            return found

    def get_record(self, key: NetworkKey) -> NetworkRecord:
        with self._existing(key) as path:
            record = self._record_in(path)
        logger.debug("read record for network %r (project %r)", key.name, key.project)
        return record

    def get_history(self, key: NetworkKey) -> list[VersionInfo]:
        with self._existing(key) as path:
            info = self._version_info(path, self._read(path))
        logger.debug("read history for network %r (project %r): 1 version", key.name, key.project)
        return [info]

    def _files_in(self, name: str | None) -> list[Path]:
        return network_records(self._root, name)

    def list_records(self, project: str | ProjectModel | None = None) -> list[NetworkRecord]:
        name = None if project is None else project_name(project)
        records = sorted(
            (self._record_in(file) for file in self._files_in(name)),
            key=lambda record: record.key,
        )
        logger.debug("listed network records for project %r: %d found", name, len(records))
        return records

    def list(self, project: str | ProjectModel | None = None) -> list[NetworkKey]:
        name = None if project is None else project_name(project)
        keys = sorted(self._key_in(file) for file in self._files_in(name))
        logger.debug("listed networks for project %r: %d found", name, len(keys))
        return keys
