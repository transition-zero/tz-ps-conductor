"""Open DuckDB databases that formula reads of one version share, each with the files it
reads: the mirror it found and checked, or the files it extracted from the commit.

`docs/specs/2026-12-07-read-catalog-design.md` is the design.
"""

from __future__ import annotations

import os
import threading
from collections import Counter, OrderedDict
from collections.abc import Callable, Iterator, Mapping
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

from tz_ps_expression_sql import AggregatePlan
from tz_ps_models import SeriesIdentity

from tz_ps_datawarehouse.adapters.outbound._expression_answer import AggregateAnswer
from tz_ps_datawarehouse.adapters.outbound._run_values import RUN_VALUES_FILE
from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries, _open_connection
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store._expression_aggregates import (
    VersionFiles,
    build_wanted_series_lengths,
    holds_a_measure,
    read_expression_aggregate_in,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._mirrored_series import (
    MirroredFiles,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import SERIES_DIRECTORY
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits

READ_CATALOG_LIMIT = 2
"""Each open catalog may hold up to the DuckDB memory cap in its buffers."""

_STAGING_PREFIX = "staging-"


class CatalogSource(StrEnum):
    MIRROR = "MIRROR"
    COMMIT = "COMMIT"


@dataclass(frozen=True)
class CatalogKey:
    """A key names a fixed set of files: a commit's tree never changes, and a measure
    backfill moves the run values blob under the same commit."""

    commit_sha: str
    run_values_sha: str | None
    source: CatalogSource


class ReadCatalog:
    """One open database over one version's files. On the mirror path the files are the
    mirror's own, which a publish can replace, so a caller checks `is_current` before each
    use. On the commit path the catalog extracts files into a scratch directory it owns.

    Each read takes a cursor of its own, because a DuckDB connection is not safe across
    threads.
    """

    def __init__(
        self,
        reads: _git.CachedReads,
        key: CatalogKey,
        limits: DuckdbLimits,
        mirrored: MirroredFiles | None,
    ) -> None:
        self._reads = reads
        self.key = key
        self._limits = limits
        self.mirrored = mirrored
        self._extraction = threading.Lock()
        self._extracted: set[SeriesIdentity] = set()
        self._run_values: Path | None = None
        self._aggregates: Path | None = None
        self._has_read_aggregates = False
        with ExitStack() as resources:
            self.scratch = Path(resources.enter_context(TemporaryDirectory()))
            self._connection = resources.enter_context(_open_connection(limits))
            self._resources = resources.pop_all()

    def is_current(self) -> bool:
        return self.mirrored is None or self.mirrored.is_still_published()

    def read_expression_aggregate(
        self, plan: AggregatePlan, document: Mapping[str, Any]
    ) -> AggregateAnswer:
        files = self._extract_files(build_wanted_series_lengths(plan, document), plan)
        cursor = self._connection.cursor()
        try:
            return read_expression_aggregate_in(cursor, plan, document, files)
        finally:
            cursor.close()

    def stop(self) -> None:
        self._resources.close()

    def _extract_files(
        self, wanted: Mapping[SeriesIdentity, int], plan: AggregatePlan
    ) -> VersionFiles:
        with self._extraction:
            run_values = self._extract_run_values() if holds_a_measure(plan) else None
            if self.mirrored is not None:
                return VersionFiles(self.mirrored.stored, run_values, self.mirrored.aggregates)
            if not wanted:
                return VersionFiles(self._build_stored_series(), run_values, None)
            self._extract_series(wanted)
            return VersionFiles(self._build_stored_series(), run_values, self._extract_aggregates())

    def _extract_run_values(self) -> Path | None:
        if self._run_values is None and self.key.run_values_sha is not None:
            self._run_values = _git.extract_blob(
                self._reads.root, self.key.run_values_sha, self.scratch / RUN_VALUES_FILE
            )
        return self._run_values

    def _extract_aggregates(self) -> Path | None:
        if not self._has_read_aggregates:
            self._aggregates = _git.find_aggregates(
                self._reads.root, self.key.commit_sha, self.scratch, reader=self._reads.reader
            )
            self._has_read_aggregates = True
        return self._aggregates

    def _extract_series(self, wanted: Mapping[SeriesIdentity, int]) -> None:
        """Each file is renamed into place whole, so a read listing the directory while
        another read extracts never sees part of a file."""
        missing = {
            identity: length
            for identity, length in wanted.items()
            if identity not in self._extracted
        }
        if not missing:
            return
        with TemporaryDirectory(dir=self.scratch, prefix=_STAGING_PREFIX) as staging:
            staged = _git.extract_series_holding(
                self._reads.root, self.key.commit_sha, Path(staging), self._limits, missing
            )
            self._write_staged_files(staged)
        self._extracted.update(missing)

    def _write_staged_files(self, staged: StoredSeries) -> None:
        held = self._build_stored_series()
        for file in staged.list_files():
            destination = held.build_path(staged.build_relative_name(file))
            if not destination.exists():
                destination.parent.mkdir(parents=True, exist_ok=True)
                os.replace(file, destination)

    def _build_stored_series(self) -> StoredSeries:
        return StoredSeries(self.scratch / SERIES_DIRECTORY, self._limits)


class ReadCatalogs:
    """At most `READ_CATALOG_LIMIT` open catalogs; adding one past that stops the least
    recently used. A catalog taken out while a read still holds it stops when that read
    ends."""

    def __init__(self) -> None:
        self._catalogs: OrderedDict[CatalogKey, ReadCatalog] = OrderedDict()
        self._readers: Counter[ReadCatalog] = Counter()
        self._removed: set[ReadCatalog] = set()
        self._unread: list[ReadCatalog] = []
        self._lock = threading.Lock()

    @contextmanager
    def open_catalog(
        self, key: CatalogKey, build: Callable[[], ReadCatalog | None]
    ) -> Iterator[ReadCatalog | None]:
        """The catalog ``key`` names, built where none is held or the one held is no longer
        current. ``build`` answers None where the files cannot be read, and nothing is
        held."""
        catalog = self._find_current_catalog(key)
        if catalog is None:
            catalog = self._add_built_catalog(key, build)
        try:
            yield catalog
        finally:
            if catalog is not None:
                self._remove_reader(catalog)

    def stop(self) -> None:
        with self._lock:
            for catalog in list(self._catalogs.values()):
                self._remove_catalog(catalog)
        self._stop_unread_catalogs()

    def _find_current_catalog(self, key: CatalogKey) -> ReadCatalog | None:
        with self._lock:
            catalog = self._catalogs.get(key)
            if catalog is None:
                return None
            self._catalogs.move_to_end(key)
            self._readers[catalog] += 1
        try:
            is_current = catalog.is_current()
        except BaseException:
            self._remove_reader(catalog)
            raise
        if is_current:
            return catalog
        with self._lock:
            self._remove_catalog(catalog)
        self._remove_reader(catalog)
        return None

    def _add_built_catalog(
        self, key: CatalogKey, build: Callable[[], ReadCatalog | None]
    ) -> ReadCatalog | None:
        """The catalog is built outside the lock, so a slow build holds up no other read.
        Where another read added one for the same key meanwhile, that one is taken."""
        built = build()
        if built is None:
            return None
        with self._lock:
            held = self._catalogs.get(key)
            if held is None:
                held = self._add_catalog(key, built)
            else:
                self._unread.append(built)
            self._readers[held] += 1
        self._stop_unread_catalogs()
        return held

    def _add_catalog(self, key: CatalogKey, catalog: ReadCatalog) -> ReadCatalog:
        """Call under the lock."""
        self._catalogs[key] = catalog
        while len(self._catalogs) > READ_CATALOG_LIMIT:
            self._remove_catalog(next(iter(self._catalogs.values())))
        return catalog

    def _remove_catalog(self, catalog: ReadCatalog) -> None:
        """Call under the lock."""
        for key, held in list(self._catalogs.items()):
            if held is catalog:
                del self._catalogs[key]
        if self._readers[catalog]:
            self._removed.add(catalog)
        else:
            self._unread.append(catalog)

    def _remove_reader(self, catalog: ReadCatalog) -> None:
        with self._lock:
            self._readers[catalog] -= 1
            if not self._readers[catalog]:
                del self._readers[catalog]
                if catalog in self._removed:
                    self._removed.discard(catalog)
                    self._unread.append(catalog)
        self._stop_unread_catalogs()

    def _stop_unread_catalogs(self) -> None:
        """Outside the lock, because removing a scratch directory of a year of series takes
        time no other read should wait on."""
        with self._lock:
            unread, self._unread = self._unread, []
        for catalog in unread:
            catalog.stop()
