"""The PostgreSQL WorkflowWarehouse. #1998 builds it; until then every call raises, so a
`POSTGRESQL` warehouse still constructs and its networks and projects still work.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import NoReturn

from tz_ps_models import (
    VersionId,
    WorkflowCopiedFrom,
    WorkflowKey,
    WorkflowRecord,
    WorkflowSave,
    WorkflowVersionInfo,
)

from tz_ps_datawarehouse.workflow_warehouse import AsyncWorkflowWarehouse, WorkflowWarehouse


class PostgresqlWorkflowsNotBuiltError(RuntimeError):
    def __init__(self) -> None:
        super().__init__(
            "this PostgreSQL warehouse does not store workflows yet; issue #1998 builds it"
        )


class PostgresqlWorkflowWarehouse(WorkflowWarehouse):
    def add(
        self, workflow: WorkflowSave, *, copied_from: WorkflowCopiedFrom | None = None
    ) -> NoReturn:
        raise PostgresqlWorkflowsNotBuiltError

    def save(self, workflow: WorkflowSave, *, expected_version_id: VersionId) -> NoReturn:
        raise PostgresqlWorkflowsNotBuiltError

    def get(self, key: WorkflowKey, *, version_id: VersionId = VersionId.LATEST) -> NoReturn:
        raise PostgresqlWorkflowsNotBuiltError

    def read_code(self, key: WorkflowKey, *, version_id: VersionId = VersionId.LATEST) -> NoReturn:
        raise PostgresqlWorkflowsNotBuiltError

    def exists(self, key: WorkflowKey) -> NoReturn:
        raise PostgresqlWorkflowsNotBuiltError

    def list(self, project: str | None = None) -> Sequence[WorkflowRecord]:
        raise PostgresqlWorkflowsNotBuiltError

    def list_versions(self, key: WorkflowKey) -> Sequence[WorkflowVersionInfo]:
        raise PostgresqlWorkflowsNotBuiltError

    def restore_version(
        self,
        key: WorkflowKey,
        version_id: VersionId,
        *,
        expected_version_id: VersionId,
        title: str | None = None,
    ) -> NoReturn:
        raise PostgresqlWorkflowsNotBuiltError


class AsyncPostgresqlWorkflowWarehouse(AsyncWorkflowWarehouse):
    """The async form of ``PostgresqlWorkflowWarehouse``, and as unbuilt."""

    async def add(
        self, workflow: WorkflowSave, *, copied_from: WorkflowCopiedFrom | None = None
    ) -> NoReturn:
        raise PostgresqlWorkflowsNotBuiltError

    async def save(self, workflow: WorkflowSave, *, expected_version_id: VersionId) -> NoReturn:
        raise PostgresqlWorkflowsNotBuiltError

    async def get(self, key: WorkflowKey, *, version_id: VersionId = VersionId.LATEST) -> NoReturn:
        raise PostgresqlWorkflowsNotBuiltError

    async def read_code(
        self, key: WorkflowKey, *, version_id: VersionId = VersionId.LATEST
    ) -> NoReturn:
        raise PostgresqlWorkflowsNotBuiltError

    async def exists(self, key: WorkflowKey) -> NoReturn:
        raise PostgresqlWorkflowsNotBuiltError

    async def list(self, project: str | None = None) -> Sequence[WorkflowRecord]:
        raise PostgresqlWorkflowsNotBuiltError

    async def list_versions(self, key: WorkflowKey) -> Sequence[WorkflowVersionInfo]:
        raise PostgresqlWorkflowsNotBuiltError

    async def restore_version(
        self,
        key: WorkflowKey,
        version_id: VersionId,
        *,
        expected_version_id: VersionId,
        title: str | None = None,
    ) -> NoReturn:
        raise PostgresqlWorkflowsNotBuiltError
