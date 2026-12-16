"""How many bind parameters the batched latest-run query sends, counted without a
database. The oldest SQLite build a caller can hold takes 999 in one statement, so
``SPANS_PER_QUERY`` is what keeps the query under that.
"""

from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy.dialects.sqlite import pysqlite
from tz_ps_datawarehouse.adapters.outbound._run_statements import (
    SPANS_PER_QUERY,
    RunStatements,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite._schema import JOBS, RUNS
from tz_ps_datawarehouse.adapters.outbound.sqlite._times import serialize_time
from tz_ps_datawarehouse.run_store import RunNameSpan
from tz_ps_models import NetworkKey

SQLITE_PARAMETER_LIMIT = 999
"""What a SQLite build older than 3.32 takes in one statement."""

STATEMENTS = RunStatements(RUNS, JOBS, serialize_time)

BOUNDARY = datetime(2026, 12, 10, tzinfo=UTC)


def _build_spans(count: int) -> dict[NetworkKey, tuple[RunNameSpan, ...]]:
    """One span for each network, each binding every value a span can bind."""
    return {
        NetworkKey(project="acme", name=f"network-{place}"): (
            RunNameSpan(
                project="acme",
                network=f"network-{place}",
                created_from=BOUNDARY,
                created_before=BOUNDARY,
            ),
        )
        for place in range(count)
    }


def test_a_batch_of_spans_stays_under_the_bind_parameters_the_oldest_sqlite_takes() -> None:
    # Arrange
    spans_by_network = _build_spans(SPANS_PER_QUERY)

    # Act
    queries = STATEMENTS.build_latest_run_queries(spans_by_network)

    # Assert
    assert len(queries) == 1
    compiled = queries[0].statement.compile(dialect=pysqlite.dialect())
    assert len(compiled.positiontup or ()) <= SQLITE_PARAMETER_LIMIT


def test_more_spans_than_one_batch_holds_are_asked_in_several_queries() -> None:
    # Arrange
    spans_by_network = _build_spans(SPANS_PER_QUERY * 2 + 1)

    # Act
    queries = STATEMENTS.build_latest_run_queries(spans_by_network)

    # Assert
    assert len(queries) == 3
    assert [len(query.networks) for query in queries] == [
        SPANS_PER_QUERY,
        SPANS_PER_QUERY,
        1,
    ]
