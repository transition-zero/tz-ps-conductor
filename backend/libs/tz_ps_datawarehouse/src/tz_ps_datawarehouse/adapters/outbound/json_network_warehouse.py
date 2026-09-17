"""JSON-file NetworkWarehouse adapter: one directory per network, at
``<root>/projects/<project-segment>/networks/<name-slug>/``, holding a
``network.json`` document and the parquet partitions that document names.

No version history, and no version genealogy at all: ``update()`` overwrites
the stored network in place, last-write-wins, with no optimistic-concurrency
check on ``parent_version_id``. A later, git-backed adapter is where real
history and conflict detection land; this one lets a project be persisted
today without waiting for that. The Protocol's version-history surface
(``parent_version_id``, ``list_versions``, ``delete_version``) is honoured
literally under that constraint: there is always at most one version, so
``list_versions`` returns at most one - none at all when a filter excludes it,
which ``solved=True``, ``run_id=`` and ``parent_version_id=`` always do here,
the stored version carrying no authoring run and no parent - and
``delete_version`` always raises: either the version given doesn't exist, or it
does and it's the only one (``LastVersionError``). ``title``, ``description``,
``parent_version_id`` and ``authored_by`` are accepted (the Protocol requires
them) but never stored or echoed back - ``version_number`` is always 1,
``parent_version_id`` is always ``None``, and ``title``/``description`` are
always ``""``.
"""

from __future__ import annotations

import logging
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from tz_ps_models import (
    NetworkDiff,
    NetworkKey,
    NetworkModel,
    NetworkRecord,
    NetworkStatus,
    NetworkSummary,
    NetworkVersion,
    ProjectModel,
    RunAttempt,
    VersionId,
    VersionInfo,
    document_without_results,
)
from tz_ps_ports import NetworkHandover

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound._authored_document import (
    build_authored_document,
)
from tz_ps_datawarehouse.adapters.outbound._diffing import diff_networks
from tz_ps_datawarehouse.adapters.outbound._handover_codec import (
    read_topology,
    write_both_objects,
)
from tz_ps_datawarehouse.adapters.outbound._paths import (
    SERIES_DIRECTORY,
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
from tz_ps_datawarehouse.adapters.outbound._project_gate import json_project_exists, project_lock
from tz_ps_datawarehouse.adapters.outbound._series_codec import HandoverReader, SeriesDataset
from tz_ps_datawarehouse.adapters.outbound.stored_network import (
    SERIES_KEY,
    SplitRecord,
    StoredNetwork,
    dump_document,
    parse_created_at,
    summary_of,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import (
    CorruptRecordError,
    LastVersionError,
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    ProjectNotFoundError,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.warehouse import (
    NetworkWarehouse,
    build_network_as_written,
    select_versions,
    validate_run_facts,
)

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class _NewVersion:
    """What one call to update makes the stored version hold."""

    key: NetworkKey
    content: NetworkModel | NetworkHandover | None
    status: NetworkStatus | None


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
        return StoredNetwork.load(path, self._limits)

    def _key_in(self, path: Path) -> NetworkKey:
        try:
            network = StoredNetwork.payload_in(path)["network"]
            return NetworkKey(project=network["project_name"], name=network["name"])
        except (KeyError, TypeError) as exc:
            raise CorruptRecordError(path) from exc

    def _version_info(self, path: Path, created_at: datetime, status: NetworkStatus) -> VersionInfo:
        """There is no version genealogy for this adapter: version_number, title,
        description and parent_version_id are always the same fixed values."""
        return VersionInfo(
            version_id=self._version_id_of(path),
            version_number=1,
            title="",
            description="",
            created_at=created_at,
            parent_version_id=None,
            status=status,
        )

    def _version_id_of(self, path: Path) -> VersionId:
        """Nothing else distinguishes one write from the next once no genealogy is
        stored."""
        return VersionId(str(path.stat().st_mtime_ns))

    def _record_in(self, path: Path) -> NetworkRecord:
        # Off the summary, not the model: a listing of solved networks would otherwise
        # decode every partition of every one of them to report four scalars.
        summary = self._summary_in(path)
        return NetworkRecord(
            key=summary.key,
            framework_name=summary.framework_name,
            created_at=summary.version.created_at,
            current_version=summary.version,
        )

    def _write(
        self,
        path: Path,
        network: NetworkModel,
        created_at: datetime,
    ) -> None:
        self._write_record(path, StoredNetwork(network, created_at).dump(self._max_inline_length))

    def _write_document(
        self,
        path: Path,
        document: dict[str, Any],
        created_at: datetime,
        handover: HandoverReader | None = None,
        carried_from: SeriesDataset | None = None,
    ) -> None:
        """The same write, for a caller that holds the stored document and never builds
        a NetworkModel."""
        self._write_record(
            path,
            dump_document(document, created_at, self._max_inline_length, handover, carried_from),
        )

    def _write_record(self, path: Path, record: SplitRecord) -> None:
        fresh = fresh_series_name()
        SeriesDataset(series_directory(path, fresh), self._limits).write(
            record.rows, record.handover, record.carried
        )
        # The document names its partitions, so writing it is the only step that can
        # publish them: until it lands, the previous document still names the previous
        # set and nothing has removed those.
        atomic_write(path, record.text(fresh))
        discard_series_except(path, keep=fresh)

    def add(self, network: NetworkModel, title: str, *, description: str = "") -> VersionInfo:
        with project_lock(self._root, network.project_name):
            if not json_project_exists(self._root, network.project_name):
                log_and_raise(logger, ProjectNotFoundError(network.project_name))
            return self._insert(network, title=title, description=description)

    def _insert(
        self,
        network: NetworkModel,
        *,
        title: str,
        description: str = "",
        created_at: datetime | None = None,
    ) -> VersionInfo:
        """Create the first version of a network record.

        Not part of the NetworkWarehouse Protocol: `add()` validates the
        project exists before delegating here.
        """
        path = self._path_for(network.network_key)
        with record_lock(path):
            if path.exists():
                log_and_raise(logger, NetworkAlreadyExistsError(network.network_key))
            created_at = created_at or datetime.now(UTC)
            self._write(path, network, created_at)
            info = self._version_info(path, created_at, network.status)
        logger.info(
            "created network %r (project %r) version %d",
            network.network_key.name,
            network.network_key.project,
            info.version_number,
        )
        return info

    def update(
        self,
        key: NetworkKey,
        content: NetworkModel | NetworkHandover | None,
        title: str,
        *,
        status: NetworkStatus | None = None,
        description: str = "",
        parent_version_id: VersionId = VersionId.LATEST,
        authored_by: RunAttempt | None = None,
    ) -> VersionInfo:
        validate_run_facts(content, status, parent_version_id, authored_by)
        # The lock _existing holds covers the write as well as the read: without that,
        # two writers read one version, both pass the check, and the second rename
        # discards the first's write.
        with self._existing(key) as path:
            info = self._replace_the_version(path, _NewVersion(key, content, status))
        self._log_the_write(key, info, authored_by)
        return info

    def _replace_the_version(self, path: Path, new: _NewVersion) -> VersionInfo:
        # The record's creation time is carried forward, not restamped.
        created_at = StoredNetwork.created_at_in(path)
        payload = StoredNetwork.payload_in(path)
        document = self._document_for(payload, path, new)
        self._write_document(
            path,
            document,
            created_at,
            self._handover_reader_in(new),
            self._carried_from(payload, path, new),
        )
        return self._version_info(path, created_at, NetworkStatus(document["status"]))

    def _carried_from(
        self, payload: dict[str, Any], path: Path, new: _NewVersion
    ) -> SeriesDataset | None:
        """The parent's parquet, for a version authored onto it. Read before the write,
        which then discards the directory it names. A whole model holds every number it
        names, so it carries nothing forward."""
        if isinstance(new.content, NetworkModel):
            return None
        return self._series_in(payload, path)

    def _document_for(
        self, payload: dict[str, Any], path: Path, new: _NewVersion
    ) -> dict[str, Any]:
        document = self._content_document(payload, path, new)
        if new.status is not None:
            document["status"] = new.status.value
        return document

    def _content_document(
        self, payload: dict[str, Any], path: Path, new: _NewVersion
    ) -> dict[str, Any]:
        """What the new version holds. Only a whole model builds a NetworkModel; the
        other two forms read the parent document and never make one."""
        if isinstance(new.content, NetworkModel):
            return dict(
                build_network_as_written(new.key, new.content, new.status).model_dump(mode="json")
            )
        parent = self._document_in(payload, path)
        if new.content is None:
            return document_without_results(parent)
        return build_authored_document(parent, read_topology(new.content))

    def _handover_reader_in(self, new: _NewVersion) -> HandoverReader | None:
        if not isinstance(new.content, NetworkHandover):
            return None
        return HandoverReader.of(new.content, self._limits, self._max_inline_length)

    def _log_the_write(
        self, key: NetworkKey, info: VersionInfo, authored_by: RunAttempt | None
    ) -> None:
        if authored_by is None:
            logger.info(
                "updated network %r (project %r) to version %d",
                key.name,
                key.project,
                info.version_number,
            )
            return
        logger.info(
            "run %s authored network %r (project %r), replacing the stored version",
            authored_by.run_id,
            key.name,
            key.project,
        )

    def write_handover(
        self, key: NetworkKey, handover: NetworkHandover, version_id: VersionId
    ) -> None:
        with self._existing(key) as path:
            self._validate_version(path, key, version_id)
            payload = StoredNetwork.payload_in(path)
            try:
                write_both_objects(
                    handover,
                    self._document_in(payload, path),
                    self._series_in(payload, path),
                    self._limits,
                )
            except Exception:
                # The write commits when its stream closes, so what it left behind
                # reads as a whole object.
                handover.discard()
                raise
        logger.debug("wrote the input handover for network %r (project %r)", key.name, key.project)

    def _document_in(self, payload: dict[str, Any], path: Path) -> dict[str, Any]:
        try:
            document: dict[str, Any] = payload["network"]
        except (KeyError, TypeError) as exc:
            raise CorruptRecordError(path) from exc
        return document

    def _series_in(self, payload: dict[str, Any], path: Path) -> SeriesDataset:
        """The parquet this version owns, which the document names."""
        name = str(payload.get(SERIES_KEY, SERIES_DIRECTORY))
        return SeriesDataset(series_directory(path, name), self._limits)

    def _validate_version(self, path: Path, key: NetworkKey, version_id: VersionId) -> None:
        if version_id == VersionId.LATEST:
            return
        if version_id != self._version_id_of(path):
            log_and_raise(logger, VersionNotFoundError(key, version_id))

    def get_version(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkVersion:
        with self._existing(key) as path:
            stored = self._read(path)
            info = self._version_info(path, stored.created_at, stored.network.status)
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
        # version_id comes from the file's own mtime, so it is read under the same lock
        # as the document - otherwise a write racing in between pairs this document
        # with the next write's version_id.
        with record_lock(path):
            payload = StoredNetwork.payload_in(path)
            try:
                document = payload["network"]
                return summary_of(
                    document,
                    self._version_info(
                        path,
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
            stored = self._read(path)
            current = self._version_info(path, stored.created_at, stored.network.status)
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

    def list_versions(
        self,
        key: NetworkKey,
        *,
        solved: bool | None = None,
        status: NetworkStatus | None = None,
        run_id: str | None = None,
        parent_version_id: VersionId | None = None,
    ) -> list[VersionInfo]:
        # Off the summary, not the model: a version listing reports metadata, and
        # reading it must not decode the partitions of a network holding a year of
        # results.
        with self._existing(key) as path:
            info = self._summary_in(path).version
        found = select_versions(
            [info],
            solved=solved,
            status=status,
            run_id=run_id,
            parent_version_id=parent_version_id,
        )
        logger.debug(
            "read %d version(s) for network %r (project %r)", len(found), key.name, key.project
        )
        return found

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
