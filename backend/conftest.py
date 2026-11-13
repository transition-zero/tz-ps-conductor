"""Marks the Calliope tests, which CI runs in a shard of their own, and keeps one shard
of a run that names ``--shard``.

A test is a Calliope test when its file's path names Calliope (the three Calliope
members' suites, ``tests/test_*calliope*.py``), when it is marked ``calliope`` itself, or
when it is a scenario of a feature tagged ``@calliope``. Only the Calliope shard installs
Calliope, so a Calliope test that misses all three fails on every other shard.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

_BACKEND = Path(__file__).parent
_CALLIOPE = "calliope"


@pytest.hookimpl(tryfirst=True)
def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    is_installed = importlib.util.find_spec("calliope") is not None
    for item in items:
        if _CALLIOPE in item.path.relative_to(_BACKEND).as_posix():
            item.add_marker(pytest.mark.calliope)
        if not is_installed and item.get_closest_marker(_CALLIOPE) is not None:
            item.add_marker(pytest.mark.skip(reason="calliope runtime required"))


def pytest_addoption(parser: pytest.Parser) -> None:
    parser.addoption(
        "--shard",
        metavar="K/N",
        help="run only the collected tests at positions K, K+N, K+2N, ... (1-based)",
    )


def pytest_configure(config: pytest.Config) -> None:
    config.pluginmanager.register(_ShardKeeper(), "shard_keeper")


class _ShardKeeper:
    """Round-robin rather than in halves, so each shard takes a share of every file and the
    shards stay even as one file grows. Every xdist worker collects the same order, so each
    computes the same shard. Last, so that it shards what every other hook added or left."""

    @pytest.hookimpl(trylast=True)
    def pytest_collection_modifyitems(
        self, config: pytest.Config, items: list[pytest.Item]
    ) -> None:
        shard = config.getoption("--shard")
        if shard is None:
            return
        index, count = _parse_shard(shard)
        kept = [item for position, item in enumerate(items) if position % count == index - 1]
        dropped = [item for position, item in enumerate(items) if position % count != index - 1]
        config.hook.pytest_deselected(items=dropped)
        items[:] = kept


def _parse_shard(shard: str) -> tuple[int, int]:
    index, _, count = shard.partition("/")
    if not (index.isdigit() and count.isdigit() and 1 <= int(index) <= int(count)):
        raise pytest.UsageError(f"--shard takes K/N with 1 <= K <= N, got {shard!r}")
    return int(index), int(count)
