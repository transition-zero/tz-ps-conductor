"""The contract suite skips on a backend that stores no workflow, so PostgreSQL's own
answer, a refusal, is asserted here until #1998 builds the adapter."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from tz_ps_datawarehouse.adapters.outbound.postgresql.workflow_warehouse import (
    AsyncPostgresqlWorkflowWarehouse,
    PostgresqlWorkflowsNotBuiltError,
    PostgresqlWorkflowWarehouse,
)
from tz_ps_datawarehouse.workflow_warehouse import WorkflowWarehouse
from tz_ps_models import VersionId, WorkflowKey, WorkflowSave

_KEY = WorkflowKey("Demo", "raise-gas")
_SAVE = WorkflowSave(key=_KEY, code="TARGET = 1\n", title="First")
_VERSION = VersionId("a" * 32)


def _build_calls(warehouse: Any) -> dict[str, Any]:
    return {
        "add": lambda: warehouse.add(_SAVE),
        "save": lambda: warehouse.save(_SAVE, expected_version_id=_VERSION),
        "get": lambda: warehouse.get(_KEY),
        "read_code": lambda: warehouse.read_code(_KEY),
        "exists": lambda: warehouse.exists(_KEY),
        "list": lambda: warehouse.list(),
        "list_versions": lambda: warehouse.list_versions(_KEY),
        "restore_version": lambda: warehouse.restore_version(
            _KEY, _VERSION, expected_version_id=_VERSION
        ),
    }


_CALL_NAMES = tuple(sorted(_build_calls(PostgresqlWorkflowWarehouse())))


@pytest.mark.inspects_code
def test_the_calls_cover_every_method_of_the_port() -> None:
    assert set(_CALL_NAMES) == {
        name for name in vars(WorkflowWarehouse) if not name.startswith("_")
    }


@pytest.mark.parametrize("name", _CALL_NAMES)
def test_every_call_refuses(name: str) -> None:
    call = _build_calls(PostgresqlWorkflowWarehouse())[name]

    with pytest.raises(PostgresqlWorkflowsNotBuiltError):
        call()


@pytest.mark.parametrize("name", _CALL_NAMES)
def test_every_call_of_the_async_form_refuses(name: str) -> None:
    call = _build_calls(AsyncPostgresqlWorkflowWarehouse())[name]

    with pytest.raises(PostgresqlWorkflowsNotBuiltError):
        asyncio.run(call())
