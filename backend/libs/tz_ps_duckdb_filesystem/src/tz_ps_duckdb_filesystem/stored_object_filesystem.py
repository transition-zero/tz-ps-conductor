"""An fsspec filesystem over stored objects, so DuckDB reads and writes them without ever
seeing a key.

A stored object holds its key privately, so no URL carrying a key can address one. This
filesystem is bound to a series object, optionally a topology object and a run values
object, and any further objects under names its caller gives, and serves each at a fixed
path. That is what lets a caller name an object in SQL while holding neither the key nor
the store.

Register one on a connection, then name the object by its fixed path::

    connection.register_filesystem(StoredObjectFileSystem.build_for_handover(handover))
    connection.execute(f"COPY (SELECT * FROM series) TO '{SERIES_URL}' ({PARQUET_COPY_OPTIONS})")
    connection.execute(f"SELECT count(*) FROM read_parquet('{SERIES_URL}')")

One connection serves one filesystem. Registering a second replaces the first, because
fsspec keys a filesystem on its protocol and both answer ``handover``.
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import UTC, datetime
from threading import Lock
from typing import Any, override

from fsspec import AbstractFileSystem
from tz_ps_ports import NetworkHandover, ObjectNotFoundError, StoredObject

from tz_ps_duckdb_filesystem._write_through_stream import _WriteThroughStream

PROTOCOL = "handover"


def build_url(name: str) -> str:
    return f"{PROTOCOL}://{name}"


TOPOLOGY_URL = build_url("topology")

SERIES_URL = build_url("series")

RUN_VALUES_URL = f"{PROTOCOL}://run_values"

PARQUET_COPY_OPTIONS = "FORMAT PARQUET, USE_TMP_FILE FALSE"
"""The options every ``COPY ... TO`` through either filesystem here must carry.

Left out, DuckDB writes ``tmp_<name>`` beside a target that already exists and renames
it after. Neither filesystem here serves that name, so a retried attempt writing the
key its predecessor wrote fails with an IO error instead of replacing the object.

The cost of carrying it: a ``COPY`` that fails partway has already written into the
target key, and ``close`` commits whatever it wrote because fsspec hands it no exception
state. A caller's ``discard`` removes that partial object, and the object the key held
before it with it. So a replayed attempt whose second solve fails loses the first
solve's object. An object store with an atomic promotion would hold this, and this port
has none.
"""

_TOPOLOGY_PATH = "topology"

_SERIES_PATH = "series"

_RUN_VALUES_PATH = "run_values"

_SERVED_PATHS = frozenset({_TOPOLOGY_PATH, _SERIES_PATH, _RUN_VALUES_PATH})

_READ_MODE = frozenset({"rb", "br"})

_WRITE_MODE = frozenset({"wb", "bw"})

_FROM_THE_END = 2


class StoredObjectFileSystem(AbstractFileSystem):  # type: ignore[misc]
    """A write through this filesystem commits when the stream closes, whether or not the
    caller's work succeeded, because fsspec hands ``close`` no exception state. A caller
    whose write raises must discard the objects itself.

    An instance keeps the size of each object it has measured. It keeps none while a write
    through it is open, and drops every one it holds when a write opens and again when one
    closes, so a caller that replaces an object behind its back must build a new instance.
    """

    # fsspec ships no py.typed marker, so AbstractFileSystem types as Any here.
    protocol = PROTOCOL

    # fsspec's default keys an instance on its constructor arguments and would hold a
    # strong reference to every object for the life of the process.
    cachable = False

    def __init__(
        self,
        *,
        series: StoredObject,
        topology: StoredObject | None = None,
        run_values: StoredObject | None = None,
        named: Mapping[str, StoredObject] | None = None,
        **settings: Any,
    ) -> None:
        super().__init__(**settings)
        self._series = series
        self._optional = {_TOPOLOGY_PATH: topology, _RUN_VALUES_PATH: run_values}
        self._named = dict(named or {})
        self._size_by_name: dict[str, int] = {}
        self._writes = 0
        self._open_writes = 0
        self._sizes_lock = Lock()

    @classmethod
    def build_for_handover(cls, handover: NetworkHandover) -> StoredObjectFileSystem:
        return cls(
            series=handover.series, topology=handover.topology, run_values=handover.run_values
        )

    def _open(self, path: str, mode: str = "rb", **settings: Any) -> Any:
        name = self._validate_name(path)
        if mode in _WRITE_MODE:
            return self._open_for_write(name)
        if mode in _READ_MODE:
            return self._open_for_read(name)
        raise ValueError(
            f"a stored object is served in {sorted(_READ_MODE | _WRITE_MODE)}, not {mode!r}: "
            "an object store write replaces the object, so it can neither append nor "
            "refuse an object that is already there"
        )

    def _open_for_read(self, name: str) -> Any:
        try:
            return self._get_object(name).open_for_read()
        except ObjectNotFoundError as missing:
            # fsspec reads only an OSError as an absence, and `info` says the same.
            raise FileNotFoundError(name) from missing

    def _open_for_write(self, name: str) -> Any:
        """The write is counted before the stream opens, because a size measured once the
        object is open for writing is the size of the object the write replaces."""
        writing = self._get_object(name).open_for_write()
        self._add_open_write()
        try:
            return _WriteThroughStream(writing, on_close=self._remove_open_write)
        except BaseException:
            # A caller that holds the refusal holds the stream whose close would end this
            # write, so only this releases it.
            self._remove_open_write()
            raise

    def _add_open_write(self) -> None:
        """Every kept size goes, not one name's alone, because two names can serve one
        object. Nothing is kept again until the write ends, because the object the read
        measures is the one this write replaces."""
        with self._sizes_lock:
            self._open_writes += 1
            self._writes += 1
            self._size_by_name.clear()

    def _remove_open_write(self) -> None:
        """The stream commits before it says it closed, so the sizes go again here."""
        with self._sizes_lock:
            self._open_writes -= 1
            self._writes += 1
            self._size_by_name.clear()

    def _read_size(self, name: str) -> int:
        """The object's size, kept until the next write through this filesystem.

        What is kept is decided under the lock, after the measure, so neither a write that
        ran meanwhile nor one that is still open leaves a size behind it.
        """
        with self._sizes_lock:
            kept = self._size_by_name.get(name)
            writes = self._writes
        if kept is not None:
            return kept
        with self._open_for_read(name) as stream:
            size = int(stream.seek(0, _FROM_THE_END))
        with self._sizes_lock:
            if self._writes == writes and not self._open_writes:
                self._size_by_name[name] = size
        return size

    def _get_object(self, name: str) -> StoredObject:
        """Raises FileNotFoundError when the object was not given, because that is the one
        failure fsspec reads as an absence."""
        if name == _SERIES_PATH:
            return self._series
        if name in self._named:
            return self._named[name]
        held = self._optional[name]
        if held is None:
            raise FileNotFoundError(name)
        return held

    @override
    @classmethod
    def _strip_protocol(cls, path: str) -> str:
        return str(path).removeprefix(f"{PROTOCOL}://").strip("/")

    def _validate_name(self, path: str) -> str:
        name = self._strip_protocol(path)
        served = (*sorted(_SERVED_PATHS), *self._named)
        if name not in served:
            raise ValueError(f"this filesystem serves {list(served)}, not {name!r}")
        return name

    @override
    def info(self, path: str, **settings: Any) -> dict[str, Any]:
        name = self._validate_name(path)
        return {"name": name, "size": self._read_size(name), "type": "file"}

    @override
    def ls(self, path: str, detail: bool = True, **settings: Any) -> list[Any]:
        # For the effect of refusing a path this filesystem does not hold.
        self._validate_name(path)
        names = [
            _SERIES_PATH,
            *(name for name, held in self._optional.items() if held is not None),
            *self._named,
        ]
        if detail:
            return [{"name": name, "size": None, "type": "file"} for name in names]
        return names

    @override
    def modified(self, path: str) -> datetime:
        # DuckDB's file-content cache keys on this: a fixed answer would let it serve
        # stale bytes after a retried attempt overwrote the object.
        return datetime.now(UTC)
