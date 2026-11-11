"""name HiGHS's algorithm `algorithm`

Revision ID: 0009
Revises: 0008

HiGHS's solve option was `method` before this revision, and a run names its own method
beside its solve params, so every stored run's `method` key becomes `algorithm`. A
workflow run keeps its solve params per framework, and each framework's are renamed.
"""

from __future__ import annotations

import json
from collections.abc import Callable

import sqlalchemy as sa
from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None

_Rename = Callable[[dict[str, object]], dict[str, object]]


def _rename_key(old: str, new: str) -> _Rename:
    def rename(params: dict[str, object]) -> dict[str, object]:
        return {new if key == old else key: value for key, value in params.items()}

    return rename


def _rename_in_each_framework(rename: _Rename) -> _Rename:
    def rename_each(by_framework: dict[str, object]) -> dict[str, object]:
        return {
            framework: rename(params) if isinstance(params, dict) else params
            for framework, params in by_framework.items()
        }

    return rename_each


def _write_renamed_params(table: str, old: str, rename: _Rename) -> None:
    connection = op.get_bind()
    rows = connection.execute(
        sa.text(f"SELECT run_id, solve_params_json FROM {table} WHERE solve_params_json LIKE :key"),
        {"key": f'%"{old}"%'},
    ).all()
    for run_id, params_json in rows:
        params = json.loads(params_json)
        if not isinstance(params, dict):
            continue
        renamed = rename(params)
        if renamed != params:
            connection.execute(
                sa.text(f"UPDATE {table} SET solve_params_json = :params WHERE run_id = :run_id"),
                {"params": json.dumps(renamed), "run_id": run_id},
            )


def _rename_everywhere(old: str, new: str) -> None:
    rename = _rename_key(old, new)
    _write_renamed_params("runs", old, rename)
    _write_renamed_params("workflow_runs", old, _rename_in_each_framework(rename))


def upgrade() -> None:
    _rename_everywhere("method", "algorithm")


def downgrade() -> None:
    _rename_everywhere("algorithm", "method")
