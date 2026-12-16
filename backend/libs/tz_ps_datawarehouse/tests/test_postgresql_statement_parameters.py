"""How many bind parameters a statement of the PostgreSQL warehouse sends, counted without
a server. asyncpg refuses a statement that sends more than 32,767, so a statement whose
parameter count grows with the rows a caller asks about has a ceiling on the caller.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy import Integer, Select, literal
from sqlalchemy.dialects.postgresql import ARRAY, asyncpg
from tz_ps_datawarehouse.adapters.outbound.postgresql._lineage import Lineage
from tz_ps_datawarehouse.adapters.outbound.postgresql._references import (
    build_held_component_keys_query,
)
from tz_ps_models import ComponentKey

ASYNCPG_PARAMETER_LIMIT = 32_767
"""What asyncpg takes in one statement, as ``_lineage.build_component_table`` records."""

LINEAGE = Lineage(
    network_id=literal(1, Integer),
    keyframe_id=literal(2, Integer),
    ancestors=literal([1, 2], ARRAY(Integer)),
    keyframe_number=literal(0, Integer),
)


def _build_compiled(statement: Select[Any]) -> Any:
    return statement.compile(dialect=asyncpg.dialect())  # type: ignore[no-untyped-call]


def _build_keys(count: int) -> list[ComponentKey]:
    return [ComponentKey(component_type="bus", name=f"zone_{index}") for index in range(count)]


def test_the_held_key_query_sends_one_statement_whatever_it_asks_about() -> None:
    """A save asks about one key for each component its edits name, so a pair of parameters
    for each key would refuse a batch of about 16,000 components, and would give asyncpg's
    statement cache one entry for each count a caller sends."""
    # Arrange
    one_key = _build_compiled(build_held_component_keys_query(LINEAGE, _build_keys(1)))

    # Act
    many_keys = _build_compiled(
        build_held_component_keys_query(LINEAGE, _build_keys(ASYNCPG_PARAMETER_LIMIT))
    )

    # Assert
    assert len(many_keys.params) == len(one_key.params)
    assert len(many_keys.params) < ASYNCPG_PARAMETER_LIMIT
    assert str(many_keys) == str(one_key)
