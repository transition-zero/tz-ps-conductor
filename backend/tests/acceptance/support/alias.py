from __future__ import annotations

import itertools
import secrets
from collections.abc import Iterator, Sequence

import pytest

# One count for the whole worker process, so two scenarios on one worker never share an
# alias, and no lock is needed: each worker is its own process.
_COUNTER = itertools.count(1)
_LOCAL_RUN_ID = secrets.token_hex(3)
_RUN_ID_LENGTH = 6


class Aliases:
    def __init__(self, *, run_id: str, worker: str, counter: Iterator[int] = _COUNTER) -> None:
        self._suffix = f"{run_id}-{worker}"
        self._counter = counter
        self._by_name: dict[str, str] = {}

    def alias(self, name: str) -> str:
        if name not in self._by_name:
            self._by_name[name] = f"{name}-{self._suffix}-{next(self._counter)}"
        return self._by_name[name]


def build_aliases(config: pytest.Config) -> Aliases:
    """xdist's controller gives every worker of a run the same `testrunuid`; a run without
    xdist has one process, so a token made in it serves the whole run."""
    workerinput = getattr(config, "workerinput", None)
    if workerinput is None:
        return Aliases(run_id=_LOCAL_RUN_ID, worker="main")
    return Aliases(
        run_id=str(workerinput["testrunuid"])[:_RUN_ID_LENGTH], worker=str(workerinput["workerid"])
    )


def optional[T](value: T | None, *, default: T) -> T:
    return default if value is None else value


def optional_list[T](values: Sequence[T] | None, *, default: Sequence[T] = ()) -> list[T]:
    return list(default if values is None else values)
