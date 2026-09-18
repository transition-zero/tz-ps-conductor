"""An fsspec filesystem over one NetworkHandover, so DuckDB reads and writes its two
objects without ever seeing a key.

A handover holds its keys privately, so no URL carrying a key can address one. This
filesystem is bound to a single handover and serves exactly two fixed paths, which is
what lets a caller name an object in SQL while holding neither the key nor the store.

Register one on a connection, then name the object by its fixed path::

    connection.register_filesystem(HandoverFileSystem(handover))
    connection.execute(f"COPY (SELECT * FROM series) TO '{SERIES}' (FORMAT PARQUET)")
    connection.execute(f"SELECT count(*) FROM read_parquet('{SERIES}')")

One connection serves one handover. Registering a second replaces the first, because
fsspec keys a filesystem on its protocol and both answer ``handover``.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from fsspec import AbstractFileSystem
from tz_ps_ports import NetworkHandover, ObjectNotFoundError

from tz_ps_duckdb_filesystem._write_through_stream import _WriteThroughStream

PROTOCOL = "handover"

TOPOLOGY = f"{PROTOCOL}://topology"

SERIES = f"{PROTOCOL}://series"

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

_READ_MODE = frozenset({"rb", "br"})

_WRITE_MODE = frozenset({"wb", "bw"})

_FROM_THE_END = 2


class HandoverFileSystem(AbstractFileSystem):  # type: ignore[misc]
    """A write through this filesystem commits when the stream closes, whether or not the
    caller's work succeeded, because fsspec hands ``close`` no exception state. A caller
    whose write raises must discard the handover's objects itself.
    """

    # fsspec ships no py.typed marker, so AbstractFileSystem types as Any here.
    protocol = PROTOCOL

    # fsspec's default keys an instance on its constructor arguments and would hold a
    # strong reference to every handover for the life of the process.
    cachable = False

    def __init__(self, handover: NetworkHandover, **settings: Any) -> None:
        super().__init__(**settings)
        self._handover = handover

    def _open(self, path: str, mode: str = "rb", **settings: Any) -> Any:
        name = self._strip_protocol(path)
        if mode in _WRITE_MODE:
            return _WriteThroughStream(self._opened_for_write(name))
        if mode in _READ_MODE:
            return self._opened_for_read(name)
        raise ValueError(
            f"a handover serves {sorted(_READ_MODE | _WRITE_MODE)}, not {mode!r}: "
            "an object store write replaces the object, so it can neither append nor "
            "refuse an object that is already there"
        )

    def _opened_for_read(self, name: str) -> Any:
        try:
            if name == _TOPOLOGY_PATH:
                return self._handover.open_topology_for_read()
            return self._handover.open_series_for_read()
        except ObjectNotFoundError as exc:
            # fsspec reads only an OSError as an absence, and `info` says the same.
            raise FileNotFoundError(name) from exc

    def _opened_for_write(self, name: str) -> Any:
        if name == _TOPOLOGY_PATH:
            return self._handover.open_topology_for_write()
        return self._handover.open_series_for_write()

    @classmethod
    def _strip_protocol(cls, path: str) -> str:
        name = str(path).removeprefix(f"{PROTOCOL}://").strip("/")
        if name not in (_TOPOLOGY_PATH, _SERIES_PATH):
            raise ValueError(
                f"a handover holds {_TOPOLOGY_PATH!r} and {_SERIES_PATH!r}, not {name!r}"
            )
        return name

    def info(self, path: str, **settings: Any) -> dict[str, Any]:
        # The port answers no size, so a seek to the end is what measures the object.
        name = self._strip_protocol(path)
        with self._opened_for_read(name) as stream:
            return {"name": name, "size": stream.seek(0, _FROM_THE_END), "type": "file"}

    def ls(self, path: str, detail: bool = True, **settings: Any) -> list[Any]:
        # For the effect of refusing a path this handover does not hold.
        self._strip_protocol(path)
        names = [_SERIES_PATH, _TOPOLOGY_PATH]
        if detail:
            return [{"name": name, "size": None, "type": "file"} for name in names]
        return names

    def modified(self, path: str) -> datetime:
        # DuckDB's file-content cache keys on this: a fixed answer would let it serve
        # stale bytes after a retried attempt overwrote the object.
        return datetime.now(UTC)
