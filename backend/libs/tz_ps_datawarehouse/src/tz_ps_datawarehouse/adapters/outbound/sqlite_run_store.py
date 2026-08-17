"""Every state change is one guarded UPDATE, never a read then a write: pysqlite emits
BEGIN before DML only, so a SELECT inside ``engine.begin()`` runs outside the
transaction and a read-modify-write here would be last-write-wins across processes.
"""

from __future__ import annotations

import json
import logging
import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import Connection, Row, select
from sqlalchemy.exc import IntegrityError
from tz_ps_models import NetworkRef, Run, RunCreateResult, RunId, VersionId
from tz_ps_models.run import require_a_pinned_version

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound._sqlite_engine import build_engine, migrate
from tz_ps_datawarehouse.adapters.outbound._sqlite_schema import RUNS
from tz_ps_datawarehouse.errors import (
    EmptyIdempotencyKeyError,
    IdempotencyConflictError,
    UnknownRunError,
)
from tz_ps_datawarehouse.run_store import RunRequest, RunStore

logger = logging.getLogger(__name__)


class SqliteRunStore(RunStore):
    def __init__(self, url: str) -> None:
        self._engine = build_engine(url)
        migrate(self._engine)

    def create(self, request: RunRequest, *, idempotency_key: str | None = None) -> RunCreateResult:
        require_a_pinned_version(request.network)
        if idempotency_key == "":
            log_and_raise(logger, EmptyIdempotencyKeyError())
        if idempotency_key is None:
            return RunCreateResult(run_id=self._insert(request, None), is_new=True)
        replayed = self._replay(idempotency_key, request)
        return replayed if replayed is not None else self._claim(idempotency_key, request)

    def _claim(self, idempotency_key: str, request: RunRequest) -> RunCreateResult:
        """Take the key, or yield to whoever took it between our read and our insert."""
        try:
            return RunCreateResult(run_id=self._insert(request, idempotency_key), is_new=True)
        except IntegrityError:
            replayed = self._replay(idempotency_key, request)
            if replayed is None:
                raise
            return replayed

    def _replay(self, idempotency_key: str, request: RunRequest) -> RunCreateResult | None:
        with self._engine.connect() as connection:
            row = connection.execute(
                select(RUNS).where(RUNS.c.idempotency_key == idempotency_key)
            ).one_or_none()
        if row is None:
            return None
        if _request_of(row) != request:
            log_and_raise(logger, IdempotencyConflictError(idempotency_key))
        return RunCreateResult(run_id=RunId(row.run_id), is_new=False)

    def _insert(self, request: RunRequest, idempotency_key: str | None) -> RunId:
        run_id = RunId(uuid.uuid4().hex)
        with self._engine.begin() as connection:
            connection.execute(
                RUNS.insert().values(
                    run_id=run_id,
                    **_network_columns(request.network),
                    solve_params_json=json.dumps(dict(request.solve_params)),
                    created_at=datetime.now(UTC).isoformat(),
                    finished_at=None,
                    idempotency_key=idempotency_key,
                )
            )
        logger.info("created run %r", run_id)
        return run_id

    def get(self, run_id: RunId) -> Run:
        with self._engine.connect() as connection:
            run = self._require(connection, run_id)
        logger.debug("read run %r", run_id)
        return run

    def exists(self, run_id: RunId) -> bool:
        with self._engine.connect() as connection:
            row = connection.execute(
                select(RUNS.c.run_id).where(RUNS.c.run_id == run_id)
            ).one_or_none()
        return row is not None

    def finish(self, run_id: RunId) -> None:
        with self._engine.begin() as connection:
            written = connection.execute(
                RUNS.update()
                .where(RUNS.c.run_id == run_id)
                .values(finished_at=datetime.now(UTC).isoformat())
            ).rowcount
        if not written:
            log_and_raise(logger, UnknownRunError(run_id))
        logger.info("run %r finished", run_id)

    # Anything annotated `list[...]` must sit above `def list`, here and in every
    # implementer: after it, `list` in an annotation resolves to the method.
    def list(self, network: NetworkRef | None = None) -> list[Run]:
        statement = select(RUNS).order_by(RUNS.c.sequence.desc())
        if network is not None:
            statement = statement.where(
                *(RUNS.c[column] == value for column, value in _network_columns(network).items())
            )
        with self._engine.connect() as connection:
            runs = [_to_run(row) for row in connection.execute(statement)]
        logger.debug("listed runs: %d found", len(runs))
        return runs

    def _require(self, connection: Connection, run_id: RunId) -> Run:
        row = connection.execute(select(RUNS).where(RUNS.c.run_id == run_id)).one_or_none()
        if row is None:
            log_and_raise(logger, UnknownRunError(run_id))
        return _to_run(row)


def _network_columns(network: NetworkRef | None) -> dict[str, str | None]:
    if network is None:
        return {"network_project": None, "network_name": None, "network_version_id": None}
    return {
        "network_project": network.project,
        "network_name": network.name,
        "network_version_id": network.version_id,
    }


def _to_run(row: Row[Any]) -> Run:
    return Run(
        run_id=RunId(row.run_id),
        network=_network_of(row),
        solve_params=json.loads(row.solve_params_json),
        created_at=row.created_at,
        finished_at=row.finished_at,
    )


def _request_of(row: Row[Any]) -> RunRequest:
    return RunRequest(network=_network_of(row), solve_params=json.loads(row.solve_params_json))


def _network_of(row: Row[Any]) -> NetworkRef | None:
    if row.network_project is None:
        return None
    return NetworkRef(
        project=row.network_project,
        name=row.network_name,
        version_id=VersionId(row.network_version_id),
    )
